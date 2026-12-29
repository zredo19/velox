//! GitHub reads through `gh`: the branch PR (checks, unresolved threads, failed logs) and open
//! issues. Everything returned here was written by other people, so it is stripped of terminal
//! control sequences and bounded before it leaves this module.

use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::text::is_invisible;
use crate::git::ops::{find_github_remote, toplevel_dir};
use crate::git::runner::{
    run_gh, run_gh_tail, CommandOutput, DEFAULT_GIT_TIMEOUT, LONG_GIT_TIMEOUT,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Failed-log budget for one check and for all checks of one prompt.
pub const MAX_LOG_PER_CHECK: usize = 6 * 1024;
pub const MAX_LOG_TOTAL: usize = 20 * 1024;
pub const MAX_ISSUE_BODY: usize = 8 * 1024;
const MAX_COMMENT_BODY: usize = 2 * 1024;
const MAX_LINE_FIELD: usize = 300;
const MAX_THREADS: usize = 30;
const MAX_COMMENTS_PER_THREAD: usize = 10;
const MAX_FAILED_CHECKS: usize = 12;
const ISSUE_LIST_LIMIT: &str = "100";
/// Bytes of raw log kept from the end before stripping prefixes.
const RAW_LOG_TAIL: usize = 256 * 1024;

const THREADS_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){\
repository(owner:$owner,name:$name){pullRequest(number:$number){\
reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved path line originalLine \
comments(first:20){nodes{author{login} body url}}}}}}}";

/// Why GitHub data is or is not available for a folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GhState {
    Ok,
    GhMissing,
    NotAuthenticated,
    NotGithub,
    NoPr,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCheck {
    pub name: String,
    pub url: String,
    pub outcome: CheckOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckOutcome {
    Passed,
    Failed,
    Running,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThreadComment {
    pub author: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThread {
    pub path: String,
    pub line: Option<u64>,
    pub url: String,
    pub comments: Vec<ReviewThreadComment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrStatus {
    pub state: GhState,
    pub message: Option<String>,
    pub number: u64,
    pub url: String,
    #[serde(default)]
    pub head_sha: String,
    pub passed: usize,
    pub failed: usize,
    pub running: usize,
    pub failed_checks: Vec<PrCheck>,
    pub threads: Vec<ReviewThread>,
    /// Unresolved threads found (may exceed `threads.len()`).
    pub unresolved: usize,
    /// True when GitHub has more threads than were read, so `unresolved` is a lower bound.
    pub more_threads: bool,
    /// Set when the threads query failed; checks are still valid.
    pub threads_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedCheckLog {
    pub name: String,
    pub url: String,
    /// Tail of the failed log; empty when `note` explains why there is none.
    pub log: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueSummary {
    pub number: u64,
    pub title: String,
    pub labels: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueList {
    pub state: GhState,
    pub message: Option<String>,
    pub issues: Vec<IssueSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub body: String,
    pub body_truncated: bool,
}

// ---------------------------------------------------------------------------
// Sanitizing and bounding
// ---------------------------------------------------------------------------

/// Removes ANSI escape sequences, control characters and invisible characters.
/// Newlines and tabs survive.
pub fn sanitize_external(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.peek() {
                // CSI: parameters until a final byte in @..~
                Some('[') => {
                    chars.next();
                    for n in chars.by_ref() {
                        if ('@'..='~').contains(&n) {
                            break;
                        }
                    }
                }
                // OSC: until BEL or ESC \ ; never past the end of the line.
                Some(']') => {
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        if n == '\n' {
                            break;
                        }
                        chars.next();
                        if n == '\u{7}' {
                            break;
                        }
                        if n == '\u{1b}' {
                            chars.next_if_eq(&'\\');
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    out.push('\n');
                }
            }
            '\n' | '\t' => out.push(c),
            c if c.is_control() || is_invisible(c) => {}
            c => out.push(c),
        }
    }
    out
}

/// Sanitized single-line value (names, titles, authors, paths, urls).
fn line_field(raw: &str) -> String {
    let clean = sanitize_external(raw).replace(['\n', '\t'], " ");
    head_bytes(clean.trim(), MAX_LINE_FIELD).to_string()
}

fn head_bytes(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Last `max` bytes of `s`, starting at a line break when one is inside the window.
pub fn tail_bytes(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut start = s.len() - max;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    let tail = &s[start..];
    match tail.find('\n') {
        Some(i) if i + 1 < tail.len() => &tail[i + 1..],
        _ => tail,
    }
}

/// Drops the timestamp GitHub puts before every log line.
pub fn strip_log_timestamps(raw: &str) -> String {
    raw.lines()
        .map(|line| strip_timestamp(line.trim_start_matches('\u{feff}')))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Drops the `job\tstep\t` columns `gh run view` adds, and the timestamps. Only for its output:
/// other logs can have tabs of their own.
pub fn strip_log_prefixes(raw: &str) -> String {
    raw.lines()
        .map(|line| {
            let mut parts = line.splitn(3, '\t');
            let rest = match (parts.next(), parts.next(), parts.next()) {
                (Some(_), Some(_), Some(rest)) => rest,
                _ => line,
            };
            strip_timestamp(rest.trim_start_matches('\u{feff}'))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn strip_timestamp(line: &str) -> &str {
    let b = line.as_bytes();
    let looks_iso =
        b.len() > 20 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'-' && b[10] == b'T';
    match line.split_once(' ') {
        Some((first, rest)) if looks_iso && first.ends_with('Z') => rest,
        _ => line,
    }
}

/// Bounds each log to the per-check cap while sharing the total budget among all of them.
pub fn fit_logs(logs: &mut [FailedCheckLog]) {
    let with_log = logs.iter().filter(|l| !l.log.is_empty()).count();
    if with_log == 0 {
        return;
    }
    let each = MAX_LOG_PER_CHECK.min(MAX_LOG_TOTAL / with_log);
    for entry in logs.iter_mut() {
        entry.log = tail_bytes(entry.log.trim_end(), each).to_string();
    }
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// One entry of `statusCheckRollup`: a CheckRun or a legacy StatusContext.
fn parse_check(v: &Value) -> PrCheck {
    let is_status = text(v, "__typename") == "StatusContext" || v.get("context").is_some();
    let outcome = if is_status {
        match text(v, "state") {
            "SUCCESS" => CheckOutcome::Passed,
            "PENDING" | "EXPECTED" => CheckOutcome::Running,
            _ => CheckOutcome::Failed,
        }
    } else if text(v, "status") != "COMPLETED" {
        CheckOutcome::Running
    } else {
        match text(v, "conclusion") {
            "SUCCESS" => CheckOutcome::Passed,
            "SKIPPED" | "NEUTRAL" => CheckOutcome::Skipped,
            _ => CheckOutcome::Failed,
        }
    };
    let (name, url) = if is_status {
        (text(v, "context").to_string(), text(v, "targetUrl"))
    } else {
        let workflow = text(v, "workflowName");
        let name = text(v, "name");
        let label = if workflow.is_empty() {
            name.to_string()
        } else {
            format!("{workflow} / {name}")
        };
        (label, text(v, "detailsUrl"))
    };
    PrCheck {
        name: line_field(&name),
        url: line_field(url),
        outcome,
    }
}

/// Parses `gh pr view --json number,url,state,statusCheckRollup[,headRefOid]`. `None` when not open.
pub fn parse_pr_view(json: &str) -> VeloxResult<Option<(u64, String, Vec<PrCheck>)>> {
    Ok(parse_pr_view_with_sha(json)?.map(|(number, url, _sha, checks)| (number, url, checks)))
}

/// Parses `gh pr view --json number,url,state,headRefOid,statusCheckRollup`. `None` when not open.
pub fn parse_pr_view_with_sha(
    json: &str,
) -> VeloxResult<Option<(u64, String, String, Vec<PrCheck>)>> {
    let v: Value = serde_json::from_str(json)
        .map_err(|e| VeloxError::Git(format!("Unexpected output from gh: {e}")))?;
    let number = v.get("number").and_then(Value::as_u64).unwrap_or(0);
    if number == 0 || text(&v, "state") != "OPEN" {
        return Ok(None);
    }
    let checks = v
        .get("statusCheckRollup")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(parse_check).collect())
        .unwrap_or_default();
    let head_sha = line_field(text(&v, "headRefOid"));
    Ok(Some((number, line_field(text(&v, "url")), head_sha, checks)))
}

/// `https://github.com/{owner}/{repo}/pull/{n}` -> `(owner, repo)`.
pub fn parse_pr_repo(url: &str) -> Option<(String, String)> {
    let rest = url.split_once("://")?.1;
    let mut parts = rest.split('/');
    let _host = parts.next()?;
    let owner = parts.next()?;
    let repo = parts.next()?;
    (parts.next()? == "pull" && !owner.is_empty() && !repo.is_empty())
        .then(|| (owner.to_string(), repo.to_string()))
}

/// Unresolved threads from the GraphQL answer: `(shown, total_found, has_more)`.
pub fn parse_threads(json: &str) -> VeloxResult<(Vec<ReviewThread>, usize, bool)> {
    let v: Value = serde_json::from_str(json)
        .map_err(|e| VeloxError::Git(format!("Unexpected output from gh: {e}")))?;
    let threads = v
        .pointer("/data/repository/pullRequest/reviewThreads")
        .ok_or_else(|| VeloxError::Git("GitHub did not return review threads".to_string()))?;
    let more = threads
        .pointer("/pageInfo/hasNextPage")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let open: Vec<&Value> = threads
        .get("nodes")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|t| t.get("isResolved").and_then(Value::as_bool) == Some(false))
                .collect()
        })
        .unwrap_or_default();

    let shown = open
        .iter()
        .take(MAX_THREADS)
        .map(|t| {
            let nodes = t
                .pointer("/comments/nodes")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default();
            ReviewThread {
                path: line_field(text(t, "path")),
                line: t
                    .get("line")
                    .and_then(Value::as_u64)
                    .or_else(|| t.get("originalLine").and_then(Value::as_u64)),
                url: nodes
                    .first()
                    .map(|c| line_field(text(c, "url")))
                    .unwrap_or_default(),
                comments: nodes
                    .iter()
                    .take(MAX_COMMENTS_PER_THREAD)
                    .map(|c| ReviewThreadComment {
                        author: line_field(
                            c.pointer("/author/login")
                                .and_then(Value::as_str)
                                .unwrap_or("ghost"),
                        ),
                        body: head_bytes(
                            sanitize_external(text(c, "body")).trim(),
                            MAX_COMMENT_BODY,
                        )
                        .to_string(),
                    })
                    .collect(),
            }
        })
        .collect();
    Ok((shown, open.len(), more))
}

/// Job id of a GitHub Actions check url (`.../actions/runs/{run}/job/{job}`).
pub fn parse_job_id(url: &str) -> Option<u64> {
    let rest = url.strip_prefix("https://github.com/")?;
    let (_, after) = rest.split_once("/actions/runs/")?;
    let (_, job) = after.split_once("/job/")?;
    job.split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

/// A GitHub owner or repository name, safe to place in an API path.
pub(crate) fn is_repo_segment(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('.')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

pub fn parse_issue_list(json: &str) -> VeloxResult<Vec<IssueSummary>> {
    let v: Vec<Value> = serde_json::from_str(json)
        .map_err(|e| VeloxError::Git(format!("Unexpected output from gh: {e}")))?;
    Ok(v.iter()
        .filter_map(|i| {
            Some(IssueSummary {
                number: i.get("number")?.as_u64()?,
                title: line_field(text(i, "title")),
                labels: i
                    .get("labels")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().map(|l| line_field(text(l, "name"))).collect())
                    .unwrap_or_default(),
            })
        })
        .collect())
}

pub fn parse_issue_detail(json: &str) -> VeloxResult<IssueDetail> {
    let v: Value = serde_json::from_str(json)
        .map_err(|e| VeloxError::Git(format!("Unexpected output from gh: {e}")))?;
    let number = v
        .get("number")
        .and_then(Value::as_u64)
        .ok_or_else(|| VeloxError::Git("gh did not return the issue".to_string()))?;
    let body = sanitize_external(text(&v, "body"));
    let body = body.trim();
    Ok(IssueDetail {
        number,
        title: line_field(text(&v, "title")),
        url: line_field(text(&v, "url")),
        body: head_bytes(body, MAX_ISSUE_BODY).to_string(),
        body_truncated: body.len() > MAX_ISSUE_BODY,
    })
}

/// Maps a failed `gh` invocation to a state the UI can explain.
pub fn classify_gh_error(message: &str) -> GhState {
    let m = message.to_ascii_lowercase();
    if m.contains("was not found in path") {
        GhState::GhMissing
    } else if m.contains("gh auth login")
        || m.contains("not logged in")
        || m.contains("http 401")
        || m.contains("bad credentials")
    {
        GhState::NotAuthenticated
    } else if m.contains("no pull requests found") {
        GhState::NoPr
    } else if m.contains("none of the git remotes")
        || m.contains("not a git repository")
        || m.contains("no git remotes")
    {
        GhState::NotGithub
    } else {
        GhState::Error
    }
}

// ---------------------------------------------------------------------------
// gh calls
// ---------------------------------------------------------------------------

/// Repository root when the folder has a GitHub remote.
fn github_root(path: &Path) -> Option<PathBuf> {
    let top = toplevel_dir(path)?;
    find_github_remote(&top)?;
    Some(top)
}

fn stdout_or_error(out: VeloxResult<CommandOutput>) -> Result<String, (GhState, String)> {
    let message = match out {
        Ok(out) if out.success => return Ok(out.stdout_lossy()),
        Ok(out) => out.error_text(),
        Err(err) => err.to_string(),
    };
    let state = classify_gh_error(&message);
    Err((state, line_field(&message)))
}

fn empty_status(state: GhState, message: Option<String>) -> PrStatus {
    PrStatus {
        state,
        message,
        number: 0,
        url: String::new(),
        head_sha: String::new(),
        passed: 0,
        failed: 0,
        running: 0,
        failed_checks: Vec::new(),
        threads: Vec::new(),
        unresolved: 0,
        more_threads: false,
        threads_error: None,
    }
}

pub fn pr_status(path: &Path) -> PrStatus {
    let Some(top) = github_root(path) else {
        return empty_status(GhState::NotGithub, None);
    };
    crate::progress::ci::record_gh_request();
    let view = stdout_or_error(run_gh(
        &top,
        [
            "pr",
            "view",
            "--json",
            "number,url,state,headRefOid,statusCheckRollup",
        ],
        LONG_GIT_TIMEOUT,
    ));
    let parsed = match view {
        Ok(json) => parse_pr_view_with_sha(&json),
        Err((state, message)) => return empty_status(state, Some(message)),
    };
    let (number, url, head_sha, checks) = match parsed {
        Ok(Some(pr)) => pr,
        Ok(None) => return empty_status(GhState::NoPr, None),
        Err(err) => return empty_status(GhState::Error, Some(err.to_string())),
    };

    let checks = if has_repeated_failure(&checks) {
        match checks_in_force(&top, number) {
            Ok(links) => drop_superseded(checks, &links),
            // Showing an old failure is better than hiding a real one.
            Err(_) => checks,
        }
    } else {
        checks
    };

    let count = |o: CheckOutcome| checks.iter().filter(|c| c.outcome == o).count();
    let mut status = empty_status(GhState::Ok, None);
    status.number = number;
    status.head_sha = head_sha;
    status.passed = count(CheckOutcome::Passed);
    status.failed = count(CheckOutcome::Failed);
    status.running = count(CheckOutcome::Running);
    status.failed_checks = checks
        .into_iter()
        .filter(|c| c.outcome == CheckOutcome::Failed)
        .take(MAX_FAILED_CHECKS)
        .collect();

    match review_threads(&top, &url, number) {
        Ok((threads, unresolved, more)) => {
            status.threads = threads;
            status.unresolved = unresolved;
            status.more_threads = more;
        }
        Err(err) => status.threads_error = Some(line_field(&err)),
    }
    status.url = url;
    status
}

/// `gh pr view` lists every run of a check, including those a newer run replaced.
fn has_repeated_failure(checks: &[PrCheck]) -> bool {
    checks.iter().any(|c| {
        c.outcome == CheckOutcome::Failed && checks.iter().filter(|o| o.name == c.name).count() > 1
    })
}

/// Links of the runs that count. `gh pr checks` keeps the newest one per workflow, name and
/// event; the event is not in the output of `gh pr view`, so this cannot be decided from there.
fn checks_in_force(top: &Path, number: u64) -> Result<HashSet<String>, String> {
    crate::progress::ci::record_gh_request();
    let json = stdout_or_error(run_gh(
        top,
        ["pr", "checks", &number.to_string(), "--json", "link"],
        LONG_GIT_TIMEOUT,
    ))
    .map_err(|(_, m)| m)?;
    parse_check_links(&json)
}

fn parse_check_links(json: &str) -> Result<HashSet<String>, String> {
    let list: Vec<Value> = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(list.iter().map(|c| line_field(text(c, "link"))).collect())
}

/// Removes the replaced runs. A check that appears once, or has no link, always stays.
fn drop_superseded(checks: Vec<PrCheck>, in_force: &HashSet<String>) -> Vec<PrCheck> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    for c in &checks {
        *seen.entry(c.name.clone()).or_default() += 1;
    }
    checks
        .into_iter()
        .filter(|c| seen[&c.name] == 1 || c.url.is_empty() || in_force.contains(&c.url))
        .collect()
}

fn review_threads(
    top: &Path,
    pr_url: &str,
    number: u64,
) -> Result<(Vec<ReviewThread>, usize, bool), String> {
    let (owner, repo) =
        parse_pr_repo(pr_url).ok_or_else(|| "Unrecognized pull request URL".to_string())?;
    // `-f` sends a string as is; `-F` types it (and would read a file for a leading `@`).
    let args = [
        "api".to_string(),
        "graphql".to_string(),
        "-f".to_string(),
        format!("query={THREADS_QUERY}"),
        "-f".to_string(),
        format!("owner={owner}"),
        "-f".to_string(),
        format!("name={repo}"),
        "-F".to_string(),
        format!("number={number}"),
    ];
    crate::progress::ci::record_gh_request();
    let json = stdout_or_error(run_gh(top, &args, LONG_GIT_TIMEOUT)).map_err(|(_, m)| m)?;
    parse_threads(&json).map_err(|e| e.to_string())
}

/// Tails of the failed logs for the checks currently failing on the branch PR.
pub fn failed_check_logs(path: &Path, checks: &[PrCheck]) -> Vec<FailedCheckLog> {
    let top = github_root(path);
    let mut logs: Vec<FailedCheckLog> = checks
        .iter()
        .take(MAX_FAILED_CHECKS)
        .map(|check| {
            let result = match (&top, parse_job_id(&check.url)) {
                (Some(top), Some(job)) => job_log(top, &check.url, job),
                _ => Err("No log available: not a GitHub Actions job".to_string()),
            };
            let (log, note) = match result {
                Ok(log) => (log, None),
                Err(note) => (String::new(), Some(note)),
            };
            FailedCheckLog {
                name: line_field(&check.name),
                url: line_field(&check.url),
                log,
                note,
            }
        })
        .collect();
    fit_logs(&mut logs);
    logs
}

fn job_log(top: &Path, url: &str, job: u64) -> Result<String, String> {
    let job_arg = job.to_string();
    crate::progress::ci::record_gh_request();
    let primary = stdout_or_error(run_gh_tail(
        top,
        ["run", "view", "--job", &job_arg, "--log-failed"],
        LONG_GIT_TIMEOUT,
        RAW_LOG_TAIL,
    ));
    let log = match primary {
        Ok(raw) if !raw.trim().is_empty() => strip_log_prefixes(&raw),
        other => {
            // `gh run view` refuses while sibling jobs still run; the job log is already final.
            let (owner, repo) = url
                .split_once("://")
                .and_then(|(_, rest)| {
                    let mut p = rest.split('/').skip(1);
                    Some((p.next()?, p.next()?))
                        .filter(|(o, r)| is_repo_segment(o) && is_repo_segment(r))
                })
                .ok_or_else(|| "No log available".to_string())?;
            let endpoint = format!("repos/{owner}/{repo}/actions/jobs/{job}/logs");
            crate::progress::ci::record_gh_request();
            match stdout_or_error(run_gh_tail(
                top,
                ["api", &endpoint],
                LONG_GIT_TIMEOUT,
                RAW_LOG_TAIL,
            )) {
                Ok(raw) if !raw.trim().is_empty() => strip_log_timestamps(&raw),
                _ => {
                    return Err(match other {
                        Err((_, m)) => format!("Log unavailable: {m}"),
                        Ok(_) => "The log is empty".to_string(),
                    })
                }
            }
        }
    };
    Ok(tail_bytes(&sanitize_external(&log), MAX_LOG_PER_CHECK).to_string())
}

fn issue_list_error(state: GhState, message: Option<String>) -> IssueList {
    IssueList {
        state,
        message,
        issues: Vec::new(),
    }
}

pub fn issue_list(path: &Path, assigned_to_me: bool) -> IssueList {
    let Some(top) = github_root(path) else {
        return issue_list_error(GhState::NotGithub, None);
    };
    let mut args = vec![
        "issue",
        "list",
        "--state",
        "open",
        "--limit",
        ISSUE_LIST_LIMIT,
        "--json",
        "number,title,labels",
    ];
    if assigned_to_me {
        args.extend(["--assignee", "@me"]);
    }
    match stdout_or_error(run_gh(&top, &args, DEFAULT_GIT_TIMEOUT)) {
        Ok(json) => match parse_issue_list(&json) {
            Ok(issues) => IssueList {
                state: GhState::Ok,
                message: None,
                issues,
            },
            Err(err) => issue_list_error(GhState::Error, Some(err.to_string())),
        },
        Err((state, message)) => issue_list_error(state, Some(message)),
    }
}

pub fn issue_detail(path: &Path, number: u64) -> VeloxResult<IssueDetail> {
    let top = github_root(path)
        .ok_or_else(|| VeloxError::Git("No GitHub remote found for this repository".to_string()))?;
    let number = number.to_string();
    let json = stdout_or_error(run_gh(
        &top,
        ["issue", "view", &number, "--json", "number,title,url,body"],
        DEFAULT_GIT_TIMEOUT,
    ))
    .map_err(|(_, m)| VeloxError::Git(m))?;
    parse_issue_detail(&json)
}

#[cfg(test)]
mod tests;
