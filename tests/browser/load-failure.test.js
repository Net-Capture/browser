'use strict';

const {
  attachLoadFailureHandler,
  isIgnoredFailure,
  recordCertificateFailure
} = require('../../napture/main/load-failure');

function makeEmitter(target = {}) {
  const listeners = new Map();
  target.on = (event, fn) => {
    const list = listeners.get(event) || [];
    list.push(fn);
    listeners.set(event, list);
    return target;
  };
  target.removeListener = (event, fn) => {
    const list = listeners.get(event) || [];
    const index = list.indexOf(fn);
    if (index !== -1) list.splice(index, 1);
    return target;
  };
  target.emit = (event, ...args) => {
    for (const fn of (listeners.get(event) || []).slice()) fn(...args);
  };
  return target;
}

function makeContents(extra = {}) {
  return makeEmitter(Object.assign({
    id: 99,
    destroyed: false,
    loadURL: jest.fn(() => Promise.resolve()),
    isDestroyed() { return this.destroyed; }
  }, extra));
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('shared load failure handling', () => {
  it('loads the error page once for paired failure events', async () => {
    const contents = makeContents();
    attachLoadFailureHandler(contents, { schedule: (fn) => fn() });

    contents.emit('did-fail-provisional-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/page', true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/page', true);

    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    const target = contents.loadURL.mock.calls[0][0];
    expect(target).toContain('napture://error/network?');
    expect(target).toContain('url=https%3A%2F%2Fdown.example%2Fpage');
    expect(target).toContain('code=-105');
  });

  it('ignores aborted, subframe, warming, blank and system-page failures', () => {
    expect(isIgnoredFailure(-3, 'https://down.example/', true)).toBe(true);
    expect(isIgnoredFailure(-105, 'https://down.example/', false)).toBe(true);
    expect(isIgnoredFailure(-105, 'about:blank', true)).toBe(true);
    expect(isIgnoredFailure(-105, 'napture://error/network?url=x', true)).toBe(true);
    expect(isIgnoredFailure(-105, 'napture://netwatch?url=x', true)).toBe(true);
    expect(isIgnoredFailure(-105, '', true)).toBe(true);
    expect(isIgnoredFailure(-105, 'https://down.example/', true, { _isWarmingUp: true })).toBe(true);

    const contents = makeContents();
    attachLoadFailureHandler(contents, { schedule: (fn) => fn() });
    contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://down.example/', true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/', false);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'napture://error/network?url=x', true);
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('loads the NetWatch warning page for a blocked request', async () => {
    const contents = makeContents();
    const consumeBlockedLoad = jest.fn(() => ({
      first: true,
      decision: { reason: 'blocklist', domain: 'bad.example' }
    }));
    attachLoadFailureHandler(contents, { consumeBlockedLoad, schedule: (fn) => fn() });

    contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://bad.example/', true);
    // ERR_ABORTED is ignored by design; a real blocked navigation fails with -2.
    contents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'https://bad.example/', true);

    expect(consumeBlockedLoad).toHaveBeenCalledWith('https://bad.example/');
    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    const target = contents.loadURL.mock.calls[0][0];
    expect(target).toContain('napture://netwatch?');
    expect(target).toContain('url=https%3A%2F%2Fbad.example%2F');
    expect(target).toContain('domain=bad.example');
  });

  it('does not repeat a NetWatch warning after the first failure event', () => {
    const contents = makeContents();
    const consumeBlockedLoad = jest.fn(() => ({
      first: false,
      decision: { reason: 'blocklist', domain: 'bad.example' }
    }));
    attachLoadFailureHandler(contents, { consumeBlockedLoad, schedule: (fn) => fn() });

    contents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'https://bad.example/', true);
    expect(consumeBlockedLoad).toHaveBeenCalledTimes(1);
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('records certificate failures before loading the certificate error page', () => {
    const contents = makeContents();
    const record = jest.fn();
    attachLoadFailureHandler(contents, { recordCertificateFailure: record, schedule: (fn) => fn() });

    contents.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', 'https://bad-cert.example/', true);

    expect(record).toHaveBeenCalledWith('https://bad-cert.example/');
    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    expect(contents.loadURL.mock.calls[0][0]).toContain('napture://error/network?');
  });

  it('resets dedupe on a new main-frame navigation', () => {
    const contents = makeContents();
    attachLoadFailureHandler(contents, { schedule: (fn) => fn() });

    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/', true);
    contents.emit('did-start-navigation', {}, 'https://down.example/', false, true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://down.example/', true);

    expect(contents.loadURL).toHaveBeenCalledTimes(2);
  });

  it('records a certificate failure through the safe wrapper', () => {
    const store = { recordFailure: jest.fn(() => true) };
    expect(recordCertificateFailure(store, { id: 7 }, 'https://bad.example/')).toBe(true);
    expect(store.recordFailure).toHaveBeenCalledWith(7, 'https://bad.example/');
    expect(recordCertificateFailure(null, 7, 'https://bad.example/')).toBe(false);
    expect(recordCertificateFailure(store, {}, 'https://bad.example/')).toBe(false);
    expect(recordCertificateFailure(store, 7, '')).toBe(false);
  });
});
