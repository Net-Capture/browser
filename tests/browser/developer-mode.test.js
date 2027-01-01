/**
 * @jest-environment jsdom
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const developerMode = require(path.join(root, 'napture', 'developer-mode.js'));
const pageActions = require(path.join(root, 'napture', 'page-actions.js'));
require(path.join(root, 'napture', 'custom-background-rules.js'));
const {
  loadRendererFixture,
  setRendererSetting,
  sendTabContextMenuAction,
  sendShortcutAction
} = require('./helpers/renderer-fixture');
const { readMainSource } = require('./helpers/main-source');

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), 'utf8');
}

describe('developer mode model', () => {
  it('turns on automatically for local development hosts', () => {
    ['http://localhost:3000/app', 'https://127.0.0.1:8080/', 'http://0.0.0.0:8000/', 'http://[::1]:5173/'].forEach((url) => {
      expect(developerMode.isLocalDevelopmentUrl(url)).toBe(true);
      expect(developerMode.isDeveloperModeEnabled(url, {})).toBe(true);
    });
  });

  it('stays off for other sites and internal pages', () => {
    expect(developerMode.isLocalDevelopmentUrl('https://example.com')).toBe(false);
    expect(developerMode.isDeveloperModeEnabled('https://example.com', {})).toBe(false);
    expect(developerMode.isDeveloperModeEnabled('napture://settings', {})).toBe(false);
    expect(developerMode.isDeveloperModeEnabled('', {})).toBe(false);
  });

  it('stores per-site overrides as sparse host preferences', () => {
    let sites = developerMode.setDeveloperModeForSite({}, 'http://localhost:3000', false);
    expect(sites).toEqual({ localhost: false });
    expect(developerMode.isDeveloperModeEnabled('http://localhost:3000/other', sites)).toBe(false);

    sites = developerMode.setDeveloperModeForSite(sites, 'http://localhost:3000', true);
    expect(sites).toEqual({});

    sites = developerMode.setDeveloperModeForSite({}, 'https://example.com/page', true);
    expect(sites).toEqual({ 'example.com': true });
    expect(developerMode.isDeveloperModeEnabled('https://example.com/next', sites)).toBe(true);
    expect(developerMode.isDeveloperModeEnabled('https://sub.example.com/', sites)).toBe(false);

    sites = developerMode.setDeveloperModeForSite(sites, 'https://example.com', false);
    expect(sites).toEqual({});
  });

  it('ignores prototype-polluting keys in stored preferences', () => {
    const sites = developerMode.normalizeSitePrefs('{"__proto__":true,"constructor":true,"localhost":false}');
    expect(sites).toEqual({ localhost: false });
    expect({}.polluted).toBeUndefined();
  });
});

describe('developer mode link bar integration', () => {
  let renderer;

  beforeAll(async () => {
    jest.useFakeTimers();
    renderer = loadRendererFixture();
    await Promise.resolve();
    await Promise.resolve();
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    window.tabs = [];
    window.activeTabId = null;
    setRendererSetting('switchToExistingTab', false);
    setRendererSetting('developerModeSites', {});
    window.naptureAPI.createTab = jest.fn();
    window.naptureAPI.switchTab = jest.fn();
    window.naptureAPI.saveSetting = jest.fn();
  });

  it('marks the link bar for every local development host', () => {
    ['http://localhost:3000/', 'http://127.0.0.1:8080/', 'http://0.0.0.0:8000/'].forEach((url) => {
      renderer.createTab(url, true);
      const bar = document.getElementById('address-container');
      expect(bar.classList.contains('developer-mode')).toBe(true);
      expect(bar.getAttribute('data-developer-mode')).toBe('true');
      expect(document.body.classList.contains('developer-mode')).toBe(true);
      expect(document.getElementById('developer-toolbar').classList.contains('hidden')).toBe(false);
    });
  });

  it('removes the developer chrome when switching to another site', () => {
    renderer.createTab('http://localhost:3000/', true);
    renderer.createTab('https://example.com/', true);
    const bar = document.getElementById('address-container');
    expect(bar.classList.contains('developer-mode')).toBe(false);
    expect(bar.hasAttribute('data-developer-mode')).toBe(false);
    expect(document.body.classList.contains('developer-mode')).toBe(false);
    expect(document.getElementById('developer-toolbar').classList.contains('hidden')).toBe(true);
  });

  it('toggles developer mode per site from the lock-badge menu', () => {
    renderer.createTab('https://example.com/', true);
    const bar = document.getElementById('address-container');
    expect(bar.classList.contains('developer-mode')).toBe(false);

    sendTabContextMenuAction('page-actions-toggle-developer-mode');
    expect(bar.classList.contains('developer-mode')).toBe(true);
    let call = window.naptureAPI.saveSetting.mock.calls.find(([key]) => key === 'developerModeSites');
    expect(call).toBeTruthy();
    expect(call[1]).toEqual({ 'example.com': true });

    renderer.createTab('http://localhost:3000/', true);
    expect(bar.classList.contains('developer-mode')).toBe(true);
    sendTabContextMenuAction('page-actions-toggle-developer-mode');
    expect(bar.classList.contains('developer-mode')).toBe(false);
    const calls = window.naptureAPI.saveSetting.mock.calls.filter(([key]) => key === 'developerModeSites');
    expect(calls[calls.length - 1][1]).toEqual({ 'example.com': true, localhost: false });
  });

  it('toggles developer mode with the keyboard shortcut action', () => {
    renderer.createTab('http://localhost:3000/', true);
    sendShortcutAction('toggle-developer-mode');
    expect(document.getElementById('address-container').classList.contains('developer-mode')).toBe(false);
  });

  it('opens DevTools shortcuts in the side pane, not a window', () => {
    renderer.createTab('http://localhost:3000/', true);
    window.naptureAPI.openSidePage = jest.fn();
    window.naptureAPI.closeSidePage = jest.fn();
    window.naptureAPI.openActiveTabDevTools = jest.fn();
    window.naptureAPI.inspectActiveTab = jest.fn();
    window.naptureAPI.viewPageSource = jest.fn();
    window.naptureAPI.reload = jest.fn();

    document.getElementById('dev-btn-console').click();
    expect(window.naptureAPI.openSidePage).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'devtools',
      panel: 'console',
      tabId: expect.any(String)
    }));
    expect(window.naptureAPI.openActiveTabDevTools).not.toHaveBeenCalled();
    const sidePage = document.getElementById('side-page');
    expect(sidePage).not.toBeNull();
    expect(sidePage.classList.contains('side-page--devtools')).toBe(true);
    expect(sidePage.querySelector('#side-page-close')).not.toBeNull();

    document.getElementById('dev-btn-network').click();
    expect(window.naptureAPI.openSidePage).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'devtools',
      panel: 'network'
    }));
    document.getElementById('dev-btn-inspect').click();
    expect(window.naptureAPI.openSidePage).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'devtools',
      panel: 'elements'
    }));
    expect(window.naptureAPI.inspectActiveTab).not.toHaveBeenCalled();

    document.getElementById('dev-btn-source').click();
    expect(window.naptureAPI.viewPageSource).toHaveBeenCalledTimes(1);
    document.getElementById('dev-btn-reload').click();
    expect(window.naptureAPI.reload).toHaveBeenCalledTimes(1);

    document.getElementById('side-page-close').click();
    expect(window.naptureAPI.closeSidePage).toHaveBeenCalledTimes(1);
    expect(sidePage.classList.contains('hidden')).toBe(true);
  });

  it('reports developer mode state in the lock-badge menu', () => {
    const local = pageActions.buildSecurityMenu({ url: 'http://localhost:3000/', developerModeActive: true });
    let item = local.find((entry) => entry.action === 'page-actions-toggle-developer-mode');
    expect(item).toMatchObject({ label: 'Developer Mode', accelerator: 'On' });

    const remote = pageActions.buildSecurityMenu({ url: 'https://example.com/', developerModeActive: false });
    item = remote.find((entry) => entry.action === 'page-actions-toggle-developer-mode');
    expect(item).toMatchObject({ label: 'Developer Mode', accelerator: 'Off' });
  });
});

describe('developer mode wiring', () => {
  const html = read('napture/renderer/index.html');
  const css = read('napture/chrome/userChrome.css');
  const overlayHtml = read('napture/renderer/omnibar-popup.html');
  const overlayJs = read('napture/renderer/omnibar-popup.js');
  const preload = read('napture/preload.js');
  const main = readMainSource();

  it('ships the developer shortcut icons in the link bar markup', () => {
    const addressStart = html.indexOf('id="address-container"');
    const toolbarAt = html.indexOf('id="developer-toolbar"');
    const suggestAt = html.indexOf('id="address-suggestions"');
    expect(addressStart).toBeGreaterThan(-1);
    expect(toolbarAt).toBeGreaterThan(addressStart);
    expect(toolbarAt).toBeLessThan(suggestAt);
    ['copy', 'reload', 'source', 'console', 'network', 'inspect'].forEach((action) => {
      expect(html).toContain(`data-dev-action="${action}"`);
    });
    expect(html).toContain('<script src="../developer-mode.js"></script>');
  });

  it('paints the striped developer surface and folds its icons on narrow bars', () => {
    expect(css).toContain('#address-container.developer-mode');
    expect(css).toContain('repeating-linear-gradient(135deg');
    expect(css).toContain('.developer-toolbar');
    expect(css).toContain('.developer-toolbar-btn');
    expect(css).toContain('@container linkbar');
    expect(overlayHtml).toContain('#address-container.developer-mode');
    expect(overlayJs).toContain("triggerAction('linkbar-dev-action'");
  });

  it('exposes the DevTools panel bridge and main-process handlers', () => {
    expect(preload).toContain("openActiveTabDevTools: (panel) => ipcRenderer.invoke('open-active-tab-devtools', { panel })");
    expect(preload).toContain("ipcRenderer.on('request-devtools-side-page'");
    expect(main).toContain("ipcMain.handle('open-active-tab-devtools'");
    expect(main).toContain("contents.once('devtools-opened'");
    expect(main).toContain("sendAction('toggle-developer-mode')");
  });

  it('bypasses certificate errors on sites with Developer Mode on', () => {
    expect(main).toContain("const developerMode = require('./developer-mode')");
    expect(main).toContain("getSetting('developerModeSites', {})");
    expect(main).toContain('developerMode.isDeveloperModeEnabled(url, developerModeSites)');
    const certStart = main.indexOf("app.on('certificate-error'");
    const certEnd = main.indexOf('\n});', certStart);
    const listener = main.slice(certStart, certEnd);
    expect(listener).toContain('isDeveloperModeEnabled');
  });

  it('renders DevTools in a docked side page view instead of its own window', () => {
    const pageActions = read('napture/main/ipc/page-actions.js');
    const sidePage = read('napture/main/ipc/side-page.js');
    expect(pageActions).not.toContain('openDevTools(');
    expect(pageActions).toContain("'request-devtools-side-page'");
    expect(sidePage).toContain('setDevToolsWebContents');
    expect(sidePage).toContain('new WebContentsView');
    expect(sidePage).toContain("kind === 'devtools'");
    expect(css).toContain('.side-page--devtools');
  });
});
