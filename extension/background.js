import { CdpEngine, isDebuggableUrl } from './cdp-engine.js';
import { TabIndicatorManager } from './tab-indicator.js';

const NATIVE_HOST_NAME = 'com.antigravity.chrome';
const FALLBACK_WS_URL = 'ws://127.0.0.1:38472/ws';
const ALARM_NAME = 'agy-chrome-keepalive';

const VALID_COLORS = new Set([
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'
]);

/**
 * Per-conversation or default browser session state:
 * - groupId: Chrome Tab Group ID for tabs created by this session
 * - title: Formatted group title (e.g. "💬 域名托管")
 * - color: Chrome Tab Group color (default "pink")
 * - createdTabs: Map<tabId, retention ("deliverable" | "handoff" | "temporary")>
 * - claimedTabs: Set<tabId> (user tabs controlled in-place; never auto-closed)
 */
const sessions = new Map();
let interruptedByUserAt = null;

let nativePort = null;
let wsClient = null;
let keepaliveInterval = null;
let reconnectTimer = null;

const indicators = new TabIndicatorManager();

const cdp = new CdpEngine({
  onTabAttached: (tabId) => {
    indicators.markTabActive(tabId).catch(() => {});
  },
  onCursorAction: (tabId, coords) => {
    indicators.showCursorAt(tabId, coords).catch(() => {});
  },
  onUserCancel: (tabId) => {
    interruptedByUserAt = Date.now();
    indicators.releaseAll(() => null).catch(() => {});
    saveSessionMeta();
    sendUpstream({
      type: 'event',
      event: 'canceled_by_user',
      tabId,
      timestamp: interruptedByUserAt
    });
  }
});

function getSession(sessionId = 'default') {
  const key = sessionId || 'default';
  let s = sessions.get(key);
  if (!s) {
    s = {
      sessionId: key,
      groupId: null,
      title: '💬 Antigravity',
      color: 'pink',
      createdTabs: new Map(),
      claimedTabs: new Set(),
      lastSelectedTabId: null
    };
    sessions.set(key, s);
  }
  return s;
}

async function loadSessionMeta() {
  try {
    const data = await chrome.storage.session.get(['savedSessions', 'interruptedByUserAt']);
    if (typeof data.interruptedByUserAt === 'number') {
      interruptedByUserAt = data.interruptedByUserAt;
    }
    if (Array.isArray(data.savedSessions)) {
      for (const raw of data.savedSessions) {
        if (!raw || !raw.sessionId) continue;
        const s = getSession(raw.sessionId);
        if (typeof raw.groupId === 'number') s.groupId = raw.groupId;
        if (typeof raw.title === 'string') s.title = raw.title;
        if (typeof raw.color === 'string') s.color = raw.color;
        if (typeof raw.lastSelectedTabId === 'number') s.lastSelectedTabId = raw.lastSelectedTabId;
        if (Array.isArray(raw.createdTabs)) {
          s.createdTabs = new Map(raw.createdTabs);
        }
        if (Array.isArray(raw.claimedTabs)) {
          s.claimedTabs = new Set(raw.claimedTabs);
        }
      }
    }
  } catch {}
}

async function saveSessionMeta() {
  try {
    const serialized = [];
    for (const [sessionId, s] of sessions) {
      serialized.push({
        sessionId,
        groupId: s.groupId,
        title: s.title,
        color: s.color,
        lastSelectedTabId: s.lastSelectedTabId,
        createdTabs: Array.from(s.createdTabs.entries()),
        claimedTabs: Array.from(s.claimedTabs.values())
      });
    }
    await chrome.storage.session.set({
      savedSessions: serialized,
      interruptedByUserAt
    });
  } catch {}
}

const initPromise = loadSessionMeta();

chrome.tabs.onRemoved.addListener((tabId) => {
  for (const [, s] of sessions) {
    s.createdTabs.delete(tabId);
    s.claimedTabs.delete(tabId);
    if (s.lastSelectedTabId === tabId) s.lastSelectedTabId = null;
  }
  saveSessionMeta();
});

function formatGroupTitle(title, prefix = '💬') {
  const clean = String(title || 'Antigravity').trim();
  if (!prefix) return clean;
  // Do not double-prefix if caller already started with an emoji
  if (/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}✦⚡🤖🔎]/u.test(clean)) {
    return clean;
  }
  return `${prefix} ${clean}`;
}

async function verifyGroupExists(groupId) {
  if (typeof groupId !== 'number' || groupId < 0) return null;
  try {
    const g = await chrome.tabGroups.get(groupId);
    return g ? g : null;
  } catch {
    return null;
  }
}

async function waitForTabComplete(tabId, timeoutMs = 12000) {
  try {
    const initial = await chrome.tabs.get(tabId);
    if (initial.status === 'complete') return initial;
  } catch {
    return null;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      const t = await chrome.tabs.get(tabId).catch(() => null);
      resolve(t);
    };
    const listener = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function ensureTabInSessionGroup(session, tabId) {
  const tab = await chrome.tabs.get(tabId);
  let existingGroup = await verifyGroupExists(session.groupId);

  // Chrome requires grouped tabs to belong to the same window as the target group
  if (existingGroup && existingGroup.windowId !== tab.windowId) {
    existingGroup = null;
  }

  const groupOpts = { tabIds: [tabId] };
  if (existingGroup) {
    groupOpts.groupId = existingGroup.id;
  } else if (typeof tab.windowId === 'number') {
    groupOpts.createProperties = { windowId: tab.windowId };
  }

  const groupId = await chrome.tabs.group(groupOpts);
  session.groupId = groupId;
  await chrome.tabGroups.update(groupId, {
    title: session.title,
    color: VALID_COLORS.has(session.color) ? session.color : 'pink',
    collapsed: false
  });
  return groupId;
}

function assertNotInterrupted(method) {
  if (
    interruptedByUserAt &&
    method !== 'status' &&
    method !== 'session_start' &&
    method !== 'session_end' &&
    method !== 'clear_interruption'
  ) {
    const err = new Error(
      'USER_INTERRUPTED: Browser control was stopped by the user in Chrome (clicked Cancel on the debugging banner). Ask the user before starting a new browser session.'
    );
    err.code = 'USER_INTERRUPTED';
    throw err;
  }
}

function resolveDefaultTabId(session, explicitTabId) {
  if (typeof explicitTabId === 'number') return explicitTabId;
  if (typeof session.lastSelectedTabId === 'number') return session.lastSelectedTabId;
  const attached = cdp.getAttachedTabIds();
  if (attached.length > 0) return attached[attached.length - 1];
  throw new Error('No tabId specified and no active controlled tab in this session. Call chrome_open_tab, chrome_claim_tab, or pass tabId.');
}

async function handleRpc(method, params = {}) {
  await initPromise;
  const session = getSession(params.sessionId);

  assertNotInterrupted(method);

  if (method === 'status') {
    const [tabs, groups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups.query({})
    ]);
    const validGroup = await verifyGroupExists(session.groupId);
    if (!validGroup && session.groupId !== null) {
      session.groupId = null;
      await saveSessionMeta();
    }
    return {
      ok: true,
      extensionId: chrome.runtime.id,
      extensionName: chrome.runtime.getManifest().name,
      version: chrome.runtime.getManifest().version,
      transport: nativePort ? 'nativeMessaging' : wsClient?.readyState === WebSocket.OPEN ? 'websocket' : 'disconnected',
      interruptedByUserAt,
      debuggerBannerActive: cdp.getAttachedTabIds().length > 0,
      attachedTabIds: cdp.getAttachedTabIds(),
      session: {
        sessionId: session.sessionId,
        groupId: session.groupId,
        title: session.title,
        color: session.color,
        lastSelectedTabId: session.lastSelectedTabId,
        createdTabCount: session.createdTabs.size,
        claimedTabCount: session.claimedTabs.size
      },
      tabCount: tabs.length,
      groups: groups.map((g) => ({
        id: g.id,
        title: g.title || '',
        color: g.color,
        collapsed: g.collapsed,
        windowId: g.windowId
      }))
    };
  }

  if (method === 'clear_interruption') {
    interruptedByUserAt = null;
    await saveSessionMeta();
    return { ok: true };
  }

  if (method === 'reload_extension') {
    setTimeout(() => chrome.runtime.reload(), 150);
    return { ok: true, reloading: true };
  }

  if (method === 'session_start') {
    const {
      title = 'Antigravity',
      prefix = '💬',
      color = 'pink',
      urls = [],
      claimTabId,
      reuseGroup = true,
      bringToFront = false,
      openBlankIfEmpty = false
    } = params;

    // Starting a new explicit task clears previous user-cancel latch
    interruptedByUserAt = null;

    session.title = formatGroupTitle(title, prefix);
    session.color = VALID_COLORS.has(color) ? color : 'pink';
    if (!reuseGroup) {
      session.groupId = null;
    }

    const existingGroup = await verifyGroupExists(session.groupId);
    if (existingGroup) {
      await chrome.tabGroups.update(existingGroup.id, {
        title: session.title,
        color: session.color,
        collapsed: false
      });
    } else {
      session.groupId = null;
    }

    const openedTabs = [];
    for (let i = 0; i < urls.length; i++) {
      const created = await chrome.tabs.create({
        url: urls[i],
        active: Boolean(bringToFront && i === 0)
      });
      if (created.id) {
        session.createdTabs.set(created.id, params.retention || 'deliverable');
        session.lastSelectedTabId = created.id;
        await ensureTabInSessionGroup(session, created.id);
        await waitForTabComplete(created.id, 10000);
        if (isDebuggableUrl(created.url || urls[i])) {
          await cdp.ensureAttached(created.id).catch(() => {});
        }
        const refreshed = await chrome.tabs.get(created.id).catch(() => created);
        openedTabs.push({
          tabId: created.id,
          title: refreshed.title || '',
          url: refreshed.url || urls[i]
        });
      }
    }

    if (typeof claimTabId === 'number') {
      const claimed = await chrome.tabs.get(claimTabId);
      session.claimedTabs.add(claimTabId);
      session.lastSelectedTabId = claimTabId;
      if (bringToFront) {
        await chrome.tabs.update(claimTabId, { active: true });
      }
      if (isDebuggableUrl(claimed.url)) {
        await cdp.ensureAttached(claimTabId);
      }
    } else if (openedTabs.length === 0 && openBlankIfEmpty) {
      const blank = await chrome.tabs.create({ url: 'about:blank', active: Boolean(bringToFront) });
      if (blank.id) {
        session.createdTabs.set(blank.id, 'temporary');
        session.lastSelectedTabId = blank.id;
        await ensureTabInSessionGroup(session, blank.id);
        await cdp.ensureAttached(blank.id).catch(() => {});
        openedTabs.push({ tabId: blank.id, title: 'about:blank', url: 'about:blank' });
      }
    } else if (openedTabs.length === 0 && session.groupId !== null) {
      const groupTabs = await chrome.tabs.query({ groupId: session.groupId }).catch(() => []);
      const debuggable = groupTabs.find((t) => t.id && isDebuggableUrl(t.url));
      if (debuggable?.id) {
        session.lastSelectedTabId = debuggable.id;
        await cdp.ensureAttached(debuggable.id).catch(() => {});
      }
    }

    await saveSessionMeta();
    return {
      ok: true,
      sessionId: session.sessionId,
      groupId: session.groupId,
      title: session.title,
      color: session.color,
      openedTabs,
      debuggerBannerActive: cdp.getAttachedTabIds().length > 0,
      lastSelectedTabId: session.lastSelectedTabId
    };
  }

  if (method === 'session_end') {
    const {
      detachBanner = true,
      closeTemporaryTabs = true,
      collapseGroup = false,
      closeGroupTabs = false
    } = params;

    let closedTabIds = [];
    if (closeGroupTabs && session.groupId !== null) {
      const gTabs = await chrome.tabs.query({ groupId: session.groupId }).catch(() => []);
      closedTabIds = gTabs.map((t) => t.id).filter(Boolean);
      if (closedTabIds.length > 0) {
        await chrome.tabs.remove(closedTabIds).catch(() => {});
      }
      session.createdTabs.clear();
      session.groupId = null;
    } else if (closeTemporaryTabs) {
      const tempIds = [];
      for (const [tid, retention] of session.createdTabs.entries()) {
        if (retention === 'temporary') {
          tempIds.push(tid);
        }
      }
      if (tempIds.length > 0) {
        await chrome.tabs.remove(tempIds).catch(() => {});
        for (const tid of tempIds) session.createdTabs.delete(tid);
        closedTabIds = tempIds;
      }
    }

    // Release claimed user tabs (never close them) and transition/restore tab favicons & cursor overlays
    await indicators.releaseAll((tid) => {
      if (session.claimedTabs.has(tid)) return null;
      return session.createdTabs.get(tid) || null;
    });
    session.claimedTabs.clear();

    let detachedTabs = [];
    if (detachBanner) {
      detachedTabs = await cdp.detachAll();
    }

    if (collapseGroup && session.groupId !== null) {
      const g = await verifyGroupExists(session.groupId);
      if (g) {
        await chrome.tabGroups.update(g.id, { collapsed: true }).catch(() => {});
      }
    }

    await saveSessionMeta();
    return {
      ok: true,
      detachedTabs,
      closedTabIds,
      groupId: session.groupId
    };
  }

  if (method === 'list_tabs') {
    const { urlPattern, titleQuery, currentWindowOnly = false } = params;
    const [tabs, groups, targets] = await Promise.all([
      chrome.tabs.query(currentWindowOnly ? { lastFocusedWindow: true } : {}),
      chrome.tabGroups.query({}),
      chrome.debugger.getTargets().catch(() => [])
    ]);
    const groupMap = new Map(groups.map((g) => [g.id, g]));
    const attachedSet = new Set(cdp.getAttachedTabIds());
    const anyAttachedTargets = new Set(
      targets.filter((tg) => tg.attached && typeof tg.tabId === 'number').map((tg) => tg.tabId)
    );

    let items = tabs.map((t) => {
      const grp = t.groupId >= 0 ? groupMap.get(t.groupId) : null;
      const ownedByUs = attachedSet.has(t.id);
      return {
        tabId: t.id,
        windowId: t.windowId,
        index: t.index,
        active: t.active,
        pinned: t.pinned,
        title: t.title || '',
        url: t.url || t.pendingUrl || '',
        groupId: t.groupId >= 0 ? t.groupId : null,
        groupTitle: grp?.title || null,
        groupColor: grp?.color || null,
        controlled: ownedByUs || session.createdTabs.has(t.id) || session.claimedTabs.has(t.id),
        lockedByOtherDebugger: !ownedByUs && anyAttachedTargets.has(t.id),
        retention: session.createdTabs.get(t.id) || (session.claimedTabs.has(t.id) ? 'claimed_user_tab' : null)
      };
    });

    if (urlPattern) {
      const q = String(urlPattern).toLowerCase();
      items = items.filter((it) => it.url.toLowerCase().includes(q));
    }
    if (titleQuery) {
      const q = String(titleQuery).toLowerCase();
      items = items.filter((it) => it.title.toLowerCase().includes(q));
    }

    return { ok: true, count: items.length, tabs: items };
  }

  if (method === 'open_tab') {
    const {
      url = 'about:blank',
      inGroup = true,
      active = false,
      retention = 'deliverable',
      waitUntilLoad = true,
      includeSnapshot = true
    } = params;

    const created = await chrome.tabs.create({
      url,
      active: Boolean(active)
    });
    if (!created.id) throw new Error('Failed to create Chrome tab.');

    session.createdTabs.set(created.id, retention);
    session.lastSelectedTabId = created.id;

    if (inGroup) {
      await ensureTabInSessionGroup(session, created.id);
    }
    if (waitUntilLoad && url !== 'about:blank') {
      await waitForTabComplete(created.id, 12000);
    }

    const refreshed = await chrome.tabs.get(created.id).catch(() => created);
    await saveSessionMeta();

    const out = {
      ok: true,
      tabId: created.id,
      groupId: inGroup ? session.groupId : null,
      retention,
      title: refreshed.title || '',
      url: refreshed.url || url
    };

    if (isDebuggableUrl(out.url)) {
      await cdp.ensureAttached(created.id);
      if (includeSnapshot) {
        const snap = await cdp.takeSnapshot(created.id);
        out.snapshot = snap.snapshot;
      }
    }
    return out;
  }

  if (method === 'claim_tab') {
    const {
      tabId,
      expectedUrl,
      expectedTitle,
      moveToGroup = false,
      bringToFront = false,
      includeSnapshot = true
    } = params;

    if (typeof tabId !== 'number') {
      throw new Error('claim_tab requires numeric tabId from chrome_list_tabs.');
    }

    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      throw new Error(`Tab ${tabId} no longer exists. Run chrome_list_tabs and select a current tab.`);
    }

    // Fail-closed snapshot verification (Codex tab-claiming safety)
    if (expectedUrl && tab.url !== expectedUrl && !String(tab.url || '').startsWith(expectedUrl)) {
      throw new Error(
        `Tab ${tabId} URL changed (expected "${expectedUrl}", found "${tab.url}"). Refusing to silently claim a different page.`
      );
    }
    if (expectedTitle && tab.title !== expectedTitle && !String(tab.title || '').includes(expectedTitle)) {
      throw new Error(
        `Tab ${tabId} title changed (expected "${expectedTitle}", found "${tab.title}"). Refusing to silently claim a different tab.`
      );
    }

    session.claimedTabs.add(tabId);
    session.lastSelectedTabId = tabId;

    if (moveToGroup) {
      await ensureTabInSessionGroup(session, tabId);
    }
    if (bringToFront) {
      await chrome.tabs.update(tabId, { active: true });
      if (typeof tab.windowId === 'number') {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
    }

    await cdp.ensureAttached(tabId);
    await saveSessionMeta();

    const out = {
      ok: true,
      tabId,
      title: tab.title || '',
      url: tab.url || '',
      movedToGroup: Boolean(moveToGroup)
    };
    if (includeSnapshot) {
      const snap = await cdp.takeSnapshot(tabId);
      out.snapshot = snap.snapshot;
    }
    return out;
  }

  if (method === 'navigate') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    const {
      action = 'goto',
      url,
      forceReload = false,
      ignoreCache = false,
      includeSnapshot = true
    } = params;

    session.lastSelectedTabId = tabId;
    const currentTab = await chrome.tabs.get(tabId);

    if (action === 'goto') {
      if (!url) throw new Error('navigate action="goto" requires a target "url".');
      // Guard against accidentally wiping form state by re-navigating to identical URL
      if (!forceReload && currentTab.url === url) {
        const out = {
          ok: true,
          tabId,
          skippedSameUrl: true,
          url: currentTab.url,
          title: currentTab.title || ''
        };
        if (includeSnapshot && isDebuggableUrl(currentTab.url)) {
          const snap = await cdp.takeSnapshot(tabId);
          out.snapshot = snap.snapshot;
        }
        return out;
      }
      await chrome.tabs.update(tabId, { url });
      await waitForTabComplete(tabId, 15000);
    } else if (action === 'reload') {
      await chrome.tabs.reload(tabId, { bypassCache: Boolean(ignoreCache) });
      await waitForTabComplete(tabId, 15000);
    } else if (action === 'back') {
      await chrome.tabs.goBack(tabId);
      await waitForTabComplete(tabId, 10000);
    } else if (action === 'forward') {
      await chrome.tabs.goForward(tabId);
      await waitForTabComplete(tabId, 10000);
    } else {
      throw new Error(`Unsupported navigate action: ${action}`);
    }

    const updated = await chrome.tabs.get(tabId);
    const out = {
      ok: true,
      tabId,
      title: updated.title || '',
      url: updated.url || ''
    };
    if (includeSnapshot && isDebuggableUrl(updated.url)) {
      const snap = await cdp.takeSnapshot(tabId);
      out.snapshot = snap.snapshot;
    }
    return out;
  }

  if (method === 'mark_tab') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    const { retention = 'deliverable' } = params;
    if (!['deliverable', 'handoff', 'temporary'].includes(retention)) {
      throw new Error('retention must be "deliverable", "handoff", or "temporary".');
    }
    if (session.claimedTabs.has(tabId)) {
      throw new Error('Cannot mark retention on a user-claimed tab.');
    }
    session.createdTabs.set(tabId, retention);
    await saveSessionMeta();
    return { ok: true, tabId, retention };
  }

  if (method === 'close_tab') {
    const ids = Array.isArray(params.tabIds)
      ? params.tabIds
      : typeof params.tabId === 'number'
        ? [params.tabId]
        : [];
    if (ids.length === 0) throw new Error('Provide tabId or tabIds to close.');
    await chrome.tabs.remove(ids);
    for (const id of ids) {
      session.createdTabs.delete(id);
      session.claimedTabs.delete(id);
    }
    await saveSessionMeta();
    return { ok: true, closedTabIds: ids };
  }

  if (method === 'group_tabs') {
    const {
      tabIds = [],
      matchUrls = [],
      groupId: explicitGroupId,
      title,
      prefix = '💬',
      color,
      collapsed,
      ungroup = false
    } = params;

    const targetIds = new Set(tabIds.filter((id) => typeof id === 'number'));
    if (Array.isArray(matchUrls) && matchUrls.length > 0) {
      const allTabs = await chrome.tabs.query({});
      for (const t of allTabs) {
        const u = t.url || t.pendingUrl || '';
        if (t.id && matchUrls.some((pat) => pat && u.includes(pat))) {
          targetIds.add(t.id);
        }
      }
    }

    const idsArr = Array.from(targetIds);
    if (ungroup && idsArr.length > 0) {
      await chrome.tabs.ungroup(idsArr);
      return { ok: true, ungroupedTabIds: idsArr };
    }

    let grp = await verifyGroupExists(explicitGroupId ?? session.groupId);
    let finalGroupId = grp?.id ?? null;

    if (idsArr.length > 0) {
      // Partition by windowId if no existing group
      const firstTab = await chrome.tabs.get(idsArr[0]);
      const sameWinIds = [];
      for (const id of idsArr) {
        const t = await chrome.tabs.get(id).catch(() => null);
        if (t && t.windowId === (grp ? grp.windowId : firstTab.windowId)) {
          sameWinIds.push(id);
        }
      }
      if (sameWinIds.length > 0) {
        const opts = { tabIds: sameWinIds };
        if (grp) opts.groupId = grp.id;
        else opts.createProperties = { windowId: firstTab.windowId };
        finalGroupId = await chrome.tabs.group(opts);
        session.groupId = finalGroupId;
      }
    }

    if (finalGroupId !== null) {
      const updateProps = {};
      if (typeof title === 'string' && title.length > 0) {
        updateProps.title = formatGroupTitle(title, prefix);
        session.title = updateProps.title;
      }
      if (color && VALID_COLORS.has(color)) {
        updateProps.color = color;
        session.color = color;
      }
      if (typeof collapsed === 'boolean') {
        updateProps.collapsed = collapsed;
      }
      if (Object.keys(updateProps).length > 0) {
        await chrome.tabGroups.update(finalGroupId, updateProps);
      }
    }

    await saveSessionMeta();
    return { ok: true, groupId: finalGroupId, groupedTabIds: idsArr };
  }

  if (method === 'snapshot') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.takeSnapshot(tabId, params);
  }

  if (method === 'click') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.click(tabId, params);
  }

  if (method === 'fill') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.fill(tabId, params);
  }

  if (method === 'type_and_key') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.typeAndKey(tabId, params);
  }

  if (method === 'scroll') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.scroll(tabId, params);
  }

  if (method === 'wait_for') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.waitFor(tabId, params);
  }

  if (method === 'screenshot') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.screenshot(tabId, params);
  }

  if (method === 'evaluate') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    session.lastSelectedTabId = tabId;
    return await cdp.evaluate(tabId, params);
  }

  if (method === 'diagnostics') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    return cdp.getDiagnostics(tabId, params);
  }

  if (method === 'cdp') {
    const tabId = resolveDefaultTabId(session, params.tabId);
    if (!params.cdpMethod) throw new Error('Missing cdpMethod.');
    const res = await cdp.send(tabId, params.cdpMethod, params.cdpParams || {});
    return { ok: true, tabId, result: res };
  }

  throw new Error(`Unknown RPC method: ${method}`);
}

// ---------------------------------------------------------------------------
// Upstream Transport: Native Messaging (Primary) + Local WebSocket (Fallback)
// ---------------------------------------------------------------------------
function sendUpstream(payload) {
  if (nativePort) {
    try {
      nativePort.postMessage(payload);
      return true;
    } catch {}
  }
  if (wsClient && wsClient.readyState === WebSocket.OPEN) {
    try {
      wsClient.send(JSON.stringify(payload));
      return true;
    } catch {}
  }
  return false;
}

async function onIncomingMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'pong') return;
  if (msg.type !== 'rpc' || !msg.id) return;

  try {
    const result = await handleRpc(msg.method, msg.params || {});
    sendUpstream({ type: 'rpc_result', id: msg.id, result });
  } catch (err) {
    sendUpstream({
      type: 'rpc_result',
      id: msg.id,
      error: err?.message || String(err),
      code: err?.code || undefined
    });
  }
}

function startKeepalive() {
  if (keepaliveInterval) clearInterval(keepaliveInterval);
  keepaliveInterval = setInterval(() => {
    sendUpstream({
      type: 'ping',
      ts: Date.now(),
      extensionId: chrome.runtime.id
    });
  }, 20000);
}

function stopKeepalive() {
  if (keepaliveInterval) {
    clearInterval(keepaliveInterval);
    keepaliveInterval = null;
  }
}

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureConnected();
  }, delayMs);
}

function connectWebSocketFallback() {
  if (nativePort) return;
  if (wsClient && (wsClient.readyState === WebSocket.OPEN || wsClient.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    const ws = new WebSocket(FALLBACK_WS_URL);
    wsClient = ws;

    ws.onopen = () => {
      sendUpstream({
        type: 'hello',
        transport: 'websocket',
        extensionId: chrome.runtime.id,
        name: chrome.runtime.getManifest().name,
        version: chrome.runtime.getManifest().version
      });
      startKeepalive();
    };

    ws.onmessage = (ev) => {
      try {
        onIncomingMessage(JSON.parse(ev.data));
      } catch {}
    };

    ws.onclose = () => {
      wsClient = null;
      if (!nativePort) {
        stopKeepalive();
        scheduleReconnect(3000);
      }
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  } catch {
    wsClient = null;
    scheduleReconnect(3500);
  }
}

function ensureConnected() {
  if (nativePort) return;

  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;

    if (wsClient) {
      try { wsClient.close(); } catch {}
      wsClient = null;
    }

    port.onMessage.addListener((msg) => {
      onIncomingMessage(msg);
    });

    port.onDisconnect.addListener(() => {
      // Read runtime.lastError to suppress Chrome unchecked error warning
      void chrome.runtime.lastError;
      nativePort = null;
      stopKeepalive();
      // Fall back to WebSocket if Native Host isn't registered yet or exited
      connectWebSocketFallback();
    });

    port.postMessage({
      type: 'hello',
      transport: 'nativeMessaging',
      extensionId: chrome.runtime.id,
      name: chrome.runtime.getManifest().name,
      version: chrome.runtime.getManifest().version
    });
    startKeepalive();
  } catch {
    nativePort = null;
    connectWebSocketFallback();
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  indicators.repairOrphanedBadgesOnStartup().catch(() => {});
  ensureConnected();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  indicators.repairOrphanedBadgesOnStartup().catch(() => {});
  ensureConnected();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    ensureConnected();
  }
});

chrome.action.onClicked.addListener(() => {
  ensureConnected();
});

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
ensureConnected();
