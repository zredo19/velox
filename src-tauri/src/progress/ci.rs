//! GitHub Actions runs of the repository a session works in, read through `gh`.

use crate::git::github::{is_repo_segment, sanitize_external};
use crate::git::ops::{find_github_remote, toplevel_dir};
use crate::git::runner::{run_gh, run_git, DEFAULT_GIT_TIMEOUT};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const MAX_REFS: usize = 6;
const MAX_FIELD_CHARS: usize = 80;
const TYPICAL_TTL: Duration = Duration::from_secs(30 * 60);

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
    /// `owner/name` it was seen in. Only used to drop refs of other repositories.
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

pub fn session_ci(cwd: &Path, refs: &[CiRef]) -> Vec<CiRun> {
    let Some(repo) = Repo::of(cwd) else {
        return Vec::new();
    };
    let mut found: Vec<(CiRun, u64)> = Vec::new();
    if refs.is_empty() {
        if let Some(sha) = repo.head_commit() {
            found = repo.runs_of_commit(&sha);
        }
    } else {
        for r in select_refs(refs, &repo.slug) {
            match r.kind {
                CiRefKind::Pr => {
                    let sha = repo
                        .get(&format!("pulls/{}", r.id))
                        .and_then(|json| parse_pr_head(&json));
                    if let Some(sha) = sha {
                        found.extend(repo.runs_of_commit(&sha));
                    }
                }
                CiRefKind::Run => found.extend(
                    repo.get(&format!("actions/runs/{}", r.id))
                        .and_then(|json| parse_run(&json)),
                ),
            }
        }
    }

    let mut seen = HashSet::new();
    found.retain(|(run, _)| seen.insert(run.id));
    found
        .into_iter()
        .map(|(mut run, workflow_id)| {
            if run.status != "completed" {
                run.jobs = repo
                    .get(&format!("actions/runs/{}/jobs?per_page=100", run.id))
                    .map(|json| parse_jobs(&json))
                    .unwrap_or_default();
                run.typical_ms = repo.typical_ms(workflow_id);
            }
            run
        })
        .collect()
}

/// The GitHub repository of a folder.
struct Repo {
    dir: PathBuf,
    /// `owner/name`
    slug: String,
}

impl Repo {
    fn of(cwd: &Path) -> Option<Self> {
        let dir = toplevel_dir(cwd)?;
        let (_, url) = find_github_remote(&dir)?;
        let slug = parse_remote_slug(&url)?;
        Some(Self { dir, slug })
    }

    /// GET `repos/<owner>/<name>/<path>`.
    fn get(&self, path: &str) -> Option<Value> {
        let endpoint = format!("repos/{}/{path}", self.slug);
        let out = run_gh(
            &self.dir,
            [
                "api",
                "--hostname",
                "github.com",
                "--method",
                "GET",
                endpoint.as_str(),
            ],
            DEFAULT_GIT_TIMEOUT,
        )
        .ok()?;
        if !out.success {
            return None;
        }
        serde_json::from_slice(&out.stdout).ok()
    }

    fn head_commit(&self) -> Option<String> {
        let out = run_git(&self.dir, ["rev-parse", "HEAD"], true, DEFAULT_GIT_TIMEOUT).ok()?;
        let sha = out.stdout_lossy().trim().to_string();
        (out.success && is_sha(&sha)).then_some(sha)
    }

    fn runs_of_commit(&self, sha: &str) -> Vec<(CiRun, u64)> {
        self.get(&format!("actions/runs?head_sha={sha}&per_page=20"))
            .map(|json| parse_runs(&json))
            .unwrap_or_default()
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
        let json = self.get(&format!(
            "actions/workflows/{workflow_id}/runs?status=success&per_page=5"
        ))?;
        let typical = median(parse_durations(&json));
        TYPICAL
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, (Instant::now(), typical));
        typical
    }
}

/// The refs of `slug`, without repeats, up to the limit.
fn select_refs<'a>(refs: &'a [CiRef], slug: &str) -> Vec<&'a CiRef> {
    let mut out: Vec<&'a CiRef> = Vec::new();
    for r in refs {
        let known = out.iter().any(|o| o.kind == r.kind && o.id == r.id);
        if !known && r.repo.trim().eq_ignore_ascii_case(slug) {
            out.push(r);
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
    fn keeps_only_refs_of_this_repo() {
        let mut refs = vec![
            ci_ref(CiRefKind::Pr, 14, "other/project"),
            ci_ref(CiRefKind::Pr, 14, "Zredo19/Velox"),
            ci_ref(CiRefKind::Pr, 14, "zredo19/velox"),
            ci_ref(CiRefKind::Run, 14, "zredo19/velox"),
            ci_ref(CiRefKind::Pr, 15, ""),
        ];
        let kept: Vec<_> = select_refs(&refs, "zredo19/velox")
            .iter()
            .map(|r| (r.kind, r.id))
            .collect();
        assert_eq!(kept, vec![(CiRefKind::Pr, 14), (CiRefKind::Run, 14)]);

        refs.extend((100..120).map(|id| ci_ref(CiRefKind::Run, id, "zredo19/velox")));
        assert_eq!(select_refs(&refs, "zredo19/velox").len(), MAX_REFS);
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
