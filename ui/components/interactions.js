// Global Liquid Glass micro-interaction engine:
// - Floating spring sidebar indicator & sliding capsule thumbs for all segmented controls
// - Delegated GPU click ripples & cursor-following glass specular glint (zero idle CPU)
// - Heart burst particles, transport kinetic kicks, and hover preview tooltips on sliders
(function () {
  const reducedMotionQuery = typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

  function motionAllowed() {
    if (document.documentElement.getAttribute("data-perf") === "ultra") return false;
    if (reducedMotionQuery?.matches) return false;
    return true;
  }

  function triggerAnimClass(node, cls, durationMs = 520) {
    if (!node || !motionAllowed()) return;
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
    clearTimeout(node._fxAnimTimer);
    node._fxAnimTimer = setTimeout(() => node.classList.remove(cls), durationMs);
  }

  // ---------- 1. Floating Sidebar Active Indicator ----------
  let navIndicator = null;
  let lastNavY = null;
  let navGlideTimer = 0;

  function ensureNavIndicator() {
    const nav = document.querySelector(".sidebar-nav");
    if (!nav) return null;
    if (!navIndicator || !navIndicator.isConnected) {
      navIndicator = nav.querySelector(".nav-indicator");
      if (!navIndicator) {
        navIndicator = document.createElement("span");
        navIndicator.className = "nav-indicator";
        navIndicator.setAttribute("aria-hidden", "true");
        nav.prepend(navIndicator);
      }
    }
    return navIndicator;
  }

  function syncNavIndicator(instant = false) {
    const ind = ensureNavIndicator();
    const nav = ind?.parentElement;
    if (!ind || !nav) return;
    const active = nav.querySelector(".nav-item.active");
    if (!active) {
      ind.classList.remove("is-visible");
      lastNavY = null;
      return;
    }
    const y = active.offsetTop;
    const h = active.offsetHeight;
    if (h <= 0) return;

    if (instant || lastNavY === null || !motionAllowed()) {
      ind.classList.add("no-trans");
      ind.style.height = `${h}px`;
      ind.style.transform = `translate3d(0, ${y}px, 0)`;
      ind.classList.add("is-visible");
      void ind.offsetWidth;
      ind.classList.remove("no-trans");
    } else {
      const moving = Math.abs(y - lastNavY) > 2;
      ind.style.height = `${h}px`;
      ind.style.transform = `translate3d(0, ${y}px, 0)`;
      ind.classList.add("is-visible");
      if (moving) {
        ind.dataset.dir = y > lastNavY ? "down" : "up";
        ind.classList.remove("is-gliding");
        void ind.offsetWidth;
        ind.classList.add("is-gliding");
        clearTimeout(navGlideTimer);
        navGlideTimer = setTimeout(() => ind.classList.remove("is-gliding"), 360);
      }
    }
    lastNavY = y;
  }

  // ---------- 2. Sliding Glass Pill Thumbs (Home Layouts, Search Tabs, Drawer Tabs, Mini-Segs) ----------
  const segLastPos = new WeakMap();

  function syncSegThumb(container, instant = false) {
    if (!container) return;
    const active = container.querySelector('button.active, button[aria-pressed="true"]');
    let thumb = container.querySelector(":scope > .glass-seg-thumb");
    if (!thumb) {
      thumb = document.createElement("span");
      thumb.className = "glass-seg-thumb";
      thumb.setAttribute("aria-hidden", "true");
      container.prepend(thumb);
    }
    if (!active) {
      thumb.style.opacity = "0";
      return;
    }
    const left = active.offsetLeft;
    const top = active.offsetTop;
    const width = active.offsetWidth;
    const height = active.offsetHeight;
    if (width <= 0 || height <= 0) return;

    const prev = segLastPos.get(container);
    const shouldInstant = instant || !prev || !motionAllowed();
    if (shouldInstant) {
      thumb.classList.add("no-trans");
    }
    thumb.style.width = `${width}px`;
    thumb.style.height = `${height}px`;
    thumb.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    thumb.style.opacity = "1";
    if (shouldInstant) {
      void thumb.offsetWidth;
      thumb.classList.remove("no-trans");
    } else if (Math.abs(prev.left - left) > 2) {
      thumb.classList.remove("is-shifting");
      void thumb.offsetWidth;
      thumb.classList.add("is-shifting");
      clearTimeout(thumb._shiftTimer);
      thumb._shiftTimer = setTimeout(() => thumb.classList.remove("is-shifting"), 340);
    }
    segLastPos.set(container, { left, width });
  }

  function syncAllSegThumbs(root = document, instant = false) {
    if (!root) return;
    const groups = root.querySelectorAll(".home-layouts, .search-tabs, .drawer-tabs, .mini-seg");
    for (let i = 0; i < groups.length; i++) {
      syncSegThumb(groups[i], instant);
    }
  }

  // ---------- 3. Delegated Liquid Click Ripple ----------
  const RIPPLE_SELECTOR = [
    ".nav-item",
    ".side-pl-btn",
    ".home-layouts button",
    ".dock-ctrl",
    ".transport-btn",
    ".transport-sub",
    ".play-btn",
    ".icon-pill",
    ".icon-chrome-btn",
    ".imm-back-btn",
    ".util-icon-btn",
    ".account-pill",
    ".section-action-btn",
    ".modal-btn",
    ".skin-edit-btn",
    ".reset-btn",
    ".import-btn",
    ".qlp-fab",
    ".qlp-chip-sm",
    ".qlp-toggle",
    ".preset-btn",
    ".theme-card",
    ".drawer-tab",
    ".drawer-close",
    ".search-tab-btn",
    ".mini-seg button",
    ".seg-btn",
    ".mini-chip",
    ".sync-back-btn",
    ".gs-trigger",
    ".gs-option",
    ".song-menu button",
    ".queue-tools button",
    ".feature-play",
    ".home-feature",
    ".pl-play-badge",
    ".tr-like-btn",
    ".track-row",
    ".queue-item",
  ].join(",");

  function spawnRipple(target, clientX, clientY) {
    if (!target || target.disabled || !motionAllowed()) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    // Cap concurrent ripples per button so rapid clicking never accumulates DOM nodes
    const existing = target.querySelectorAll(":scope > .fx-ripple");
    if (existing.length >= 2) existing[0].remove();

    const size = Math.min(Math.max(rect.width, rect.height) * 2.15, 520);
    const x = clientX ? clientX - rect.left : rect.width * 0.5;
    const y = clientY ? clientY - rect.top : rect.height * 0.5;

    const ripple = document.createElement("span");
    ripple.className = "fx-ripple";
    ripple.setAttribute("aria-hidden", "true");
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${x - size * 0.5}px`;
    ripple.style.top = `${y - size * 0.5}px`;

    target.classList.add("fx-ripple-host");
    target.appendChild(ripple);

    let removed = false;
    const cleanup = () => {
      if (removed) return;
      removed = true;
      ripple.remove();
    };
    ripple.addEventListener("animationend", cleanup, { once: true });
    setTimeout(cleanup, 620);
  }

  // ---------- 4. Heart Like Particle Burst (Zero Clipping, Self-Cleaning) ----------
  const HEART_ANGLES = [0, 58, 122, 180, 238, 302];

  function triggerHeartBurst(target) {
    if (!target) return;
    triggerAnimClass(target, "fx-heart-pop", 480);
    if (!motionAllowed()) return;

    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;

    const burst = document.createElement("span");
    burst.className = "fx-heart-burst";
    burst.setAttribute("aria-hidden", "true");
    burst.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`;

    const ring = document.createElement("i");
    ring.className = "fx-heart-ring";
    burst.appendChild(ring);

    for (let i = 0; i < HEART_ANGLES.length; i++) {
      const spark = document.createElement("i");
      spark.className = "fx-heart-spark";
      const rad = (HEART_ANGLES[i] * Math.PI) / 180;
      const dist = i % 2 === 0 ? 22 : 17;
      spark.style.setProperty("--dx", `${(Math.cos(rad) * dist).toFixed(1)}px`);
      spark.style.setProperty("--dy", `${(Math.sin(rad) * dist).toFixed(1)}px`);
      spark.style.setProperty("--sd", `${i * 22}ms`);
      burst.appendChild(spark);
    }

    document.body.appendChild(burst);
    setTimeout(() => burst.remove(), 580);
  }

  // ---------- 5. Play Button Pulse Ring ----------
  function triggerPlayPulse(btn) {
    if (!btn || !motionAllowed()) return;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ring = document.createElement("span");
    ring.className = "fx-play-shock";
    ring.setAttribute("aria-hidden", "true");
    ring.style.width = `${rect.width}px`;
    ring.style.height = `${rect.height}px`;
    ring.style.transform = `translate3d(${rect.left.toFixed(1)}px, ${rect.top.toFixed(1)}px, 0)`;
    document.body.appendChild(ring);
    const cleanup = () => ring.remove();
    ring.addEventListener("animationend", cleanup, { once: true });
    setTimeout(cleanup, 520);
  }

  // ---------- 6. Cursor-Following Liquid Glass Specular Shine (rAF Throttled, Zero Reflow) ----------
  const SHINE_SELECTOR = "[data-glass-shine], .home-layouts, .home-feature, .pl-cover-wrap, .theme-card, .preset-btn, .qlp-chip-sm, .gs-trigger";
  let shineTarget = null;
  let shineRect = null;
  let shineRaf = 0;
  let shineClientX = 0;
  let shineClientY = 0;

  function applyShineFrame() {
    shineRaf = 0;
    if (!shineTarget || !shineRect || shineRect.width <= 0 || shineRect.height <= 0) return;
    const gx = ((shineClientX - shineRect.left) / shineRect.width) * 100;
    const gy = ((shineClientY - shineRect.top) / shineRect.height) * 100;
    shineTarget.style.setProperty("--gx", `${Math.max(-10, Math.min(110, gx)).toFixed(1)}%`);
    shineTarget.style.setProperty("--gy", `${Math.max(-10, Math.min(110, gy)).toFixed(1)}%`);
  }

  function clearShine() {
    if (shineTarget) {
      shineTarget.classList.remove("is-shining");
      shineTarget = null;
      shineRect = null;
    }
    if (shineRaf) {
      cancelAnimationFrame(shineRaf);
      shineRaf = 0;
    }
  }

  // ---------- 7. Floating Hover Preview Tooltip, Rail Ghost Fill & Volume Knobs ----------
  function attachSliderTooltip(trackEl, formatFn, withGhost = false) {
    if (!trackEl || trackEl._hasSliderTip) return;
    trackEl._hasSliderTip = true;
    const tip = document.createElement("span");
    tip.className = "slider-tip";
    tip.setAttribute("aria-hidden", "true");
    trackEl.appendChild(tip);

    let ghost = null;
    if (withGhost) {
      const rail = trackEl.querySelector(".dock-track-rail, .progress-rail, .vol-track-rail");
      if (rail) {
        ghost = document.createElement("span");
        ghost.className = "slider-hover-fill";
        ghost.setAttribute("aria-hidden", "true");
        rail.prepend(ghost);
      }
    }

    let cachedRect = null;
    let tipRaf = 0;
    let latestX = 0;

    const renderTip = () => {
      tipRaf = 0;
      if (!cachedRect || cachedRect.width <= 0) return;
      const ratio = clamp((latestX - cachedRect.left) / cachedRect.width, 0, 1);
      tip.textContent = formatFn(ratio);
      const px = clamp(latestX - cachedRect.left, 16, cachedRect.width - 16);
      tip.style.transform = `translate3d(${px.toFixed(1)}px, 0, 0) translateX(-50%)`;
      if (ghost) ghost.style.transform = `scaleX(${ratio.toFixed(4)})`;
    };

    const scheduleTip = (clientX) => {
      latestX = clientX;
      if (!tipRaf) tipRaf = requestAnimationFrame(renderTip);
    };

    trackEl.addEventListener("pointerenter", (e) => {
      cachedRect = trackEl.getBoundingClientRect();
      tip.classList.add("is-visible");
      if (ghost) ghost.classList.add("is-visible");
      scheduleTip(e.clientX);
    });
    trackEl.addEventListener("pointerdown", (e) => {
      cachedRect = trackEl.getBoundingClientRect();
      tip.classList.add("is-visible");
      if (ghost) ghost.classList.add("is-visible");
      scheduleTip(e.clientX);
    });
    trackEl.addEventListener("pointermove", (e) => {
      if (!cachedRect) cachedRect = trackEl.getBoundingClientRect();
      scheduleTip(e.clientX);
    });
    trackEl.addEventListener("pointerleave", () => {
      if (trackEl.classList.contains("dragging")) return;
      tip.classList.remove("is-visible");
      if (ghost) ghost.classList.remove("is-visible");
      cachedRect = null;
    });
    trackEl.addEventListener("pointerup", () => {
      if (!trackEl.matches(":hover")) {
        tip.classList.remove("is-visible");
        if (ghost) ghost.classList.remove("is-visible");
        cachedRect = null;
      }
    });
  }

  function syncVolumeKnobs(ratio) {
    const pct = `${(clamp(ratio, 0, 1) * 100).toFixed(2)}%`;
    if (el.dockVolTrack) el.dockVolTrack.style.setProperty("--vol-pct", pct);
    if (el.volTrack) el.volTrack.style.setProperty("--vol-pct", pct);
  }

  function ensureVolumeKnobs() {
    for (const track of [el.dockVolTrack, el.volTrack]) {
      if (!track || track.querySelector(".vol-knob")) continue;
      const knob = document.createElement("span");
      knob.className = "vol-knob";
      knob.setAttribute("aria-hidden", "true");
      track.appendChild(knob);
    }
    syncVolumeKnobs(state.muted ? 0 : state.volume);
  }

  // ---------- 8. Home Layout Switch Choreography ----------
  let layoutSwitchTimer = 0;
  function animateHomeLayoutSwitch() {
    if (!el.viewHome || !motionAllowed()) return;
    el.viewHome.classList.remove("layout-switching");
    void el.viewHome.offsetWidth;
    el.viewHome.classList.add("layout-switching");
    clearTimeout(layoutSwitchTimer);
    layoutSwitchTimer = setTimeout(() => el.viewHome.classList.remove("layout-switching"), 420);
  }

  // ---------- 9. Track Change Dock Micro-Transition ----------
  function animateDockTrackSwap(direction = "next") {
    const meta = document.querySelector(".dock-meta");
    const cover = document.querySelector(".dock-cover-wrap");
    const cls = direction === "prev" ? "fx-track-prev" : "fx-track-next";
    if (meta) triggerAnimClass(meta, cls, 340);
    if (cover) triggerAnimClass(cover, "fx-cover-pop", 380);
  }

  // ---------- 10. Global Wiring ----------
  function bindInteractions() {
    // Delegated ripple + directional micro-animations on pointerdown
    document.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const rippleTarget = e.target.closest(RIPPLE_SELECTOR);
      if (rippleTarget) spawnRipple(rippleTarget, e.clientX, e.clientY);
    }, { passive: true });

    // Delegated specular glass glint on pointermove (zero work when pointer isn't over glass)
    document.addEventListener("pointermove", (e) => {
      if (!motionAllowed()) {
        if (shineTarget) clearShine();
        return;
      }
      const hit = e.target?.closest?.(SHINE_SELECTOR);
      if (hit !== shineTarget) {
        if (shineTarget) shineTarget.classList.remove("is-shining");
        shineTarget = hit || null;
        shineRect = shineTarget ? shineTarget.getBoundingClientRect() : null;
        if (shineTarget) shineTarget.classList.add("is-shining");
      }
      if (!shineTarget) return;
      shineClientX = e.clientX;
      shineClientY = e.clientY;
      if (!shineRaf) shineRaf = requestAnimationFrame(applyShineFrame);
    }, { passive: true });

    window.addEventListener("blur", clearShine);
    document.addEventListener("pointerleave", clearShine);

    // Sidebar item signature icon bounce on click
    document.querySelector(".sidebar-nav")?.addEventListener("click", (e) => {
      const item = e.target.closest(".nav-item");
      if (item) triggerAnimClass(item, "fx-nav-pop", 460);
    });

    // Transport button kinetic kicks
    [el.miniPrevBtn, el.prevBtn].forEach((b) =>
      b?.addEventListener("click", () => {
        triggerAnimClass(b, "fx-kick-left", 320);
        animateDockTrackSwap("prev");
      })
    );
    [el.miniNextBtn, el.nextBtn].forEach((b) =>
      b?.addEventListener("click", () => {
        triggerAnimClass(b, "fx-kick-right", 320);
        animateDockTrackSwap("next");
      })
    );
    [el.miniPlayBtn, el.playBtn].forEach((b) =>
      b?.addEventListener("click", () => {
        triggerAnimClass(b, "fx-play-bounce", 380);
        triggerPlayPulse(b);
      })
    );
    [el.miniShuffleBtn, el.shuffleBtn].forEach((b) =>
      b?.addEventListener("click", () => triggerAnimClass(b, "fx-shuffle-pop", 380))
    );
    [el.miniRepeatBtn, el.repeatBtn].forEach((b) =>
      b?.addEventListener("click", () => triggerAnimClass(b, "fx-repeat-spin", 420))
    );
    [el.miniLyricsBtn, el.miniCommentsBtn, el.miniQueueBtn].forEach((b) =>
      b?.addEventListener("click", () => triggerAnimClass(b, "fx-ctrl-pop", 360))
    );
    [el.dockMuteBtn, el.muteBtn].forEach((b) =>
      b?.addEventListener("click", () => {
        triggerAnimClass(b, state.muted ? "fx-mute-shake" : "fx-ctrl-pop", 360);
      })
    );
    [el.themeBtn, el.immThemeBtn].forEach((b) =>
      b?.addEventListener("click", () => triggerAnimClass(b, "fx-sun-spin", 460))
    );
    el.pinBtn?.addEventListener("click", () => triggerAnimClass(el.pinBtn, "fx-pin-bounce", 400));

    // Immersive segmented control elastic shift pulse
    el.segControl?.addEventListener("click", (e) => {
      if (!e.target.closest(".seg-btn")) return;
      const thumb = el.segControl.querySelector(".seg-thumb");
      if (thumb) triggerAnimClass(thumb, "is-shifting", 340);
    });

    // Slider hover preview tooltips + volume knobs
    const getDuration = () => {
      const m = audio.audioEl;
      return audio.usingLocalFile && isFinite(m.duration) && m.duration > 1
        ? m.duration
        : (currentTrack()?.duration || state.duration || 180);
    };
    attachSliderTooltip(el.miniProgressTrack, (r) => formatTime(r * getDuration()), true);
    attachSliderTooltip(el.progressTrack, (r) => formatTime(r * getDuration()), true);
    attachSliderTooltip(el.dockVolTrack, (r) => `${Math.round(r * 100)}%`, true);
    attachSliderTooltip(el.volTrack, (r) => `${Math.round(r * 100)}%`, true);
    ensureVolumeKnobs();

    // Keep sliding indicators accurate on window resize
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        syncNavIndicator(true);
        syncAllSegThumbs(document, true);
      }, 60);
    });

    // Initial placement without transition flash
    requestAnimationFrame(() => {
      syncNavIndicator(true);
      syncAllSegThumbs(document, true);
    });
  }

  window.uiFx = {
    bind: bindInteractions,
    syncNavIndicator,
    syncSegThumb,
    syncAllSegThumbs,
    triggerHeartBurst,
    triggerAnimClass,
    syncVolumeKnobs,
    animateHomeLayoutSwitch,
    animateDockTrackSwap,
  };
})();
