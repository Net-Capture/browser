// Napture Extension Shop install link helpers.
// The shop's install button links to
// https://shop.napture.xyz/extensions/<slug>/install and the zip sits at
// https://shop.napture.xyz/api/extensions/<slug>/zip.

'use strict';

const SHOP_HOST = 'shop.napture.xyz';
const SLUG_PATTERN = /^[a-z0-9-]+$/;
const INSTALL_PATH_PATTERN = /^\/extensions\/([a-z0-9-]+)\/install$/;
// Matches the shop upload limit.
const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60 * 1000;

function isValidShopSlug(slug) {
  return typeof slug === 'string' && SLUG_PATTERN.test(slug);
}

// Returns { slug } only for the exact install URL shape on the shop host.
function parseShopInstallUrl(input) {
  let parsed;
  try {
    parsed = new URL(String(input || '').trim());
  } catch (e) {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.hostname.toLowerCase() !== SHOP_HOST) return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  if (parsed.search || parsed.hash) return null;
  const match = INSTALL_PATH_PATTERN.exec(parsed.pathname || '');
  if (!match || !isValidShopSlug(match[1])) return null;
  return { slug: match[1] };
}

function buildShopZipUrl(slug) {
  if (!isValidShopSlug(slug)) return null;
  return `https://${SHOP_HOST}/api/extensions/${slug}/zip`;
}

function buildShopVersionUrl(slug) {
  if (!isValidShopSlug(slug)) return null;
  return `https://${SHOP_HOST}/api/extensions/${slug}/version`;
}

module.exports = {
  SHOP_HOST,
  SLUG_PATTERN,
  MAX_ZIP_BYTES,
  DOWNLOAD_TIMEOUT_MS,
  isValidShopSlug,
  parseShopInstallUrl,
  buildShopZipUrl,
  buildShopVersionUrl
};
