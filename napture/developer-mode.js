// Developer Mode.
//
// Mirrors Zen's developer toolbar: local development addresses (localhost,
// 127.0.0.1, 0.0.0.0 and ::1) turn the link bar into the striped developer
// toolbar by default. Any site can opt in or out through the lock-badge menu;
// those per-host choices live in the `developerModeSites` setting.
//
// Loads as CommonJS in Node and as a browser script
// (`window.NaptureDeveloperMode`).

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.NaptureDeveloperMode = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LOCAL_DEV_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '::1'];
  const PROTECTED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function normalizeHost(host) {
    return String(host == null ? '' : host)
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
  }

  function parseHttpUrl(url) {
    try {
      const parsed = new URL(String(url || ''));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  /** Extract the lower-case hostname from an http(s) URL, or ''. */
  function hostFromUrl(url) {
    const parsed = parseHttpUrl(url);
    if (!parsed) return '';
    return normalizeHost(parsed.hostname);
  }

  function isLocalDevelopmentHost(host) {
    return LOCAL_DEV_HOSTS.indexOf(normalizeHost(host)) !== -1;
  }

  function isLocalDevelopmentUrl(url) {
    const parsed = parseHttpUrl(url);
    if (!parsed) return false;
    return isLocalDevelopmentHost(parsed.hostname);
  }

  /**
   * Clamp stored per-site choices to a plain `{ host: boolean }` map.
   * Accepts the JSON string form older settings rows may hold.
   */
  function normalizeSitePrefs(value) {
    let source = value;
    if (typeof source === 'string') {
      try {
        source = JSON.parse(source);
      } catch (e) {
        source = null;
      }
    }
    const prefs = {};
    if (!source || typeof source !== 'object' || Array.isArray(source)) return prefs;
    Object.keys(source).forEach((key) => {
      if (PROTECTED_KEYS.has(key)) return;
      const host = normalizeHost(key);
      if (!host) return;
      prefs[host] = source[key] === true;
    });
    return prefs;
  }

  /**
   * Whether a page shows the developer link bar. A saved per-site choice
   * always wins; without one, local development hosts turn it on.
   */
  function isDeveloperModeEnabled(url, sites) {
    const host = hostFromUrl(url);
    if (!host) return false;
    const prefs = normalizeSitePrefs(sites);
    if (Object.prototype.hasOwnProperty.call(prefs, host)) return prefs[host] === true;
    return isLocalDevelopmentHost(host);
  }

  /**
   * Return a new per-site map with the developer bar turned on or off for the
   * URL's host. Choices that match the default (on for local hosts, off for
   * every other host) are dropped so the map only holds real overrides.
   */
  function setDeveloperModeForSite(sites, url, enabled) {
    const prefs = normalizeSitePrefs(sites);
    const host = hostFromUrl(url);
    if (!host) return prefs;
    const next = enabled === true;
    if (next === isLocalDevelopmentHost(host)) delete prefs[host];
    else prefs[host] = next;
    return prefs;
  }

  // The shortcuts the developer link bar offers, in display order.
  const TOOLBAR_BUTTONS = [
    { action: 'copy', labelKey: 'copy_page_address' },
    { action: 'reload', labelKey: 'reload_page' },
    { action: 'source', labelKey: 'view_page_source_title' },
    { action: 'console', labelKey: 'dev_console' },
    { action: 'network', labelKey: 'dev_network' },
    { action: 'inspect', labelKey: 'inspect_element' }
  ];

  function getToolbarButtons() {
    return TOOLBAR_BUTTONS.map((button) => ({ ...button }));
  }

  return {
    LOCAL_DEV_HOSTS,
    TOOLBAR_BUTTONS,
    normalizeHost,
    hostFromUrl,
    isLocalDevelopmentHost,
    isLocalDevelopmentUrl,
    normalizeSitePrefs,
    isDeveloperModeEnabled,
    setDeveloperModeForSite,
    getToolbarButtons
  };
});
