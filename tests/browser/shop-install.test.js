'use strict';

const {
  SHOP_HOST,
  MAX_ZIP_BYTES,
  isValidShopSlug,
  parseShopInstallUrl,
  buildShopZipUrl
} = require('../../napture/shop-install');

describe('Napture Extension Shop install helpers', () => {
  describe('parseShopInstallUrl', () => {
    it('matches the install link shape over http and https', () => {
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/ublock-origin/install'))
        .toEqual({ slug: 'ublock-origin' });
      expect(parseShopInstallUrl('http://shop.napture.xyz/extensions/my-ext-2/install'))
        .toEqual({ slug: 'my-ext-2' });
      expect(parseShopInstallUrl('  https://shop.napture.xyz/extensions/a1/install  '))
        .toEqual({ slug: 'a1' });
    });

    it('rejects other hosts and lookalike domains', () => {
      expect(parseShopInstallUrl('https://shop.napture.xyz.evil.com/extensions/foo/install')).toBeNull();
      expect(parseShopInstallUrl('https://sub.shop.napture.xyz/extensions/foo/install')).toBeNull();
      expect(parseShopInstallUrl('https://napture.xyz/extensions/foo/install')).toBeNull();
      expect(parseShopInstallUrl('https://example.com/extensions/foo/install')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz:8443/extensions/foo/install')).toBeNull();
      expect(parseShopInstallUrl('https://user@shop.napture.xyz/extensions/foo/install')).toBeNull();
    });

    it('rejects other paths, queries, hashes and schemes', () => {
      expect(parseShopInstallUrl('https://shop.napture.xyz/')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo/install/')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo/install/extra')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo/install?x=1')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo/install#top')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo/installing')).toBeNull();
      expect(parseShopInstallUrl('napture://shop.napture.xyz/extensions/foo/install')).toBeNull();
      expect(parseShopInstallUrl('javascript:alert(1)')).toBeNull();
      expect(parseShopInstallUrl('')).toBeNull();
      expect(parseShopInstallUrl(null)).toBeNull();
    });

    it('rejects slugs that break [a-z0-9-]+', () => {
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/Foo/install')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo_bar/install')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo%2Fbar/install')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions//install')).toBeNull();
    });

    it('keeps ordinary shop pages loading normally', () => {
      expect(parseShopInstallUrl('https://shop.napture.xyz/')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/extensions/foo')).toBeNull();
      expect(parseShopInstallUrl('https://shop.napture.xyz/api/extensions/foo/zip')).toBeNull();
    });
  });

  describe('isValidShopSlug', () => {
    it('accepts lowercase letters, digits and hyphens', () => {
      expect(isValidShopSlug('ublock-origin')).toBe(true);
      expect(isValidShopSlug('a')).toBe(true);
      expect(isValidShopSlug('ext-123')).toBe(true);
    });

    it('rejects anything else', () => {
      expect(isValidShopSlug('')).toBe(false);
      expect(isValidShopSlug('Upper')).toBe(false);
      expect(isValidShopSlug('under_score')).toBe(false);
      expect(isValidShopSlug('../escape')).toBe(false);
      expect(isValidShopSlug('foo/bar')).toBe(false);
      expect(isValidShopSlug(null)).toBe(false);
      expect(isValidShopSlug(42)).toBe(false);
    });
  });

  describe('buildShopZipUrl', () => {
    it('builds the HTTPS zip URL for a valid slug', () => {
      expect(buildShopZipUrl('ublock-origin'))
        .toBe('https://shop.napture.xyz/api/extensions/ublock-origin/zip');
      expect(buildShopZipUrl('ext-123'))
        .toBe('https://shop.napture.xyz/api/extensions/ext-123/zip');
      expect(SHOP_HOST).toBe('shop.napture.xyz');
    });

    it('returns null for an invalid slug', () => {
      expect(buildShopZipUrl('')).toBeNull();
      expect(buildShopZipUrl('Bad Slug')).toBeNull();
      expect(buildShopZipUrl('../escape')).toBeNull();
      expect(buildShopZipUrl(null)).toBeNull();
    });

    it('uses the 25 MB shop upload limit', () => {
      expect(MAX_ZIP_BYTES).toBe(25 * 1024 * 1024);
    });
  });
});
