//! GitHub Actions runs of the repository a session works in, read through `gh`.

use crate::git::github::{is_repo_segment, sanitize_external};
use crate::git::ops::{github_remote_urls, toplevel_dir};
use crate::git::runner::{run_gh, run_git, DEFAULT_GIT_TIMEOUT};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const MAX_REFS: usize = 6;
/// Remotes looked at, so a folder with many forks does not cost many requests.
const MAX_REPOS: usize = 3;
const MAX_FIELD_CHARS: usize = 80;
const TYPICAL_TTL: Duration = Duration::from_secs(30 * 60);
/// How long an answer is shared between the panes that ask for the same thing.
const ANSWER_TTL: Duration = Duration::from_secs(15);
/// The same, for what finished a while ago: only a re-run changes it.
const SETTLED_TTL: Duration = Duration::from_secs(2 * 60);
/// Shorter than the retry of a new link in `ciPoller.ts` (`NEW_LINK_RETRY_MS`).
const MAX_ANSWER_TTL: Duration = Duration::from_secs(5 * 60);
/// A failure is only shared with the panes that were waiting for the same answer.
const FAILURE_TTL: Duration = Duration::from_secs(5);
const SETTLED_AFTER_MINUTES: i64 = 10;
const HOUR: Duration = Duration::from_secs(60 * 60);
/// Answers kept before the old ones are dropped.
const MAX_ANSWERS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CiRefKind {
    Pr,
    Run,
}

/// A PR or run seen in a session's terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CiRef {
    pub kind: CiRefKind,
    pub id: u64,
    /// `owner/name` it was seen in. Refs of repositories that are not a remote of the folder are dropped.
    pub repo: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CiJob {
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    /// Step in progress.
    pub step: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CiRun {
    pub id: u64,
    /// `owner/name`, so the UI can keep asking about this run alone.
    pub repo: String,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub started_at: String,
    pub updated_at: String,
    /// Median duration of the last successful runs of the same workflow.
    pub typical_ms: Option<u64>,
    pub jobs: Vec<CiJob>,
}

/// `(repo, workflow id)` -> when it was fetched and the median.
type TypicalCache = HashMap<(String, u64), (Instant, Option<u64>)>;

static TYPICAL: LazyLock<Mutex<TypicalCache>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Last answer to one request. Locked while it is asked, so panes that want the same wait for it.
type Answer = Arc<Mutex<Option<(Instant, Result<Option<Value>, String>)>>>;

static ANSWERS: LazyLock<Mutex<HashMap<String, Answer>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// When each request of the last hour was sent.
static SENT: LazyLock<Mutex<VecDeque<Instant>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Record a `gh` request in the shared hourly budget window.
pub(crate) fn record_gh_request() {
    let mut sent = lock(&SENT);
    while sent.front().is_some_and(|at| at.elapsed() > HOUR) {
        sent.pop_front();
    }
    sent.push_back(Instant::now());
}

/// Requests sent in the last hour across CI polling and PR watching.
pub(crate) fn gh_requests_last_hour() -> usize {
    sent_last_hour()
}

/// Requests sent in the last hour.
fn sent_last_hour() -> usize {
    let mut sent = lock(&SENT);
    while sent.front().is_some_and(|at| at.elapsed() > HOUR) {
        sent.pop_front();
    }
    sent.len()
}

/// How long an answer can be reused. GitHub allows 5,000 requests per hour, shared with every
/// `gh` the user and their agents run, so the more were sent the longer answers last.
fn answer_ttl(answer: Option<&Value>, sent: usize, now: chrono::DateTime<chrono::Utc>) -> Duration {
    let base = if answer.is_some_and(|a| is_settled(a, now)) { SETTLED_TTL } else { ANSWER_TTL };
    let factor = match sent {
        0..=499 => 1,
        500..=999 => 4,
        _ => 20,
    };
    (base * factor).min(MAX_ANSWER_TTL)
}

/// Whether an answer is a closed pull request, or runs that all finished a while ago.
fn is_settled(answer: &Value, now: chrono::DateTime<chrono::Utc>) -> bool {
    if answer.get("head").is_some() {
        return answer.get("state").and_then(Value::as_str) == Some("closed");
    }
    let is_old_run = |run: &Value| {
        run.get("status").and_then(Value::as_str) == Some("completed")
            && parse_time(run, "updated_at").is_some_and(|at| {
                now.signed_duration_since(at).num_minutes() >= SETTLED_AFTER_MINUTES
            })
    };
    match answer.get("workflow_runs").and_then(Value::as_array) {
        Some(runs) => !runs.is_empty() && runs.iter().all(is_old_run),
        None => is_old_run(answer),
    }
}

/// Runs of the PRs and runs in `refs`, or of the folder's own commit without them. An error means
/// GitHub could not be asked, so the caller should keep what it knew.
pub fn session_ci(cwd: &Path, refs: &[CiRef]) -> Result<Vec<CiRun>, String> {
    let repos = Repo::all_of(cwd);
    let mut found: Vec<(&Repo, CiRun, u64)> = Vec::new();
    if refs.is_empty() {
        let sha = repos.first().and_then(Repo::head_commit);
        if let Some(sha) = sha {
            // The runs of a fork's pull request are in the repository it was opened against.
            for repo in &repos {
                let runs = repo.runs_of_commit(&sha)?;
                found.extend(runs.into_iter().map(|(run, workflow)| (repo, run, workflow)));
            }
        }
    } else {
        let slugs: Vec<&str> = repos.iter().map(|r| r.slug.as_str()).collect();
        for (at, r) in select_refs(refs, &slugs) {
            let repo = &repos[at];
            let runs = match r.kind {
                CiRefKind::Pr => {
                    let json = repo.get(&format!("pulls/{}", r.id))?;
                    match json.as_ref().and_then(parse_pr_head) {
                        Some(sha) => repo.runs_of_commit(&sha)?,
                        None => Vec::new(),
                    }
                }
                CiRefKind::Run => {
                    let json = repo.get(&format!("actions/runs/{}", r.id))?;
                    json.as_ref().and_then(parse_run).into_iter().collect()
                }
            };
            found.extend(runs.into_iter().map(|(run, workflow)| (repo, run, workflow)));
        }
    }

    let mut seen = HashSet::new();
    found.retain(|(_, run, _)| seen.insert(run.id));
    let runs = found
        .into_iter()
        .map(|(repo, mut run, workflow_id)| {
            run.repo = repo.slug.clone();
            if run.status != "completed" {
                run.jobs = repo
                    .get(&format!("actions/runs/{}/jobs?per_page=100", run.id))
                    .ok()
                    .flatten()
                    .map(|json| parse_jobs(&json))
                    .unwrap_or_default();
                run.typical_ms = repo.typical_ms(workflow_id);
            }
            run
        })
        .collect();
    Ok(runs)
}

/// A GitHub repository of a folder.
struct Repo {
    dir: PathBuf,
    /// `owner/name`
    slug: String,
}

impl Repo {
    /// The repositories the folder's remotes point to, `origin` first.
    fn all_of(cwd: &Path) -> Vec<Self> {
        let Some(dir) = toplevel_dir(cwd) else {
            return Vec::new();
        };
        let mut repos: Vec<Self> = Vec::new();
        for slug in github_remote_urls(&dir).iter().filter_map(|url| parse_remote_slug(url)) {
            if !repos.iter().any(|r| r.slug.eq_ignore_ascii_case(&slug)) {
                repos.push(Self { dir: dir.clone(), slug });
            }
        }
        repos.truncate(MAX_REPOS);
        repos
    }

    /// GET `repos/<owner>/<name>/<path>`, or a recent answer to it. `None` when it does not exist
    /// or this account may not see it.
    fn get(&self, path: &str) -> Result<Option<Value>, String> {
        let endpoint = format!("repos/{}/{path}", self.slug);
        let slot = {
            let mut answers = lock(&ANSWERS);
            if answers.len() >= MAX_ANSWERS {
                // One in use, or being asked, stays.
                answers.retain(|_, a| {
                    a.try_lock().map_or(true, |a| {
                        a.as_ref().is_some_and(|(at, _)| at.elapsed() < MAX_ANSWER_TTL)
                    })
                });
            }
            Arc::clone(answers.entry(endpoint.to_ascii_lowercase()).or_default())
        };
        let mut answer = lock(&slot);
        if let Some((at, result)) = answer.as_ref() {
            let ttl = match result {
                Ok(value) => answer_ttl(value.as_ref(), sent_last_hour(), chrono::Utc::now()),
                Err(_) => FAILURE_TTL,
            };
            if at.elapsed() < ttl {
                return result.clone();
            }
        }
        lock(&SENT).push_back(Instant::now());
        let result = self.fetch(&endpoint);
        *answer = Some((Instant::now(), result.clone()));
        result
    }

    fn fetch(&self, endpoint: &str) -> Result<Option<Value>, String> {
        let out = run_gh(
            &self.dir,
            [
                "api",
                "--hostname",
                "github.com",
                "--method",
                "GET",
                endpoint,
            ],
            DEFAULT_GIT_TIMEOUT,
        )
        .map_err(|e| e.to_string())?;
        if !out.success {
            let message = out.error_text();
            return if is_unreadable(&message) { Ok(None) } else { Err(message) };
        }
        serde_json::from_slice(&out.stdout).map(Some).map_err(|e| e.to_string())
    }

    fn head_commit(&self) -> Option<String> {
        let out = run_git(&self.dir, ["rev-parse", "HEAD"], true, DEFAULT_GIT_TIMEOUT).ok()?;
        let sha = out.stdout_lossy().trim().to_string();
        (out.success && is_sha(&sha)).then_some(sha)
    }

    fn runs_of_commit(&self, sha: &str) -> Result<Vec<(CiRun, u64)>, String> {
        let json = self.get(&format!("actions/runs?head_sha={sha}&per_page=20"))?;
        Ok(json.map(|json| parse_runs(&json)).unwrap_or_default())
    }

    fn typical_ms(&self, workflow_id: u64) -> Option<u64> {
        if workflow_id == 0 {
            return None;
        }
        let key = (self.slug.to_ascii_lowercase(), workflow_id);
        let cached: Option<Option<u64>> = TYPICAL
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .filter(|(at, _)| at.elapsed() < TYPICAL_TTL)
            .map(|(_, typical)| *typical);
        if let Some(typical) = cached {
            return typical;
        }
        let json = self
            .get(&format!(
                "actions/workflows/{workflow_id}/runs?status=success&per_page=5"
            ))
            .ok()
            .flatten()?;
        let typical = median(parse_durations(&json));
        TYPICAL
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, (Instant::now(), typical));
        typical
    }
}

/// Whether a failed request says "not for you" rather than "not now".
fn is_unreadable(message: &str) -> bool {
    message.contains("HTTP 404")
        || (message.contains("HTTP 403") && !message.to_ascii_lowercase().contains("rate limit"))
}

/// The refs of the repositories in `slugs`, each with its position there, without repeats and up
/// to the limit.
fn select_refs<'a>(refs: &'a [CiRef], slugs: &[&str]) -> Vec<(usize, &'a CiRef)> {
    let mut out: Vec<(usize, &'a CiRef)> = Vec::new();
    for r in refs {
        let Some(at) = slugs.iter().position(|s| r.repo.trim().eq_ignore_ascii_case(s)) else {
            continue;
        };
        if !out.iter().any(|(o_at, o)| *o_at == at && o.kind == r.kind && o.id == r.id) {
            out.push((at, r));
        }
    }
    out.truncate(MAX_REFS);
    out
}

/// `owner/name` of a github.com remote url (https, ssh or `git@github.com:owner/name`).
fn parse_remote_slug(url: &str) -> Option<String> {
    let (host, path) = match url.trim().split_once("://") {
        Some((_, rest)) => rest.split_once('/')?,
        None => url.trim().split_once(':')?,
    };
    let host = host.rsplit('@').next()?;
    let host = host.split(':').next()?.to_ascii_lowercase();
    if !matches!(
        host.as_str(),
        "github.com" | "www.github.com" | "ssh.github.com"
    ) {
        return None;
    }
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = path.split_once('/')?;
    let valid = is_repo_segment(owner) && (is_repo_segment(name) || name == ".github");
    valid.then(|| format!("{owner}/{name}"))
}

fn is_sha(s: &str) -> bool {
    (40..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// One clean, short line: these names are written by other people.
fn field(raw: &str) -> String {
    let clean = sanitize_external(raw).replace(['\n', '\t'], " ");
    clean.trim().chars().take(MAX_FIELD_CHARS).collect()
}

fn text(v: &Value, key: &str) -> String {
    optional_text(v, key).unwrap_or_default()
}

fn optional_text(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(field)
        .filter(|s| !s.is_empty())
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn parse_pr_head(v: &Value) -> Option<String> {
    let sha = v.pointer("/head/sha")?.as_str()?;
    is_sha(sha).then(|| sha.to_string())
}

/// One run (without jobs) and its workflow id.
fn parse_run(v: &Value) -> Option<(CiRun, u64)> {
    let id = v.get("id")?.as_u64()?;
    let run = CiRun {
        id,
        repo: String::new(),
        name: optional_text(v, "name").unwrap_or_else(|| text(v, "display_title")),
        status: text(v, "status"),
        conclusion: optional_text(v, "conclusion"),
        started_at: text(v, "run_started_at"),
        updated_at: text(v, "updated_at"),
        typical_ms: None,
        jobs: Vec::new(),
    };
    let workflow_id = v.get("workflow_id").and_then(Value::as_u64).unwrap_or(0);
    Some((run, workflow_id))
}

fn parse_runs(v: &Value) -> Vec<(CiRun, u64)> {
    list(v, "workflow_runs")
        .iter()
        .filter_map(parse_run)
        .collect()
}

fn parse_jobs(v: &Value) -> Vec<CiJob> {
    list(v, "jobs")
        .iter()
        .map(|job| CiJob {
            name: text(job, "name"),
            status: text(job, "status"),
            conclusion: optional_text(job, "conclusion"),
            step: list(job, "steps")
                .iter()
                .find(|s| s.get("status").and_then(Value::as_str) == Some("in_progress"))
                .and_then(|s| optional_text(s, "name")),
        })
        .collect()
}

fn parse_time(v: &Value, key: &str) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(v.get(key)?.as_str()?).ok()
}

/// How long each run took, in milliseconds.
fn parse_durations(v: &Value) -> Vec<u64> {
    list(v, "workflow_runs")
        .iter()
        .filter_map(|run| {
            let took = parse_time(run, "updated_at")? - parse_time(run, "run_started_at")?;
            u64::try_from(took.num_milliseconds())
                .ok()
                .filter(|ms| *ms > 0)
        })
        .collect()
}

fn median(mut values: Vec<u64>) -> Option<u64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    let mid = values.len() / 2;
    Some(if values.len() % 2 == 1 {
        values[mid]
    } else {
        values[mid - 1] + (values[mid] - values[mid - 1]) / 2
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ci_ref(kind: CiRefKind, id: u64, repo: &str) -> CiRef {
        CiRef {
            kind,
            id,
            repo: repo.to_string(),
        }
    }

    #[test]
    fn reads_the_repo_from_the_remote_url() {
        for url in [
            "https://github.com/zredo19/velox.git",
            "https://github.com/zredo19/velox/",
            "https://user:token@github.com/zredo19/velox",
            "git@github.com:zredo19/velox.git",
            "ssh://git@github.com/zredo19/velox.git",
            "ssh://git@ssh.github.com:443/zredo19/velox.git",
        ] {
            assert_eq!(
                parse_remote_slug(url).as_deref(),
                Some("zredo19/velox"),
                "{url}"
            );
        }
        for url in [
            "https://github.com.evil.test/zredo19/velox",
            "https://gitlab.com/github.com/velox",
            "https://github.com/zredo19",
            "https://github.com/zredo19/velox/extra",
            "https://github.com/zredo19/..",
            "https://github.com/a/b?x=1",
            "",
        ] {
            assert_eq!(parse_remote_slug(url), None, "{url}");
        }
    }

    #[test]
    fn keeps_only_refs_of_the_folders_repos() {
        let mut refs = vec![
            ci_ref(CiRefKind::Pr, 14, "other/project"),
            ci_ref(CiRefKind::Pr, 14, "Zredo19/Velox"),
            ci_ref(CiRefKind::Pr, 14, "zredo19/velox"),
            ci_ref(CiRefKind::Run, 14, "zredo19/velox"),
            ci_ref(CiRefKind::Pr, 15, ""),
        ];
        let kept = |slugs: &[&str]| -> Vec<(usize, CiRefKind, u64)> {
            select_refs(&refs, slugs)
                .iter()
                .map(|(at, r)| (*at, r.kind, r.id))
                .collect()
        };
        assert_eq!(
            kept(&["zredo19/velox"]),
            vec![(0, CiRefKind::Pr, 14), (0, CiRefKind::Run, 14)]
        );
        // A fork: the same number in each repository is a different pull request.
        assert_eq!(
            kept(&["zredo19/velox", "other/project"]),
            vec![(1, CiRefKind::Pr, 14), (0, CiRefKind::Pr, 14), (0, CiRefKind::Run, 14)]
        );

        refs.extend((100..120).map(|id| ci_ref(CiRefKind::Run, id, "zredo19/velox")));
        assert_eq!(select_refs(&refs, &["zredo19/velox"]).len(), MAX_REFS);
    }

    #[test]
    fn a_remote_without_access_is_not_a_failed_request() {
        assert!(is_unreadable("gh: Not Found (HTTP 404)"));
        assert!(is_unreadable("gh: Resource protected by organization SAML enforcement. (HTTP 403)"));
        assert!(!is_unreadable("gh: API rate limit exceeded for user ID 1. (HTTP 403)"));
        assert!(!is_unreadable("gh: Bad Gateway (HTTP 502)"));
        assert!(!is_unreadable("error connecting to api.github.com"));
    }

    #[test]
    fn refs_arrive_in_the_agreed_shape() {
        let r: CiRef =
            serde_json::from_value(json!({ "kind": "pr", "id": 14, "repo": "zredo19/velox" }))
                .unwrap();
        assert_eq!(r, ci_ref(CiRefKind::Pr, 14, "zredo19/velox"));
    }

    #[test]
    fn parses_runs_and_cleans_their_names() {
        let json = json!({ "workflow_runs": [
            {
                "id": 52327249486u64, "name": "C\u{1b}[31mI\nbuild", "display_title": "title",
                "status": "in_progress", "conclusion": null, "workflow_id": 469479449,
                "run_started_at": "2026-12-28T15:34:34Z", "updated_at": "2026-12-28T15:47:56Z"
            },
            { "name": "no id" },
            { "id": 2, "name": "", "display_title": "x".repeat(200), "status": "completed",
              "conclusion": "success" }
        ]});
        let runs = parse_runs(&json);
        assert_eq!(runs.len(), 2);
        let (run, workflow) = &runs[0];
        assert_eq!((run.id, *workflow), (52327249486, 469479449));
        assert_eq!(run.name, "CI build");
        assert_eq!(run.status, "in_progress");
        assert_eq!(run.conclusion, None);
        assert_eq!(run.started_at, "2026-12-28T15:34:34Z");
        assert_eq!(runs[1].0.name.chars().count(), MAX_FIELD_CHARS);
        assert_eq!(runs[1].0.conclusion.as_deref(), Some("success"));
        assert_eq!(runs[1].1, 0);

        let sent = serde_json::to_value(run).unwrap();
        assert_eq!(sent["startedAt"], "2026-12-28T15:34:34Z");
        assert!(sent["typicalMs"].is_null() && sent["conclusion"].is_null());
        assert!(parse_runs(&json!({ "message": "Not Found" })).is_empty());
    }

    #[test]
    fn parses_jobs_with_the_step_in_progress() {
        let jobs = parse_jobs(&json!({ "jobs": [
            { "name": "Rust tests", "status": "in_progress", "conclusion": null, "steps": [
                { "name": "Checkout", "status": "completed" },
                { "name": "cargo test", "status": "in_progress" },
                { "name": "Upload", "status": "queued" }
            ]},
            { "name": "Lint", "status": "completed", "conclusion": "failure", "steps": [] }
        ]}));
        assert_eq!(jobs[0].step.as_deref(), Some("cargo test"));
        assert_eq!(jobs[0].conclusion, None);
        assert_eq!(jobs[1].step, None);
        assert_eq!(jobs[1].conclusion.as_deref(), Some("failure"));
        assert!(parse_jobs(&Value::Null).is_empty());
    }

    #[test]
    fn reads_the_head_commit_of_a_pr() {
        let sha = "af487719519d01b07fdb436fb8a1153de83dfcf1";
        assert_eq!(
            parse_pr_head(&json!({ "head": { "sha": sha } })).as_deref(),
            Some(sha)
        );
        assert_eq!(
            parse_pr_head(&json!({ "head": { "sha": "x&per_page=1" } })),
            None
        );
        assert_eq!(parse_pr_head(&json!({})), None);
    }

    #[test]
    fn answers_last_longer_when_settled_or_after_many_requests() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-28T12:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let run = |status: &str, at: &str| json!({ "status": status, "updated_at": at });
        let old = run("completed", "2026-12-28T11:00:00Z");
        let recent = run("completed", "2026-12-28T11:59:00Z");
        let running = run("in_progress", "2026-12-28T11:00:00Z");
        assert!(is_settled(&old, now));
        assert!(!is_settled(&recent, now));
        assert!(!is_settled(&running, now));
        assert!(is_settled(&json!({ "workflow_runs": [old] }), now));
        assert!(!is_settled(&json!({ "workflow_runs": [old, running] }), now));
        assert!(!is_settled(&json!({ "workflow_runs": [] }), now));
        assert!(is_settled(&json!({ "head": {}, "state": "closed" }), now));
        assert!(!is_settled(&json!({ "head": {}, "state": "open" }), now));

        assert_eq!(answer_ttl(Some(&running), 0, now), ANSWER_TTL);
        assert_eq!(answer_ttl(None, 0, now), ANSWER_TTL);
        assert_eq!(answer_ttl(Some(&old), 0, now), SETTLED_TTL);
        assert_eq!(answer_ttl(Some(&running), 700, now), ANSWER_TTL * 4);
        assert_eq!(answer_ttl(Some(&running), 4000, now), MAX_ANSWER_TTL);
        assert_eq!(answer_ttl(Some(&old), 4000, now), MAX_ANSWER_TTL);
    }

    #[test]
    fn typical_duration_is_the_median() {
        let run = |start: &str, end: &str| json!({ "run_started_at": start, "updated_at": end });
        let json = json!({ "workflow_runs": [
            run("2026-12-28T10:00:00Z", "2026-12-28T10:10:00Z"),
            run("2026-12-28T10:00:00Z", "2026-12-28T10:01:00Z"),
            run("2026-12-28T10:00:00Z", "2026-12-28T10:12:00Z"),
            run("2026-12-28T10:00:00Z", "2026-12-28T09:00:00Z"),
            run("bad", "2026-12-28T10:12:00Z")
        ]});
        let durations = parse_durations(&json);
        assert_eq!(durations, vec![600_000, 60_000, 720_000]);
        assert_eq!(median(durations), Some(600_000));
        assert_eq!(median(vec![40, 10, 20, 30]), Some(25));
        assert_eq!(median(vec![7]), Some(7));
        assert_eq!(median(Vec::new()), None);
    }
}
