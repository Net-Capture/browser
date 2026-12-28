// Napture Extension Shop installer.
//
// Handles a shop install link for one slug: download the zip over HTTPS into a
// temporary folder, check it is a real extension zip, ask the user to confirm,
// then run the existing zip install path. The temporary folder is always
// removed.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const shopInstall = require('../shop-install');

const MAX_REDIRECTS = 5;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';

function cleanReason(err) {
  return String((err && err.message) || err || 'Unknown error')
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function createShopInstaller(deps) {
  const {
    dialog,
    extensionHost,
    t,
    addExtensionToolbarButton,
    broadcastExtensionsChanged,
    refreshExtensionContextMenus,
    showBrowserToast,
    openSettingsWindow
  } = deps;

  // win.id + slug while a flow is running, so the same navigation event or a
  // repeated hook cannot start the download twice.
  const active = new Set();

  function liveWindow(win) {
    return win && (typeof win.isDestroyed !== 'function' || !win.isDestroyed()) ? win : null;
  }

  async function showDialog(win, options) {
    const parent = liveWindow(win);
    try {
      return parent
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options);
    } catch (e) {
      return null;
    }
  }

  function downloadZip(url, destPath, redirectsLeft = MAX_REDIRECTS) {
    return new Promise((resolve, reject) => {
      let target;
      try {
        target = new URL(url);
      } catch (e) {
        reject(new Error(t('shop_install_bad_url')));
        return;
      }
      if (target.protocol !== 'https:') {
        reject(new Error(t('shop_install_https_only')));
        return;
      }
      const request = https.get(target, {
        timeout: shopInstall.DOWNLOAD_TIMEOUT_MS,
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
          downloadZip(next, destPath, redirectsLeft - 1).then(resolve, reject);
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

  async function showInstallSuccess(win, name, version) {
    const answer = await showDialog(win, {
      type: 'info',
      buttons: [t('shop_install_open_extensions'), t('done')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      title: t('shop_install_success_title'),
      message: t('shop_install_success_message', { name }),
      detail: version ? t('shop_install_success_detail', { name, version }) : undefined
    });
    if (answer && answer.response === 0 && typeof openSettingsWindow === 'function') {
      try { openSettingsWindow({ section: 'extensions' }); } catch (e) {}
    }
  }

  async function startShopInstall(win, slug) {
    if (!shopInstall.isValidShopSlug(slug)) return false;
    const zipUrl = shopInstall.buildShopZipUrl(slug);
    if (!zipUrl) return false;
    const owner = liveWindow(win);
    const key = (owner && owner.id != null ? owner.id : 'none') + ':' + slug;
    if (active.has(key)) return false;
    active.add(key);

    let tmpDir = '';
    let info = null;
    let installed = null;
    let installError = null;
    let flowError = null;

    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-shop-'));
      const zipPath = path.join(tmpDir, slug + '.zip');

      await downloadZip(zipUrl, zipPath);
      info = extensionHost.readZipManifestInfo(zipPath);

      const answer = await showDialog(owner, {
        type: 'question',
        buttons: [t('extension_install_btn'), t('cancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: t('shop_install_confirm_title'),
        message: t('shop_install_confirm_message', { name: info.name, version: info.version }),
        detail: t('shop_install_confirm_detail', { host: shopInstall.SHOP_HOST, name: info.name, version: info.version })
      });
      if (!answer || answer.response !== 0) return false;

      try {
        installed = await extensionHost.installFromZip(zipPath, { source: 'shop', shopSlug: slug });
        if (typeof addExtensionToolbarButton === 'function') addExtensionToolbarButton(installed);
        if (typeof broadcastExtensionsChanged === 'function') broadcastExtensionsChanged();
        if (typeof refreshExtensionContextMenus === 'function') {
          refreshExtensionContextMenus(installed.id).catch(() => {});
        }
      } catch (err) {
        installError = err;
      }
    } catch (err) {
      flowError = err;
    } finally {
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
      }
      active.delete(key);
    }

    if (flowError) {
      await showDialog(owner, {
        type: 'error',
        buttons: [t('done')],
        defaultId: 0,
        noLink: true,
        title: t('shop_install_error_title'),
        message: t('extension_install_failed', { reason: cleanReason(flowError) })
      });
      return false;
    }
    if (installError) {
      if (typeof showBrowserToast === 'function') {
        showBrowserToast(owner, t('extension_install_failed', { reason: cleanReason(installError) }));
      }
      return false;
    }
    if (installed) {
      const name = installed.name || (info && info.name) || slug;
      const version = installed.version || (info && info.version) || '';
      await showInstallSuccess(owner, name, version);
      return true;
    }
    return false;
  }

  // Re-download a shop-installed extension and replace it in place. The
  // extension keeps its ID, so its sign-in state and saved settings stay.
  async function updateShopExtension(extensionId) {
    const descriptor = extensionHost && typeof extensionHost.getDescriptor === 'function'
      ? extensionHost.getDescriptor(extensionId)
      : null;
    if (!descriptor || descriptor.source !== 'shop' || !shopInstall.isValidShopSlug(descriptor.shopSlug)) {
      throw new Error(t('shop_update_unavailable'));
    }
    const slug = descriptor.shopSlug;
    const zipUrl = shopInstall.buildShopZipUrl(slug);
    if (!zipUrl) throw new Error(t('shop_install_bad_url'));
    let tmpDir = '';
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-shop-update-'));
      const zipPath = path.join(tmpDir, slug + '.zip');
      await downloadZip(zipUrl, zipPath);
      return await extensionHost.installFromZip(zipPath, {
        source: 'shop',
        shopSlug: slug,
        reuseId: extensionId
      });
    } finally {
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
      }
    }
  }

  // Returns true when the URL is a shop install link, so the caller cancels
  // the navigation or window open. The install flow starts in the background.
  function handleShopNavigationUrl(win, url) {
    const parsed = shopInstall.parseShopInstallUrl(url);
    if (!parsed) return false;
    startShopInstall(win, parsed.slug).catch((err) => {
      console.error('[ShopInstall] Failed:', err && err.message);
    });
    return true;
  }

  return {
    startShopInstall,
    updateShopExtension,
    handleShopNavigationUrl
  };
}

module.exports = {
  createShopInstaller
};
