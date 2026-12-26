// WebAuthn passkey account selection for every browser session.
// Electron cancels a discoverable-credential request with NotAllowedError when
// no session listens to 'select-webauthn-account'. This handler answers that
// event for web pages and extension pages, after checking that the requesting
// frame is a real web origin or an installed chrome-extension page, and shows a
// focused modal prompt so the user chooses which passkey to return.

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/i;

// A frame is still the live frame that started the request. A destroyed or
// detached frame must never be answered with a credential.
function frameIsUsable(frame) {
  if (!frame || typeof frame !== 'object') return false;
  try {
    if (typeof frame.isDestroyed === 'function' && frame.isDestroyed()) return false;
    if (frame.detached === true) return false;
  } catch (e) {
    return false;
  }
  return true;
}

// Returns the real origin of the requesting frame, or null.
// Only http/https sites and installed chrome-extension pages are allowed.
// file:, data:, about:, napture: and unknown schemes are refused.
function parseWebAuthnRequester(frame, options = {}) {
  if (!frameIsUsable(frame)) return null;
  let raw = '';
  try {
    raw = typeof frame.url === 'string' ? frame.url : '';
  } catch (e) {
    return null;
  }
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (e) {
    return null;
  }
  if (parsed.username || parsed.password) return null;

  if (parsed.protocol === 'chrome-extension:') {
    if (parsed.port) return null;
    const id = String(parsed.hostname || '').toLowerCase();
    if (!EXTENSION_ID_PATTERN.test(id)) return null;
    const installed = typeof options.isExtensionInstalled === 'function'
      ? Boolean(options.isExtensionInstalled(id))
      : false;
    if (!installed) return null;
    return {
      kind: 'extension',
      origin: 'chrome-extension://' + id,
      extensionId: id,
      host: id,
      url: raw
    };
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (!parsed.hostname) return null;
    return {
      kind: 'site',
      origin: parsed.origin,
      host: parsed.hostname.toLowerCase(),
      url: raw
    };
  }

  return null;
}

// The relying party must belong to the origin that started the request:
// its own host, a parent domain of it, or its own extension id.
function relyingPartyAllowed(requester, relyingPartyId) {
  if (!requester) return false;
  const rpId = typeof relyingPartyId === 'string'
    ? relyingPartyId.trim().toLowerCase().replace(/\.$/, '')
    : '';
  if (!rpId) return true;
  if (requester.kind === 'extension') {
    return rpId === requester.extensionId || rpId === requester.origin;
  }
  const host = String(requester.host || '').toLowerCase();
  if (!host) return false;
  if (rpId === host) return true;
  if (!rpId.includes('.')) return false;
  return host.endsWith('.' + rpId);
}

function firstAccountText() {
  for (let i = 0; i < arguments.length; i++) {
    const value = arguments[i];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

// Keep only accounts with a usable credential id, and label them for the prompt.
function normalizeWebAuthnAccounts(accounts) {
  if (!Array.isArray(accounts)) return [];
  const seen = new Set();
  const list = [];
  for (const account of accounts) {
    if (!account || typeof account !== 'object') continue;
    const credentialId = typeof account.credentialId === 'string' ? account.credentialId : '';
    if (!credentialId || seen.has(credentialId)) continue;
    seen.add(credentialId);
    const displayName = firstAccountText(account.displayName, account.userDisplayName, account.name);
    const userName = firstAccountText(account.userName, account.name);
    const label = displayName || userName || ('Passkey ' + (list.length + 1));
    list.push({
      credentialId,
      label,
      userName,
      detail: userName && userName !== label ? userName : ''
    });
  }
  return list;
}

function buildWebAuthnPromptOptions(request) {
  const accounts = request && Array.isArray(request.accounts) ? request.accounts : [];
  const buttons = accounts.map((account) => account.label).concat('Cancel');
  const lines = accounts.map((account, index) => {
    const suffix = account.detail ? ' (' + account.detail + ')' : '';
    return (index + 1) + '. ' + account.label + suffix;
  });
  return {
    type: 'question',
    buttons,
    defaultId: 0,
    cancelId: accounts.length,
    noLink: true,
    title: 'Choose a passkey',
    message: 'Choose a passkey for ' + (request.relyingPartyId || request.originLabel),
    detail: 'Request from ' + request.originLabel + '\n\n' + lines.join('\n')
  };
}

function createWebAuthnHandler(deps = {}) {
  const attachedSessions = new WeakSet();
  const getFrameContents = typeof deps.webContentsFromFrame === 'function'
    ? deps.webContentsFromFrame
    : () => null;
  const getWindowFromWebContents = typeof deps.getWindowFromWebContents === 'function'
    ? deps.getWindowFromWebContents
    : () => null;
  const isExtensionInstalled = typeof deps.isExtensionInstalled === 'function'
    ? deps.isExtensionInstalled
    : () => false;

  // The prompt is a modal native dialog on the browser window that owns the
  // requesting frame, so it opens above that window and gets keyboard focus.
  function showAccountPrompt(parentWin, request) {
    if (typeof deps.showAccountPrompt === 'function') {
      return deps.showAccountPrompt(parentWin, request);
    }
    const options = buildWebAuthnPromptOptions(request);
    let pending;
    if (parentWin && typeof parentWin.isDestroyed === 'function' && !parentWin.isDestroyed()) {
      try {
        if (typeof parentWin.isMinimized === 'function' && parentWin.isMinimized() && typeof parentWin.restore === 'function') {
          parentWin.restore();
        }
      } catch (e) {}
      try { if (typeof parentWin.focus === 'function') parentWin.focus(); } catch (e) {}
      pending = deps.dialog.showMessageBox(parentWin, options);
    } else {
      pending = deps.dialog.showMessageBox(options);
    }
    return Promise.resolve(pending).then((result) => {
      const response = result && result.response;
      if (typeof response !== 'number' || response < 0 || response >= request.accounts.length) return null;
      return request.accounts[response].credentialId;
    });
  }

  function handleSelectAccount(event, details, callback) {
    let settled = false;
    const reply = (credentialId) => {
      if (settled) return;
      settled = true;
      try {
        if (typeof credentialId === 'string' && credentialId) callback(credentialId);
        else callback();
      } catch (e) {}
    };

    try {
      if (typeof callback !== 'function') return;
      const frame = details && details.frame;
      const requesterOptions = { isExtensionInstalled };
      const requester = parseWebAuthnRequester(frame, requesterOptions);
      if (!requester) return reply(null);
      if (!relyingPartyAllowed(requester, details && details.relyingPartyId)) return reply(null);

      const accounts = normalizeWebAuthnAccounts(details && details.accounts);
      if (accounts.length === 0) return reply(null);

      const relyingPartyId = typeof details.relyingPartyId === 'string' && details.relyingPartyId.trim()
        ? details.relyingPartyId.trim()
        : requester.host;
      const request = {
        relyingPartyId,
        originLabel: requester.kind === 'extension'
          ? 'extension ' + requester.extensionId
          : requester.origin,
        accounts
      };

      let contents = null;
      try { contents = getFrameContents(frame); } catch (e) { contents = null; }
      let parentWin = null;
      try {
        if (contents) parentWin = getWindowFromWebContents(contents);
      } catch (e) {
        parentWin = null;
      }

      Promise.resolve(showAccountPrompt(parentWin, request)).then((selectedId) => {
        // The frame may have navigated or closed while the prompt was open.
        // Answer only if it is still the same live origin and the chosen id
        // belongs to this request.
        const current = parseWebAuthnRequester(frame, requesterOptions);
        if (!current || current.kind !== requester.kind || current.origin !== requester.origin) {
          return reply(null);
        }
        if (!selectedId || !accounts.some((account) => account.credentialId === selectedId)) {
          return reply(null);
        }
        reply(selectedId);
      }).catch(() => reply(null));
    } catch (e) {
      reply(null);
    }
  }

  // Registers the WebAuthn listener on a session. Safe to call more than once
  // for the same session, and covers the default session, container sessions
  // and any session that hosts extension popups or views.
  function attachSession(targetSession) {
    if (!targetSession || typeof targetSession.on !== 'function') return false;
    if (attachedSessions.has(targetSession)) return true;
    attachedSessions.add(targetSession);
    targetSession.on('select-webauthn-account', handleSelectAccount);
    return true;
  }

  return { attachSession, handleSelectAccount };
}

module.exports = {
  createWebAuthnHandler,
  parseWebAuthnRequester,
  relyingPartyAllowed,
  normalizeWebAuthnAccounts,
  buildWebAuthnPromptOptions
};
