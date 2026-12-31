'use strict';

// Tab freezing: pause idle background tabs without ending their process.
// A frozen tab keeps its live page state (DOM, scripts, form text, connections)
// and stops touching its memory. The operating system can then move those idle
// memory pages to disk swap under memory pressure. Selecting the tab resumes it
// in place; nothing reloads.

const { MIN_TAB_AGE_MS } = require('./memory-manager');
const { getAppMemorySnapshot } = require('./tab-sleeper');

const FREEZE_CHECK_INTERVAL_MS = 15 * 1000;
const MB = 1024 * 1024;
// Under normal memory there is no hurry: freeze tabs left alone this long, one
// per pass. As system memory gets tight the idle requirement drops so the OS
// can swap more pages out.
const NORMAL_IDLE_FREEZE_MS = 15 * 60 * 1000;
const MODERATE_IDLE_FREEZE_MS = 5 * 60 * 1000;
const MAX_FREEZE_PER_PASS = Object.freeze({
  normal: 1,
  moderate: 2,
  high: 4,
  critical: 8
});

function getSystemMemoryInfo(context = {}) {
  const { os, fs } = context;
  const info = { totalBytes: 0, availableBytes: 0, swapTotalBytes: 0, swapFreeBytes: 0 };
  // On Linux os.freemem() reports only fully free RAM, which leaves out
  // reclaimable cache. /proc/meminfo's MemAvailable is the real amount a new
  // allocation can use, and SwapFree shows whether disk swap can take pages.
  try {
    if (fs && typeof fs.readFileSync === 'function') {
      const text = fs.readFileSync('/proc/meminfo', 'utf8');
      const values = {};
      for (const line of String(text).split('\n')) {
        const match = /^(MemTotal|MemAvailable|SwapTotal|SwapFree):\s+(\d+)\s+kB/.exec(line);
        if (match) values[match[1]] = Number(match[2]) * 1024;
      }
      if (values.MemTotal > 0) info.totalBytes = values.MemTotal;
      if (values.MemAvailable > 0) info.availableBytes = values.MemAvailable;
      if (values.SwapTotal > 0) info.swapTotalBytes = values.SwapTotal;
      if (values.SwapFree > 0) info.swapFreeBytes = values.SwapFree;
    }
  } catch (e) {}
  try {
    if (!info.totalBytes && os && typeof os.totalmem === 'function') info.totalBytes = os.totalmem();
    if (!info.availableBytes && os && typeof os.freemem === 'function') info.availableBytes = os.freemem();
  } catch (e) {}
  if (!Number.isFinite(info.totalBytes) || info.totalBytes < 0) info.totalBytes = 0;
  if (!Number.isFinite(info.availableBytes) || info.availableBytes < 0) info.availableBytes = 0;
  if (!Number.isFinite(info.swapTotalBytes) || info.swapTotalBytes < 0) info.swapTotalBytes = 0;
  if (!Number.isFinite(info.swapFreeBytes) || info.swapFreeBytes < 0) info.swapFreeBytes = 0;
  return info;
}

function classifyTabPressure({ appBytes = 0, targetBytes = 0, systemTotalBytes = 0, systemAvailableBytes = 0 } = {}) {
  const app = Math.max(0, Number(appBytes) || 0);
  const target = Math.max(0, Number(targetBytes) || 0);
  const total = Math.max(0, Number(systemTotalBytes) || 0);
  const available = Math.max(0, Number(systemAvailableBytes) || 0);
  const appRatio = target > 0 ? app / target : 0;
  const availableRatio = total > 0 ? available / total : 1;
  if (appRatio >= 1.35 || availableRatio <= 0.08) return 'critical';
  if (appRatio >= 1.0 || availableRatio <= 0.16) return 'high';
  if (appRatio >= 0.8 || availableRatio <= 0.28) return 'moderate';
  return 'normal';
}

function getIdleFreezeThresholdMs(pressure) {
  switch (pressure) {
    case 'critical':
    case 'high':
      return MIN_TAB_AGE_MS;
    case 'moderate':
      return MODERATE_IDLE_FREEZE_MS;
    default:
      return NORMAL_IDLE_FREEZE_MS;
  }
}

// Page.setWebLifecycleState('frozen') stops all of the page's task queues (timers,
// scripts, animation frames) while the process and its memory stay intact. The
// debugger is detached right away so it never blocks DevTools; detaching keeps
// the page frozen, and unfreezing re-attaches briefly to send 'active'.
async function freezeTab(view) {
  const wc = view && view.webContents;
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) || view._naptureFrozen) return false;
  const debuggerApi = wc.debugger;
  if (!debuggerApi || typeof debuggerApi.attach !== 'function' || typeof debuggerApi.sendCommand !== 'function') return false;
  if (typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) return false;
  try {
    if (typeof debuggerApi.isAttached === 'function' && debuggerApi.isAttached()) return false;
    debuggerApi.attach('1.3');
  } catch (e) {
    return false;
  }
  // Reserve the view before awaiting so the memory saver or another pass does
  // not try to sleep the same tab during the freeze command.
  view._naptureFrozen = true;
  try {
    await debuggerApi.sendCommand('Page.setWebLifecycleState', { state: 'frozen' });
  } catch (e) {
    view._naptureFrozen = false;
    try { if (typeof debuggerApi.detach === 'function') debuggerApi.detach(); } catch (err) {}
    return false;
  }
  try { if (typeof debuggerApi.detach === 'function') debuggerApi.detach(); } catch (e) {}
  return true;
}

async function unfreezeTab(view) {
  const wc = view && view.webContents;
  if (!view || !view._naptureFrozen) return false;
  view._naptureFrozen = false;
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
  const debuggerApi = wc.debugger;
  if (!debuggerApi || typeof debuggerApi.attach !== 'function' || typeof debuggerApi.sendCommand !== 'function') return false;
  let attachedByUs = false;
  try {
    const alreadyAttached = typeof debuggerApi.isAttached === 'function' && debuggerApi.isAttached();
    if (!alreadyAttached) {
      debuggerApi.attach('1.3');
      attachedByUs = true;
    }
  } catch (e) {
    return false;
  }
  try {
    await debuggerApi.sendCommand('Page.setWebLifecycleState', { state: 'active' });
  } catch (e) {}
  if (attachedByUs) {
    try { if (typeof debuggerApi.detach === 'function') debuggerApi.detach(); } catch (e) {}
  }
  return true;
}

function pidMemoryBytes(candidate, bytesByPid) {
  if (!bytesByPid || typeof bytesByPid.get !== 'function') return 0;
  try {
    return bytesByPid.get(candidate.wc.getOSProcessId()) || 0;
  } catch (e) {
    return 0;
  }
}

async function runTabFreezer(context = {}, { forcedPressure = null, now = Date.now() } = {}) {
  const {
    app,
    browserWindows,
    tabViews,
    getWindowState,
    getSetting,
    getMemoryTargetBytes,
    defaultMemoryTargetMB,
    getActiveStreamingTabId,
    logger = console
  } = context;

  try {
    // Experimental v24 memory management is opt-in and off by default.
    if (typeof getSetting === 'function' && getSetting('v24MemoryManagement', false) !== true) {
      // Resume any tabs that were frozen before the toggle was turned off.
      for (const view of tabViews ? tabViews.values() : []) {
        if (view && view._naptureFrozen) {
          try { await unfreezeTab(view); } catch (e) {}
        }
      }
      return [];
    }
    const streamingTabId = typeof getActiveStreamingTabId === 'function' ? getActiveStreamingTabId() : null;
    const candidates = [];

    for (const win of browserWindows || []) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      const state = getWindowState(win);
      if (!state) continue;

      for (const tabId of state.tabs || []) {
        if (state.activeTabId === tabId) continue;
        if (state.pinnedTabs && state.pinnedTabs.has(tabId)) continue;
        const view = tabViews.get(tabId);
        if (!view || view._naptureFrozen || view._isArchiving || view._isWarmingUp || streamingTabId === tabId) continue;
        const wc = view.webContents;
        if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) continue;
        if (typeof wc.isCrashed === 'function' && wc.isCrashed()) continue;
        if (typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) continue;
        if (typeof wc.isCurrentlyAudible === 'function' && wc.isCurrentlyAudible()) continue;
        if (typeof wc.isBeingCaptured === 'function' && wc.isBeingCaptured()) continue;
        if (typeof wc.isLoading === 'function' && wc.isLoading()) continue;
        const lastActiveAt = Number(view._lastActiveAt || 0);
        const createdAt = Number(view._createdAt || 0);
        const lastUsedAt = lastActiveAt || createdAt;
        if (lastUsedAt <= 0 || now - lastUsedAt < MIN_TAB_AGE_MS) continue;
        candidates.push({ tabId, view, wc, lastUsedAt });
      }
    }

    if (candidates.length === 0) return [];

    const { appBytes, bytesByPid } = getAppMemorySnapshot(app);
    const configuredTarget = typeof getSetting === 'function'
      ? getSetting('memoryTarget', defaultMemoryTargetMB)
      : defaultMemoryTargetMB;
    const targetBytes = typeof getMemoryTargetBytes === 'function'
      ? getMemoryTargetBytes(configuredTarget)
      : (Number(configuredTarget) > 0 ? Number(configuredTarget) : (Number(defaultMemoryTargetMB) || 1500)) * MB;
    const system = getSystemMemoryInfo(context);
    const pressure = forcedPressure || classifyTabPressure({
      appBytes,
      targetBytes,
      systemTotalBytes: system.totalBytes,
      systemAvailableBytes: system.availableBytes
    });

    const idleThreshold = getIdleFreezeThresholdMs(pressure);
    const eligible = candidates.filter((c) => now - c.lastUsedAt >= idleThreshold);
    if (eligible.length === 0) return [];

    eligible.sort((a, b) => {
      if (a.lastUsedAt !== b.lastUsedAt) return a.lastUsedAt - b.lastUsedAt;
      return pidMemoryBytes(b, bytesByPid) - pidMemoryBytes(a, bytesByPid);
    });

    const limit = MAX_FREEZE_PER_PASS[pressure] || MAX_FREEZE_PER_PASS.normal;
    const frozenTabIds = [];
    for (const candidate of eligible.slice(0, limit)) {
      if (await freezeTab(candidate.view)) frozenTabIds.push(candidate.tabId);
    }
    return frozenTabIds;
  } catch (e) {
    if (logger && typeof logger.error === 'function') logger.error('[TabFreezer] Failed to freeze tabs:', e);
    return [];
  }
}

module.exports = {
  FREEZE_CHECK_INTERVAL_MS,
  NORMAL_IDLE_FREEZE_MS,
  MODERATE_IDLE_FREEZE_MS,
  getSystemMemoryInfo,
  classifyTabPressure,
  getIdleFreezeThresholdMs,
  freezeTab,
  unfreezeTab,
  runTabFreezer
};
