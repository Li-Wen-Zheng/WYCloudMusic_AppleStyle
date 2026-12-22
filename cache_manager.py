"""Portable client config & 3-tier local disk cache manager (audio / images / meta).

Zero external dependencies. Thread-safe, atomic writes, bounded LRU eviction,
fast cached byte stats, and single-file magic-byte image typing.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import threading
import time
from pathlib import Path
from typing import Any


def get_app_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def _is_writable_dir(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".write_probe"
        probe.write_bytes(b"ok")
        probe.unlink(missing_ok=True)
        return True
    except Exception:
        return False


_LEGACY_APPDATA = Path(os.environ.get("APPDATA") or str(Path.home())) / "AppleNeteaseMusic"
_DATA_DIR_CACHE: Path | None = None
_DATA_DIR_LOCK = threading.Lock()


def get_app_data_dir() -> Path:
    """Portable <app_root>/data when writable; falls back to %APPDATA%/AppleNeteaseMusic."""
    global _DATA_DIR_CACHE
    with _DATA_DIR_LOCK:
        if _DATA_DIR_CACHE is not None:
            return _DATA_DIR_CACHE
        portable = get_app_root() / "data"
        if _is_writable_dir(portable):
            target = portable
        else:
            target = _LEGACY_APPDATA
            target.mkdir(parents=True, exist_ok=True)
        # One-time seamless login migration from legacy AppData location
        dst_session = target / "session.json"
        src_session = _LEGACY_APPDATA / "session.json"
        if target != _LEGACY_APPDATA and not dst_session.exists() and src_session.exists():
            try:
                shutil.copy2(src_session, dst_session)
            except Exception:
                pass
        _DATA_DIR_CACHE = target
        return target


def get_default_cache_dir() -> Path:
    portable_cache = get_app_root() / "cache"
    if _is_writable_dir(portable_cache):
        return portable_cache
    fallback = get_app_data_dir() / "cache"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


DEFAULT_CONFIG: dict[str, Any] = {
    "cacheDir": "",  # empty => get_default_cache_dir()
    "cacheMaxMB": 1024,  # 0 => unlimited
    "cacheAudio": True,
    "cacheImages": True,
    "cacheLyrics": True,
    "preloadNext": True,
    "closeBehavior": "tray",  # "tray" | "exit"
    "rememberPlayback": True,
    "perfMode": "balanced",  # "ultra" | "balanced" | "cinema"
    "window": {
        "width": 1280,
        "height": 800,
        "x": None,
        "y": None,
        "maximized": False,
    },
}

_VALID_EXT_BY_CTYPE = {
    "audio/flac": ".flac",
    "audio/x-flac": ".flac",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/aac": ".aac",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
}

_CTYPE_BY_EXT = {
    ".flac": "audio/flac",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
}


def detect_image_ctype(data: bytes, fallback: str = "image/jpeg") -> str:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return fallback


def audio_ext_for(ctype: str, url: str = "") -> str:
    base_ct = (ctype or "").split(";")[0].strip().lower()
    if base_ct in _VALID_EXT_BY_CTYPE:
        return _VALID_EXT_BY_CTYPE[base_ct]
    low = (url or "").lower().split("?")[0]
    for ext in _CTYPE_BY_EXT:
        if low.endswith(ext):
            return ext
    return ".mp3"


def audio_ctype_for_path(path: Path) -> str:
    return _CTYPE_BY_EXT.get(path.suffix.lower(), "audio/mpeg")


class CacheManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._evict_lock = threading.Lock()
        self._config_file = get_app_data_dir() / "client_config.json"
        self._config: dict[str, Any] = self._load_config()
        self._cache_dir: Path = self._resolve_cache_dir(self._config.get("cacheDir") or "")
        self._ensure_subdirs(self._cache_dir)
        self._stats_cache: dict[str, Any] | None = None
        self._stats_ts: float = 0.0
        self._evict_running = False
        self._cleanup_stale_parts()

    def _load_config(self) -> dict[str, Any]:
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        if self._config_file.exists():
            try:
                loaded = json.loads(self._config_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    for k, v in loaded.items():
                        if k == "window" and isinstance(v, dict):
                            cfg["window"].update(v)
                        elif k in cfg:
                            cfg[k] = v
            except Exception:
                pass
        if cfg.get("closeBehavior") not in ("tray", "exit"):
            cfg["closeBehavior"] = "tray"
        if cfg.get("perfMode") not in ("ultra", "balanced", "cinema"):
            cfg["perfMode"] = "balanced"
        try:
            cfg["cacheMaxMB"] = max(0, int(cfg.get("cacheMaxMB", 1024)))
        except Exception:
            cfg["cacheMaxMB"] = 1024
        return cfg

    def _save_config(self) -> None:
        tmp = self._config_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._config, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self._config_file)

    def _resolve_cache_dir(self, raw: str) -> Path:
        if raw and raw.strip():
            p = Path(raw.strip()).expanduser()
            if _is_writable_dir(p):
                return p.resolve()
        return get_default_cache_dir().resolve()

    def _ensure_subdirs(self, base: Path) -> None:
        for sub in ("audio", "images", "meta"):
            (base / sub).mkdir(parents=True, exist_ok=True)

    def _cleanup_stale_parts(self) -> None:
        try:
            now = time.time()
            for sub in ("audio", "images", "meta"):
                folder = self._cache_dir / sub
                if not folder.exists():
                    continue
                for f in folder.glob("*.part*"):
                    try:
                        if now - f.stat().st_mtime > 300:
                            f.unlink(missing_ok=True)
                    except Exception:
                        pass
        except Exception:
            pass

    @property
    def cache_dir(self) -> Path:
        with self._lock:
            return self._cache_dir

    def get_config(self) -> dict[str, Any]:
        with self._lock:
            out = json.loads(json.dumps(self._config))
            out["resolvedCacheDir"] = str(self._cache_dir)
            out["defaultCacheDir"] = str(get_default_cache_dir().resolve())
            out["dataDir"] = str(get_app_data_dir().resolve())
            out["appRoot"] = str(get_app_root().resolve())
            return out

    def update_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            migrate = bool(patch.get("migrateCache", False))
            if patch.get("resetCacheDir"):
                self._change_cache_dir_locked(get_default_cache_dir().resolve(), migrate=migrate, store_raw="")
            elif "cacheDir" in patch:
                raw_dir = str(patch.get("cacheDir") or "").strip()
                if not raw_dir:
                    self._change_cache_dir_locked(get_default_cache_dir().resolve(), migrate=migrate, store_raw="")
                else:
                    target = Path(raw_dir).expanduser()
                    if not _is_writable_dir(target):
                        raise ValueError(f"无法写入该目录：{raw_dir}")
                    self._change_cache_dir_locked(target.resolve(), migrate=migrate, store_raw=str(target.resolve()))

            if "cacheMaxMB" in patch:
                self._config["cacheMaxMB"] = max(0, int(patch["cacheMaxMB"]))
            for bool_key in ("cacheAudio", "cacheImages", "cacheLyrics", "preloadNext", "rememberPlayback"):
                if bool_key in patch:
                    self._config[bool_key] = bool(patch[bool_key])
            if patch.get("closeBehavior") in ("tray", "exit"):
                self._config["closeBehavior"] = patch["closeBehavior"]
            if patch.get("perfMode") in ("ultra", "balanced", "cinema"):
                self._config["perfMode"] = patch["perfMode"]
            if isinstance(patch.get("window"), dict):
                self._config["window"].update(patch["window"])
            self._save_config()
            self._invalidate_stats_locked()
        self.maybe_evict_async()
        return self.get_config()

    def _change_cache_dir_locked(self, target: Path, migrate: bool, store_raw: str) -> None:
        old = self._cache_dir
        self._ensure_subdirs(target)
        if migrate and old.exists() and old.resolve() != target.resolve():
            for sub in ("audio", "images", "meta"):
                sdir = old / sub
                ddir = target / sub
                if not sdir.exists():
                    continue
                for item in sdir.iterdir():
                    if not item.is_file() or item.name.endswith(".part"):
                        continue
                    dest = ddir / item.name
                    if not dest.exists():
                        try:
                            shutil.move(str(item), str(dest))
                        except Exception:
                            try:
                                shutil.copy2(str(item), str(dest))
                                item.unlink(missing_ok=True)
                            except Exception:
                                pass
        self._cache_dir = target
        self._config["cacheDir"] = store_raw
        self._invalidate_stats_locked()

    def _invalidate_stats_locked(self) -> None:
        self._stats_cache = None
        self._stats_ts = 0.0

    def get_stats(self, force: bool = False) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            if not force and self._stats_cache is not None and now - self._stats_ts < 4.0:
                return self._stats_cache
            base = self._cache_dir
            max_mb = int(self._config.get("cacheMaxMB", 1024))

        def _scan(sub: str) -> tuple[int, int]:
            total = 0
            count = 0
            folder = base / sub
            if folder.exists():
                try:
                    with os.scandir(folder) as it:
                        for entry in it:
                            if entry.is_file() and ".part" not in entry.name:
                                try:
                                    total += entry.stat().st_size
                                    count += 1
                                except OSError:
                                    pass
                except OSError:
                    pass
            return total, count

        a_bytes, a_cnt = _scan("audio")
        i_bytes, i_cnt = _scan("images")
        m_bytes, m_cnt = _scan("meta")
        total_bytes = a_bytes + i_bytes + m_bytes
        stats = {
            "cacheDir": str(base),
            "maxMB": max_mb,
            "audioBytes": a_bytes,
            "audioCount": a_cnt,
            "imageBytes": i_bytes,
            "imageCount": i_cnt,
            "metaBytes": m_bytes,
            "metaCount": m_cnt,
            "totalBytes": total_bytes,
            "totalFiles": a_cnt + i_cnt + m_cnt,
        }
        with self._lock:
            self._stats_cache = stats
            self._stats_ts = now
        return stats

    def clear_cache(self, category: str = "all") -> dict[str, Any]:
        cats = ("audio", "images", "meta") if category == "all" else (category,)
        with self._lock:
            base = self._cache_dir
        removed = 0
        for sub in cats:
            if sub not in ("audio", "images", "meta"):
                continue
            folder = base / sub
            if not folder.exists():
                continue
            try:
                with os.scandir(folder) as it:
                    for entry in it:
                        if entry.is_file():
                            try:
                                os.unlink(entry.path)
                                removed += 1
                            except OSError:
                                pass
            except OSError:
                pass
        with self._lock:
            self._invalidate_stats_locked()
        return {"ok": True, "removed": removed, "stats": self.get_stats(force=True)}

    def maybe_evict_async(self) -> None:
        with self._lock:
            max_mb = int(self._config.get("cacheMaxMB", 1024))
            if max_mb <= 0 or self._evict_running:
                return
            self._evict_running = True
            base = self._cache_dir
            cap_bytes = max_mb * 1024 * 1024

        def _worker() -> None:
            try:
                if not self._evict_lock.acquire(blocking=False):
                    return
                try:
                    entries: list[tuple[float, int, str]] = []
                    total = 0
                    for sub in ("audio", "images", "meta"):
                        folder = base / sub
                        if not folder.exists():
                            continue
                        with os.scandir(folder) as it:
                            for e in it:
                                if not e.is_file() or ".part" in e.name:
                                    continue
                                try:
                                    st = e.stat()
                                    entries.append((st.st_mtime, st.st_size, e.path))
                                    total += st.st_size
                                except OSError:
                                    pass
                    if total <= cap_bytes:
                        return
                    target = int(cap_bytes * 0.85)
                    entries.sort(key=lambda x: x[0])  # oldest first (LRU via mtime touch)
                    for _, sz, path in entries:
                        if total <= target:
                            break
                        try:
                            os.unlink(path)
                            total -= sz
                        except OSError:
                            pass
                    with self._lock:
                        self._invalidate_stats_locked()
                finally:
                    self._evict_lock.release()
            finally:
                with self._lock:
                    self._evict_running = False

        threading.Thread(target=_worker, daemon=True).start()

    # ---- Image Disk Cache ----
    def _image_path(self, url: str) -> Path:
        h = hashlib.sha1(url.encode("utf-8")).hexdigest()
        return self.cache_dir / "images" / f"{h}.img"

    def get_image(self, url: str) -> tuple[bytes, str] | None:
        if not self._config.get("cacheImages", True):
            return None
        path = self._image_path(url)
        try:
            if not path.is_file():
                return None
            data = path.read_bytes()
            if not data:
                return None
            # Touch mtime at most once per hour for cheap LRU
            try:
                now = time.time()
                if now - path.stat().st_mtime > 3600:
                    os.utime(path, (now, now))
            except OSError:
                pass
            return data, detect_image_ctype(data)
        except OSError:
            return None

    def put_image(self, url: str, data: bytes) -> None:
        if not self._config.get("cacheImages", True) or not data or len(data) > 4 * 1024 * 1024:
            return
        path = self._image_path(url)
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.part")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_bytes(data)
            tmp.replace(path)
            with self._lock:
                self._invalidate_stats_locked()
            self.maybe_evict_async()
        except OSError:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass

    # ---- Audio Disk Cache ----
    def find_audio(self, song_id: int, level: str) -> Path | None:
        if not song_id or not self._config.get("cacheAudio", True):
            return None
        safe_lvl = "".join(c for c in (level or "exhigh") if c.isalnum())
        folder = self.cache_dir / "audio"
        prefix = f"{int(song_id)}_{safe_lvl}."
        for ext in (".flac", ".m4a", ".mp3", ".aac", ".ogg", ".wav"):
            p = folder / f"{int(song_id)}_{safe_lvl}{ext}"
            try:
                if p.is_file() and p.stat().st_size > 16384:
                    now = time.time()
                    if now - p.stat().st_mtime > 3600:
                        os.utime(p, (now, now))
                    return p
            except OSError:
                pass
        return None

    def audio_target_path(self, song_id: int, level: str, ctype: str, url: str = "") -> Path:
        safe_lvl = "".join(c for c in (level or "exhigh") if c.isalnum())
        ext = audio_ext_for(ctype, url)
        folder = self.cache_dir / "audio"
        folder.mkdir(parents=True, exist_ok=True)
        return folder / f"{int(song_id)}_{safe_lvl}{ext}"

    def audio_part_path(self, target: Path) -> Path:
        return target.with_name(f"{target.name}.{threading.get_ident()}.part")

    def finalize_audio_part(self, part: Path, target: Path) -> None:
        try:
            if part.is_file() and part.stat().st_size > 16384:
                part.replace(target)
                with self._lock:
                    self._invalidate_stats_locked()
                self.maybe_evict_async()
            else:
                part.unlink(missing_ok=True)
        except OSError:
            try:
                part.unlink(missing_ok=True)
            except OSError:
                pass

    # ---- Metadata / Lyrics Disk Cache ----
    def _meta_path(self, key: str) -> Path:
        safe = "".join(c for c in key if c.isalnum() or c in ("_", "-"))
        return self.cache_dir / "meta" / f"{safe}.json"

    def get_meta(self, key: str, max_age_sec: float) -> tuple[Any | None, bool]:
        """Return (payload, is_fresh). If missing or expired past hard TTL, returns (None, False)."""
        if not self._config.get("cacheLyrics", True):
            return None, False
        path = self._meta_path(key)
        try:
            if not path.is_file():
                return None, False
            raw = json.loads(path.read_text(encoding="utf-8"))
            ts = float(raw.get("ts") or 0)
            age = time.time() - ts
            return raw.get("data"), (age <= max_age_sec)
        except Exception:
            return None, False

    def put_meta(self, key: str, data: Any) -> None:
        if not self._config.get("cacheLyrics", True):
            return
        path = self._meta_path(key)
        tmp = path.with_name(f"{path.name}.{threading.get_ident()}.part")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps({"ts": time.time(), "data": data}, ensure_ascii=False, separators=(",", ":"))
            tmp.write_text(payload, encoding="utf-8")
            tmp.replace(path)
            with self._lock:
                self._invalidate_stats_locked()
        except Exception:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass

    def delete_meta_prefix(self, prefix: str) -> None:
        folder = self.cache_dir / "meta"
        if not folder.exists():
            return
        try:
            with os.scandir(folder) as it:
                for e in it:
                    if e.is_file() and e.name.startswith(prefix):
                        try:
                            os.unlink(e.path)
                        except OSError:
                            pass
            with self._lock:
                self._invalidate_stats_locked()
        except OSError:
            pass
