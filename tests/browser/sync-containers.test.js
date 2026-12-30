'use strict';

const { makeFakeServer, makeClient, firstSync } = require('./helpers/sync-fixture');

describe('Napture Sync containers and settings', () => {
  let server;
  beforeEach(() => {
    server = makeFakeServer();
  });
  afterEach(() => {
    server.cleanup();
  });

  test('syncs containers and container site rules, including edits and deletes', async () => {
    const a = makeClient(server, 'A');
    const b = makeClient(server, 'B');
    a.settings.containers = [
      { id: 'personal', name: 'Personal', color: '#4f7cff', icon: 'circle' },
      { id: 'work', name: 'Work', color: '#f18e32', icon: 'briefcase' }
    ];
    a.settings.containerSites = { 'example.com': 'work' };
    await firstSync(a, b);

    expect(b.settings.containers).toEqual(a.settings.containers);
    expect(b.settings.containerSites).toEqual({ 'example.com': 'work' });

    b.settings.containers = [
      { id: 'work', name: 'Work', color: '#f18e32', icon: 'briefcase' },
      { id: 'research', name: 'Research', color: '#9b64e8', icon: 'book' }
    ];
    b.settings.containerSites = { 'example.org': 'research' };
    expect((await b.engine.syncNow()).ok).toBe(true);
    expect((await a.engine.syncNow()).ok).toBe(true);

    expect(a.settings.containers.map((container) => container.id)).toEqual(['work', 'research']);
    expect(a.settings.containerSites).toEqual({ 'example.org': 'research' });
  });

  test('sanitizes container metadata received from the other computer', async () => {
    const a = makeClient(server, 'A');
    const b = makeClient(server, 'B');
    a.settings.containers = [
      { id: 'work', name: '  Work   Account ', color: 'not-a-color', icon: 'nope', extra: 'drop' },
      { id: 'work', name: 'Duplicate', color: '#000000', icon: 'lock' },
      { id: 'none', name: 'Reserved' },
      { id: 'bad id!', name: 'Bad' }
    ];
    a.settings.containerSites = { 'www.example.com': 'work', 'bad site!': 'work', 'example.org': 'none' };
    await firstSync(a, b);

    expect(b.settings.containers).toEqual([
      { id: 'work', name: 'Work Account', color: '#4f7cff', icon: 'circle' }
    ]);
    expect(b.settings.containerSites).toEqual({ 'www.example.com': 'work' });
  });

  test('syncs privacy, DNS, network and update settings chosen in Settings', async () => {
    const a = makeClient(server, 'A');
    const b = makeClient(server, 'B');
    a.settings.dnsProvider = 'custom';
    a.settings.customDnsPrimary = '1.1.1.1';
    a.settings.blockAi = true;
    a.settings.blockAiFeatures = ['panel'];
    a.settings.doNotTrack = true;
    a.settings.httpsOnly = true;
    a.settings.netwatch = false;
    a.settings.blockCookies = 'all';
    a.settings.adBlockAllowlist = ['Trusted.Example'];
    a.settings.updateChannel = 'beta';
    a.settings.autoDownloadUpdates = false;
    await firstSync(a, b);

    expect(b.settings.dnsProvider).toBe('custom');
    expect(b.settings.customDnsPrimary).toBe('1.1.1.1');
    expect(b.settings.blockAi).toBe(true);
    expect(b.settings.blockAiFeatures).toEqual(['panel']);
    expect(b.settings.doNotTrack).toBe(true);
    expect(b.settings.httpsOnly).toBe(true);
    expect(b.settings.netwatch).toBe(false);
    expect(b.settings.blockCookies).toBe('all');
    expect(b.settings.adBlockAllowlist).toEqual(['trusted.example']);
    expect(b.settings.updateChannel).toBe('beta');
    expect(b.settings.autoDownloadUpdates).toBe(false);

    // Local-only data is not copied to the other computer.
    a.settings.sitePermissions = { 'https://bank.example': { camera: false } };
    a.settings.downloadPath = '/Users/a/Downloads';
    b.settings.sitePermissions = { 'https://local.example': { microphone: false } };
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(b.settings.sitePermissions).toEqual({ 'https://local.example': { microphone: false } });
    expect(a.settings.sitePermissions).toEqual({ 'https://bank.example': { camera: false } });
    expect(b.settings.downloadPath).toBeUndefined();
  });

  test('does not sync cookies or keep old cookie sync state', async () => {
    const a = makeClient(server, 'A');
    const b = makeClient(server, 'B');
    a.settings.theme = 'light';
    await firstSync(a, b);

    const cookie = {
      containerId: 'none',
      name: 'session_id',
      value: 'token-a',
      domain: 'example.com',
      path: '/',
      secure: true,
      httpOnly: true,
      session: true
    };
    const res = await b.engine.applyEntry(
      { kind: 'cookies', itemId: 'a'.repeat(64), value: cookie },
      999,
      { fromRemote: true }
    );
    expect(res).toEqual({ applied: false, reason: 'local_only' });
    expect(b.engine.setCookiesAdapter).toBeUndefined();
    expect(b.engine.buildSnapshot()).not.toHaveProperty('cookies');
    expect(Array.from(b.engine.collectItems().keys()).some((key) => key.startsWith('cookies:'))).toBe(false);

    // Old cookie baseline entries and queued cookie changes are dropped without upload.
    b.settings.sync_baseline = {
      ...(b.settings.sync_baseline || {}),
      'cookies:old': cookie
    };
    b.settings.sync_outbox = [{ id: 'queued-cookie', kind: 'cookies', itemId: 'old', value: null }];
    const entryUploads = () => server.requests.filter((r) =>
      r.method === 'POST' &&
      /\/entries$/.test(new URL(r.url).pathname) &&
      r.body.deviceId === b.settings.sync_device_id
    ).length;
    const uploadsBefore = entryUploads();
    expect((await b.engine.syncNow()).ok).toBe(true);
    expect(b.settings.sync_outbox).toEqual([]);
    expect(b.settings.sync_baseline['cookies:old']).toBeUndefined();
    expect(entryUploads()).toBe(uploadsBefore);
  });
});
