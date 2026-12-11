//! Worktree slugging and root path allocation.

use std::path::{Path, PathBuf};

/// Maximum ASCII slug length for a worktree folder segment (per Lane I contract).
pub const MAX_SLUG_LEN: usize = 40;

/// Converts an arbitrary title or branch name into a lowercase ASCII hyphenated slug
/// capped at 40 characters. Falls back to `"task"` when no alphanumeric characters remain.
pub fn slugify(raw: &str) -> String {
    let stripped = raw
        .trim()
        .strip_prefix("velox/")
        .or_else(|| raw.trim().strip_prefix("velox\\"))
        .unwrap_or(raw.trim());

    let mut out = String::with_capacity(MAX_SLUG_LEN);
    let mut prev_dash = true; // prevents leading hyphen

    for ch in stripped.chars() {
        let mapped = match ch {
            'a'..='z' | '0'..='9' => Some(ch),
            'A'..='Z' => Some(ch.to_ascii_lowercase()),
            // Common Spanish/Latin accented letters -> plain ASCII
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' => Some('a'),
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => Some('e'),
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => Some('i'),
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' => Some('o'),
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => Some('u'),
            'ñ' | 'Ñ' => Some('n'),
            'ç' | 'Ç' => Some('c'),
            _ => None,
        };

        if let Some(c) = mapped {
            if out.len() >= MAX_SLUG_LEN {
                break;
            }
            out.push(c);
            prev_dash = false;
        } else if !prev_dash {
            if out.len() + 1 >= MAX_SLUG_LEN {
                break;
            }
            out.push('-');
            prev_dash = true;
        }
    }

    while out.ends_with('-') {
        out.pop();
    }

    if out.is_empty() {
        "task".to_string()
    } else {
        out
    }
}

/// Resolves the root folder where Velox creates worktrees.
/// Empty config -> `%USERPROFILE%\.velox\worktrees` (outside OneDrive by design).
pub fn resolve_worktree_root(configured: &str) -> PathBuf {
    let trimmed = configured.trim();
    if !trimmed.is_empty() {
        return PathBuf::from(trimmed);
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".velox")
        .join("worktrees")
}

/// Picks a unique directory `<worktree_root>\<repo_slug>\<slug>` (appending `-2`, `-3`, … if needed),
/// keeping the final folder name <= 40 ASCII chars.
pub fn allocate_unique_worktree_path(
    worktree_root: &Path,
    repo_root: &Path,
    raw_label: &str,
) -> PathBuf {
    let repo_name = repo_root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo");
    let repo_slug = slugify(repo_name);
    let base_slug = slugify(raw_label);
    let repo_dir = worktree_root.join(repo_slug);

    let first = repo_dir.join(&base_slug);
    if !first.exists() {
        return first;
    }

    for n in 2u32..10_000 {
        let suffix = format!("-{n}");
        let max_prefix = MAX_SLUG_LEN.saturating_sub(suffix.len());
        let prefix = base_slug
            .get(..max_prefix.min(base_slug.len()))
            .unwrap_or(&base_slug)
            .trim_end_matches('-');
        let candidate_name = if prefix.is_empty() {
            format!("task{suffix}")
        } else {
            format!("{prefix}{suffix}")
        };
        let candidate = repo_dir.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }

    repo_dir.join(format!("task-{}", &uuid::Uuid::new_v4().to_string()[..8]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_normalizes_case_accents_punctuation_and_length() {
        assert_eq!(slugify("velox/Arreglar Login!"), "arreglar-login");
        assert_eq!(slugify("  Añadir página   de cambios  "), "anadir-pagina-de-cambios");
        assert_eq!(slugify("feat/fix___BUG#42"), "feat-fix-bug-42");
        assert_eq!(slugify("///---***"), "task");
        let long = slugify("this-is-a-very-long-branch-name-that-exceeds-forty-characters-by-far");
        assert!(long.len() <= MAX_SLUG_LEN);
        assert!(!long.ends_with('-'));
        assert!(long.is_ascii());
    }

    #[test]
    fn allocate_unique_worktree_path_appends_numeric_suffix_on_collision() {
        let root = std::env::temp_dir().join(format!("velox-slug-test-{}", uuid::Uuid::new_v4()));
        let repo = PathBuf::from(r"C:\Projects\My Repo");
        let p1 = allocate_unique_worktree_path(&root, &repo, "velox/fix-auth");
        assert!(p1.ends_with(Path::new("my-repo").join("fix-auth")));

        std::fs::create_dir_all(&p1).unwrap();
        let p2 = allocate_unique_worktree_path(&root, &repo, "velox/fix-auth");
        assert!(p2.ends_with(Path::new("my-repo").join("fix-auth-2")));

        std::fs::create_dir_all(&p2).unwrap();
        let p3 = allocate_unique_worktree_path(&root, &repo, "velox/fix-auth");
        assert!(p3.ends_with(Path::new("my-repo").join("fix-auth-3")));

        let _ = std::fs::remove_dir_all(&root);
    }
}
