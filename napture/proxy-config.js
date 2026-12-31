'use strict';

// Translate Chrome's chrome.proxy settings into the options Electron's
// session.setProxy() accepts.
//
// Electron 46 ships chrome.proxy as a shell: proxy.settings.get/set/clear log
// "Unknown Extension API" and call back with "Access to extension API denied",
// so VPN extensions such as Proton VPN cannot apply their proxy. Napture keeps
// the setting in the extension's own storage (see extension-api-shim.js) and
// the main process applies it here. Everything in this module is pure so the
// shim contract and the main process share the same rules and can be tested
// without Electron.

const PROXY_STORAGE_KEY = '__napture_proxy_settings_v1';

const MAX_BYPASS_RULES = 2000;
const MAX_BYPASS_RULE_LENGTH = 512;
const MAX_PAC_SCRIPT_LENGTH = 1024 * 1024;
const MAX_PAC_URL_LENGTH = 4096;
const MAX_CREDENTIAL_LENGTH = 4096;

const PROXY_SCHEMES = new Set(['http', 'https', 'socks4', 'socks5']);
const PROXY_MODES = new Set(['fixed_servers', 'pac_script', 'system', 'direct', 'auto_detect']);

function toPort(value) {
  let port = value;
  if (typeof port === 'string') {
    if (!/^\d+$/.test(port.trim())) return null;
    port = Number(port.trim());
  }
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

function normalizeProxyServer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const scheme = String(raw.scheme || 'http').trim().toLowerCase();
  if (!PROXY_SCHEMES.has(scheme)) return null;
  let host = typeof raw.host === 'string' ? raw.host.trim() : '';
  if (!host || host.length > 255) return null;
  // Keep the host out of proxy rule syntax: no whitespace, separators or
  // credentials can be injected into a rule string.
  if (/[\s/\\;,=@]/.test(host)) return null;
  if (host.includes(':') && !host.startsWith('[')) host = '[' + host + ']';
  const port = toPort(raw.port);
  if (!port) return null;
  return { scheme, host, port };
}

function normalizeBypassList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > MAX_BYPASS_RULE_LENGTH) continue;
    if (/[\r\n\0]/.test(trimmed)) continue;
    if (out.indexOf(trimmed) === -1) out.push(trimmed);
    if (out.length >= MAX_BYPASS_RULES) break;
  }
  return out;
}

function normalizeFixedRules(rules) {
  if (!rules || typeof rules !== 'object') return null;
  const out = {};
  for (const key of ['singleProxy', 'proxyForHttp', 'proxyForHttps', 'proxyForFtp', 'fallbackProxy']) {
    if (rules[key] === undefined) continue;
    const server = normalizeProxyServer(rules[key]);
    if (server) out[key] = server;
  }
  const bypassList = normalizeBypassList(rules.bypassList);
  if (bypassList.length) out.bypassList = bypassList;
  if (!out.singleProxy && !out.proxyForHttp && !out.proxyForHttps && !out.proxyForFtp && !out.fallbackProxy) {
    return null;
  }
  return out;
}

function normalizePacScript(pacScript) {
  if (!pacScript || typeof pacScript !== 'object') return null;
  if (typeof pacScript.data === 'string' && pacScript.data.trim()) {
    if (pacScript.data.length > MAX_PAC_SCRIPT_LENGTH) return null;
    return { data: pacScript.data };
  }
  if (typeof pacScript.url === 'string' && /^(https?|data):/i.test(pacScript.url.trim())) {
    const url = pacScript.url.trim();
    if (!url || url.length > MAX_PAC_URL_LENGTH || /[\r\n\0]/.test(url)) return null;
    return { url };
  }
  return null;
}

/** Normalises one chrome.proxy ProxyConfig value, or returns null. */
function normalizeChromeProxyConfig(value) {
  if (!value || typeof value !== 'object') return null;
  const mode = typeof value.mode === 'string' ? value.mode.trim() : '';
  if (!PROXY_MODES.has(mode)) return null;
  if (mode === 'fixed_servers') {
    const rules = normalizeFixedRules(value.rules);
    if (!rules) return null;
    return { mode, rules };
  }
  if (mode === 'pac_script') {
    const pacScript = normalizePacScript(value.pacScript);
    if (!pacScript) return null;
    return { mode, pacScript };
  }
  return { mode };
}

function formatProxyServer(server) {
  return server.scheme + '://' + server.host + ':' + server.port;
}

function buildProxyRules(rules) {
  if (rules.singleProxy) return formatProxyServer(rules.singleProxy);
  if (rules.fallbackProxy && !rules.proxyForHttp && !rules.proxyForHttps && !rules.proxyForFtp) {
    return formatProxyServer(rules.fallbackProxy);
  }
  const parts = [];
  const add = (scheme, server) => {
    if (server) parts.push(scheme + '=' + server.host + ':' + server.port);
  };
  add('http', rules.proxyForHttp);
  add('https', rules.proxyForHttps);
  add('ftp', rules.proxyForFtp);
  if (rules.fallbackProxy) parts.push(formatProxyServer(rules.fallbackProxy));
  return parts.join(';');
}

/**
 * Converts a normalised Chrome proxy config into Electron session.setProxy()
 * options. PAC script text becomes a data URL because Chromium only accepts a
 * URL there.
 */
function toElectronProxyConfig(normalized) {
  if (!normalized || typeof normalized !== 'object') return null;
  if (normalized.mode === 'fixed_servers') {
    const rules = normalized.rules || {};
    const proxyRules = buildProxyRules(rules);
    if (!proxyRules) return null;
    const config = { mode: 'fixed_servers', proxyRules };
    if (Array.isArray(rules.bypassList) && rules.bypassList.length) {
      config.proxyBypassRules = rules.bypassList.join(',');
    }
    return config;
  }
  if (normalized.mode === 'pac_script') {
    const pac = normalized.pacScript || {};
    let pacScript = '';
    if (typeof pac.data === 'string' && pac.data) {
      pacScript = 'data:application/x-ns-proxy-autoconfig;base64,' +
        Buffer.from(pac.data, 'utf8').toString('base64');
    } else if (typeof pac.url === 'string' && pac.url) {
      pacScript = pac.url;
    }
    if (!pacScript) return null;
    return { mode: 'pac_script', pacScript };
  }
  if (normalized.mode === 'system') return { mode: 'system' };
  if (normalized.mode === 'direct') return { mode: 'direct' };
  if (normalized.mode === 'auto_detect') return { mode: 'auto_detect' };
  return null;
}

/** Stable identity for an Electron proxy config, used to skip duplicate calls. */
function proxyConfigKey(config) {
  if (!config || typeof config !== 'object') return 'null';
  return JSON.stringify({
    mode: config.mode || '',
    proxyRules: config.proxyRules || '',
    proxyBypassRules: config.proxyBypassRules || '',
    pacScript: config.pacScript || ''
  });
}

/** Reads the record the shim stores under PROXY_STORAGE_KEY. */
function readStoredProxyRecord(raw) {
  if (!raw || typeof raw !== 'object') return { value: null, updatedAt: 0 };
  const updatedAt = Number(raw.updatedAt);
  const value = raw.value && typeof raw.value === 'object'
    ? normalizeChromeProxyConfig(raw.value)
    : null;
  return {
    value,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0
  };
}

/** Keeps only the response fields chrome.webRequest.onAuthRequired defines. */
function sanitizeAuthResponse(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.cancel === true) return { cancel: true };
  const credentials = raw.authCredentials;
  if (credentials && typeof credentials === 'object' &&
      typeof credentials.username === 'string' &&
      typeof credentials.password === 'string') {
    return {
      authCredentials: {
        username: credentials.username.slice(0, MAX_CREDENTIAL_LENGTH),
        password: credentials.password.slice(0, MAX_CREDENTIAL_LENGTH)
      }
    };
  }
  return {};
}

module.exports = {
  PROXY_STORAGE_KEY,
  MAX_BYPASS_RULES,
  MAX_BYPASS_RULE_LENGTH,
  MAX_PAC_SCRIPT_LENGTH,
  MAX_PAC_URL_LENGTH,
  normalizeProxyServer,
  normalizeBypassList,
  normalizeFixedRules,
  normalizePacScript,
  normalizeChromeProxyConfig,
  toElectronProxyConfig,
  proxyConfigKey,
  readStoredProxyRecord,
  sanitizeAuthResponse
};
