use super::*;

impl NeteaseClient {
    pub fn library(&self, req: &Value) -> Value {
        let action = req["action"].as_str().unwrap_or("");
        let uid = req["userId"].as_i64().unwrap_or(0);
        let id = req["id"].as_i64().unwrap_or(0);
        let liked = self.state.read().liked_ids.clone();
        let invalid = json!({"ok":false,"error":"无效的请求"});
        if action == "offline" {
            return self.cache.offline_files();
        }
        if action == "offlineIds" {
            return json!({"ok":true,"ids":self.cache.cached_song_ids()});
        }
        if action == "deleteAudio" {
            return self.cache.delete_audio(req);
        }
        if action == "remember" && id > 0 && self.cache.config().cache_audio {
            let song = &req["song"];
            if song["id"] == id && song["source"] == "netease" && song.to_string().len() < 8192 {
                self.cache.put_meta(&format!("song_{id}"), song);
                return json!({"ok":true});
            }
            return invalid;
        }
        if action == "details" {
            let ids: Vec<_> = req["ids"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_i64)
                .filter(|&id| id > 0)
                .take(200)
                .collect();
            let songs = self.get_songs_detail(&ids, &liked);
            for s in &songs {
                self.cache.put_meta(&format!("song_{}", s["id"]), s);
            }
            return json!({"ok":true,"songs":songs});
        }
        if id <= 0 && !matches!(action, "recent" | "fm") {
            return invalid;
        }
        let pid = req["pid"].as_i64().unwrap_or(0);
        let (path, body, key) = match action {
            "fm" => ("v1/radio/get".into(), json!({}), "data"),
            "recent" => ("play-record/song/list".into(), json!({"limit":300}), "list"),
            "similar" => (
                "discovery/simiSong".into(),
                json!({"songid":id,"limit":30,"offset":0}),
                "songs",
            ),
            "artist" => (format!("v1/artist/{id}"), json!({"id":id}), "hotSongs"),
            "album" => (format!("v1/album/{id}"), json!({"id":id}), "songs"),
            "dislike" => (
                "radio/trash/add".into(),
                json!({
                    "songId":id,"alg":"RT","time":req["time"].as_u64().unwrap_or(0)
                }),
                "",
            ),
            "collect" if pid > 0 => (
                "playlist/manipulate/tracks".into(),
                json!({
                    "op":"add","pid":pid,"trackIds":format!("[{id}]"),"imme":true
                }),
                "",
            ),
            _ => return invalid,
        };
        let cookies = if matches!(action, "similar" | "artist" | "album") {
            self.state.read().cookies.clone()
        } else {
            let Some(snapshot) = self.state.read().account_cookies(uid) else {
                return json!({"ok":false,"error":"请先登录网易云账号"});
            };
            snapshot
        };
        let Ok(res) = self.send_weapi(&path, body, false, cookies) else {
            return json!({"ok":false,"error":"网络连接失败，请稍后重试"});
        };
        if res["code"] != 200 {
            return json!({"ok":false,"code":res["code"],"error":res["message"].as_str()
                .or_else(||res["msg"].as_str()).unwrap_or("网易云暂时无法完成请求")});
        }
        if key.is_empty() {
            if action == "collect" {
                self.state.write().pl_cache.retain(|(p, _), _| *p != pid);
                self.cache.delete_meta_prefix(&format!("pl_{pid}_"));
                self.state.write().upl_cache = None;
                self.cache.delete_meta_prefix(&format!("upl_all_{uid}"));
            }
            return json!({"ok":true});
        }
        let rows = if action == "recent" {
            &res["data"][key]
        } else {
            &res[key]
        };
        let Some(rows) = rows.as_array() else {
            return json!({"ok":false,"error":"没有可用的歌曲数据"});
        };
        let songs: Vec<_> = rows
            .iter()
            .filter_map(|row| {
                let raw = if action == "recent" {
                    &row["data"]
                } else {
                    row
                };
                if raw["id"].as_i64().unwrap_or(0) <= 0 {
                    return None;
                }
                let mut song = normalize_song(raw, &liked);
                if action == "recent" {
                    song["playedAt"] = row["playTime"].clone();
                }
                Some(song)
            })
            .collect();
        json!({"ok":true,"songs":songs})
    }
}
