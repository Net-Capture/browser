const { EventEmitter } = require('events');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => require('os').tmpdir()) }
}));

jest.mock('../../napture/db/history', () => ({
  getSetting: jest.fn(() => null),
  setSetting: jest.fn(),
  getAllSettings: jest.fn(() => ({})),
  saveAllSettings: jest.fn()
}));

const {
  PACKAGE_MANAGER_MARKER_PATH,
  APT_UPDATES_MESSAGE,
  DNF_UPDATES_MESSAGE,
  PACMAN_UPDATES_MESSAGE,
  normalizePackageManager,
  packageManagerForInstallKind,
  updateMessageForManager,
  detectPackageManagerMarker,
  detectLinuxPackageOwner,
  detectManagedPackageManager
} = require('../../napture/package-manager');

function mockEmptyReleaseApi() {
  return jest.spyOn(https, 'get').mockImplementation((url, options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = jest.fn();
    req.destroy = jest.fn();
    setImmediate(() => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.setEncoding = jest.fn();
      callback(res);
      setImmediate(() => {
        res.emit('data', '[]');
        res.emit('end');
      });
    });
    return req;
  });
}

describe('package manager marker detection', () => {
  test('normalizes marker values and maps install kinds', () => {
    expect(normalizePackageManager('apt')).toBe('apt');
    expect(normalizePackageManager(' DNF\n')).toBe('dnf');
    expect(normalizePackageManager('pacman')).toBe('pacman');
    expect(normalizePackageManager(' PACMAN\n')).toBe('pacman');
    expect(normalizePackageManager('snap')).toBeNull();
    expect(normalizePackageManager(null)).toBeNull();
    expect(packageManagerForInstallKind('deb')).toBe('apt');
    expect(packageManagerForInstallKind('rpm')).toBe('dnf');
    expect(packageManagerForInstallKind('pacman')).toBe('pacman');
    expect(packageManagerForInstallKind('tar')).toBeNull();
    expect(updateMessageForManager('apt')).toBe(APT_UPDATES_MESSAGE);
    expect(updateMessageForManager('dnf')).toBe(DNF_UPDATES_MESSAGE);
    expect(updateMessageForManager('pacman')).toBe(PACMAN_UPDATES_MESSAGE);
    expect(updateMessageForManager('flatpak')).toBeNull();
  });

  test('reads the apt and dnf markers and ignores unknown values', () => {
    const makeFs = (value) => ({
      existsSync: (target) => target === PACKAGE_MANAGER_MARKER_PATH,
      readFileSync: () => value
    });

    expect(detectPackageManagerMarker({ fs: makeFs('apt\n') })).toBe('apt');
    expect(detectPackageManagerMarker({ fs: makeFs('dnf') })).toBe('dnf');
    expect(detectPackageManagerMarker({ fs: makeFs('pacman\n') })).toBe('pacman');
    expect(detectPackageManagerMarker({ fs: makeFs('snap') })).toBeNull();
    expect(detectPackageManagerMarker({ fs: { existsSync: () => false } })).toBeNull();
    expect(detectPackageManagerMarker({
      fs: { existsSync: () => true, readFileSync: () => { throw new Error('EACCES'); } }
    })).toBeNull();
  });

  test('detectManagedPackageManager only applies to packaged Linux builds', () => {
    const markerFs = {
      existsSync: (target) => target === PACKAGE_MANAGER_MARKER_PATH,
      readFileSync: () => 'apt'
    };
    expect(detectManagedPackageManager({ platform: 'linux', isPackaged: true, fs: markerFs })).toBe('apt');
    expect(detectManagedPackageManager({ platform: 'linux', isPackaged: false, fs: markerFs })).toBeNull();
    expect(detectManagedPackageManager({ platform: 'win32', isPackaged: true, fs: markerFs })).toBeNull();
  });

  test('detectLinuxPackageOwner checks rpm, dpkg-query and pacman', () => {
    const calls = [];
    const execFileSync = (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'dpkg-query') return 'napture: /opt/Napture/napture';
      throw new Error('not owned');
    };

    expect(detectLinuxPackageOwner({ execPath: '/opt/Napture/napture', execFileSync })).toBe('deb');
    expect(calls).toEqual([
      ['rpm', ['-qf', '/opt/Napture/napture']],
      ['dpkg-query', ['-S', '/opt/Napture/napture']]
    ]);

    const pacmanCalls = [];
    const pacmanExec = (cmd, args) => {
      pacmanCalls.push([cmd, args]);
      if (cmd === 'pacman') return '/opt/Napture/napture is owned by napture 0.29.16-1';
      throw new Error('not owned');
    };
    expect(detectLinuxPackageOwner({ execPath: '/opt/Napture/napture', execFileSync: pacmanExec })).toBe('pacman');
    expect(pacmanCalls).toEqual([
      ['rpm', ['-qf', '/opt/Napture/napture']],
      ['dpkg-query', ['-S', '/opt/Napture/napture']],
      ['pacman', ['-Qo', '/opt/Napture/napture']]
    ]);
  });
});

describe('in-app updater is disabled for APT, DNF and pacman installs', () => {
  let tempRoot;
  let httpsSpy;
  let markerFs;

  function loadUpdater(marker, options = {}) {
    jest.resetModules();
    httpsSpy = mockEmptyReleaseApi();
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-package-manager-'));
    fs.mkdirSync(path.join(tempRoot, 'temp'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'userData'), { recursive: true });

    const markerFiles = new Map();
    if (marker !== undefined) markerFiles.set(PACKAGE_MANAGER_MARKER_PATH, marker);
    markerFs = Object.create(fs);
    markerFs.existsSync = (target) => target === PACKAGE_MANAGER_MARKER_PATH
      ? markerFiles.has(target)
      : fs.existsSync(target);
    markerFs.readFileSync = (target, encoding) => target === PACKAGE_MANAGER_MARKER_PATH && markerFiles.has(target)
      ? markerFiles.get(target)
      : fs.readFileSync(target, encoding);

    const handlers = {};
    const settings = {};
    const app = {
      isPackaged: options.isPackaged !== false,
      getVersion: () => '1.0.0',
      getPath: (name) => {
        if (name === 'temp') return path.join(tempRoot, 'temp');
        if (name === 'userData') return path.join(tempRoot, 'userData');
        return tempRoot;
      },
      exit: jest.fn(),
      quit: jest.fn(),
      relaunch: jest.fn()
    };
    const deps = {
      app,
      BrowserWindow: { getAllWindows: () => [] },
      ipcMain: { handle: jest.fn((channel, fn) => { handlers[channel] = fn; }) },
      shell: {},
      dialog: {},
      fs: markerFs,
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
    };
    const api = require('../../napture/main/updater')(deps);
    return { api, handlers };
  }

  afterEach(() => {
    if (httpsSpy) httpsSpy.mockRestore();
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test.each([
    ['apt', APT_UPDATES_MESSAGE],
    ['dnf', DNF_UPDATES_MESSAGE],
    ['pacman', PACMAN_UPDATES_MESSAGE]
  ])('%s installs report the package-manager state without network access', async (manager, message) => {
    const { api, handlers } = loadUpdater(manager);

    expect(handlers['is-flatpak']()).toBe(false);
    expect(handlers['update-manager']()).toBe(manager);
    expect(api.getUpdateManager()).toBe(manager);
    expect(api.getPackageManager()).toBe(manager);

    const result = await handlers['check-for-updates']();
    expect(result).toMatchObject({
      updateAvailable: false,
      updatesDisabled: true,
      reason: 'package-manager',
      updateManager: manager,
      packageManager: manager,
      updateMessage: message,
      channel: 'stable',
      currentVersion: '1.0.0'
    });
    expect(result.flatpak).toBeUndefined();
    expect(httpsSpy).not.toHaveBeenCalled();

    await expect(handlers['install-update']()).resolves.toMatchObject({
      cancelled: true,
      disabled: true,
      reason: 'package-manager',
      message
    });
    await expect(handlers['download-update-package']()).rejects.toThrow(message);
    expect(httpsSpy).not.toHaveBeenCalled();
  });

  test('tarballs and AppImages keep the in-app updater', async () => {
    const { api, handlers } = loadUpdater(undefined);

    expect(handlers['update-manager']()).toBeNull();
    expect(api.getPackageManager()).toBeNull();
    const result = await handlers['check-for-updates']();
    expect(result.updatesDisabled).toBeUndefined();
    expect(httpsSpy).toHaveBeenCalled();
  });

  test('unpackaged builds ignore an installed package marker', async () => {
    const { handlers } = loadUpdater('apt', { isPackaged: false });

    expect(handlers['update-manager']()).toBeNull();
    const result = await handlers['check-for-updates']();
    expect(result.updatesDisabled).toBeUndefined();
    expect(httpsSpy).toHaveBeenCalled();
  });
});

describe('settings and preloads handle package-manager installs', () => {
  test.each([
    ['apt', APT_UPDATES_MESSAGE],
    ['dnf', DNF_UPDATES_MESSAGE],
    ['pacman', PACMAN_UPDATES_MESSAGE]
  ])('%s settings page shows the package-manager message and hides updater controls', (manager, message) => {
    const html = require('../../napture/settings-ui').buildSettingsPage({ packageManager: manager });
    expect(html).toContain(message);
    expect(html).not.toContain('id="btn-check-update"');
    expect(html).not.toContain('id="setting-updateChannel"');
    expect(html).not.toContain('id="setting-autoDownloadUpdates"');
    expect(html).toContain(`"packageManager":"${manager}"`);
    expect(html).toContain(`"deleteNaptureManaged":"${manager}"`);
    expect(html).toMatch(/id="btn-delete-napture"[^>]*\bdisabled\b/);
    expect(html).toContain(`sudo ${manager === 'apt' ? 'apt remove' : manager === 'dnf' ? 'dnf remove' : 'pacman -Rns'} napture`);
    expect(html).toContain('browser data are kept');
  });

  test('flatpak settings page disables Delete Napture and explains how to remove it', () => {
    const html = require('../../napture/settings-ui').buildSettingsPage({ flatpak: true });
    expect(html).toContain('"deleteNaptureManaged":"flatpak"');
    expect(html).toMatch(/id="btn-delete-napture"[^>]*\bdisabled\b/);
    expect(html).toContain('flatpak uninstall xyz.napture.Napture');
    expect(html).toContain('browser data are kept');
  });

  test('other builds keep the updater controls', () => {
    const html = require('../../napture/settings-ui').buildSettingsPage();
    expect(html).toContain('id="btn-check-update"');
    expect(html).toContain('id="setting-updateChannel"');
    expect(html).toContain('id="setting-autoDownloadUpdates"');
    expect(html).toContain('"packageManager":null');
    expect(html).toContain('"deleteNaptureManaged":null');
    expect(html).not.toMatch(/id="btn-delete-napture"[^>]*\bdisabled\b/);
  });

  test('preloads expose getUpdateManager and the UI checks it before updates', () => {
    for (const file of ['preload.js', 'tab-preload.js', 'settings-preload.js']) {
      const source = fs.readFileSync(path.join(ROOT, 'napture', file), 'utf8');
      expect(source).toContain("getUpdateManager: () => ipcRenderer.invoke('update-manager')");
    }
    const renderer = fs.readFileSync(path.join(ROOT, 'napture', 'renderer', 'renderer.js'), 'utf8');
    expect(renderer).toContain('api.getUpdateManager');
    expect(renderer).toContain("api.isFlatpak().then((flatpak) => (flatpak ? 'flatpak' : null))");

    const settingsPage = fs.readFileSync(path.join(ROOT, 'napture', 'pages', 'settings-page.js'), 'utf8');
    expect(settingsPage).toContain("PAGE_DATA.packageManager === 'apt'");
    expect(settingsPage).toContain("PAGE_DATA.packageManager === 'dnf'");
    expect(settingsPage).toContain("PAGE_DATA.packageManager === 'pacman'");

    const main = fs.readFileSync(path.join(ROOT, 'napture', 'main.js'), 'utf8');
    expect(main).toContain('updater.getPackageManager()');
    expect(main).toContain('buildSettingsPage({ devMode: !app.isPackaged, flatpak: runningInFlatpak, packageManager })');
    expect(main).toContain('getPackageManager: () => updater.getPackageManager()');

    const protocol = fs.readFileSync(path.join(ROOT, 'napture', 'protocol-handler.js'), 'utf8');
    expect(protocol).toContain('detectManagedPackageManager({ platform: process.platform, isPackaged: app.isPackaged, fs })');
  });
});

describe('Linux package repository wiring', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  function readScript(name) {
    return fs.readFileSync(path.join(ROOT, 'linux', name), 'utf8');
  }

  test('package config bundles the repo keys and runs the post-install scripts', () => {
    expect(pkg.build.linux.extraResources).toEqual(expect.arrayContaining([
      { from: 'linux/apt', to: 'repo-apt' },
      { from: 'linux/dnf', to: 'repo-dnf' },
      { from: 'linux/pacman', to: 'repo-pacman' }
    ]));
    expect(pkg.build.deb).toMatchObject({
      afterInstall: 'linux/after-install-deb.sh',
      afterRemove: 'linux/after-remove-deb.sh'
    });
    expect(pkg.build.rpm).toMatchObject({
      afterInstall: 'linux/after-install-rpm.sh',
      afterRemove: 'linux/after-remove-rpm.sh'
    });
    expect(pkg.build.pacman).toMatchObject({
      compression: 'zstd',
      afterInstall: 'linux/after-install-pacman.sh',
      afterRemove: 'linux/after-remove-pacman.sh',
      artifactName: 'napture-${version}-${arch}-linux.pkg.tar.zst',
      fpm: ['--after-upgrade', 'linux/after-install-pacman.sh']
    });
    expect(pkg.build.linux.target).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: 'pacman', arch: ['x64', 'arm64'] })
    ]));

    const aptKey = fs.readFileSync(path.join(ROOT, 'linux', 'apt', 'napture-archive-keyring.gpg'));
    expect(aptKey.length).toBeGreaterThan(500);
    const dnfKey = fs.readFileSync(path.join(ROOT, 'linux', 'dnf', 'RPM-GPG-KEY-napture'), 'utf8');
    expect(dnfKey).toContain('-----BEGIN PGP PUBLIC KEY BLOCK-----');
    const pacmanKey = fs.readFileSync(path.join(ROOT, 'linux', 'pacman', 'napture.gpg'), 'utf8');
    expect(pacmanKey).toContain('-----BEGIN PGP PUBLIC KEY BLOCK-----');
    expect(fs.readFileSync(path.join(ROOT, 'linux', 'pacman', 'fingerprint'), 'utf8').trim())
      .toMatch(/^[0-9A-F]{40}$/);
  });

  test('APT post-install adds the repository, selects stable/beta and marks apt', () => {
    const script = readScript('after-install-deb.sh');
    expect(script).toContain('resources="/opt/Napture/resources"');
    expect(script).toContain('dpkg-query -W napture');
    expect(script).toContain('*beta*) channel="beta"');
    expect(script).toContain('repo-apt/napture-archive-keyring.gpg');
    expect(script).toContain('/usr/share/keyrings/napture-archive-keyring.gpg');
    expect(script).toContain('/etc/apt/sources.list.d/napture.list');
    expect(script).toContain('deb [signed-by=/usr/share/keyrings/napture-archive-keyring.gpg] https://apt.napture.xyz/repo $channel main');
    expect(script).toContain("printf '%s\\n' apt > /var/lib/napture/package-manager");
  });

  test.each([
    ['after-install-deb.sh', 'sudo apt install -y curl gnupg'],
    ['after-install-rpm.sh', 'sudo dnf install -y curl gnupg2'],
    ['after-install-pacman.sh', 'sudo pacman -S --needed curl gnupg']
  ])('%s checks dependencies and shows a native message before adding the repository', (name, installHint) => {
    const script = readScript(name);
    const checkIndex = script.indexOf('missing=""');
    const addIndex = script.indexOf('mkdir -p /var/lib/napture');

    expect(checkIndex).toBeGreaterThan(-1);
    expect(addIndex).toBeGreaterThan(checkIndex);
    expect(script).toContain('command -v "$tool"');
    expect(script).toContain('curl gpg');
    expect(script).toContain('Napture cannot start because these dependencies are missing:');
    expect(script).toContain(installHint);
    expect(script).toContain('The Napture');
    expect(script).toContain('repository was not added.');
    expect(script).toContain('logger -t napture');
    expect(script).toContain('zenity');
    expect(script).toContain('kdialog');
    expect(script).toContain('xmessage');
    expect(script).toContain('exit 0');
    expect(script.indexOf('exit 0', checkIndex)).toBeLessThan(addIndex);
  });

  test('APT post-install checks the keyring path and the bundled key before writing the source', () => {
    const script = readScript('after-install-deb.sh');
    expect(script).toContain('[ ! -d /usr/share/keyrings ]');
    expect(script).toContain('repo-apt/napture-archive-keyring.gpg');
    expect(script.indexOf('/usr/share/keyrings')).toBeLessThan(script.indexOf('version="$(dpkg-query'));
  });

  test('APT post-remove removes repository files only on real removal', () => {
    const script = readScript('after-remove-deb.sh');
    expect(script).toContain('remove|purge)');
    expect(script).toContain('/etc/apt/sources.list.d/napture.list');
    expect(script).toContain('/usr/share/keyrings/napture-archive-keyring.gpg');
    expect(script).toContain('/var/lib/napture/package-manager');
    expect(script).not.toContain('upgrade)');
    expect(script).toContain("Browser data in the user's home folder is kept");
    expect(script).toContain('Napture removed. Your browser profile data in ~/.config/Napture was kept.');
    expect(script).not.toMatch(/rm\s+[^\n]*(?:\$HOME|\/home\/|\.config|\.local|userData)/);
  });

  test('DNF post-install adds the repository, selects stable/beta and marks dnf', () => {
    const script = readScript('after-install-rpm.sh');
    expect(script).toContain('resources="/opt/Napture/resources"');
    expect(script).toContain("rpm -q --qf '%{VERSION}' napture");
    expect(script).toContain('*beta*) channel="beta"');
    expect(script).toContain('repo-dnf/RPM-GPG-KEY-napture');
    expect(script).toContain('/etc/pki/rpm-gpg/RPM-GPG-KEY-napture');
    expect(script).toContain('/etc/yum.repos.d/napture.repo');
    expect(script).toContain('baseurl=https://dnf.napture.xyz/repo/$channel/\\$basearch/');
    expect(script).toContain('repo_gpgcheck=1');
    expect(script).toContain("printf '%s\\n' dnf > /var/lib/napture/package-manager");
  });

  test('DNF post-remove removes repository files only on real removal', () => {
    const script = readScript('after-remove-rpm.sh');
    expect(script).toContain('if [ "$1" = "0" ]');
    expect(script).toContain('/etc/yum.repos.d/napture.repo');
    expect(script).toContain('/etc/pki/rpm-gpg/RPM-GPG-KEY-napture');
    expect(script).toContain('/var/lib/napture/package-manager');
    expect(script).toContain("Browser data in the user's home folder is kept");
    expect(script).toContain('Napture removed. Your browser profile data in ~/.config/Napture was kept.');
    expect(script).not.toMatch(/rm\s+[^\n]*(?:\$HOME|\/home\/|\.config|\.local|userData)/);
  });

  test('Pacman post-install adds the repository, selects stable/beta and marks pacman', () => {
    const script = readScript('after-install-pacman.sh');
    expect(script).toContain('resources="/opt/Napture/resources"');
    expect(script).toContain('pacman -Q napture');
    expect(script).toContain('*beta*) channel="beta"');
    expect(script).toContain('repo-pacman/napture.gpg');
    expect(script).toContain('/etc/pacman.d/napture.gpg');
    expect(script).toContain('pacman-key --add /etc/pacman.d/napture.gpg');
    expect(script).toContain('pacman-key --lsign-key');
    expect(script).toContain('/etc/pacman.conf');
    expect(script).toContain('SigLevel = Required DatabaseOptional');
    expect(script).toContain('Server = https://pacman.napture.xyz/repo/%s/$arch');
    expect(script).toContain("printf '%s\\n' pacman > /var/lib/napture/package-manager");
  });

  test('Pacman post-remove removes repository files only on real removal', () => {
    const script = readScript('after-remove-pacman.sh');
    expect(script).toContain('# BEGIN NAPTURE REPOSITORY');
    expect(script).toContain('# END NAPTURE REPOSITORY');
    expect(script).toContain('/etc/pacman.conf');
    expect(script).toContain('/etc/pacman.d/napture.gpg');
    expect(script).toContain('/var/lib/napture/package-manager');
    expect(script).toContain("Browser data in the user's home folder is kept");
    expect(script).toContain('Napture removed. Your browser profile data in ~/.config/Napture was kept.');
    expect(script).not.toMatch(/rm\s+[^\n]*(?:\$HOME|\/home\/|\.config|\.local|userData)/);
  });
});
