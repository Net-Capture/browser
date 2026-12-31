'use strict';

// Main-process side of chrome.proxy for Chrome extensions.
//
// Electron 46 exposes chrome.proxy.settings but its methods fail with
// "Access to extension API denied". The service worker shim in
// extension-api-shim.js stores what an extension sets in its own
// chrome.storage.local. This controller keeps one hidden extension page per
// proxy extension open: that page reports storage changes (extensions can only
// touch their own storage from an extension context) and relays auth
// challenges to the worker over a runtime port. The controller applies the
// newest extension setting to every browser session with session.setProxy().

const path = require('path');
const {
  PROXY_STORAGE_KEY,
  normalizeChromeProxyConfig,
  toElectronProxyConfig,
  proxyConfigKey,
  sanitizeAuthResponse
} = require('../proxy-config');

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const BROKER_READY_TIMEOUT_MS = 4000;
const AUTH_TIMEOUT_MS = 22000;
const LOGIN_ATTEMPT_WINDOW_MS = 15000;
const MAX_LOGIN_ATTEMPTS = 4;
const START_WAIT_MS = 2500;

// Runs in the hidden extension page's main world. It reports the current
// proxy record from chrome.storage.local, follows storage changes, and relays
// auth challenges to the service worker through a named runtime port so a
// generic runtime.onMessage router in the extension cannot intercept them.
const BROKER_SCRIPT = '(function () {\n' +
  '  try {\n' +
  '    var bridge = window.__naptureExtensionBroker;\n' +
  '    if (!bridge || window.__naptureBrokerReady) return null;\n' +
  '    window.__naptureBrokerReady = true;\n' +
  '    var KEY = ' + JSON.stringify(PROXY_STORAGE_KEY) + ';\n' +
  '    var last = "__unset__";\n' +
  '    function report(value) {\n' +
  '      var clean = value && typeof value === "object" ? value : null;\n' +
  '      var text;\n' +
  '      try { text = JSON.stringify(clean); } catch (e) { text = "null"; clean = null; }\n' +
  '      if (text === last) return;\n' +
  '      last = text;\n' +
  '      try { bridge.reportProxy(clean); } catch (e) {}\n' +
  '    }\n' +
  '    function read() {\n' +
  '      try {\n' +
  '        chrome.storage.local.get(KEY, function (data) {\n' +
  '          report(data && data[KEY]);\n' +
  '        });\n' +
  '      } catch (e) { report(null); }\n' +
  '    }\n' +
  '    read();\n' +
  '    try {\n' +
  '      if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {\n' +
  '        chrome.storage.onChanged.addListener(function (changes, area) {\n' +
  '          if (area !== "local" || !changes || !changes[KEY]) return;\n' +
  '          report(changes[KEY].newValue);\n' +
  '        });\n' +
  '      }\n' +
  '    } catch (e) {}\n' +
  '    setInterval(read, 1500);\n' +
  '    try {\n' +
  '      bridge.onAuthRequest(function (payload, reply) {\n' +
  '        var details = payload && payload.details ? payload.details : {};\n' +
  '        var finished = false;\n' +
  '        var timer = null;\n' +
  '        function finish(response) {\n' +
  '          if (finished) return;\n' +
  '          finished = true;\n' +
  '          if (timer) clearTimeout(timer);\n' +
  '          try { reply(response || null); } catch (e) {}\n' +
  '        }\n' +
  '        var port = null;\n' +
  '        try {\n' +
  '          port = chrome.runtime.connect({ name: "__napture_proxy_auth" });\n' +
  '          port.onMessage.addListener(function (message) { finish(message); });\n' +
  '          port.onDisconnect.addListener(function () { finish(null); });\n' +
  '          port.postMessage({ type: "__napture_proxy_auth", details: details });\n' +
  '        } catch (e) { finish(null); return; }\n' +
  '        timer = setTimeout(function () {\n' +
  '          try { if (port) port.disconnect(); } catch (e) {}\n' +
  '          finish(null);\n' +
  '        }, 21000);\n' +
  '      });\n' +
  '    } catch (e) {}\n' +
  '    return new Promise(function (resolve) {\n' +
  '      try {\n' +
  '        chrome.storage.local.get(KEY, function (data) {\n' +
  '          resolve(data && data[KEY] ? data[KEY] : null);\n' +
  '        });\n' +
  '      } catch (e) { resolve(null); }\n' +
  '    });\n' +
  '  } catch (e) { return null; }\n' +
  '})()';

function createExtensionProxyController(deps = {}) {
  const {
    ipcMain,
    app,
    WebContentsView,
    extensionHost,
    getSessions,
    getDefaultProxyConfig,
    preloadPath
  } = deps;
  const brokerPreload = preloadPath || path.join(__dirname, '..', 'extension-broker-preload.js');

  const brokers = new Map();
  const records = new Map();
  const pendingAuth = new Map();
  const loginAttempts = new Map();
  let requestSeq = 0;
  let appliedKey = null;
  let currentConfig = null;
  let activeExtensionId = null;
  let ipcInstalled = false;
  let loginInstalled = false;

  function defaultConfig() {
    let config = { mode: 'system' };
    try {
      if (typeof getDefaultProxyConfig === 'function') {
        config = getDefaultProxyConfig() || config;
      }
    } catch (e) {}
    return config;
  }

  function listInstalled() {
    try {
      return extensionHost && typeof extensionHost.list === 'function'
        ? (extensionHost.list() || [])
        : [];
    } catch (e) {
      return [];
    }
  }

  function declaredPermissions(id) {
    try {
      if (!extensionHost || typeof extensionHost.getPermissions !== 'function') return [];
      const info = extensionHost.getPermissions(id);
      return info && Array.isArray(info.permissions) ? info.permissions : [];
    } catch (e) {
      return [];
    }
  }

  function hasProxyPermission(id) {
    return declaredPermissions(id).indexOf('proxy') !== -1;
  }

  function canHandleAuth(id) {
    const perms = declaredPermissions(id);
    return perms.indexOf('webRequest') !== -1 ||
      perms.indexOf('webRequestBlocking') !== -1 ||
      perms.indexOf('webRequestAuthProvider') !== -1;
  }

  function brokerForSender(sender) {
    if (!sender) return null;
    for (const record of brokers.values()) {
      try {
        if (record && record.view && record.view.webContents === sender) return record;
      } catch (e) {}
    }
    return null;
  }

  function destroyBroker(id) {
    const record = brokers.get(id);
    if (!record) return;
    brokers.delete(id);
    record.destroyed = true;
    try {
      if (record.view && record.view.webContents && !record.view.webContents.isDestroyed()) {
        record.view.webContents.close();
      }
    } catch (e) {}
  }

  function ensureBroker(id, version) {
    if (!EXTENSION_ID_PATTERN.test(String(id || ''))) return Promise.resolve(null);
    const existing = brokers.get(id);
    if (existing && !existing.destroyed && existing.version === (version || '')) {
      return existing.ready.then((ok) => (ok && !existing.destroyed ? existing : null));
    }
    if (existing) destroyBroker(id);

    let view;
    try {
      view = new WebContentsView({
        webPreferences: {
          preload: brokerPreload,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false
        }
      });
      if (typeof view.setBounds === 'function') {
        view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
      }
    } catch (e) {
      return Promise.resolve(null);
    }

    const record = { id, version: version || '', view, destroyed: false, ready: null };
    record.ready = new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (ok, initial) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (ok && !record.destroyed && initial !== undefined) {
          handleBrokerReport(id, initial);
        }
        resolve(Boolean(ok && !record.destroyed));
      };
      timer = setTimeout(() => finish(false), BROKER_READY_TIMEOUT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        const wc = view.webContents;
        wc.loadURL('chrome-extension://' + id + '/manifest.json').then(() => {
          if (record.destroyed) return null;
          return wc.executeJavaScript(BROKER_SCRIPT, true)
            .then((initial) => finish(true, initial), () => finish(false));
        }).catch(() => finish(false));
      } catch (e) {
        finish(false);
      }
    });
    brokers.set(id, record);

    try {
      const wc = view.webContents;
      if (wc && typeof wc.on === 'function') {
        const onGone = () => {
          if (record.destroyed) return;
          record.destroyed = true;
          brokers.delete(id);
          if (hasProxyPermission(id)) {
            const retry = setTimeout(() => {
              if (hasProxyPermission(id)) ensureBroker(id, record.version);
            }, 1500);
            if (retry && typeof retry.unref === 'function') retry.unref();
          }
        };
        wc.on('render-process-gone', onGone);
        wc.on('destroyed', onGone);
      }
    } catch (e) {}
    return record.ready.then((ok) => (ok && !record.destroyed ? record : null));
  }

  function applyConfigToSessions(config) {
    let sessions = [];
    try {
      sessions = typeof getSessions === 'function' ? (getSessions() || []) : [];
    } catch (e) {
      sessions = [];
    }
    for (const targetSession of sessions) {
      if (!targetSession || typeof targetSession.setProxy !== 'function') continue;
      try {
        const pending = targetSession.setProxy(config);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (e) {}
    }
  }

  function pickActiveRecord() {
    let winner = null;
    for (const [id, record] of records) {
      if (!record || !record.electron) continue;
      if (!winner || record.updatedAt >= winner.record.updatedAt) {
        winner = { id, record };
      }
    }
    return winner;
  }

  function recompute() {
    const winner = pickActiveRecord();
    const nextActiveId = winner ? winner.id : null;
    const nextConfig = winner ? winner.record.electron : defaultConfig();
    if (nextActiveId !== activeExtensionId) loginAttempts.clear();
    activeExtensionId = nextActiveId;
    currentConfig = nextConfig;
    const nextKey = proxyConfigKey(nextConfig);
    if (nextKey === appliedKey) return;
    appliedKey = nextKey;
    applyConfigToSessions(nextConfig);
  }

  function handleBrokerReport(id, raw) {
    if (!EXTENSION_ID_PATTERN.test(String(id || '')) || !hasProxyPermission(id)) return false;
    const safeRaw = raw && typeof raw === 'object'
      ? {
          value: raw.value && typeof raw.value === 'object' ? raw.value : null,
          updatedAt: Number(raw.updatedAt) || 0
        }
      : null;
    const rawJson = JSON.stringify(safeRaw);
    const current = records.get(id);
    if (current && current.rawJson === rawJson) return false;
    const recordRaw = raw && typeof raw === 'object' ? raw : null;
    const normalized = recordRaw && recordRaw.value && typeof recordRaw.value === 'object'
      ? normalizeChromeProxyConfig(recordRaw.value)
      : null;
    const electron = normalized ? toElectronProxyConfig(normalized) : null;
    const updatedAt = recordRaw && Number(recordRaw.updatedAt) > 0
      ? Number(recordRaw.updatedAt)
      : Date.now();
    records.set(id, {
      rawJson,
      config: normalized,
      electron,
      updatedAt
    });
    recompute();
    return true;
  }

  function finishAuth(requestId, response) {
    const pending = pendingAuth.get(requestId);
    if (!pending) return;
    pendingAuth.delete(requestId);
    if (pending.timer) clearTimeout(pending.timer);
    try { pending.resolve(response); } catch (e) {}
  }

  async function requestProxyAuthentication(details) {
    const extensionId = activeExtensionId;
    if (!extensionId || !canHandleAuth(extensionId)) return null;
    let broker = brokers.get(extensionId);
    if (!broker || broker.destroyed) {
      const descriptor = listInstalled().find((entry) => entry && entry.id === extensionId);
      broker = await ensureBroker(extensionId, descriptor ? descriptor.version || '' : '');
    } else {
      try { await broker.ready; } catch (e) {}
    }
    if (!broker || broker.destroyed) return null;
    const wc = broker.view && broker.view.webContents;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return null;
    const requestId = 'napture-auth-' + (++requestSeq) + '-' + Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => finishAuth(requestId, null), AUTH_TIMEOUT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      pendingAuth.set(requestId, { extensionId, resolve, timer });
      try {
        wc.send('extensions:proxy-auth-request', { id: requestId, details });
      } catch (e) {
        finishAuth(requestId, null);
      }
    });
  }

  function installIpc() {
    if (ipcInstalled || !ipcMain || typeof ipcMain.on !== 'function') return;
    ipcInstalled = true;
    ipcMain.on('extensions:broker-proxy-settings', (event, raw) => {
      const broker = brokerForSender(event && event.sender);
      if (!broker || broker.destroyed) return;
      handleBrokerReport(broker.id, raw);
    });
    ipcMain.on('extensions:proxy-auth-response', (event, payload) => {
      const broker = brokerForSender(event && event.sender);
      if (!broker || !payload || typeof payload !== 'object') return;
      const pending = pendingAuth.get(payload.requestId);
      if (!pending || pending.extensionId !== broker.id) return;
      finishAuth(payload.requestId, sanitizeAuthResponse(payload.response));
    });
  }

  function installLoginHandler() {
    if (loginInstalled || !app || typeof app.on !== 'function') return;
    loginInstalled = true;
    app.on('login', (event, webContents, details, authInfo, callback) => {
      if (!authInfo || authInfo.isProxy !== true) return;
      const extensionId = activeExtensionId;
      if (!extensionId || !canHandleAuth(extensionId)) return;
      const now = Date.now();
      for (const [entryKey, entry] of loginAttempts) {
        if (entry.expires <= now) loginAttempts.delete(entryKey);
      }
      const key = (webContents && webContents.id) + '|' +
        ((details && details.url) || '') + '|' +
        (authInfo.host || '') + ':' + (authInfo.port || '');
      const attempt = loginAttempts.get(key) || {
        count: 0,
        requestId: 'napture-req-' + (++requestSeq) + '-' + now,
        expires: now + LOGIN_ATTEMPT_WINDOW_MS
      };
      attempt.count += 1;
      loginAttempts.set(key, attempt);
      if (attempt.count > MAX_LOGIN_ATTEMPTS) {
        loginAttempts.delete(key);
        try { callback(); } catch (e) {}
        return;
      }
      try {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
      } catch (e) {}
      const requestDetails = {
        requestId: attempt.requestId,
        url: String((details && details.url) || ''),
        method: String((details && details.method) || 'GET'),
        isProxy: true,
        scheme: String(authInfo.scheme || 'basic'),
        realm: typeof authInfo.realm === 'string' ? authInfo.realm : undefined,
        challenger: {
          host: String(authInfo.host || ''),
          port: Number(authInfo.port) || 0
        },
        timeStamp: now,
        tabId: -1,
        frameId: -1,
        parentFrameId: -1,
        resourceType: 'mainFrame'
      };
      requestProxyAuthentication(requestDetails).then((response) => {
        if (!response || response.cancel === true) {
          loginAttempts.delete(key);
          try { callback(); } catch (e) {}
          return;
        }
        const credentials = response.authCredentials;
        if (credentials &&
            typeof credentials.username === 'string' &&
            typeof credentials.password === 'string') {
          try { callback(credentials.username, credentials.password); } catch (e) {}
          return;
        }
        try { callback(); } catch (e) {}
      }).catch(() => {
        try { callback(); } catch (e) {}
      });
    });
  }

  async function syncExtensions() {
    const valid = new Map();
    for (const ext of listInstalled()) {
      if (!ext || !EXTENSION_ID_PATTERN.test(String(ext.id || ''))) continue;
      if (!hasProxyPermission(ext.id)) continue;
      valid.set(ext.id, ext);
    }
    for (const id of Array.from(brokers.keys())) {
      if (!valid.has(id)) destroyBroker(id);
    }
    let recordsChanged = false;
    for (const id of Array.from(records.keys())) {
      if (!valid.has(id)) {
        records.delete(id);
        recordsChanged = true;
      }
    }
    if (recordsChanged) recompute();
    const waits = [];
    for (const [id, ext] of valid) {
      ensureBroker(id, ext.version || '');
      const broker = brokers.get(id);
      if (broker) waits.push(broker.ready);
    }
    if (waits.length) {
      let timer = null;
      await Promise.race([
        Promise.all(waits.map((pending) => Promise.resolve(pending).catch(() => false))),
        new Promise((resolve) => { timer = setTimeout(resolve, START_WAIT_MS); })
      ]);
      if (timer) clearTimeout(timer);
    }
    return true;
  }

  function start() {
    installIpc();
    installLoginHandler();
    return syncExtensions();
  }

  function applyActiveProxyToSession(targetSession) {
    if (!targetSession || typeof targetSession.setProxy !== 'function') return false;
    if (!currentConfig) return false;
    if (!pickActiveRecord()) return false;
    try {
      const pending = targetSession.setProxy(currentConfig);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      return true;
    } catch (e) {
      return false;
    }
  }

  return {
    start,
    syncExtensions,
    handleBrokerReport,
    requestProxyAuthentication,
    applyActiveProxyToSession,
    getActiveExtensionId: () => activeExtensionId,
    getCurrentConfig: () => currentConfig,
    getPendingAuthCount: () => pendingAuth.size,
    destroy: () => {
      for (const id of Array.from(brokers.keys())) destroyBroker(id);
      records.clear();
      for (const pending of pendingAuth.values()) {
        if (pending.timer) clearTimeout(pending.timer);
        try { pending.resolve(null); } catch (e) {}
      }
      pendingAuth.clear();
      loginAttempts.clear();
    }
  };
}

module.exports = {
  createExtensionProxyController,
  BROKER_SCRIPT,
  PROXY_STORAGE_KEY,
  BROKER_READY_TIMEOUT_MS,
  AUTH_TIMEOUT_MS,
  MAX_LOGIN_ATTEMPTS
};
