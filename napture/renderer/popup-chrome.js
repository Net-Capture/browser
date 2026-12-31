// Renderer for the mini Napture toolbar on real popup windows. Shows the real
// site host and path, back/forward/reload, the secure site-information button
// and the window controls, follows the popup page's tone in light or dark, and
// lets the address bar be edited to navigate or search like the main omnibar.
(function () {
  'use strict';

  const api = window.napturePopupChrome;
  const themeApi = window.NapturePopupChrome;
  if (!api || !themeApi) return;

  const root = document.documentElement;
  const body = document.body;
  const addressBar = document.getElementById('popup-address');
  const addressDisplay = document.getElementById('popup-address-display');
  const addressInput = document.getElementById('popup-address-input');
  const addressHost = document.getElementById('popup-address-host');
  const addressPath = document.getElementById('popup-address-path');
  const suggestionsList = document.getElementById('popup-address-suggestions');
  const backBtn = document.getElementById('popup-back');
  const forwardBtn = document.getElementById('popup-forward');
  const reloadBtn = document.getElementById('popup-reload');
  const securityBtn = document.getElementById('popup-security');
  const securityLock = document.getElementById('popup-security-lock');
  const securityWarning = document.getElementById('popup-security-warning');
  const securityInfo = document.getElementById('popup-security-info');
  const minimizeBtn = document.getElementById('popup-minimize');
  const closeBtn = document.getElementById('popup-close');
  const securityCard = document.getElementById('popup-security-card');
  const securityCardStatus = document.getElementById('popup-security-status');
  const securityCardHost = document.getElementById('popup-security-host');
  const securityCardUrl = document.getElementById('popup-security-url');

  let securityOpen = false;
  let editingAddress = false;
  let currentUrl = '';
  let suggestionItems = [];
  let suggestionIndex = -1;
  let suggestionTimer = null;
  let suggestionRequest = 0;
  let suggestionsOpen = false;

  function translate(key, fallback) {
    try {
      const value = api.translate(key);
      return value && value !== key ? value : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function setButtonLabel(button, key, fallback) {
    if (!button) return;
    const label = translate(key, fallback);
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function applyStaticLabels() {
    setButtonLabel(backBtn, 'go_back', 'Go Back');
    setButtonLabel(forwardBtn, 'go_forward', 'Go Forward');
    setButtonLabel(reloadBtn, 'reload', 'Reload');
    setButtonLabel(minimizeBtn, 'minimize', 'Minimize');
    setButtonLabel(closeBtn, 'close', 'Close');
    setButtonLabel(securityBtn, 'site_information', 'Site information');
    if (addressInput) {
      const placeholder = translate('search_or_type_url', 'Search or type URL...');
      addressInput.placeholder = placeholder;
      addressInput.setAttribute('aria-label', placeholder);
    }
  }

  function applyTheme(themeOptions) {
    const theme = themeApi.buildPopupTheme(themeOptions || {});
    root.setAttribute('data-nb-theme', theme.isLight ? 'light' : 'dark');
    root.style.colorScheme = theme.isLight ? 'light' : 'dark';
    body.classList.toggle('has-custom-theme', !!theme.hasCustomTheme);
    body.classList.toggle('has-light-theme', !!theme.isLight);
    body.classList.toggle('has-floating-gradient', !theme.dynamic);

    Object.keys(theme.tokens || {}).forEach((name) => {
      root.style.setProperty(name, theme.tokens[name]);
    });

    const sitePalette = window.NaptureSitePalette;
    if (sitePalette) {
      if (theme.palette) {
        sitePalette.applySitePalette(root, { tokens: theme.palette });
        sitePalette.applySitePalette(body, { tokens: theme.palette });
      } else {
        sitePalette.clearSitePalette(root);
        sitePalette.clearSitePalette(body);
      }
    }
  }

  function setSecurityIcon(icon) {
    const showLock = icon === 'lock';
    const showWarning = icon === 'warning';
    const showInfo = icon !== 'lock' && icon !== 'warning';
    if (securityLock) securityLock.hidden = !showLock;
    if (securityWarning) securityWarning.hidden = !showWarning;
    if (securityInfo) securityInfo.hidden = !showInfo;
  }

  function syncPopover() {
    const open = securityOpen || suggestionsOpen;
    try {
      if (typeof api.setSecurityPopover === 'function') api.setSecurityPopover(open);
    } catch (e) {}
  }

  function positionSecurityCard() {
    if (!securityCard || !securityBtn || securityCard.hidden) return;
    const rect = securityBtn.getBoundingClientRect();
    const cardWidth = securityCard.offsetWidth || 300;
    const viewportWidth = window.innerWidth || root.clientWidth || 0;
    const left = Math.max(8, Math.min(rect.left, viewportWidth - cardWidth - 8));
    securityCard.style.left = Math.round(left) + 'px';
    securityCard.style.top = Math.round(rect.bottom + 3) + 'px';
  }

  function setSecurityOpen(open) {
    if (!securityCard || !securityBtn) return;
    securityOpen = !!open;
    securityCard.hidden = !securityOpen;
    securityBtn.setAttribute('aria-expanded', securityOpen ? 'true' : 'false');
    if (securityOpen) positionSecurityCard();
    syncPopover();
  }

  function positionSuggestions() {
    if (!suggestionsList || suggestionsList.hidden || !addressBar) return;
    const rect = addressBar.getBoundingClientRect();
    suggestionsList.style.left = Math.round(Math.max(4, rect.left)) + 'px';
    suggestionsList.style.top = Math.round(rect.bottom + 3) + 'px';
    suggestionsList.style.width = Math.round(Math.max(180, rect.width)) + 'px';
  }

  function hideAddressSuggestions() {
    suggestionRequest++;
    if (suggestionTimer) {
      clearTimeout(suggestionTimer);
      suggestionTimer = null;
    }
    suggestionIndex = -1;
    suggestionItems = [];
    suggestionsOpen = false;
    if (suggestionsList) {
      suggestionsList.hidden = true;
      suggestionsList.textContent = '';
    }
    syncPopover();
  }

  function renderAddressSuggestions() {
    if (!suggestionsList) return;
    suggestionsList.textContent = '';
    if (!suggestionItems.length) {
      hideAddressSuggestions();
      return;
    }
    suggestionsOpen = true;
    suggestionItems.forEach((text, index) => {
      const row = document.createElement('div');
      row.className = 'popup-suggestion' + (index === suggestionIndex ? ' is-selected' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', index === suggestionIndex ? 'true' : 'false');
      row.textContent = text;
      row.addEventListener('mousedown', (event) => {
        event.preventDefault();
        submitAddressValue(text);
      });
      suggestionsList.appendChild(row);
    });
    suggestionsList.hidden = false;
    positionSuggestions();
    syncPopover();
  }

  function requestAddressSuggestions(raw) {
    if (suggestionTimer) {
      clearTimeout(suggestionTimer);
      suggestionTimer = null;
    }
    const typed = String(raw == null ? '' : raw).trim();
    const requestId = ++suggestionRequest;
    if (!typed || typeof api.getSuggestions !== 'function' ||
        typed.includes('://') || typed.includes('/') || /^[a-z][a-z0-9+.-]*:/i.test(typed)) {
      hideAddressSuggestions();
      return;
    }
    suggestionTimer = setTimeout(() => {
      Promise.resolve(api.getSuggestions(typed)).then((data) => {
        if (requestId !== suggestionRequest || !editingAddress) return;
        if (!addressInput || addressInput.value.trim() !== typed) return;
        const list = data && Array.isArray(data[1])
          ? data[1].filter((item) => typeof item === 'string' && item.trim()).slice(0, 6)
          : [];
        suggestionItems = list;
        suggestionIndex = -1;
        if (list.length > 0) renderAddressSuggestions();
        else hideAddressSuggestions();
      }).catch(() => {});
    }, 60);
  }

  function showAddressInput() {
    if (!addressInput || !addressDisplay) return;
    if (securityOpen) setSecurityOpen(false);
    editingAddress = true;
    addressDisplay.hidden = true;
    addressInput.hidden = false;
    if (addressBar) addressBar.classList.add('is-editing');
    addressInput.value = currentUrl || '';
    try {
      addressInput.focus();
      addressInput.select();
    } catch (e) {}
  }

  function hideAddressInput() {
    if (!addressInput || !addressDisplay) return;
    editingAddress = false;
    hideAddressSuggestions();
    addressInput.hidden = true;
    addressDisplay.hidden = false;
    if (addressBar) addressBar.classList.remove('is-editing');
    addressInput.value = currentUrl || '';
  }

  function submitAddressValue(raw) {
    const value = String(raw == null ? '' : raw).trim();
    if (!value) return;
    hideAddressSuggestions();
    editingAddress = false;
    if (addressInput) {
      addressInput.hidden = true;
      try { addressInput.blur(); } catch (e) {}
    }
    if (addressDisplay) addressDisplay.hidden = false;
    if (addressBar) addressBar.classList.remove('is-editing');
    if (securityOpen) setSecurityOpen(false);
    try {
      if (typeof api.navigate === 'function') api.navigate(value);
    } catch (e) {}
  }

  function applyState(state) {
    const data = state && typeof state === 'object' ? state : {};
    const address = themeApi.parseAddress(data.url || '');
    currentUrl = address.url || '';

    if (addressHost) addressHost.textContent = address.host || address.url || '';
    if (addressPath) addressPath.textContent = address.path || '';
    if (addressBar) {
      addressBar.title = address.url || address.host || '';
      addressBar.setAttribute('aria-label', address.host ? address.host + (address.path || '') : 'Site address');
    }
    if (addressInput && !editingAddress) addressInput.value = currentUrl;

    const securityLabel = translate(address.labelKey, 'Site information');
    if (securityBtn) {
      securityBtn.dataset.security = address.tone;
      securityBtn.title = securityLabel;
      securityBtn.setAttribute('aria-label', securityLabel);
    }
    setSecurityIcon(address.icon);

    if (securityCard) securityCard.dataset.security = address.tone;
    if (securityCardStatus) securityCardStatus.textContent = securityLabel;
    if (securityCardHost) securityCardHost.textContent = address.host || '';
    if (securityCardUrl) securityCardUrl.textContent = address.url || '';

    if (backBtn) backBtn.disabled = !data.canGoBack;
    if (forwardBtn) forwardBtn.disabled = !data.canGoForward;

    const loading = !!data.loading;
    body.classList.toggle('is-loading', loading);
    if (reloadBtn) reloadBtn.setAttribute('aria-busy', loading ? 'true' : 'false');

    if (data.theme) applyTheme(data.theme);
  }

  function bindClick(element, handler) {
    if (!element) return;
    element.addEventListener('click', (event) => {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      handler(event);
    });
  }

  bindClick(backBtn, () => {
    if (editingAddress) hideAddressInput();
    if (securityOpen) setSecurityOpen(false);
    api.action('back');
  });
  bindClick(forwardBtn, () => {
    if (editingAddress) hideAddressInput();
    if (securityOpen) setSecurityOpen(false);
    api.action('forward');
  });
  bindClick(reloadBtn, () => {
    if (editingAddress) hideAddressInput();
    if (securityOpen) setSecurityOpen(false);
    api.action('reload');
  });
  bindClick(minimizeBtn, () => {
    if (editingAddress) hideAddressInput();
    api.action('minimize');
  });
  bindClick(closeBtn, () => api.action('close'));
  bindClick(securityBtn, () => {
    if (editingAddress) hideAddressInput();
    setSecurityOpen(!securityOpen);
  });

  if (addressBar) {
    addressBar.addEventListener('click', (event) => {
      if (event.target && event.target.closest && event.target.closest('#popup-security')) return;
      if (!editingAddress) {
        event.preventDefault();
        showAddressInput();
      } else if (addressInput && event.target !== addressInput) {
        try { addressInput.focus(); } catch (e) {}
      }
    });
  }

  if (addressInput) {
    addressInput.addEventListener('input', () => requestAddressSuggestions(addressInput.value));
    addressInput.addEventListener('keydown', (event) => {
      const key = event.key;
      if (key === 'Enter') {
        event.preventDefault();
        const chosen = suggestionIndex >= 0 && suggestionItems[suggestionIndex]
          ? suggestionItems[suggestionIndex]
          : addressInput.value;
        submitAddressValue(chosen);
        return;
      }
      if (key === 'Escape') {
        event.preventDefault();
        if (suggestionsOpen) {
          hideAddressSuggestions();
          return;
        }
        hideAddressInput();
        try { addressInput.blur(); } catch (e) {}
        return;
      }
      if (suggestionItems.length > 0 && (key === 'ArrowDown' || key === 'ArrowUp')) {
        event.preventDefault();
        const count = suggestionItems.length;
        if (key === 'ArrowDown') suggestionIndex = (suggestionIndex + 1) % count;
        else suggestionIndex = (suggestionIndex - 1 + count) % count;
        addressInput.value = suggestionItems[suggestionIndex];
        try {
          const end = addressInput.value.length;
          addressInput.setSelectionRange(end, end);
        } catch (e) {}
        renderAddressSuggestions();
      }
    });
  }

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (editingAddress && addressBar && !addressBar.contains(target) &&
        (!suggestionsList || !suggestionsList.contains(target))) {
      hideAddressInput();
    }
    if (!securityOpen) return;
    if (securityCard && target && securityCard.contains(target)) return;
    if (securityBtn && target && securityBtn.contains(target)) return;
    setSecurityOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event && event.key === 'Escape' && securityOpen && !editingAddress) {
      event.preventDefault();
      setSecurityOpen(false);
    }
  });

  window.addEventListener('resize', () => {
    if (securityOpen) positionSecurityCard();
    if (suggestionsOpen) positionSuggestions();
  });

  // Clicking into the page below shrinks the toolbar view again, so treat the
  // toolbar losing focus like a click outside the cards and editor.
  window.addEventListener('blur', () => {
    if (securityOpen) setSecurityOpen(false);
    if (editingAddress) hideAddressInput();
  });

  document.addEventListener('contextmenu', (event) => event.preventDefault());

  if (typeof api.onState === 'function') {
    api.onState((next) => {
      if (next && typeof next === 'object') applyState(next);
    });
  }

  applyStaticLabels();
  // Paint the neutral fallback first so the first frame is never unstyled.
  applyTheme({ dynamicBackground: false });

  let initialState = null;
  try { initialState = api.init(); } catch (e) {}
  if (initialState && typeof initialState === 'object') applyState(initialState);
})();
