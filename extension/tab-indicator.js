/**
 * Active-Tab Favicon Badge & In-Page Cursor Indicator (`tab-indicator.js`)
 *
 * Mirrors Codex's visual tab-control UX:
 * - `"active"`     : Dims the site's original 32x32 favicon (opacity 0.3) and overlays a high-contrast
 *                    diagonal pointer arrow so the user immediately sees which tab AI is controlling.
 * - `"deliverable"`: Restores 100% site favicon with a green completion dot (#22c55e) on unseen background tabs.
 * - `"handoff"`    : Restores 100% site favicon with an amber attention dot (#facc15) when waiting for user input.
 * - `null`         : Restores the page's exact original `<link rel="icon">` cleanly.
 */

import { isDebuggableUrl } from './cdp-engine.js';

const BADGE_MARKER = 'agy-favicon-badge';
const MAX_FAVICON_BYTES = 64 * 1024;

// Crisp diagonal pointer arrow path (matches Codex's tab-control pointer silhouette)
const POINTER_ARROW_PATH =
  'M3.04536 4.45259C2.7582 3.60299 3.60299 2.7582 4.45259 3.04536L14.1828 6.33403C15.1637 6.66558 15.0872 8.08006 14.0715 8.39045L10.2994 9.54319C9.93919 9.65327 9.65327 9.93919 9.54319 10.2994L8.39046 14.0715C8.08007 15.0872 6.66558 15.1637 6.33404 14.1828L3.04536 4.45259Z';

function isOurBadgedFaviconUrl(favIconUrl) {
  if (typeof favIconUrl !== 'string' || !favIconUrl.startsWith('data:image/svg+xml,')) {
    return false;
  }
  if (favIconUrl.includes(`#agy-${chrome.runtime.id}`)) {
    return true;
  }
  try {
    return decodeURIComponent(favIconUrl.slice(19)).includes(`data-agy-favicon-badge="${BADGE_MARKER}"`);
  } catch {
    return false;
  }
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function fetchExtensionFaviconDataUrl(pageUrl) {
  if (!pageUrl || !isDebuggableUrl(pageUrl) || pageUrl === 'about:blank') {
    return null;
  }
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', pageUrl);
  u.searchParams.set('size', '32');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const resp = await fetch(u.toString(), { credentials: 'omit', signal: controller.signal });
    if (!resp.ok) return null;
    const contentType = resp.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) return null;
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_FAVICON_BYTES) return null;
    return `data:${contentType};base64,${uint8ToBase64(buf)}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function escapeXmlAttr(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function buildBadgedFaviconSvgDataUrl(mode, baseFaviconDataUrl) {
  const dimAttr = mode === 'active' ? ' opacity="0.3"' : '';
  const bgImage = baseFaviconDataUrl
    ? `<image href="${escapeXmlAttr(baseFaviconDataUrl)}" width="32" height="32"${dimAttr} />`
    : mode === 'active'
      ? '<rect x="3" y="3" width="26" height="26" rx="6" fill="#64748b" opacity="0.24" />'
      : '';

  let foreground = '';
  if (mode === 'active') {
    foreground = `<path d="${POINTER_ARROW_PATH}" fill="black" stroke="white" stroke-width="1.5" stroke-linejoin="round" paint-order="stroke fill" transform="translate(-2 -2) scale(2.1)" />`;
  } else if (mode === 'deliverable') {
    foreground = '<circle cx="24" cy="24" r="7.5" fill="#22c55e" stroke="white" stroke-width="1.5" />';
  } else if (mode === 'handoff') {
    foreground = '<circle cx="24" cy="24" r="7.5" fill="#facc15" stroke="white" stroke-width="1.5" />';
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" data-agy-favicon-badge="${BADGE_MARKER}" width="32" height="32" viewBox="0 0 32 32">` +
    `${bgImage}${foreground}</svg>`;

  return `data:image/svg+xml,${encodeURIComponent(svg)}#agy-${chrome.runtime.id}`;
}

/**
 * Injected into target tab's ISOLATED world to swap or restore `<link rel="icon">` cleanly.
 */
function inPageApplyOrRestoreFavicon(badgedDataUrl, marker) {
  const ATTR_BADGE = 'data-agy-favicon-badge';
  const ATTR_CREATED = 'agyFaviconCreated';
  const ATTR_ORIG = 'agyOriginalHref';

  const isAgyBadgeHref = (href) => {
    if (!href || !href.startsWith('data:image/svg+xml,')) return false;
    try {
      return decodeURIComponent(href.slice(19)).includes(`data-agy-favicon-badge="${marker}"`);
    } catch {
      return false;
    }
  };

  // Restore original favicon when badgedDataUrl is null
  if (!badgedDataUrl) {
    const tagged = Array.from(document.querySelectorAll(`link[${ATTR_BADGE}="true"]`));
    const syntheticToRemove = [];

    for (const link of tagged) {
      const wasCreated = link.dataset[ATTR_CREATED] === 'true';
      const origHref = link.dataset[ATTR_ORIG];
      link.removeAttribute(ATTR_BADGE);
      delete link.dataset[ATTR_CREATED];
      delete link.dataset[ATTR_ORIG];

      if (wasCreated) {
        // Switching rel away from "icon" before removal forces Chromium's FaviconDriver to invalidate cached data URL
        link.rel = 'apple-touch-icon';
        syntheticToRemove.push(link);
      } else if (origHref !== undefined) {
        if (origHref === '') link.removeAttribute('href');
        else link.href = origHref;
      }
    }

    if (syntheticToRemove.length > 0) {
      setTimeout(() => {
        for (const el of syntheticToRemove) {
          try { el.remove(); } catch {}
        }
      }, 0);
    }
    return { restored: true, count: tagged.length };
  }

  // Apply badged favicon while preserving original hrefs on first touch
  let iconLinks = Array.from(document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"]'));
  if (iconLinks.length === 0) {
    const head = document.head || document.documentElement;
    if (!head) return { applied: false };
    const created = document.createElement('link');
    created.rel = 'icon';
    created.setAttribute(ATTR_BADGE, 'true');
    created.dataset[ATTR_CREATED] = 'true';
    created.href = badgedDataUrl;
    head.appendChild(created);
    return { applied: true, created: true };
  }

  for (const link of iconLinks) {
    const currentHref = link.getAttribute('href') ?? '';
    if (link.getAttribute(ATTR_BADGE) !== 'true' && !isAgyBadgeHref(currentHref)) {
      link.dataset[ATTR_ORIG] = currentHref;
    }
    link.setAttribute(ATTR_BADGE, 'true');
    link.href = badgedDataUrl;
  }
  return { applied: true, updated: iconLinks.length };
}

/**
 * Injected into target tab's ISOLATED world to display a smooth floating AI cursor + click pulse
 * inside a closed, `aria-hidden="true"` Shadow DOM (invisible to Accessibility snapshots).
 */
function inPageUpdateCursorOverlay(payload, pointerPath) {
  const HOST_ID = 'agy-chrome-agent-cursor-host';
  const existing = document.getElementById(HOST_ID);

  if (!payload || payload.clear) {
    if (existing) existing.remove();
    delete window.__agyCursorOverlay;
    return;
  }

  let api = window.__agyCursorOverlay;
  if (!api || !existing || !existing.isConnected) {
    if (existing) existing.remove();
    const rootEl = document.documentElement;
    if (!rootEl) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      .layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
      .cursor {
        position: absolute;
        left: 0;
        top: 0;
        width: 28px;
        height: 28px;
        transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
        filter: drop-shadow(0 2px 6px rgba(0,0,0,0.38)) drop-shadow(0 0 10px rgba(244,63,142,0.45));
        will-change: transform, opacity;
      }
      .pulse {
        position: absolute;
        width: 24px;
        height: 24px;
        margin-left: -12px;
        margin-top: -12px;
        border-radius: 9999px;
        border: 2px solid rgba(244, 63, 142, 0.85);
        animation: agyPulse 420ms ease-out forwards;
      }
      @keyframes agyPulse {
        0% { transform: scale(0.35); opacity: 0.95; }
        100% { transform: scale(1.75); opacity: 0; }
      }
      @media print { .layer { display: none; } }
    `;

    const layer = document.createElement('div');
    layer.className = 'layer';

    const cursor = document.createElement('div');
    cursor.className = 'cursor';
    cursor.innerHTML =
      `<svg width="26" height="26" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">` +
      `<path d="${pointerPath}" fill="#11121C" stroke="#FFFFFF" stroke-width="1.5" stroke-linejoin="round" paint-order="stroke fill"/>` +
      `</svg>`;

    layer.appendChild(cursor);
    shadow.appendChild(style);
    shadow.appendChild(layer);
    rootEl.appendChild(host);

    api = { host, layer, cursor };
    window.__agyCursorOverlay = api;
  }

  const x = Math.round(payload.x ?? window.innerWidth * 0.55);
  const y = Math.round(payload.y ?? window.innerHeight * 0.5);
  api.cursor.style.opacity = '1';
  api.cursor.style.transform = `translate3d(${x - 4}px, ${y - 4}px, 0)`;

  if (payload.pulse) {
    const ring = document.createElement('div');
    ring.className = 'pulse';
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    api.layer.appendChild(ring);
    setTimeout(() => ring.remove(), 450);
  }
}

export class TabIndicatorManager {
  constructor() {
    /** @type {Map<number, { pageUrl: string, dataUrl: string | null }>} */
    this.faviconCache = new Map();
    /** @type {Set<number>} Tabs currently under active AI control ("active" pointer arrow) */
    this.activeTabIds = new Set();
    /** @type {Map<number, "deliverable" | "handoff">} Unseen finalized background tabs */
    this.finalizedBadges = new Map();

    this.#registerListeners();
  }

  #registerListeners() {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.url) {
        this.faviconCache.delete(tabId);
      } else if (changeInfo.favIconUrl && !isOurBadgedFaviconUrl(changeInfo.favIconUrl)) {
        this.faviconCache.delete(tabId);
      }

      const desiredMode = this.#getDesiredBadgeMode(tabId);
      if (!desiredMode) {
        // Repair any orphaned badge from an earlier reload
        if (changeInfo.favIconUrl && isOurBadgedFaviconUrl(changeInfo.favIconUrl)) {
          this.#applyBadgeToTab(tabId, null).catch(() => {});
        }
        return;
      }

      if (
        changeInfo.status === 'complete' ||
        (changeInfo.favIconUrl && !isOurBadgedFaviconUrl(changeInfo.favIconUrl))
      ) {
        this.#applyBadgeToTab(tabId, desiredMode, tab).catch(() => {});
      }
    });

    chrome.tabs.onActivated.addListener(({ tabId }) => {
      if (this.finalizedBadges.has(tabId)) {
        this.finalizedBadges.delete(tabId);
        if (!this.activeTabIds.has(tabId)) {
          this.#applyBadgeToTab(tabId, null).catch(() => {});
        }
      }
    });

    chrome.windows.onFocusChanged.addListener(async (windowId) => {
      if (windowId === chrome.windows.WINDOW_ID_NONE || this.finalizedBadges.size === 0) return;
      const activeTabs = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
      for (const t of activeTabs) {
        if (t.id && this.finalizedBadges.has(t.id) && !this.activeTabIds.has(t.id)) {
          this.finalizedBadges.delete(t.id);
          await this.#applyBadgeToTab(t.id, null, t).catch(() => {});
        }
      }
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      this.activeTabIds.delete(tabId);
      this.finalizedBadges.delete(tabId);
      this.faviconCache.delete(tabId);
    });
  }

  #getDesiredBadgeMode(tabId) {
    if (this.activeTabIds.has(tabId)) return 'active';
    return this.finalizedBadges.get(tabId) || null;
  }

  async #getOriginalFaviconDataUrl(tabId, tabObj = null) {
    const tab = tabObj || (await chrome.tabs.get(tabId).catch(() => null));
    if (!tab || !tab.url || !isDebuggableUrl(tab.url)) return null;

    const cached = this.faviconCache.get(tabId);
    if (cached && cached.pageUrl === tab.url && cached.dataUrl) {
      return cached.dataUrl;
    }

    const fetched = await fetchExtensionFaviconDataUrl(tab.url);
    if (fetched) {
      this.faviconCache.set(tabId, { pageUrl: tab.url, dataUrl: fetched });
    }
    return fetched;
  }

  async #applyBadgeToTab(tabId, mode, tabObj = null) {
    const tab = tabObj || (await chrome.tabs.get(tabId).catch(() => null));
    if (!tab || !tab.url || !isDebuggableUrl(tab.url) || tab.url === 'about:blank') {
      return;
    }

    let badgedUrl = null;
    if (mode) {
      const baseDataUrl = await this.#getOriginalFaviconDataUrl(tabId, tab);
      badgedUrl = buildBadgedFaviconSvgDataUrl(mode, baseDataUrl);
    }

    await chrome.scripting
      .executeScript({
        target: { tabId },
        func: inPageApplyOrRestoreFavicon,
        args: [badgedUrl, BADGE_MARKER]
      })
      .catch(() => {});
  }

  async markTabActive(tabId) {
    this.finalizedBadges.delete(tabId);
    this.activeTabIds.add(tabId);
    await this.#applyBadgeToTab(tabId, 'active');
  }

  async showCursorAt(tabId, { x, y, pulse = true } = {}) {
    if (!this.activeTabIds.has(tabId)) {
      await this.markTabActive(tabId);
    }
    await chrome.scripting
      .executeScript({
        target: { tabId },
        func: inPageUpdateCursorOverlay,
        args: [{ x, y, pulse }, POINTER_ARROW_PATH]
      })
      .catch(() => {});
  }

  async releaseTab(tabId, { retention = null } = {}) {
    this.activeTabIds.delete(tabId);

    // Clear in-page cursor overlay
    await chrome.scripting
      .executeScript({
        target: { tabId },
        func: inPageUpdateCursorOverlay,
        args: [{ clear: true }, POINTER_ARROW_PATH]
      })
      .catch(() => {});

    // If tab is in the background and marked deliverable/handoff, leave a subtle status dot until user views it
    if (retention === 'deliverable' || retention === 'handoff') {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && !tab.active) {
        this.finalizedBadges.set(tabId, retention);
        await this.#applyBadgeToTab(tabId, retention, tab);
        return;
      }
    }

    this.finalizedBadges.delete(tabId);
    await this.#applyBadgeToTab(tabId, null);
  }

  async releaseAll(retentionLookup = () => null) {
    const ids = Array.from(this.activeTabIds);
    this.activeTabIds.clear();
    await Promise.allSettled(
      ids.map((tabId) => this.releaseTab(tabId, { retention: retentionLookup(tabId) }))
    );
  }

  async repairOrphanedBadgesOnStartup() {
    const tabs = await chrome.tabs.query({}).catch(() => []);
    for (const t of tabs) {
      if (t.id && isOurBadgedFaviconUrl(t.favIconUrl) && !this.activeTabIds.has(t.id)) {
        await this.#applyBadgeToTab(t.id, null, t).catch(() => {});
      }
    }
  }
}
