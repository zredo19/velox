//! Synchronized lyrics from LRCLIB (free, no API key) and a CORS-safe album cover fallback
//! for palette extraction. Both reuse [`SpotifyService`]'s shared `reqwest::Client`.

use super::SpotifyService;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::header::{CONTENT_TYPE, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};

const LRCLIB_GET_URL: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH_URL: &str = "https://lrclib.net/api/search";
const LRCLIB_USER_AGENT: &str = "Velox (https://github.com/zredo19/velox)";
const LRCLIB_TIMEOUT: Duration = Duration::from_secs(8);
const SEARCH_DURATION_TOLERANCE_SECS: f64 = 3.0;
const CACHE_MAX_ENTRIES: usize = 256;
const NOT_FOUND_TTL: Duration = Duration::from_secs(30 * 60);

const COVER_TIMEOUT: Duration = Duration::from_secs(8);
const COVER_MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyLyrics {
    pub found: bool,
    pub instrumental: bool,
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct LyricsCacheKey {
    artist: String,
    track: String,
    album: String,
    duration_secs: u64,
}

impl LyricsCacheKey {
    fn new(artist: &str, track: &str, album: &str, duration_secs: u64) -> Self {
        Self {
            artist: artist.trim().to_ascii_lowercase(),
            track: track.trim().to_ascii_lowercase(),
            album: album.trim().to_ascii_lowercase(),
            duration_secs,
        }
    }
}

struct LyricsCacheEntry {
    lyrics: SpotifyLyrics,
    cached_at: Instant,
}

#[derive(Default)]
pub(super) struct LyricsCache {
    entries: HashMap<LyricsCacheKey, LyricsCacheEntry>,
}

impl LyricsCache {
    fn get(&mut self, key: &LyricsCacheKey) -> Option<SpotifyLyrics> {
        let expired = self
            .entries
            .get(key)
            .is_some_and(|entry| !entry.lyrics.found && entry.cached_at.elapsed() >= NOT_FOUND_TTL);
        if expired {
            self.entries.remove(key);
            return None;
        }
        self.entries.get(key).map(|entry| entry.lyrics.clone())
    }

    fn insert(&mut self, key: LyricsCacheKey, lyrics: SpotifyLyrics) {
        if self.entries.len() >= CACHE_MAX_ENTRIES && !self.entries.contains_key(&key) {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.cached_at)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            }
        }
        self.entries.insert(
            key,
            LyricsCacheEntry {
                lyrics,
                cached_at: Instant::now(),
            },
        );
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibRecord {
    duration: Option<f64>,
    #[serde(default)]
    instrumental: bool,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

fn non_empty(text: Option<String>) -> Option<String> {
    text.filter(|s| !s.trim().is_empty())
}

fn record_to_lyrics(record: LrcLibRecord) -> Option<SpotifyLyrics> {
    let synced_lyrics = non_empty(record.synced_lyrics);
    let plain_lyrics = non_empty(record.plain_lyrics);
    if !record.instrumental && synced_lyrics.is_none() && plain_lyrics.is_none() {
        return None;
    }
    Some(SpotifyLyrics {
        found: true,
        instrumental: record.instrumental,
        synced_lyrics,
        plain_lyrics,
    })
}

fn pick_best_search_match(records: Vec<LrcLibRecord>, target_duration_secs: f64) -> Option<SpotifyLyrics> {
    let check_duration = target_duration_secs > 0.0;
    let mut best: Option<(u8, f64, SpotifyLyrics)> = None;

    for record in records {
        let diff = if check_duration {
            let Some(dur) = record.duration else {
                continue;
            };
            let d = (dur - target_duration_secs).abs();
            if d > SEARCH_DURATION_TOLERANCE_SECS {
                continue;
            }
            d
        } else {
            0.0
        };

        let Some(lyrics) = record_to_lyrics(record) else {
            continue;
        };
        let tier = if lyrics.synced_lyrics.is_some() {
            0
        } else if lyrics.plain_lyrics.is_some() {
            1
        } else {
            2
        };

        let is_better = match &best {
            None => true,
            Some((best_tier, best_diff, _)) => {
                tier < *best_tier || (tier == *best_tier && diff < *best_diff)
            }
        };
        if is_better {
            best = Some((tier, diff, lyrics));
        }
    }

    best.map(|(_, _, lyrics)| lyrics)
}

fn is_allowed_cover_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    host == "scdn.co"
        || host.ends_with(".scdn.co")
        || host == "spotifycdn.com"
        || host.ends_with(".spotifycdn.com")
}

fn normalize_image_mime(header: Option<&str>) -> Result<&'static str, String> {
    let raw = header
        .and_then(|v| v.split(';').next())
        .map(str::trim)
        .unwrap_or("image/jpeg");
    match raw.to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => Ok("image/jpeg"),
        "image/png" => Ok("image/png"),
        "image/webp" => Ok("image/webp"),
        "image/gif" => Ok("image/gif"),
        other => Err(format!("Tipo de imagen no soportado: {other}")),
    }
}

impl SpotifyService {
    /// Fetch synced or plain lyrics for a track from LRCLIB, with in-memory caching for hits
    /// and confirmed misses.
    pub async fn lyrics(
        &self,
        artist: &str,
        track: &str,
        album: &str,
        duration_ms: u64,
    ) -> Result<SpotifyLyrics, String> {
        let artist = artist.trim();
        let track = track.trim();
        let album = album.trim();
        if track.is_empty() {
            return Ok(SpotifyLyrics::default());
        }

        let duration_secs_f = (duration_ms as f64) / 1000.0;
        let duration_secs = duration_secs_f.round() as u64;
        let key = LyricsCacheKey::new(artist, track, album, duration_secs);

        if let Some(cached) = self
            .lyrics_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
        {
            return Ok(cached);
        }

        if let Some(found) = self
            .lrclib_get(artist, track, album, duration_secs)
            .await?
        {
            self.lyrics_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(key, found.clone());
            return Ok(found);
        }

        let mut matched = self
            .lrclib_search(artist, track, duration_secs_f)
            .await?;

        // Spotify joins multiple artists with ", "; LRCLIB often indexes only the primary artist.
        if matched.is_none() {
            if let Some(primary) = artist.split(',').next().map(str::trim) {
                if !primary.is_empty() && primary != artist {
                    matched = self
                        .lrclib_search(primary, track, duration_secs_f)
                        .await?;
                }
            }
        }

        let result = matched.unwrap_or_default();
        self.lyrics_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, result.clone());
        Ok(result)
    }

    async fn lrclib_get(
        &self,
        artist: &str,
        track: &str,
        album: &str,
        duration_secs: u64,
    ) -> Result<Option<SpotifyLyrics>, String> {
        if artist.is_empty() {
            return Ok(None);
        }
        let mut params: Vec<(&str, String)> = vec![
            ("artist_name", artist.to_string()),
            ("track_name", track.to_string()),
        ];
        if !album.is_empty() {
            params.push(("album_name", album.to_string()));
        }
        // LRCLIB /api/get accepts duration between 1 and 3600 seconds.
        if (1..=3600).contains(&duration_secs) {
            params.push(("duration", duration_secs.to_string()));
        }

        let url = reqwest::Url::parse_with_params(LRCLIB_GET_URL, &params)
            .map_err(|e| format!("URL inválida de LRCLIB: {e}"))?;

        let resp = self
            .http
            .get(url)
            .header(USER_AGENT, LRCLIB_USER_AGENT)
            .timeout(LRCLIB_TIMEOUT)
            .send()
            .await
            .map_err(|e| format!("Sin conexión con LRCLIB: {e}"))?;

        let status = resp.status().as_u16();
        if status == 404 || status == 400 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(format!("LRCLIB respondió HTTP {status}"));
        }

        let record: LrcLibRecord = resp
            .json()
            .await
            .map_err(|_| "Respuesta inesperada de LRCLIB".to_string())?;
        Ok(record_to_lyrics(record))
    }

    async fn lrclib_search(
        &self,
        artist: &str,
        track: &str,
        target_duration_secs: f64,
    ) -> Result<Option<SpotifyLyrics>, String> {
        let mut params: Vec<(&str, &str)> = vec![("track_name", track)];
        if !artist.is_empty() {
            params.push(("artist_name", artist));
        }

        let url = reqwest::Url::parse_with_params(LRCLIB_SEARCH_URL, &params)
            .map_err(|e| format!("URL inválida de LRCLIB: {e}"))?;

        let resp = self
            .http
            .get(url)
            .header(USER_AGENT, LRCLIB_USER_AGENT)
            .timeout(LRCLIB_TIMEOUT)
            .send()
            .await
            .map_err(|e| format!("Sin conexión con LRCLIB: {e}"))?;

        let status = resp.status().as_u16();
        if status == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(format!("LRCLIB respondió HTTP {status}"));
        }

        let records: Vec<LrcLibRecord> = resp
            .json()
            .await
            .map_err(|_| "Respuesta inesperada de LRCLIB".to_string())?;
        Ok(pick_best_search_match(records, target_duration_secs))
    }

    /// Download a Spotify CDN album cover and return it as a data URL so the frontend can
    /// read its pixels on a canvas when direct image loading is tainted by CORS.
    pub async fn cover_data_url(&self, url: &str) -> Result<String, String> {
        let url = url.trim();
        if !is_allowed_cover_url(url) {
            return Err("URL de portada no permitida".into());
        }

        let resp = self
            .http
            .get(url)
            .timeout(COVER_TIMEOUT)
            .send()
            .await
            .map_err(|e| format!("No se pudo descargar la portada: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Portada respondió HTTP {}", resp.status().as_u16()));
        }
        if resp
            .content_length()
            .is_some_and(|len| len as usize > COVER_MAX_BYTES)
        {
            return Err("La portada supera el tamaño permitido".into());
        }

        let mime = normalize_image_mime(
            resp.headers()
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
        )?;
        let bytes = resp
            .bytes()
            .await
            .map_err(|_| "No se pudo leer la portada".to_string())?;
        if bytes.is_empty() || bytes.len() > COVER_MAX_BYTES {
            return Err("Tamaño de portada inválido".into());
        }
        Ok(format!("data:{mime};base64,{}", BASE64.encode(&bytes)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(
        duration: Option<f64>,
        synced: Option<&str>,
        plain: Option<&str>,
        instrumental: bool,
    ) -> LrcLibRecord {
        LrcLibRecord {
            duration,
            instrumental,
            plain_lyrics: plain.map(str::to_string),
            synced_lyrics: synced.map(str::to_string),
        }
    }

    #[test]
    fn picks_closest_synced_match_within_tolerance() {
        let records = vec![
            rec(Some(200.0), Some("[00:01.00] Far"), None, false),
            rec(Some(182.5), Some("[00:01.00] Synced near"), None, false),
            rec(Some(180.5), Some("[00:01.00] Synced closest"), None, false),
            rec(Some(180.1), None, Some("Plain closest"), false),
        ];
        let picked = pick_best_search_match(records, 180.0).expect("should find match");
        assert_eq!(picked.synced_lyrics.as_deref(), Some("[00:01.00] Synced closest"));
    }

    #[test]
    fn rejects_candidates_outside_three_second_window() {
        let records = vec![
            rec(Some(176.5), Some("[00:01.00] Too short"), None, false),
            rec(Some(183.5), Some("[00:01.00] Too long"), None, false),
        ];
        assert!(pick_best_search_match(records, 180.0).is_none());
    }

    #[test]
    fn skips_empty_records_and_falls_back_to_plain_or_instrumental() {
        let records = vec![
            rec(Some(180.0), Some("   "), Some(""), false),
            rec(Some(181.0), None, None, true),
        ];
        let picked = pick_best_search_match(records, 180.0).expect("instrumental match");
        assert!(picked.found);
        assert!(picked.instrumental);
        assert!(picked.synced_lyrics.is_none());
    }

    #[test]
    fn validates_spotify_cover_urls_strictly() {
        assert!(is_allowed_cover_url("https://i.scdn.co/image/ab67616d00004851abc"));
        assert!(is_allowed_cover_url("https://image-cdn-ak.spotifycdn.com/image/xyz"));
        assert!(!is_allowed_cover_url("http://i.scdn.co/image/abc"));
        assert!(!is_allowed_cover_url("https://evil.com/i.scdn.co/abc"));
        assert!(!is_allowed_cover_url("https://notscdn.co/abc"));
        assert!(!is_allowed_cover_url("https://user@i.scdn.co/abc"));
        assert!(!is_allowed_cover_url("file:///C:/Windows/win.ini"));
    }

    #[test]
    fn cache_stores_hits_and_misses() {
        let mut cache = LyricsCache::default();
        let key = LyricsCacheKey::new("Artist", "Track", "Album", 200);
        assert!(cache.get(&key).is_none());
        cache.insert(key.clone(), SpotifyLyrics::default());
        let miss = cache.get(&key).expect("miss should be cached");
        assert!(!miss.found);
    }
}
