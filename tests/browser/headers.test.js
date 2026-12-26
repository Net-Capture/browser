const fs = require('fs');
const path = require('path');
const clientHints = require('../../napture/client-hints');

describe('User-Agent Client Hints', () => {
  const chromiumVersion = '146.0.7680.42';

  function checkUserAgentDataPreload() {
    const tabPreload = fs.readFileSync(path.resolve(__dirname, '../../napture/tab-preload.js'), 'utf8');
    expect(tabPreload).toContain('navigator.userAgentData');
    expect(tabPreload).toContain("brand: 'Google Chrome'");
    expect(tabPreload).toContain('window.chrome.loadTimes');
    expect(tabPreload).toContain('isInternalPage');
  }

  it('builds the low-entropy hints that stock Chrome sends', () => {
    expect(clientHints.buildClientHintHeaders({
      chromiumVersion,
      platform: 'linux'
    })).toEqual({
      'sec-ch-ua': '"Chromium";v="146", "Not_A Brand";v="24", "Google Chrome";v="146"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Linux"'
    });
  });

  it('uses the platform and mobile flag of the side page mobile agent', () => {
    const hints = clientHints.buildClientHintHeaders({
      chromiumVersion,
      platform: 'android',
      mobile: true
    });
    expect(hints['sec-ch-ua-mobile']).toBe('?1');
    expect(hints['sec-ch-ua-platform']).toBe('"Android"');
  });

  it('maps supported desktop platforms and falls back safely', () => {
    expect(clientHints.buildClientHintHeaders({ chromiumVersion, platform: 'win32' })['sec-ch-ua-platform']).toBe('"Windows"');
    expect(clientHints.buildClientHintHeaders({ chromiumVersion, platform: 'darwin' })['sec-ch-ua-platform']).toBe('"macOS"');
    expect(clientHints.buildClientHintHeaders({ chromiumVersion, platform: 'freebsd' })['sec-ch-ua-platform']).toBe('"Unknown"');
  });

  it('adds missing low-entropy hints on HTTPS requests', () => {
    const input = { 'User-Agent': 'Mozilla/5.0 Chrome/146.0.7680.42 Safari/537.36', Accept: '*/*' };
    const output = clientHints.applyClientHints(input, {
      chromiumVersion,
      platform: 'linux',
      secure: true
    });
    expect(output['sec-ch-ua']).toBe('"Chromium";v="146", "Not_A Brand";v="24", "Google Chrome";v="146"');
    expect(output['sec-ch-ua-mobile']).toBe('?0');
    expect(output['sec-ch-ua-platform']).toBe('"Linux"');
    expect(output.Accept).toBe('*/*');
    expect(output['User-Agent']).toBe(input['User-Agent']);
  });

  it('does not add hints to insecure requests', () => {
    const output = clientHints.applyClientHints({ Accept: '*/*' }, {
      chromiumVersion,
      platform: 'linux',
      secure: false
    });
    expect(output['sec-ch-ua']).toBeUndefined();
    expect(output['sec-ch-ua-mobile']).toBeUndefined();
    expect(output['sec-ch-ua-platform']).toBeUndefined();
  });

  it('replaces the Electron brand and supplies Google Chrome when Electron sent Chromium only', () => {
    const electronOnly = clientHints.applyClientHints({
      'sec-ch-ua': '"Not_A Brand";v="24", "Chromium";v="146"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Linux"'
    }, {
      chromiumVersion,
      platform: 'linux',
      secure: true
    });
    expect(electronOnly['sec-ch-ua']).toContain('Google Chrome');
    expect(electronOnly['sec-ch-ua']).not.toContain('Electron');

    const withElectron = clientHints.applyClientHints({
      'Sec-CH-UA': '"Not/A)Brand";v="8", "Chromium";v="146", "Electron";v="46.0.0"',
      'Sec-CH-UA-Full-Version-List': '"Not/A)Brand";v="8.0.0.0", "Chromium";v="146.0.7680.42", "Electron";v="46.0.0"'
    }, {
      chromiumVersion,
      platform: 'win32',
      secure: true
    });
    expect(withElectron['Sec-CH-UA']).toBe('"Chromium";v="146", "Not_A Brand";v="24", "Google Chrome";v="146"');
    expect(withElectron['Sec-CH-UA-Full-Version-List']).toBe('"Chromium";v="146.0.7680.42", "Not_A Brand";v="24.0.0.0", "Google Chrome";v="146.0.7680.42"');
    expect(withElectron['Sec-CH-UA']).not.toContain('Electron');
  });

  it('fixes the full version and keeps high-entropy machine hints', () => {
    const output = clientHints.applyClientHints({
      'sec-ch-ua-full-version': '"46.0.0"',
      'sec-ch-ua-arch': '"x86"',
      'sec-ch-ua-bitness': '"64"',
      'sec-ch-ua-platform-version': '"6.8.0"'
    }, {
      chromiumVersion,
      platform: 'linux',
      secure: true
    });
    expect(output['sec-ch-ua-full-version']).toBe('"146.0.7680.42"');
    expect(output['sec-ch-ua-arch']).toBe('"x86"');
    expect(output['sec-ch-ua-bitness']).toBe('"64"');
    expect(output['sec-ch-ua-platform-version']).toBe('"6.8.0"');
  });

  it('wires the hints into the main process request header hook', () => {
    const mainSource = fs.readFileSync(path.resolve(__dirname, '../../napture/main.js'), 'utf8');
    expect(mainSource).toContain("require('./client-hints')");
    expect(mainSource).toContain('clientHints.applyClientHints(headers');
    expect(mainSource).toContain('isPotentiallyTrustworthyUrl(details.url)');
    expect(mainSource).toContain("mobileAgent ? 'android' : process.platform");
  });

  it('keeps the userAgentData override in tab-preload.js', () => {
    checkUserAgentDataPreload();
  });
});
