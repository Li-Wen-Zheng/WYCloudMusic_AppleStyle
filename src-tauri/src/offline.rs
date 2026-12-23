use super::*;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};

const LEVELS: [&str; 5] = ["hires", "lossless", "exhigh", "higher", "standard"];
const EXTENSIONS: [&str; 6] = ["flac", "mp3", "m4a", "aac", "ogg", "wav"];

// Accept only exact cache keys, never a path from the webview.
fn parts(name: &str) -> Option<(i64, &str, &str)> {
    let (key, ext) = name.split_once('.')?;
    let (raw, level) = key.split_once('_')?;
    let id = raw.parse::<i64>().ok()?;
    (id > 0 && raw == id.to_string() && LEVELS.contains(&level) && EXTENSIONS.contains(&ext))
        .then_some((id, level, ext))
}

// Existing cache keys specify the requested tier, which can differ from
// what the service served. Read the stream header for old MP3 and FLAC files.
fn stream_info(path: &Path, ext: &str) -> Option<Value> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = [0u8; 42];
    file.read_exact(&mut buf).ok()?;
    if &buf[..4] == b"fLaC" && ext == "flac" {
        let word = u32::from_be_bytes(buf[18..22].try_into().ok()?);
        let hz = word >> 12;
        let bits = ((word >> 4) & 31) + 1;
        return Some(
            json!({"quality":if bits > 16 || hz > 48000 {"hires"} else {"lossless"},
            "format":format!("FLAC · {bits} bit · {} kHz",hz as f32 / 1000.0)}),
        );
    }
    if ext != "mp3" {
        return None;
    }
    if &buf[..3] == b"ID3" {
        let size = buf[6..10]
            .iter()
            .fold(0u64, |a, b| (a << 7) | (b & 127) as u64);
        file.seek(SeekFrom::Start(10 + size)).ok()?;
        file.read_exact(&mut buf).ok()?;
    }
    if buf[0] != 255 || buf[1] & 254 != 250 {
        return None;
    }
    let kbps = [
        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
    ][(buf[2] >> 4) as usize];
    if kbps == 0 {
        return None;
    }
    let q = if kbps >= 256 {
        "exhigh"
    } else if kbps >= 160 {
        "higher"
    } else {
        "standard"
    };
    Some(json!({"quality":q,"format":format!("MP3 · {kbps} kbps")}))
}

impl CacheManager {
    pub fn cached_variant(&self, id: i64, level: &str, ext: Option<&str>) -> Option<PathBuf> {
        let Some(ext) = ext else {
            return self.find_audio(id, level);
        };
        let name = format!("{id}_{level}.{ext}");
        parts(&name)?;
        let path = self.cache_dir().join("audio").join(name);
        let meta = fs::symlink_metadata(&path).ok()?;
        (meta.is_file() && meta.len() > 16384).then_some(path)
    }

    pub fn cached_song_ids(&self) -> Vec<i64> {
        let Ok(files) = fs::read_dir(self.cache_dir().join("audio")) else {
            return Vec::new();
        };
        let mut ids = std::collections::HashSet::new();
        for entry in files.flatten() {
            let name = entry.file_name();
            if let Some((id, _, _)) = name.to_str().and_then(parts) {
                if entry.metadata().is_ok_and(|m| m.is_file() && m.len() > 16384) {
                    ids.insert(id);
                }
            }
        }
        ids.into_iter().collect()
    }

    pub fn offline_files(&self) -> Value {
        let base = self.cache_dir();
        let mut rows = vec![];
        let mut names = HashMap::new();
        let mut missing = std::collections::HashSet::new();
        let Ok(files) = fs::read_dir(base.join("audio")) else {
            return json!({"ok":false,"error":"无法打开音频缓存目录"});
        };
        let mut new_stream_infos = Vec::new();
        for entry in files.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else { continue };
            let Some((id, level, ext)) = parts(name_str) else {
                continue;
            };
            let Ok(meta) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if !meta.is_file() || meta.len() <= 16384 {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            if let Some((song, _)) = self.read_meta(&format!("song_{id}")) {
                names.insert(id, song);
            } else {
                missing.insert(id);
            }
            let cache_key = (name_str.to_string(), meta.len(), modified);
            let cached_info = self.inner.read().stream_info_cache.get(&cache_key).cloned();
            let info = match cached_info {
                Some(v) => v,
                None => {
                    let parsed = stream_info(&entry.path(), ext).unwrap_or_else(|| {
                        json!({
                            "quality":level,"format":format!("{} · 请求档位",ext.to_uppercase())
                        })
                    });
                    new_stream_infos.push((cache_key, parsed.clone()));
                    parsed
                }
            };
            rows.push(
                json!({"id":id,"cacheLevel":level,"ext":ext,"bytes":meta.len(),
                "modified":modified,"quality":info["quality"],"format":info["format"]}),
            );
        }
        if !new_stream_infos.is_empty() {
            let mut g = self.inner.write();
            if g.stream_info_cache.len() + new_stream_infos.len() > 2048 {
                g.stream_info_cache.clear();
            }
            for (k, v) in new_stream_infos {
                g.stream_info_cache.insert(k, v);
            }
        }
        // Recover names for pre-upgrade caches even without Internet access, and persist them
        // so future offline scans don't re-parse every cached playlist.
        if !missing.is_empty() {
            for entry in fs::read_dir(base.join("meta"))
                .into_iter()
                .flatten()
                .flatten()
            {
                if missing.is_empty() {
                    break;
                }
                let path = entry.path();
                let Some(key) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if !key.starts_with("pl_") && !key.starts_with("home_") {
                    continue;
                }
                if let Some((data, _)) = self.read_meta(key) {
                    for song in data["songs"]
                        .as_array()
                        .or_else(|| data["dailySongs"].as_array())
                        .into_iter()
                        .flatten()
                    {
                        if let Some(id) = song["id"].as_i64().filter(|id| missing.remove(id)) {
                            self.put_meta(&format!("song_{id}"), song);
                            names.insert(id, song.clone());
                        }
                    }
                }
            }
        }
        for row in &mut rows {
            if let Some(song) = names.get(&row["id"].as_i64().unwrap()) {
                row["song"] = song.clone();
            }
        }
        json!({"ok":true,"files":rows})
    }

    pub fn delete_audio(&self, req: &Value) -> Value {
        let id = req["id"].as_i64().unwrap_or(0);
        let level = req["cacheLevel"].as_str().unwrap_or("");
        let name = format!(
            "{}_{}.{}",
            id,
            level,
            req["ext"].as_str().unwrap_or("")
        );
        if parts(&name).is_none() {
            return json!({"ok":false});
        }
        let path = self.cache_dir().join("audio").join(&name);
        let valid = fs::symlink_metadata(&path)
            .is_ok_and(|m| m.is_file() && Some(m.len()) == req["bytes"].as_u64());
        if !valid || fs::remove_file(path).is_err() {
            return json!({"ok":false,"error":"文件已变更或正在使用，请刷新后重试"});
        }
        {
            let mut g = self.inner.write();
            g.audio_hints.remove(&(id, level.to_string()));
            g.stream_info_cache.retain(|k, _| k.0 != name);
        }
        self.invalidate_stats();
        json!({"ok":true})
    }

    pub fn alternate_level(&self, id: i64) -> Option<&'static str> {
        LEVELS
            .into_iter()
            .find(|level| self.find_audio(id, level).is_some())
    }
}

#[test]
fn only_complete_audio_is_listed_and_removal_is_exact() {
    let root = std::env::temp_dir().join(format!("offline-{}", rand::random::<u64>()));
    let cache = CacheManager::temporary(&root);
    let mut bytes = vec![0u8; 32768];
    bytes[..4].copy_from_slice(&[255, 251, 144, 0]);
    for name in ["77_exhigh.mp3", "77_standard.part.42", "77_exhigh.other"] {
        fs::write(root.join("audio").join(name), &bytes).unwrap();
    }
    cache.put_meta("pl_1_160", &json!({"songs":[{"id":77,"title":"旧缓存"}]}));
    let list = cache.offline_files();
    let row = &list["files"][0];
    assert_eq!(list["files"].as_array().unwrap().len(), 1);
    assert_eq!(row["quality"], "standard");
    assert_eq!(row["song"]["title"], "旧缓存");
    assert_eq!(cache.alternate_level(77), Some("exhigh"));
    assert!(parts("77_exhigh/../../foo.mp3").is_none());
    fs::write(root.join("audio/77_exhigh.flac"), &bytes).unwrap();
    assert_eq!(
        cache
            .cached_variant(77, "exhigh", Some("mp3"))
            .unwrap()
            .extension()
            .unwrap(),
        "mp3"
    );
    assert!(cache.cached_variant(77, "exhigh", Some("../mp3")).is_none());
    assert_eq!(cache.delete_audio(row)["ok"], true);
    assert!(root.join("audio/77_exhigh.flac").is_file());
    assert!(root.join("audio/77_exhigh.other").is_file());
    assert_eq!(cache.get_stats(true)["audioCount"], 2);
    fs::remove_dir_all(root).unwrap();
}
