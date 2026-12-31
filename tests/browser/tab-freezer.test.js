const {
  classifyTabPressure,
  getIdleFreezeThresholdMs,
  freezeTab,
  unfreezeTab,
  runTabFreezer,
  getSystemMemoryInfo
} = require('../../napture/tab-freezer');

function makeView(overrides = {}) {
  const dbg = {
    attached: false,
    attach: jest.fn(function () { this.attached = true; }),
    detach: jest.fn(function () { this.attached = false; }),
    isAttached: jest.fn(function () { return this.attached; }),
    sendCommand: jest.fn(async () => {})
  };
  const wc = {
    debugger: dbg,
    isDestroyed: () => false,
    isDevToolsOpened: () => false,
    isCurrentlyAudible: () => false,
    isBeingCaptured: () => false,
    isLoading: () => false,
    getOSProcessId: () => 100,
    ...(overrides.wc || {})
  };
  return {
    webContents: wc,
    _lastActiveAt: 0,
    ...(overrides.view || {})
  };
}

describe('tab freezer', () => {
  test('freezes a page and resumes it without losing the flag state', async () => {
    const view = makeView();

    await expect(freezeTab(view)).resolves.toBe(true);
    expect(view._naptureFrozen).toBe(true);
    expect(view.webContents.debugger.attach).toHaveBeenCalledWith('1.3');
    expect(view.webContents.debugger.sendCommand).toHaveBeenCalledWith('Page.setWebLifecycleState', { state: 'frozen' });
    expect(view.webContents.debugger.detach).toHaveBeenCalledTimes(1);
    expect(view.webContents.debugger.isAttached()).toBe(false);

    await expect(unfreezeTab(view)).resolves.toBe(true);
    expect(view._naptureFrozen).toBe(false);
    expect(view.webContents.debugger.sendCommand).toHaveBeenLastCalledWith('Page.setWebLifecycleState', { state: 'active' });
    expect(view.webContents.debugger.isAttached()).toBe(false);
  });

  test('does not freeze with DevTools open or another debugger attached', async () => {
    const withDevTools = makeView({ wc: { isDevToolsOpened: () => true } });
    await expect(freezeTab(withDevTools)).resolves.toBe(false);
    expect(withDevTools.webContents.debugger.attach).not.toHaveBeenCalled();

    const attached = makeView();
    attached.webContents.debugger.attached = true;
    await expect(freezeTab(attached)).resolves.toBe(false);
    expect(attached.webContents.debugger.attach).not.toHaveBeenCalled();
  });

  test('classifies system memory availability and app usage', () => {
    expect(classifyTabPressure({ appBytes: 100, targetBytes: 1000, systemTotalBytes: 1000, systemAvailableBytes: 700 })).toBe('normal');
    expect(classifyTabPressure({ appBytes: 100, targetBytes: 1000, systemTotalBytes: 1000, systemAvailableBytes: 250 })).toBe('moderate');
    expect(classifyTabPressure({ appBytes: 100, targetBytes: 1000, systemTotalBytes: 1000, systemAvailableBytes: 120 })).toBe('high');
    expect(classifyTabPressure({ appBytes: 100, targetBytes: 1000, systemTotalBytes: 1000, systemAvailableBytes: 50 })).toBe('critical');
    expect(classifyTabPressure({ appBytes: 1200, targetBytes: 1000, systemTotalBytes: 1000, systemAvailableBytes: 700 })).toBe('high');
    expect(getIdleFreezeThresholdMs('high')).toBe(60 * 1000);
    expect(getIdleFreezeThresholdMs('normal')).toBe(15 * 60 * 1000);
  });

  test('reads available RAM and swap from /proc/meminfo', () => {
    const fs = {
      readFileSync: () => [
        'MemTotal:        8000000 kB',
        'MemAvailable:    6000000 kB',
        'SwapTotal:       4000000 kB',
        'SwapFree:        3000000 kB'
      ].join('\n')
    };
    const info = getSystemMemoryInfo({ fs, os: { totalmem: () => 1, freemem: () => 1 } });
    expect(info.totalBytes).toBe(8000000 * 1024);
    expect(info.availableBytes).toBe(6000000 * 1024);
    expect(info.swapTotalBytes).toBe(4000000 * 1024);
    expect(info.swapFreeBytes).toBe(3000000 * 1024);
  });

  test('stays off by default and resumes frozen tabs when turned off', async () => {
    const view = makeView();
    view._naptureFrozen = true;
    const views = new Map([['tab', view]]);
    const context = {
      app: { getAppMetrics: () => [] },
      browserWindows: [],
      tabViews: views,
      getWindowState: () => null,
      getSetting: (key, fallback) => fallback,
      defaultMemoryTargetMB: 1500,
      getMemoryTargetBytes: (mb) => Number(mb) * 1024 * 1024,
      getActiveStreamingTabId: () => null,
      logger: { error: jest.fn() }
    };

    await expect(runTabFreezer(context)).resolves.toEqual([]);
    expect(view._naptureFrozen).toBe(false);
    expect(view.webContents.debugger.sendCommand).toHaveBeenCalledWith('Page.setWebLifecycleState', { state: 'active' });
  });

  test('freezes the least recently used idle background tabs and protects active, pinned, audible and fresh tabs', async () => {
    const now = 10_000_000;
    const views = new Map();
    views.set('active', makeView({ view: { _lastActiveAt: now - 600_000 } }));
    views.set('pinned', makeView({ view: { _lastActiveAt: now - 600_000 } }));
    views.set('audible', makeView({ wc: { isCurrentlyAudible: () => true }, view: { _lastActiveAt: now - 600_000 } }));
    views.set('oldest', makeView({ view: { _lastActiveAt: now - 300_000 } }));
    views.set('newer', makeView({ view: { _lastActiveAt: now - 120_000 } }));
    views.set('fresh', makeView({ view: { _lastActiveAt: now - 15_000 } }));

    const win = { isDestroyed: () => false };
    const states = new Map([[win, {
      tabs: new Set(views.keys()),
      activeTabId: 'active',
      pinnedTabs: new Set(['pinned'])
    }]]);
    const settings = { memoryTarget: 1500, v24MemoryManagement: true };
    const context = {
      app: { getAppMetrics: () => [{ pid: 100, memory: { workingSetSize: 1024 } }] },
      os: { totalmem: () => 8 * 1024 * 1024 * 1024, freemem: () => 6 * 1024 * 1024 * 1024 },
      fs: { readFileSync: () => 'MemTotal: 8388608 kB\nMemAvailable: 6291456 kB\n' },
      browserWindows: [win],
      tabViews: views,
      getWindowState: (w) => states.get(w),
      getSetting: (key, fallback) => (key in settings ? settings[key] : fallback),
      defaultMemoryTargetMB: 1500,
      getMemoryTargetBytes: (mb) => Number(mb) * 1024 * 1024,
      getActiveStreamingTabId: () => null,
      logger: { error: jest.fn() }
    };

    // Under normal pressure a 5-minute idle tab is not old enough yet.
    await expect(runTabFreezer(context, { now })).resolves.toEqual([]);
    expect(views.get('oldest')._naptureFrozen).toBeUndefined();

    const frozen = await runTabFreezer(context, { now, forcedPressure: 'high' });
    expect(frozen).toEqual(['oldest', 'newer']);
    expect(views.get('oldest')._naptureFrozen).toBe(true);
    expect(views.get('newer')._naptureFrozen).toBe(true);
    expect(views.get('active').webContents.debugger.sendCommand).not.toHaveBeenCalled();
    expect(views.get('pinned').webContents.debugger.sendCommand).not.toHaveBeenCalled();
    expect(views.get('audible').webContents.debugger.sendCommand).not.toHaveBeenCalled();
    expect(views.get('fresh').webContents.debugger.sendCommand).not.toHaveBeenCalled();
  });
});
