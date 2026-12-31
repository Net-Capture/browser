'use strict';

// Tear down a WebContents so its renderer process actually goes away.
//
// Electron 46 still exposes `webContents.destroy()`, but it is a silent no-op:
// it neither emits 'destroyed' nor ends the renderer process. Every closed,
// slept or pooled tab therefore kept a live renderer behind forever, which
// made the process count grow without bound and made the tab sleeper's swap
// look like it worked while the old processes stayed alive.
//
// `close()` is the supported API. With no `waitForBeforeUnload` option it
// destroys the WebContents immediately, without giving the page a chance to
// block the teardown. Keep `destroy()` only as a fallback for test doubles and
// older runtimes that do not provide `close()`.
function closeWebContents(webContents) {
  if (!webContents) return false;
  if (typeof webContents.isDestroyed === 'function') {
    try {
      if (webContents.isDestroyed()) return false;
    } catch (e) {}
  }
  try {
    if (typeof webContents.close === 'function') {
      webContents.close();
      return true;
    }
  } catch (e) {
    // Fall through to the legacy method below.
  }
  try {
    if (typeof webContents.destroy === 'function') {
      webContents.destroy();
      return true;
    }
  } catch (e) {}
  return false;
}

module.exports = { closeWebContents };
