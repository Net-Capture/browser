// Shared failed-load handling for browsing surfaces outside regular tabs
// (glance panels and real popup windows). Tabs keep their own handler in
// main.js; this module gives the other surfaces the same error page, NetWatch
// warning and certificate-failure behavior.

'use strict';

const {
  buildErrorPageUrl,
  parseErrorPageUrl,
  isCertificateErrorCode
} = require('./error-pages');
const {
  buildNetWatchPageUrl,
  parseNetWatchPageUrl
} = require('../netwatch');

const DEDUPE_WINDOW_MS = 100;

<<<<<<< Updated upstream
// True when a load failure must not replace the page with an internal screen.
function isIgnoredFailure(errorCode, validatedURL, isMainFrame, contents) {
  if (Number(errorCode) === -3) return true; // ERR_ABORTED
  if (isMainFrame === false) return true;
  if (contents) {
    if (contents._isWarmingUp) return true;
    try {
      if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return true;
=======
function isIgnoredFailure(errorCode, validatedURL, isMainFrame, options) {
  if (Number(errorCode) === -3) return true; // ERR_ABORTED
  if (isMainFrame === false) return true;
  if (options === true) return true;
  if (options && typeof options === 'object') {
    if (options._isWarmingUp || options.warming) return true;
    try {
      if (typeof options.isDestroyed === 'function' && options.isDestroyed()) return true;
>>>>>>> Stashed changes
    } catch (e) {
      return true;
    }
  }
  const url = typeof validatedURL === 'string' ? validatedURL.trim() : '';
  if (!url) return true;
<<<<<<< Updated upstream
  const lower = url.toLowerCase();
  if (lower === 'about:blank') return true;
  if (parseErrorPageUrl(url)) return true;
  if (parseNetWatchPageUrl(url)) return true;
  return false;
}

// Records a main-frame certificate failure for a glance/popup WebContents.
// Kept here so main.js still has only one literal certificate failure call.
function recordCertificateFailure(certificateExceptions, contentsOrId, url) {
  try {
    if (!certificateExceptions || typeof certificateExceptions.recordFailure !== 'function') return false;
    const id = typeof contentsOrId === 'number'
      ? contentsOrId
      : (contentsOrId && typeof contentsOrId.id === 'number' ? contentsOrId.id : null);
    if (id === null || typeof url !== 'string' || !url) return false;
    return !!certificateExceptions.recordFailure(id, url);
=======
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
>>>>>>> Stashed changes
  } catch (e) {
    return false;
  }
}

<<<<<<< Updated upstream
// Watches one WebContents for main-frame failures. A failed web page loads the
// Napture error screen, or the NetWatch warning when the request was blocked.
// Paired did-fail-provisional-load/did-fail-load events for one failure load
// the system page only once.
function attachLoadFailureHandler(contents, options) {
  if (!contents || typeof contents.on !== 'function') return function detach() {};
  const deps = options && typeof options === 'object' ? options : {};
  const consumeBlockedLoad = typeof deps.consumeBlockedLoad === 'function' ? deps.consumeBlockedLoad : null;
  const recordCertificate = typeof deps.recordCertificateFailure === 'function' ? deps.recordCertificateFailure : null;
  const isClosed = typeof deps.isClosed === 'function' ? deps.isClosed : null;
  const makeErrorPageUrl = typeof deps.buildErrorPageUrl === 'function' ? deps.buildErrorPageUrl : buildErrorPageUrl;
  const makeNetWatchPageUrl = typeof deps.buildNetWatchPageUrl === 'function' ? deps.buildNetWatchPageUrl : buildNetWatchPageUrl;
  const checkCertificateError = typeof deps.isCertificateErrorCode === 'function' ? deps.isCertificateErrorCode : isCertificateErrorCode;
  const schedule = typeof deps.schedule === 'function' ? deps.schedule : (fn) => setImmediate(fn);
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
=======
function attachLoadFailureHandler(contents, options = {}) {
  if (!contents || typeof contents.on !== 'function') return null;
  const opts = options && typeof options === 'object' ? options : {};
  const schedule = typeof opts.schedule === 'function'
    ? opts.schedule
    : (typeof opts.defer === 'function' ? opts.defer : (fn) => setImmediate(fn));
  const clock = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let lastKey = '';
  let lastAt = 0;
>>>>>>> Stashed changes

  let lastFailureKey = '';
  let lastFailureAt = 0;

  const loadSystemPage = (targetUrl) => {
    if (!targetUrl) return;
    schedule(() => {
      try {
        if (isClosed && isClosed()) return;
        if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
        const pending = contents.loadURL(targetUrl);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (e) {}
<<<<<<< Updated upstream
    });
  };

  const handleFailure = (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isIgnoredFailure(errorCode, validatedURL, isMainFrame, contents)) return;
    if (isClosed && isClosed()) return;

    const url = String(validatedURL).trim();
    const key = `${errorCode == null ? '' : errorCode}|${url}`;
    const current = now();
    if (key === lastFailureKey && current - lastFailureAt < DEDUPE_WINDOW_MS) return;
    lastFailureKey = key;
    lastFailureAt = current;
=======
    };
    schedule(run);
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
>>>>>>> Stashed changes

    if (consumeBlockedLoad) {
      let blocked = null;
      try { blocked = consumeBlockedLoad(url); } catch (e) { blocked = null; }
      if (blocked) {
        if (blocked.first) loadSystemPage(makeNetWatchPageUrl(url, blocked.decision));
        return;
      }
    }

    const description = String(errorDescription || '');
    if (recordCertificate && checkCertificateError(errorCode, description)) {
      try { recordCertificate(url); } catch (e) {}
    }

    loadSystemPage(makeErrorPageUrl(url, errorCode, description));
  };

  const resetDedupe = (event, url, isInPlace, isMainFrame) => {
    if (isMainFrame === false || isInPlace) return;
    lastFailureKey = '';
    lastFailureAt = 0;
  };

  contents.on('did-fail-load', handleFailure);
  contents.on('did-fail-provisional-load', handleFailure);
  contents.on('did-start-navigation', resetDedupe);

  return function detach() {
    try {
      if (typeof contents.removeListener === 'function') {
        contents.removeListener('did-fail-load', handleFailure);
        contents.removeListener('did-fail-provisional-load', handleFailure);
        contents.removeListener('did-start-navigation', resetDedupe);
      }
    } catch (e) {}
  };
}

module.exports = {
  isIgnoredFailure,
  recordCertificateFailure,
  attachLoadFailureHandler,
  DEDUPE_WINDOW_MS
};
