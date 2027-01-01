'use strict';

// Shared DevTools panel helpers. DevTools is shown in the side pane, not in
// its own window, so both the page-action menu and the side page use this
// module to pick the Elements, Console or Network panel.

function normalizeDevToolsPanel(panel) {
  return panel === 'console' || panel === 'network' ? panel : 'elements';
}

// DevTools opens on the last panel the user viewed. The developer link bar
// asks for Elements, Console or Network explicitly, so try to switch the open
// DevTools frontend to that panel. If the internal frontend hook is not
// available, DevTools still shows and the user picks the panel.
function selectDevToolsPanel(contents, panel) {
  if (!contents || !panel) return;
  let devTools = null;
  try { devTools = contents.devToolsWebContents; } catch (e) { devTools = null; }
  if (!devTools || (typeof devTools.isDestroyed === 'function' && devTools.isDestroyed())) return;
  if (typeof devTools.executeJavaScript !== 'function') return;
  const script = '(function () { try { var name = ' + JSON.stringify(panel) + '; ' +
    'if (window.UI && UI.inspectorView && typeof UI.inspectorView.showPanel === "function") { UI.inspectorView.showPanel(name); return true; } ' +
    'if (window.DevToolsAPI && typeof DevToolsAPI.showPanel === "function") { DevToolsAPI.showPanel(name); return true; } ' +
    '} catch (e) {} return false; })()';
  try {
    const pending = devTools.executeJavaScript(script);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (e) {}
}

module.exports = { normalizeDevToolsPanel, selectDevToolsPanel };
