const {
  attachLoadFailureHandler,
  recordCertificateFailure
} = require('../../napture/main/load-failure');

function makeContents(id = 7) {
  const listeners = new Map();
  const contents = {
    id,
    destroyed: false,
    loadURL: jest.fn(() => Promise.resolve()),
    isDestroyed() { return this.destroyed; },
    on(event, fn) {
      const list = listeners.get(event) || [];
      list.push(fn);
      listeners.set(event, list);
      return contents;
    },
    emit(event, ...args) {
      for (const fn of (listeners.get(event) || []).slice()) fn(...args);
    }
  };
  return contents;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('browsing surface load failures', () => {
  it('shows the error page once for paired load failure events', async () => {
    const contents = makeContents();
    attachLoadFailureHandler(contents);

    contents.emit('did-fail-provisional-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://missing.example/', true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://missing.example/', true);
    await flush();

    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    expect(contents.loadURL.mock.calls[0][0]).toContain('napture://error/network?');
    expect(decodeURIComponent(contents.loadURL.mock.calls[0][0])).toContain('url=https://missing.example/');
  });

  it('ignores aborted loads, subframes and failures on system pages', async () => {
    const contents = makeContents();
    attachLoadFailureHandler(contents);

    contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/', true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://example.com/frame', false);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'napture://error/network?url=https%3A%2F%2Fexample.com', true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'napture://netwatch?url=https%3A%2F%2Fexample.com', true);
    await flush();

    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('shows the NetWatch warning page when the request guard blocked the load', async () => {
    const contents = makeContents(9);
    const consumeBlockedLoad = jest.fn(() => ({
      first: true,
      decision: { suspicious: true, reason: 'blocklist', domain: 'paypa1.com' }
    }));
    attachLoadFailureHandler(contents, { consumeBlockedLoad });

    contents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'https://paypa1.com/login', true);
    await flush();

    expect(consumeBlockedLoad).toHaveBeenCalledWith(9, 'https://paypa1.com/login');
    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    expect(contents.loadURL.mock.calls[0][0]).toContain('napture://netwatch?');
    expect(contents.loadURL.mock.calls[0][0]).toContain('paypa1.com');
  });

  it('records a certificate failure so Continue anyway works in the system page', async () => {
    const contents = makeContents(12);
    const recordFailure = jest.fn();
    attachLoadFailureHandler(contents, { recordCertificateFailure: recordFailure });

    contents.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', 'https://bad-cert.example/', true);
    await flush();

    expect(recordFailure).toHaveBeenCalledWith(12, 'https://bad-cert.example/');
    expect(decodeURIComponent(contents.loadURL.mock.calls[0][0])).toContain('code=-202');
  });

  it('wraps certificate exception recording safely', () => {
    const certificateExceptions = { recordFailure: jest.fn(() => true) };
    expect(recordCertificateFailure(certificateExceptions, 3, 'https://bad.example/')).toBe(true);
    expect(certificateExceptions.recordFailure).toHaveBeenCalledWith(3, 'https://bad.example/');
    expect(recordCertificateFailure(null, 3, 'https://bad.example/')).toBe(false);
  });
});
