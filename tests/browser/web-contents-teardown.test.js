const { closeWebContents } = require('../../napture/main/web-contents-teardown');

describe('closeWebContents', () => {
  test('uses close() instead of the no-op Electron destroy()', () => {
    const webContents = {
      isDestroyed: jest.fn(() => false),
      close: jest.fn(),
      destroy: jest.fn()
    };

    expect(closeWebContents(webContents)).toBe(true);
    expect(webContents.close).toHaveBeenCalledTimes(1);
    expect(webContents.destroy).not.toHaveBeenCalled();
  });

  test('falls back to destroy() for test doubles and older runtimes', () => {
    const webContents = {
      isDestroyed: jest.fn(() => false),
      destroy: jest.fn()
    };

    expect(closeWebContents(webContents)).toBe(true);
    expect(webContents.destroy).toHaveBeenCalledTimes(1);
  });

  test('skips contents that are already destroyed or missing', () => {
    const destroyed = { isDestroyed: () => true, close: jest.fn(), destroy: jest.fn() };

    expect(closeWebContents(destroyed)).toBe(false);
    expect(closeWebContents(null)).toBe(false);
    expect(destroyed.close).not.toHaveBeenCalled();
    expect(destroyed.destroy).not.toHaveBeenCalled();
  });
});
