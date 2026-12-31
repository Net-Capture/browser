const fs = require('fs');
const path = require('path');
const {
  createWebAuthnHandler,
  parseWebAuthnRequester,
  relyingPartyAllowed,
  normalizeWebAuthnAccounts,
  buildWebAuthnPromptOptions
} = require('../../napture/main/webauthn');

const EXT_ID = 'a'.repeat(32);
const OTHER_ID = 'b'.repeat(32);

function frame(url, extra = {}) {
  return { url, isDestroyed: () => false, detached: false, ...extra };
}

describe('WebAuthn requester origin checks', () => {
  const installed = (id) => id === EXT_ID;

  test('accepts an http or https site origin and strips the page path', () => {
    expect(parseWebAuthnRequester(frame('https://account.proton.me/passkeys'), { isExtensionInstalled: installed }))
      .toEqual({
        kind: 'site',
        origin: 'https://account.proton.me',
        host: 'account.proton.me',
        url: 'https://account.proton.me/passkeys'
      });
    expect(parseWebAuthnRequester(frame('http://localhost:8080/login')))
      .toMatchObject({ kind: 'site', origin: 'http://localhost:8080', host: 'localhost' });
  });

  test('accepts the real origin of an installed extension page', () => {
    expect(parseWebAuthnRequester(
      frame(`chrome-extension://${EXT_ID}/popup.html`),
      { isExtensionInstalled: installed }
    )).toEqual({
      kind: 'extension',
      origin: `chrome-extension://${EXT_ID}`,
      extensionId: EXT_ID,
      host: EXT_ID,
      url: `chrome-extension://${EXT_ID}/popup.html`
    });
  });

  test('rejects an extension origin that is not installed or has a malformed id', () => {
    expect(parseWebAuthnRequester(
      frame(`chrome-extension://${EXT_ID}/popup.html`),
      { isExtensionInstalled: () => false }
    )).toBeNull();
    expect(parseWebAuthnRequester(
      frame('chrome-extension://not-an-extension-id/popup.html'),
      { isExtensionInstalled: () => true }
    )).toBeNull();
    expect(parseWebAuthnRequester(
      frame(`chrome-extension://${EXT_ID}:1234/popup.html`),
      { isExtensionInstalled: () => true }
    )).toBeNull();
  });

  test('rejects every other scheme, credentials in the URL and dead frames', () => {
    const options = { isExtensionInstalled: installed };
    const badUrls = [
      'file:///tmp/page.html',
      'data:text/html,<p>x</p>',
      'about:blank',
      'napture://settings',
      'javascript:alert(1)',
      'https://user:pass@example.com/',
      'not a url',
      ''
    ];
    for (const url of badUrls) {
      expect(parseWebAuthnRequester(frame(url), options)).toBeNull();
    }
    expect(parseWebAuthnRequester(null, options)).toBeNull();
    expect(parseWebAuthnRequester({ url: 'https://example.com', isDestroyed: () => true }, options)).toBeNull();
    expect(parseWebAuthnRequester({ url: 'https://example.com', detached: true }, options)).toBeNull();
  });

  test('only accepts a relying party that belongs to the requesting origin', () => {
    const site = parseWebAuthnRequester(frame('https://login.example.com/passkey'));
    expect(relyingPartyAllowed(site, 'login.example.com')).toBe(true);
    expect(relyingPartyAllowed(site, 'example.com')).toBe(true);
    expect(relyingPartyAllowed(site, 'EXAMPLE.COM.')).toBe(true);
    expect(relyingPartyAllowed(site, '')).toBe(true);
    expect(relyingPartyAllowed(site, 'other.example.com')).toBe(false);
    expect(relyingPartyAllowed(site, 'evil.com')).toBe(false);
    expect(relyingPartyAllowed(site, 'com')).toBe(false);
    expect(relyingPartyAllowed(site, 'example.com.evil.com')).toBe(false);

    const extension = parseWebAuthnRequester(
      frame(`chrome-extension://${EXT_ID}/settings.html`),
      { isExtensionInstalled: installed }
    );
    expect(relyingPartyAllowed(extension, EXT_ID)).toBe(true);
    expect(relyingPartyAllowed(extension, `chrome-extension://${EXT_ID}`)).toBe(true);
    expect(relyingPartyAllowed(extension, OTHER_ID)).toBe(false);
    expect(relyingPartyAllowed(extension, 'example.com')).toBe(false);
    expect(relyingPartyAllowed(null, EXT_ID)).toBe(false);
  });
});

describe('WebAuthn account labels and prompt options', () => {
  test('keeps valid accounts, removes duplicates and fills in labels', () => {
    const accounts = normalizeWebAuthnAccounts([
      { credentialId: 'cred-1', displayName: 'Asumi Chan', userName: 'asumi@example.com' },
      { credentialId: 'cred-1', displayName: 'Duplicate' },
      { credentialId: 'cred-2', name: 'Second' },
      { credentialId: 'cred-3', userName: 'user@example.com' },
      { credentialId: '', displayName: 'No id' },
      null,
      'not an object'
    ]);
    expect(accounts).toEqual([
      { credentialId: 'cred-1', label: 'Asumi Chan', userName: 'asumi@example.com', detail: 'asumi@example.com' },
      { credentialId: 'cred-2', label: 'Second', userName: 'Second', detail: '' },
      { credentialId: 'cred-3', label: 'user@example.com', userName: 'user@example.com', detail: '' }
    ]);
    expect(normalizeWebAuthnAccounts([{ credentialId: 'only' }]))
      .toEqual([{ credentialId: 'only', label: 'Passkey 1', userName: '', detail: '' }]);
    expect(normalizeWebAuthnAccounts(null)).toEqual([]);
  });

  test('builds a prompt with every account button and a cancel choice', () => {
    const options = buildWebAuthnPromptOptions({
      relyingPartyId: 'example.com',
      originLabel: 'https://example.com',
      accounts: normalizeWebAuthnAccounts([
        { credentialId: 'cred-1', displayName: 'Asumi', userName: 'asumi@example.com' },
        { credentialId: 'cred-2', displayName: 'Work' }
      ])
    });
    expect(options.buttons).toEqual(['Asumi', 'Work', 'Cancel']);
    expect(options.defaultId).toBe(0);
    expect(options.cancelId).toBe(2);
    expect(options.message).toContain('example.com');
    expect(options.detail).toContain('https://example.com');
    expect(options.detail).toContain('Asumi (asumi@example.com)');
  });
});

describe('WebAuthn session handler', () => {
  function makeHandler(overrides = {}) {
    const replies = [];
    const prompts = [];
    const parentWin = { isDestroyed: () => false, focus: jest.fn(), restore: jest.fn(), isMinimized: () => false };
    const contents = { id: 7 };
    const handler = createWebAuthnHandler({
      webContentsFromFrame: () => contents,
      getWindowFromWebContents: () => parentWin,
      isExtensionInstalled: (id) => id === EXT_ID,
      showAccountPrompt: (win, request) => {
        prompts.push({ win, request });
        return Promise.resolve(overrides.choose ? overrides.choose(request) : request.accounts[0].credentialId);
      },
      dialog: { showMessageBox: jest.fn() },
      ...overrides
    });
    const callback = (...args) => replies.push(args);
    return { handler, replies, prompts, parentWin, contents, callback };
  }

  function detailsFor(url, extra = {}) {
    return {
      frame: frame(url),
      relyingPartyId: 'example.com',
      accounts: [{ credentialId: 'cred-1', displayName: 'Asumi' }, { credentialId: 'cred-2', displayName: 'Work' }],
      ...extra
    };
  }

  test('returns the chosen credential for a site frame to the requesting frame', async () => {
    const { handler, replies, prompts, parentWin, contents, callback } = makeHandler();
    handler.handleSelectAccount({}, detailsFor('https://example.com/passkey'), callback);
    await new Promise((resolve) => setImmediate(resolve));

    expect(prompts).toHaveLength(1);
    expect(prompts[0].win).toBe(parentWin);
    expect(prompts[0].request.originLabel).toBe('https://example.com');
    expect(replies).toEqual([['cred-1']]);
  });

  test('allows an installed extension page and uses its extension id as default relying party', async () => {
    const { handler, replies, prompts, callback } = makeHandler();
    handler.handleSelectAccount(
      {},
      detailsFor(`chrome-extension://${EXT_ID}/popup.html`, { relyingPartyId: '', accounts: [{ credentialId: 'ext-cred' }] }),
      callback
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(prompts).toHaveLength(1);
    expect(prompts[0].request.relyingPartyId).toBe(EXT_ID);
    expect(prompts[0].request.originLabel).toBe('extension ' + EXT_ID);
    expect(replies).toEqual([['ext-cred']]);
  });

  test('rejects a file page, an unknown extension, a matching-origin mismatch and empty accounts without prompting', async () => {
    const cases = [
      detailsFor('file:///tmp/page.html'),
      detailsFor(`chrome-extension://${OTHER_ID}/popup.html`, { relyingPartyId: OTHER_ID }),
      detailsFor('https://example.com/page', { relyingPartyId: 'evil.com' }),
      detailsFor('https://example.com/page', { accounts: [] }),
      detailsFor(`chrome-extension://${EXT_ID}/popup.html`, { relyingPartyId: 'example.com' })
    ];
    for (const details of cases) {
      const { handler, replies, prompts, callback } = makeHandler();
      handler.handleSelectAccount({}, details, callback);
      await new Promise((resolve) => setImmediate(resolve));
      expect(prompts).toHaveLength(0);
      expect(replies).toEqual([[]]);
    }
  });

  test('cancels when the user cancels the prompt', async () => {
    const { handler, replies, callback } = makeHandler({ choose: () => null });
    handler.handleSelectAccount({}, detailsFor('https://example.com/'), callback);
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies).toEqual([[]]);
  });

  test('never returns a credential id that was not in the request', async () => {
    const { handler, replies, callback } = makeHandler({ choose: () => 'other-credential' });
    handler.handleSelectAccount({}, detailsFor('https://example.com/'), callback);
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies).toEqual([[]]);
  });

  test('cancels if the frame navigated to another origin while the prompt was open', async () => {
    const details = detailsFor('https://example.com/');
    const { handler, replies, callback } = makeHandler({
      choose: () => {
        details.frame.url = 'https://evil.com/';
        return 'cred-1';
      }
    });
    handler.handleSelectAccount({}, details, callback);
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies).toEqual([[]]);
  });

  test('cancels if the frame was destroyed while the prompt was open', async () => {
    const details = detailsFor('https://example.com/');
    const { handler, replies, callback } = makeHandler({
      choose: () => {
        details.frame.isDestroyed = () => true;
        return 'cred-1';
      }
    });
    handler.handleSelectAccount({}, details, callback);
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies).toEqual([[]]);
  });

  test('attaches one listener per session and answers the Electron event', async () => {
    const handlers = [];
    const session = {
      on: jest.fn((name, fn) => handlers.push({ name, fn }))
    };
    const { handler, replies, callback } = makeHandler();
    expect(handler.attachSession(session)).toBe(true);
    expect(handler.attachSession(session)).toBe(true);
    expect(session.on).toHaveBeenCalledTimes(1);
    expect(handlers[0].name).toBe('select-webauthn-account');

    handlers[0].fn({}, detailsFor('https://example.com/'), callback);
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies).toEqual([['cred-1']]);
    expect(handler.attachSession(null)).toBe(false);
  });

  test('shows a focused modal native dialog on the owning browser window', async () => {
    const replies = [];
    const showMessageBox = jest.fn(async () => ({ response: 1 }));
    const parentWin = {
      isDestroyed: () => false,
      isMinimized: () => true,
      restore: jest.fn(),
      focus: jest.fn()
    };
    const handler = createWebAuthnHandler({
      webContentsFromFrame: () => ({}),
      getWindowFromWebContents: () => parentWin,
      isExtensionInstalled: (id) => id === EXT_ID,
      dialog: { showMessageBox }
    });
    handler.handleSelectAccount({}, detailsFor('https://example.com/'), (...args) => replies.push(args));
    await new Promise((resolve) => setImmediate(resolve));

    expect(parentWin.restore).toHaveBeenCalled();
    expect(parentWin.focus).toHaveBeenCalled();
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    expect(showMessageBox.mock.calls[0][0]).toBe(parentWin);
    expect(showMessageBox.mock.calls[0][1].buttons).toEqual(['Asumi', 'Work', 'Cancel']);
    expect(replies).toEqual([['cred-2']]);
  });

  test('native dialog cancel and missing parent window still settle exactly once', async () => {
    const replies = [];
    const showMessageBox = jest.fn(async () => ({ response: 2 }));
    const handler = createWebAuthnHandler({
      webContentsFromFrame: () => null,
      getWindowFromWebContents: () => null,
      dialog: { showMessageBox }
    });
    handler.handleSelectAccount({}, detailsFor('https://example.com/'), (...args) => replies.push(args));
    await new Promise((resolve) => setImmediate(resolve));
    expect(showMessageBox.mock.calls[0]).toHaveLength(1);
    expect(replies).toEqual([[]]);
  });
});

describe('main process WebAuthn wiring', () => {
  const mainSource = fs.readFileSync(path.resolve(__dirname, '../../napture/main.js'), 'utf8');

  test('registers the handler on the default session and every container and extension session', () => {
    expect(mainSource).toContain("const { createWebAuthnHandler } = require('./main/webauthn')");
    expect(mainSource).toMatch(/function configureSession\(targetSession[\s\S]*?webAuthnHandler\.attachSession\(targetSession\)/);
    expect(mainSource).toMatch(/configureContainerSession = \(targetSession\) => configureSession\(targetSession, false\)/);
    expect(mainSource).toMatch(/function ensureContainerSessionConfigured[\s\S]*?configureContainerSession\(sess\)[\s\S]*?registerExtensionsForSession\(sess\)/);
  });

  test('checks the requesting extension is installed before allowing its origin', () => {
    expect(mainSource).toMatch(/isExtensionInstalled: \(extensionId\) =>[\s\S]*?extensionHost\.getDescriptor\(extensionId\)/);
  });
});
