/**
 * Pure Extension CDP Engine over `chrome.debugger` (Protocol 1.3)
 * Provides Accessibility (AX) snapshots with stable integer refs, semantic click/fill/key/scroll,
 * screenshots, JS evaluation, and per-tab console & network ring buffers.
 */

const MAX_LOG_ENTRIES = 200;

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'slider',
  'spinbutton',
  'treeitem',
  'DisclosureTriangle'
]);

const STRUCTURAL_ROLES = new Set([
  'heading',
  'main',
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'region',
  'search',
  'form',
  'dialog',
  'alertdialog',
  'alert',
  'status',
  'table',
  'row',
  'columnheader',
  'rowheader',
  'cell',
  'gridcell',
  'list',
  'listitem',
  'article',
  'img'
]);

const SKIP_WRAPPER_ROLES = new Set([
  'generic',
  'none',
  'presentation',
  'InlineTextBox',
  'LineBreak',
  'paragraph',
  'Section',
  'Div',
  'LayoutTable',
  'LayoutTableRow',
  'LayoutTableCell'
]);

const KEY_DEFINITIONS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  Up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  Down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  Left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 }
};

export function isDebuggableUrl(url) {
  if (!url || url === 'about:blank') return true;
  return (
    !url.startsWith('chrome://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('devtools://') &&
    !url.startsWith('edge://') &&
    !url.startsWith('https://chromewebstore.google.com/') &&
    !url.startsWith('https://chrome.google.com/webstore')
  );
}

export class CdpEngine {
  constructor({ onUserCancel, onTabAttached, onCursorAction } = {}) {
    /** @type {Map<number, { attached: boolean, refs: Map<number, any>, lastSnapshotText: string, consoleLogs: any[], networkLogs: Map<string, any> }>} */
    this.tabs = new Map();
    this.onUserCancel = onUserCancel || (() => {});
    this.onTabAttached = onTabAttached || (() => {});
    this.onCursorAction = onCursorAction || (() => {});

    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (!source || typeof source.tabId !== 'number') return;
      this.#handleCdpEvent(source.tabId, method, params || {});
    });

    chrome.debugger.onDetach.addListener((source, reason) => {
      if (source && typeof source.tabId === 'number') {
        const entry = this.tabs.get(source.tabId);
        if (entry) entry.attached = false;
      }
      if (reason === 'canceled_by_user') {
        for (const [, entry] of this.tabs) {
          entry.attached = false;
        }
        this.onUserCancel(source?.tabId ?? null);
      }
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      this.tabs.delete(tabId);
    });
  }

  #getOrCreateTabState(tabId) {
    let st = this.tabs.get(tabId);
    if (!st) {
      st = {
        attached: false,
        refs: new Map(),
        lastSnapshotText: '',
        consoleLogs: [],
        networkLogs: new Map()
      };
      this.tabs.set(tabId, st);
    }
    return st;
  }

  #pushConsole(st, item) {
    st.consoleLogs.push(item);
    if (st.consoleLogs.length > MAX_LOG_ENTRIES) {
      st.consoleLogs.shift();
    }
  }

  #handleCdpEvent(tabId, method, params) {
    const st = this.#getOrCreateTabState(tabId);

    if (method === 'Runtime.consoleAPICalled') {
      const text = (params.args || [])
        .map((a) => {
          if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
          return a.description || a.type || '';
        })
        .join(' ');
      const topFrame = params.stackTrace?.callFrames?.[0];
      this.#pushConsole(st, {
        ts: Date.now(),
        level: params.type || 'log',
        text,
        url: topFrame?.url || '',
        line: topFrame?.lineNumber ?? null
      });
      return;
    }

    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails || {};
      const desc = details.exception?.description || details.text || 'Uncaught exception';
      this.#pushConsole(st, {
        ts: Date.now(),
        level: 'error',
        text: desc,
        url: details.url || '',
        line: details.lineNumber ?? null
      });
      return;
    }

    if (method === 'Log.entryAdded') {
      const entry = params.entry || {};
      this.#pushConsole(st, {
        ts: Date.now(),
        level: entry.level || 'info',
        text: entry.text || '',
        url: entry.url || '',
        line: entry.lineNumber ?? null
      });
      return;
    }

    if (method === 'Network.requestWillBeSent') {
      const reqId = params.requestId;
      if (!reqId) return;
      if (!st.networkLogs.has(reqId) && st.networkLogs.size >= MAX_LOG_ENTRIES) {
        const oldestKey = st.networkLogs.keys().next().value;
        if (oldestKey !== undefined) st.networkLogs.delete(oldestKey);
      }
      st.networkLogs.set(reqId, {
        requestId: reqId,
        method: params.request?.method || 'GET',
        url: params.request?.url || '',
        resourceType: params.type || 'Other',
        status: null,
        statusText: '',
        failed: false,
        errorText: '',
        ts: Date.now()
      });
      return;
    }

    if (method === 'Network.responseReceived') {
      const entry = st.networkLogs.get(params.requestId);
      if (entry) {
        entry.status = params.response?.status ?? null;
        entry.statusText = params.response?.statusText || '';
        if (params.type) entry.resourceType = params.type;
      }
      return;
    }

    if (method === 'Network.loadingFailed') {
      const entry = st.networkLogs.get(params.requestId);
      if (entry) {
        entry.failed = true;
        entry.errorText = params.errorText || 'Failed';
      }
    }
  }

  getAttachedTabIds() {
    const out = [];
    for (const [tabId, st] of this.tabs) {
      if (st.attached) out.push(tabId);
    }
    return out;
  }

  async ensureAttached(tabId) {
    const tab = await chrome.tabs.get(tabId);
    const currentUrl = tab.url || tab.pendingUrl || '';
    if (!isDebuggableUrl(currentUrl)) {
      throw new Error(
        `Tab ${tabId} is currently on a restricted browser page (${currentUrl || 'chrome://'}) and cannot be attached by Chrome extensions. Navigate it to an http(s) URL first.`
      );
    }

    const st = this.#getOrCreateTabState(tabId);
    if (st.attached) {
      this.onTabAttached(tabId);
      return st;
    }

    try {
      await chrome.debugger.attach({ tabId }, '1.3');
      st.attached = true;
    } catch (err) {
      const msg = err?.message || String(err);
      if (msg.toLowerCase().includes('another debugger is already attached')) {
        // Verify whether our own extension owns it vs another extension (e.g. ChatGPT/Codex) or DevTools F12
        try {
          await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: '1' });
          st.attached = true;
        } catch {
          st.attached = false;
          throw new Error(
            `Tab ${tabId} is currently locked by another debugger (such as ChatGPT/Codex or Chrome DevTools F12). ` +
              `Wait for the other agent's turn to finish or open a separate tab instead.`
          );
        }
      } else {
        throw new Error(`Failed to attach debugger to tab ${tabId}: ${msg}`);
      }
    }

    await Promise.allSettled([
      chrome.debugger.sendCommand({ tabId }, 'Page.enable', {}),
      chrome.debugger.sendCommand({ tabId }, 'DOM.enable', {}),
      chrome.debugger.sendCommand({ tabId }, 'Runtime.enable', {}),
      chrome.debugger.sendCommand({ tabId }, 'Network.enable', { maxPostDataSize: 4096 }),
      chrome.debugger.sendCommand({ tabId }, 'Log.enable', {})
    ]);

    this.onTabAttached(tabId);
    return st;
  }

  async send(tabId, method, params = {}) {
    await this.ensureAttached(tabId);
    try {
      return await chrome.debugger.sendCommand({ tabId }, method, params);
    } catch (err) {
      const msg = err?.message || String(err);
      if (msg.includes('Detached while handling') || msg.includes(' is not attached ')) {
        const st = this.tabs.get(tabId);
        if (st) st.attached = false;
        await this.ensureAttached(tabId);
        return await chrome.debugger.sendCommand({ tabId }, method, params);
      }
      throw err;
    }
  }

  async detachTab(tabId) {
    const st = this.tabs.get(tabId);
    if (st) st.attached = false;
    try {
      await chrome.debugger.detach({ tabId });
      return true;
    } catch {
      return false;
    }
  }

  async detachAll() {
    const detached = [];
    for (const [tabId, st] of this.tabs) {
      if (st.attached) {
        st.attached = false;
        try {
          await chrome.debugger.detach({ tabId });
          detached.push(tabId);
        } catch {}
      }
    }
    return detached;
  }

  async resolveSelectorBackendNodeId(tabId, selector) {
    const { root } = await this.send(tabId, 'DOM.getDocument', { depth: 1, pierce: true });
    const { nodeId } = await this.send(tabId, 'DOM.querySelector', {
      nodeId: root.nodeId,
      selector
    });
    if (!nodeId) {
      throw new Error(`No element matched CSS selector: ${selector}`);
    }
    const { node } = await this.send(tabId, 'DOM.describeNode', { nodeId });
    if (!node?.backendNodeId) {
      throw new Error(`Could not resolve backendNodeId for selector: ${selector}`);
    }
    return node.backendNodeId;
  }

  #parseRefInput(ref) {
    if (typeof ref === 'number' && Number.isFinite(ref)) return ref;
    if (typeof ref === 'string') {
      const m = ref.trim().match(/^\[?(\d+)\]?$/);
      if (m) return Number(m[1]);
    }
    return null;
  }

  async resolveTargetBackendNodeId(tabId, { ref, selector }) {
    const st = await this.ensureAttached(tabId);
    const parsedRef = this.#parseRefInput(ref);
    if (parsedRef !== null) {
      const entry = st.refs.get(parsedRef);
      if (!entry || !entry.backendDOMNodeId) {
        throw new Error(
          `Stale or unknown element ref [${parsedRef}] on tab ${tabId}. Call chrome_snapshot first to get fresh element refs.`
        );
      }
      return entry.backendDOMNodeId;
    }
    if (selector) {
      return await this.resolveSelectorBackendNodeId(tabId, selector);
    }
    throw new Error('Either "ref" (from chrome_snapshot) or CSS "selector" must be provided.');
  }

  async takeSnapshot(tabId, options = {}) {
    const {
      interactiveOnly = false,
      maxDepth = 36,
      maxNodes = 1200,
      selector = null,
      diff = false
    } = options;

    const st = await this.ensureAttached(tabId);
    const tab = await chrome.tabs.get(tabId);

    let nodes = [];
    if (selector) {
      const backendNodeId = await this.resolveSelectorBackendNodeId(tabId, selector);
      const res = await this.send(tabId, 'Accessibility.queryAXTree', { backendNodeId });
      nodes = res?.nodes || [];
    } else {
      const res = await this.send(tabId, 'Accessibility.getFullAXTree', {});
      nodes = res?.nodes || [];
    }

    const nodeMap = new Map();
    const hasParentInSet = new Set();
    for (const n of nodes) {
      nodeMap.set(n.nodeId, n);
    }
    for (const n of nodes) {
      for (const cid of n.childIds || []) {
        if (nodeMap.has(cid)) hasParentInSet.add(cid);
      }
    }

    const roots = nodes.filter((n) => !hasParentInSet.has(n.nodeId));
    st.refs.clear();
    let nextRef = 1;
    let emittedCount = 0;
    const lines = [];

    const propMap = (axNode) => {
      const out = {};
      for (const p of axNode.properties || []) {
        out[p.name] = p.value?.value;
      }
      return out;
    };

    const truncate = (s, len = 160) => {
      const clean = String(s ?? '').replace(/\s+/g, ' ').trim();
      return clean.length > len ? clean.slice(0, len - 1) + '…' : clean;
    };

    const visit = (nodeId, depth, parentName) => {
      if (emittedCount >= maxNodes || depth > maxDepth) return;
      const n = nodeMap.get(nodeId);
      if (!n) return;

      const role = n.role?.value || 'generic';
      const name = truncate(n.name?.value || '');
      const val = n.value?.value !== undefined && n.value?.value !== '' ? truncate(n.value.value, 120) : '';
      const props = propMap(n);

      if (n.ignored || role === 'RootWebArea') {
        for (const cid of n.childIds || []) {
          visit(cid, depth, name || parentName);
        }
        return;
      }

      const isInteractive =
        INTERACTIVE_ROLES.has(role) ||
        Boolean(props.editable) ||
        (Boolean(props.focusable) && !SKIP_WRAPPER_ROLES.has(role));

      const isStructural = STRUCTURAL_ROLES.has(role);
      const isMeaningfulText =
        role === 'StaticText' &&
        name.length > 0 &&
        name !== parentName &&
        !interactiveOnly;

      const shouldEmit =
        isInteractive ||
        (isStructural && (!interactiveOnly || role === 'heading' || role === 'dialog' || name.length > 0)) ||
        isMeaningfulText;

      if (!shouldEmit && SKIP_WRAPPER_ROLES.has(role)) {
        for (const cid of n.childIds || []) {
          visit(cid, depth, parentName);
        }
        return;
      }

      let nextDepth = depth;
      if (shouldEmit) {
        let refPrefix = '';
        if (isInteractive && typeof n.backendDOMNodeId === 'number') {
          const refId = nextRef++;
          st.refs.set(refId, {
            backendDOMNodeId: n.backendDOMNodeId,
            role,
            name
          });
          refPrefix = `[${refId}] `;
        }

        const badges = [];
        if (props.level !== undefined) badges.push(`level=${props.level}`);
        if (props.checked !== undefined) badges.push(`checked=${props.checked}`);
        if (props.selected === true) badges.push('selected');
        if (props.expanded !== undefined) badges.push(`expanded=${props.expanded}`);
        if (props.disabled === true) badges.push('disabled');
        if (props.required === true) badges.push('required');
        if (props.focused === true) badges.push('focused');

        const indent = '  '.repeat(Math.min(depth, 14));
        if (role === 'StaticText') {
          lines.push(`${indent}"${name}"`);
        } else {
          let line = `${indent}${refPrefix}${role}`;
          if (name) line += ` "${name}"`;
          if (val && val !== name) line += ` value="${val}"`;
          if (badges.length > 0) line += ` (${badges.join(', ')})`;
          lines.push(line);
        }
        emittedCount++;
        nextDepth = depth + 1;
      }

      // Avoid repeating identical StaticText child when a leaf button/link/heading already printed its exact name
      const skipRedundantTextParent = shouldEmit ? name : parentName;
      for (const cid of n.childIds || []) {
        visit(cid, nextDepth, skipRedundantTextParent);
      }
    };

    for (const r of roots) {
      visit(r.nodeId, 0, '');
    }

    if (emittedCount >= maxNodes) {
      lines.push(`... (truncated at ${maxNodes} nodes; use selector or interactiveOnly=true to narrow scope)`);
    }

    const header = `Page [tabId=${tabId}]: ${tab.title || '(Untitled)'}\nURL: ${tab.url || ''}`;
    const bodyText = lines.join('\n');

    if (diff && st.lastSnapshotText) {
      if (st.lastSnapshotText === bodyText) {
        return {
          tabId,
          title: tab.title || '',
          url: tab.url || '',
          refCount: st.refs.size,
          unchanged: true,
          snapshot: `${header}\n(No accessibility tree changes since previous snapshot; ${st.refs.size} interactive refs remain valid.)`
        };
      }
    }

    st.lastSnapshotText = bodyText;
    return {
      tabId,
      title: tab.title || '',
      url: tab.url || '',
      refCount: st.refs.size,
      unchanged: false,
      snapshot: `${header}\n---\n${bodyText || '(Empty page)'}`
    };
  }

  async #getElementCenter(tabId, backendNodeId) {
    await this.send(tabId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});

    try {
      const { quads } = await this.send(tabId, 'DOM.getContentQuads', { backendNodeId });
      if (quads && quads.length > 0) {
        const q = quads[0];
        const x = (q[0] + q[2] + q[4] + q[6]) / 4;
        const y = (q[1] + q[3] + q[5] + q[7]) / 4;
        const width = Math.max(q[0], q[2], q[4], q[6]) - Math.min(q[0], q[2], q[4], q[6]);
        const height = Math.max(q[1], q[3], q[5], q[7]) - Math.min(q[1], q[3], q[5], q[7]);
        if (width > 0 && height > 0) {
          return { x, y, width, height };
        }
      }
    } catch {}

    try {
      const { model } = await this.send(tabId, 'DOM.getBoxModel', { backendNodeId });
      if (model?.content && model.content.length >= 8) {
        const c = model.content;
        const x = (c[0] + c[2] + c[4] + c[6]) / 4;
        const y = (c[1] + c[3] + c[5] + c[7]) / 4;
        return { x, y, width: model.width || 1, height: model.height || 1 };
      }
    } catch {}

    return null;
  }

  #computeModifiersBitmask(modifiers = []) {
    if (typeof modifiers === 'number') return modifiers;
    let mask = 0;
    for (const m of modifiers) {
      const lower = String(m).toLowerCase();
      if (lower === 'alt') mask |= 1;
      else if (lower === 'control' || lower === 'ctrl') mask |= 2;
      else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'super') mask |= 4;
      else if (lower === 'shift') mask |= 8;
    }
    return mask;
  }

  async click(tabId, params = {}) {
    const {
      ref,
      selector,
      x: rawX,
      y: rawY,
      button = 'left',
      clickCount = 1,
      modifiers = [],
      includeSnapshot = false
    } = params;

    await this.ensureAttached(tabId);
    const modMask = this.#computeModifiersBitmask(modifiers);
    let point = null;
    let backendNodeId = null;

    if (typeof rawX === 'number' && typeof rawY === 'number') {
      point = { x: rawX, y: rawY };
    } else {
      backendNodeId = await this.resolveTargetBackendNodeId(tabId, { ref, selector });
      point = await this.#getElementCenter(tabId, backendNodeId);
    }

    if (point) {
      this.onCursorAction(tabId, { x: point.x, y: point.y, pulse: true });
      const buttonCode = button === 'right' ? 'right' : button === 'middle' ? 'middle' : 'left';
      const buttonsBit = buttonCode === 'right' ? 2 : buttonCode === 'middle' ? 4 : 1;

      await this.send(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: point.x,
        y: point.y,
        modifiers: modMask
      });

      for (let count = 1; count <= clickCount; count++) {
        await this.send(tabId, 'Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: point.x,
          y: point.y,
          button: buttonCode,
          buttons: buttonsBit,
          clickCount: count,
          modifiers: modMask
        });
        await this.send(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: point.x,
          y: point.y,
          button: buttonCode,
          buttons: 0,
          clickCount: count,
          modifiers: modMask
        });
      }
    } else if (backendNodeId !== null) {
      // Fallback for zero-size / visually-hidden custom controls (e.g. sr-only checkboxes)
      const { object } = await this.send(tabId, 'DOM.resolveNode', { backendNodeId });
      if (!object?.objectId) {
        throw new Error('Target element is detached from DOM.');
      }
      await this.send(tabId, 'Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: 'function() { if (typeof this.focus === "function") this.focus(); if (typeof this.click === "function") this.click(); }',
        returnByValue: true
      });
    } else {
      throw new Error('Could not determine click coordinates for target.');
    }

    await new Promise((r) => setTimeout(r, 150));
    const out = { ok: true, tabId, clickedAt: point ? { x: Math.round(point.x), y: Math.round(point.y) } : 'dom_click' };
    if (includeSnapshot) {
      const snap = await this.takeSnapshot(tabId);
      out.snapshot = snap.snapshot;
    }
    return out;
  }

  async fill(tabId, params = {}) {
    const {
      ref,
      selector,
      value = '',
      pressEnter = false,
      includeSnapshot = false
    } = params;

    const backendNodeId = await this.resolveTargetBackendNodeId(tabId, { ref, selector });
    const fillCenter = await this.#getElementCenter(tabId, backendNodeId);
    if (fillCenter) {
      this.onCursorAction(tabId, { x: fillCenter.x, y: fillCenter.y, pulse: false });
    }
    const { object } = await this.send(tabId, 'DOM.resolveNode', { backendNodeId });
    if (!object?.objectId) {
      throw new Error('Target element could not be resolved in DOM.');
    }

    const evalRes = await this.send(tabId, 'Runtime.callFunctionOn', {
      objectId: object.objectId,
      arguments: [{ value: String(value) }],
      returnByValue: true,
      functionDeclaration: `function(val) {
        const el = this;
        if (typeof el.focus === 'function') el.focus();

        if (el instanceof HTMLSelectElement) {
          let matched = false;
          for (const opt of el.options) {
            if (opt.value === val || opt.textContent.trim() === val.trim()) {
              el.value = opt.value;
              matched = true;
              break;
            }
          }
          if (!matched) el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { kind: 'select', value: el.value, matched };
        }

        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
          const desired = val === 'true' || val === '1' || val === 'checked';
          if (el.checked !== desired) {
            el.click();
          }
          return { kind: el.type, checked: el.checked };
        }

        if (el.isContentEditable) {
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(el);
          selection.removeAllRanges();
          selection.addRange(range);
          const ok = document.execCommand('insertText', false, val);
          if (!ok) {
            el.textContent = val;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' }));
          }
          return { kind: 'contenteditable', length: val.length };
        }

        const proto = el instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        const prevValue = el.value;
        if (descriptor && typeof descriptor.set === 'function') {
          descriptor.set.call(el, val);
        } else {
          el.value = val;
        }
        if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
          el._valueTracker.setValue(prevValue);
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { kind: 'input', value: el.value };
      }`
    });

    if (evalRes?.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'Fill failed');
    }

    if (pressEnter) {
      await this.typeAndKey(tabId, { key: 'Enter' });
    }

    await new Promise((r) => setTimeout(r, 120));
    const out = { ok: true, tabId, detail: evalRes?.result?.value || null };
    if (includeSnapshot) {
      const snap = await this.takeSnapshot(tabId);
      out.snapshot = snap.snapshot;
    }
    return out;
  }

  async typeAndKey(tabId, params = {}) {
    const {
      ref,
      selector,
      text,
      key,
      includeSnapshot = false
    } = params;

    await this.ensureAttached(tabId);

    if (ref !== undefined || selector) {
      const backendNodeId = await this.resolveTargetBackendNodeId(tabId, { ref, selector });
      await this.send(tabId, 'DOM.focus', { backendNodeId }).catch(async () => {
        await this.click(tabId, { ref, selector });
      });
    }

    if (typeof text === 'string' && text.length > 0) {
      await this.send(tabId, 'Input.insertText', { text });
    }

    if (typeof key === 'string' && key.length > 0) {
      const parts = key.split('+').map((p) => p.trim()).filter(Boolean);
      const mainKey = parts.pop();
      const modMask = this.#computeModifiersBitmask(parts);

      const def = KEY_DEFINITIONS[mainKey] || {
        key: mainKey,
        code: mainKey.length === 1 ? `Key${mainKey.toUpperCase()}` : mainKey,
        keyCode: mainKey.length === 1 ? mainKey.toUpperCase().charCodeAt(0) : 0,
        text: modMask === 0 && mainKey.length === 1 ? mainKey : undefined
      };

      const basePayload = {
        modifiers: modMask,
        key: def.key,
        code: def.code,
        windowsVirtualKeyCode: def.keyCode,
        nativeVirtualKeyCode: def.keyCode
      };

      await this.send(tabId, 'Input.dispatchKeyEvent', {
        ...basePayload,
        type: def.text && modMask === 0 ? 'keyDown' : 'rawKeyDown',
        ...(def.text && modMask === 0 ? { text: def.text, unmodifiedText: def.text } : {})
      });
      await this.send(tabId, 'Input.dispatchKeyEvent', {
        ...basePayload,
        type: 'keyUp'
      });
    }

    await new Promise((r) => setTimeout(r, 120));
    const out = { ok: true, tabId };
    if (includeSnapshot) {
      const snap = await this.takeSnapshot(tabId);
      out.snapshot = snap.snapshot;
    }
    return out;
  }

  async scroll(tabId, params = {}) {
    const {
      ref,
      selector,
      x: rawX,
      y: rawY,
      direction = 'down',
      amount = 0.8,
      pixels,
      includeSnapshot = false
    } = params;

    await this.ensureAttached(tabId);

    const metricsRes = await this.send(tabId, 'Runtime.evaluate', {
      expression: '({ w: window.innerWidth || 1280, h: window.innerHeight || 800, sx: window.scrollX, sy: window.scrollY })',
      returnByValue: true
    });
    const vp = metricsRes?.result?.value || { w: 1280, h: 800 };

    let x = typeof rawX === 'number' ? rawX : Math.round(vp.w / 2);
    let y = typeof rawY === 'number' ? rawY : Math.round(vp.h / 2);

    if (ref !== undefined || selector) {
      const backendNodeId = await this.resolveTargetBackendNodeId(tabId, { ref, selector });
      const center = await this.#getElementCenter(tabId, backendNodeId);
      if (center) {
        x = Math.round(center.x);
        y = Math.round(center.y);
      }
    }

    const dist = typeof pixels === 'number'
      ? Math.abs(pixels)
      : Math.round((direction === 'left' || direction === 'right' ? vp.w : vp.h) * Number(amount || 0.8));

    let deltaX = 0;
    let deltaY = 0;
    if (direction === 'down') deltaY = dist;
    else if (direction === 'up') deltaY = -dist;
    else if (direction === 'right') deltaX = dist;
    else if (direction === 'left') deltaX = -dist;

    await this.send(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY
    });

    await new Promise((r) => setTimeout(r, 180));
    const out = { ok: true, tabId, deltaX, deltaY };
    if (includeSnapshot) {
      const snap = await this.takeSnapshot(tabId);
      out.snapshot = snap.snapshot;
    }
    return out;
  }

  async waitFor(tabId, params = {}) {
    const {
      text,
      textGone,
      selector,
      urlIncludes,
      delayMs,
      timeoutMs = 10000
    } = params;

    await this.ensureAttached(tabId);

    if (typeof delayMs === 'number' && delayMs > 0 && !text && !textGone && !selector && !urlIncludes) {
      const clamped = Math.min(delayMs, 30000);
      await new Promise((r) => setTimeout(r, clamped));
      return { ok: true, tabId, waitedMs: clamped };
    }

    const start = Date.now();
    const deadline = start + Math.min(Math.max(timeoutMs, 200), 60000);

    while (Date.now() <= deadline) {
      const checkRes = await this.send(tabId, 'Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const bodyText = document.body ? document.body.innerText : '';
          return {
            url: location.href,
            hasSelector: ${selector ? `Boolean(document.querySelector(${JSON.stringify(selector)}))` : 'true'},
            hasText: ${text ? `bodyText.includes(${JSON.stringify(text)})` : 'true'},
            goneText: ${textGone ? `!bodyText.includes(${JSON.stringify(textGone)})` : 'true'}
          };
        })()`
      }).catch(() => null);

      const v = checkRes?.result?.value;
      if (v) {
        const urlOk = urlIncludes ? String(v.url || '').includes(urlIncludes) : true;
        if (urlOk && v.hasSelector && v.hasText && v.goneText) {
          return { ok: true, tabId, elapsedMs: Date.now() - start, url: v.url };
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    throw new Error(`Timed out after ${timeoutMs}ms waiting for condition on tab ${tabId}`);
  }

  async screenshot(tabId, params = {}) {
    const {
      format = 'png',
      quality = 82,
      fullPage = false,
      ref,
      selector
    } = params;

    await this.ensureAttached(tabId);
    const fmt = format === 'jpeg' ? 'jpeg' : 'png';
    const captureParams = {
      format: fmt,
      ...(fmt === 'jpeg' ? { quality } : {})
    };

    if (ref !== undefined || selector) {
      const backendNodeId = await this.resolveTargetBackendNodeId(tabId, { ref, selector });
      const center = await this.#getElementCenter(tabId, backendNodeId);
      if (center) {
        captureParams.clip = {
          x: Math.max(0, center.x - center.width / 2),
          y: Math.max(0, center.y - center.height / 2),
          width: Math.max(1, center.width),
          height: Math.max(1, center.height),
          scale: 1
        };
      }
    } else if (fullPage) {
      captureParams.captureBeyondViewport = true;
    }

    const res = await this.send(tabId, 'Page.captureScreenshot', captureParams);
    return {
      tabId,
      mimeType: fmt === 'jpeg' ? 'image/jpeg' : 'image/png',
      data: res.data
    };
  }

  async evaluate(tabId, params = {}) {
    const { expression } = params;
    if (!expression || typeof expression !== 'string') {
      throw new Error('Missing JavaScript "expression" string.');
    }

    await this.ensureAttached(tabId);
    const trimmed = expression.trim();
    // Support both arrow/function declarations `() => ...` and plain expressions `document.title`
    const isFn =
      /^(async\s+)?function\b/.test(trimmed) ||
      /^(async\s*)?\([^)]*\)\s*=>/.test(trimmed) ||
      /^(async\s+)?[a-zA-Z_$][\w$]*\s*=>/.test(trimmed);

    const wrapped = isFn ? `(${trimmed})()` : trimmed;
    const res = await this.send(tabId, 'Runtime.evaluate', {
      expression: wrapped,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });

    if (res?.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'JavaScript evaluation threw an exception';
      throw new Error(msg);
    }

    return {
      tabId,
      type: res?.result?.type || 'undefined',
      value: res?.result?.value
    };
  }

  getDiagnostics(tabId, { onlyErrors = false, urlFilter = '', clear = false } = {}) {
    const st = this.tabs.get(tabId);
    if (!st) {
      return { tabId, console: [], network: [] };
    }

    let consoleItems = st.consoleLogs.slice();
    if (onlyErrors) {
      consoleItems = consoleItems.filter((c) => c.level === 'error' || c.level === 'warning');
    }

    let networkItems = Array.from(st.networkLogs.values());
    if (urlFilter) {
      networkItems = networkItems.filter((n) => n.url.includes(urlFilter));
    }
    if (onlyErrors) {
      networkItems = networkItems.filter((n) => n.failed || (typeof n.status === 'number' && n.status >= 400));
    }

    if (clear) {
      st.consoleLogs.length = 0;
      st.networkLogs.clear();
    }

    return {
      tabId,
      console: consoleItems,
      network: networkItems
    };
  }
}
