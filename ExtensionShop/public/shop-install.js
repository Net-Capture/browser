// Napture Extension Shop: mark the install button as Installed when the
// extension is already installed in Napture. Napture exposes window.naptureShop
// to shop pages; other browsers skip this script.
(function () {
  'use strict';

  var bridge = window.naptureShop;
  if (!bridge || typeof bridge.installedSlugs !== 'function') return;

  var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-install-button]'));
  if (!buttons.length) return;

  function markInstalled(button, installed) {
    var slug = button.getAttribute('data-install-slug') || '';
    if (!slug) return;
    if (installed) {
      if (!button.hasAttribute('data-install-href')) {
        button.setAttribute('data-install-href', button.getAttribute('href') || '');
        button.setAttribute('data-install-label', button.textContent || '');
        if (button.hasAttribute('data-policy-install')) {
          button.setAttribute('data-install-policy', 'yes');
        }
      }
      button.textContent = 'Installed';
      button.removeAttribute('href');
      button.removeAttribute('data-policy-install');
      button.setAttribute('aria-disabled', 'true');
      button.classList.add('is-disabled');
    } else if (button.hasAttribute('data-install-href')) {
      button.textContent = button.getAttribute('data-install-label') || 'Install in Napture';
      button.setAttribute('href', button.getAttribute('data-install-href'));
      button.removeAttribute('data-install-href');
      button.removeAttribute('data-install-label');
      if (button.getAttribute('data-install-policy') === 'yes') {
        button.setAttribute('data-policy-install', '');
        button.removeAttribute('data-install-policy');
      }
      button.removeAttribute('aria-disabled');
      button.classList.remove('is-disabled');
    }
  }

  function apply(installedSlugs) {
    var installed = {};
    (installedSlugs || []).forEach(function (slug) {
      if (typeof slug === 'string' && slug) installed[slug] = true;
    });
    buttons.forEach(function (button) {
      var slug = button.getAttribute('data-install-slug') || '';
      markInstalled(button, Boolean(installed[slug]));
    });
  }

  function refresh() {
    Promise.resolve(bridge.installedSlugs()).then(apply, function () {});
  }

  refresh();
  if (typeof bridge.onChanged === 'function') {
    bridge.onChanged(refresh);
  }
})();
