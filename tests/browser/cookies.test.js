describe('Cookie permissions', () => {
  function checkPermission(permission, blockCookiesSetting = 'incognito') {
    const allowedPermissions = [
      'media', 'display-capture', 'notifications', 'fullscreen', 'pointerLock',
      'clipboard-read', 'clipboard-write', 'clipboard-sanitized-write',
      'storage-access', 'top-level-storage-access', 'idle-detection', 'window-management'
    ];
    if (permission === 'storage-access' || permission === 'top-level-storage-access') {
      if (blockCookiesSetting === 'all') {
        return false;
      }
      return true;
    }
    return allowedPermissions.includes(permission);
  }

  it('grants storage-access and top-level-storage-access when blockCookies is allow', () => {
    expect(checkPermission('storage-access', 'allow')).toBe(true);
    expect(checkPermission('top-level-storage-access', 'allow')).toBe(true);
  });

  it('grants storage-access when blockCookies is incognito (default)', () => {
    expect(checkPermission('storage-access', 'incognito')).toBe(true);
    expect(checkPermission('top-level-storage-access', 'incognito')).toBe(true);
  });

  it('blocks storage-access when blockCookies is all', () => {
    expect(checkPermission('storage-access', 'all')).toBe(false);
    expect(checkPermission('top-level-storage-access', 'all')).toBe(false);
  });
});
