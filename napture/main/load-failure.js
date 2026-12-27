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

function isIgnoredFailure(errorCode, validatedURL, isMainFrame, isWarmingUp) {
  if (Number(errorCode) === -3) return true; // ERR_ABORTED
  if (isMainFrame === false) return true;
  if (isWarmingUp) return true;
  if (typeof validatedURL !== 'string' || !validatedURL) return true;
  if (validatedURL.startsWith('about:blank')) return true;
  // A failure while loading a system page must not loop into another one.
  if (parseErrorPageUrl(validatedURL) || parseNetWatchPageUrl(validatedURL)) return true;
  return false;
}

function recordCertificateFailure(certificateExceptions, webContentsId, validatedURL) {
  if (!certificateExceptions || typeof certificateExceptions.recordFailure !== 'function') return false;
  try {
    return certificateExceptions.recordFailure(webContentsId, validatedURL);
  } catch (e) {
    return false;
  }
}

function attachLoadFailureHandler(contents, options = {}) {
  if (!contents || typeof contents.on !== 'function') return null;
  const opts = options && typeof options === 'object' ? options : {};
  let lastKey = '';
  let lastAt = 0;

  const loadSystemPage = (url) => {
    if (!url) return;
    const run = () => {
      try {
        if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
        if (typeof opts.isClosed === 'function' && opts.isClosed()) return;
        const pending = contents.loadURL(url);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (e) {}
    };
    if (typeof opts.defer === 'function') opts.defer(run);
    else setImmediate(run);
  };

  const handler = (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    const warming = typeof opts.isWarmingUp === 'function' ? !!opts.isWarmingUp() : false;
    if (isIgnoredFailure(errorCode, validatedURL, isMainFrame, warming)) return false;

    // Electron can report the same failed load through both did-fail-provisional-load
    // and did-fail-load. Show the system page once for that failure.
    const now = Date.now();
    const key = `${validatedURL}|${errorCode}`;
    if (key === lastKey && now - lastAt < 100) return false;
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
  attachLoadFailureHandler
};
