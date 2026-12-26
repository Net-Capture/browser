// User-Agent Client Hints for the network layer.
//
// Electron omits the low-entropy hints (Sec-CH-UA, Sec-CH-UA-Mobile,
// Sec-CH-UA-Platform) on many requests, and the hints it does send use only
// the Chromium brand. A User-Agent that names Chrome while the client hints
// are missing or name another brand is treated as a bot by edge bot protection
// such as Akamai Bot Manager (used by bestbuy.com, bestbuy.ca and ebay.com).
// This module builds the same low-entropy hints stock Chrome sends, matching
// the User-Agent version and the navigator.userAgentData brands exposed by
// tab-preload.js.
'use strict';

const PLATFORM_HINTS = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
  android: 'Android'
};

// The GREASE brand Chrome adds beside its real brands. tab-preload.js exposes
// the same brand and version through navigator.userAgentData.
const GREASE_BRAND = { brand: 'Not_A Brand', major: '24', full: '24.0.0.0' };

function chromeMajor(version) {
  return String(version == null ? '' : version).split('.')[0];
}

function platformHint(platform) {
  return PLATFORM_HINTS[String(platform || '')] || 'Unknown';
}

function buildBrands(chromiumVersion) {
  const major = chromeMajor(chromiumVersion);
  return [
    { brand: 'Chromium', version: major },
    { brand: GREASE_BRAND.brand, version: GREASE_BRAND.major },
    { brand: 'Google Chrome', version: major }
  ];
}

function buildFullVersionList(chromiumVersion) {
  const full = String(chromiumVersion == null ? '' : chromiumVersion);
  return [
    { brand: 'Chromium', version: full },
    { brand: GREASE_BRAND.brand, version: GREASE_BRAND.full },
    { brand: 'Google Chrome', version: full }
  ];
}

function formatBrandList(brands) {
  return brands
    .map(({ brand, version }) => `"${String(brand).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}";v="${version}"`)
    .join(', ');
}

function buildClientHintHeaders(options = {}) {
  const chromiumVersion = String(options.chromiumVersion || '').trim();
  const mobile = options.mobile === true;
  return {
    'sec-ch-ua': formatBrandList(buildBrands(chromiumVersion)),
    'sec-ch-ua-mobile': mobile ? '?1' : '?0',
    'sec-ch-ua-platform': `"${platformHint(options.platform)}"`
  };
}

// Headers are case-insensitive. Replace any hint Chromium or Electron sent
// with the stock Chrome value, and add the missing low-entropy hints on
// potentially trustworthy URLs. High-entropy hints stay in place (they come
// from the real machine) but their brand versions are fixed up.
function applyClientHints(inputHeaders, options = {}) {
  const headers = { ...(inputHeaders || {}) };
  const chromiumVersion = String(options.chromiumVersion || '').trim();
  const mobile = options.mobile === true;
  const generated = buildClientHintHeaders({
    chromiumVersion,
    platform: options.platform,
    mobile
  });
  const generatedByLower = {};
  for (const name of Object.keys(generated)) generatedByLower[name] = generated[name];

  const fullVersionList = formatBrandList(buildFullVersionList(chromiumVersion));
  const fullVersion = `"${chromiumVersion}"`;
  const major = chromeMajor(chromiumVersion);
  const existingLower = new Set();

  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    existingLower.add(lower);
    if (Object.prototype.hasOwnProperty.call(generatedByLower, lower)) {
      headers[key] = generatedByLower[lower];
    } else if (lower === 'sec-ch-ua-full-version-list') {
      headers[key] = fullVersionList;
    } else if (lower === 'sec-ch-ua-full-version') {
      headers[key] = fullVersion;
    } else if (lower.startsWith('sec-ch-ua') && /electron/i.test(String(headers[key]))) {
      headers[key] = String(headers[key])
        .replace(/"Electron";v="[^"]*"/gi, `"Google Chrome";v="${major}"`)
        .replace(/Electron/gi, 'Google Chrome');
    }
  }

  if (options.secure !== false) {
    for (const name of Object.keys(generated)) {
      if (!existingLower.has(name)) headers[name] = generated[name];
    }
  }

  return headers;
}

module.exports = {
  PLATFORM_HINTS,
  GREASE_BRAND,
  buildBrands,
  buildFullVersionList,
  buildClientHintHeaders,
  applyClientHints
};
