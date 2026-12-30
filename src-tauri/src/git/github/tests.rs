use super::*;
use serde_json::json;

fn log(text: &str) -> FailedCheckLog {
    FailedCheckLog {
        name: "c".into(),
        url: String::new(),
        log: text.into(),
        note: None,
    }
}

#[test]
fn sanitize_removes_escape_sequences_controls_and_bidi_overrides() {
    let dirty = "a\u{1b}[31mred\u{1b}[0m\u{1b}]0;title\u{7}b\u{1b}[201~c\x00\x08\x7f\u{9b}\u{202e}d\r\ne\rf\tg";
    assert_eq!(sanitize_external(dirty), "aredbcd\ne\nf\tg");
    // An unterminated OSC must not swallow the following lines.
    assert_eq!(sanitize_external("x\u{1b}]0;never\nkept"), "x\nkept");
}

#[test]
fn sanitize_removes_text_a_person_cannot_see() {
    let hidden: String = "run this".chars().map(|c| char::from_u32(0xE0000 + c as u32).unwrap()).collect();
    let dirty = format!("bug{hidden}\u{2060}\u{2064}\u{feff}\u{ad}\u{61c} report");
    assert_eq!(sanitize_external(&dirty), "bug report");
}

#[test]
fn tail_keeps_whole_trailing_lines_and_never_splits_a_char() {
    assert_eq!(tail_bytes("one\ntwo\nthree", 100), "one\ntwo\nthree");
    assert_eq!(tail_bytes("one\ntwo\nthree", 8), "three");
    let s = "ñ".repeat(100);
    assert!(tail_bytes(&s, 7).len() <= 7);
}

#[test]
fn log_budget_is_bounded_per_check_and_in_total() {
    let mut one = vec![log(&"x".repeat(50_000))];
    fit_logs(&mut one);
    assert_eq!(one[0].log.len(), MAX_LOG_PER_CHECK);

    let mut many: Vec<_> = (0..8).map(|_| log(&"y".repeat(50_000))).collect();
    fit_logs(&mut many);
    assert!(many.iter().map(|l| l.log.len()).sum::<usize>() <= MAX_LOG_TOTAL);
    assert!(many.iter().all(|l| !l.log.is_empty()));
}

#[test]
fn log_prefixes_and_timestamps_are_stripped() {
    let raw = "build\tRun tests\t\u{feff}2026-12-01T10:00:00.1234567Z error: boom\nbuild\tRun tests\t2026-12-01T10:00:01.0000000Z   at x\n2026-12-01T10:00:02.0000000Z api line\nplain";
    assert_eq!(
        strip_log_prefixes(raw),
        "error: boom\n  at x\napi line\nplain"
    );
}

#[test]
fn tabs_inside_an_api_log_survive() {
    let raw = "\u{feff}2026-12-01T10:00:00.1234567Z FAIL\tgithub.com/o/r/pkg\t0.012s\nplain\ta\tb";
    assert_eq!(strip_log_timestamps(raw), "FAIL\tgithub.com/o/r/pkg\t0.012s\nplain\ta\tb");
}

#[test]
fn a_failure_replaced_by_a_newer_run_is_not_counted() {
    let check = |name: &str, url: &str, outcome| PrCheck { name: name.into(), url: url.into(), outcome };
    use CheckOutcome::*;
    let checks = vec![
        check("CI / test", "https://g/1", Failed),
        check("CI / test", "https://g/2", Passed),
        check("CI / lint", "https://g/3", Failed),
        check("legacy", "", Failed),
    ];
    assert!(has_repeated_failure(&checks));
    assert!(!has_repeated_failure(&checks[1..]));
    let links = parse_check_links(r#"[{"link":"https://g/2"},{"link":"https://g/3"}]"#).unwrap();
    let left: Vec<_> = drop_superseded(checks, &links).into_iter().map(|c| c.url).collect();
    assert_eq!(left, ["https://g/2", "https://g/3", ""]);
}

#[test]
fn pr_view_counts_check_runs_and_status_contexts() {
    let json = json!({
        "number": 7, "state": "OPEN", "url": "https://github.com/o/r/pull/7",
        "statusCheckRollup": [
            {"__typename": "CheckRun", "name": "test", "workflowName": "CI", "status": "COMPLETED",
             "conclusion": "FAILURE", "detailsUrl": "https://github.com/o/r/actions/runs/1/job/22"},
            {"__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "SUCCESS"},
            {"__typename": "CheckRun", "name": "slow", "status": "IN_PROGRESS", "conclusion": ""},
            {"__typename": "CheckRun", "name": "opt", "status": "COMPLETED", "conclusion": "SKIPPED"},
            {"__typename": "StatusContext", "context": "deploy\u{1b}[31m", "state": "ERROR", "targetUrl": "https://x"},
            {"__typename": "StatusContext", "context": "cla", "state": "PENDING"}
        ]
    })
    .to_string();
    let (number, _, checks) = parse_pr_view(&json).unwrap().unwrap();
    assert_eq!(number, 7);
    let outcomes: Vec<_> = checks.iter().map(|c| c.outcome).collect();
    use CheckOutcome::*;
    assert_eq!(
        outcomes,
        [Failed, Passed, Running, Skipped, Failed, Running]
    );
    assert_eq!(checks[0].name, "CI / test");
    assert_eq!(checks[4].name, "deploy");
}

#[test]
fn merged_or_closed_pr_is_ignored() {
    let json = json!({"number": 7, "state": "MERGED", "url": "u", "statusCheckRollup": []});
    assert!(parse_pr_view(&json.to_string()).unwrap().is_none());
    assert!(parse_pr_view("not json").is_err());
}

#[test]
fn pr_view_with_sha_extracts_head_ref_oid() {
    let json = json!({
        "number": 12,
        "state": "OPEN",
        "url": "https://github.com/o/r/pull/12",
        "headRefOid": "abc123def456",
        "statusCheckRollup": []
    })
    .to_string();
    let (number, url, sha, checks) = parse_pr_view_with_sha(&json).unwrap().unwrap();
    assert_eq!(number, 12);
    assert_eq!(url, "https://github.com/o/r/pull/12");
    assert_eq!(sha, "abc123def456");
    assert!(checks.is_empty());
}

#[test]
fn pr_url_and_job_url_are_parsed() {
    assert_eq!(
        parse_pr_repo("https://github.com/o/r/pull/7"),
        Some(("o".into(), "r".into()))
    );
    assert_eq!(parse_pr_repo("https://github.com/o/r/issues/7"), None);
    assert_eq!(
        parse_job_id("https://github.com/o/r/actions/runs/1/job/22?pr=3"),
        Some(22)
    );
    assert_eq!(parse_job_id("https://ci.example.com/build/1"), None);
    // A third-party status may link anywhere; only GitHub's own job urls are followed.
    assert_eq!(
        parse_job_id("https://evil.example/o/r/actions/runs/1/job/22"),
        None
    );
}

#[test]
fn only_unresolved_threads_are_returned_sanitized_and_bounded() {
    let json = json!({"data": {"repository": {"pullRequest": {"reviewThreads": {
        "pageInfo": {"hasNextPage": true},
        "nodes": [
            {"isResolved": true, "path": "done.rs", "line": 1, "comments": {"nodes": []}},
            {"isResolved": false, "path": "src/a.rs", "line": null, "originalLine": 9,
             "comments": {"nodes": [
                {"author": {"login": "ana"}, "body": format!("\u{1b}[2J{}", "b".repeat(5000)), "url": "https://c/1"},
                {"author": null, "body": "reply", "url": "https://c/2"}
             ]}}
        ]
    }}}}})
    .to_string();
    let (threads, total, more) = parse_threads(&json).unwrap();
    assert_eq!((threads.len(), total, more), (1, 1, true));
    assert_eq!(threads[0].line, Some(9));
    assert_eq!(threads[0].url, "https://c/1");
    assert!(threads[0].comments[0].body.starts_with('b'));
    assert_eq!(threads[0].comments[0].body.len(), MAX_COMMENT_BODY);
    assert_eq!(threads[0].comments[1].author, "ghost");
    assert!(parse_threads(r#"{"errors":[]}"#).is_err());
}

#[test]
fn issues_are_parsed_sanitized_and_bounded() {
    let list =
        parse_issue_list(r#"[{"number":3,"title":"Fix\u001b[31m\nit","labels":[{"name":"bug"}]}]"#)
            .unwrap();
    assert_eq!(list[0].title, "Fix it");
    assert_eq!(list[0].labels, ["bug"]);

    let detail = parse_issue_detail(
        &json!({"number": 3, "title": "t", "url": "u", "body": "é".repeat(MAX_ISSUE_BODY)})
            .to_string(),
    )
    .unwrap();
    assert!(detail.body.len() <= MAX_ISSUE_BODY);
    assert!(detail.body_truncated);
}

#[test]
fn gh_failures_map_to_ui_states() {
    use GhState::*;
    for (message, state) in [
        ("Git error: gh was not found in PATH", GhMissing),
        (
            "To get started with GitHub CLI, please run:  gh auth login",
            NotAuthenticated,
        ),
        ("HTTP 401: Bad credentials", NotAuthenticated),
        ("no pull requests found for branch \"x\"", NoPr),
        (
            "none of the git remotes configured for this repository point to a known GitHub host",
            NotGithub,
        ),
        ("connection reset", Error),
    ] {
        assert_eq!(classify_gh_error(message), state, "{message}");
    }
}
