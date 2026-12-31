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
  - Automatic cleanup helpers in `src-tauri/src/git/cleanup.rs` verify a worktree is integrated into the default branch, has no active git operation markers (9 markers), no submodules, no non-disposable changes (ignores `.atl/.skill-registry.cache.json` and `.atl/skill-registry.md`, both when tracked-and-modified and when inside an ignored `.atl/` folder, while still refusing any other file or subfolder in `.atl/`), and no non-rebuildable ignored files (allows 14 folder names such as `node_modules`, `target`, `dist`, `.codegraph`).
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
  - Background watcher `PrWatchService` (`src-tauri/src/pr_watch/mod.rs`, pure logic in `src-tauri/src/pr_watch/logic.rs`) keeps **one entry per open PR** (not per session or panel), so tracking continues even when `ChangesPanel` is closed.
  - All `gh` requests from `src-tauri/src/git/github.rs` and `src-tauri/src/progress/ci.rs` share one sliding hourly budget (`record_gh_request` / `gh_requests_last_hour`).
  - Poll intervals (`poll_interval`): `30` s while checks run or during the first `5` min with no checks (`ACTIVE_POLL_SECS`), `180` s once checks settle (`SETTLED_POLL_SECS`, keeps noticing new review threads and commits), scaled `2x` at `>= 500` requests/hour and `4x` at `>= 1000`, with exponential error backoff up to `900` s (`MAX_ERROR_BACKOFF_SECS`). Stops tracking when `state` is `noPr` (merged/closed), `notGithub`, or `ghMissing` (`should_stop_watching`).
  - Automatic sends wait until no check of the commit is running, so one attempt covers all its failures, and only include GitHub Actions jobs: checks of other services have no log to work from and stay with the user. A session counts as idle by its screen (`detect_screen_activity`), not by its stored status, and sessions that handed over (`relayed_to`) or are relaying are skipped.
  - When `prWatch.enabled` is `true` and checks fail, `decide_action` delivers sanitized, `>`-quoted failed check logs (never review comments) to the owning non-shell session only when `Idle` (waits if busy; wakes via `wake_session_headless` if sleeping/exited). - Deduplicates by `(head_sha, check)` (capping persisted keys per PR at `MAX_SENT_KEYS = 40`), caps automatic attempts at `2` (`MAX_AUTO_ATTEMPTS`), and persists counters in `pr-watch.json` across restarts. The automatic prompt explicitly instructs the agent to fix and commit, and NOT to push or merge.
  - Notifies once per commit when all checks are green and no review thread is open (`is_pr_ready`), or when `2` automatic attempts are exhausted with failures remaining. The backend emits `pr-watch-notice`; `useAttentionNotifications` shows it in the interface language.
  - `PrStatusRow` reads watcher state via `pr_watch_list` and subscribes to `pr-watch-updated` instead of polling on its own; its refresh button calls `pr_watch_refresh`. It keeps the manual **Fix** button (`handleFix`) for review comments.
- **Settings:** `prWatch.enabled` (default `true`, `[prWatch]` table in `config.toml`; serde default so older configs still load).
- **Code:** `src-tauri/src/pr_watch/mod.rs`, `src-tauri/src/pr_watch/logic.rs`, `src/components/changes/PrStatusRow.tsx`, `src/lib/githubPrompts.ts`, `src/lib/ciPoller.ts`, `src-tauri/src/git/github.rs`, `src-tauri/src/progress/ci.rs`, `src-tauri/src/commands/git.rs`.
- **Tests:** `tests/githubPrompts.test.ts`; unit tests in `src-tauri/src/pr_watch/logic.rs` and `src-tauri/src/git/github/tests.rs`.
- **Works like this (what the Fix button sends):**
  - Shown only when `prNeedsFix(status)` (`status.state === "ok" && (status.failed > 0 || status.unresolved > 0)`) and the session's active agent is not `"shell"`.
  - Clicking **Fix** (`handleFix`) re-fetches `git_pr_status` via `load()` and aborts if `!fresh || !prNeedsFix(fresh)`.
  - If `fresh.failedChecks.length > 0`, calls `git_pr_failed_logs(cwd, fresh.failedChecks)`. For each GitHub Actions job URL (`.../actions/runs/{run}/job/{job}`), it runs `gh run view --job <job> --log-failed` (stripping `job\tstep\t` columns and ISO timestamps) and falls back to `gh api repos/<owner>/<repo>/actions/jobs/<job>/logs` (stripping timestamps). Raw output is tailed to `256 KiB` (`RAW_LOG_TAIL`), then `fit_logs` caps each log at `MAX_LOG_PER_CHECK` `6 KiB` and shares `MAX_LOG_TOTAL` `20 KiB` across all failed checks.
  - Builds the prompt with `formatPrFixPrompt`:
    1. Intro line with sanitized PR URL + untrusted-content warning line.
    2. `checks:` section (if any logs): `- <name> (<url>)` followed by `>`-quoted log tail or `noLog` + note.
    3. `comments:` section (if any threads): `- <path[:line]> (<url>)` followed by `>`-quoted `<author>: <body>` lines up to `MAX_PROMPT_COMMENT_CHARS` `16000`, plus an omitted count line if `unresolved > included`.
  - Delivers via `send_external_prompt_to_session(session.id, prompt)` which refuses `shell` sessions, runs `github::sanitize_external`, and calls `send_review_to_session` (bracketed paste + `CHUNK_DELAY_MS`).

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
| `pr_watch_list` | Tauri command returning the cached background PR watcher entries. |
| `pr_watch_refresh` | Tauri command forcing one background watcher refresh for a repo/branch path. |
| `pr-watch-updated` | Tauri event emitted when any watched PR's visible state changes. |
| `pr-watch-notice` | Tauri event emitted once per commit when a watched PR becomes ready (green checks, no open review threads) or exhausts automatic attempts with failures remaining. |
| `git_pr_failed_logs` | Tauri command fetching and capping failed GitHub Actions job logs (6 KiB/check, 20 KiB total). |
| `gh_issue_list` | Tauri command listing up to 100 open GitHub issues (optionally `--assignee @me`). |
| `gh_issue_detail` | Tauri command fetching and sanitizing one issue's title, URL, and body (max 8 KiB). |
| `send_external_prompt_to_session` | Tauri command sanitizing untrusted GitHub text and delivering it to a live non-shell session. |
| `queue_first_prompt` | Tauri command queueing a sanitized initial prompt for a newly created non-shell agent session. |
| `list_spawn_requests` | Tauri command listing pending agent spawn approval tickets. |
| `respond_spawn_request` | Tauri command accepting or rejecting one spawn approval ticket. |
| `respond_spawn_requests_batch` | Tauri command accepting or rejecting multiple spawn approval tickets sequentially. |
| `git.worktreeRoot` | Config key (`[git]` table, serde camelCase `worktreeRoot`) overriding `%USERPROFILE%\.velox\worktrees`. |
| `prWatch.enabled` | Config key (`[prWatch]` table, default `true`) toggling automatic PR follow-up for failed checks. |

## Limits and gotchas
- `PrStatusRow` reads the backend `pr_watch` service instead of polling on its own. Automatic follow-up only sends failed CI check logs (never review comments) when `prWatch.enabled` is `true`, and stops after `2` attempts per PR (`pr-watch.json`).
- `PrStatusRow` keeps the manual **Fix** button (`handleFix`) to send review comments only when the user clicks.
- `PrStatusRow` uses `send_external_prompt_to_session`, which drops `control` and `invisible` bytes via `sanitize_external` before bracketed-paste delivery.
- `git_pr_status` only inspects the first `100` review threads and first `20` comments per thread; `moreThreads` indicates unread pages.
- `git_pr_failed_logs` only works for GitHub Actions job URLs (`.../actions/runs/{run}/job/{job}`). External CI checks return `"No log available: not a GitHub Actions job"`.
- `git_merge_into_base` refuses to switch branches or touch a dirty main checkout; the user must have the main checkout clean and on `base_branch`.
- `remove_session_worktree` uses `git branch -D` after its own `count_unmerged_commits` check rather than `git branch -d`, because `-d` only checks the main checkout's current branch and upstream.
- `ChangesPanel` and `BrowserPane` are mutually exclusive on the right edge (`App.tsx`).
