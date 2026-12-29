const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const { SHIM_MARKER, SHIM_SOURCE } = require('../../napture/extension-api-shim');

let mockUserDataPath = path.join(os.tmpdir(), 'napture-ext-test-' + process.pid);

jest.mock('electron', () => {
  const makeSession = () => ({
    extensions: {
      loadExtension: jest.fn(),
      removeExtension: jest.fn(),
      getAllExtensions: jest.fn(() => []),
      getExtension: jest.fn(() => null)
    }
  });
  const partitions = new Map();
  return {
    app: { getPath: jest.fn((name) => (name === 'userData' ? mockUserDataPath : '')) },
    session: {
      defaultSession: makeSession(),
      // Container tabs render in a persistent partition, so each one is a
      // separate Electron session with its own extension registry.
      fromPartition: jest.fn((name) => {
        if (!partitions.has(name)) partitions.set(name, makeSession());
        return partitions.get(name);
      })
    }
  };
});

const STORE_ID = 'cjpalhdlnbpafiamejdnhcphjbkeiagm';

function writeManifest(dir, manifest) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
}

describe('Chrome Extension Host', () => {
  let extensions;
  let loadExtension;
  let removeExtension;

  beforeEach(() => {
    mockUserDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-ext-'));
    jest.resetModules();
    const electron = require('electron');
    loadExtension = electron.session.defaultSession.extensions.loadExtension;
    removeExtension = electron.session.defaultSession.extensions.removeExtension;
    extensions = require('../../napture/extensions');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(mockUserDataPath, { recursive: true, force: true });
  });

  async function loadStoredExtension(manifestOverrides = {}) {
    const manifest = {
      name: 'uBlock Origin Lite',
      version: '1.2.3',
      description: 'Blocks ads',
      action: { default_popup: '/popup.html' },
      ...manifestOverrides
    };
    const dir = path.join(mockUserDataPath, 'extensions', STORE_ID);
    writeManifest(dir, manifest);
    loadExtension.mockResolvedValue({
      id: STORE_ID,
      name: manifest.name,
      version: manifest.version,
      manifest
    });
    return dir;
  }

  describe('normalizeStoreId', () => {
    it('accepts a bare 32-character store ID', () => {
      expect(extensions.normalizeStoreId(STORE_ID)).toBe(STORE_ID);
    });

    it('extracts the ID from Chrome Web Store URLs and pasted text', () => {
      expect(
        extensions.normalizeStoreId('https://chromewebstore.google.com/detail/ublock-origin/' + STORE_ID + '?hl=en')
      ).toBe(STORE_ID);
      expect(extensions.normalizeStoreId('  install ' + STORE_ID + ' please ')).toBe(STORE_ID);
    });

    it('trims surrounding whitespace on a bare ID', () => {
      expect(extensions.normalizeStoreId('  ' + STORE_ID + '\n')).toBe(STORE_ID);
    });

    it('rejects missing, too-short, uppercase, and out-of-range characters', () => {
      expect(extensions.normalizeStoreId('')).toBeNull();
      expect(extensions.normalizeStoreId()).toBeNull();
      expect(extensions.normalizeStoreId(STORE_ID.slice(0, 31))).toBeNull();
      expect(extensions.normalizeStoreId(STORE_ID.toUpperCase())).toBeNull();
      expect(extensions.normalizeStoreId('z'.repeat(32))).toBeNull();
    });
  });

  describe('parseStorePageUrl', () => {
    it('recognises a Chrome Web Store detail page and builds a display name', () => {
      expect(extensions.parseStorePageUrl(
        'https://chromewebstore.google.com/detail/ultimate-car-driving-game/aomkpefnllinimbhddlfhelelngakbbn?hl=en'
      )).toEqual({
        id: 'aomkpefnllinimbhddlfhelelngakbbn',
        slug: 'ultimate-car-driving-game',
        name: 'Ultimate Car Driving Game'
      });
    });

    it('accepts legacy chrome.google.com detail links and id-only detail URLs', () => {
      expect(extensions.parseStorePageUrl(
        'https://chrome.google.com/webstore/detail/ublock-origin/' + STORE_ID
      )).toEqual({ id: STORE_ID, slug: 'ublock-origin', name: 'Ublock Origin' });
      expect(extensions.parseStorePageUrl(
        'https://chromewebstore.google.com/detail/' + STORE_ID
      )).toEqual({ id: STORE_ID, slug: '', name: '' });
      expect(extensions.parseStorePageUrl(
        'https://chromewebstore.google.com/detail/my-extension/' + STORE_ID + '/reviews'
      ).id).toBe(STORE_ID);
    });

    it('ignores pages that are not extension detail pages on the store', () => {
      expect(extensions.parseStorePageUrl('https://chromewebstore.google.com/')).toBeNull();
      expect(extensions.parseStorePageUrl('https://chromewebstore.google.com/search?q=ublock')).toBeNull();
      expect(extensions.parseStorePageUrl('https://chromewebstore.google.com/detail/not-an-id')).toBeNull();
      expect(extensions.parseStorePageUrl('https://example.com/detail/ublock/' + STORE_ID)).toBeNull();
      expect(extensions.parseStorePageUrl('javascript:alert(1)')).toBeNull();
      expect(extensions.parseStorePageUrl('')).toBeNull();
      expect(extensions.parseStorePageUrl(null)).toBeNull();
    });
  });

  describe('paths and lookups', () => {
    it('stores extensions under the user data directory', () => {
      expect(extensions.getExtensionsRoot()).toBe(path.join(mockUserDataPath, 'extensions'));
    });

    it('returns null for unknown ids and extensions without a popup', async () => {
      expect(extensions.getDescriptor('unknown')).toBeNull();
      expect(extensions.getPopupUrl('unknown')).toBeNull();

      await loadStoredExtension({ action: undefined });
      await extensions.init();
      expect(extensions.getPopupUrl(STORE_ID)).toBeNull();
    });

    it('returns no metadata or permissions for IDs that are not store IDs', async () => {
      await loadStoredExtension();
      await extensions.init();

      expect(extensions.isValidExtensionId(STORE_ID)).toBe(true);
      expect(extensions.isValidExtensionId('../outside')).toBe(false);
      expect(extensions.getDescriptor('../outside')).toBeNull();
      expect(extensions.getPopupUrl('../outside')).toBeNull();
      expect(extensions.getPermissions('../outside')).toBeNull();
      expect(extensions.getPermissions(STORE_ID)).not.toBeNull();
    });

    it('ignores manifest icon paths that leave the extension folder', async () => {
      fs.writeFileSync(path.join(mockUserDataPath, 'outside.png'), 'not an icon');
      await loadStoredExtension({ icons: { '48': '../outside.png' } });

      const list = await extensions.init();

      expect(list[0].iconDataUrl).toBeNull();
    });

    it('ignores action default icons that leave the extension folder', async () => {
      fs.writeFileSync(path.join(mockUserDataPath, 'outside.png'), 'not an icon');
      await loadStoredExtension({
        action: { default_popup: '/popup.html', default_icon: '../outside.png' }
      });
      expect((await extensions.init())[0].iconDataUrl).toBeNull();

      await loadStoredExtension({
        action: { default_popup: '/popup.html', default_icon: { '16': '../../outside.png' } }
      });
      expect((await extensions.init())[0].iconDataUrl).toBeNull();
    });

    it('rejects non-image icon files inside the extension folder', async () => {
      const dir = await loadStoredExtension({ icons: { '48': 'manifest.json' } });
      fs.writeFileSync(path.join(dir, 'secret.txt'), 'local secret');

      expect((await extensions.init())[0].iconDataUrl).toBeNull();

      await loadStoredExtension({ icons: { '48': 'secret.txt' } });
      expect((await extensions.init())[0].iconDataUrl).toBeNull();
    });

    it('rejects icon symlinks that point outside the extension folder', async () => {
      if (process.platform === 'win32') return;
      const outside = path.join(mockUserDataPath, 'outside.png');
      fs.writeFileSync(outside, Buffer.from('89504e470d0a1a0a', 'hex'));
      const dir = await loadStoredExtension({ icons: { '48': 'icon.png' } });
      fs.symlinkSync(outside, path.join(dir, 'icon.png'));

      expect((await extensions.init())[0].iconDataUrl).toBeNull();
    });

    it('loads safe image icons from inside the extension folder', async () => {
      const dir = await loadStoredExtension({ icons: { '48': '/icons/icon.png' } });
      fs.mkdirSync(path.join(dir, 'icons'), { recursive: true });
      const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
      fs.writeFileSync(path.join(dir, 'icons', 'icon.png'), bytes);

      const list = await extensions.init();

      expect(list[0].iconDataUrl).toBe('data:image/png;base64,' + bytes.toString('base64'));
    });
  });

  describe('init', () => {
    it('loads stored extensions and exposes popup and action metadata', async () => {
      const dir = await loadStoredExtension();

      const list = await extensions.init();

      expect(loadExtension).toHaveBeenCalledWith(dir, { allowFileAccess: false });
      expect(list).toEqual([
        {
          id: STORE_ID,
          name: 'uBlock Origin Lite',
          version: '1.2.3',
          description: 'Blocks ads',
          hasAction: true,
          popupPath: 'popup.html',
          iconDataUrl: null,
          source: 'store',
          shopSlug: null
        }
      ]);
      expect(extensions.getDescriptor(STORE_ID)).toMatchObject({ id: STORE_ID });
      expect(extensions.getPopupUrl(STORE_ID)).toBe('chrome-extension://' + STORE_ID + '/popup.html');
    });

    it('returns copies so callers cannot mutate the registry', async () => {
      await loadStoredExtension();
      const list = await extensions.init();

      list[0].name = 'mutated';

      expect(extensions.getDescriptor(STORE_ID).name).toBe('uBlock Origin Lite');
    });

    it('skips folders without a manifest and plain files', async () => {
      const root = path.join(mockUserDataPath, 'extensions');
      fs.mkdirSync(path.join(root, 'empty-folder'), { recursive: true });
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, 'stray.txt'), 'not an extension');

      expect(await extensions.init()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('ignores stored folders whose names are not extension IDs', async () => {
      const root = path.join(mockUserDataPath, 'extensions');
      writeManifest(path.join(root, 'not-an-extension-id'), { name: 'Odd folder', version: '1.0.0' });

      expect(await extensions.init()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('keeps loading other extensions when one fails, and logs the failure', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const brokenId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const goodId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const root = path.join(mockUserDataPath, 'extensions');
      writeManifest(path.join(root, brokenId), { name: 'Broken', version: '1.0.0' });
      writeManifest(path.join(root, goodId), { name: 'Good', version: '1.0.0' });

      loadExtension.mockImplementation(async (dir) => {
        if (dir.endsWith(brokenId)) throw new Error('bad manifest');
        return { id: goodId, name: 'Good', version: '1.0.0', manifest: { name: 'Good', version: '1.0.0' } };
      });

      const list = await extensions.init();

      expect(list.map((ext) => ext.id)).toEqual([goodId]);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to load extension from'),
        'bad manifest'
      );
    });

    it('rejects a stored extension whose loaded ID does not match its folder name', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      await loadStoredExtension();
      loadExtension.mockResolvedValue({
        id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        name: 'Wrong',
        version: '1.0.0',
        manifest: { name: 'Wrong', version: '1.0.0' }
      });

      expect(await extensions.init()).toEqual([]);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to load extension from'),
        expect.stringContaining('Extension ID mismatch')
      );
    });
  });

  describe('service worker API shim', () => {
    const WORKER_SOURCE = 'chrome.webNavigation.onCommitted.addListener(function () {});';

    function storeExtension(background) {
      const dir = path.join(mockUserDataPath, 'extensions', STORE_ID);
      writeManifest(dir, {
        name: 'Bitwarden Password Manager',
        version: '2026.11.0',
        background
      });
      fs.writeFileSync(path.join(dir, 'background.js'), WORKER_SOURCE);
      loadExtension.mockResolvedValue({
        id: STORE_ID,
        name: 'Bitwarden Password Manager',
        version: '2026.11.0',
        manifest: { name: 'Bitwarden Password Manager', version: '2026.11.0' }
      });
      return path.join(dir, 'background.js');
    }

    it('prepends inert APIs so a worker that reads webNavigation can register', async () => {
      const workerPath = storeExtension({ service_worker: 'background.js' });

      await extensions.init();

      const patched = fs.readFileSync(workerPath, 'utf8');
      expect(patched.startsWith(SHIM_MARKER)).toBe(true);
      expect(patched.endsWith(WORKER_SOURCE)).toBe(true);
    });

    it('does not duplicate the shim when the extension is loaded again', async () => {
      const workerPath = storeExtension({ service_worker: 'background.js' });

      await extensions.init();
      const first = fs.readFileSync(workerPath, 'utf8');
      await extensions.init();

      const patched = fs.readFileSync(workerPath, 'utf8');
      expect(patched.split(SHIM_MARKER)).toHaveLength(2);
      expect(patched).toBe(first);
    });

    // Extensions installed by an older Napture keep their shimmed worker on
    // disk. Prepending the new shim left the old one running first (and its
    // retry timers reinstalling it), so password managers stayed on APIs this
    // release fixed - autofill appeared to break after an update.
    it('replaces a shim left by an older release instead of stacking another', async () => {
      const workerPath = storeExtension({ service_worker: 'background.js' });
      const staleBlock = '/* napture-extension-api-shim:v5 */\n' +
        '(function () {\n' +
        'var label = "}";\n' +
        '(function runTabs() { var ready = true; })();\n' +
        '})();\n';
      fs.writeFileSync(workerPath, staleBlock + WORKER_SOURCE);

      await extensions.init();

      const patched = fs.readFileSync(workerPath, 'utf8');
      expect(patched).not.toContain('napture-extension-api-shim:v5');
      expect(patched.split(SHIM_MARKER)).toHaveLength(2);
      expect(patched.startsWith(SHIM_MARKER)).toBe(true);
      expect(patched.endsWith(WORKER_SOURCE)).toBe(true);
    });

    it('strips every stacked shim block and keeps the extension code intact', () => {
      const stale = '/* napture-extension-api-shim:v4 */\n(function () {\nvar a = 1;\n})();\n' +
        '/* napture-extension-api-shim:v7 */\n(function () {\nvar b = "})";\n})();\n';

      expect(extensions.stripBackgroundShim(stale + WORKER_SOURCE)).toBe(WORKER_SOURCE);
      expect(extensions.stripBackgroundShim(WORKER_SOURCE)).toBe(WORKER_SOURCE);
    });

    it('shims Manifest V2 background scripts too', async () => {
      const workerPath = storeExtension({ scripts: ['background.js'] });

      await extensions.init();

      expect(fs.readFileSync(workerPath, 'utf8')).toContain(SHIM_MARKER);
    });

    it('leaves extensions without a background script alone', async () => {
      const workerPath = storeExtension(undefined);

      await extensions.init();

      expect(fs.readFileSync(workerPath, 'utf8')).toBe(WORKER_SOURCE);
    });

    it('ignores a worker path that escapes the extension directory', () => {
      const outside = path.join(mockUserDataPath, 'outside.js');
      fs.writeFileSync(outside, WORKER_SOURCE);
      const dir = path.join(mockUserDataPath, 'extensions', STORE_ID);

      const applied = extensions.shimBackgroundScript(dir, { background: { service_worker: '../outside.js' } });

      expect(applied).toBe(false);
      expect(fs.readFileSync(outside, 'utf8')).toBe(WORKER_SOURCE);
    });
  });

  // Chrome refuses to let a content script replace its own chrome object.
  // Electron allows it, and extensions that wrap the API for protection (Proton
  // Pass does) then lose it and die before drawing their field icon.
  describe('content script chrome guard', () => {
    const CS_SOURCE = 'chrome.runtime.onMessage.addListener(function () {});';

    function storeContentScript(js = ['content/runner.js']) {
      const dir = path.join(mockUserDataPath, 'extensions', STORE_ID);
      writeManifest(dir, { name: 'Proton Pass', version: '1.45.0', content_scripts: [{ matches: ['<all_urls>'], js }] });
      fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'content', 'runner.js'), CS_SOURCE);
      return dir;
    }

    it('locks window.chrome before the content script runs', async () => {
      const dir = storeContentScript();
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));

      extensions.guardContentScripts(dir, manifest);

      const patched = fs.readFileSync(path.join(dir, 'content', 'runner.js'), 'utf8');
      expect(patched.startsWith(extensions.CONTENT_SCRIPT_GUARD_MARKER)).toBe(true);
      expect(patched.endsWith(CS_SOURCE)).toBe(true);
      // The guard has to be a no-op setter, not a read-only property: Chrome
      // ignores the write, while a read-only property makes the extension throw.
      expect(patched).toContain('set: function () {}');
      expect(patched).not.toContain('writable: false');
    });

    it('keeps a single guard across reloads', async () => {
      const dir = storeContentScript();
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));

      extensions.guardContentScripts(dir, manifest);
      const first = fs.readFileSync(path.join(dir, 'content', 'runner.js'), 'utf8');
      extensions.guardContentScripts(dir, manifest);

      expect(fs.readFileSync(path.join(dir, 'content', 'runner.js'), 'utf8')).toBe(first);
      expect(first.split(extensions.CONTENT_SCRIPT_GUARD_MARKER)).toHaveLength(2);
    });

    it('replaces a guard left by an older release', () => {
      const stale = '/* napture-content-script-chrome-guard:v8 */\n(function () {\n  old();\n})();\n' + CS_SOURCE;

      expect(extensions.stripContentScriptGuard(stale)).toBe(CS_SOURCE);
      expect(extensions.stripContentScriptGuard(CS_SOURCE)).toBe(CS_SOURCE);
    });

    it('ignores scripts outside the extension directory', () => {
      const outside = path.join(mockUserDataPath, 'outside.js');
      fs.writeFileSync(outside, CS_SOURCE);
      const dir = path.join(mockUserDataPath, 'extensions', STORE_ID);
      fs.mkdirSync(dir, { recursive: true });

      extensions.guardContentScripts(dir, { content_scripts: [{ js: ['../outside.js', 'missing.js'] }] });

      expect(fs.readFileSync(outside, 'utf8')).toBe(CS_SOURCE);
    });

    it('applies to content scripts when the extension loads', async () => {
      const dir = storeContentScript();
      loadExtension.mockResolvedValue({
        id: STORE_ID,
        name: 'Proton Pass',
        version: '1.45.0',
        manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
      });

      await extensions.init();

      expect(fs.readFileSync(path.join(dir, 'content', 'runner.js'), 'utf8'))
        .toContain(extensions.CONTENT_SCRIPT_GUARD_MARKER);
    });
  });

  describe('extension API shim', () => {
    function loadShim(chrome) {
      const store = {};
      chrome.storage = chrome.storage || {
        local: {
          get: (key, callback) => {
            callback({ [key]: store[key] });
          },
          set: (value) => {
            Object.assign(store, value);
          }
        }
      };
      vm.runInNewContext(SHIM_SOURCE, { chrome, Promise, Proxy, setTimeout });
      return chrome;
    }

    it('fills in the APIs Electron leaves undefined', async () => {
      const chrome = loadShim({});

      expect(() => chrome.webNavigation.onCommitted.addListener(() => {})).not.toThrow();
      expect(chrome.contextMenus.create({ title: 'Fill' })).toEqual(expect.any(String));
      await expect(chrome.sidePanel.open({ windowId: 1 })).resolves.toBeUndefined();
      await expect(chrome.notifications.create({ title: 'Copied' })).resolves.toEqual(expect.any(String));
      await expect(chrome.privacy.network.networkPredictionEnabled.get({}))
        .resolves.toMatchObject({ value: true, levelOfControl: 'controllable_by_this_extension' });
    });

    it('keeps APIs Electron did implement', () => {
      const existing = { onCommitted: { addListener: jest.fn() } };
      const chrome = loadShim({ webNavigation: existing });

      expect(chrome.webNavigation).toBe(existing);
    });
  });

  describe('extension updates', () => {
    it('compares dotted extension versions numerically', () => {
      expect(extensions.compareVersions('1.46.0', '1.45.0')).toBe(1);
      expect(extensions.compareVersions('1.9.0', '1.10.0')).toBe(-1);
      expect(extensions.compareVersions('1.46.0', '1.46')).toBe(0);
      expect(extensions.compareVersions('1.46.1', '1.46.0')).toBe(1);
    });

    it('does not download an extension that is not installed', async () => {
      await expect(extensions.updateFromStore(STORE_ID)).resolves.toBeNull();
    });

    it('skips store checks while the update marker is fresh', async () => {
      await loadStoredExtension();
      await extensions.init();
      const https = require('https');
      const getSpy = jest.spyOn(https, 'get').mockImplementation(() => {
        throw new Error('unexpected network request');
      });
      fs.writeFileSync(path.join(extensions.getExtensionsRoot(), '.last-update-check'), String(Date.now()));

      await expect(extensions.updateAll()).resolves.toEqual([]);
      expect(getSpy).not.toHaveBeenCalled();
    });
  });

  describe('installFromStore', () => {
    it('rejects links and IDs that cannot identify an extension', async () => {
      await expect(extensions.installFromStore('https://example.com/not-an-extension')).rejects.toThrow(
        'Enter a Chrome Web Store link or a 32-character extension ID'
      );
      await expect(extensions.installFromStore('')).rejects.toThrow(
        'Enter a Chrome Web Store link or a 32-character extension ID'
      );
    });

    it('returns the installed descriptor without downloading the extension again', async () => {
      await loadStoredExtension();
      await extensions.init();
      loadExtension.mockClear();

      const descriptor = await extensions.installFromStore(
        'https://chromewebstore.google.com/detail/ublock-origin/' + STORE_ID
      );

      expect(descriptor.id).toBe(STORE_ID);
      expect(loadExtension).not.toHaveBeenCalled();
    });
  });

  describe('installFromZip', () => {
    const { extensionIdFromPublicKey } = require('../../napture/crx-verify');

    function mockZipLoadExtension() {
      loadExtension.mockImplementation(async (dir) => {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
        const id = extensionIdFromPublicKey(Buffer.from(manifest.key, 'base64'));
        return { id, name: manifest.name, version: manifest.version, manifest };
      });
    }

    function writeZip(fileName, entries) {
      const zip = new AdmZip();
      for (const [name, spec] of Object.entries(entries)) {
        const value = spec && typeof spec === 'object' && !Buffer.isBuffer(spec) ? spec : { content: spec };
        const content = value.content === undefined ? '' : value.content;
        const entry = zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'));
        // adm-zip cleans names on add; set the raw name back to test unsafe paths.
        if (value.rawName) entry.entryName = value.rawName;
        if (value.attr !== undefined) entry.attr = value.attr;
      }
      const zipPath = path.join(mockUserDataPath, fileName);
      zip.writeZip(zipPath);
      return zipPath;
    }

    function baseManifest(overrides = {}) {
      return { manifest_version: 3, name: 'Zip Extension', version: '1.0.0', ...overrides };
    }

    function entryDirs() {
      const root = extensions.getExtensionsRoot();
      if (!fs.existsSync(root)) return [];
      return fs.readdirSync(root).filter((name) => name.startsWith('.zip-'));
    }

    beforeEach(() => {
      mockZipLoadExtension();
    });

    describe('readZipManifestInfo', () => {
      it('reads the real name and version without installing anything', () => {
        const zipPath = writeZip('manifest-info.zip', {
          'manifest.json': JSON.stringify(baseManifest({ name: 'Shop Extension', version: '2.4.1' })),
          'script.js': 'run();'
        });

        expect(extensions.readZipManifestInfo(zipPath)).toEqual({ name: 'Shop Extension', version: '2.4.1' });
        expect(loadExtension).not.toHaveBeenCalled();
        expect(entryDirs()).toEqual([]);
      });

      it('reads a manifest inside one top folder', () => {
        const zipPath = writeZip('nested-info.zip', {
          'repo-main/manifest.json': JSON.stringify(baseManifest({ name: 'Nested Shop', version: '1.0.0' }))
        });

        expect(extensions.readZipManifestInfo(zipPath)).toEqual({ name: 'Nested Shop', version: '1.0.0' });
        expect(loadExtension).not.toHaveBeenCalled();
      });

      it('rejects wrong file types and invalid zips with clear errors', () => {
        const textPath = path.join(mockUserDataPath, 'shop.txt');
        fs.writeFileSync(textPath, 'hello');
        const bogus = path.join(mockUserDataPath, 'shop-bogus.zip');
        fs.writeFileSync(bogus, 'not a zip');
        const noManifest = writeZip('shop-nomanifest.zip', { 'readme.txt': 'hello' });
        const badManifest = writeZip('shop-bad.zip', { 'manifest.json': '{not json' });

        expect(() => extensions.readZipManifestInfo(textPath)).toThrow('Choose a .zip file to install');
        expect(() => extensions.readZipManifestInfo('')).toThrow('Choose a .zip file to install');
        expect(() => extensions.readZipManifestInfo(path.join(mockUserDataPath, 'missing.zip')))
          .toThrow('The .zip file could not be found');
        expect(() => extensions.readZipManifestInfo(bogus)).toThrow('not a valid .zip archive');
        expect(() => extensions.readZipManifestInfo(noManifest)).toThrow('no manifest.json');
        expect(() => extensions.readZipManifestInfo(badManifest)).toThrow('invalid manifest.json');
        expect(loadExtension).not.toHaveBeenCalled();
      });
    });

    it('installs a zip whose manifest.json is at the root', async () => {
      const zipPath = writeZip('root.zip', {
        'manifest.json': JSON.stringify(baseManifest()),
        'script.js': 'console.log(1);'
      });

      const ext = await extensions.installFromZip(zipPath);

      expect(ext.id).toMatch(/^[a-p]{32}$/);
      expect(ext.name).toBe('Zip Extension');
      const dir = path.join(extensions.getExtensionsRoot(), ext.id);
      expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(true);
      expect(fs.readFileSync(path.join(dir, 'script.js'), 'utf8')).toBe('console.log(1);');
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      expect(typeof manifest.key).toBe('string');
      expect(fs.existsSync(path.join(dir, '.napture-zip.json'))).toBe(true);
      expect(entryDirs()).toEqual([]);
      expect(extensions.getDescriptor(ext.id)).toMatchObject({ name: 'Zip Extension' });
    });

    it('installs a zip whose manifest.json sits inside one top folder', async () => {
      const zipPath = writeZip('github.zip', {
        'repo-main/': '',
        'repo-main/manifest.json': JSON.stringify(baseManifest({ name: 'Top Folder' })),
        'repo-main/content/runner.js': 'run();'
      });

      const ext = await extensions.installFromZip(zipPath);

      const dir = path.join(extensions.getExtensionsRoot(), ext.id);
      expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'content', 'runner.js'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'repo-main'))).toBe(false);
    });

    it('uses the manifest key to pick the extension ID', async () => {
      const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      const expectedId = extensionIdFromPublicKey(Buffer.from(key, 'base64'));
      const zipPath = writeZip('keyed.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Keyed', key }))
      });

      const ext = await extensions.installFromZip(zipPath);

      expect(ext.id).toBe(expectedId);
      expect(fs.existsSync(path.join(extensions.getExtensionsRoot(), expectedId, 'manifest.json'))).toBe(true);
    });

    it('rejects wrong file types and missing files', async () => {
      const textPath = path.join(mockUserDataPath, 'extension.txt');
      fs.writeFileSync(textPath, 'hello');

      await expect(extensions.installFromZip(textPath)).rejects.toThrow('Choose a .zip file to install');
      await expect(extensions.installFromZip('')).rejects.toThrow('Choose a .zip file to install');
      await expect(extensions.installFromZip(path.join(mockUserDataPath, 'missing.zip')))
        .rejects.toThrow('The .zip file could not be found');
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('rejects a file that is not a valid zip archive', async () => {
      const bogus = path.join(mockUserDataPath, 'bogus.zip');
      fs.writeFileSync(bogus, 'this is not a zip file');

      await expect(extensions.installFromZip(bogus)).rejects.toThrow('not a valid .zip archive');
      expect(entryDirs()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('rejects a zip with no manifest.json', async () => {
      const zipPath = writeZip('nomanifest.zip', { 'readme.txt': 'hello' });

      await expect(extensions.installFromZip(zipPath)).rejects.toThrow('no manifest.json');
      expect(entryDirs()).toEqual([]);
    });

    it('rejects a zip with a bad manifest.json', async () => {
      const badManifests = [
        '{not json',
        JSON.stringify({ manifest_version: 3, name: 'No version' }),
        JSON.stringify({ manifest_version: 4, name: 'Bad version', version: '1.0.0' }),
        JSON.stringify({ manifest_version: 3, name: 'Bad key', version: '1.0.0', key: 'not-a-key' })
      ];
      for (let i = 0; i < badManifests.length; i++) {
        const zipPath = writeZip('bad-' + i + '.zip', { 'manifest.json': badManifests[i] });
        await expect(extensions.installFromZip(zipPath)).rejects.toThrow('invalid manifest.json');
      }
      expect(entryDirs()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('blocks entries that escape the install folder', async () => {
      const unsafeNames = ['../escape.txt', '/absolute.txt', '..\\escape.txt'];
      for (let i = 0; i < unsafeNames.length; i++) {
        const zipPath = writeZip('slip-' + i + '.zip', {
          'manifest.json': JSON.stringify(baseManifest()),
          'safe.txt': { content: 'safe', rawName: unsafeNames[i] }
        });
        await expect(extensions.installFromZip(zipPath)).rejects.toThrow('unsafe path');
      }
      expect(fs.existsSync(path.join(mockUserDataPath, 'escape.txt'))).toBe(false);
      expect(entryDirs()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('skips symlink entries', async () => {
      const zipPath = writeZip('symlink.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Symlinks' })),
        'content.js': 'ok();',
        'link.js': { content: '/etc/passwd', attr: (0o120777 << 16) >>> 0 }
      });

      const ext = await extensions.installFromZip(zipPath);

      const dir = path.join(extensions.getExtensionsRoot(), ext.id);
      expect(fs.existsSync(path.join(dir, 'content.js'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'link.js'))).toBe(false);
      expect(fs.lstatSync(path.join(dir, 'content.js')).isSymbolicLink()).toBe(false);
    });

    it('refuses a zip with too many files and leaves no temp folder', async () => {
      const zipPath = writeZip('many.zip', {
        'manifest.json': JSON.stringify(baseManifest()),
        'one.js': '1;',
        'two.js': '2;'
      });

      await expect(extensions.installFromZip(zipPath, { maxFiles: 2 })).rejects.toThrow('too many files');
      expect(entryDirs()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('refuses a zip whose unpacked size is too large and leaves no temp folder', async () => {
      const manifestText = JSON.stringify(baseManifest());
      const zipPath = writeZip('big.zip', {
        'manifest.json': manifestText,
        'big.bin': Buffer.alloc(4096, 0x41)
      });

      await expect(extensions.installFromZip(zipPath, {
        maxTotalBytes: Buffer.byteLength(manifestText) + 1024
      })).rejects.toThrow('too large');
      expect(entryDirs()).toEqual([]);
      expect(loadExtension).not.toHaveBeenCalled();
    });

    it('replaces an earlier zip install with the same name and keeps its ID', async () => {
      const v1 = writeZip('v1.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Updater', version: '1.0.0' })),
        'script.js': 'v1();'
      });
      const first = await extensions.installFromZip(v1);

      const v2 = writeZip('v2.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Updater', version: '2.0.0' })),
        'script.js': 'v2();'
      });
      const second = await extensions.installFromZip(v2);

      expect(second.id).toBe(first.id);
      expect(second.version).toBe('2.0.0');
      const dir = path.join(extensions.getExtensionsRoot(), first.id);
      expect(fs.readFileSync(path.join(dir, 'script.js'), 'utf8')).toBe('v2();');
      expect(entryDirs()).toEqual([]);
      expect(extensions.list().filter((ext) => ext.name === 'Updater')).toHaveLength(1);
    });

    it('records shop installs, reports shop updates and keeps the ID on update', async () => {
      const v1 = writeZip('tab-notes.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Shop Tool', version: '1.0.0' }))
      });
      const ext = await extensions.installFromZip(v1, { source: 'shop', shopSlug: 'tab-notes' });
      expect(ext.source).toBe('shop');
      expect(ext.shopSlug).toBe('tab-notes');
      expect(extensions.shopInstalledSlugs()).toEqual(['tab-notes']);

      const https = require('https');
      const { EventEmitter } = require('events');
      const getSpy = jest.spyOn(https, 'get').mockImplementation((url, options, cb) => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {};
        res.resume = () => {};
        setImmediate(() => {
          cb(res);
          res.emit('data', Buffer.from(JSON.stringify({ ok: true, slug: 'tab-notes', version: '2.0.0' })));
          res.emit('end');
        });
        return { on: () => {}, setTimeout: () => {}, destroy: () => {} };
      });

      await expect(extensions.checkShopUpdates()).resolves.toEqual([
        { id: ext.id, slug: 'tab-notes', version: '2.0.0', currentVersion: '1.0.0' }
      ]);
      expect(getSpy.mock.calls[0][0]).toBe('https://shop.napture.xyz/api/extensions/tab-notes/version');
      getSpy.mockRestore();

      const v2 = writeZip('tab-notes-v2.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Shop Tool', version: '2.0.0' }))
      });
      const updated = await extensions.installFromZip(v2, {
        source: 'shop',
        shopSlug: 'tab-notes',
        reuseId: ext.id
      });
      expect(updated.id).toBe(ext.id);
      expect(updated.version).toBe('2.0.0');
      expect(updated.source).toBe('shop');
      expect(updated.shopSlug).toBe('tab-notes');
    });

    it('updates shop-installed extensions automatically during updateAll', async () => {
      const v1 = writeZip('auto-shop-v1.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Auto Shop Tool', version: '1.0.0' })),
        'script.js': 'v1();'
      });
      const ext = await extensions.installFromZip(v1, { source: 'shop', shopSlug: 'auto-shop-tool' });

      const v2 = writeZip('auto-shop-v2.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Auto Shop Tool', version: '2.0.0' })),
        'script.js': 'v2();'
      });
      const v2Buffer = fs.readFileSync(v2);
      const https = require('https');
      const { EventEmitter } = require('events');
      const requested = [];
      const getSpy = jest.spyOn(https, 'get').mockImplementation((url, options, cb) => {
        const target = String(url);
        requested.push(target);
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {};
        res.resume = () => {};
        setImmediate(() => {
          cb(res);
          if (target.endsWith('/version')) {
            res.emit('data', Buffer.from(JSON.stringify({ ok: true, slug: 'auto-shop-tool', version: '2.0.0' })));
          } else {
            res.emit('data', v2Buffer);
          }
          res.emit('end');
        });
        return { on: () => {}, setTimeout: () => {}, destroy: () => {} };
      });

      const updated = await extensions.updateAll({ force: true });
      getSpy.mockRestore();

      expect(requested).toEqual([
        'https://shop.napture.xyz/api/extensions/auto-shop-tool/version',
        'https://shop.napture.xyz/api/extensions/auto-shop-tool/zip'
      ]);
      expect(updated).toHaveLength(1);
      expect(updated[0].id).toBe(ext.id);
      expect(updated[0].version).toBe('2.0.0');
      expect(extensions.getDescriptor(ext.id)).toMatchObject({
        version: '2.0.0',
        source: 'shop',
        shopSlug: 'auto-shop-tool'
      });
      const dir = path.join(extensions.getExtensionsRoot(), ext.id);
      expect(fs.readFileSync(path.join(dir, 'script.js'), 'utf8')).toBe('v2();');
    });

    it('does not let the store updater replace a zip-installed extension', async () => {
      const zipPath = writeZip('zip.zip', {
        'manifest.json': JSON.stringify(baseManifest({ name: 'Local Zip' }))
      });
      const ext = await extensions.installFromZip(zipPath);
      const https = require('https');
      const getSpy = jest.spyOn(https, 'get').mockImplementation(() => {
        throw new Error('unexpected network request');
      });

      await expect(extensions.updateFromStore(ext.id)).resolves.toBeNull();
      expect(getSpy).not.toHaveBeenCalled();
    });
  });

  describe('container sessions', () => {
    function containerSession(partition) {
      return require('electron').session.fromPartition('persist:napture-container-' + partition);
    }

    it('loads installed extensions into a container session', async () => {
      const dir = await loadStoredExtension();
      await extensions.init();
      const ses = containerSession('work');

      const loaded = await extensions.addSession(ses);

      expect(loaded).toEqual([STORE_ID]);
      expect(ses.extensions.loadExtension).toHaveBeenCalledWith(dir, { allowFileAccess: false });
    });

    it('loads extensions installed after the container session was registered', async () => {
      await extensions.init();
      const ses = containerSession('banking');
      expect(await extensions.addSession(ses)).toEqual([]);

      const dir = await loadStoredExtension();
      await extensions.init();

      expect(ses.extensions.loadExtension).toHaveBeenCalledWith(dir, { allowFileAccess: false });
    });

    it('does not load the same extension twice into one session', async () => {
      await loadStoredExtension();
      await extensions.init();
      const ses = containerSession('shopping');
      ses.extensions.getExtension.mockReturnValue({ id: STORE_ID });

      expect(await extensions.addSession(ses)).toEqual([STORE_ID]);
      expect(ses.extensions.loadExtension).not.toHaveBeenCalled();
    });

    it('keeps the extension working in other sessions when one session fails', async () => {
      await loadStoredExtension();
      await extensions.init();
      const broken = containerSession('broken');
      broken.extensions.loadExtension.mockRejectedValue(new Error('partition unavailable'));
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      expect(await extensions.addSession(broken)).toEqual([]);
      expect(extensions.getDescriptor(STORE_ID)).not.toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('container session'),
        expect.stringContaining('partition unavailable')
      );
    });

    it('removes the extension from container sessions too', async () => {
      await loadStoredExtension();
      await extensions.init();
      const ses = containerSession('personal');
      await extensions.addSession(ses);

      await extensions.remove(STORE_ID);

      expect(removeExtension).toHaveBeenCalledWith(STORE_ID);
      expect(ses.extensions.removeExtension).toHaveBeenCalledWith(STORE_ID);
    });
  });

  describe('remove', () => {
    it('removes the extension from the session, the registry and disk', async () => {
      const dir = await loadStoredExtension();
      await extensions.init();

      const list = await extensions.remove(STORE_ID);

      expect(removeExtension).toHaveBeenCalledWith(STORE_ID);
      expect(fs.existsSync(dir)).toBe(false);
      expect(extensions.getDescriptor(STORE_ID)).toBeNull();
      expect(list).toEqual([]);
    });

    it('does not touch disk or sessions for an ID that is not installed', async () => {
      const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const dir = path.join(mockUserDataPath, 'extensions', id);
      const marker = path.join(dir, 'manifest.json');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(marker, '{}');

      expect(await extensions.remove(id)).toEqual([]);
      expect(removeExtension).not.toHaveBeenCalled();
      expect(fs.existsSync(marker)).toBe(true);
    });

    it('rejects IDs outside the store ID format and deletes nothing', async () => {
      const victim = path.join(mockUserDataPath, 'victim');
      const marker = path.join(victim, 'keep.txt');
      fs.mkdirSync(victim, { recursive: true });
      fs.writeFileSync(marker, 'keep');

      for (const id of ['../victim', '..', victim, STORE_ID.toUpperCase(), 'z'.repeat(32), STORE_ID + '/../victim']) {
        await expect(extensions.remove(id)).rejects.toThrow('Invalid extension ID');
      }
      expect(removeExtension).not.toHaveBeenCalled();
      expect(fs.readFileSync(marker, 'utf8')).toBe('keep');
    });
  });
});
