// Custom Liquid Glass dropdown enhancing native <select> elements in-place.
// Keeps the original <select> in the DOM (sr-only) so existing listeners,
// programmatic .value writes, and automated selectors keep working seamlessly.
(function () {
  const enhanced = new WeakMap();
  let activeInstance = null;
  let portalMenu = null;
  let closeTimer = 0;

  function ensurePortal() {
    if (portalMenu && portalMenu.isConnected) return portalMenu;
    portalMenu = document.createElement("div");
    portalMenu.className = "gs-menu";
    portalMenu.setAttribute("role", "listbox");
    portalMenu.setAttribute("aria-hidden", "true");
    portalMenu.hidden = true;
    document.body.appendChild(portalMenu);
    return portalMenu;
  }

  function closeGlassSelect(returnFocus = false) {
    if (!activeInstance) return;
    const inst = activeInstance;
    activeInstance = null;
    inst.wrap.classList.remove("is-open");
    inst.trigger.setAttribute("aria-expanded", "false");
    if (portalMenu) {
      portalMenu.classList.remove("is-open");
      portalMenu.setAttribute("aria-hidden", "true");
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!activeInstance && portalMenu) {
          portalMenu.hidden = true;
          portalMenu.replaceChildren();
        }
      }, 210);
    }
    if (returnFocus && inst.trigger.isConnected) inst.trigger.focus({ preventScroll: true });
  }

  function syncInstance(inst) {
    if (!inst) return;
    const { select, wrap, trigger, label } = inst;
    const selected = select.options[select.selectedIndex] || select.options[0];
    label.textContent = selected ? selected.textContent : "";
    trigger.disabled = !!select.disabled;
    wrap.classList.toggle("is-disabled", !!select.disabled);
    const ariaLabel = select.getAttribute("aria-label");
    if (ariaLabel) trigger.setAttribute("aria-label", ariaLabel);
    if (activeInstance === inst && portalMenu && !portalMenu.hidden) {
      const items = portalMenu.querySelectorAll(".gs-option");
      items.forEach((btn) => {
        const isSel = btn.dataset.gsIdx === String(select.selectedIndex);
        btn.classList.toggle("is-selected", isSel);
        btn.setAttribute("aria-selected", String(isSel));
      });
    }
  }

  function positionMenu(trigger, menu) {
    const rect = trigger.getBoundingClientRect();
    const gap = 7;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minW = Math.max(rect.width, 138);
    menu.style.minWidth = `${Math.round(minW)}px`;
    menu.style.maxWidth = `${Math.min(280, vw - 20)}px`;

    // Measure natural height after attaching options
    const menuRect = menu.getBoundingClientRect();
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < Math.min(menuRect.height, 260) && spaceAbove > spaceBelow;

    const maxH = Math.max(120, Math.min(290, (openUp ? spaceAbove : spaceBelow) - gap));
    menu.style.maxHeight = `${Math.floor(maxH)}px`;

    const finalH = Math.min(menu.scrollHeight + 2, maxH);
    const finalW = Math.max(minW, menu.offsetWidth);
    let left = rect.left;
    if (left + finalW > vw - 10) left = Math.max(10, rect.right - finalW);
    if (left < 10) left = 10;

    const top = openUp
      ? Math.max(10, rect.top - finalH - gap)
      : Math.min(vh - finalH - 10, rect.bottom + gap);

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.classList.toggle("open-up", openUp);
    const originX = clamp ? clamp(((rect.left + rect.width * 0.5 - left) / Math.max(finalW, 1)) * 100, 14, 86) : 50;
    menu.style.transformOrigin = `${originX.toFixed(0)}% ${openUp ? "100%" : "0%"}`;
  }

  function openGlassSelect(inst) {
    if (inst.select.disabled) return;
    if (activeInstance === inst) {
      closeGlassSelect(false);
      return;
    }
    if (activeInstance) closeGlassSelect(false);

    clearTimeout(closeTimer);
    const menu = ensurePortal();
    const frag = document.createDocumentFragment();
    const opts = inst.select.options;
    let selectedBtn = null;

    for (let i = 0; i < opts.length; i++) {
      const opt = opts[i];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "gs-option";
      btn.setAttribute("role", "option");
      btn.dataset.gsIdx = String(i);
      btn.style.setProperty("--gs-i", String(Math.min(i, 9)));
      const isSelected = i === inst.select.selectedIndex;
      btn.classList.toggle("is-selected", isSelected);
      btn.setAttribute("aria-selected", String(isSelected));
      if (opt.disabled) {
        btn.disabled = true;
        btn.classList.add("is-disabled");
      }
      const text = document.createElement("span");
      text.className = "gs-option-label";
      text.textContent = opt.textContent;
      const check = document.createElement("span");
      check.className = "gs-option-check";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3.2 8.4 6.6 11.8 12.8 4.6"/></svg>`;
      btn.append(text, check);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (opt.disabled) return;
        const prev = inst.select.selectedIndex;
        inst.select.selectedIndex = i;
        syncInstance(inst);
        // Tactile bounce on trigger after selection
        inst.trigger.classList.remove("gs-pop");
        void inst.trigger.offsetWidth;
        inst.trigger.classList.add("gs-pop");
        closeGlassSelect(true);
        if (prev !== i) {
          inst.select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      if (isSelected) selectedBtn = btn;
      frag.appendChild(btn);
    }

    menu.replaceChildren(frag);
    menu.classList.remove("is-open", "open-up");
    menu.hidden = false;
    menu.setAttribute("aria-hidden", "false");
    positionMenu(inst.trigger, menu);

    activeInstance = inst;
    inst.wrap.classList.add("is-open");
    inst.trigger.setAttribute("aria-expanded", "true");

    requestAnimationFrame(() => {
      if (activeInstance !== inst) return;
      menu.classList.add("is-open");
      selectedBtn?.scrollIntoView({ block: "nearest" });
    });
  }

  function stepSelection(inst, delta) {
    const opts = inst.select.options;
    if (!opts.length) return;
    let idx = inst.select.selectedIndex;
    for (let tries = 0; tries < opts.length; tries++) {
      idx = (idx + delta + opts.length) % opts.length;
      if (!opts[idx].disabled) {
        inst.select.selectedIndex = idx;
        syncInstance(inst);
        inst.select.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
    }
  }

  function enhanceSelect(select) {
    if (!select || select.tagName !== "SELECT") return null;
    if (enhanced.has(select)) {
      const existing = enhanced.get(select);
      syncInstance(existing);
      return existing;
    }

    const wrap = document.createElement("span");
    wrap.className = "gs-wrap";
    if (select.classList.contains("offline-tier")) wrap.classList.add("gs-tier");
    if (select.closest('[data-settings-pane="sound"]')) wrap.classList.add("gs-compact");

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "gs-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("data-glass-shine", "");

    const label = document.createElement("span");
    label.className = "gs-label";

    const chevron = document.createElement("span");
    chevron.className = "gs-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 6 8 10 12 6"/></svg>`;

    trigger.append(label, chevron);
    select.parentNode.insertBefore(wrap, select);
    wrap.append(trigger, select);
    select.classList.add("gs-native");
    select.tabIndex = -1;

    const inst = { select, wrap, trigger, label };
    enhanced.set(select, inst);

    trigger.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openGlassSelect(inst);
    });

    trigger.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openGlassSelect(inst);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (activeInstance === inst) focusMenuOption(1);
        else stepSelection(inst, 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (activeInstance === inst) focusMenuOption(-1);
        else stepSelection(inst, -1);
      } else if (e.key === "Escape" && activeInstance === inst) {
        e.preventDefault();
        closeGlassSelect(true);
      }
    });

    select.addEventListener("change", () => syncInstance(inst));
    syncInstance(inst);
    return inst;
  }

  function focusMenuOption(dir) {
    if (!portalMenu || portalMenu.hidden) return;
    const enabled = Array.from(portalMenu.querySelectorAll(".gs-option:not(:disabled)"));
    if (!enabled.length) return;
    const cur = enabled.indexOf(document.activeElement);
    const sel = enabled.findIndex((b) => b.classList.contains("is-selected"));
    const base = cur >= 0 ? cur : (sel >= 0 ? sel : 0);
    const next = (base + dir + enabled.length) % enabled.length;
    enabled[next].focus({ preventScroll: true });
    enabled[next].scrollIntoView({ block: "nearest" });
  }

  function enhanceGlassSelects(root = document) {
    if (!root) return;
    const list = root.tagName === "SELECT" ? [root] : root.querySelectorAll("select");
    for (let i = 0; i < list.length; i++) enhanceSelect(list[i]);
  }

  function syncGlassSelect(select) {
    if (!select) return;
    const inst = enhanced.get(select);
    if (inst) syncInstance(inst);
    else enhanceSelect(select);
  }

  // Global dismissal & keyboard routing (single lightweight listeners)
  document.addEventListener("pointerdown", (e) => {
    if (!activeInstance) return;
    const ownerLabel = activeInstance.wrap.closest("label");
    if (portalMenu?.contains(e.target) || activeInstance.wrap.contains(e.target) || ownerLabel?.contains(e.target)) return;
    closeGlassSelect(false);
  });

  document.addEventListener("keydown", (e) => {
    if (!activeInstance) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeGlassSelect(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusMenuOption(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusMenuOption(-1);
    } else if (e.key === "Tab") {
      closeGlassSelect(false);
    }
  }, true);

  document.addEventListener("scroll", (e) => {
    if (!activeInstance) return;
    if (portalMenu && (e.target === portalMenu || portalMenu.contains(e.target))) return;
    closeGlassSelect(false);
  }, true);

  window.addEventListener("resize", () => {
    if (activeInstance && portalMenu && !portalMenu.hidden) {
      positionMenu(activeInstance.trigger, portalMenu);
    }
  });
  window.addEventListener("blur", () => closeGlassSelect(false));

  window.enhanceGlassSelects = enhanceGlassSelects;
  window.syncGlassSelect = syncGlassSelect;
  window.closeGlassSelect = closeGlassSelect;
})();
