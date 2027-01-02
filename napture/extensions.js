// Napture Chrome extension host
// Installs unpacked MV3 extensions from the Chrome Web Store and keeps them
// loaded in the default session so content scripts can run in BrowserWindow tabs.

const { app, session } = require('electron');
const https = require('https');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { SHIM_SOURCE } = require('./extension-api-shim');
const { verifyCrx3Signature, extensionIdFromPublicKey, EXTENSION_UNVERIFIED_MESSAGE } = require('./crx-verify');
const shopInstall = require('./shop-install');
const { downloadShopZip } = require('./shop-download');

let i18n = null;
try {
  i18n = require('./i18n');
} catch (e) {
  i18n = null;
}

function t(key, params) {
  if (!i18n) return key;
  return typeof i18n.tr === 'function' ? i18n.tr(key, params) : i18n.t(key, 'en-US', params);
}

const STORE_ID_PATTERN = /^[a-p]{32}$/;
const EXTENSIONS_DIR_NAME = 'extensions';
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UPDATE_MARKER_NAME = '.last-update-check';
const ZIP_META_NAME = '.napture-zip.json';
// Caps for an extension installed from a .zip. A zip bomb is refused before
// extraction and again while files are written.
const MAX_ZIP_FILES = 2000;
const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;

// id -> { id, dir, name, version, manifest, popupPath, iconDataUrl, hasAction }
const installed = new Map();
// id -> unpacked directory, so an extension can be loaded again into a session
// created after it was installed (a container's partition).
const extensionDirs = new Map();
// Chromium keeps one extension registry per profile. Napture renders container
// tabs in their own persistent session, so an extension loaded only into the
// default session ran no content scripts in those tabs: password managers drew
// no field icon and could not fill anything there.
const extraSessions = new Set();

function getExtensionsRoot() {
  return path.join(app.getPath('userData'), EXTENSIONS_DIR_NAME);
}

function isValidExtensionId(id) {
  return typeof id === 'string' && STORE_ID_PATTERN.test(id);
}

function isPathInside(root, target) {
  const relative = path.relative(root, target);
  return Boolean(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function isInsideExtensionsRoot(target) {
  return isPathInside(path.resolve(getExtensionsRoot()), path.resolve(target));
}

// Extension folders live directly under the extensions root and are named after
// a store ID. Refuse anything that is not that shape.
function resolveExtensionDir(id) {
  if (!isValidExtensionId(id)) return null;
  const root = path.resolve(getExtensionsRoot());
  const dir = path.resolve(root, id);
  if (path.dirname(dir) !== root) return null;
  if (!isInsideExtensionsRoot(dir)) return null;
  return dir;
}

function resolveInsideDir(dir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) return null;
  const root = path.resolve(dir);
  const target = path.resolve(root, relativePath.replace(/^[/\\]+/, ''));
  return isPathInside(root, target) ? target : null;
}

function sessionsForExtensions() {
  const list = [];
  if (session && session.defaultSession) list.push(session.defaultSession);
  for (const ses of extraSessions) {
    if (ses && ses !== session.defaultSession) list.push(ses);
  }
  return list;
}

function sessionHasExtension(ses, id) {
  if (!ses || !ses.extensions) return false;
  try {
    if (typeof ses.extensions.getExtension === 'function' && ses.extensions.getExtension(id)) return true;
    if (typeof ses.extensions.getAllExtensions === 'function') {
      return ses.extensions.getAllExtensions().some((ext) => ext && ext.id === id);
    }
  } catch (e) {}
  return false;
}

async function loadIntoSession(ses, dir, id) {
  if (!ses || !ses.extensions || typeof ses.extensions.loadExtension !== 'function') return false;
  if (id && sessionHasExtension(ses, id)) return true;
  try {
    await ses.extensions.loadExtension(dir, { allowFileAccess: false });
    return true;
  } catch (e) {
    console.warn('Failed to load extension into a container session:', e && e.message);
    return false;
  }
}

// Registers a session (one per container) that must receive every extension the
// browser has installed, both now and after each later install.
async function addSession(ses) {
  if (!ses || ses === session.defaultSession) return [];
  extraSessions.add(ses);
  const loadedIds = [];
  for (const [id, dir] of extensionDirs) {
    if (await loadIntoSession(ses, dir, id)) loadedIds.push(id);
  }
  return loadedIds;
}

// Unloads the extension copies from a container session once no tab uses that
// container. Every loaded copy starts its own extension renderer processes, so
// keeping them in every container that was ever used kept those processes alive
// for the whole session. The extension folders and their storage stay on disk;
// addSession() loads them again when the container is next used.
function removeSessionExtensions(ses) {
  if (!ses || ses === session.defaultSession || !ses.extensions) return false;
  extraSessions.delete(ses);
  if (typeof ses.extensions.removeExtension !== 'function') return false;
  const loadedIds = new Set();
  try {
    if (typeof ses.extensions.getAllExtensions === 'function') {
      for (const ext of ses.extensions.getAllExtensions()) {
        if (ext && extensionDirs.has(ext.id)) loadedIds.add(ext.id);
      }
    }
  } catch (e) {}
  for (const id of extensionDirs.keys()) {
    if (!loadedIds.has(id) && sessionHasExtension(ses, id)) loadedIds.add(id);
  }
  let removed = false;
  for (const id of loadedIds) {
    try {
      ses.extensions.removeExtension(id);
      removed = true;
    } catch (e) {}
  }
  return removed;
}

function normalizeStoreId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (STORE_ID_PATTERN.test(raw)) return raw;
  const match = raw.match(/[a-p]{32}/);
  return match ? match[0] : null;
}

function nameFromStoreSlug(slug) {
  let raw = String(slug || '').trim();
  if (!raw) return '';
  try { raw = decodeURIComponent(raw); } catch (e) {}
  const words = raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return '';
  return words.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

// Recognise a Chrome Web Store extension detail page. Returns the store ID
// and a display name taken from the URL slug, or null for any other page.
function parseStorePageUrl(input) {
  let parsed;
  try {
    parsed = new URL(String(input || '').trim());
  } catch (e) {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  const segments = (parsed.pathname || '').split('/').filter(Boolean);
  let detailSegments;
  if (host === 'chromewebstore.google.com') {
    if (segments[0] !== 'detail') return null;
    detailSegments = segments.slice(1);
  } else if (host === 'chrome.google.com') {
    if (segments[0] !== 'webstore' || segments[1] !== 'detail') return null;
    detailSegments = segments.slice(2);
  } else {
    return null;
  }
  let idIndex = -1;
  for (let i = detailSegments.length - 1; i >= 0; i--) {
    if (STORE_ID_PATTERN.test(detailSegments[i])) {
      idIndex = i;
      break;
    }
  }
  if (idIndex === -1) return null;
  const id = detailSegments[idIndex];
  const slugSegment = detailSegments.slice(0, idIndex).find((segment) => !STORE_ID_PATTERN.test(segment)) || '';
  return { id, slug: slugSegment, name: nameFromStoreSlug(slugSegment) };
}

function fetchBuffer(url, redirectsLeft = 5, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      timeout: timeoutMs,
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36' }
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        resolve(fetchBuffer(new URL(res.headers.location, url).toString(), redirectsLeft - 1, timeoutMs));
        return;
      }
      if (status >= 400) {
        res.resume();
        reject(new Error('Chrome Web Store returned HTTP ' + status));
        return;
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(t('ext_download_timeout'))));
    request.on('error', reject);
  });
}


function getStoreCrxUrl(id) {
  const chromeVersion = (process.versions && process.versions.chrome) || '140.0.0.0';
  const prodversion = chromeVersion.split('.')[0] + '.0';
  return 'https://clients2.google.com/service/update2/crx?response=redirect&prodversion=' + encodeURIComponent(prodversion) + '&acceptformat=crx2,crx3&x=id%3D' + id + '%26uc';
}

function compareVersions(left, right) {
  const a = String(left || '0').split('.').map((part) => parseInt(part, 10) || 0);
  const b = String(right || '0').split('.').map((part) => parseInt(part, 10) || 0);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function unzipCrx(crxBuffer) {
  if (crxBuffer.slice(0, 4).toString('ascii') !== 'Cr24') {
    const body = crxBuffer.slice(0, 64).toString('utf8');
    if (body.trim().startsWith('<')) {
      throw new Error(t('ext_not_found'));
    }
    if (!crxBuffer.length) {
      throw new Error(t('ext_no_package'));
    }
    throw new Error(t('ext_not_crx'));
  }
  const version = crxBuffer.readUInt32LE(4);
  const zipOffset = version === 3
    ? 12 + crxBuffer.readUInt32LE(8)
    : 16 + crxBuffer.readUInt32LE(8) + crxBuffer.readUInt32LE(12);
  return crxBuffer.slice(zipOffset);
}

const ICON_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon'
};

function isSafeIconFile(filePath) {
  return Boolean(ICON_MIME_TYPES[path.extname(filePath).toLowerCase()]);
}

function pickIconPaths(manifest) {
  const action = manifest.action || manifest.browser_action || {};
  const candidates = [];
  const collect = (value) => {
    if (!value) return;
    if (typeof value === 'string') {
      candidates.push(value);
      return;
    }
    if (typeof value === 'object') {
      Object.values(value).forEach((v) => { if (typeof v === 'string') candidates.push(v); });
    }
  };
  collect(action.default_icon);
  collect(manifest.icons);
  return candidates;
}

// Resolve a manifest icon to a real image file inside the extension folder.
// Reject paths that leave the folder, symlinks that point outside it, and files
// that are not one of the supported image formats.
function resolveIconFile(dir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) return null;
  const candidate = resolveInsideDir(dir, relativePath);
  if (!candidate || !isSafeIconFile(candidate)) return null;
  let realRoot;
  let realTarget;
  try {
    realRoot = fs.realpathSync(path.resolve(dir));
    realTarget = fs.realpathSync(candidate);
  } catch (e) {
    return null;
  }
  if (!isPathInside(realRoot, realTarget)) return null;
  if (!isSafeIconFile(realTarget)) return null;
  try {
    if (!fs.statSync(realTarget).isFile()) return null;
  } catch (e) {
    return null;
  }
  return realTarget;
}

function toDataUrl(filePath) {
  const mime = ICON_MIME_TYPES[path.extname(filePath).toLowerCase()];
  if (!mime) return null;
  try {
    const buffer = fs.readFileSync(filePath);
    return 'data:' + mime + ';base64,' + buffer.toString('base64');
  } catch (e) {
    return null;
  }
}

function readZipMeta(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, ZIP_META_NAME), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return null;
  }
}

// Where an extension came from: the Chrome Web Store, a local .zip, or the
// Napture Extension Shop. Shop installs remember their slug for updates.
function extensionSource(dir) {
  const meta = readZipMeta(dir);
  if (!meta) return { source: 'store', shopSlug: null };
  if (meta.source === 'shop' && shopInstall.isValidShopSlug(meta.shopSlug)) {
    return { source: 'shop', shopSlug: meta.shopSlug };
  }
  return { source: 'zip', shopSlug: null };
}

function describe(extension, dir) {
  const manifest = extension.manifest || {};
  const action = manifest.action || manifest.browser_action || null;
  const popup = action && typeof action.default_popup === 'string' ? action.default_popup.replace(/^\//, '') : null;
  let iconPath = null;
  for (const iconRel of pickIconPaths(manifest)) {
    iconPath = resolveIconFile(dir, iconRel);
    if (iconPath) break;
  }
  const origin = extensionSource(dir);
  return {
    id: extension.id,
    name: extension.name || manifest.name || extension.id,
    version: extension.version || manifest.version || '',
    description: manifest.description || '',
    hasAction: Boolean(action),
    popupPath: popup,
    iconDataUrl: iconPath ? toDataUrl(iconPath) : null,
    source: origin.source,
    shopSlug: origin.shopSlug
  };
}

function readManifest(dir) {
  const resolved = path.resolve(dir);
  if (!isInsideExtensionsRoot(resolved)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(resolved, 'manifest.json'), 'utf8'));
  } catch (e) {
    return null;
  }
}

function getBackgroundScript(manifest) {
  const background = manifest && manifest.background;
  if (!background || typeof background !== 'object') return null;
  if (typeof background.service_worker === 'string' && background.service_worker) {
    return background.service_worker;
  }
  // Manifest V2 background pages load their scripts in order, so only the
  // first one needs the shim.
  if (Array.isArray(background.scripts) && typeof background.scripts[0] === 'string') {
    return background.scripts[0];
  }
  return null;
}

// Find the closing brace of the shim's outer IIFE. Only the leading shim blocks
// are scanned: the extension's own code that follows is never interpreted.
function findShimBlockEnd(source, from) {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      for (i++; i < source.length && source[i] !== ch; i++) {
        if (source[i] === '\\') i++;
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const newline = source.indexOf('\n', i);
      if (newline === -1) return -1;
      i = newline;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Every shim version leaves a block at the top of the worker. Replace the whole
// leading run of blocks instead of prepending another one: a stale block that
// ran first (and whose retry timers kept reinstalling itself) kept password
// managers on the API fixes of an older Napture release, which read as autofill
// breaking after an update.
function stripBackgroundShim(source) {
  let remaining = String(source || '');
  while (remaining.startsWith('/* napture-extension-api-shim:v')) {
    const bodyStart = remaining.indexOf('(function () {', remaining.indexOf('*/'));
    if (bodyStart === -1) break;
    const close = findShimBlockEnd(remaining, remaining.indexOf('{', bodyStart));
    if (close === -1) break;
    const tail = remaining.indexOf(')();', close);
    if (tail === -1) break;
    remaining = remaining.slice(tail + 4).replace(/^(?:\r?\n)+/, '');
  }
  return remaining;
}

// Electron leaves the APIs behind permissions it does not implement undefined
// (see extension-api-shim.js), and an extension that reads one while its
// service worker starts never registers. Patch the unpacked worker before
// Chromium loads it; re-running is a no-op because the file is rewritten with
// exactly the current shim block.
function shimBackgroundScript(dir, manifest) {
  const script = getBackgroundScript(manifest);
  if (!script) return false;

  const root = path.resolve(dir);
  const scriptPath = path.resolve(root, script);
  if (scriptPath === root || !scriptPath.startsWith(root + path.sep)) return false;

  let source;
  try {
    source = fs.readFileSync(scriptPath, 'utf8');
  } catch (e) {
    return false;
  }

  try {
    const patched = SHIM_SOURCE + '\n' + stripBackgroundShim(source);
    if (patched === source) return false;
    fs.writeFileSync(scriptPath, patched);
    return true;
  } catch (e) {
    return false;
  }
}

// In Chrome a content script cannot replace its own chrome object: window.chrome
// is an accessor whose setter ignores writes. Electron hands content-script
// worlds a plain writable property instead, so extensions that wrap the API for
// their own protection actually succeed and then lose it. Proton Pass installs
// such a proxy and its field client then throws "This script should only be
// loaded in a browser extension" before drawing the icon or filling anything.
const CONTENT_SCRIPT_GUARD_MARKER = '/* napture-content-script-chrome-guard:v9 */';
const CONTENT_SCRIPT_GUARD = CONTENT_SCRIPT_GUARD_MARKER + '\n' +
  '(function () {\n' +
  '  try {\n' +
  "    var g = typeof globalThis !== 'undefined' ? globalThis : window;\n" +
  '    var real = g.chrome;\n' +
  '    if (!real) return;\n' +
  "    Object.defineProperty(g, 'chrome', {\n" +
  '      configurable: false,\n' +
  '      enumerable: true,\n' +
  '      get: function () { return real; },\n' +
  '      set: function () {}\n' +
  '    });\n' +
  '  } catch (e) {}\n' +
  '})();\n';

const CONTENT_SCRIPT_GUARD_PREFIX = '/* napture-content-script-chrome-guard:v';

function stripContentScriptGuard(source) {
  let remaining = String(source || '');
  while (remaining.startsWith(CONTENT_SCRIPT_GUARD_PREFIX)) {
    const end = remaining.indexOf('\n})();');
    if (end === -1) break;
    remaining = remaining.slice(end + '\n})();'.length).replace(/^(?:\r?\n)+/, '');
  }
  return remaining;
}

function guardContentScripts(dir, manifest) {
  const lists = manifest && Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  const root = path.resolve(dir);
  for (const entry of lists) {
    const files = entry && Array.isArray(entry.js) ? entry.js : [];
    for (const file of files) {
      if (typeof file !== 'string' || !file) continue;
      const scriptPath = path.resolve(root, file);
      if (scriptPath === root || !scriptPath.startsWith(root + path.sep)) continue;
      let source;
      try {
        source = fs.readFileSync(scriptPath, 'utf8');
      } catch (e) {
        continue;
      }
      try {
        const patched = CONTENT_SCRIPT_GUARD + stripContentScriptGuard(source);
        if (patched !== source) fs.writeFileSync(scriptPath, patched);
      } catch (e) {}
    }
  }
}

async function loadFromDir(dir, expectedId) {
  if (expectedId !== undefined && expectedId !== null && !isValidExtensionId(expectedId)) {
    throw new Error('Invalid extension ID');
  }
  if (!isInsideExtensionsRoot(dir)) {
    throw new Error('Extension directory is outside the extensions folder');
  }
  const manifest = readManifest(dir);
  shimBackgroundScript(dir, manifest);
  guardContentScripts(dir, manifest);
  const ext = await session.defaultSession.extensions.loadExtension(dir, { allowFileAccess: false });
  const descriptor = describe(ext, dir);
  if (!isValidExtensionId(descriptor.id)) {
    throw new Error('Invalid extension ID');
  }
  if (expectedId && descriptor.id !== expectedId) {
    throw new Error('Extension ID mismatch: expected ' + expectedId + ', loaded ' + descriptor.id);
  }
  installed.set(descriptor.id, descriptor);
  extensionDirs.set(descriptor.id, dir);
  // Container sessions run their own copy of every extension.
  for (const ses of sessionsForExtensions()) {
    if (ses === session.defaultSession) continue;
    await loadIntoSession(ses, dir, descriptor.id);
  }
  return descriptor;
}

async function init() {
  const root = getExtensionsRoot();
  fs.mkdirSync(root, { recursive: true });
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return list();
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    // Stored folders are named after the store ID.
    if (!isValidExtensionId(entry.name)) continue;
    const dir = resolveExtensionDir(entry.name);
    if (!dir) continue;
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
    try {
      await loadFromDir(dir, entry.name);
    } catch (e) {
      console.error('Failed to load extension from ' + dir + ':', e && e.message);
    }
  }
  return list();
}

function list() {
  return Array.from(installed.values()).map((ext) => ({ ...ext }));
}

function getDescriptor(id) {
  if (!isValidExtensionId(id)) return null;
  return installed.get(id) || null;
}

// The manifest lists the user approved for this extension. The tab bridge asks
// for them before it answers, so it needs the declaration, not a guess from the
// features the extension uses. Returns null for an id that is not installed.
function getPermissions(id) {
  const key = typeof id === 'string' ? id : '';
  if (!isValidExtensionId(key) || !installed.has(key)) return null;
  const dir = extensionDirs.get(key);
  if (!dir || !isInsideExtensionsRoot(dir)) return null;
  const manifest = readManifest(dir);
  if (!manifest) return null;
  const declared = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  // Manifest V3 keeps host patterns in their own list; V2 keeps them in
  // `permissions`. Optional ones are not granted until the user accepts them,
  // so they are left out here.
  const hosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  return {
    id: key,
    permissions: declared.filter((name) => typeof name === 'string'),
    hostPermissions: hosts.filter((pattern) => typeof pattern === 'string')
  };
}

async function installFromStore(input) {
  const id = normalizeStoreId(input);
  if (!id) {
    throw new Error(t('ext_enter_id'));
  }

  const root = getExtensionsRoot();
  fs.mkdirSync(root, { recursive: true });
  const targetDir = resolveExtensionDir(id);
  if (!targetDir) {
    throw new Error(t('ext_enter_id'));
  }

  if (installed.has(id)) {
    return getDescriptor(id);
  }

  const url = 'https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0&acceptformat=crx2,crx3&x=id%3D' + id + '%26uc';
  const crx = await fetchBuffer(url);
  // The header alone proves nothing: it can name any key. Check the signature
  // over the signed header and the zip before a single file is extracted.
  const verification = verifyCrx3Signature(crx, id);
  if (!verification.ok) {
    throw new Error(EXTENSION_UNVERIFIED_MESSAGE);
  }
  const zipBuffer = unzipCrx(crx);
  const signingKey = { publicKey: verification.publicKey, crxId: verification.crxId };
  if (signingKey.crxId && signingKey.crxId !== id) {
    throw new Error(t('ext_id_mismatch', { id: signingKey.crxId }));
  }

  const tmpDir = targetDir + '.tmp';
  if (!isInsideExtensionsRoot(tmpDir)) {
    throw new Error(t('ext_enter_id'));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    const zip = new AdmZip(zipBuffer);
    zip.extractAllTo(tmpDir, true);
    const manifestPath = path.join(tmpDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(t('ext_no_manifest'));
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    // Without "key" Chromium derives the extension ID from the folder path, which
    // would not match the store ID. Restore the signing key from the CRX header.
    if (!manifest.key && signingKey.publicKey) {
      manifest.key = signingKey.publicKey.toString('base64');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(tmpDir, targetDir);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }

  try {
    return await loadFromDir(targetDir, id);
  } catch (err) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    throw err;
  }
}

function isZipInstalledDir(dir) {
  try {
    return fs.existsSync(path.join(dir, ZIP_META_NAME));
  } catch (e) {
    return false;
  }
}

function getZipLimits(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxFiles = Number.isInteger(opts.maxFiles) && opts.maxFiles > 0 ? opts.maxFiles : MAX_ZIP_FILES;
  const maxTotalBytes = Number.isFinite(opts.maxTotalBytes) && opts.maxTotalBytes > 0
    ? opts.maxTotalBytes
    : MAX_ZIP_TOTAL_BYTES;
  return { maxFiles, maxTotalBytes };
}

function isSymlinkZipEntry(entry) {
  const attr = entry && entry.header ? Number(entry.header.attr) || 0 : 0;
  if (!attr) return false;
  const unixMode = (attr >>> 16) & 0xffff;
  return (unixMode & 0o170000) === 0o120000;
}

// Reject zip entries that could escape the install folder. Returns the clean
// relative path, or null for macOS junk that should not be unpacked.
function normalizeZipEntryPath(entryName) {
  if (typeof entryName !== 'string' || !entryName) return null;
  if (entryName.includes('\0')) {
    throw new Error(t('ext_zip_unsafe_path', { path: entryName }));
  }
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(t('ext_zip_unsafe_path', { path: entryName }));
  }
  const parts = normalized.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..')) {
    throw new Error(t('ext_zip_unsafe_path', { path: entryName }));
  }
  if (!parts.length) return null;
  if (parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store') return null;
  return parts.join('/');
}

// Read the zip directory without extracting anything. Checks every path, skips
// symlinks and refuses archives that exceed the file count or size caps.
function collectZipEntries(zip, limits) {
  const entries = [];
  let totalBytes = 0;
  let rawEntries;
  try {
    rawEntries = zip.getEntries();
  } catch (e) {
    throw new Error(t('ext_zip_invalid'));
  }
  for (const entry of rawEntries) {
    const rawName = entry.entryName;
    const normalized = normalizeZipEntryPath(rawName);
    if (!normalized) continue;
    if (isSymlinkZipEntry(entry)) continue;
    if (entry.isDirectory || /\/$/.test(rawName)) continue;
    if (entries.length + 1 > limits.maxFiles) {
      throw new Error(t('ext_zip_too_many_files', { max: limits.maxFiles }));
    }
    const size = Number(entry.header && entry.header.size) || 0;
    totalBytes += size > 0 ? size : 0;
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error(t('ext_zip_too_large', { maxMb: Math.max(1, Math.round(limits.maxTotalBytes / (1024 * 1024))) }));
    }
    entries.push({ entry, path: normalized });
  }
  return entries;
}

// Find manifest.json at the zip root or inside a single top folder, the shape
// GitHub gives a downloaded repository.
function findZipManifestRoot(entries) {
  const names = new Set(entries.map((entry) => entry.path));
  if (names.has('manifest.json')) return '';
  const topFolders = new Set(entries.map((entry) => entry.path.split('/')[0]));
  if (topFolders.size === 1) {
    const top = Array.from(topFolders)[0];
    if (names.has(top + '/manifest.json')) return top + '/';
  }
  return null;
}

function validateZipManifest(raw) {
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (e) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  if (manifest.key !== undefined) {
    if (typeof manifest.key !== 'string' || !manifest.key.trim()) {
      throw new Error(t('ext_zip_bad_manifest'));
    }
    try {
      const keyBytes = Buffer.from(manifest.key.replace(/\s+/g, ''), 'base64');
      if (!keyBytes.length) throw new Error('empty key');
      crypto.createPublicKey({ key: keyBytes, format: 'der', type: 'spki' });
    } catch (e) {
      throw new Error(t('ext_zip_bad_manifest'));
    }
  }
  return manifest;
}

function findZipInstalledByName(name) {
  const root = getExtensionsRoot();
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return null;
  }
  const wanted = String(name || '').trim();
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidExtensionId(entry.name)) continue;
    const dir = resolveExtensionDir(entry.name);
    if (!dir || !isZipInstalledDir(dir)) continue;
    const manifest = readManifest(dir);
    if (manifest && String(manifest.name || '').trim() === wanted) {
      return { id: entry.name, dir, manifest };
    }
  }
  return null;
}

// Read the real name and version from a .zip without installing anything.
// Uses the same archive checks as installFromZip so a bad file is refused
// before the user is asked to confirm.
function readZipManifestInfo(input, options = {}) {
  const limits = getZipLimits(options);
  const zipPath = typeof input === 'string' ? input.trim() : '';
  if (!zipPath || !/\.zip$/i.test(zipPath)) {
    throw new Error(t('ext_zip_wrong_type'));
  }
  let stat;
  try {
    stat = fs.statSync(zipPath);
  } catch (e) {
    throw new Error(t('ext_zip_not_found'));
  }
  if (!stat.isFile()) {
    throw new Error(t('ext_zip_wrong_type'));
  }
  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch (e) {
    throw new Error(t('ext_zip_invalid'));
  }
  const zipEntries = collectZipEntries(zip, limits);
  const prefix = findZipManifestRoot(zipEntries);
  if (prefix === null) {
    throw new Error(t('ext_zip_no_manifest'));
  }
  const manifestEntry = zipEntries.find((item) => item.path === prefix + 'manifest.json');
  if (!manifestEntry) {
    throw new Error(t('ext_zip_no_manifest'));
  }
  const manifest = validateZipManifest(manifestEntry.entry.getData().toString('utf8'));
  return { name: manifest.name.trim(), version: manifest.version.trim() };
}

// Install an extension from a local .zip file. The archive is unpacked into a
// temporary folder under the extensions root, checked, then moved into place
// through the same load path the store installer uses.
async function installFromZip(input, options = {}) {
  const limits = getZipLimits(options);
  const zipPath = typeof input === 'string' ? input.trim() : '';
  if (!zipPath || !/\.zip$/i.test(zipPath)) {
    throw new Error(t('ext_zip_wrong_type'));
  }
  let stat;
  try {
    stat = fs.statSync(zipPath);
  } catch (e) {
    throw new Error(t('ext_zip_not_found'));
  }
  if (!stat.isFile()) {
    throw new Error(t('ext_zip_wrong_type'));
  }

  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch (e) {
    throw new Error(t('ext_zip_invalid'));
  }
  const zipEntries = collectZipEntries(zip, limits);
  const prefix = findZipManifestRoot(zipEntries);
  if (prefix === null) {
    throw new Error(t('ext_zip_no_manifest'));
  }
  const manifestEntry = zipEntries.find((item) => item.path === prefix + 'manifest.json');
  if (!manifestEntry) {
    throw new Error(t('ext_zip_no_manifest'));
  }
  const manifest = validateZipManifest(manifestEntry.entry.getData().toString('utf8'));
  const fromShop = options && options.source === 'shop' && shopInstall.isValidShopSlug(options.shopSlug);
  const shopSlug = fromShop ? options.shopSlug : '';
  const reuseId = options && typeof options.reuseId === 'string' && isValidExtensionId(options.reuseId)
    ? options.reuseId
    : null;

  const root = getExtensionsRoot();
  fs.mkdirSync(root, { recursive: true });

  // The folder must be named after the extension ID Chromium will assign. A
  // manifest key fixes the ID. When a zip has no key, reuse the key of an
  // earlier zip install with the same name so a newer zip updates it in place.
  let id = null;
  let keyBase64 = null;
  // A shop update names the installed extension to replace. Keep its ID even
  // when the new zip has no key or a different one.
  if (reuseId) {
    const reuseDir = resolveExtensionDir(reuseId);
    const reuseManifest = reuseDir ? readManifest(reuseDir) : null;
    const reuseKey = reuseManifest && typeof reuseManifest.key === 'string'
      ? reuseManifest.key.replace(/\s+/g, '')
      : '';
    if (reuseKey && extensionIdFromPublicKey(Buffer.from(reuseKey, 'base64')) === reuseId) {
      keyBase64 = reuseKey;
      id = reuseId;
    }
  }
  if (!keyBase64 && typeof manifest.key === 'string' && manifest.key.trim()) {
    keyBase64 = manifest.key.replace(/\s+/g, '');
    id = extensionIdFromPublicKey(Buffer.from(keyBase64, 'base64'));
  }
  if (!keyBase64) {
    const existing = findZipInstalledByName(manifest.name);
    const existingKey = existing && existing.manifest && typeof existing.manifest.key === 'string'
      ? existing.manifest.key.replace(/\s+/g, '')
      : '';
    if (existing && existingKey) {
      keyBase64 = existingKey;
      id = extensionIdFromPublicKey(Buffer.from(keyBase64, 'base64'));
    }
  }
  if (!keyBase64) {
    const generated = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    keyBase64 = generated.publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    id = extensionIdFromPublicKey(Buffer.from(keyBase64, 'base64'));
  }
  if (!isValidExtensionId(id)) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  const targetDir = resolveExtensionDir(id);
  if (!targetDir) {
    throw new Error(t('ext_zip_bad_manifest'));
  }

  const suffix = process.pid + '-' + crypto.randomBytes(6).toString('hex');
  const tmpDir = path.join(root, '.zip-install-' + suffix);
  const backupDir = path.join(root, '.zip-backup-' + suffix);
  if (!isInsideExtensionsRoot(tmpDir) || !isInsideExtensionsRoot(backupDir)) {
    throw new Error(t('ext_zip_bad_manifest'));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  let movedOld = false;
  let installedNew = false;
  try {
    let remaining = limits.maxTotalBytes;
    for (const item of zipEntries) {
      if (prefix && !item.path.startsWith(prefix)) continue;
      const relative = prefix ? item.path.slice(prefix.length) : item.path;
      if (!relative) continue;
      if (relative === ZIP_META_NAME) continue;
      const target = path.resolve(tmpDir, relative);
      if (!isPathInside(tmpDir, target)) {
        throw new Error(t('ext_zip_unsafe_path', { path: item.path }));
      }
      const data = item.entry.getData();
      if (data.length > remaining) {
        throw new Error(t('ext_zip_too_large', { maxMb: Math.max(1, Math.round(limits.maxTotalBytes / (1024 * 1024))) }));
      }
      remaining -= data.length;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }

    const storedManifest = { ...manifest, key: keyBase64 };
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), JSON.stringify(storedManifest, null, 2));
    const meta = {
      source: fromShop ? 'shop' : 'zip',
      name: manifest.name,
      zipFileName: path.basename(zipPath),
      installedAt: Date.now()
    };
    if (shopSlug) meta.shopSlug = shopSlug;
    fs.writeFileSync(path.join(tmpDir, ZIP_META_NAME), JSON.stringify(meta, null, 2));

    if (fs.existsSync(targetDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
      // Unload before swapping folders so Chromium reads the new files and the
      // same extension ID keeps its sign-in state and saved settings.
      for (const ses of sessionsForExtensions()) {
        try { if (ses.extensions && typeof ses.extensions.removeExtension === 'function') ses.extensions.removeExtension(id); } catch (e) {}
      }
      installed.delete(id);
      extensionDirs.delete(id);
      fs.renameSync(targetDir, backupDir);
      movedOld = true;
    }
    fs.renameSync(tmpDir, targetDir);
    installedNew = true;

    try {
      const descriptor = await loadFromDir(targetDir, id);
      if (movedOld) {
        try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (e) {}
        movedOld = false;
      }
      return descriptor;
    } catch (loadError) {
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (e) {}
      installedNew = false;
      if (movedOld && fs.existsSync(backupDir)) {
        try {
          fs.renameSync(backupDir, targetDir);
          movedOld = false;
        } catch (e) {}
        installed.delete(id);
        try { await loadFromDir(targetDir, id); } catch (e) {}
      }
      throw loadError;
    }
  } catch (err) {
    if (installedNew) {
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (e) {}
    }
    if (movedOld && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
        movedOld = false;
      } catch (e) {}
    }
    throw err;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    if (!movedOld) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (e) {}
    }
  }
}

// Chrome updates installed extensions in the background. Napture loads unpacked
// folders, so without this check an extension installed months ago stays on its
// old code forever. That left Proton Pass on versions before its passkey fixes
// long after Chrome and Firefox had moved on.
async function updateFromStore(input, options = {}) {
  const id = normalizeStoreId(input);
  if (!id) throw new Error('Invalid extension ID');
  const targetDir = resolveExtensionDir(id);
  if (!targetDir) throw new Error('Invalid extension ID');
  if (!fs.existsSync(path.join(targetDir, 'manifest.json'))) return null;
  // A zip-installed extension is updated by installing a newer zip, not from
  // the Chrome Web Store.
  if (isZipInstalledDir(targetDir)) return null;

  const current = installed.get(id);
  const localManifest = readManifest(targetDir) || {};
  const currentVersion = (current && current.version) || localManifest.version || '0';
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
  const crx = await fetchBuffer(getStoreCrxUrl(id), 5, timeoutMs);
  const verification = verifyCrx3Signature(crx, id);
  if (!verification.ok) throw new Error(EXTENSION_UNVERIFIED_MESSAGE);
  const zipBuffer = unzipCrx(crx);
  const zip = new AdmZip(zipBuffer);
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) throw new Error(t('ext_no_manifest'));
  let remoteManifest;
  try {
    remoteManifest = JSON.parse(zip.readAsText(manifestEntry));
  } catch (e) {
    throw new Error(t('ext_no_manifest'));
  }
  if (!remoteManifest || typeof remoteManifest.version !== 'string') return null;
  if (compareVersions(remoteManifest.version, currentVersion) <= 0) return null;

  const signingKey = { publicKey: verification.publicKey, crxId: verification.crxId };
  if (signingKey.crxId && signingKey.crxId !== id) {
    throw new Error(t('ext_id_mismatch', { id }));
  }

  const tmpDir = targetDir + '.update';
  const backupDir = targetDir + '.backup';
  if (!isInsideExtensionsRoot(tmpDir) || !isInsideExtensionsRoot(backupDir)) {
    throw new Error('Extension directory is outside the extensions folder');
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  let movedOld = false;
  try {
    zip.extractAllTo(tmpDir, true);
    const manifestPath = path.join(tmpDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest.key && signingKey.publicKey) {
      manifest.key = signingKey.publicKey.toString('base64');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    }

    // Unload before swapping folders so Chromium reads the new files and the
    // same extension ID keeps its sign-in state and saved settings.
    for (const ses of sessionsForExtensions()) {
      try { if (ses.extensions && typeof ses.extensions.removeExtension === 'function') ses.extensions.removeExtension(id); } catch (e) {}
    }
    installed.delete(id);
    fs.renameSync(targetDir, backupDir);
    movedOld = true;
    fs.renameSync(tmpDir, targetDir);
    try {
      const descriptor = await loadFromDir(targetDir, id);
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (e) {}
      return descriptor;
    } catch (loadError) {
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (e) {}
      try { fs.renameSync(backupDir, targetDir); movedOld = false; } catch (e) {}
      installed.delete(id);
      try { await loadFromDir(targetDir, id); } catch (e) {}
      throw loadError;
    }
  } catch (err) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    if (movedOld && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try { fs.renameSync(backupDir, targetDir); } catch (e) {}
    }
    throw err;
  }
}

let updateAllPromise = null;

async function updateAll(options = {}) {
  if (updateAllPromise) return updateAllPromise;
  const now = Date.now();
  if (!options.force) {
    try {
      const marker = path.join(getExtensionsRoot(), UPDATE_MARKER_NAME);
      if (fs.existsSync(marker) && now - fs.statSync(marker).mtimeMs < UPDATE_CHECK_INTERVAL_MS) return [];
    } catch (e) {}
  }
  updateAllPromise = (async () => {
    const ids = Array.from(installed.keys());
    if (ids.length === 0) return [];
    const updated = [];
    await Promise.all(ids.map(async (id) => {
      try {
        const descriptor = await updateFromStore(id, { timeoutMs: options.timeoutMs || 5000 });
        if (descriptor) updated.push(descriptor);
      } catch (err) {
        console.warn('Failed to update extension ' + id + ':', err && err.message);
      }
    }));
    try {
      const shopUpdated = await updateShopExtensions({ timeoutMs: options.timeoutMs || 5000 });
      updated.push(...shopUpdated);
    } catch (err) {
      console.warn('Failed to update shop extensions:', err && err.message);
    }
    try {
      fs.mkdirSync(getExtensionsRoot(), { recursive: true });
      fs.writeFileSync(path.join(getExtensionsRoot(), UPDATE_MARKER_NAME), String(Date.now()));
    } catch (e) {}
    return updated;
  })();
  try {
    return await updateAllPromise;
  } finally {
    updateAllPromise = null;
  }
}

// Ask the Napture Extension Shop for the latest version of a shop-installed
// extension. Network errors are ignored: the extension stays on its version.
async function fetchShopVersion(slug, timeoutMs) {
  const url = shopInstall.buildShopVersionUrl(slug);
  if (!url) return null;
  const body = await fetchBuffer(url, 3, timeoutMs);
  let data;
  try {
    data = JSON.parse(body.toString('utf8'));
  } catch (e) {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  if (data.slug !== undefined && data.slug !== slug) return null;
  const version = typeof data.version === 'string' ? data.version.trim() : '';
  return version || null;
}

async function checkShopUpdates(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
  const shopExtensions = list().filter((ext) => (
    ext.source === 'shop' && shopInstall.isValidShopSlug(ext.shopSlug)
  ));
  const results = await Promise.all(shopExtensions.map(async (ext) => {
    try {
      const version = await fetchShopVersion(ext.shopSlug, timeoutMs);
      if (version && compareVersions(version, ext.version) > 0) {
        return { id: ext.id, slug: ext.shopSlug, version, currentVersion: ext.version };
      }
    } catch (e) {}
    return null;
  }));
  return results.filter(Boolean);
}

// Download the latest zip for one shop-installed extension and replace it in
// place. The extension ID is kept, so its sign-in state and saved settings stay.
async function updateFromShop(input, options = {}) {
  const ext = installed.get(input);
  if (!ext || ext.source !== 'shop' || !shopInstall.isValidShopSlug(ext.shopSlug)) return null;
  const zipUrl = shopInstall.buildShopZipUrl(ext.shopSlug);
  if (!zipUrl) return null;
  let tmpDir = '';
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-shop-update-'));
    const zipPath = path.join(tmpDir, ext.shopSlug + '.zip');
    await downloadShopZip(zipUrl, zipPath, { t, timeoutMs: options.timeoutMs });
    const info = readZipManifestInfo(zipPath);
    if (compareVersions(info.version, ext.version) <= 0) return null;
    return await installFromZip(zipPath, {
      source: 'shop',
      shopSlug: ext.shopSlug,
      reuseId: ext.id
    });
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    }
  }
}

// Install a Napture Extension Shop extension by slug. Used by Sync to add an
// extension that another linked computer has installed.
async function installFromShop(slug, options = {}) {
  const cleanSlug = typeof slug === 'string' ? slug.trim() : '';
  if (!shopInstall.isValidShopSlug(cleanSlug)) return null;
  const zipUrl = shopInstall.buildShopZipUrl(cleanSlug);
  if (!zipUrl) return null;
  const reuseId = options && typeof options.reuseId === 'string' && isValidExtensionId(options.reuseId)
    ? options.reuseId
    : null;
  let tmpDir = '';
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-shop-sync-'));
    const zipPath = path.join(tmpDir, cleanSlug + '.zip');
    await downloadShopZip(zipUrl, zipPath, { t, timeoutMs: options && options.timeoutMs });
    return await installFromZip(zipPath, {
      source: 'shop',
      shopSlug: cleanSlug,
      ...(reuseId ? { reuseId } : {})
    });
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    }
  }
}

// Check every shop-installed extension and install newer builds. Errors for
// one extension do not stop the others and never throw to the caller.
async function updateShopExtensions(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
  let updates = [];
  try {
    updates = await checkShopUpdates({ timeoutMs });
  } catch (e) {
    return [];
  }
  if (!updates.length) return [];
  const updated = [];
  await Promise.all(updates.map(async (item) => {
    try {
      const descriptor = await updateFromShop(item.id);
      if (descriptor) updated.push(descriptor);
    } catch (err) {
      console.warn('Failed to update extension ' + item.id + ':', err && err.message);
    }
  }));
  return updated;
}

function shopInstalledSlugs() {
  const slugs = new Set();
  for (const ext of list()) {
    if (ext.source === 'shop' && typeof ext.shopSlug === 'string' && ext.shopSlug) slugs.add(ext.shopSlug);
  }
  return Array.from(slugs);
}

async function remove(id) {
  if (!isValidExtensionId(id)) {
    throw new Error('Invalid extension ID');
  }
  const dir = resolveExtensionDir(id);
  if (!dir) {
    throw new Error('Invalid extension ID');
  }
  if (!installed.has(id)) return list();
  for (const ses of sessionsForExtensions()) {
    try { ses.extensions.removeExtension(id); } catch (e) {}
  }
  installed.delete(id);
  extensionDirs.delete(id);
  fs.rmSync(dir, { recursive: true, force: true });
  return list();
}

function getPopupUrl(id) {
  if (!isValidExtensionId(id)) return null;
  const ext = installed.get(id);
  if (!ext || !ext.popupPath) return null;
  return 'chrome-extension://' + id + '/' + ext.popupPath;
}

// The options page comes from options_ui.page (Manifest V2 and V3) or the older
// options_page field. Napture opens it in a normal tab like Chrome does on
// desktop when open_in_tab is true, and because Electron's WebContentsViews
// cannot host an embedded options view inside the extensions page.
function getOptionsPageUrl(id) {
  if (!isValidExtensionId(id)) return null;
  const dir = extensionDirs.get(id);
  if (!dir || !isInsideExtensionsRoot(dir)) return null;
  const manifest = readManifest(dir);
  if (!manifest) return null;
  const optionsUi = manifest.options_ui && typeof manifest.options_ui === 'object' ? manifest.options_ui : null;
  const rawPage = (optionsUi && typeof optionsUi.page === 'string' && optionsUi.page)
    || (typeof manifest.options_page === 'string' ? manifest.options_page : null);
  if (!rawPage) return null;
  const page = rawPage.replace(/^[/\\]+/, '');
  if (!page || page.split(/[/\\]+/).some((part) => part === '..')) return null;
  return 'chrome-extension://' + id + '/' + page;
}

module.exports = {
  init,
  list,
  installFromStore,
  installFromZip,
  readZipManifestInfo,
  updateFromStore,
  updateFromShop,
  installFromShop,
  updateShopExtensions,
  updateAll,
  checkShopUpdates,
  shopInstalledSlugs,
  compareVersions,
  remove,
  getDescriptor,
  getPopupUrl,
  getOptionsPageUrl,
  normalizeStoreId,
  nameFromStoreSlug,
  parseStorePageUrl,
  isValidExtensionId,
  resolveExtensionDir,
  getPermissions,
  getExtensionsRoot,
  addSession,
  removeSessionExtensions,
  shimBackgroundScript,
  stripBackgroundShim,
  guardContentScripts,
  stripContentScriptGuard,
  CONTENT_SCRIPT_GUARD_MARKER
};
