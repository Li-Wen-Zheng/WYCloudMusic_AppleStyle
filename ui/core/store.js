// Store queue metadata and imported File objects in IndexedDB. Blob URLs
// are only meaningful in the current webview and must be recreated on load.
let queueDB;
let savedAutoTracksRev = -1;

function indexedQueue(key, snapshot) {
  queueDB ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("apple-netease-queues", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("queues");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return queueDB.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction("queues", snapshot === undefined ? "readonly" : "readwrite");
    const store = tx.objectStore("queues");
    const request = snapshot === undefined ? store.get(key) :
      snapshot === null ? store.delete(key) : store.put(snapshot, key);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  }));
}

// Serialize reads and writes so a slow save cannot overwrite a newer snapshot.
let lastWrite = Promise.resolve();
function orderedStore(operation) {
  const run = lastWrite.then(operation);
  lastWrite = run.catch(() => {});
  return run;
}

async function desktopStore(request) {
  const reply = await window.pywebview.api.store(request);
  if (!reply?.ok) throw Error(reply?.error || "资料库不可用");
  return reply;
}

function queueStorage(key, snapshot) {
  if (!window.pywebview?.api?.store) {
    if (key === "auto" && snapshot?._stateOnly) {
      return orderedStore(async () => {
        const cur = await indexedQueue("auto");
        if (cur && typeof cur === "object") {
          const { _stateOnly, ...rest } = snapshot;
          await indexedQueue("auto", { ...cur, ...rest });
        }
      });
    }
    return indexedQueue(key, snapshot);
  }
  return orderedStore(async () => {
    const request = { action: "queue", key };
    if (snapshot === undefined) {
      const { data } = await desktopStore(request);
      if (data === undefined) return indexedQueue(key);
      if (data?.inBrowser) {
        const idb = await indexedQueue(key);
        return idb && data._state ? { ...idb, ...data._state } : idb;
      }
      return data;
    }
    if (snapshot === null) {
      if (key === "auto") savedAutoTracksRev = -1;
      await desktopStore({ ...request, data: null });
      await indexedQueue(key, null).catch(() => {});
      return;
    }
    if (key === "auto" && snapshot._stateOnly) {
      const { _stateOnly, ...rest } = snapshot;
      await desktopStore({ action: "queue", key: "auto_state", data: rest });
      return;
    }
    // Preserve File objects and huge queues without double-serializing normal queues.
    let inBrowser = !!snapshot?.tracks?.some(t => t.file);
    if (!inBrowser) {
      const jsonStr = JSON.stringify(snapshot);
      inBrowser = jsonStr.length > 1200000 && new Blob([jsonStr]).size > 3800000;
    }
    if (inBrowser) await indexedQueue(key, snapshot);
    await desktopStore({ ...request, data: inBrowser ? { inBrowser: true } : snapshot });
    if (!inBrowser) await indexedQueue(key, null).catch(() => {});
  });
}

function historyStore(action, uid, song) {
  const key = "history-" + uid;
  if (!window.pywebview?.api?.store) {
    if (action === "clear") return localStorage.removeItem(key);
    const songs = readStored(key, []);
    if (action === "history") return songs;
    songs.unshift(song);
    try { localStorage.setItem(key, JSON.stringify(songs.slice(0, 1000))); } catch {}
    return;
  }
  return orderedStore(async () => {
    const legacy = readStored(key, []);
    const result = await desktopStore({ action, uid, song, legacy });
    if (legacy.length || action === "clear") localStorage.removeItem(key);
    return result.songs;
  });
}
