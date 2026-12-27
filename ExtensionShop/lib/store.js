'use strict';

// Small JSON data store with atomic writes (write a temp file, then rename).
// Lives in the data directory outside public, so it is never served directly.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { uniqueSlug } = require('./uploads');

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 400;

function dayKey(timeMs) {
  return new Date(timeMs).toISOString().slice(0, 10);
}

function emptyData() {
  return {
    version: 1,
    admin: null,
    extensions: [],
    submissions: [],
    downloads: { total: 0, daily: {} }
  };
}

function randomId() {
  return crypto.randomBytes(8).toString('hex');
}

function normalizeData(raw) {
  const data = emptyData();
  if (!raw || typeof raw !== 'object') return data;
  if (raw.admin && typeof raw.admin === 'object') data.admin = raw.admin;
  if (Array.isArray(raw.extensions)) data.extensions = raw.extensions.filter((e) => e && typeof e === 'object');
  if (Array.isArray(raw.submissions)) data.submissions = raw.submissions.filter((s) => s && typeof s === 'object');
  if (raw.downloads && typeof raw.downloads === 'object') {
    data.downloads.total = Number.isFinite(raw.downloads.total) ? raw.downloads.total : 0;
    data.downloads.daily = raw.downloads.daily && typeof raw.downloads.daily === 'object' ? raw.downloads.daily : {};
  }
  for (const ext of data.extensions) {
    if (!ext.downloads || typeof ext.downloads !== 'object') ext.downloads = { total: 0, daily: {} };
    if (!Number.isFinite(ext.downloads.total)) ext.downloads.total = 0;
    if (!ext.downloads.daily || typeof ext.downloads.daily !== 'object') ext.downloads.daily = {};
    if (!Array.isArray(ext.screenshots)) ext.screenshots = [];
    if (typeof ext.githubUrl !== 'string') ext.githubUrl = '';
    if (typeof ext.license !== 'string' || !ext.license) ext.license = 'NONE';
  }
  for (const sub of data.submissions) {
    if (!sub.data || typeof sub.data !== 'object') continue;
    if (typeof sub.data.githubUrl !== 'string') sub.data.githubUrl = '';
    if (typeof sub.data.license !== 'string' || !sub.data.license) sub.data.license = 'NONE';
  }
  return data;
}

class Store {
  constructor(options = {}) {
    if (!options.file) throw new Error('Store needs a file path');
    this.file = options.file;
    this.stamp = null;
    this.data = this.load();
  }

  fileStamp() {
    try {
      const stat = fs.statSync(this.file);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch (error) {
      return null;
    }
  }

  load() {
    const stamp = this.fileStamp();
    try {
      const text = fs.readFileSync(this.file, 'utf8');
      const data = normalizeData(JSON.parse(text));
      this.stamp = stamp;
      return data;
    } catch (error) {
      this.stamp = null;
      return emptyData();
    }
  }

  // Picks up changes written by another process (for example the local
  // `node server.js reset-admin` command) before this process reads or saves.
  reloadIfChanged() {
    const stamp = this.fileStamp();
    if (stamp === this.stamp) return false;
    this.data = this.load();
    return true;
  }

  save() {
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const text = JSON.stringify(this.data);
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.stamp = this.fileStamp();
  }

  mutate(fn) {
    this.reloadIfChanged();
    const result = fn(this.data);
    this.save();
    return result;
  }

  dayKey(timeMs) {
    return dayKey(timeMs);
  }

  findPublishedBySlug(slug) {
    return this.data.extensions.find((ext) => ext.slug === slug && ext.status === 'published') || null;
  }

  findExtensionById(id) {
    return this.data.extensions.find((ext) => ext.id === id) || null;
  }

  findSubmissionById(id) {
    return this.data.submissions.find((sub) => sub.id === id) || null;
  }

  nextSlug(name, excludeId = null) {
    const taken = this.data.extensions.filter((ext) => ext.id !== excludeId).map((ext) => ext.slug);
    return uniqueSlug(name, taken);
  }

  addSubmission({ data: record, submittedAt }) {
    return this.mutate((data) => {
      const submission = {
        id: randomId(),
        status: 'pending',
        note: '',
        submittedAt,
        reviewedAt: null,
        data: record
      };
      data.submissions.push(submission);
      return submission;
    });
  }

  addPublishedExtension(record) {
    return this.mutate((data) => {
      const extension = {
        id: randomId(),
        status: 'published',
        downloads: { total: 0, daily: {} },
        createdAt: record.createdAt,
        updatedAt: record.createdAt,
        publishedAt: record.createdAt,
        ...record
      };
      data.extensions.push(extension);
      return extension;
    });
  }

  recordDownload(extensionId, nowMs = Date.now()) {
    const ext = this.findExtensionById(extensionId);
    if (!ext || ext.status !== 'published') return null;
    const key = dayKey(nowMs);
    this.mutate((data) => {
      ext.downloads.total += 1;
      ext.downloads.daily[key] = (ext.downloads.daily[key] || 0) + 1;
      data.downloads.total += 1;
      data.downloads.daily[key] = (data.downloads.daily[key] || 0) + 1;
      this.pruneDaily(data.downloads.daily, nowMs);
      this.pruneDaily(ext.downloads.daily, nowMs);
    });
    return ext;
  }

  pruneDaily(daily, nowMs) {
    const cutoff = dayKey(nowMs - KEEP_DAYS * DAY_MS);
    for (const key of Object.keys(daily)) {
      if (key < cutoff) delete daily[key];
    }
  }

  stats(nowMs = Date.now()) {
    const published = this.data.extensions.filter((ext) => ext.status === 'published');
    const today = dayKey(nowMs);
    const daily = this.data.downloads.daily || {};
    let last7 = 0;
    const last14 = [];
    for (let i = 13; i >= 0; i--) {
      const key = dayKey(nowMs - i * DAY_MS);
      const count = Number(daily[key]) || 0;
      last14.push({ date: key, count });
      if (i < 7) last7 += count;
    }
    const top = published
      .slice()
      .sort((a, b) => (b.downloads.total - a.downloads.total) || String(b.publishedAt).localeCompare(String(a.publishedAt)))
      .slice(0, 5)
      .map((ext) => ({
        id: ext.id,
        name: ext.name,
        slug: ext.slug,
        total: ext.downloads.total,
        today: Number(ext.downloads.daily[today]) || 0
      }));
    return {
      publishedCount: published.length,
      totalDownloads: this.data.downloads.total,
      downloadsToday: Number(daily[today]) || 0,
      downloadsLast7Days: last7,
      daily: last14,
      top,
      pendingSubmissions: this.data.submissions.filter((sub) => sub.status === 'pending').length
    };
  }

  topToday(nowMs = Date.now(), limit = 6) {
    const today = dayKey(nowMs);
    return this.data.extensions
      .filter((ext) => ext.status === 'published' && (Number(ext.downloads.daily[today]) || 0) > 0)
      .sort((a, b) => (b.downloads.daily[today] - a.downloads.daily[today]) || (b.downloads.total - a.downloads.total))
      .slice(0, limit);
  }

  allScreenshotFiles() {
    const files = new Set();
    for (const ext of this.data.extensions) {
      for (const shot of ext.screenshots || []) files.add(shot.file);
    }
    return files;
  }

  referencedFiles() {
    const zips = new Set();
    const shots = new Set();
    for (const ext of this.data.extensions) {
      if (ext.zipFile) zips.add(ext.zipFile);
      for (const shot of ext.screenshots || []) shots.add(shot.file);
    }
    for (const sub of this.data.submissions) {
      const record = sub.data || {};
      if (record.zipFile) zips.add(record.zipFile);
      for (const shot of record.screenshots || []) shots.add(shot.file);
    }
    return { zips, shots };
  }
}

module.exports = { Store, dayKey, randomId, emptyData };
