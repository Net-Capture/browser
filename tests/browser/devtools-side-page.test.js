// Main-process tests for the docked DevTools side page. Electron APIs are
// replaced with small fakes that emit the same events the real objects emit.
const registerSidePageIpc = require('../../napture/main/ipc/side-page');

let nextWebContentsId = 1;

function createEvents() {
  const listeners = new Map();
  return {
    listeners,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    once(event, fn) {
      const wrapper = (...args) => {
        this.removeListener(event, wrapper);
        fn(...args);
      };
      wrapper._original = fn;
      this.on(event, wrapper);
    },
    removeListener(event, fn) {
      const list = listeners.get(event);
      if (!list) return;
      const index = list.findIndex((item) => item === fn || item._original === fn);
      if (index !== -1) list.splice(index, 1);
    },
    emit(event, ...args) {
      const list = listeners.get(event);
      if (!list) return;
      for (const fn of list.slice()) fn(...args);
    }
  };
}

class FakeWebContents {
  constructor() {
    this.id = nextWebContentsId++;
    this.destroyed = false;
    this.url = 'about:blank';
    this.title = '';
    this.session = {};
    this.devToolsWebContents = null;
    this.devToolsOpened = false;
    this.openDevToolsOptions = null;
    this.executeJavaScript = jest.fn(() => Promise.resolve(true));
    this.inspectElement = jest.fn();
    this.focus = jest.fn();
    this.events = createEvents();
  }
  on(event, fn) { this.events.on(event, fn); return this; }
  once(event, fn) { this.events.once(event, fn); return this; }
  removeListener(event, fn) { this.events.removeListener(event, fn); return this; }
  emit(event, ...args) { this.events.emit(event, ...args); }
  isDestroyed() { return this.destroyed; }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  setDevToolsWebContents(contents) { this.devToolsWebContents = contents; }
  openDevTools(options) {
    this.openDevToolsOptions = options || {};
    this.devToolsOpened = true;
    this.emit('devtools-opened');
  }
  closeDevTools() {
    if (!this.devToolsOpened) return;
    this.devToolsOpened = false;
    this.emit('devtools-closed');
  }
  isDevToolsOpened() { return this.devToolsOpened; }
  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class FakeView {
  constructor(options) {
    this.options = options;
    this.webContents = new FakeWebContents();
    this.bounds = null;
    this.visible = false;
  }
  setBorderRadius() {}
  setVisible(visible) { this.visible = visible; }
  setBounds(bounds) { this.bounds = bounds; }
  getBounds() { return this.bounds; }
}

function createHarness() {
  const ipcHandlers = new Map();
  const ipcListeners = new Map();
  const tabContents = new FakeWebContents();
  tabContents.url = 'http://localhost:3000/';
  const tabView = new FakeView();
  tabView.webContents = tabContents;
  const tabViews = new Map([['tab-1', tabView]]);
  const state = { activeTabId: 'tab-1', sidePage: null, sidePages: new Map(), tabs: new Set(['tab-1']) };
  const win = {
    id: 1,
    destroyed: false,
    webContents: new FakeWebContents(),
    contentView: {
      children: [],
      addChildView(view) { if (!this.children.includes(view)) this.children.push(view); },
      removeChildView(view) {
        const index = this.children.indexOf(view);
        if (index !== -1) this.children.splice(index, 1);
      }
    },
    isDestroyed() { return this.destroyed; }
  };
  win.webContents.send = jest.fn();
  const WebContentsView = jest.fn((options) => new FakeView(options));
  const sidePage = registerSidePageIpc({
    ipcMain: {
      on: (channel, fn) => ipcListeners.set(channel, fn),
      handle: (channel, fn) => ipcHandlers.set(channel, fn)
    },
    BrowserWindow: {},
    WebContentsView,
    getWindowFromWebContents: () => win,
    getWindowState: () => state,
    getPooledView: jest.fn(),
    replenishViewPool: jest.fn(),
    rememberTabContainer: () => 'none',
    setupTabView: jest.fn(),
    desktopUserAgent: '',
    getDesktopUserAgent: () => '',
    setViewBackgroundThrottled: jest.fn(),
    stopTabPlayback: jest.fn(),
    stopMediaVideoStream: jest.fn(),
    broadcastMediaState: jest.fn(),
    syncMediaStateToWindows: jest.fn(),
    tabViews,
    tabFavicons: new Map(),
    tabThemeColors: new Map(),
    tabContainers: new Map(),
    mediaSessionTabIds: new Set(),
    mediaFrameByTabId: new Map(),
    getCachedMediaInfo: () => null,
    setCachedMediaInfo: jest.fn(),
    getLastActiveMediaTabId: () => null,
    setLastActiveMediaTabId: jest.fn(),
    closeGlanceForTab: jest.fn(),
    layoutGlanceForWindow: jest.fn()
  });
  const send = (channel, payload) => {
    const fn = ipcListeners.get(channel);
    if (!fn) throw new Error('Missing IPC listener: ' + channel);
    fn({ sender: win.webContents }, payload);
  };
  return { sidePage, win, state, tabContents, tabViews, WebContentsView, ipcListeners, send };
}

describe('DevTools side page', () => {
  let harness;

  beforeEach(() => {
    jest.useFakeTimers();
    harness = createHarness();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('hosts DevTools in a side pane WebContentsView and selects the panel', () => {
    const { win, state, tabContents, WebContentsView, send } = harness;
    send('side-page:open', {
      kind: 'devtools',
      panel: 'console',
      tabId: 'tab-1',
      side: 'right',
      bounds: { x: 10, y: 20, width: 360, height: 500 }
    });

    expect(WebContentsView).toHaveBeenCalledTimes(1);
    expect(WebContentsView.mock.calls[0][0]).toEqual({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    const record = state.sidePage;
    expect(record).toBeTruthy();
    expect(record.kind).toBe('devtools');
    expect(record.panel).toBe('console');
    expect(record.targetContents).toBe(tabContents);
    expect(tabContents.isDevToolsOpened()).toBe(true);
    expect(tabContents.devToolsWebContents).toBe(record.view.webContents);
    expect(tabContents.openDevToolsOptions).toEqual({ mode: 'detach', activate: false });
    expect(record.view.visible).toBe(true);
    expect(record.view.bounds).toEqual({ x: 10, y: 20, width: 360, height: 500 });
    expect(win.contentView.children).toContain(record.view);

    jest.advanceTimersByTime(200);
    const scripts = record.view.webContents.executeJavaScript.mock.calls.map(([script]) => script);
    expect(scripts.some((script) => script.includes('"console"'))).toBe(true);
  });

  it('switches panel and inspects a point without opening another window', () => {
    const { state, tabContents, WebContentsView, send } = harness;
    send('side-page:open', { kind: 'devtools', panel: 'console', tabId: 'tab-1', bounds: { x: 0, y: 0, width: 320, height: 480 } });
    const record = state.sidePage;

    send('side-page:open', { kind: 'devtools', panel: 'network', tabId: 'tab-1', bounds: { x: 0, y: 0, width: 320, height: 480 } });
    expect(WebContentsView).toHaveBeenCalledTimes(1);
    expect(state.sidePage).toBe(record);
    expect(record.panel).toBe('network');
    const scripts = record.view.webContents.executeJavaScript.mock.calls.map(([script]) => script);
    expect(scripts.some((script) => script.includes('"network"'))).toBe(true);

    record.view.webContents.executeJavaScript.mockClear();
    send('side-page:open', {
      kind: 'devtools',
      panel: 'elements',
      tabId: 'tab-1',
      inspectPoint: { x: 42, y: 84 },
      bounds: { x: 0, y: 0, width: 320, height: 480 }
    });
    jest.advanceTimersByTime(200);
    expect(tabContents.inspectElement).toHaveBeenCalledWith(42, 84);
    const elementScripts = record.view.webContents.executeJavaScript.mock.calls.map(([script]) => script);
    expect(elementScripts.some((script) => script.includes('"elements"'))).toBe(true);
  });

  it('destroys the DevTools host and closes DevTools when the pane closes', () => {
    const { win, state, tabContents, send } = harness;
    send('side-page:open', { kind: 'devtools', panel: 'console', tabId: 'tab-1', bounds: { x: 0, y: 0, width: 320, height: 480 } });
    const record = state.sidePage;
    const host = record.view;

    send('side-page:close', {});

    expect(state.sidePage).toBeNull();
    expect(state.sidePages.size).toBe(0);
    expect(tabContents.isDevToolsOpened()).toBe(false);
    expect(win.contentView.children).not.toContain(host);
    expect(host.webContents.isDestroyed()).toBe(true);
    expect(win.webContents.send).not.toHaveBeenCalledWith('side-page-closed');
  });

  it('closes the pane when DevTools or the inspected tab goes away', () => {
    const { win, state, tabContents, send } = harness;
    send('side-page:open', { kind: 'devtools', panel: 'console', tabId: 'tab-1', bounds: { x: 0, y: 0, width: 320, height: 480 } });
    const firstHost = state.sidePage.view;
    tabContents.closeDevTools();
    expect(state.sidePage).toBeNull();
    expect(state.sidePages.size).toBe(0);
    expect(firstHost.webContents.isDestroyed()).toBe(true);
    expect(win.webContents.send).toHaveBeenCalledWith('side-page-closed');

    send('side-page:open', { kind: 'devtools', panel: 'network', tabId: 'tab-1', bounds: { x: 0, y: 0, width: 320, height: 480 } });
    expect(state.sidePage).toBeTruthy();
    tabContents.close();
    expect(state.sidePage).toBeNull();
    expect(state.sidePages.size).toBe(0);
  });

  it('does not open when no live tab is available', () => {
    const { state, WebContentsView, send } = harness;
    state.activeTabId = 'missing';
    send('side-page:open', { kind: 'devtools', panel: 'console', tabId: 'missing' });
    expect(WebContentsView).not.toHaveBeenCalled();
    expect(state.sidePage).toBeNull();
  });
});
