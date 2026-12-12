//! Unified diff parser and untracked-file diff synthesizer.
//! Produces structured hunks and line numbers so the frontend never parses raw diff text.

use crate::git::{GitDiffHunk, GitDiffLine, GitDiffLineKind, GitFileDiff};
use std::fs::File;
use std::io::Read;
use std::path::Path;

/// Max raw bytes read when synthesizing a diff for an untracked file (512 KiB).
const MAX_UNTRACKED_DIFF_BYTES: usize = 512 * 1024;
/// Number of leading bytes scanned for NUL to detect binary untracked files.
const BINARY_SNIFF_BYTES: usize = 8192;

/// Parses a single-file unified diff emitted by `git diff -U3 ...` into structured hunks.
pub fn parse_unified_diff(path: &str, raw: &str, truncated: bool) -> GitFileDiff {
    let mut old_path: Option<String> = None;
    let mut is_binary = false;
    let mut additions: u32 = 0;
    let mut deletions: u32 = 0;
    let mut hunks: Vec<GitDiffHunk> = Vec::new();

    let mut current_hunk: Option<GitDiffHunk> = None;
    let mut old_line_no: u32 = 0;
    let mut new_line_no: u32 = 0;

    for raw_line in raw.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);

        if line.starts_with("Binary files ") || line == "GIT binary patch" {
            is_binary = true;
            continue;
        }
        if let Some(rest) = line.strip_prefix("rename from ") {
            old_path = Some(rest.to_string());
            continue;
        }
        if line.starts_with("@@ ") {
            if let Some(hunk) = current_hunk.take() {
                hunks.push(hunk);
            }
            if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(line) {
                old_line_no = old_start;
                new_line_no = new_start;
                current_hunk = Some(GitDiffHunk {
                    header: line.to_string(),
                    old_start,
                    old_lines,
                    new_start,
                    new_lines,
                    lines: Vec::new(),
                });
            }
            continue;
        }

        let Some(hunk) = current_hunk.as_mut() else {
            continue;
        };

        if let Some(content) = line.strip_prefix('+') {
            additions = additions.saturating_add(1);
            hunk.lines.push(GitDiffLine {
                kind: GitDiffLineKind::Add,
                old_line: None,
                new_line: Some(new_line_no),
                content: content.to_string(),
            });
            new_line_no = new_line_no.saturating_add(1);
        } else if let Some(content) = line.strip_prefix('-') {
            deletions = deletions.saturating_add(1);
            hunk.lines.push(GitDiffLine {
                kind: GitDiffLineKind::Delete,
                old_line: Some(old_line_no),
                new_line: None,
                content: content.to_string(),
            });
            old_line_no = old_line_no.saturating_add(1);
        } else if let Some(content) = line.strip_prefix(' ') {
            hunk.lines.push(GitDiffLine {
                kind: GitDiffLineKind::Context,
                old_line: Some(old_line_no),
                new_line: Some(new_line_no),
                content: content.to_string(),
            });
            old_line_no = old_line_no.saturating_add(1);
            new_line_no = new_line_no.saturating_add(1);
        } else if line.starts_with('\\') {
            hunk.lines.push(GitDiffLine {
                kind: GitDiffLineKind::Meta,
                old_line: None,
                new_line: None,
                content: line.to_string(),
            });
        }
    }

    if let Some(hunk) = current_hunk.take() {
        hunks.push(hunk);
    }

    GitFileDiff {
        path: path.to_string(),
        old_path,
        is_binary,
        truncated,
        additions,
        deletions,
        hunks,
    }
}

/// Parses `@@ -old_start[,old_lines] +new_start[,new_lines] @@...`
fn parse_hunk_header(header: &str) -> Option<(u32, u32, u32, u32)> {
    let rest = header.strip_prefix("@@ ")?;
    let end_idx = rest.find(" @@")?;
    let range_part = &rest[..end_idx];
    let mut parts = range_part.split_whitespace();
    let old_part = parts.next()?.strip_prefix('-')?;
    let new_part = parts.next()?.strip_prefix('+')?;

    let (old_start, old_lines) = parse_range(old_part)?;
    let (new_start, new_lines) = parse_range(new_part)?;
    Some((old_start, old_lines, new_start, new_lines))
}

fn parse_range(part: &str) -> Option<(u32, u32)> {
    if let Some((start, count)) = part.split_once(',') {
        Some((start.parse().ok()?, count.parse().ok()?))
    } else {
        Some((part.parse().ok()?, 1))
    }
}

/// Synthesizes an all-added `GitFileDiff` for an untracked file on disk.
pub fn synthesize_untracked_diff(rel_path: &str, full_path: &Path) -> GitFileDiff {
    let Ok(mut file) = File::open(full_path) else {
        return GitFileDiff {
            path: rel_path.to_string(),
            old_path: None,
            is_binary: false,
            truncated: false,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
        };
    };

    let mut buf = Vec::new();
    let mut limited = (&mut file).take((MAX_UNTRACKED_DIFF_BYTES + 1) as u64);
    let _ = limited.read_to_end(&mut buf);

    let truncated = buf.len() > MAX_UNTRACKED_DIFF_BYTES;
    if truncated {
        buf.truncate(MAX_UNTRACKED_DIFF_BYTES);
    }

    let sniff_len = buf.len().min(BINARY_SNIFF_BYTES);
    if buf[..sniff_len].contains(&0) {
        return GitFileDiff {
            path: rel_path.to_string(),
            old_path: None,
            is_binary: true,
            truncated: false,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
        };
    }

    if buf.is_empty() {
        return GitFileDiff {
            path: rel_path.to_string(),
            old_path: None,
            is_binary: false,
            truncated: false,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
        };
    }

    let text = String::from_utf8_lossy(&buf);
    let raw_lines: Vec<&str> = text.lines().collect();
    let count = raw_lines.len() as u32;
    let lines: Vec<GitDiffLine> = raw_lines
        .into_iter()
        .enumerate()
        .map(|(idx, content)| GitDiffLine {
            kind: GitDiffLineKind::Add,
            old_line: None,
            new_line: Some((idx + 1) as u32),
            content: content.to_string(),
        })
        .collect();

    GitFileDiff {
        path: rel_path.to_string(),
        old_path: None,
        is_binary: false,
        truncated,
        additions: count,
        deletions: 0,
        hunks: vec![GitDiffHunk {
            header: format!("@@ -0,0 +1,{count} @@"),
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: count,
            lines,
        }],
    }
}

/// Counts text lines in an untracked file without reading the whole file into a String.
/// Returns `(line_count, is_binary)`.
pub fn count_untracked_file_lines(full_path: &Path) -> (u32, bool) {
    let Ok(mut file) = File::open(full_path) else {
        return (0, false);
    };
    let mut chunk = [0u8; 8192];
    let mut first_chunk = true;
    let mut total_bytes: usize = 0;
    let mut newlines: u32 = 0;
    let mut last_byte: Option<u8> = None;

    loop {
        match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let slice = &chunk[..n];
                if first_chunk {
                    first_chunk = false;
                    if slice.contains(&0) {
                        return (0, true);
                    }
                }
                total_bytes = total_bytes.saturating_add(n);
                for &b in slice {
                    if b == b'\n' {
                        newlines = newlines.saturating_add(1);
                    }
                }
                last_byte = Some(slice[n - 1]);
                if total_bytes >= MAX_UNTRACKED_DIFF_BYTES {
                    break;
                }
            }
            Err(_) => break,
        }
    }

    if total_bytes == 0 {
        return (0, false);
    }
    let lines = if last_byte == Some(b'\n') {
        newlines
    } else {
        newlines.saturating_add(1)
    };
    (lines, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hunks_line_numbers_and_rename() {
        let raw = "\
diff --git a/src/old.ts b/src/new.ts
similarity index 80%
rename from src/old.ts
rename to src/new.ts
--- a/src/old.ts
+++ b/src/new.ts
@@ -10,4 +10,5 @@ fn demo() {
 context line
-removed line
+added line 1
+added line 2
 trailing context
\\ No newline at end of file
";
        let diff = parse_unified_diff("src/new.ts", raw, false);
        assert_eq!(diff.old_path.as_deref(), Some("src/old.ts"));
        assert!(!diff.is_binary);
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.deletions, 1);
        assert_eq!(diff.hunks.len(), 1);

        let lines = &diff.hunks[0].lines;
        assert_eq!(lines.len(), 6);
        assert_eq!(lines[0].kind, GitDiffLineKind::Context);
        assert_eq!(lines[0].old_line, Some(10));
        assert_eq!(lines[0].new_line, Some(10));
        assert_eq!(lines[1].kind, GitDiffLineKind::Delete);
        assert_eq!(lines[1].old_line, Some(11));
        assert_eq!(lines[1].new_line, None);
        assert_eq!(lines[2].kind, GitDiffLineKind::Add);
        assert_eq!(lines[2].old_line, None);
        assert_eq!(lines[2].new_line, Some(11));
        assert_eq!(lines[3].new_line, Some(12));
        assert_eq!(lines[4].old_line, Some(12));
        assert_eq!(lines[4].new_line, Some(13));
        assert_eq!(lines[5].kind, GitDiffLineKind::Meta);
    }

    #[test]
    fn detects_binary_diff() {
        let raw = "diff --git a/a.png b/a.png\nBinary files a/a.png and b/a.png differ\n";
        let diff = parse_unified_diff("a.png", raw, false);
        assert!(diff.is_binary);
        assert!(diff.hunks.is_empty());
    }

    #[test]
    fn synthesizes_untracked_text_and_binary_files() {
        let dir = std::env::temp_dir().join(format!("velox-diff-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let txt = dir.join("hello.txt");
        std::fs::write(&txt, "one\ntwo\nthree\n").unwrap();
        let diff = synthesize_untracked_diff("hello.txt", &txt);
        assert!(!diff.is_binary);
        assert_eq!(diff.additions, 3);
        assert_eq!(diff.hunks[0].lines[2].new_line, Some(3));
        assert_eq!(diff.hunks[0].lines[2].content, "three");

        let bin = dir.join("bin.dat");
        std::fs::write(&bin, [0x89, b'P', b'N', b'G', 0x00, 0x01]).unwrap();
        let bin_diff = synthesize_untracked_diff("bin.dat", &bin);
        assert!(bin_diff.is_binary);
        assert_eq!(count_untracked_file_lines(&bin), (0, true));
        assert_eq!(count_untracked_file_lines(&txt), (3, false));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
