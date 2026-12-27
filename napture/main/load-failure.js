'use strict';

// Shows Napture's own system pages after a browsing surface fails to load a
// web page: the offline error screen and the NetWatch warning. Tabs, side
// pages, glance panels and popup windows all show the same Napture screen
// instead of Chromium's bare error page or a blank panel.

const {
  buildErrorPageUrl,
  isCertificateErrorCode,
  parseErrorPageUrl
} = require('./error-pages');
const {
  buildNetWatchPageUrl,
  parseNetWatchPageUrl
} = require('../netwatch');

const DEDUPE_WINDOW_MS = 100;

function isIgnoredFailure(errorCode, validatedURL, isMainFrame, isWarmingUp) {
  if (Number(errorCode) === -3) return true; // ERR_ABORTED
  if (isMainFrame === false) return true;
  if (isWarmingUp === true) return true;
  if (isWarmingUp && typeof isWarmingUp === 'object') {
    if (isWarmingUp._isWarmingUp || isWarmingUp.warming) return true;
    try {
      if (typeof isWarmingUp.isDestroyed === 'function' && isWarmingUp.isDestroyed()) return true;
    } catch (e) {
      return true;
    }
  }
  const url = typeof validatedURL === 'string' ? validatedURL.trim() : '';
  if (!url) return true;
  if (url.toLowerCase() === 'about:blank') return true;
  // A failure while loading a system page must not loop into another one.
  if (parseErrorPageUrl(url) || parseNetWatchPageUrl(url)) return true;
  return false;
}

function recordCertificateFailure(certificateExceptions, contentsOrId, validatedURL) {
  if (!certificateExceptions || typeof certificateExceptions.recordFailure !== 'function') return false;
  try {
    const webContentsId = typeof contentsOrId === 'number'
      ? contentsOrId
      : (contentsOrId && typeof contentsOrId.id === 'number' ? contentsOrId.id : null);
    if (webContentsId === null || typeof validatedURL !== 'string' || !validatedURL) return false;
    return !!certificateExceptions.recordFailure(webContentsId, validatedURL);
  } catch (e) {
    return false;
  }
}

function attachLoadFailureHandler(contents, options = {}) {
  if (!contents || typeof contents.on !== 'function') return null;
  const opts = options && typeof options === 'object' ? options : {};
  const schedule = typeof opts.schedule === 'function'
    ? opts.schedule
    : (typeof opts.defer === 'function' ? opts.defer : (fn) => setImmediate(fn));
  const clock = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let lastKey = '';
  let lastAt = 0;

  const loadSystemPage = (url) => {
    if (!url) return;
    schedule(() => {
      try {
        if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
        if (typeof opts.isClosed === 'function' && opts.isClosed()) return;
        const pending = contents.loadURL(url);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (e) {}
    });
  };

  const handler = (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    const warming = typeof opts.isWarmingUp === 'function' ? !!opts.isWarmingUp() : false;
    if (isIgnoredFailure(errorCode, validatedURL, isMainFrame, warming ? true : contents)) return false;
    if (typeof opts.isClosed === 'function' && opts.isClosed()) return false;

    // Electron can report the same failed load through both did-fail-provisional-load
    // and did-fail-load. Show the system page once for that failure.
    const now = clock();
    const key = `${validatedURL}|${errorCode}`;
    if (key === lastKey && now - lastAt < DEDUPE_WINDOW_MS) return false;
    lastKey = key;
    lastAt = now;

    let netwatchBlock = null;
    if (typeof opts.consumeBlockedLoad === 'function') {
      try { netwatchBlock = opts.consumeBlockedLoad(contents.id, validatedURL); } catch (e) { netwatchBlock = null; }
    }
    if (netwatchBlock) {
      if (netwatchBlock.first !== false) {
        loadSystemPage(buildNetWatchPageUrl(validatedURL, netwatchBlock.decision || {}));
      }
      return true;
    }

    if (isCertificateErrorCode(errorCode, errorDescription || '') &&
        typeof opts.recordCertificateFailure === 'function') {
      try { opts.recordCertificateFailure(contents.id, validatedURL); } catch (e) {}
    }

    loadSystemPage(buildErrorPageUrl(validatedURL, errorCode, errorDescription || ''));
    return true;
  };

  // A new navigation is a new failure to show. This lets Retry show the error
  // page again even when it fails again quickly.
  contents.on('did-start-navigation', (event, url, isInPlace, isMainFrame) => {
    if (isMainFrame === false || isInPlace) return;
    lastKey = '';
    lastAt = 0;
  });
  contents.on('did-fail-load', handler);
  contents.on('did-fail-provisional-load', handler);
  return handler;
}

module.exports = {
  isIgnoredFailure,
  recordCertificateFailure,
  attachLoadFailureHandler,
  DEDUPE_WINDOW_MS
};
