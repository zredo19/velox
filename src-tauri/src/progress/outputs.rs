//! Live output files of the commands an agent is running.

use crate::domain::agent::AgentKind;
use crate::session::detector::{agy_roots, is_uuid};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Files untouched for longer are finished commands.
const MAX_AGE: Duration = Duration::from_secs(3 * 60);
const MAX_CHUNK_BYTES: u64 = 256 * 1024;
/// Above this size a file seen for the first time is read only from its last chunk.
const BIG_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputChunk {
    /// File name. The caller only ever sees and sends names, never paths.
    pub id: String,
    pub offset: u64,
    pub end_offset: u64,
    pub text: String,
    pub age_ms: u64,
}

struct Candidate {
    id: String,
    path: PathBuf,
    modified: SystemTime,
}

pub fn session_outputs(
    kind: AgentKind,
    agent_session_id: &str,
    cursors: &HashMap<String, u64>,
) -> Vec<OutputChunk> {
    let agent_session_id = agent_session_id.trim();
    // It becomes part of a path.
    if !is_uuid(agent_session_id) {
        return Vec::new();
    }
    let (dirs, is_output): (Vec<PathBuf>, fn(&str) -> bool) = match kind {
        AgentKind::Claude => (
            claude_task_dirs(&std::env::temp_dir().join("claude"), agent_session_id),
            is_claude_output,
        ),
        AgentKind::Agy => (
            agy_roots()
                .into_iter()
                .map(|root| {
                    root.join("brain")
                        .join(agent_session_id)
                        .join(".system_generated")
                        .join("tasks")
                })
                .collect(),
            is_agy_output,
        ),
        _ => return Vec::new(),
    };
    read_outputs(&dirs, is_output, cursors, SystemTime::now())
}

fn is_claude_output(name: &str) -> bool {
    name.ends_with(".output")
}

fn is_agy_output(name: &str) -> bool {
    name.starts_with("task-") && name.ends_with(".log")
}

/// `<root>/<any dir>/<agent_session_id>/tasks`
fn claude_task_dirs(root: &Path, agent_session_id: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|e| e.path().join(agent_session_id).join("tasks"))
        .filter(|dir| dir.is_dir())
        .collect()
}

fn read_outputs(
    dirs: &[PathBuf],
    is_output: fn(&str) -> bool,
    cursors: &HashMap<String, u64>,
    now: SystemTime,
) -> Vec<OutputChunk> {
    let mut files: Vec<Candidate> = Vec::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(id) = entry.file_name().into_string() else {
                continue;
            };
            if !is_output(&id) {
                continue;
            }
            let path = entry.path();
            // Not `entry.metadata()`: on Windows a folder listing keeps the old size and date of a
            // file while a program still has it open for writing.
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            let Ok(modified) = meta.modified() else {
                continue;
            };
            if meta.is_file() {
                files.push(Candidate { id, path, modified });
            }
        }
    }
    // The same name in two folders would share one cursor: keep the newest.
    files.sort_by(|a, b| a.id.cmp(&b.id).then_with(|| b.modified.cmp(&a.modified)));
    files.dedup_by(|a, b| a.id == b.id);

    files
        .into_iter()
        .filter_map(|file| {
            let age = now.duration_since(file.modified).unwrap_or_default();
            let cursor = cursors.get(&file.id).copied();
            let finished = age > MAX_AGE;
            if finished && cursor.is_none() {
                return None;
            }
            let (offset, end_offset, text) = read_chunk(&file.path, cursor).ok()?;
            // A finished file is still returned while the caller has not read all of it.
            if finished && text.is_empty() {
                return None;
            }
            Some(OutputChunk {
                id: file.id,
                offset,
                end_offset,
                text,
                age_ms: u64::try_from(age.as_millis()).unwrap_or(u64::MAX),
            })
        })
        .collect()
}

/// `(offset, end_offset, text)` of the next chunk of `path`.
fn read_chunk(path: &Path, cursor: Option<u64>) -> std::io::Result<(u64, u64, String)> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut offset = start_offset(len, cursor);
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(MAX_CHUNK_BYTES).read_to_end(&mut bytes)?;
    if cursor.is_none() && offset > 0 {
        // Starting in the middle of the file can land inside a character.
        let skip = bytes
            .iter()
            .take(3)
            .take_while(|b| is_continuation(**b))
            .count();
        bytes.drain(..skip);
        offset += skip as u64;
    }
    let complete = bytes.len() - incomplete_tail(&bytes);
    bytes.truncate(complete);
    let end_offset = offset + bytes.len() as u64;
    Ok((offset, end_offset, String::from_utf8_lossy(&bytes).into_owned()))
}

fn start_offset(len: u64, cursor: Option<u64>) -> u64 {
    match cursor {
        Some(at) if at <= len => at,
        None if len > BIG_FILE_BYTES => len - MAX_CHUNK_BYTES,
        // New file, or one that was cut and started again.
        _ => 0,
    }
}

fn is_continuation(byte: u8) -> bool {
    byte & 0xC0 == 0x80
}

/// Bytes at the end that are the start of a UTF-8 character still missing its other bytes.
fn incomplete_tail(bytes: &[u8]) -> usize {
    for (i, &byte) in bytes.iter().rev().take(3).enumerate() {
        if is_continuation(byte) {
            continue;
        }
        let have = i + 1;
        let need = match byte {
            0xC2..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF4 => 4,
            _ => 1,
        };
        return if need > have { have } else { 0 };
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("velox-outputs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(dir: &Path, cursors: &[(&str, u64)], now: SystemTime) -> Vec<OutputChunk> {
        let cursors: HashMap<String, u64> =
            cursors.iter().map(|(id, at)| (id.to_string(), *at)).collect();
        read_outputs(&[dir.to_path_buf()], is_claude_output, &cursors, now)
    }

    #[test]
    fn finds_the_incomplete_character_at_the_end() {
        assert_eq!(incomplete_tail(b""), 0);
        assert_eq!(incomplete_tail(b"abc"), 0);
        assert_eq!(incomplete_tail("añ".as_bytes()), 0);
        assert_eq!(incomplete_tail(&"añ".as_bytes()[..2]), 1);
        assert_eq!(incomplete_tail("✓".as_bytes()), 0);
        assert_eq!(incomplete_tail(&"✓".as_bytes()[..2]), 2);
        assert_eq!(incomplete_tail("🦊".as_bytes()), 0);
        assert_eq!(incomplete_tail(&"🦊".as_bytes()[..3]), 3);
        // Not UTF-8 at all: nothing to wait for.
        assert_eq!(incomplete_tail(&[0x80, 0x80, 0x80, 0x80]), 0);
        assert_eq!(incomplete_tail(&[b'a', 0xFF]), 0);
    }

    #[test]
    fn picks_where_to_start() {
        assert_eq!(start_offset(100, None), 0);
        assert_eq!(start_offset(100, Some(40)), 40);
        assert_eq!(start_offset(100, Some(100)), 100);
        assert_eq!(start_offset(100, Some(101)), 0);
        assert_eq!(start_offset(BIG_FILE_BYTES, None), 0);
        assert_eq!(
            start_offset(BIG_FILE_BYTES + 1, None),
            BIG_FILE_BYTES + 1 - MAX_CHUNK_BYTES
        );
        assert_eq!(start_offset(BIG_FILE_BYTES + 1, Some(0)), 0);
    }

    #[test]
    fn follows_a_file_without_splitting_characters() {
        let dir = temp_dir();
        let path = dir.join("a.output");
        std::fs::write(dir.join("a.txt"), "other").unwrap();
        let full = "ok ✓\n".as_bytes();
        std::fs::write(&path, &full[..4]).unwrap();

        let first = read(&dir, &[], SystemTime::now());
        assert_eq!(first.len(), 1);
        assert_eq!(
            (first[0].id.as_str(), first[0].text.as_str()),
            ("a.output", "ok ")
        );
        assert_eq!((first[0].offset, first[0].end_offset), (0, 3));

        std::fs::write(&path, full).unwrap();
        let next = read(&dir, &[("a.output", 3)], SystemTime::now());
        assert_eq!((next[0].offset, next[0].text.as_str()), (3, "✓\n"));
        assert_eq!(next[0].end_offset, full.len() as u64);

        // Nothing new, but recent: still listed, so the caller sees its age.
        let idle = read(&dir, &[("a.output", full.len() as u64)], SystemTime::now());
        assert_eq!((idle.len(), idle[0].text.as_str()), (1, ""));

        // Cut and started again.
        std::fs::write(&path, "x").unwrap();
        let again = read(&dir, &[("a.output", 7)], SystemTime::now());
        assert_eq!((again[0].offset, again[0].text.as_str()), (0, "x"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn finished_files_are_listed_only_until_read() {
        let dir = temp_dir();
        std::fs::write(dir.join("a.output"), "done").unwrap();
        let later = SystemTime::now() + Duration::from_secs(600);
        assert!(read(&dir, &[], later).is_empty());
        assert!(read(&dir, &[("a.output", 4)], later).is_empty());
        let rest = read(&dir, &[("a.output", 2)], later);
        assert_eq!(rest[0].text, "ne");
        assert!(rest[0].age_ms > 180_000);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn big_files_start_near_the_end_on_a_whole_character() {
        let dir = temp_dir();
        // 3 bytes each, so the last chunk starts inside a character.
        let count = (BIG_FILE_BYTES as usize) / 3 + 10;
        std::fs::write(dir.join("a.output"), "✓".repeat(count)).unwrap();
        let chunk = &read(&dir, &[], SystemTime::now())[0];
        assert!(chunk.offset > 0);
        assert_eq!(chunk.offset % 3, 0);
        assert_eq!(chunk.end_offset, (count * 3) as u64);
        assert!(chunk.text.chars().all(|c| c == '✓'));

        // A caller far behind catches up one bounded chunk at a time.
        let bounded = &read(&dir, &[("a.output", 0)], SystemTime::now())[0];
        assert_eq!(bounded.offset, 0);
        assert!(bounded.end_offset <= MAX_CHUNK_BYTES);
        assert!(!bounded.text.contains('\u{fffd}'));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_ids_that_are_not_uuids_and_other_agents() {
        let none = HashMap::new();
        assert!(session_outputs(AgentKind::Claude, "../../secrets", &none).is_empty());
        assert!(session_outputs(AgentKind::Claude, "", &none).is_empty());
        let id = uuid::Uuid::new_v4().to_string();
        assert!(session_outputs(AgentKind::Codex, &id, &none).is_empty());
        assert!(is_agy_output("task-17.log") && !is_agy_output("transcript.log"));
    }

    #[test]
    fn finds_the_tasks_folder_under_any_project_folder() {
        let root = temp_dir();
        let id = uuid::Uuid::new_v4().to_string();
        let tasks = root.join("project").join(&id).join("tasks");
        std::fs::create_dir_all(&tasks).unwrap();
        std::fs::create_dir_all(root.join("other")).unwrap();
        assert_eq!(claude_task_dirs(&root, &id), vec![tasks]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
