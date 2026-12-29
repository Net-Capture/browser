// Download a Napture Extension Shop extension .zip over HTTPS into a local file.
// Shared by the manual shop installer and the automatic update check. The
// download only accepts HTTPS (including redirects) and is capped at the shop
// upload limit.

'use strict';

const fs = require('fs');
const https = require('https');
const shopInstall = require('./shop-install');

const MAX_REDIRECTS = 5;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';

function downloadShopZip(url, destPath, options = {}) {
  const t = typeof options.t === 'function' ? options.t : (key) => key;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : MAX_REDIRECTS;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : shopInstall.DOWNLOAD_TIMEOUT_MS;

  function download(currentUrl, redirectsLeft) {
    return new Promise((resolve, reject) => {
      let target;
      try {
        target = new URL(currentUrl);
      } catch (e) {
        reject(new Error(t('shop_install_bad_url')));
        return;
      }
      if (target.protocol !== 'https:') {
        reject(new Error(t('shop_install_https_only')));
        return;
      }
      const request = https.get(target, {
        timeout: timeoutMs,
        headers: { 'User-Agent': USER_AGENT }
      }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(t('shop_install_download_failed')));
            return;
          }
          let next;
          try {
            next = new URL(res.headers.location, target).toString();
          } catch (e) {
            reject(new Error(t('shop_install_bad_url')));
            return;
          }
          if (!/^https:\/\//i.test(next)) {
            reject(new Error(t('shop_install_https_only')));
            return;
          }
          download(next, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(t('shop_install_download_status', { status })));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > shopInstall.MAX_ZIP_BYTES) {
          res.resume();
          reject(new Error(t('shop_install_too_large')));
          return;
        }
        let received = 0;
        let settled = false;
        const out = fs.createWriteStream(destPath);
        const fail = (err) => {
          if (settled) return;
          settled = true;
          try { out.destroy(); } catch (e) {}
          try { res.destroy(); } catch (e) {}
          reject(err);
        };
        res.on('data', (chunk) => {
          if (settled) return;
          received += chunk.length;
          if (received > shopInstall.MAX_ZIP_BYTES) {
            fail(new Error(t('shop_install_too_large')));
            return;
          }
          if (!out.write(chunk)) {
            res.pause();
            out.once('drain', () => res.resume());
          }
        });
        res.on('aborted', () => fail(new Error(t('shop_install_download_failed'))));
        res.on('error', fail);
        out.on('error', fail);
        res.on('end', () => {
          if (settled) return;
          out.end(() => {
            if (settled) return;
            settled = true;
            resolve(destPath);
          });
        });
      });
      request.on('timeout', () => request.destroy(new Error(t('ext_download_timeout'))));
      request.on('error', (err) => reject(err));
    });
  }

  return download(url, maxRedirects);
}

module.exports = {
  downloadShopZip
};
