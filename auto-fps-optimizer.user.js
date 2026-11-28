// ==UserScript==
// @name         Auto FPS Optimizer
// @namespace    https://github.com/kai-the-coder
// @version      0.0.4
// @description  Detects page FPS and applies invisible rendering optimizations when the frame rate drops.
// @author       kai-the-coder
// @copyright    2026 kai-the-coder
// @license      AGPL-3.0-only
// @homepageURL  https://github.com/kai-the-coder
// @supportURL   https://github.com/kai-the-coder
// @match        *://*/*
// @run-at       document-idle
// @noframes
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const win = window;
  const doc = document;
  const mark = Symbol.for('kai-the-coder.auto-fps-optimizer');

  // Skip if another copy already loaded. Inject twice and things break.
  try {
    if (win[mark]) return;
    win[mark] = true;
  } catch {}

  if (typeof win.requestAnimationFrame !== 'function') return;

  console.log('Auto FPS Optimizer is working.');

  // 38 = 50 * 0.75. Tried 40 first, false-triggered too much.
  const FPS_LOW = 50;
  const FPS_VERY_LOW = 38;
  const FPS_RECOVER = 55;
  // Tested 0.08 and 0.2. 0.12 feels right.
  const SMOOTHING = 0.12;
  // Punish fast, forgive slow. Recovery being slower is on purpose.
  const HOLD_UP = 2000;
  const HOLD_DOWN = 5000;
  const COOLDOWN = 2500;
  const SCAN_INTERVAL = 1800;
  const SCROLL_INTERVAL = 550;
  const ANIM_MARGIN = '400px';
  const BLOCK_MARGIN = 1.2;
  // Tiny sections aren't worth blocking. Threshold is per level.
  const BLOCK_MIN = [0, 700, 220];
  // Hard caps. A 5000-section page shouldn't freeze the scan.
  const MAX_TARGETS = 600;
  const MAX_BLOCKS = 280;
  const STORAGE_KEY = 'kai-the-coder.auto-fps-optimizer.enabled';

  // 0 = off.
  // 1 = pause anims + block sections >= 700px.
  // 2 = lower the block threshold to 220px.
  let level = 0;
  let fps = 60;
  let frameAvg = 16.7;
  let lastFrame = 0;
  let lastGovern = 0;
  let lastScan = 0;
  let lastBlocks = 0;
  let lastShift = 0;
  let lowSince = 0;
  let highSince = 0;
  let scrollQueued = false;
  let observer = null;
  let enabled = true;
  let rafId = 0;
  let widget = null;

  const appliedBlocks = new Map();
  const blockedBlocks = new WeakMap();
  const watchedTargets = new Map();
  const pausedAnims = new Map();

  const now = () => (win.performance && typeof win.performance.now === 'function' ? win.performance.now() : Date.now());

  // pause() and play() can throw on polyfilled animations. Swallow.
  function pauseAnim(anim) {
    try {
      anim.pause();
      pausedAnims.set(anim, true);
    } catch {}
  }

  function playAnim(anim) {
    try {
      anim.play();
    } catch {}
  }

  function animationTarget(anim) {
    const target = anim?.effect?.target;
    return target && target.nodeType === 1 ? target : null;
  }

  // One callback handles pause and resume. Simpler than two observers.
  function handleIntersect(entries) {
    if (level === 0) return;

    const entering = new Set();
    const leaving = new Set();

    for (const entry of entries) {
      if (entry.isIntersecting) {
        entering.add(entry.target);
      } else {
        leaving.add(entry.target);
      }
    }

    if (!doc.getAnimations) return;
    const list = doc.getAnimations();

    if (leaving.size) {
      for (const anim of list) {
        const target = animationTarget(anim);
        // Only pause running ones. Paused anims may be app-owned.
        if (target && leaving.has(target) && anim.playState === 'running') {
          pauseAnim(anim);
        }
      }
    }

    if (entering.size) {
      // Only resume what we paused.
      pausedAnims.forEach((_, anim) => {
        const target = animationTarget(anim);
        if (target && entering.has(target)) {
          playAnim(anim);
          pausedAnims.delete(anim);
        }
      });
    }
  }

  function ensureObserver() {
    if (observer || typeof win.IntersectionObserver !== 'function') return;
    observer = new win.IntersectionObserver(handleIntersect, {
      rootMargin: `${ANIM_MARGIN} 0px`
    });
  }

  // SPAs replace nodes all the time. Clean up dead refs.
  function pruneTargets() {
    watchedTargets.forEach((_, target) => {
      if (!target.isConnected) {
        if (observer) observer.unobserve(target);
        watchedTargets.delete(target);
      }
    });
  }

  // If an anim resumed on its own, forget it. Don't double-play later.
  function prunePaused() {
    pausedAnims.forEach((_, anim) => {
      const target = animationTarget(anim);
      const state = anim.playState;
      if (state === 'running' || state === 'idle' || state === 'finished') {
        pausedAnims.delete(anim);
        return;
      }
      if (!target || !target.isConnected) {
        pausedAnims.delete(anim);
      }
    });
  }

  function syncAnimations() {
    if (!doc.getAnimations || typeof win.IntersectionObserver !== 'function') return;
    ensureObserver();
    if (!observer) return;

    const list = doc.getAnimations();
    const limit = Math.min(list.length, MAX_TARGETS);

    for (let i = 0; i < limit; i++) {
      const target = animationTarget(list[i]);
      if (!target || watchedTargets.has(target)) continue;

      watchedTargets.set(target, true);
      observer.observe(target);
    }
    pruneTargets();
    prunePaused();
  }

  // Save original styles so we can restore exactly.
  function rememberBlock(el) {
    appliedBlocks.set(el, {
      cv: el.style.getPropertyValue('content-visibility'),
      cvPriority: el.style.getPropertyPriority('content-visibility'),
      size: el.style.getPropertyValue('contain-intrinsic-size'),
      sizePriority: el.style.getPropertyPriority('contain-intrinsic-size')
    });
  }

  // contain-intrinsic-size needs a real height, or the scrollbar jumps.
  function contentHeight(el, rect) {
    try {
      const style = win.getComputedStyle(el);
      const value = rect.height
        - (parseFloat(style.borderTopWidth) || 0)
        - (parseFloat(style.borderBottomWidth) || 0)
        - (parseFloat(style.paddingTop) || 0)
        - (parseFloat(style.paddingBottom) || 0);
      return Math.max(0, value);
    } catch {
      return Math.max(0, rect.height);
    }
  }

  function applyBlock(el, height) {
    if (appliedBlocks.has(el)) return;
    rememberBlock(el);
    el.style.setProperty('content-visibility', 'auto', 'important');
    el.style.setProperty('contain-intrinsic-size', `auto ${height}px`, 'important');
  }

  // Only restore what we set. Site may have changed it since.
  function restoreBlock(el, saved) {
    try {
      if (el.style.getPropertyPriority('content-visibility') === 'important') {
        if (saved.cv) {
          el.style.setProperty('content-visibility', saved.cv, saved.cvPriority);
        } else {
          el.style.removeProperty('content-visibility');
        }
      }
      if (el.style.getPropertyPriority('contain-intrinsic-size') === 'important') {
        if (saved.size) {
          el.style.setProperty('contain-intrinsic-size', saved.size, saved.sizePriority);
        } else {
          el.style.removeProperty('contain-intrinsic-size');
        }
      }
    } catch {}
  }

  function releaseBlocks() {
    appliedBlocks.forEach((saved, el) => restoreBlock(el, saved));
    appliedBlocks.clear();
  }

  // Don't block iframes, videos, canvases, or lazy images.
  // Cap the image check so pages with many images don't stall the scan.
  function hasPendingContent(el) {
    if (el.querySelector('iframe, video, canvas, [loading="lazy"]')) return true;
    const images = el.querySelectorAll('img');
    let checked = 0;
    for (const image of images) {
      if (++checked > 20) break;  // Stop after 20 images; rest handled on next scan.
      if (!image.complete) return true;
    }
    return false;
  }

  // PINNED selectors are intentionally broad; hasPinnedContent() limits
  // getComputedStyle calls so the scan stays cheap.
  const PINNED = [
    'header', 'nav', 'aside', 'dialog', '[role="dialog"]',
    '[class*="fixed"]', '[id*="fixed"]', '[class*="sticky"]', '[id*="sticky"]',
    '[class*="overlay"]', '[class*="popup"]', '[class*="modal"]', '[class*="toast"]',
    '[class*="tooltip"]', '[class*="widget"]', '[style*="fixed"]', '[style*="sticky"]'
  ].join(', ');

  // Bounded to 12 children. Fixed/sticky must never be blocked.
  // getComputedStyle forces layout; keep the count small to avoid thrashing.
  function hasPinnedContent(el) {
    try {
      const own = win.getComputedStyle(el).position;
      if (own === 'fixed' || own === 'sticky') return true;

      const nodes = el.querySelectorAll(PINNED);
      const limit = Math.min(nodes.length, 12);  // Was 40; too many style reads.

      for (let i = 0; i < limit; i++) {
        const pos = win.getComputedStyle(nodes[i]).position;
        if (pos === 'fixed' || pos === 'sticky') return true;
      }
    } catch {}
    return false;
  }

  function updateBlocks(force) {
    if (level === 0) {
      if (appliedBlocks.size) releaseBlocks();
      return;
    }

    // Throttle unless caller forces. Scroll fires way too often.
    const time = now();
    if (!force && time - lastBlocks < SCROLL_INTERVAL) return;
    lastBlocks = time;
    if (!doc.body) return;

    const viewport = win.innerHeight || doc.documentElement.clientHeight || 800;
    const margin = viewport * BLOCK_MARGIN;
    const minimum = BLOCK_MIN[level] || 300;
    const nodes = doc.body.querySelectorAll('body > *, main > *, [role="main"] > *, section, article');
    const keep = new Set();
    const pending = [];
    const limit = Math.min(nodes.length, MAX_BLOCKS);

    for (let i = 0; i < limit; i++) {
      const el = nodes[i];
      if (!el.isConnected) continue;

      let rect;
      try {
        rect = el.getBoundingClientRect();
      } catch {
        continue;
      }

      if (rect.width < 180 || rect.height < minimum) continue;
      const far = rect.bottom < -margin || rect.top > viewport + margin;
      if (!far) continue;

      if (appliedBlocks.has(el)) {
        keep.add(el);
        continue;
      }

      // Backoff 15s if we tried before and skipped.
      const blockedUntil = blockedBlocks.get(el);
      if (blockedUntil && blockedUntil > time) continue;

      if (hasPendingContent(el) || hasPinnedContent(el)) {
        blockedBlocks.set(el, time + 15000);
        continue;
      }

      pending.push({
        el,
        height: Math.round(contentHeight(el, rect) * 100) / 100
      });
    }

    // Apply in a second pass so measurement stays consistent.
    for (const item of pending) {
      applyBlock(item.el, item.height);
      keep.add(item.el);
    }

    // Restore blocks that scrolled back into view.
    if (appliedBlocks.size) {
      appliedBlocks.forEach((saved, el) => {
        if (!keep.has(el)) {
          restoreBlock(el, saved);
          appliedBlocks.delete(el);
        }
      });
    }
  }

  // Full teardown. Restore every style, resume every paused anim.
  function releaseAll() {
    pausedAnims.forEach((_, anim) => playAnim(anim));
    pausedAnims.clear();

    appliedBlocks.forEach((saved, el) => restoreBlock(el, saved));
    appliedBlocks.clear();

    if (observer) {
      watchedTargets.forEach((_, target) => observer.unobserve(target));
      watchedTargets.clear();
      observer.disconnect();
      observer = null;
    }
  }

  function engage() {
    syncAnimations();
    updateBlocks(true);
  }

  function readEnabled() {
    try {
      const stored = win.localStorage.getItem(STORAGE_KEY);
      return stored === null ? true : stored === '1';
    } catch {
      return true;
    }
  }

  function writeEnabled(val) {
    try {
      win.localStorage.setItem(STORAGE_KEY, val ? '1' : '0');
    } catch {}
  }

  // Shadow DOM isolates styles in both directions.
  const widgetCSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    .panel {
      width: 248px;
      padding: 16px;
      border-radius: 18px;
      background:
        radial-gradient(120% 140% at 100% 0%, rgba(98, 240, 237, 0.16), transparent 55%),
        linear-gradient(165deg, rgba(22, 28, 36, 0.97), rgba(10, 14, 19, 0.98));
      border: 1px solid rgba(98, 240, 237, 0.22);
      box-shadow:
        0 20px 50px rgba(0, 0, 0, 0.45),
        0 0 0 1px rgba(255, 255, 255, 0.04) inset,
        0 0 28px rgba(98, 240, 237, 0.1);
      color: #ffffff;
      font-family: Inter, "SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      line-height: 1.4;
      -webkit-font-smoothing: antialiased;
      user-select: none;
      -webkit-user-select: none;
      cursor: grab;
      touch-action: none;
      animation: afps-widget-in 0.3s cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    .panel[data-dragging="true"] {
      cursor: grabbing;
      animation: none;
    }
    @keyframes afps-widget-in {
      from { opacity: 0; transform: translateY(10px) scale(0.97); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .head {
      display: flex;
      align-items: center;
      gap: 9px;
      padding-bottom: 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .dot {
      flex: 0 0 auto;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #62f0ed;
      box-shadow: 0 0 10px rgba(98, 240, 237, 0.9);
      transition: background 0.2s ease, box-shadow 0.2s ease;
    }
    .panel[data-enabled="false"] .dot {
      background: rgba(255, 255, 255, 0.28);
      box-shadow: none;
    }
    .title {
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.015em;
      white-space: nowrap;
    }
    .body {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      padding-top: 18px;
    }
    .switch {
      position: relative;
      width: 56px;
      height: 32px;
      padding: 0;
      border: 0;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.16);
      cursor: pointer;
      outline: none;
      transition: background 0.2s ease, box-shadow 0.2s ease;
      -webkit-tap-highlight-color: transparent;
    }
    .switch:hover { background: rgba(255, 255, 255, 0.22); }
    .switch[aria-checked="true"] {
      background: #62f0ed;
      box-shadow: 0 0 18px rgba(98, 240, 237, 0.45);
    }
    .switch[aria-checked="true"]:hover { background: #7af4f1; }
    .switch:focus-visible {
      box-shadow: 0 0 0 3px rgba(98, 240, 237, 0.35), 0 0 18px rgba(98, 240, 237, 0.35);
    }
    .knob {
      position: absolute;
      top: 4px;
      left: 4px;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
      transition: transform 0.22s cubic-bezier(0.2, 0.9, 0.25, 1.15);
    }
    .switch[aria-checked="true"] .knob { transform: translateX(24px); }
    .label {
      color: rgba(255, 255, 255, 0.72);
      font-size: 12px;
      font-weight: 500;
      letter-spacing: 0.01em;
    }
    @media (prefers-reduced-motion: reduce) {
      .panel { animation: none; }
      .knob, .switch { transition: none; }
    }
  `;

  function paintWidget() {
    if (!widget) return;
    widget.panel.setAttribute('data-enabled', enabled ? 'true' : 'false');
    widget.toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
  }

  // Reset lastFrame so a stale delta doesn't skew the first sample.
  function startSampling() {
    if (rafId || !enabled) return;
    lastFrame = 0;
    rafId = win.requestAnimationFrame(sample);
  }

  function stopSampling() {
    if (rafId) {
      try {
        if (typeof win.cancelAnimationFrame === 'function') {
          win.cancelAnimationFrame(rafId);
        }
      } catch {}
      rafId = 0;
    }
    lastFrame = 0;
  }

  // Reset every timer on toggle so state is clean.
  function applyEnabled(next) {
    const value = Boolean(next);
    if (value === enabled) {
      paintWidget();
      return;
    }

    enabled = value;
    writeEnabled(enabled);
    paintWidget();

    if (!enabled) {
      level = 0;
      lowSince = 0;
      highSince = 0;
      lastShift = 0;
      lastScan = 0;
      lastBlocks = 0;
      stopSampling();
      releaseAll();
      return;
    }

    lowSince = 0;
    highSince = 0;
    lastShift = 0;
    lastScan = 0;
    lastBlocks = 0;
    lastGovern = 0;
    frameAvg = 16.7;
    fps = 60;
    startSampling();
  }

  function clampWidget() {
    if (!widget || !widget.host.style.getPropertyValue('left')) return;
    const rect = widget.host.getBoundingClientRect();
    const vw = win.innerWidth || doc.documentElement.clientWidth || 0;
    const vh = win.innerHeight || doc.documentElement.clientHeight || 0;
    const maxLeft = Math.max(8, vw - rect.width - 8);
    const maxTop = Math.max(8, vh - rect.height - 8);
    const left = Math.min(Math.max(8, rect.left), maxLeft);
    const top = Math.min(Math.max(8, rect.top), maxTop);

    widget.host.style.setProperty('left', `${left}px`, 'important');
    widget.host.style.setProperty('top', `${top}px`, 'important');
  }

  function mountWidget() {
    if (widget || !doc.body) return;

    const host = doc.createElement('div');
    host.id = 'auto-fps-optimizer-widget';
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('right', '20px', 'important');
    host.style.setProperty('bottom', '20px', 'important');
    host.style.setProperty('z-index', '2147483647', 'important');
    host.style.setProperty('display', 'block', 'important');
    host.style.setProperty('pointer-events', 'auto', 'important');

    const shadow = host.attachShadow({ mode: 'open' });
    let styled = false;

    // Adopted stylesheet is faster. Fall back to <style> if unsupported.
    if (typeof win.CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
      try {
        const sheet = new win.CSSStyleSheet();
        sheet.replaceSync(widgetCSS);
        shadow.adoptedStyleSheets = [sheet];
        styled = true;
      } catch {}
    }

    if (!styled) {
      const style = doc.createElement('style');
      style.textContent = widgetCSS;
      shadow.appendChild(style);
    }

    const panel = doc.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('data-enabled', enabled ? 'true' : 'false');

    const head = doc.createElement('div');
    head.className = 'head';
    const dot = doc.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    const title = doc.createElement('span');
    title.className = 'title';
    title.textContent = 'Auto FPS Optimizer - Widget';
    head.appendChild(dot);
    head.appendChild(title);

    const body = doc.createElement('div');
    body.className = 'body';
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'switch';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
    // "Enable" is accurate here; "Open" implied a panel that does not exist.
    toggle.setAttribute('aria-label', 'Enable Auto FPS Optimizer');
    const knob = doc.createElement('span');
    knob.className = 'knob';
    toggle.appendChild(knob);
    const label = doc.createElement('span');
    label.className = 'label';
    label.textContent = 'Enable Auto FPS Optimizer';
    body.appendChild(toggle);
    body.appendChild(label);

    panel.appendChild(head);
    panel.appendChild(body);
    shadow.appendChild(panel);

    toggle.addEventListener('click', () => applyEnabled(!enabled));

    const drag = { active: false, pointerId: 0, dx: 0, dy: 0 };

    const onPointerDown = (e) => {
      if (e.button > 0) return;
      // Let the switch handle its own clicks. Don't drag from it.
      if (e.target?.closest?.('.switch')) return;

      const rect = host.getBoundingClientRect();
      drag.active = true;
      drag.pointerId = e.pointerId;
      drag.dx = e.clientX - rect.left;
      drag.dy = e.clientY - rect.top;

      // Switch from bottom-right anchoring to left/top. Easier to drag.
      host.style.setProperty('left', `${rect.left}px`, 'important');
      host.style.setProperty('top', `${rect.top}px`, 'important');
      host.style.removeProperty('right');
      host.style.removeProperty('bottom');
      panel.setAttribute('data-dragging', 'true');

      try {
        panel.setPointerCapture(e.pointerId);
      } catch {}
      e.preventDefault();
    };

    const onPointerMove = (e) => {
      if (!drag.active || e.pointerId !== drag.pointerId) return;

      const rect = host.getBoundingClientRect();
      const vw = win.innerWidth || doc.documentElement.clientWidth || 0;
      const vh = win.innerHeight || doc.documentElement.clientHeight || 0;
      const maxLeft = Math.max(8, vw - rect.width - 8);
      const maxTop = Math.max(8, vh - rect.height - 8);
      const left = Math.min(Math.max(8, e.clientX - drag.dx), maxLeft);
      const top = Math.min(Math.max(8, e.clientY - drag.dy), maxTop);

      host.style.setProperty('left', `${left}px`, 'important');
      host.style.setProperty('top', `${top}px`, 'important');
      e.preventDefault();
    };

    const onPointerEnd = (e) => {
      if (!drag.active || e.pointerId !== drag.pointerId) return;
      drag.active = false;
      panel.removeAttribute('data-dragging');
      try {
        if (panel.hasPointerCapture?.(e.pointerId)) {
          panel.releasePointerCapture(e.pointerId);
        }
      } catch {}
    };

    panel.addEventListener('pointerdown', onPointerDown);
    panel.addEventListener('pointermove', onPointerMove);
    panel.addEventListener('pointerup', onPointerEnd);
    panel.addEventListener('pointercancel', onPointerEnd);
    panel.addEventListener('lostpointercapture', onPointerEnd);

    // Stop site handlers from eating our clicks.
    host.addEventListener('click', (e) => e.stopPropagation());
    host.addEventListener('pointerdown', (e) => e.stopPropagation());

    doc.body.appendChild(host);
    widget = { host, panel, toggle };
    paintWidget();
  }

  // State machine. Upgrade fast, downgrade slow, respect cooldown.
  function govern(time) {
    if (!enabled || doc.hidden) return;

    if (fps < FPS_LOW) {
      if (!lowSince) lowSince = time;
      highSince = 0;
    } else {
      lowSince = 0;
      if (fps >= FPS_RECOVER) {
        if (!highSince) highSince = time;
      } else {
        highSince = 0;
      }
    }

    const canShift = time - lastShift >= COOLDOWN;
    // Don't downgrade while optimized work remains; releasing early causes oscillation.
    const workLeft = pausedAnims.size > 0 || appliedBlocks.size > 0;
    const upDue = lowSince > 0 && time - lowSince >= HOLD_UP && canShift;
    const downDue = highSince > 0 && time - highSince >= HOLD_DOWN && canShift && !workLeft;

    // Very low jumps straight to level 2. Saves a cooldown cycle.
    if (upDue && level < 2) {
      const next = fps < FPS_VERY_LOW ? 2 : level + 1;
      if (next > level) {
        level = next;
        lastShift = time;
        lowSince = 0;
        engage();
        return;
      }
    }

    if (downDue && level > 0) {
      level -= 1;
      lastShift = time;
      highSince = 0;
      if (level === 0) {
        releaseAll();
      } else {
        syncAnimations();
        updateBlocks(true);
      }
      return;
    }

    // Periodic refresh. Catches new animations in SPAs.
    if (level > 0 && time - lastScan >= SCAN_INTERVAL) {
      lastScan = time;
      syncAnimations();
      updateBlocks(true);
    }
  }

  // rAF loop. EMA smooths FPS so one hiccup doesn't change level.
  function sample(time) {
    rafId = 0;
    if (!enabled) return;

    if (!lastFrame) {
      lastFrame = time;
      rafId = win.requestAnimationFrame(sample);
      return;
    }

    const delta = time - lastFrame;
    lastFrame = time;

    if (delta > 0 && delta < 400) {
      frameAvg += (delta - frameAvg) * SMOOTHING;
      fps = 1000 / frameAvg;
    } else if (delta >= 400) {
      // Tab hidden or blocked. Reset instead of measuring garbage.
      frameAvg = 16.7;
      fps = 60;
      lowSince = 0;
      highSince = 0;
    }

    // Govern once per second. Enough for both hold timers.
    if (time - lastGovern >= 1000) {
      lastGovern = time;
      govern(time);
    }

    rafId = win.requestAnimationFrame(sample);
  }

  // Coalesce scroll events to one block update per frame.
  function onScroll() {
    if (!enabled || level === 0 || scrollQueued) return;
    scrollQueued = true;
    win.requestAnimationFrame(() => {
      scrollQueued = false;
      updateBlocks(false);
    });
  }

  function onResize() {
    clampWidget();
    if (enabled && level > 0) {
      updateBlocks(true);
    }
  }

  // Tab switch causes a huge delta. Reset so we don't false-trigger.
  function onVisibility() {
    lastFrame = 0;
    lowSince = 0;
    highSince = 0;
    frameAvg = 16.7;
  }

  function start() {
    enabled = readEnabled();
    mountWidget();
    win.addEventListener('scroll', onScroll, { passive: true });
    win.addEventListener('resize', onResize, { passive: true });
    doc.addEventListener('visibilitychange', onVisibility);
    if (enabled) startSampling();
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();