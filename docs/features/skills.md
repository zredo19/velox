# Skills

Manages `SKILL.md` agent skills from a curated embedded catalog, GitHub URLs, or local folders. Keeps a canonical copy in Velox's config directory and safely syncs managed copies across detected agent directories without touching user-created skills.

## Features

### Curated Catalog and Overview
- **What it does:** Lives inside the Connectors hub (`SkillsView`, `SkillDetailView`). Lists curated catalog skills, Velox-managed installed skills, externally discovered user skills, and detected agent targets with per-agent counts.
- **Works like this:** `src-tauri/src/skills/catalog.json` embeds 20 curated skills (8 featured, 15 official) across 7 populated categories (`coding`, `devops`, `docs`, `frontend`, `design`, `productivity`, `testing`; `custom` is assigned to GitHub, local, and discovered skills).
  - Target detection scans:
    - `claude`: `$CLAUDE_CONFIG_DIR/skills` if set, else `~/.claude/skills` (when `.claude.json` or `.claude/` exists).
    - `claude:<profile>`: `~/.claude-<profile>/skills`.
    - `antigravity`: `~/.agents/skills` (write), plus read-only discovery in `~/.gemini/antigravity/skills`.
    - `codex`: `~/.codex/skills`.
    - `opencode`: `~/.config/opencode/skills`.
  - Skills installed outside Velox (missing a `.velox-managed` marker) appear with `origin: "discovered"`, `managed: false`, and `removable: false`.
  - External skills are parsed leniently so a draft `SKILL.md` never breaks the overview.
- **Code:** `src/components/connectors/skills/SkillsView.tsx`, `src/components/connectors/skills/SkillDetailView.tsx`, `src/components/connectors/skills/SkillBits.tsx`, `src/components/connectors/skills/SkillMarkdown.tsx`, `src/components/connectors/skills/skillsHelpers.ts`, `src/lib/skillsApi.ts`, `src/lib/skillsTypes.ts`, `src-tauri/src/skills/catalog.rs`, `src-tauri/src/skills/catalog.json`, `src-tauri/src/skills/manager.rs`, `src-tauri/src/skills/targets.rs`, `src-tauri/src/commands/skills.rs`.
- **Tests:** `tests/skills.test.ts`, `tests/skillsHub.test.ts`; unit tests in `src-tauri/src/skills/catalog.rs`, `src-tauri/src/skills/manager.rs`, `src-tauri/src/skills/targets.rs`.

### Install from Catalog, GitHub, or Local Folder
- **What it does:** Users can install curated skills directly, paste a GitHub repository/tree/blob URL, or pick a local folder containing `SKILL.md`, selecting which agent targets receive the skill.
- **Works like this:**
  - Canonical store: `%APPDATA%\velox\skills\<id>\` with registry at `%APPDATA%\velox\skills.json`. Reinstalling the exact same GitHub URL or canonical local folder path reuses its id; otherwise a unique slug (`[a-z0-9-]`, max 56 chars from `slugify_skill_id`, valid id max 64 chars) is allocated with `-2`, `-3`, ... suffixes.
  - GitHub URLs must match `https://github.com/<owner>/<repo>`, `/tree/<ref>[/<path>...]`, or `/blob/<ref>/[<path>/]SKILL.md` (no query strings, fragments, credentials, backslashes, or `..`; max URL length `512`). Uses `reqwest` with a `15` s HTTP timeout.
  - GitHub downloads fetch recursively via the Contents API and skip `.git`, `.DS_Store`, symlinks, and submodules; file downloads must start with `https://raw.githubusercontent.com/`. If the Contents API returns HTTP 403 (rate limit), it falls back to downloading only `SKILL.md` from `raw.githubusercontent.com`.
  - Bundle validation limits (`src-tauri/src/skills/parser.rs`): `MAX_SKILL_TOTAL_BYTES` `5 MiB`, `MAX_SKILL_FILES` `100`, `MAX_SKILL_MD_BYTES` `512 KiB`, `MAX_DIR_DEPTH` `8`, relative path max `240` chars. Rejects symlinks, traversal, Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`), `.git`, and `.velox-managed` inside source bundles.
  - `SKILL.md` requires YAML frontmatter delimited by `---` with non-empty single-line `name` (<= 120 chars) and non-empty `description`. Supports quoted strings, folded/literal multiline blocks (`>`, `>-`, `|`, `|-`), and indented continuations.
- **Code:** `src/components/connectors/skills/InstallSkillDialog.tsx`, `src-tauri/src/skills/github.rs`, `src-tauri/src/skills/parser.rs`, `src-tauri/src/skills/manager.rs`, `src-tauri/src/commands/skills.rs`.
- **Tests:** unit tests in `src-tauri/src/skills/github.rs`, `src-tauri/src/skills/parser.rs`, `src-tauri/src/skills/manager.rs`.

### Safe Multi-Agent Sync, Toggle, Preview, and Remove
- **What it does:** Toggle which agents have an installed Velox-managed skill active without deleting it from Velox's canonical store; preview `SKILL.md` frontmatter, Markdown body, and bundled file list; uninstall managed skills.
- **Works like this:**
  - Every directory Velox writes into an agent's skills folder contains a JSON `.velox-managed` marker (`managedBy: "velox"`, `skillId`, `installedAt`).
  - `install_to_target` refuses to overwrite a symlink or an existing directory lacking a valid `.velox-managed` marker.
  - `remove_from_target` deletes only directories with a valid `.velox-managed` marker.
  - `set_skill_targets` copies from the canonical store to newly checked targets and removes managed copies from unchecked targets.
  - `read_skill_content` reads from the canonical store first, then discovered external copies on disk, and finally fetches a raw `SKILL.md` preview from `raw.githubusercontent.com` for uninstalled catalog entries (avoiding GitHub API quota).
- **Code:** `src-tauri/src/skills/targets.rs`, `src-tauri/src/skills/manager.rs`, `src-tauri/src/commands/skills.rs`, `src/components/connectors/skills/SkillDetailView.tsx`.
- **Tests:** unit tests in `src-tauri/src/skills/targets.rs`, `src-tauri/src/skills/manager.rs`.

## Commands and events

| Name | What it does |
| --- | --- |
| `list_skills` | Tauri command returning catalog, Velox-managed skills, discovered external skills, and detected agent targets. |
| `install_catalog_skill` | Tauri command downloading a curated catalog skill from GitHub and syncing it to `targets`. |
| `install_skill_from_github` | Tauri command validating a GitHub URL, downloading its bundle (with raw `SKILL.md` fallback on 403), and syncing to `targets`. |
| `install_skill_from_folder` | Tauri command validating and copying a local skill folder containing `SKILL.md` into the canonical store and `targets`. |
| `set_skill_targets` | Tauri command enabling/disabling a Velox-managed skill per agent target without removing its canonical copy. |
| `remove_skill` | Tauri command removing a Velox-managed skill from all agent folders (only `.velox-managed` copies) and the canonical store. |
| `read_skill_content` | Tauri command returning parsed `SKILL.md` frontmatter, body, raw text, and file list (local, discovered, or raw GitHub preview). |

## Limits and gotchas
- Skills are not a standalone modal; they are reached through the Skills section inside the Connectors hub (`Ctrl+Shift+K`).
- GitHub API rate limiting (HTTP 403) silently degrades multi-file skill downloads to `SKILL.md` only.
- There are no skill-specific config keys in `config.toml`; paths derive from `velox_config_dir()` (`skills/` and `skills.json`) and `CLAUDE_CONFIG_DIR`.
- The lightweight YAML frontmatter parser only handles top-level keys; nested maps are skipped.
- Discovered external skills show `file_count: 1` and only `SKILL.md` in `read_skill_content` even if their folder holds additional files.
- Non-Tauri `pnpm dev` uses an in-memory mock (`createSkillsMock`) seeded from `src-tauri/src/skills/catalog.json` plus one fake discovered skill (`team-conventions`).
