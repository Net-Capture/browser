'use strict';

// Shared helpers for the ExtensionShop tests: a tiny zip builder, image
// fixtures, multipart form builder, HTTP client and admin setup/login helpers.

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { loadConfig } = require('../lib/config');
const { createExtensionShopServer } = require('../server');
const { totpCode } = require('../lib/totp');

// --- CRC32 (only for well-formed test zips) --------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Build a zip from entries: { name, data, method='deflate'|'store', mode, flags,
// declaredSize, declaredCompressedSize, rawCompressed, madeBy }
function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = entry.data === undefined ? Buffer.alloc(0) : Buffer.from(entry.data);
    const method = entry.method === 'store' ? 0 : 8;
    const compressed = entry.rawCompressed || (method === 0 ? raw : zlib.deflateRawSync(raw));
    const uncompressedSize = entry.declaredSize !== undefined ? entry.declaredSize : raw.length;
    const compressedSize = entry.declaredCompressedSize !== undefined ? entry.declaredCompressedSize : compressed.length;
    const flags = (entry.flags || 0) | 0x800;
    const mode = entry.mode !== undefined ? entry.mode : (entry.name.endsWith('/') ? 0o040755 : 0o100644);
    const madeBy = entry.madeBy !== undefined ? entry.madeBy : 3;
    const crc = entry.crc !== undefined ? entry.crc : crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((madeBy << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function manifest(overrides = {}) {
  return JSON.stringify({ manifest_version: 3, name: 'Tab Notes', version: '1.0.0', ...overrides });
}

function makeExtensionZip(options = {}) {
  const prefix = options.prefix ? `${String(options.prefix).replace(/\/+$/, '')}/` : '';
  const entries = [
    { name: prefix, data: '' },
    { name: `${prefix}manifest.json`, data: options.manifest !== undefined ? options.manifest : manifest() },
    { name: `${prefix}background.js`, data: 'chrome.runtime.onInstalled.addListener(() => {});' }
  ].filter((entry) => entry.name);
  return makeZip(entries);
}

function pngBuffer(extra = 40) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(extra, 0x41)
  ]);
}

function jpegBuffer(extra = 40) {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(extra, 0x42)]);
}

function webpBuffer(extra = 40) {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(extra + 8, 0);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, Buffer.from('WEBP', 'latin1'), Buffer.alloc(extra, 0x43)]);
}

function gifBuffer() {
  return Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(20, 0x44)]);
}

function buildMultipart({ fields = {}, files = [], boundary = '----extshoptestboundary' } = {}) {
  const parts = [];
  const entries = Array.isArray(fields) ? fields : Object.entries(fields);
  for (const [name, value] of entries) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field || 'file'}"; filename="${file.filename || 'file'}"\r\nContent-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`));
    parts.push(Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

// --- HTTP helpers ----------------------------------------------------------

function request(port, options = {}) {
  const { method = 'GET', path: requestPath = '/', headers = {}, body = null } = options;
  return new Promise((resolve, reject) => {
    let payload = null;
    if (body !== null && body !== undefined) {
      if (Buffer.isBuffer(body)) payload = body;
      else if (typeof body === 'string') payload = Buffer.from(body);
      else payload = Buffer.from(JSON.stringify(body));
    }
    const requestHeaders = { ...headers };
    if (payload && requestHeaders['Content-Type'] === undefined && requestHeaders['content-type'] === undefined) {
      requestHeaders['Content-Type'] = 'application/json';
    }
    if (payload && requestHeaders['Content-Length'] === undefined && requestHeaders['content-length'] === undefined) {
      requestHeaders['Content-Length'] = payload.length;
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers: requestHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (error) { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text, json, buffer });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function createClient(port) {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    set cookie(value) { cookie = value; },
    async req(options = {}) {
      const headers = { ...(options.headers || {}) };
      if (cookie && headers.Cookie === undefined && headers.cookie === undefined) headers.Cookie = cookie;
      const res = await request(port, { ...options, headers });
      const setCookie = res.headers['set-cookie'];
      if (setCookie) {
        const list = Array.isArray(setCookie) ? setCookie : [setCookie];
        for (const line of list) {
          if (line.startsWith('es_session=')) cookie = line.split(';')[0];
        }
      }
      return res;
    }
  };
}

async function postForm(client, requestPath, fields) {
  return client.req({
    method: 'POST',
    path: requestPath,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
}

async function postMultipart(client, requestPath, { fields = {}, files = [] }) {
  const mp = buildMultipart({ fields, files });
  return client.req({
    method: 'POST',
    path: requestPath,
    headers: { 'Content-Type': mp.contentType },
    body: mp.body
  });
}

function extractCsrf(html) {
  const match = /name="_csrf" value="([a-f0-9]+)"/.exec(html);
  if (!match) throw new Error('CSRF token not found in page');
  return match[1];
}

function extractSecret(html) {
  const match = /class="secret-code">([A-Z2-7]+)</.exec(html);
  if (!match) throw new Error('TOTP secret not found in page');
  return match[1];
}

function extractBackupCodes(html) {
  const codes = [];
  const pattern = /class="backup-code">([^<]+)</g;
  let match;
  while ((match = pattern.exec(html)) !== null) codes.push(match[1]);
  return codes;
}

function extractRecoveryCode(html) {
  const match = /class="secret-code recovery-code">([^<]+)</.exec(html);
  return match ? match[1].trim() : '';
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'napture-extshop-'));
}

async function startServer(options = {}) {
  const dataDir = options.dataDir || makeTempDir();
  const now = options.now || (() => Date.now());
  const env = {
    SETUP_TOKEN: 'test-setup-token',
    DATA_DIR: dataDir,
    PUBLISH_RATE_MAX: '50',
    ...(options.env || {})
  };
  const config = loadConfig(env);
  const logger = options.logger || { log() {}, error() {} };
  const server = createExtensionShopServer({
    config,
    dataDir,
    now,
    logger,
    fetchImpl: options.fetchImpl,
    verifyTurnstile: options.verifyTurnstile
  });
  const port = await listen(server);
  return {
    server,
    port,
    dataDir,
    config,
    store: server.store,
    close: () => close(server)
  };
}

const ADMIN = {
  email: 'asumi@example.com',
  password: 'correct-horse-battery'
};

async function completeSetup(client, options = {}) {
  const admin = { ...ADMIN, ...(options.admin || {}) };
  const setupToken = options.setupToken !== undefined ? options.setupToken : 'test-setup-token';
  const page = await client.req({ path: '/admin/setup' });
  const csrf = extractCsrf(page.text);
  const created = await postForm(client, '/admin/setup', {
    _csrf: csrf,
    stage: 'account',
    setupToken,
    email: admin.email,
    password: admin.password,
    confirmPassword: admin.password
  });
  const step2 = await client.req({ path: '/admin/setup' });
  const secret = extractSecret(step2.text);
  const code = totpCode(secret, options.now ? options.now() : Date.now());
  const confirmed = await postForm(client, '/admin/setup', {
    _csrf: csrf,
    stage: 'confirm',
    totpCode: code
  });
  return {
    admin,
    csrf,
    secret,
    created,
    step2,
    confirmed,
    codes: extractBackupCodes(confirmed.text),
    recoveryCode: extractRecoveryCode(confirmed.text)
  };
}

async function loginAdmin(client, options = {}) {
  const admin = { ...ADMIN, ...(options.admin || {}) };
  const page = await client.req({ path: '/admin/login' });
  const csrf = extractCsrf(page.text);
  const res = await postForm(client, '/admin/login', {
    _csrf: csrf,
    email: options.email !== undefined ? options.email : admin.email,
    password: options.password !== undefined ? options.password : admin.password,
    code: options.code
  });
  let dashboard = null;
  if (res.status === 303) {
    const page2 = await client.req({ path: '/admin' });
    dashboard = page2;
  }
  return { res, csrf, dashboard };
}

module.exports = {
  makeZip,
  manifest,
  makeExtensionZip,
  pngBuffer,
  jpegBuffer,
  webpBuffer,
  gifBuffer,
  buildMultipart,
  request,
  createClient,
  postForm,
  postMultipart,
  extractCsrf,
  extractSecret,
  extractBackupCodes,
  extractRecoveryCode,
  startServer,
  completeSetup,
  loginAdmin,
  makeTempDir,
  ADMIN
};
