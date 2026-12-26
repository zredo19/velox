//! Spotify Web API reads (playlists, liked songs, search), trimmed to what the UI draws.

use super::{problem, SpotifyService};
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackItem {
    pub uri: String,
    pub name: String,
    pub artists: String,
    pub album: String,
    pub image: Option<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItem {
    pub id: String,
    pub uri: String,
    pub name: String,
    /// Owner (playlists) or artists (albums).
    pub subtitle: String,
    pub image: Option<String>,
    pub total: u64,
    /// "playlist" or "album".
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: u64,
    pub next_offset: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub tracks: Vec<TrackItem>,
    pub playlists: Vec<PlaylistItem>,
    pub albums: Vec<PlaylistItem>,
}

fn str_of(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// Smallest image at least `min` px wide (Spotify sends 64/300/640; lists only need 64).
fn pick_image(images: Option<&Value>, min: u64) -> Option<String> {
    let mut list: Vec<(u64, String)> = images?
        .as_array()?
        .iter()
        .filter_map(|i| {
            let url = i.get("url")?.as_str()?.to_string();
            Some((i.get("width").and_then(Value::as_u64).unwrap_or(0), url))
        })
        .collect();
    list.sort_by_key(|(w, _)| *w);
    list.iter()
        .find(|(w, _)| *w >= min)
        .or(list.last())
        .map(|(_, u)| u.clone())
}

fn artists_of(v: &Value) -> String {
    v.get("artists")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| x.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
}

fn map_track(t: &Value) -> Option<TrackItem> {
    let uri = t.get("uri")?.as_str()?;
    // Local files cannot be streamed to a Connect device.
    if uri.starts_with("spotify:local:") || t.get("is_local").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let album = t.get("album");
    Some(TrackItem {
        uri: uri.to_string(),
        name: str_of(t, "name"),
        artists: artists_of(t),
        album: album.map(|a| str_of(a, "name")).unwrap_or_default(),
        image: album.and_then(|a| pick_image(a.get("images"), 64)),
        duration_ms: t.get("duration_ms").and_then(Value::as_u64).unwrap_or(0),
    })
}

fn map_collection(p: &Value, kind: &str) -> Option<PlaylistItem> {
    let id = p.get("id")?.as_str()?.to_string();
    let subtitle = if kind == "album" {
        artists_of(p)
    } else {
        p.get("owner")
            .and_then(|o| o.get("display_name"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let total = p
        .get("tracks")
        .or_else(|| p.get("items"))
        .and_then(|t| t.get("total"))
        .and_then(Value::as_u64)
        .or_else(|| p.get("total_tracks").and_then(Value::as_u64))
        .unwrap_or(0);
    Some(PlaylistItem {
        uri: str_of(p, "uri"),
        id,
        name: str_of(p, "name"),
        subtitle,
        image: pick_image(p.get("images"), 64),
        total,
        kind: kind.to_string(),
    })
}

fn page<T>(json: &Value, items: Vec<T>) -> Page<T> {
    let total = json.get("total").and_then(Value::as_u64).unwrap_or(0);
    let offset = json.get("offset").and_then(Value::as_u64).unwrap_or(0);
    let limit = json.get("limit").and_then(Value::as_u64).unwrap_or(0);
    let has_next = json.get("next").is_some_and(|n| !n.is_null());
    Page {
        items,
        total,
        next_offset: has_next.then_some(offset + limit),
    }
}

fn items(json: &Value) -> impl Iterator<Item = &Value> {
    json.get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|v| !v.is_null())
}

/// Only Spotify ids: letters and digits.
fn check_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(id)
    } else {
        Err(problem::NOT_FOUND.into())
    }
}

/// Where the songs of a playlist are, best first.
fn playlist_paths(id: &str, offset: u64, user_app: bool) -> [String; 2] {
    let path = |name: &str, limit: u32| {
        format!("/playlists/{id}/{name}?limit={limit}&offset={offset}")
    };
    if user_app {
        [path("items", 50), path("tracks", 50)]
    } else {
        [path("tracks", 100), path("items", 50)]
    }
}

impl SpotifyService {
    pub async fn playlists(self: &Arc<Self>, offset: u64) -> Result<Page<PlaylistItem>, String> {
        let json = self
            .api_get(&format!("/me/playlists?limit=50&offset={offset}"))
            .await?;
        let list = items(&json)
            .filter_map(|p| map_collection(p, "playlist"))
            .collect();
        Ok(page(&json, list))
    }

    /// Tracks of "liked", a playlist or an album.
    pub async fn tracks(
        self: &Arc<Self>,
        kind: &str,
        id: &str,
        offset: u64,
    ) -> Result<Page<TrackItem>, String> {
        let json = match kind {
            "liked" => {
                self.api_get(&format!("/me/tracks?limit=50&offset={offset}"))
                    .await?
            }
            "playlist" => {
                let id = check_id(id)?;
                // `/tracks` was removed for user apps (Feb 2026) and answers 403 there; the
                // legacy login still has it.
                let [first, second] = playlist_paths(id, offset, self.state().web_mode);
                match self.api_get(&first).await {
                    Err(e) if e == problem::NOT_FOUND => self.api_get(&second).await?,
                    other => other?,
                }
            }
            "album" => {
                let id = check_id(id)?;
                self.api_get(&format!("/albums/{id}/tracks?limit=50&offset={offset}"))
                    .await?
            }
            _ => return Err(problem::NOT_FOUND.into()),
        };
        let list = items(&json)
            .filter_map(|it| {
                // Saved and playlist entries wrap the track; album pages list tracks directly.
                let track = it.get("track").or_else(|| it.get("item")).unwrap_or(it);
                map_track(track)
            })
            .collect();
        Ok(page(&json, list))
    }

    pub async fn search(self: &Arc<Self>, query: &str) -> Result<SearchResults, String> {
        let q: String = query.trim().chars().take(200).collect();
        if q.is_empty() {
            return Ok(SearchResults {
                tracks: Vec::new(),
                playlists: Vec::new(),
                albums: Vec::new(),
            });
        }
        let encoded: String = url_encode(&q);
        let json = self
            .api_get(&format!("/search?q={encoded}&type=track,playlist,album&limit=10"))
            .await?;
        let section = |key: &str| json.get(key).cloned().unwrap_or(Value::Null);
        let tracks = section("tracks");
        let playlists = section("playlists");
        let albums = section("albums");
        Ok(SearchResults {
            tracks: items(&tracks).filter_map(map_track).collect(),
            playlists: items(&playlists)
                .filter_map(|p| map_collection(p, "playlist"))
                .collect(),
            albums: items(&albums)
                .filter_map(|a| map_collection(a, "album"))
                .collect(),
        })
    }
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_saved_track_page() {
        let json: Value = serde_json::from_str(
            r#"{"items":[{"added_at":"x","track":{"uri":"spotify:track:1","name":"Song",
              "duration_ms":1000,"artists":[{"name":"A"},{"name":"B"}],
              "album":{"name":"Al","images":[{"url":"big","width":640},{"url":"small","width":64}]}}},
              {"track":{"uri":"spotify:local:x","is_local":true}}, null],
              "total":2,"offset":0,"limit":50,"next":null}"#,
        )
        .unwrap();
        let list: Vec<_> = items(&json)
            .filter_map(|it| map_track(it.get("track").unwrap_or(it)))
            .collect();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].artists, "A, B");
        assert_eq!(list[0].image.as_deref(), Some("small"));
        assert_eq!(page(&json, list).next_offset, None);
    }

    #[test]
    fn user_apps_read_playlists_from_the_current_endpoint() {
        let [first, _] = playlist_paths("abc", 50, true);
        assert_eq!(first, "/playlists/abc/items?limit=50&offset=50");
        let [legacy, _] = playlist_paths("abc", 0, false);
        assert!(legacy.starts_with("/playlists/abc/tracks?"));
    }

    #[test]
    fn encodes_queries() {
        assert_eq!(url_encode("bad bunny ñ"), "bad%20bunny%20%C3%B1");
    }
}
