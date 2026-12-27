'use strict';

// Napture Extension Shop server (shop.napture.xyz).
// Plain Node.js, no npm dependencies. Serves the public shop pages, the
// extension zip download, the publish form and the admin panel at /admin.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { loadConfig, loadEnvFile, PUBLIC_DIR } = require('./lib/config');
const { Store } = require('./lib/store');
const {
  SessionStore,
  parseCookies,
  serializeSessionCookie,
  clearSessionCookie,
  safeEqual,
  COOKIE_NAME
} = require('./lib/sessions');
const { validateExtensionFields, validateAdminAccount, validateAdminPassword, isValidSlug, cleanText } = require('./lib/validation');
const { validateScreenshot, validateExtensionZip, safeDownloadName, extForScreenshot } = require('./lib/uploads');
const { parseMultipart, getBoundary, MultipartError } = require('./lib/multipart');
const { createRateLimiter } = require('./lib/rate-limit');
const { verifyTurnstile } = require('./lib/turnstile');
const auth = require('./lib/auth');
const totp = require('./lib/totp');
const qr = require('./lib/qr');
const pages = require('./lib/pages');
const adminPages = require('./lib/admin-pages');

const MAX_FORM_BYTES = 64 * 1024;
const UPLOAD_NAME_PATTERN = /^[a-f0-9]{32}\.(zip|png|jpg|webp)$/;
const MEDIA_NAME_PATTERN = /^[a-f0-9]{32}\.(png|jpg|webp)$/;
const ROBOTS_TXT = 'User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /admin/\nDisallow: /api/\n';

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function contentSecurityPolicy(config) {
  const turnstileScript = config.turnstileEnabled ? ' https://challenges.cloudflare.com' : '';
  const turnstileFrame = config.turnstileEnabled ? 'https://challenges.cloudflare.com' : "'none'";
  return [
    "default-src 'self'",
    `script-src 'self'${turnstileScript}`,
    "style-src 'self'",
    "img-src 'self' data: https://api.producthunt.com",
    "font-src 'self'",
    "connect-src 'self'",
    `frame-src ${turnstileFrame}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ');
}

function setSecurityHeaders(res, config, pathname) {
  res.setHeader('Content-Security-Policy', contentSecurityPolicy(config));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
}

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(payload);
}

function sendHtml(res, status, html, method = 'GET', headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(html));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(method === 'HEAD' ? undefined : html);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', method = 'GET', headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(text));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(method === 'HEAD' ? undefined : text);
}

function redirect(res, location, headers = {}) {
  res.statusCode = 303;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end();
}

function sendMethodNotAllowed(res, allow) {
  res.statusCode = 405;
  res.setHeader('Allow', allow);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end('Method not allowed');
}

function formatWait(seconds) {
  if (seconds >= 90) return `${Math.ceil(seconds / 60)} minutes`;
  if (seconds >= 60) return 'about a minute';
  return `${seconds} seconds`;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const error = new Error('Payload too large');
        error.code = 'PAYLOAD_TOO_LARGE';
        reject(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function normalizeIp(value) {
  let ip = typeof value === 'string' ? value.trim() : '';
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
  ip = ip.split('%')[0];
  return ip.slice(0, 64);
}

function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return normalizeIp(cf) || 'unknown';
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return normalizeIp(forwarded.split(',')[0]) || 'unknown';
  return normalizeIp(req.socket && req.socket.remoteAddress) || 'unknown';
}

function resolveStaticPath(publicDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (error) {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = decoded === '/' ? '/index.html' : decoded;
  const normalized = path.posix.normalize(relative);
  if (!normalized.startsWith('/') || normalized.includes('..')) return null;
  const root = path.resolve(publicDir);
  const target = path.resolve(root, `.${normalized}`);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

async function serveStaticFile(req, res, publicDir, pathname) {
  const target = resolveStaticPath(publicDir, pathname);
  if (!target) return false;
  let stat;
  try {
    stat = await fs.promises.stat(target);
  } catch (error) {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(target).toLowerCase();
  const type = CONTENT_TYPES[ext];
  if (!type) return false;
  res.statusCode = 200;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', stat.size);
  const revalidate = ext === '.css' || ext === '.js' || ext === '.json';
  res.setHeader('Cache-Control', revalidate ? 'no-cache' : 'public, max-age=300');
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  await new Promise((resolve) => {
    const stream = fs.createReadStream(target);
    stream.on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
      resolve();
    });
    res.on('finish', resolve);
    stream.pipe(res);
  });
  return true;
}

function fieldValue(fields, name) {
  const value = fields ? fields[name] : undefined;
  if (Array.isArray(value)) return value.length ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

function fieldList(fields, name) {
  const value = fields ? fields[name] : undefined;
  if (Array.isArray(value)) return value;
  return typeof value === 'string' && value ? [value] : [];
}

function nonEmptyFiles(files, field) {
  return files.filter((file) => file.field === field && !(file.filename === '' && file.data.length === 0));
}

function formValues(fields) {
  return {
    name: fieldValue(fields, 'name'),
    author: fieldValue(fields, 'author'),
    email: fieldValue(fields, 'email'),
    bio: fieldValue(fields, 'bio'),
    description: fieldValue(fields, 'description'),
    category: fieldValue(fields, 'category'),
    version: fieldValue(fields, 'version'),
    githubUrl: fieldValue(fields, 'githubUrl'),
    license: fieldValue(fields, 'license')
  };
}

async function parseRequest(req, limit) {
  const contentType = String(req.headers['content-type'] || '');
  const declared = Number.parseInt(String(req.headers['content-length'] || ''), 10);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    const error = new Error('Payload too large');
    error.code = 'PAYLOAD_TOO_LARGE';
    throw error;
  }
  const raw = await readBody(req, limit);
  const boundary = getBoundary(contentType);
  if (boundary !== null) {
    return parseMultipart(raw, boundary);
  }
  if (/^application\/x-www-form-urlencoded\b/i.test(contentType)) {
    const params = new URLSearchParams(raw.toString('utf8'));
    const fields = {};
    for (const [key, value] of params) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) {
        const existing = fields[key];
        fields[key] = Array.isArray(existing) ? existing.concat(value) : [existing, value];
      } else {
        fields[key] = value;
      }
    }
    return { fields, files: [] };
  }
  if (contentType.trim() === '') {
    return { fields: {}, files: [] };
  }
  const error = new Error('Unsupported media type');
  error.code = 'UNSUPPORTED_MEDIA_TYPE';
  throw error;
}

function uploadPath(dataDir, name) {
  return path.join(dataDir, 'uploads', name);
}

function writeUpload(dataDir, buffer, ext) {
  const dir = path.join(dataDir, 'uploads');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(dir, name), buffer, { mode: 0o600 });
  return name;
}

function uploadsDirFor(dataDir) {
  return path.join(dataDir, 'uploads');
}

function extensionRecord(record, slug, nowIso) {
  return {
    slug,
    name: record.name,
    author: record.author,
    email: record.email || '',
    bio: record.bio,
    description: record.description,
    category: record.category,
    version: record.version,
    githubUrl: record.githubUrl || '',
    license: record.license || 'NONE',
    size: record.size,
    zipFile: record.zipFile,
    zipSha256: record.zipSha256 || '',
    screenshots: record.screenshots || [],
    manifestName: record.manifestName || '',
    manifestVersion: record.manifestVersion || '',
    status: 'published',
    downloads: { total: 0, daily: {} },
    createdAt: nowIso,
    updatedAt: nowIso,
    publishedAt: nowIso
  };
}

function createExtensionShopServer(options = {}) {
  const config = options.config || loadConfig(options.env || process.env);
  const now = options.now || (() => Date.now());
  const logger = options.logger || console;
  const publicDir = options.publicDir || PUBLIC_DIR;
  const dataDir = options.dataDir || config.dataDir;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const verifyTurnstileFn = options.verifyTurnstile || verifyTurnstile;
  const store = options.store || new Store({ file: path.join(dataDir, 'shop.json') });
  const sessions = new SessionStore({ now, ttlMs: config.sessionTtlMs });
  const uploadsDir = uploadsDirFor(dataDir);
  const maxUploadBodyBytes = config.maxZipBytes + config.maxScreenshots * config.maxScreenshotBytes + 2 * 1024 * 1024;

  const publishLimiter = createRateLimiter({
    max: config.publishRateMax,
    windowMs: config.publishRateWindowMs,
    now
  });
  const loginLimiter = createRateLimiter({
    max: config.loginRateMax,
    windowMs: config.loginRateWindowMs,
    now
  });
  const setupLimiter = createRateLimiter({ max: 20, windowMs: 15 * 60 * 1000, now });
  const loginFailures = new Map();
  const pendingBackupCodes = new Map();

  function isoNow() {
    return new Date(now()).toISOString();
  }

  function pendingCount() {
    return store.data.submissions.filter((sub) => sub.status === 'pending').length;
  }

  function sessionCookie(id) {
    return serializeSessionCookie(id, config.sessionTtlMs / 1000);
  }

  function readSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    return { cookieId: cookies[COOKIE_NAME] || null, session: sessions.get(cookies[COOKIE_NAME]) };
  }

  function ensureSession(req, res) {
    const { session } = readSession(req);
    if (session) return session;
    const fresh = sessions.create();
    res.setHeader('Set-Cookie', sessionCookie(fresh.id));
    return fresh;
  }

  function getFlash(req) {
    const { session } = readSession(req);
    if (!session || !session.flash) return { notice: '', errorMessage: '' };
    const flash = session.flash;
    session.flash = null;
    return { notice: flash.type === 'success' ? flash.message : '', errorMessage: flash.type === 'error' ? flash.message : '' };
  }

  function setFlash(req, type, message) {
    const { session } = readSession(req);
    if (session) session.flash = { type, message };
  }

  function verifyCsrf(req, fields) {
    const { session } = readSession(req);
    if (!session) return null;
    const token = fieldValue(fields, '_csrf');
    if (!safeEqual(token, session.csrf)) return null;
    return session;
  }

  function requireAdmin(req, res) {
    const admin = store.data.admin;
    if (!admin) {
      redirect(res, '/admin/setup');
      return null;
    }
    if (!admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return null;
    }
    const { session } = readSession(req);
    if (!session || session.userId !== admin.id) {
      redirect(res, '/admin/login');
      return null;
    }
    return { admin, session };
  }

  function forbiddenPage(res, config) {
    const html = adminPages.adminMessagePage({
      config,
      title: 'Forbidden',
      heading: 'Invalid request',
      message: 'The form token was missing or expired. Go back, reload the page and try again.',
      linkHref: '/admin',
      linkLabel: 'Back to admin'
    });
    sendHtml(res, 403, html);
  }

  function removeUploadIfUnused(name) {
    if (typeof name !== 'string' || !UPLOAD_NAME_PATTERN.test(name)) return;
    const { zips, shots } = store.referencedFiles();
    if (zips.has(name) || shots.has(name)) return;
    try {
      fs.unlinkSync(path.join(uploadsDir, name));
    } catch (error) {
      // Already gone or never written.
    }
  }

  function cleanupOrphanUploads() {
    let names;
    try {
      names = fs.readdirSync(uploadsDir);
    } catch (error) {
      return;
    }
    for (const name of names) {
      if (MEDIA_NAME_PATTERN.test(name) || /^[a-f0-9]{32}\.zip$/.test(name)) removeUploadIfUnused(name);
    }
  }

  function checkUploads({ files, values, errors, config: cfg, requireZip, requireRights, fields }) {
    if (requireRights && fieldValue(fields, 'rights') !== 'yes') {
      errors.rights = 'Confirm that you have the right to distribute this extension and its screenshots.';
    }
    const zipFiles = nonEmptyFiles(files, 'zip');
    let zip = null;
    if (zipFiles.length > 1) {
      errors.zip = 'Attach one extension .zip file.';
    } else if (zipFiles.length === 1) {
      const result = validateExtensionZip(zipFiles[0].data, {
        maxBytes: cfg.maxZipBytes,
        maxFiles: cfg.maxZipFiles,
        maxTotalBytes: cfg.maxZipUnpackedBytes
      });
      if (!result.ok) errors.zip = result.message;
      else zip = { buffer: zipFiles[0].data, manifest: result.manifest };
    } else if (requireZip) {
      errors.zip = 'Choose an extension .zip file.';
    }

    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const screenshots = [];
    if (shotFiles.length > cfg.maxScreenshots) {
      errors.screenshots = `Add up to ${cfg.maxScreenshots} screenshots.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: cfg.maxScreenshotBytes });
        if (!check.ok) {
          errors.screenshots = check.message;
          break;
        }
        screenshots.push({ data: file.data, ext: check.ext });
      }
    }
    return { zip, screenshots, zipFiles, shotFiles };
  }

  function saveUploads(zip, screenshots) {
    const written = [];
    try {
      let zipFile = null;
      let zipSha256 = '';
      if (zip) {
        zipFile = writeUpload(dataDir, zip.buffer, 'zip');
        written.push(zipFile);
        zipSha256 = crypto.createHash('sha256').update(zip.buffer).digest('hex');
      }
      const shots = [];
      for (const shot of screenshots) {
        const file = writeUpload(dataDir, shot.data, shot.ext);
        written.push(file);
        shots.push({ file, type: shot.ext });
      }
      return { zipFile, zipSha256, screenshots: shots };
    } catch (error) {
      for (const name of written) {
        try { fs.unlinkSync(path.join(uploadsDir, name)); } catch (e) {}
      }
      throw error;
    }
  }

  function accountLockKey(email) {
    const account = crypto
      .createHash('sha256')
      .update(String(email || '').trim().toLowerCase())
      .digest('hex')
      .slice(0, 24);
    return `acct:${account}`;
  }

  function lockKeys(ip, email) {
    return [`ip:${ip}`, accountLockKey(email)];
  }

  function lockedSeconds(key) {
    const entry = loginFailures.get(key);
    if (!entry) return 0;
    const t = now();
    if (entry.lockedUntil && entry.lockedUntil > t) return Math.ceil((entry.lockedUntil - t) / 1000);
    if (entry.lockedUntil && entry.lockedUntil <= t) {
      loginFailures.delete(key);
      return 0;
    }
    if (t - entry.firstAt > config.adminLockoutMs) {
      loginFailures.delete(key);
      return 0;
    }
    return 0;
  }

  function recordLoginFailure(key) {
    const t = now();
    let entry = loginFailures.get(key);
    if (!entry || (t - entry.firstAt > config.adminLockoutMs && !(entry.lockedUntil > t))) {
      entry = { count: 0, firstAt: t, lockedUntil: 0 };
    }
    entry.count += 1;
    if (entry.count >= config.adminMaxFailures) entry.lockedUntil = t + config.adminLockoutMs;
    loginFailures.set(key, entry);
  }

  async function serveAttachment(res, filePath, downloadName, contentType, method, options = {}) {
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch (error) {
      return false;
    }
    if (!stat.isFile()) return false;
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    if (options.inline) {
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('Cache-Control', 'no-store');
    }
    res.setHeader('Content-Length', stat.size);
    if (method === 'HEAD') {
      res.end();
      return true;
    }
    await new Promise((resolve) => {
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
        resolve();
      });
      res.on('finish', resolve);
      stream.pipe(res);
    });
    return true;
  }

  // ---------------------------------------------------------------------
  // Public: publish
  // ---------------------------------------------------------------------
  async function handlePublish(req, res, method) {
    const ip = clientIp(req);
    const rate = publishLimiter.check(ip);
    if (!rate.allowed) {
      const message = `Too many submissions from this connection. Please try again in ${formatWait(rate.retryAfterSeconds)}.`;
      const html = pages.renderPublish({ config, errorMessage: message });
      sendHtml(res, 429, html, method, { 'Retry-After': String(rate.retryAfterSeconds) });
      return;
    }

    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      if (error && error.code === 'PAYLOAD_TOO_LARGE') {
        const html = pages.renderPublish({ config, errorMessage: 'The upload is too large. The zip limit is 25 MB and each screenshot is 2 MB.' });
        sendHtml(res, 413, html, method, { Connection: 'close' });
        return;
      }
      const html = pages.renderPublish({ config, errorMessage: 'The form could not be read. Please try again.' });
      sendHtml(res, 400, html, method);
      return;
    }

    const { fields, files } = parsed;
    const values = formValues(fields);

    // Honeypot: real people never see or fill this field.
    if (fieldValue(fields, 'website').trim() !== '') {
      const html = pages.renderPublish({ config, values, errorMessage: 'Your submission was not accepted.' });
      sendHtml(res, 400, html, method);
      return;
    }

    if (config.turnstileEnabled) {
      let check;
      try {
        check = await verifyTurnstileFn({
          token: fieldValue(fields, 'cf-turnstile-response'),
          secret: config.turnstileSecretKey,
          remoteIp: ip === 'unknown' ? undefined : ip,
          fetchImpl,
          verifyUrl: config.turnstileVerifyUrl
        });
      } catch (error) {
        check = { ok: false };
      }
      if (!check.ok) {
        const html = pages.renderPublish({ config, values, errorMessage: 'The spam check did not pass. Please try again.' });
        sendHtml(res, 400, html, method);
        return;
      }
    }

    const validation = validateExtensionFields(values, { requireEmail: true });
    const errors = { ...validation.errors };
    const uploads = checkUploads({ files, values, errors, config, requireZip: true, requireRights: true, fields });

    if (Object.keys(errors).length > 0) {
      const html = pages.renderPublish({ config, values, errors, errorMessage: 'Please fix the highlighted fields.' });
      sendHtml(res, 400, html, method);
      return;
    }

    const saved = saveUploads(uploads.zip, uploads.screenshots);
    const record = {
      ...validation.values,
      size: uploads.zip.buffer.length,
      zipFile: saved.zipFile,
      zipSha256: saved.zipSha256,
      screenshots: saved.screenshots,
      manifestName: uploads.zip.manifest.name,
      manifestVersion: uploads.zip.manifest.version,
      slug: store.nextSlug(validation.values.name)
    };
    try {
      store.addSubmission({ data: record, submittedAt: isoNow() });
    } catch (error) {
      removeUploadIfUnused(saved.zipFile);
      for (const shot of saved.screenshots) removeUploadIfUnused(shot.file);
      throw error;
    }

    sendHtml(res, 200, pages.renderPublishSuccess({ email: validation.values.email, config }), method);
  }

  // ---------------------------------------------------------------------
  // Admin: setup
  // ---------------------------------------------------------------------
  async function handleAdminSetupGet(req, res, method) {
    const admin = store.data.admin;
    if (admin && admin.totpConfirmed) {
      redirect(res, '/admin/login');
      return;
    }
    const session = ensureSession(req, res);
    if (!admin) {
      sendHtml(res, 200, adminPages.renderSetupStep1({ config, csrf: session.csrf }), method);
      return;
    }
    if (session.setupAdminId !== admin.id) {
      const html = adminPages.renderSetupStep1({
        config,
        csrf: session.csrf,
        errorMessage: 'Enter the setup token again to continue setting up the authenticator.'
      });
      sendHtml(res, 200, html, method);
      return;
    }
    const otpauth = totp.otpauthUrl(admin.totpSecret, admin.email);
    sendHtml(
      res,
      200,
      adminPages.renderSetupStep2({
        config,
        csrf: session.csrf,
        secret: admin.totpSecret,
        otpauthUrl: otpauth,
        qr: qr.qrSvg(otpauth, { label: 'Authenticator QR code' })
      }),
      method
    );
  }

  async function handleAdminSetupPost(req, res, method) {
    const admin = store.data.admin;
    if (admin && admin.totpConfirmed) {
      redirect(res, '/admin/login');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, adminPages.adminMessagePage({ config, title: 'Bad request', heading: 'Invalid request', message: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyCsrf(req, fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }
    const ip = clientIp(req);
    if (!setupLimiter.check(ip).allowed) {
      const html = adminPages.adminMessagePage({
        config,
        title: 'Too many attempts',
        heading: 'Too many attempts',
        message: 'Wait a few minutes, then try again.'
      });
      sendHtml(res, 429, html, method, { 'Retry-After': '900' });
      return;
    }

    const stage = fieldValue(fields, 'stage') || 'account';

    if (stage === 'account') {
      const setupToken = fieldValue(fields, 'setupToken');
      const tokenOk = auth.setupTokenMatches(setupToken, config.setupToken);
      if (!config.setupToken) {
        const html = adminPages.renderSetupStep1({
          config,
          csrf: session.csrf,
          errorMessage: 'SETUP_TOKEN is not set on the server. Add it to the environment and restart.'
        });
        sendHtml(res, 400, html, method);
        return;
      }
      if (!tokenOk) {
        const html = adminPages.renderSetupStep1({
          config,
          csrf: session.csrf,
          values: { email: fieldValue(fields, 'email') },
          errors: { setupToken: 'The setup token is not correct.' }
        });
        sendHtml(res, 403, html, method);
        return;
      }

      if (admin && !admin.totpConfirmed) {
        session.setupAdminId = admin.id;
        redirect(res, '/admin/setup');
        return;
      }

      const validation = validateAdminAccount({
        email: fieldValue(fields, 'email'),
        password: fieldValue(fields, 'password'),
        confirmPassword: fieldValue(fields, 'confirmPassword')
      });
      if (!validation.ok) {
        const html = adminPages.renderSetupStep1({
          config,
          csrf: session.csrf,
          values: { email: fieldValue(fields, 'email') },
          errors: validation.errors
        });
        sendHtml(res, 400, html, method);
        return;
      }
      const { account, backupCodesPlain, recoveryCodePlain } = auth.createAdminAccount(validation.values);
      store.mutate((data) => { data.admin = account; });
      pendingBackupCodes.set(account.id, { codes: backupCodesPlain, recoveryCode: recoveryCodePlain });
      session.setupAdminId = account.id;
      redirect(res, '/admin/setup');
      return;
    }

    if (stage === 'confirm') {
      if (!admin || admin.totpConfirmed) {
        redirect(res, '/admin/setup');
        return;
      }
      if (session.setupAdminId !== admin.id) {
        redirect(res, '/admin/setup');
        return;
      }
      const code = fieldValue(fields, 'totpCode');
      const otpauth = totp.otpauthUrl(admin.totpSecret, admin.email);
      if (!auth.verifyAdminTotp(admin, code, now())) {
        const html = adminPages.renderSetupStep2({
          config,
          csrf: session.csrf,
          secret: admin.totpSecret,
          otpauthUrl: otpauth,
          qr: qr.qrSvg(otpauth, { label: 'Authenticator QR code' }),
          errorMessage: 'That code is not valid. Check the time on your device and try the current code.'
        });
        sendHtml(res, 400, html, method);
        return;
      }

      const pending = pendingBackupCodes.get(admin.id);
      let codes;
      let recoveryCode = '';
      if (!pending) {
        const fresh = auth.createBackupCodes();
        codes = fresh.plain;
        store.mutate((data) => {
          data.admin.backupCodes = fresh.stored;
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      } else {
        codes = pending.codes;
        recoveryCode = pending.recoveryCode || '';
        store.mutate((data) => {
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      }
      pendingBackupCodes.delete(admin.id);
      session.setupAdminId = null;
      sendHtml(res, 200, adminPages.renderBackupCodes({ config, codes, recoveryCode }), method);
      return;
    }

    redirect(res, '/admin/setup');
  }

  // ---------------------------------------------------------------------
  // Admin: login / logout
  // ---------------------------------------------------------------------
  async function handleAdminLoginGet(req, res, method) {
    const admin = store.data.admin;
    if (!admin || !admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return;
    }
    const { session } = readSession(req);
    if (session && session.userId === admin.id) {
      redirect(res, '/admin');
      return;
    }
    const fresh = ensureSession(req, res);
    sendHtml(res, 200, adminPages.renderLogin({ config, csrf: fresh.csrf }), method);
  }

  async function handleAdminLoginPost(req, res, method) {
    const admin = store.data.admin;
    if (!admin || !admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, adminPages.renderLogin({ config, csrf: '', errorMessage: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyCsrf(req, fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }

    const ip = clientIp(req);
    const rate = loginLimiter.check(`login:ip:${ip}`);
    if (!rate.allowed) {
      const message = `Too many login attempts. Try again in ${formatWait(rate.retryAfterSeconds)}.`;
      sendHtml(res, 429, adminPages.renderLogin({ config, csrf: session.csrf, errorMessage: message }), method, {
        'Retry-After': String(rate.retryAfterSeconds)
      });
      return;
    }

    // Email is the account identifier. Old accounts may still carry a
    // username field, but it is not asked for and not checked.
    const email = fieldValue(fields, 'email');
    const password = fieldValue(fields, 'password');
    const code = fieldValue(fields, 'code').trim();
    const keys = lockKeys(ip, email);
    let locked = 0;
    for (const key of keys) locked = Math.max(locked, lockedSeconds(key));
    if (locked > 0) {
      const message = `Too many failed attempts. Try again in ${formatWait(locked)}.`;
      sendHtml(res, 429, adminPages.renderLogin({ config, csrf: session.csrf, errorMessage: message }), method, {
        'Retry-After': String(locked)
      });
      return;
    }

    const renderError = (status) => {
      const html = adminPages.renderLogin({
        config,
        csrf: session.csrf,
        values: { email },
        errorMessage: 'The email, password or code is not correct.'
      });
      sendHtml(res, status, html, method);
    };

    if (!email.trim() || !password || !code) {
      const html = adminPages.renderLogin({
        config,
        csrf: session.csrf,
        values: { email },
        errorMessage: 'Enter your email, password and 6 digit code (or backup code).'
      });
      sendHtml(res, 400, html, method);
      return;
    }

    const emailOk = safeEqual(email.trim().toLowerCase(), admin.email.toLowerCase());
    const passwordOk = auth.verifyPassword(password, admin);

    let codeOk = false;
    if (emailOk && passwordOk) {
      if (/^\d{6}$/.test(code)) {
        codeOk = auth.verifyAdminTotp(admin, code, now());
      } else {
        const used = auth.consumeBackupCode(admin, code, now());
        if (used) {
          store.save();
          codeOk = true;
        }
      }
    }

    if (!(emailOk && passwordOk && codeOk)) {
      for (const key of keys) recordLoginFailure(key);
      renderError(401);
      return;
    }

    for (const key of keys) loginFailures.delete(key);
    const fresh = sessions.rotate(session.id, { userId: admin.id });
    redirect(res, '/admin', { 'Set-Cookie': sessionCookie(fresh.id) });
  }

  // ---------------------------------------------------------------------
  // Admin: lost-access recovery (/admin/recover)
  // ---------------------------------------------------------------------
  const RECOVERY_WINDOW_MS = 10 * 60 * 1000;

  function activeRecovery(session, admin) {
    const rec = session && session.recovery;
    if (!rec || !admin || rec.adminId !== admin.id) return null;
    if (!(rec.expiresAt > now())) {
      session.recovery = null;
      return null;
    }
    return rec;
  }

  function sendRecoverStep3(res, session, admin, method, errorMessage = '') {
    const otpauth = totp.otpauthUrl(admin.totpSecret, admin.email);
    sendHtml(res, errorMessage ? 400 : 200, adminPages.renderRecoverStep3({
      config,
      csrf: session.csrf,
      secret: admin.totpSecret,
      qr: qr.qrSvg(otpauth, { label: 'Authenticator QR code' }),
      errorMessage
    }), method);
  }

  function handleAdminRecoverGet(req, res, method) {
    const admin = store.data.admin;
    if (!admin) {
      redirect(res, '/admin/setup');
      return;
    }
    const session = ensureSession(req, res);
    const rec = activeRecovery(session, admin);
    if (rec) {
      // After the password step the old TOTP secret is gone and a new one
      // waits for confirmation. Before that, show the password step.
      if (admin.totpConfirmed) {
        sendHtml(res, 200, adminPages.renderRecoverStep2({ config, csrf: session.csrf }), method);
      } else {
        sendRecoverStep3(res, session, admin, method);
      }
      return;
    }
    if (!admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return;
    }
    sendHtml(res, 200, adminPages.renderRecoverStep1({ config, csrf: session.csrf }), method);
  }

  async function handleAdminRecoverPost(req, res, method) {
    const admin = store.data.admin;
    if (!admin) {
      redirect(res, '/admin/setup');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: '', errorMessage: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyCsrf(req, fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }
    const stage = fieldValue(fields, 'stage') || 'verify';
    const ip = clientIp(req);

    if (stage === 'verify') {
      if (!admin.totpConfirmed) {
        redirect(res, '/admin/setup');
        return;
      }
      const rate = loginLimiter.check(`recover:ip:${ip}`);
      if (!rate.allowed) {
        const message = `Too many recovery attempts. Try again in ${formatWait(rate.retryAfterSeconds)}.`;
        sendHtml(res, 429, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: message }), method, {
          'Retry-After': String(rate.retryAfterSeconds)
        });
        return;
      }
      const keys = lockKeys(ip, admin.email);
      let locked = 0;
      for (const key of keys) locked = Math.max(locked, lockedSeconds(key));
      if (locked > 0) {
        const message = `Too many failed attempts. Try again in ${formatWait(locked)}.`;
        sendHtml(res, 429, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: message }), method, {
          'Retry-After': String(locked)
        });
        return;
      }
      const code = fieldValue(fields, 'recoveryCode');
      if (!code.trim()) {
        sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: 'Enter your 20 digit recovery code.' }), method);
        return;
      }
      if (!auth.hasActiveRecoveryCode(admin)) {
        const message = 'There is no active recovery code for this account. Log in and make one on the dashboard, or run the reset-admin command on the server.';
        sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: message }), method);
        return;
      }
      if (!auth.verifyRecoveryCode(admin, code)) {
        for (const key of keys) recordLoginFailure(key);
        sendHtml(res, 401, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: 'That recovery code is not correct.' }), method);
        return;
      }
      for (const key of keys) loginFailures.delete(key);
      session.recovery = { adminId: admin.id, verifiedAt: now(), expiresAt: now() + RECOVERY_WINDOW_MS };
      redirect(res, '/admin/recover');
      return;
    }

    const rec = activeRecovery(session, admin);
    if (!rec) {
      redirect(res, '/admin/recover');
      return;
    }

    if (stage === 'password') {
      if (!admin.totpConfirmed) {
        redirect(res, '/admin/recover');
        return;
      }
      const password = fieldValue(fields, 'password');
      const confirmPassword = fieldValue(fields, 'confirmPassword');
      const check = validateAdminPassword(password, confirmPassword);
      if (!check.ok) {
        sendHtml(res, 400, adminPages.renderRecoverStep2({
          config,
          csrf: session.csrf,
          errors: check.errors,
          errorMessage: 'Please fix the highlighted fields.'
        }), method);
        return;
      }
      if (!auth.hasActiveRecoveryCode(admin)) {
        session.recovery = null;
        sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: 'That recovery code was already used.' }), method);
        return;
      }
      const freshCodes = auth.createBackupCodes();
      const { salt, hash } = auth.hashPassword(password);
      store.mutate((data) => {
        const target = data.admin;
        if (!target || target.id !== admin.id) return;
        // The old recovery code is used up now. The old TOTP secret and old
        // backup codes are replaced; the new secret waits for step 3.
        if (target.recoveryCode && !target.recoveryCode.usedAt) target.recoveryCode.usedAt = now();
        target.passwordSalt = salt;
        target.passwordHash = hash;
        target.totpSecret = totp.generateSecret();
        target.totpConfirmed = false;
        target.backupCodes = freshCodes.stored;
        target.backupCodesShown = false;
      });
      pendingBackupCodes.set(admin.id, { codes: freshCodes.plain, recoveryCode: '' });
      // Other logged-in sessions stop working. Keep this one for step 3.
      sessions.destroyForUser(admin.id, session.id);
      for (const key of lockKeys(ip, admin.email)) loginFailures.delete(key);
      redirect(res, '/admin/recover');
      return;
    }

    if (stage === 'confirm') {
      if (admin.totpConfirmed) {
        redirect(res, '/admin/recover');
        return;
      }
      const code = fieldValue(fields, 'totpCode');
      if (!auth.verifyAdminTotp(admin, code, now())) {
        sendRecoverStep3(res, session, admin, method, 'That code is not valid. Check the time on your device and try the current code.');
        return;
      }
      const pending = pendingBackupCodes.get(admin.id);
      let codes;
      if (!pending) {
        const fresh = auth.createBackupCodes();
        codes = fresh.plain;
        store.mutate((data) => {
          if (!data.admin || data.admin.id !== admin.id) return;
          data.admin.backupCodes = fresh.stored;
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      } else {
        codes = pending.codes;
        store.mutate((data) => {
          if (!data.admin || data.admin.id !== admin.id) return;
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      }
      pendingBackupCodes.delete(admin.id);
      session.recovery = null;
      // Recovery ends logged out: log in again with the new password.
      sessions.destroy(session.id);
      sendHtml(res, 200, adminPages.renderBackupCodes({ config, codes, recoveryCode: '', recovery: true }), method, {
        'Set-Cookie': clearSessionCookie()
      });
      return;
    }

    redirect(res, '/admin/recover');
  }

  async function handleAdminRecoveryCodePost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const { plain, stored } = auth.createRecoveryCode();
    store.mutate((data) => {
      const target = data.admin;
      if (!target || target.id !== ctx.admin.id) return;
      target.recoveryCode = stored;
      target.recoveryCodeShown = true;
    });
    sendHtml(res, 200, adminPages.renderGeneratedRecoveryCode({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      pendingCount: pendingCount(),
      code: plain
    }), method);
  }

  async function handleAdminLogoutPost(req, res, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    const session = verifyCsrf(req, parsed.fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }
    sessions.destroy(session.id);
    redirect(res, '/admin/login', { 'Set-Cookie': clearSessionCookie() });
  }

  // ---------------------------------------------------------------------
  // Admin: pages
  // ---------------------------------------------------------------------
  function renderAdminDashboard(req, res, ctx, method) {
    const stats = store.stats(now());
    const flash = getFlash(req);
    let content = adminPages.renderDashboard({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      stats
    });
    const flashHtml = [
      flash.errorMessage ? `<div class="form-status is-error" role="alert">${flash.errorMessage.replace(/[<>&]/g, '')}</div>` : '',
      flash.notice ? `<div class="form-status is-success" role="status">${flash.notice.replace(/[<>&]/g, '')}</div>` : ''
    ].filter(Boolean).join('\n');
    if (flashHtml) content = content.replace('<div class="admin-wrap">', `<div class="admin-wrap">\n${flashHtml}`);
    sendHtml(res, 200, content, method);
  }

  function handleSubmissionsList(req, res, ctx, method) {
    const flash = getFlash(req);
    sendHtml(
      res,
      200,
      adminPages.renderSubmissions({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount(),
        submissions: store.data.submissions,
        notice: flash.notice,
        errorMessage: flash.errorMessage
      }),
      method
    );
  }

  function handleSubmissionDetail(req, res, ctx, sub, method, extra = {}) {
    sendHtml(
      res,
      200,
      adminPages.renderSubmissionDetail({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        submission: sub,
        pendingCount: pendingCount(),
        errorMessage: extra.errorMessage || '',
        notice: extra.notice || ''
      }),
      method
    );
  }

  // ---------------------------------------------------------------------
  // Admin: submissions
  // ---------------------------------------------------------------------
  async function handleSubmissionEditPost(req, res, ctx, sub, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      const html = adminPages.renderSubmissionDetail({
        config, csrf: ctx.session.csrf, admin: ctx.admin, submission: sub, pendingCount: pendingCount(),
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      sendHtml(res, 400, html, method);
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    if (sub.status === 'approved') {
      redirect(res, `/admin/submissions/${sub.id}`);
      return;
    }
    const record = sub.data || {};
    const validation = validateExtensionFields({
      name: fieldValue(fields, 'name'),
      author: fieldValue(fields, 'author'),
      email: record.email || '',
      bio: fieldValue(fields, 'bio'),
      description: fieldValue(fields, 'description'),
      category: fieldValue(fields, 'category'),
      version: fieldValue(fields, 'version'),
      githubUrl: fieldValue(fields, 'githubUrl'),
      license: fieldValue(fields, 'license')
    }, { requireEmail: false });
    const errors = { ...validation.errors };

    const removeList = fieldList(fields, 'remove_screenshot');
    const existing = Array.isArray(record.screenshots) ? record.screenshots : [];
    const kept = existing.filter((shot) => !removeList.includes(shot.file));
    const removed = existing.filter((shot) => removeList.includes(shot.file));
    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const newShots = [];
    if (kept.length + shotFiles.length > config.maxScreenshots) {
      errors.screenshots = `Add up to ${config.maxScreenshots} screenshots in total.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: config.maxScreenshotBytes });
        if (!check.ok) {
          errors.screenshots = check.message;
          break;
        }
        newShots.push({ data: file.data, ext: check.ext });
      }
    }

    if (Object.keys(errors).length > 0) {
      const html = adminPages.renderSubmissionDetail({
        config, csrf: ctx.session.csrf, admin: ctx.admin, submission: sub, pendingCount: pendingCount(),
        errorMessage: 'Please fix these fields: ' + Object.values(errors).join(' ')
      });
      sendHtml(res, 400, html, method);
      return;
    }

    let saved;
    try {
      saved = saveUploads(null, newShots);
    } catch (error) {
      throw error;
    }
    store.mutate((data) => {
      sub.data = {
        ...record,
        ...validation.values,
        email: record.email || '',
        screenshots: kept.concat(saved.screenshots)
      };
    });
    for (const shot of removed) removeUploadIfUnused(shot.file);
    setFlash(req, 'success', 'Submission updated.');
    redirect(res, `/admin/submissions/${sub.id}`);
  }

  function handleSubmissionApprovePost(req, res, ctx, sub, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    if (sub.status === 'approved') {
      setFlash(req, 'error', 'This submission was already approved.');
      redirect(res, `/admin/submissions/${sub.id}`);
      return;
    }
    const record = sub.data || {};
    const iso = isoNow();
    const slug = store.nextSlug(record.name || 'extension');
    const extension = extensionRecord(record, slug, iso);
    extension.id = crypto.randomBytes(8).toString('hex');
    store.mutate((data) => {
      data.extensions.push(extension);
      sub.status = 'approved';
      sub.reviewedAt = iso;
      if (sub.data) sub.data.slug = slug;
    });
    setFlash(req, 'success', `Published as /extensions/${slug}.`);
    redirect(res, `/admin/submissions/${sub.id}`);
  }

  function handleSubmissionRejectPost(req, res, ctx, sub, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const note = cleanText(fieldValue(fields, 'note')).slice(0, 1000);
    store.mutate(() => {
      sub.status = 'rejected';
      sub.note = note;
      sub.reviewedAt = isoNow();
    });
    setFlash(req, 'success', 'Submission marked as rejected.');
    redirect(res, `/admin/submissions/${sub.id}`);
  }

  // ---------------------------------------------------------------------
  // Admin: published extensions
  // ---------------------------------------------------------------------
  function handlePublishedList(req, res, ctx, method) {
    const flash = getFlash(req);
    sendHtml(
      res,
      200,
      adminPages.renderPublishedList({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount(),
        extensions: store.data.extensions,
        notice: flash.notice,
        errorMessage: flash.errorMessage
      }),
      method
    );
  }

  function handlePublishedNewGet(req, res, ctx, method) {
    sendHtml(
      res,
      200,
      adminPages.renderPublishedNew({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount()
      }),
      method
    );
  }

  async function handlePublishedNewPost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      const html = adminPages.renderPublishedNew({
        config, csrf: ctx.session.csrf, admin: ctx.admin, pendingCount: pendingCount(),
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      sendHtml(res, 400, html, method);
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const values = formValues(fields);
    const validation = validateExtensionFields(values, { requireEmail: false });
    const errors = { ...validation.errors };
    const uploads = checkUploads({ files, values, errors, config, requireZip: true, requireRights: true, fields });
    if (Object.keys(errors).length > 0) {
      const html = adminPages.renderPublishedNew({
        config, csrf: ctx.session.csrf, admin: ctx.admin, pendingCount: pendingCount(),
        values, errors, errorMessage: 'Please fix the highlighted fields.'
      });
      sendHtml(res, 400, html, method);
      return;
    }
    const saved = saveUploads(uploads.zip, uploads.screenshots);
    const iso = isoNow();
    const slug = store.nextSlug(validation.values.name);
    const record = {
      ...validation.values,
      size: uploads.zip.buffer.length,
      zipFile: saved.zipFile,
      zipSha256: saved.zipSha256,
      screenshots: saved.screenshots,
      manifestName: uploads.zip.manifest.name,
      manifestVersion: uploads.zip.manifest.version
    };
    const extension = extensionRecord(record, slug, iso);
    extension.id = crypto.randomBytes(8).toString('hex');
    store.mutate((data) => { data.extensions.push(extension); });
    setFlash(req, 'success', `Published ${extension.name} at /extensions/${slug}.`);
    redirect(res, `/admin/published/${extension.id}/edit`);
  }

  function handlePublishedEditGet(req, res, ctx, ext, method, extra = {}) {
    sendHtml(
      res,
      extra.status || 200,
      adminPages.renderPublishedEdit({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount(),
        ext,
        errors: extra.errors || {},
        errorMessage: extra.errorMessage || '',
        notice: extra.notice || ''
      }),
      method
    );
  }

  async function handlePublishedEditPost(req, res, ctx, ext, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      handlePublishedEditGet(req, res, ctx, ext, method, {
        status: 400,
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const validation = validateExtensionFields({
      name: fieldValue(fields, 'name'),
      author: fieldValue(fields, 'author'),
      email: ext.email || '',
      bio: fieldValue(fields, 'bio'),
      description: fieldValue(fields, 'description'),
      category: fieldValue(fields, 'category'),
      version: fieldValue(fields, 'version'),
      githubUrl: fieldValue(fields, 'githubUrl'),
      license: fieldValue(fields, 'license')
    }, { requireEmail: false });
    const errors = { ...validation.errors };

    const removeList = fieldList(fields, 'remove_screenshot');
    const existing = Array.isArray(ext.screenshots) ? ext.screenshots : [];
    const kept = existing.filter((shot) => !removeList.includes(shot.file));
    const removed = existing.filter((shot) => removeList.includes(shot.file));
    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const newShots = [];
    if (kept.length + shotFiles.length > config.maxScreenshots) {
      errors.screenshots = `Add up to ${config.maxScreenshots} screenshots in total.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: config.maxScreenshotBytes });
        if (!check.ok) {
          errors.screenshots = check.message;
          break;
        }
        newShots.push({ data: file.data, ext: check.ext });
      }
    }

    const zipFiles = nonEmptyFiles(files, 'zip');
    let newZip = null;
    if (zipFiles.length > 1) {
      errors.zip = 'Attach one extension .zip file.';
    } else if (zipFiles.length === 1) {
      const check = validateExtensionZip(zipFiles[0].data, {
        maxBytes: config.maxZipBytes,
        maxFiles: config.maxZipFiles,
        maxTotalBytes: config.maxZipUnpackedBytes
      });
      if (!check.ok) errors.zip = check.message;
      else newZip = { buffer: zipFiles[0].data, manifest: check.manifest };
    }

    if (Object.keys(errors).length > 0) {
      handlePublishedEditGet(req, res, ctx, ext, method, {
        status: 400,
        errors,
        errorMessage: 'Please fix the highlighted fields.'
      });
      return;
    }

    const saved = saveUploads(newZip, newShots);
    const oldZip = ext.zipFile;
    store.mutate(() => {
      Object.assign(ext, validation.values, {
        screenshots: kept.concat(saved.screenshots),
        updatedAt: isoNow()
      });
      if (newZip) {
        ext.zipFile = saved.zipFile;
        ext.size = newZip.buffer.length;
        ext.zipSha256 = saved.zipSha256;
        ext.manifestName = newZip.manifest.name;
        ext.manifestVersion = newZip.manifest.version;
      }
    });
    if (newZip && oldZip && oldZip !== saved.zipFile) removeUploadIfUnused(oldZip);
    for (const shot of removed) removeUploadIfUnused(shot.file);
    setFlash(req, 'success', 'Extension saved.');
    redirect(res, `/admin/published/${ext.id}/edit`);
  }

  function handlePublishedTogglePost(req, res, ctx, ext, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    store.mutate(() => {
      ext.status = ext.status === 'published' ? 'unpublished' : 'published';
    });
    setFlash(req, 'success', ext.status === 'published' ? 'Extension published.' : 'Extension unpublished.');
    redirect(res, '/admin/published');
  }

  function handlePublishedDeletePost(req, res, ctx, ext, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const oldZip = ext.zipFile;
    const oldShots = (ext.screenshots || []).map((shot) => shot.file);
    store.mutate((data) => {
      data.extensions = data.extensions.filter((item) => item.id !== ext.id);
    });
    removeUploadIfUnused(oldZip);
    for (const file of oldShots) removeUploadIfUnused(file);
    setFlash(req, 'success', 'Extension deleted.');
    redirect(res, '/admin/published');
  }

  // ---------------------------------------------------------------------
  // Request router
  // ---------------------------------------------------------------------
  async function handle(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (error) {
      sendText(res, 400, 'Bad request', 'text/plain; charset=utf-8', method);
      return;
    }
    const pathname = url.pathname;
    // Pick up outside changes to shop.json, such as `node server.js reset-admin`.
    store.reloadIfChanged();

    if (pathname === '/healthz') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/robots.txt') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendText(res, 200, ROBOTS_TXT, 'text/plain; charset=utf-8', method);
    }

    if (pathname === '/api/config') {
      if (method !== 'GET') return sendMethodNotAllowed(res, 'GET');
      return sendJson(res, 200, {
        turnstileEnabled: config.turnstileEnabled,
        turnstileSiteKey: config.turnstileSiteKey
      });
    }

    // Screenshots from the data directory, served only with a checked name.
    if (pathname.startsWith('/media/')) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const name = pathname.slice('/media/'.length);
      if (!MEDIA_NAME_PATTERN.test(name)) return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      const ext = extForScreenshot(name);
      const filePath = uploadPath(dataDir, name);
      const served = await serveAttachment(res, filePath, name, IMAGE_TYPES[ext] || 'application/octet-stream', method, { inline: true });
      if (!served) sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      return;
    }

    const zipDownloadMatch = /^\/api\/extensions\/([^/]+)\/zip$/.exec(pathname);
    if (zipDownloadMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      let slug;
      try {
        slug = decodeURIComponent(zipDownloadMatch[1]);
      } catch (error) {
        slug = '';
      }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension not found.' });
      const filePath = uploadPath(dataDir, ext.zipFile);
      if (!fs.existsSync(filePath)) {
        return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension file is missing.' });
      }
      const downloadName = safeDownloadName(ext.slug, ext.version, 'zip');
      if (method === 'GET') store.recordDownload(ext.id, now());
      const served = await serveAttachment(res, filePath, downloadName, 'application/zip', method);
      if (!served) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension file is missing.' });
      return;
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Not found.' });
    }

    // Public pages.
    if (pathname === '/') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendHtml(res, 200, pages.renderHome({ store, nowMs: now(), config }), method);
    }

    if (pathname === '/extensions') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendHtml(res, 200, pages.renderBrowse({
        store,
        config,
        query: url.searchParams.get('q') || '',
        category: url.searchParams.get('category') || ''
      }), method);
    }

    if (pathname === '/publish') {
      if (method === 'GET' || method === 'HEAD') {
        return sendHtml(res, 200, pages.renderPublish({ config }), method);
      }
      if (method === 'POST') return handlePublish(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    const installMatch = /^\/extensions\/([^/]+)\/install$/.exec(pathname);
    if (installMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      let slug;
      try { slug = decodeURIComponent(installMatch[1]); } catch (error) { slug = ''; }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendHtml(res, 404, pages.renderNotFound({ config, message: 'That extension is not in the shop.' }), method);
      return sendHtml(res, 200, pages.renderInstall({ ext, config }), method);
    }

    const extensionMatch = /^\/extensions\/([^/]+)$/.exec(pathname);
    if (extensionMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      let slug;
      try { slug = decodeURIComponent(extensionMatch[1]); } catch (error) { slug = ''; }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendHtml(res, 404, pages.renderNotFound({ config, message: 'That extension is not in the shop.' }), method);
      const shotRaw = url.searchParams.get('shot');
      const shotIndex = shotRaw !== null ? Number.parseInt(shotRaw, 10) : 0;
      return sendHtml(res, 200, pages.renderExtension({ ext, shotIndex, config }), method);
    }

    // Admin.
    if (pathname === '/admin') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const admin = store.data.admin;
      if (!admin || !admin.totpConfirmed) return redirect(res, '/admin/setup');
      const { session } = readSession(req);
      if (!session || session.userId !== admin.id) return redirect(res, '/admin/login');
      return renderAdminDashboard(req, res, { admin, session }, method);
    }

    if (pathname === '/admin/setup') {
      if (method === 'GET' || method === 'HEAD') return handleAdminSetupGet(req, res, method);
      if (method === 'POST') return handleAdminSetupPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/admin/login') {
      if (method === 'GET' || method === 'HEAD') return handleAdminLoginGet(req, res, method);
      if (method === 'POST') return handleAdminLoginPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/admin/recover') {
      if (method === 'GET' || method === 'HEAD') return handleAdminRecoverGet(req, res, method);
      if (method === 'POST') return handleAdminRecoverPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/admin/recovery-code') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleAdminRecoveryCodePost(req, res, ctx, method);
    }

    if (pathname === '/admin/logout') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handleAdminLogoutPost(req, res, method);
    }

    if (pathname === '/admin/submissions') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleSubmissionsList(req, res, ctx, method);
    }

    const submissionZipMatch = /^\/admin\/submissions\/([a-f0-9]+)\/zip$/.exec(pathname);
    if (submissionZipMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const sub = store.findSubmissionById(submissionZipMatch[1]);
      if (!sub || !sub.data || !sub.data.zipFile) return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      const served = await serveAttachment(
        res,
        uploadPath(dataDir, sub.data.zipFile),
        safeDownloadName(sub.data.slug || sub.data.name, sub.data.version, 'zip'),
        'application/zip',
        method
      );
      if (!served) sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      return;
    }

    const submissionActionMatch = /^\/admin\/submissions\/([a-f0-9]+)\/(edit|approve|reject)$/.exec(pathname);
    if (submissionActionMatch) {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const sub = store.findSubmissionById(submissionActionMatch[1]);
      if (!sub) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Submission not found', message: 'That submission does not exist.', linkHref: '/admin/submissions', linkLabel: 'Back to submissions' }), method);
        return;
      }
      const action = submissionActionMatch[2];
      if (action === 'edit') return handleSubmissionEditPost(req, res, ctx, sub, method);
      let parsed;
      try {
        parsed = await parseRequest(req, MAX_FORM_BYTES);
      } catch (error) {
        forbiddenPage(res, config);
        return;
      }
      if (action === 'approve') return handleSubmissionApprovePost(req, res, ctx, sub, parsed.fields);
      return handleSubmissionRejectPost(req, res, ctx, sub, parsed.fields);
    }

    const submissionMatch = /^\/admin\/submissions\/([a-f0-9]+)$/.exec(pathname);
    if (submissionMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const sub = store.findSubmissionById(submissionMatch[1]);
      if (!sub) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Submission not found', message: 'That submission does not exist.', linkHref: '/admin/submissions', linkLabel: 'Back to submissions' }), method);
        return;
      }
      const flash = getFlash(req);
      return handleSubmissionDetail(req, res, ctx, sub, method, flash);
    }

    if (pathname === '/admin/published') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handlePublishedList(req, res, ctx, method);
    }

    if (pathname === '/admin/published/new') {
      if (method === 'GET' || method === 'HEAD') {
        const ctx = requireAdmin(req, res);
        if (!ctx) return;
        return handlePublishedNewGet(req, res, ctx, method);
      }
      if (method === 'POST') {
        const ctx = requireAdmin(req, res);
        if (!ctx) return;
        return handlePublishedNewPost(req, res, ctx, method);
      }
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    const publishedZipMatch = /^\/admin\/published\/([a-f0-9]+)\/zip$/.exec(pathname);
    if (publishedZipMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const ext = store.findExtensionById(publishedZipMatch[1]);
      if (!ext) return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      const served = await serveAttachment(
        res,
        uploadPath(dataDir, ext.zipFile),
        safeDownloadName(ext.slug, ext.version, 'zip'),
        'application/zip',
        method
      );
      if (!served) sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      return;
    }

    const publishedActionMatch = /^\/admin\/published\/([a-f0-9]+)\/(edit|toggle|delete)$/.exec(pathname);
    if (publishedActionMatch) {
      const action = publishedActionMatch[2];
      if (action === 'edit') {
        if (method === 'GET' || method === 'HEAD') {
          const ctx = requireAdmin(req, res);
          if (!ctx) return;
          const ext = store.findExtensionById(publishedActionMatch[1]);
          if (!ext) {
            sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Extension not found', message: 'That extension does not exist.', linkHref: '/admin/published', linkLabel: 'Back to published' }), method);
            return;
          }
          const flash = getFlash(req);
          return handlePublishedEditGet(req, res, ctx, ext, method, flash);
        }
        if (method === 'POST') {
          const ctx = requireAdmin(req, res);
          if (!ctx) return;
          const ext = store.findExtensionById(publishedActionMatch[1]);
          if (!ext) {
            sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Extension not found', message: 'That extension does not exist.', linkHref: '/admin/published', linkLabel: 'Back to published' }), method);
            return;
          }
          return handlePublishedEditPost(req, res, ctx, ext, method);
        }
        return sendMethodNotAllowed(res, 'GET, HEAD, POST');
      }
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const ext = store.findExtensionById(publishedActionMatch[1]);
      if (!ext) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Extension not found', message: 'That extension does not exist.', linkHref: '/admin/published', linkLabel: 'Back to published' }), method);
        return;
      }
      let parsed;
      try {
        parsed = await parseRequest(req, MAX_FORM_BYTES);
      } catch (error) {
        forbiddenPage(res, config);
        return;
      }
      if (action === 'toggle') return handlePublishedTogglePost(req, res, ctx, ext, parsed.fields);
      return handlePublishedDeletePost(req, res, ctx, ext, parsed.fields);
    }

    if (pathname.startsWith('/admin/')) {
      const html = adminPages.adminMessagePage({
        config, title: 'Not found', heading: 'Not found', message: 'That admin page does not exist.', linkHref: '/admin', linkLabel: 'Back to admin'
      });
      return sendHtml(res, 404, html, method);
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname !== '/' && !pathname.startsWith('/admin')) {
        const served = await serveStaticFile(req, res, publicDir, pathname);
        if (served) return;
        return sendHtml(res, 404, pages.renderNotFound({ config }), method);
      }
    }

    return sendMethodNotAllowed(res, 'GET, HEAD');
  }

  const server = http.createServer((req, res) => {
    const startedAt = Date.now();
    const method = (req.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (error) {
      pathname = '/';
    }
    setSecurityHeaders(res, config, pathname);
    res.on('finish', () => {
      // One line per request: method, path, status, time. No query string, no
      // headers, no body, no IP address, no admin username or token.
      logger.log(`${method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
    });
    handle(req, res).catch((error) => {
      logger.error('Request failed:', error && error.message ? error.message : 'unknown error');
      if (!res.headersSent) {
        if (pathname.startsWith('/api/')) {
          sendJson(res, 500, { ok: false, code: 'SERVER_ERROR', message: 'Something went wrong. Please try again later.' });
        } else {
          sendText(res, 500, 'Something went wrong. Please try again later.', 'text/plain; charset=utf-8', method);
        }
      } else {
        res.end();
      }
    });
  });

  // Start clean: drop upload files that no record points to (for example after
  // a crash between writing a file and saving the store).
  cleanupOrphanUploads();

  server.store = store;
  server.sessions = sessions;
  server.dataDir = dataDir;
  server.uploadsDir = uploadsDir;
  return server;
}

// Local-only command: `node server.js reset-admin`. There is no web route for
// this. It removes the admin account (password, TOTP secret, backup codes and
// recovery code). Sessions stop working at once because the account is gone,
// and a running server picks up the change from shop.json on its next request.
function resetAdminData(dataDir) {
  const store = new Store({ file: path.join(dataDir, 'shop.json') });
  store.mutate((data) => { data.admin = null; });
  return store.file;
}

if (require.main === module) {
  loadEnvFile(path.join(__dirname, '.env'));
  const config = loadConfig(process.env);
  if (process.argv[2] === 'reset-admin') {
    if (process.argv.length > 3) {
      console.error('Usage: node server.js reset-admin');
      process.exit(2);
    }
    try {
      resetAdminData(config.dataDir);
    } catch (error) {
      console.error(`Could not reset the admin account: ${error && error.message ? error.message : 'unknown error'}`);
      process.exit(1);
    }
    console.log('Admin account, its codes and sessions are cleared. Open /admin/setup and use SETUP_TOKEN to create a new admin account.');
    process.exit(0);
  }
  const server = createExtensionShopServer({ config });
  server.listen(config.port, config.host, () => {
    console.log(`Napture Extension Shop listening on http://${config.host}:${config.port}`);
    console.log(`Setup token: ${config.setupToken ? 'set' : 'not set'} | Turnstile: ${config.turnstileEnabled ? 'on' : 'off'}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = {
  createExtensionShopServer,
  resetAdminData,
  contentSecurityPolicy,
  resolveStaticPath,
  clientIp,
  normalizeIp,
  ROBOTS_TXT
};
