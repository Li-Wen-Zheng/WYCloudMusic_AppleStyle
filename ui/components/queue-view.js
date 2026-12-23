// ---------- Queue & Comments ----------
const QUEUE_PAGE_SIZE = 200;
let queueRenderedCount = 0;

function queueRowHtml(t, i) {
  return `<div class="queue-item ${i === state.trackIndex ? "active" : ""}" data-q-idx="${i}" draggable="true">
    <input type="checkbox" class="qi-select" aria-label="选择歌曲">
    <div class="qi-left"><span class="qi-num">${i === state.trackIndex ? '<span class="qi-eq"><i></i><i></i><i></i></span>' : String(i + 1).padStart(2, "0")}</span>
    <div class="qi-meta"><div class="qi-title">${escHtml(t.title)}</div><div class="qi-artist">${escHtml(t.artist)}</div></div></div>
    <span class="qi-dur">${formatTime(t.duration)}</span>
    <button class="qi-more" title="更多操作">•••</button><button class="qi-delete" title="移除歌曲">×</button></div>`;
}

function appendQueueRows(targetCount) {
  const prev = queueRenderedCount;
  const next = Math.min(queue.length, Math.max(prev, targetCount));
  el.queueList.querySelector(".more-results")?.remove();
  if (next > prev) {
    let html = "";
    for (let i = prev; i < next; i++) html += queueRowHtml(queue[i], i);
    el.queueList.insertAdjacentHTML("beforeend", html);
    queueRenderedCount = next;
  }
  if (queueRenderedCount < queue.length) {
    pageButton(el.queueList, () => {
      appendQueueRows(queueRenderedCount + QUEUE_PAGE_SIZE);
      syncSelection();
    });
  }
}

function renderQueue() {
  if (!state.queueDirty) {
    const prev = state.renderedQueueIndex;
    if (prev === state.trackIndex && state.trackIndex < queueRenderedCount) return;
    if (state.trackIndex >= queueRenderedCount) {
      appendQueueRows(state.trackIndex + 60);
    }
    const rows = el.queueList.children;
    const oldRow = prev >= 0 && prev < queueRenderedCount ? rows[prev] : null;
    const newRow = state.trackIndex >= 0 && state.trackIndex < queueRenderedCount ? rows[state.trackIndex] : null;
    if (newRow) {
      if (oldRow) {
        oldRow.classList.remove("active");
        oldRow.querySelector(".qi-num").textContent = String(prev + 1).padStart(2, "0");
      }
      newRow.classList.add("active");
      newRow.querySelector(".qi-num").innerHTML = '<span class="qi-eq"><i></i><i></i><i></i></span>';
      state.renderedQueueIndex = state.trackIndex;
      return;
    }
  }
  state.renderedQueueIndex = state.trackIndex;
  state.queueDirty = false;
  queueRenderedCount = 0;
  el.queueCount.textContent = `${queue.length} 首歌曲`;
  if (!queue.length) {
    el.queueList.innerHTML = '<div class="empty-state">队列为空，请添加歌曲</div>';
  } else {
    el.queueList.replaceChildren();
    const initial = Math.min(queue.length, Math.max(QUEUE_PAGE_SIZE, state.trackIndex + 60));
    appendQueueRows(initial);
  }
  syncSelection();
  if (!delegatedContainers.has(el.queueList)) {
    delegatedContainers.add(el.queueList);
    el.queueList.addEventListener("click", (e) => {
      const it = e.target.closest(".queue-item");
      if (!it) return;
      const idx = Number(it.dataset.qIdx);
      if (e.target.closest(".qi-delete")) return removeQueueItems(new Set([queue[idx]]));
      if (e.target.closest(".qi-more")) return openRowMenu(e, el.queueList);
      if (selecting) {
        if (selectedSongs.has(queue[idx])) selectedSongs.delete(queue[idx]);
        else selectedSongs.add(queue[idx]);
        syncSelection();
        return;
      }
      if (idx === state.trackIndex) setPlaying(!state.isPlaying);
      else { resetOrder(); playTrackAt(idx, true); }
    });
  }
}

function renderComments() {
  state.commentsDirty = false;
  const list = state.currentComments || [];
  el.commentCount.textContent = state.currentCommentsTotal ? `${state.currentCommentsTotal.toLocaleString()} 条评论` : "暂无评论";
  if (!list.length) { el.commentsList.innerHTML = `<div class="empty-state">播放网易云歌曲后显示热评。</div>`; return; }
  el.commentsList.innerHTML = list
    .map((c) => `<div class="comment-card"><div class="comment-avatar">${c.avatar ? `<img src="${proxyImg(c.avatar, "120y120")}" loading="lazy" decoding="async" alt="" />` : escHtml(c.user[0])}</div><div class="comment-body"><div class="comment-head"><span class="comment-user">${escHtml(c.user)}</span><span class="comment-time">${escHtml(c.time)} · ${c.likes} 赞</span></div><p class="comment-text">${escHtml(c.text)}</p></div></div>`)
    .join("");
}
