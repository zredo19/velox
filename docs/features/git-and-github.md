# Git and GitHub

Creates and safely cleans up isolated git worktree sessions, inspects working-tree changes and diffs, delivers line-level review comments to agents, commits, merges into the base branch, creates pull requests, monitors PR checks and review threads, sends failed CI logs and unresolved threads back to the agent, and starts sessions from GitHub issues.

## Features

### Worktree Sessions and Safe Removal
- **What it does:** Inside the agent launcher, `WorktreeLauncherSection` detects git repositories (debounced 180 ms), lets the user create a new branch/worktree based on any local branch (prefilled as `velox/<slug>`), and optionally pick a GitHub issue. Closing a worktree session opens `CloseWorktreeDialog` with dirty-file and unmerged-commit counts.
- **Works like this:**
  - Worktrees are created under `<worktreeRoot>/<repo_slug>/<slug>` (empty `git.worktreeRoot` defaults to `%USERPROFILE%\.velox\worktrees`). Slugs are lowercase ASCII, Spanish accents folded, max `40` chars (`MAX_SLUG_LEN`), with `-2`, `-3`, ... suffixes on collision.
  - Validates branch names with `git check-ref-format --branch` and requires at least one commit on `HEAD`.
  - If `VELOX_CONFIG_DIR` is set (isolated secondary Velox instance), the worktree is marked with `velox-keep` in its git admin dir so the main instance's automatic cleanup ignores it.
  - On removal (`remove_session_worktree`): `keep` mode writes `velox-keep` and closes the tab. `delete` mode checks `git_worktree_removal_preview` first, refuses uncommitted changes unless `discardUncommitted` is true, sleeps the PTY first to release Windows CWD handles, removes the worktree (`REMOVE_WORKTREE_TIMEOUT` `600` s), retries `remove_dir_all` 15 × 200 ms (leaving `.velox-removing` on failure), and only deletes the branch if every commit exists on another local/remote branch or `deleteUnmergedBranch` is explicitly true.
  - Automatic cleanup helpers in `src-tauri/src/git/cleanup.rs` verify a worktree is integrated into the default branch, has no active git operation markers (9 markers), no submodules, no non-disposable changes (ignores `.atl/.skill-registry.cache.json` and `.atl/skill-registry.md`), and no non-rebuildable ignored files (allows 14 folder names such as `node_modules`, `target`, `dist`, `.codegraph`).
  - Subprocess timeouts (`src-tauri/src/git/runner.rs`): `DEFAULT_GIT_TIMEOUT` `15` s, `LONG_GIT_TIMEOUT` `45` s, `MAX_CAPTURE_BYTES` `4 MiB`, `CREATE_NO_WINDOW`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `GIT_OPTIONAL_LOCKS=0` on read-only commands.
- **Settings:** `git.worktreeRoot` (default `""`, meaning `%USERPROFILE%\.velox\worktrees`).
- **Code:** `src/components/changes/WorktreeLauncherSection.tsx`, `src/components/changes/CloseWorktreeDialog.tsx`, `src/components/changes/WorktreeBranchChip.tsx`, `src/lib/gitReview.ts`, `src-tauri/src/git/ops.rs`, `src-tauri/src/git/slug.rs`, `src-tauri/src/git/cleanup.rs`, `src-tauri/src/git/runner.rs`, `src-tauri/src/commands/git.rs`.
- **Tests:** `tests/gitReview.test.ts`; unit tests in `src-tauri/src/git/ops.rs`, `src-tauri/src/git/slug.rs`, `src-tauri/src/git/cleanup_tests.rs`, `src-tauri/src/git/runner.rs`.

### Changes Panel, Diff Review Comments, and Commit
- **What it does:** Right-hand drawer showing changed and untracked files, line-by-line unified diff viewer, multi-line review comments (Click a line, `Shift+Click` to extend a range on the same side), Send Review button, and Commit box. Toggle with `Ctrl+Shift+D`.
- **Works like this:**
  - Refreshes when opened, on session change, manually, and automatically when the active session transitions `working -> idle` (`shouldRefreshChangesOnActivity`, no background polling).
  - Untracked files synthesize all-added diffs up to `512 KiB` (`MAX_UNTRACKED_DIFF_BYTES`); leading `8192` bytes are sniffed for NUL to detect binaries.
  - Review comments accumulate per session and reset on session switch. `formatReviewPrompt` formats `- <file>:<line[-end]>[ (removed)] — <body>` and sends via `send_review_to_session` (bracketed paste + `CHUNK_DELAY_MS` using `team::delivery::build_task_input`).
  - `git_commit` stages either specified relative files or `git add -A` and runs `git commit -m` (never `--no-verify`).
  - Publishes `--velox-right-dock` CSS variable so floating inboxes sit left of the panel.
- **Code:** `src/components/changes/ChangesPanel.tsx`, `src/components/changes/DiffViewer.tsx`, `src/lib/gitReview.ts`, `src-tauri/src/git/diff.rs`, `src-tauri/src/git/ops.rs`, `src-tauri/src/commands/git.rs`.
- **Tests:** `tests/gitReview.test.ts`; unit tests in `src-tauri/src/git/diff.rs`.

### Merge into Base and Create Pull Request
- **What it does:** `Phase2ActionsBar` inside the Changes panel offers two-step confirmed buttons to merge a worktree branch into its base branch or push and open a GitHub PR with `gh`.
- **Works like this:**
  - `git_merge_into_base` runs `git merge --no-ff` inside `repo_root` only when the main checkout is already on `base_branch` and has 0 dirty files. On conflict/error it immediately runs `git merge --abort`.
  - `git_pr_info` checks `gh --version` and looks for a `github.com` remote (`origin` preferred).
  - `git_create_pr` pushes `git push -u <remote> HEAD`, then runs `gh pr create` with `--base` (optional) and either `--title`/`--body` or `--fill`. Returns the PR URL and refreshes `PrStatusRow`.
- **Code:** `src/components/changes/Phase2ActionsBar.tsx`, `src-tauri/src/git/ops.rs`, `src-tauri/src/commands/git.rs`.
- **Tests:** unit tests in `src-tauri/src/git/ops.rs`.

### Pull Request Status Polling and Fix Button
- **What it does:** `PrStatusRow` inside the Changes panel shows `PR #<n>` link, passed/failed/running check counts, unresolved review thread count, a manual refresh button, and a **Fix** button when checks fail or threads remain unresolved.
- **Works like this (backend):**
  - `git_pr_status` runs `gh pr view --json number,url,state,statusCheckRollup`. Only `OPEN` PRs return `state: "ok"`.
  - If a failed check name appears more than once, it runs `gh pr checks <number> --json link` to drop superseded runs (falling back to showing all if that fails).
  - Unresolved review threads are fetched via `gh api graphql` (`first: 100` threads, `first: 20` comments each), capped at `MAX_THREADS` `30` shown and `MAX_COMMENTS_PER_THREAD` `10` per thread (`MAX_COMMENT_BODY` `2 KiB`, `MAX_LINE_FIELD` `300`).
  - Failed checks are capped at `MAX_FAILED_CHECKS` `12`.
  - `GhState` values: `ok`, `ghMissing`, `notAuthenticated`, `notGithub`, `noPr`, `error`. Rows hide when state is `noPr`, `notGithub`, or `ghMissing`.
- **Works like this (polling & when it stops):**
  - `PrStatusRow` is mounted only while `ChangesPanel` is open and `session && snapshot?.isRepo`. Closing the panel unmounts it, clears the timeout, and increments `seqRef` so in-flight responses are discarded.
  - On mount or when `refreshKey` (`${snapshot.branch}:${prRefresh}`) changes, `watchedSinceRef` resets to `Date.now()` and `load()` fetches immediately.
  - After every fetch finishes (including thrown errors, tracked via `fetches` state), a `useEffect` calls `shouldPollPr(status, document.visibilityState === "visible", Date.now() - watchedSinceRef.current)`. If `true`, it schedules a single `setTimeout(load, PR_POLL_MS)` where `PR_POLL_MS` is `30000` ms (30 s).
  - A `visibilitychange` listener re-runs scheduling immediately, so hiding the window cancels polling and showing it again resumes.
  - **Polling stops** (`shouldPollPr` returns `false`) when any of: the panel closes/unmounts; the window is hidden; `status` is `null`; `status.state` is `noPr`, `notGithub`, `ghMissing`, or `notAuthenticated`; or `status.state === "ok"` with `running === 0` AND either at least one check exists (`passed + failed + running > 0`) or `watchedMs >= PR_WAIT_FOR_CHECKS_MS` (`300000` ms = 5 min).
  - **Polling continues** when: `status.state === "error"`; `status.state === "ok"` with `running > 0`; or `status.state === "ok"` with zero checks (`passed + failed + running === 0`) and `watchedMs < 5 min`.
  - Manual refresh calls `load()` directly without resetting `watchedSinceRef`.
  - Separate from `PrStatusRow`, the progress strip uses `CiPoller` (`src/lib/ciPoller.ts`): `ACTIVE_POLL_MS` `20000`, `IDLE_POLL_MS` `60000` (only while `working`), `WAITING_POLL_MS` `300000`, `MIN_GAP_MS` `10000`, `NEW_LINK_RETRY_MS` `330000`, `KNOWN_LINK_MS` `3600000`, `MAX_FAILURES` `5`, `RESULT_MS` `20000`.
- **Works like this (what the Fix button sends):**
  - Shown only when `prNeedsFix(status)` (`status.state === "ok" && (status.failed > 0 || status.unresolved > 0)`) and the session's active agent is not `"shell"`.
  - Clicking **Fix** (`handleFix`) re-fetches `git_pr_status` via `load()` and aborts if `!fresh || !prNeedsFix(fresh)`.
  - If `fresh.failedChecks.length > 0`, calls `git_pr_failed_logs(cwd, fresh.failedChecks)`. For each GitHub Actions job URL (`.../actions/runs/{run}/job/{job}`), it runs `gh run view --job <job> --log-failed` (stripping `job\tstep\t` columns and ISO timestamps) and falls back to `gh api repos/<owner>/<repo>/actions/jobs/<job>/logs` (stripping timestamps). Raw output is tailed to `256 KiB` (`RAW_LOG_TAIL`), then `fit_logs` caps each log at `MAX_LOG_PER_CHECK` `6 KiB` and shares `MAX_LOG_TOTAL` `20 KiB` across all failed checks.
  - Builds the prompt with `formatPrFixPrompt`:
    1. Intro line with sanitized PR URL + untrusted-content warning line.
    2. `checks:` section (if any logs): `- <name> (<url>)` followed by `>`-quoted log tail or `noLog` + note.
    3. `comments:` section (if any threads): `- <path[:line]> (<url>)` followed by `>`-quoted `<author>: <body>` lines up to `MAX_PROMPT_COMMENT_CHARS` `16000`, plus an omitted count line if `unresolved > included`.
  - Delivers via `send_external_prompt_to_session(session.id, prompt)` which refuses `shell` sessions, runs `github::sanitize_external`, and calls `send_review_to_session` (bracketed paste + `CHUNK_DELAY_MS`).
- **Code:** `src/components/changes/PrStatusRow.tsx`, `src/lib/githubPrompts.ts`, `src/lib/ciPoller.ts`, `src-tauri/src/git/github.rs`, `src-tauri/src/commands/git.rs`.
- **Tests:** `tests/githubPrompts.test.ts`; unit tests in `src-tauri/src/git/github/tests.rs`.

### GitHub Issues Picker and First Prompt Queue
- **What it does:** Inside `WorktreeLauncherSection`, `IssuePicker` lists open GitHub issues (`limit 100`, optional "assigned to me" filter), filters locally by space-separated words matching `#number`, title, or labels, prefills branch `issue-<number>-<slug>` and session title (<= 60 chars), and queues the issue prompt for the newly created agent session.
- **Works like this:** `gh_issue_detail` sanitizes and truncates the body at `MAX_ISSUE_BODY` `8 KiB`. `formatIssuePrompt` quotes the issue title and body with `>` prefixes and an untrusted-content warning. `queue_first_prompt` refuses `shell` sessions, sanitizes text, and queues it through `team.queue_initial_prompt`.
- **Code:** `src/components/changes/IssuePicker.tsx`, `src/components/changes/WorktreeLauncherSection.tsx`, `src/lib/githubPrompts.ts`, `src-tauri/src/git/github.rs`, `src-tauri/src/commands/git.rs`.
- **Tests:** `tests/githubPrompts.test.ts`; unit tests in `src-tauri/src/git/github/tests.rs`.

### Spawn Approval Requests (Co-located in `commands/git.rs`)
- **What it does:** `SpawnInbox` and `OrchestrationSettingsSection` live under `src/components/changes/` and handle agent worker spawn approval tickets stored in `TeamHub`.
- **Code:** `src/components/changes/SpawnInbox.tsx`, `src/components/changes/OrchestrationSettingsSection.tsx`, `src-tauri/src/commands/git.rs`.
- **Tests:** none directly in git tests.

## Commands and events

| Name | What it does |
| --- | --- |
| `git_repo_info` | Tauri command returning repo root (main checkout), current branch, local branches, and dirty file count. |
| `create_worktree_session` | Tauri command creating a git worktree/branch and spawning a session inside it (rolls back worktree on spawn failure). |
| `git_changes` | Tauri command returning changed/untracked files and total +/- counts relative to `HEAD`. |
| `git_file_diff` | Tauri command returning structured unified diff hunks (or synthesized diff for untracked files, max 512 KiB). |
| `git_commit` | Tauri command staging specified files (or `git add -A`) and committing without `--no-verify`. |
| `git_worktree_removal_preview` | Tauri command reporting dirty file count and unmerged commits before deleting a worktree. |
| `remove_session_worktree` | Tauri command keeping (`velox-keep`) or deleting a session worktree and optionally discarding changes / unmerged branch. |
| `send_review_to_session` | Tauri command sending formatted review text to a live PTY via bracketed paste. |
| `git_merge_into_base` | Tauri command running `git merge --no-ff` in the clean main checkout on `base_branch` (aborts on conflict). |
| `git_pr_info` | Tauri command checking `gh` CLI availability and `github.com` remote. |
| `git_create_pr` | Tauri command running `git push -u` and `gh pr create` after user confirmation. |
| `git_pr_status` | Tauri command fetching open PR checks (deduplicating superseded runs) and unresolved GraphQL review threads. |
| `git_pr_failed_logs` | Tauri command fetching and capping failed GitHub Actions job logs (6 KiB/check, 20 KiB total). |
| `gh_issue_list` | Tauri command listing up to 100 open GitHub issues (optionally `--assignee @me`). |
| `gh_issue_detail` | Tauri command fetching and sanitizing one issue's title, URL, and body (max 8 KiB). |
| `send_external_prompt_to_session` | Tauri command sanitizing untrusted GitHub text and delivering it to a live non-shell session. |
| `queue_first_prompt` | Tauri command queueing a sanitized initial prompt for a newly created non-shell agent session. |
| `list_spawn_requests` | Tauri command listing pending agent spawn approval tickets. |
| `respond_spawn_request` | Tauri command accepting or rejecting one spawn approval ticket. |
| `respond_spawn_requests_batch` | Tauri command accepting or rejecting multiple spawn approval tickets sequentially. |
| `git.worktreeRoot` | Config key (`[git]` table, serde camelCase `worktreeRoot`) overriding `%USERPROFILE%\.velox\worktrees`. |

## Limits and gotchas
- `PrStatusRow` only polls the open PR when `ChangesPanel` is open and the window is visible. It stops permanently for that mount once checks finish (`running === 0` with at least one check) or after 5 min with no checks. It never polls for new unresolved review threads once checks have settled; the user must click refresh.
- `PrStatusRow` uses `send_external_prompt_to_session`, which drops `control` and `invisible` bytes via `sanitize_external` before bracketed-paste delivery.
- `git_pr_status` only inspects the first `100` review threads and first `20` comments per thread; `moreThreads` indicates unread pages.
- `git_pr_failed_logs` only works for GitHub Actions job URLs (`.../actions/runs/{run}/job/{job}`). External CI checks return `"No log available: not a GitHub Actions job"`.
- `git_merge_into_base` refuses to switch branches or touch a dirty main checkout; the user must have the main checkout clean and on `base_branch`.
- `remove_session_worktree` uses `git branch -D` after its own `count_unmerged_commits` check rather than `git branch -d`, because `-d` only checks the main checkout's current branch and upstream.
- `ChangesPanel` and `BrowserPane` are mutually exclusive on the right edge (`App.tsx`).
