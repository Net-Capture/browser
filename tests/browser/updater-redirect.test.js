const { EventEmitter } = require('events');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

const RELEASES_URL = 'https://api.github.com/repos/Net-Capture/browser/releases?per_page=30';

function makeRequest() {
  const req = new EventEmitter();
  req.setTimeout = jest.fn();
  req.destroy = jest.fn();
  return req;
}

function makeResponse(statusCode, headers = {}) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  res.setEncoding = jest.fn();
  res.resume = jest.fn();
  return res;
}

function mockHttpsGet(respond) {
  const requests = [];
  const spy = jest.spyOn(https, 'get').mockImplementation((url, options, callback) => {
    const req = makeRequest();
    requests.push({ url, options, req });
    setImmediate(() => respond({ url, options, callback, req, index: requests.length - 1 }));
    return req;
  });
  return { requests, spy };
}

function respondWithJson(callback, body) {
  const res = makeResponse(200);
  callback(res);
  setImmediate(() => {
    res.emit('data', JSON.stringify(body));
    res.emit('end');
  });
}

function loadUpdater() {
  jest.resetModules();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-updater-redirect-'));
  const handlers = {};
  const settings = {};
  const app = {
    isPackaged: false,
    getVersion: () => '0.23.0',
    getPath: () => tempDir,
    getAppPath: () => tempDir,
    exit: jest.fn(),
    quit: jest.fn(),
    relaunch: jest.fn()
  };
  class FakeBrowserWindow {}

  const updater = require('../../napture/main/updater');
  updater({
    app,
    BrowserWindow: FakeBrowserWindow,
    ipcMain: { handle: jest.fn((channel, fn) => { handlers[channel] = fn; }) },
    shell: {},
    dialog: { showMessageBox: jest.fn() },
    fs,
    path,
    clipboard: { writeText: jest.fn() },
    t: (key) => key,
    getSetting: jest.fn((key, fallback) => (key in settings ? settings[key] : fallback)),
    setSetting: jest.fn((key, value) => { settings[key] = value; }),
    browserWindows: new Set(),
    getAllBrowserSessions: () => [],
    saveCurrentSessionFromMain: jest.fn(),
    getSettingsWindow: () => null,
    getIsImporting: () => false,
    getAppLang: () => 'en-US',
    getDevUpdateOverride: () => null,
    broadcastToAllRenderers: jest.fn()
  });

  return { handlers, tempDir };
}

describe('updater GitHub release redirects', () => {
  let tempDir;
  let handlers;
  let requests;
  let spy;

  afterEach(() => {
    if (spy) spy.mockRestore();
    spy = null;
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  });

  test('requests the Net-Capture/browser releases API', async () => {
    ({ handlers, tempDir } = loadUpdater());
    ({ requests, spy } = mockHttpsGet(({ callback }) => respondWithJson(callback, [])));

    const result = await handlers['check-for-updates']();

    expect(result.error).toBeUndefined();
    expect(result.updateAvailable).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(RELEASES_URL);
    expect(requests[0].url).toContain('api.github.com/repos/Net-Capture/browser/releases');
    expect(requests[0].options.headers.Accept).toBe('application/vnd.github+json');
  });

  test.each([301, 302, 303, 307, 308])('follows HTTP %i redirects', async (status) => {
    ({ handlers, tempDir } = loadUpdater());
    const target = 'https://api.github.com/repositories/123/releases?per_page=30';
    const release = {
      tag_name: 'v0.22.0',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/Net-Capture/browser/releases/tag/v0.22.0',
      assets: []
    };
    ({ requests, spy } = mockHttpsGet(({ url, callback }) => {
      if (url === RELEASES_URL) {
        const res = makeResponse(status, { location: target });
        callback(res);
        return;
      }
      respondWithJson(callback, [release]);
    }));

    const result = await handlers['check-for-updates']();

    expect(result.error).toBeUndefined();
    expect(result.updateAvailable).toBe(false);
    expect(requests.map((entry) => entry.url)).toEqual([RELEASES_URL, target]);
  });

  test('resolves relative Location header values against the current URL', async () => {
    ({ handlers, tempDir } = loadUpdater());
    const target = 'https://api.github.com/repositories/123/releases?per_page=30';
    ({ requests, spy } = mockHttpsGet(({ url, callback }) => {
      if (url === RELEASES_URL) {
        const res = makeResponse(301, { location: '/repositories/123/releases?per_page=30' });
        callback(res);
        return;
      }
      respondWithJson(callback, []);
    }));

    const result = await handlers['check-for-updates']();

    expect(result.error).toBeUndefined();
    expect(requests.map((entry) => entry.url)).toEqual([RELEASES_URL, target]);
  });

  test('follows a chain of five redirects', async () => {
    ({ handlers, tempDir } = loadUpdater());
    const urls = [
      RELEASES_URL,
      'https://api.github.com/redirect/1',
      'https://api.github.com/redirect/2',
      'https://api.github.com/redirect/3',
      'https://api.github.com/redirect/4',
      'https://api.github.com/redirect/5'
    ];
    ({ requests, spy } = mockHttpsGet(({ url, callback }) => {
      const index = urls.indexOf(url);
      if (index >= 0 && index < urls.length - 1) {
        callback(makeResponse(302, { location: urls[index + 1] }));
        return;
      }
      respondWithJson(callback, []);
    }));

    const result = await handlers['check-for-updates']();

    expect(result.error).toBeUndefined();
    expect(requests.map((entry) => entry.url)).toEqual(urls);
  });

  test('stops after five redirects and reports an error', async () => {
    ({ handlers, tempDir } = loadUpdater());
    ({ requests, spy } = mockHttpsGet(({ url, callback }) => {
      const next = url.includes('/redirect/')
        ? `https://api.github.com/redirect/${Number(url.split('/').pop()) + 1}`
        : 'https://api.github.com/redirect/1';
      callback(makeResponse(301, { location: next }));
    }));

    const result = await handlers['check-for-updates']();

    expect(result.error).toBe('Too many redirects contacting GitHub');
    expect(requests).toHaveLength(6);
  });

  test('rejects a redirect response without a Location header', async () => {
    ({ handlers, tempDir } = loadUpdater());
    ({ requests, spy } = mockHttpsGet(({ url, callback }) => {
      if (url === RELEASES_URL) {
        callback(makeResponse(301));
        return;
      }
      respondWithJson(callback, []);
    }));

    const result = await handlers['check-for-updates']();

    expect(result.error).toContain('without a redirect location');
    expect(requests).toHaveLength(1);
  });

  test('keeps non-200 and rate-limit error handling', async () => {
    ({ handlers, tempDir } = loadUpdater());
    ({ spy } = mockHttpsGet(({ callback }) => {
      const res = makeResponse(500);
      callback(res);
      setImmediate(() => res.emit('end'));
    }));

    const failed = await handlers['check-for-updates']();
    expect(failed.error).toBe('GitHub release API returned HTTP 500');

    spy.mockRestore();
    ({ spy } = mockHttpsGet(({ callback }) => {
      const res = makeResponse(403);
      callback(res);
      setImmediate(() => res.emit('end'));
    }));

    const limited = await handlers['check-for-updates']();
    expect(limited.error).toBe('GitHub API rate limit reached. Try again later.');
  });

  test('keeps the request timeout', async () => {
    ({ handlers, tempDir } = loadUpdater());
    let timeoutCallback;
    const req = makeRequest();
    req.setTimeout = jest.fn((ms, fn) => {
      expect(ms).toBe(15000);
      timeoutCallback = fn;
    });
    spy = jest.spyOn(https, 'get').mockImplementation(() => req);

    const pending = handlers['check-for-updates']();
    expect(timeoutCallback).toBeInstanceOf(Function);
    timeoutCallback();
    expect(req.destroy).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Timed out contacting GitHub'
    }));
    req.emit('error', new Error('Timed out contacting GitHub'));

    const result = await pending;
    expect(result.error).toBe('Timed out contacting GitHub');
  });
});
