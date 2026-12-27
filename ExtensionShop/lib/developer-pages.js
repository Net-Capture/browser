'use strict';

// Server-rendered developer pages: sign up, login, dashboard, extension edit,
// new version upload and account settings. Same design as the shop and admin
// pages. Only /developer.js is loaded (for confirm popups and passkeys).

const { escapeHtml, formatBytes, formatDate, formatNumber, layout, CHECK_ICON } = require('./html');
const { CATEGORIES, LICENSES } = require('./config');
const { publishFormFields, uploadFields, fieldError, shotCarousel } = require('./pages');
const { policyVersionLabel, policyDialogHtml } = require('./policy');

function noticeHtml(notice, errorMessage) {
  return [
    errorMessage ? `<div class="form-status is-error" role="alert">${escapeHtml(errorMessage)}</div>` : '',
    notice ? `<div class="form-status is-success" role="status">${escapeHtml(notice)}</div>` : ''
  ].filter(Boolean).join('\n');
}

function developerHeader({ developer, active, csrf }) {
  if (!developer) {
    return [
      '<header id="site-header">',
      '  <div class="header-container">',
      '    <a class="brand-link" href="/developer" aria-label="Napture Extension Shop developer">',
      '      <div class="brand">',
      '        <img src="/assets/logo.png" alt="Napture Logo" class="brand-logo" width="32" height="32">',
      '        <span class="brand-title">Napture</span>',
      '      </div>',
      '    </a>',
      '    <nav class="nav-links" aria-label="Main">',
      '      <a class="nav-link" href="/">View shop</a>',
      '      <a class="nav-link" href="/developer/login">Log in</a>',
      '      <a class="nav-link nav-cta" href="/developer/signup">Create account</a>',
      '    </nav>',
      '  </div>',
      '</header>'
    ].join('\n');
  }
  const link = (href, label, key) =>
    `<a class="nav-link${active === key ? ' is-active' : ''}" href="${href}">${label}</a>`;
  return [
    '<header id="site-header">',
    '  <div class="header-container">',
    '    <a class="brand-link" href="/developer" aria-label="Napture Extension Shop developer">',
    '      <div class="brand">',
    '        <img src="/assets/logo.png" alt="Napture Logo" class="brand-logo" width="32" height="32">',
    '        <span class="brand-title">Napture</span>',
    '      </div>',
    '    </a>',
    '    <nav class="nav-links admin-nav" aria-label="Developer">',
    `      ${link('/developer', 'Dashboard', 'dashboard')}`,
    `      ${link('/developer/new', 'New extension', 'new')}`,
    `      ${link('/developer/settings', 'Account settings', 'settings')}`,
    '      <a class="nav-link" href="/" target="_blank" rel="noopener">View shop</a>',
    `      <form class="logout-form" method="post" action="/developer/logout"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--secondary nb-btn--sm">Log out</button></form>`,
    '    </nav>',
    '  </div>',
    '</header>'
  ].join('\n');
}

function developerLayout({ title, developer, active, csrf, content, config, scripts = [] }) {
  return layout({
    title: `${title} — Napture Extension Shop Developer`,
    description: 'Napture Extension Shop developer.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page developer-page',
    mainClass: 'admin-main',
    header: developerHeader({ developer, active, csrf }),
    scripts: ['/developer.js', '/screenshots.js', ...scripts],
    content
  });
}

function messagePage({ config, title, heading, message, linkHref = '/developer', linkLabel = 'Continue' }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    `    <h1 class="page-title">${escapeHtml(heading)}</h1>`,
    `    <p class="shop-lede install-lede">${escapeHtml(message)}</p>`,
    `    <div class="install-actions"><a class="nb-btn nb-btn--primary nb-btn--lg" href="${escapeHtml(linkHref)}">${escapeHtml(linkLabel)}</a></div>`,
    '  </div>',
    '</div>'
  ].join('\n');
  return developerLayout({ title, developer: null, active: '', csrf: '', content, config });
}

function renderSignup({ config, csrf, values = {}, errors = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Create a developer account</h1>',
    '    <p class="shop-lede">Use a username and a password. At signup you get a random auth ID. You need it, with your password, to log in.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<form class="nb-card shop-form" method="post" action="/developer/signup" data-policy-signup-form>',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <input type="hidden" name="policyVersion" value="" data-policy-version-input>',
    '  <input type="hidden" name="policyAgreed" value="" data-policy-agreed-input>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="username">Username</label>',
    `    <input class="nb-input${errors.username ? ' is-invalid' : ''}" id="username" name="username" type="text" minlength="3" maxlength="32" required value="${escapeHtml(values.username || '')}" autocomplete="username" autocapitalize="none" spellcheck="false">`,
    '    <p class="nb-hint">3 to 32 characters: letters, numbers, dots, dashes or underscores.</p>',
    fieldError(errors, 'username'),
    '  </div>',
    '  <div class="form-grid">',
    '    <div class="nb-field">',
    '      <label class="nb-label" for="password">Password</label>',
    `      <input class="nb-input${errors.password ? ' is-invalid' : ''}" id="password" name="password" type="password" minlength="12" required autocomplete="new-password">`,
    '      <p class="nb-hint">At least 12 characters.</p>',
    fieldError(errors, 'password'),
    '    </div>',
    '    <div class="nb-field">',
    '      <label class="nb-label" for="confirmPassword">Repeat password</label>',
    `      <input class="nb-input${errors.confirmPassword ? ' is-invalid' : ''}" id="confirmPassword" name="confirmPassword" type="password" minlength="12" required autocomplete="new-password">`,
    fieldError(errors, 'confirmPassword'),
    '    </div>',
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="email">Email <span class="field-optional">(optional)</span></label>',
    `    <input class="nb-input${errors.email ? ' is-invalid' : ''}" id="email" name="email" type="email" maxlength="160" value="${escapeHtml(values.email || '')}" autocomplete="email" autocapitalize="none" spellcheck="false">`,
    '    <p class="nb-hint">Add an email to get updates about your extensions. We also subscribe you to shop emails. You can change this or unsubscribe in account settings. Email is never used to log in.</p>',
    fieldError(errors, 'email'),
    '  </div>',
    `  <p class="nb-hint">Read the <a href="/privacy">Privacy Policy</a> (${escapeHtml(policyVersionLabel(config))}) for how the shop handles data.</p>`,
    fieldError(errors, 'policy'),
    '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Create account</button></div>',
    '</form>',
    policyDialogHtml({ config, mode: 'signup', errorMessage: errors.policy || '' }),
    '  <p class="admin-help">Already have an account? <a href="/developer/login">Log in</a></p>',
    '</div>'
  ].filter(Boolean).join('\n');

  return developerLayout({ title: 'Create account', developer: null, active: '', csrf: '', content, config, scripts: ['/policy.js'] });
}

function renderAuthId({ config, csrf, developer, authId }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Save your auth ID</h1>',
    '    <p class="shop-lede">This auth ID is shown once. Save it in a password manager or on your computer. You need it with your username and password to log in.</p>',
    '  </div>',
    '  <div class="nb-card shop-form">',
    '    <div class="recovery-code-box">',
    '      <span class="nb-label">Auth ID</span>',
    `      <code class="secret-code recovery-code auth-id-code">${escapeHtml(authId)}</code>`,
    '      <p class="nb-hint">Spaces and dashes are ignored when you log in. If you lose this auth ID you cannot log in, so save it now. You can turn it off later in account settings.</p>',
    '    </div>',
    '    <div class="form-status is-info" role="note">Save this auth ID now. It will not be shown again.</div>',
    `    <div class="form-actions"><a class="nb-btn nb-btn--primary nb-btn--lg" href="/developer">I saved it, go to dashboard</a></div>`,
    '  </div>',
    '</div>'
  ].join('\n');

  return developerLayout({ title: 'Save your auth ID', developer, active: 'dashboard', csrf, content, config });
}

function renderLogin({ config, csrf, values = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Log in</h1>',
    '    <p class="shop-lede">Enter your username, password and auth ID. If you turned on 2FA, also enter the 6 digit code from your authenticator app.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<form class="nb-card shop-form" method="post" action="/developer/login">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <div class="nb-field">',
    '    <label class="nb-label" for="username">Username</label>',
    `    <input class="nb-input" id="username" name="username" type="text" maxlength="32" required value="${escapeHtml(values.username || '')}" autocomplete="username" autocapitalize="none" spellcheck="false">`,
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="password">Password</label>',
    '    <input class="nb-input" id="password" name="password" type="password" required autocomplete="current-password">',
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="authId">Auth ID</label>',
    '    <input class="nb-input" id="authId" name="authId" type="text" maxlength="32" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX">',
    '    <p class="nb-hint">The auth ID you saved at signup. Leave empty if you turned it off.</p>',
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="code">6 digit code <span class="field-optional">(only if 2FA is on)</span></label>',
    '    <input class="nb-input" id="code" name="code" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="123456">',
    '  </div>',
    '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Log in</button></div>',
    '</form>',
    '<div class="nb-card shop-form">',
    '  <div class="admin-card-head"><h2 class="section-title">Sign in with a passkey</h2></div>',
    '  <p class="nb-hint">Enter your username above, then use a passkey saved on this device.</p>',
    '  <form method="post" action="/developer/passkeys/login" class="passkey-form" data-passkey-login data-options-url="/developer/passkeys/login/options" data-verify-url="/developer/passkeys/login">',
    `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '    <button type="button" class="nb-btn nb-btn--secondary nb-btn--lg" data-passkey-login-button>Log in with a passkey</button>',
    '    <p class="nb-hint" data-passkey-status role="status"></p>',
    '  </form>',
    '</div>',
    '  <p class="admin-help">New to the shop? <a href="/developer/signup">Create a developer account</a></p>',
    '</div>'
  ].filter(Boolean).join('\n');

  return developerLayout({ title: 'Log in', developer: null, active: '', csrf: '', content, config });
}

function statusBadge(label) {
  const map = {
    live: 'nb-badge--success',
    pending: 'nb-badge--warning',
    rejected: 'nb-badge--danger',
    draft: ''
  };
  return `<span class="nb-badge ${map[label] || ''}">${escapeHtml(label)}</span>`;
}

function renderDashboard({ config, csrf, developer, items, used, limit, notice, errorMessage }) {
  const rows = items.length
    ? items.map((item) => {
      const href = `/developer/extensions/${escapeHtml(item.id)}`;
      const name = item.slug && item.statusLabel === 'live'
        ? `<a href="/extensions/${escapeHtml(item.slug)}" target="_blank" rel="noopener">${escapeHtml(item.name)}</a>`
        : escapeHtml(item.name);
      return [
        '<tr>',
        `<td><a href="${href}">${escapeHtml(item.name)}</a>${item.note ? `<p class="nb-hint">${escapeHtml(item.note)}</p>` : ''}</td>`,
        `<td>${statusBadge(item.statusLabel)}${item.versionNote ? `<p class="nb-hint">${escapeHtml(item.versionNote)}</p>` : ''}</td>`,
        `<td>${escapeHtml(item.version || '')}</td>`,
        `<td class="cell-num">${item.downloads === null ? '—' : formatNumber(item.downloads)}</td>`,
        `<td>${formatDate(item.updatedAt)}</td>`,
        `<td class="cell-actions"><a class="nb-btn nb-btn--secondary nb-btn--sm" href="${href}">Edit</a>${item.canUnpublish
          ? `<form method="post" action="/developer/extensions/${escapeHtml(item.id)}/unpublish" data-confirm="Unpublish this extension? It will be hidden from the shop until you publish it again."><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--secondary nb-btn--sm">Unpublish</button></form>`
          : ''}${item.canPublish
          ? `<form method="post" action="/developer/extensions/${escapeHtml(item.id)}/publish"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--primary nb-btn--sm">Publish again</button></form>`
          : ''}</td>`,
        '</tr>'
      ].join('');
    }).join('\n')
    : '<tr><td colspan="6" class="table-empty">No extensions yet. Submit your first extension to get started.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    developer.verified ? `    <div class="badge-row"><span class="nb-badge nb-badge--success">Verified</span></div>` : '',
    `    <h1 class="page-title">Hi, ${escapeHtml(developer.username)}</h1>`,
    '    <p class="shop-lede">Manage your extensions, page edits and new versions.</p>',
    '  </div>',
    noticeHtml(notice, errorMessage),
    '  <div class="stat-grid">',
    `    <div class="nb-card stat-card"><span class="stat-label">Extensions used</span><span class="stat-value">${used} / ${limit}</span></div>`,
    `    <div class="nb-card stat-card"><span class="stat-label">Developer status</span><span class="stat-value">${developer.verified ? 'Verified' : 'Standard'}</span><a class="section-link" href="/developer/settings">Account settings →</a></div>`,
    '  </div>',
    developer.verified
      ? '  <p class="nb-hint">You are a verified developer. Your new versions go live as soon as you upload them.</p>'
      : '  <p class="nb-hint">New extensions and new versions are checked by an admin before they go live. Page edits go live right away.</p>',
    '  <div class="admin-actions-bar"><a class="nb-btn nb-btn--primary" href="/developer/new">Submit a new extension</a></div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Your extensions</h2><span class="nb-hint">' + used + ' of ' + limit + ' used</span></div>',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>Name</th><th>Status</th><th>Version</th><th class="cell-num">Downloads</th><th>Updated</th><th></th></tr></thead>',
    `        <tbody>${rows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return developerLayout({ title: 'Dashboard', developer, active: 'dashboard', csrf, content, config });
}

function renderNewExtension({ config, csrf, developer, values = {}, errors = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/developer">← Developer dashboard</a>',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Submit a new extension</h1>',
    '    <p class="shop-lede">New extensions are checked by an admin before they go live. You can edit the page fields at any time.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '  <form class="nb-card shop-form admin-form" action="/developer/new" method="post" enctype="multipart/form-data" novalidate>',
    `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    publishFormFields({ values, errors, developerUsername: developer.username }),
    uploadFields({ errors, config }),
    '    <div class="hp-field" aria-hidden="true">',
    '      <label for="website">Website</label>',
    '      <input id="website" name="website" type="text" tabindex="-1" autocomplete="off">',
    '    </div>',
    '    <label class="nb-checkbox check-row" for="rights">',
    '      <input type="checkbox" id="rights" name="rights" value="yes" required>',
    '      <span>I have the right to distribute this extension and its screenshots.</span>',
    '    </label>',
    '    <p class="nb-hint">Read the <a href="/privacy">Privacy Policy</a> for how the shop handles data.</p>',
    fieldError(errors, 'rights'),
    config.turnstileEnabled
      ? `    <div class="turnstile-wrap"><div class="cf-turnstile" data-sitekey="${escapeHtml(config.turnstileSiteKey)}"></div><p class="nb-hint">Protected by Cloudflare Turnstile to keep spam out.</p></div>`
      : '',
    '    <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Submit for review</button><button type="submit" name="intent" value="draft" class="nb-btn nb-btn--secondary nb-btn--lg">Save as draft</button><a class="nb-btn nb-btn--secondary nb-btn--lg" href="/developer">Cancel</a></div>',
    '  </form>',
    '</div>'
  ].filter(Boolean).join('\n');

  return developerLayout({ title: 'New extension', developer, active: 'new', csrf, content, config });
}

function categoryOptions(selected) {
  const current = selected || '';
  return CATEGORIES.map((item) => `<option value="${escapeHtml(item)}"${item === current ? ' selected' : ''}>${escapeHtml(item)}</option>`).join('');
}

function licenseOptions(selected) {
  const current = selected || 'NONE';
  return LICENSES.map((item) => `<option value="${escapeHtml(item)}"${item === current ? ' selected' : ''}>${escapeHtml(item)}</option>`).join('');
}

function pageFields({ values, errors, shots, config, action, csrf, includeVersion, draft = false }) {
  const list = Array.isArray(shots) ? shots : [];
  return [
    '<form class="nb-card shop-form admin-form" method="post" action="' + escapeHtml(action) + '" enctype="multipart/form-data" novalidate>',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <div class="admin-card-head"><h2 class="section-title">Page fields</h2><span class="nb-hint">Saved changes go live right away and are recorded in the admin log.</span></div>',
    '  <div class="form-grid">',
    '    <div class="nb-field"><label class="nb-label" for="name">Title</label>',
    `      <input class="nb-input${errors.name ? ' is-invalid' : ''}" id="name" name="name" type="text" maxlength="80" required value="${escapeHtml(values.name || '')}">${fieldError(errors, 'name')}</div>`,
    '    <div class="nb-field"><label class="nb-label" for="author">Authors <span class="field-optional">(optional)</span></label>',
    `      <input class="nb-input${errors.author ? ' is-invalid' : ''}" id="author" name="author" type="text" maxlength="200" value="${escapeHtml(values.author || '')}">`,
    '      <p class="nb-hint">Your username is always the first author. Separate co-authors with commas.</p>',
    fieldError(errors, 'author'),
    '    </div>',
    '  </div>',
    '  <div class="form-grid">',
    '    <div class="nb-field"><label class="nb-label" for="category">Category</label>',
    `      <select class="nb-select${errors.category ? ' is-invalid' : ''}" id="category" name="category" required>${categoryOptions(values.category)}</select>${fieldError(errors, 'category')}</div>`,
    includeVersion
      ? [
        '    <div class="nb-field"><label class="nb-label" for="version">Version</label>',
        `      <input class="nb-input${errors.version ? ' is-invalid' : ''}" id="version" name="version" type="text" maxlength="40" required value="${escapeHtml(values.version || '')}">${fieldError(errors, 'version')}</div>`
      ].join('\n')
      : '    <div class="nb-field"><label class="nb-label" for="version">Version</label>',
    includeVersion ? '' : `      <input class="nb-input" id="version" type="text" value="${escapeHtml(values.version || '')}" disabled><p class="nb-hint">Upload a new version below to change the version.</p></div>`,
    '  </div>',
    '  <div class="form-grid">',
    '    <div class="nb-field"><label class="nb-label" for="githubUrl">GitHub repository <span class="field-optional">(optional)</span></label>',
    `      <input class="nb-input${errors.githubUrl ? ' is-invalid' : ''}" id="githubUrl" name="githubUrl" type="url" maxlength="300" value="${escapeHtml(values.githubUrl || '')}" placeholder="https://github.com/owner/repo">${fieldError(errors, 'githubUrl')}</div>`,
    '    <div class="nb-field"><label class="nb-label" for="license">License</label>',
    `      <select class="nb-select${errors.license ? ' is-invalid' : ''}" id="license" name="license">${licenseOptions(values.license)}</select>${fieldError(errors, 'license')}</div>`,
    '  </div>',
    '  <div class="nb-field"><label class="nb-label" for="bio">Short description</label>',
    `    <input class="nb-input${errors.bio ? ' is-invalid' : ''}" id="bio" name="bio" type="text" maxlength="140" required value="${escapeHtml(values.bio || '')}">${fieldError(errors, 'bio')}</div>`,
    '  <div class="nb-field"><label class="nb-label" for="description">Long description</label>',
    `    <textarea class="nb-textarea${errors.description ? ' is-invalid' : ''}" id="description" name="description" rows="6" maxlength="5000" required>${escapeHtml(values.description || '')}</textarea>${fieldError(errors, 'description')}</div>`,
    '  <label class="nb-checkbox check-row" for="emailPublic">',
    `    <input type="checkbox" id="emailPublic" name="emailPublic" value="yes"${values.emailPublic ? ' checked' : ''}>`,
    `    <span>${values.email ? `Show contact email (${escapeHtml(values.email)}) on the extension page` : 'Show contact email on the extension page'}</span>`,
    '  </label>',
    list.length
      ? [
        '<fieldset class="photo-fieldset"><legend class="nb-label">Images</legend>',
        shotCarousel(list.map((shot) => `<label class="photo-item"><img src="/media/${escapeHtml(shot.file)}" alt="Screenshot"><span class="check-row"><input type="checkbox" name="remove_screenshot" value="${escapeHtml(shot.file)}"> Remove</span></label>`).join('')),
        '</fieldset>'
      ].join('\n')
      : '<p class="nb-hint">No images yet.</p>',
    '  <div class="nb-field"><label class="nb-label" for="newScreenshots">Add images</label>',
    `    <input class="nb-input${errors.screenshots ? ' is-invalid' : ''} file-input" id="newScreenshots" name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple data-shot-input>`,
    `    <p class="nb-hint">Up to ${config.maxScreenshots} images in total. PNG, JPG or WebP, ${Math.round(config.maxScreenshotBytes / (1024 * 1024))} MB each or less.</p>`,
    shotCarousel('', true),
    fieldError(errors, 'screenshots'),
    '  </div>',
    draft
      ? '  <div class="form-actions"><button type="submit" name="intent" value="save" class="nb-btn nb-btn--secondary nb-btn--lg">Save draft</button><button type="submit" name="intent" value="submit" class="nb-btn nb-btn--primary nb-btn--lg">Submit for review</button></div>'
      : '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Save page changes</button></div>',
    '</form>'
  ].filter(Boolean).join('\n');
}

function renderSubmissionDetail({
  config, csrf, developer, submission, errors = {}, errorMessage = '', notice = ''
}) {
  const record = submission.data || {};
  const draft = submission.status === 'draft';
  const rejected = submission.status === 'rejected';
  const statusLabel = draft ? 'draft' : rejected ? 'rejected' : 'pending';
  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/developer">← Developer dashboard</a>',
    '  <div class="page-head admin-head">',
    `    <div class="badge-row">${statusBadge(statusLabel)}<span class="nb-badge">${escapeHtml(record.category || '')}</span></div>`,
    `    <h1 class="page-title">${escapeHtml(record.name || 'Submission')}</h1>`,
    draft
      ? `    <p class="shop-lede">Saved as a draft ${formatDate(submission.submittedAt)} · v${escapeHtml(record.version || '')} · not published</p>`
      : `    <p class="shop-lede">Submitted ${formatDate(submission.submittedAt)} · v${escapeHtml(record.version || '')} · not live yet</p>`,
    '  </div>',
    noticeHtml(notice, errorMessage),
    draft
      ? '  <p class="nb-hint">This is a draft. Only you can see it. Edit the fields below, then submit it for review when you are ready.</p>'
      : rejected && submission.note
        ? `  <div class="nb-card admin-card"><div class="admin-card-head"><h2 class="section-title">Admin note</h2></div><p>${escapeHtml(submission.note)}</p><p class="nb-hint">Save the page fields below to send this extension for review again.</p></div>`
        : '  <p class="nb-hint">An admin checks this extension before it goes live. You can edit the page fields below while it waits.</p>',
    pageFields({
      values: { ...record },
      errors,
      shots: record.screenshots || [],
      config,
      action: `/developer/extensions/${submission.id}/page`,
      csrf,
      includeVersion: true,
      draft
    }),
    '</div>'
  ].filter(Boolean).join('\n');

  return developerLayout({ title: `Edit: ${record.name || 'Submission'}`, developer, active: 'dashboard', csrf, content, config });
}

function renderExtensionDetail({
  config, csrf, developer, ext, errors = {}, errorMessage = '', notice = '',
  versionErrors = {}, versionErrorMessage = '', versionNotice = '', pageEdits = [], versionRequests = []
}) {
  const shots = Array.isArray(ext.screenshots) ? ext.screenshots : [];
  const statusLabel = ext.status === 'published' ? 'live' : 'draft';
  const versionRows = versionRequests.length
    ? versionRequests.slice().sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt))).map((sub) => {
      const record = sub.data || {};
      return [
        '<tr>',
        `<td>v${escapeHtml(record.version || '')}</td>`,
        `<td>${statusBadge(sub.status === 'approved' ? 'live' : sub.status)}</td>`,
        `<td>${formatDate(sub.submittedAt)}</td>`,
        `<td>${escapeHtml(sub.note || '')}</td>`,
        '</tr>'
      ].join('');
    }).join('\n')
    : '<tr><td colspan="4" class="table-empty">No version requests yet.</td></tr>';

  const editRows = pageEdits.length
    ? pageEdits.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((edit) => [
      '<tr>',
      `<td>${formatDate(edit.createdAt)}</td>`,
      `<td>${Object.keys(edit.changes || {}).map((field) => escapeHtml(field)).join(', ')}</td>`,
      `<td>${edit.revertedAt ? '<span class="nb-badge">reverted</span>' : '<span class="nb-badge nb-badge--success">live</span>'}</td>`,
      '</tr>'
    ].join('')).join('\n')
    : '<tr><td colspan="3" class="table-empty">No page edits yet.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/developer">← Developer dashboard</a>',
    '  <div class="page-head admin-head">',
    `    <div class="badge-row">${statusBadge(statusLabel)}<span class="nb-badge">${escapeHtml(ext.category || '')}</span>${developer.verified ? '<span class="nb-badge nb-badge--success">Verified developer</span>' : ''}</div>`,
    `    <h1 class="page-title">${escapeHtml(ext.name)}</h1>`,
    `    <p class="shop-lede">v${escapeHtml(ext.version)} · ${formatNumber(ext.downloads.total)} downloads · last updated ${formatDate(ext.updatedAt)}</p>`,
    '  </div>',
    noticeHtml(notice, errorMessage),
    ext.status === 'published'
      ? [
        `  <p class="admin-help"><a class="section-link" href="/extensions/${escapeHtml(ext.slug)}" target="_blank" rel="noopener">View public page →</a></p>`,
        `  <form method="post" action="/developer/extensions/${escapeHtml(ext.id)}/unpublish" class="form-actions" data-confirm="Unpublish this extension? It will be hidden from the shop until you publish it again.">`,
        `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '    <button type="submit" class="nb-btn nb-btn--secondary">Unpublish extension</button>',
        '  </form>'
      ].join('\n')
      : ext.draftReason === 'deactivation' || ext.draftReason === 'developer'
        ? [
          ext.draftReason === 'deactivation'
            ? '  <div class="form-status is-info" role="note">This extension is in draft because your account was deactivated. Publish it again when you are ready.</div>'
            : '  <div class="form-status is-info" role="note">This extension is unpublished. It is hidden from the shop. Publish it again when you are ready.</div>',
          `  <form method="post" action="/developer/extensions/${escapeHtml(ext.id)}/publish" class="form-actions">`,
          `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
          '    <button type="submit" class="nb-btn nb-btn--primary">Publish extension again</button>',
          '  </form>'
        ].join('\n')
        : '  <div class="form-status is-info" role="note">This extension is hidden by the admin. Page edits are saved, but it stays hidden until the admin publishes it again.</div>',
    pageFields({
      values: { ...ext },
      errors,
      shots,
      config,
      action: `/developer/extensions/${ext.id}/page`,
      csrf,
      includeVersion: false
    }),
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Upload a new version</h2></div>',
    noticeHtml(versionNotice, versionErrorMessage),
    developer.verified
      ? '    <p class="nb-hint">You are a verified developer. Your new version goes live right away, after the same zip checks as new extensions.</p>'
      : '    <p class="nb-hint">Your new version goes to the admin review queue. The current version stays live until an admin approves it.</p>',
    '    <form class="shop-form admin-form" method="post" action="/developer/extensions/' + escapeHtml(ext.id) + '/version" enctype="multipart/form-data" novalidate>',
    `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '      <div class="form-grid">',
    '        <div class="nb-field"><label class="nb-label" for="newVersion">New version</label>',
    `          <input class="nb-input${versionErrors.version ? ' is-invalid' : ''}" id="newVersion" name="version" type="text" maxlength="40" required value="${escapeHtml(ext.version || '')}" placeholder="1.0.1">${fieldError(versionErrors, 'version')}</div>`,
    '        <div class="nb-field"><label class="nb-label" for="versionZip">Extension .zip</label>',
    `          <input class="nb-input${versionErrors.zip ? ' is-invalid' : ''} file-input" id="versionZip" name="zip" type="file" accept=".zip,application/zip" required>`,
    `          <p class="nb-hint">Current file: v${escapeHtml(ext.version)} (${formatBytes(ext.size)}). Manifest V3, ${Math.round(config.maxZipBytes / (1024 * 1024))} MB max.</p>${fieldError(versionErrors, 'zip')}</div>`,
    '      </div>',
    '      <label class="nb-checkbox check-row" for="versionRights">',
    '        <input type="checkbox" id="versionRights" name="rights" value="yes" required>',
    '        <span>I have the right to distribute this extension and its screenshots.</span>',
    '      </label>',
    '      <p class="nb-hint">Read the <a href="/privacy">Privacy Policy</a> for how the shop handles data.</p>',
    '      ' + fieldError(versionErrors, 'rights'),
    '      <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Upload new version</button></div>',
    '    </form>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Version requests</h2></div>',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>Version</th><th>Status</th><th>Date</th><th>Admin note</th></tr></thead>',
    `        <tbody>${versionRows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Page edit history</h2></div>',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>Date</th><th>Fields</th><th>Status</th></tr></thead>',
    `        <tbody>${editRows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].filter(Boolean).join('\n');

  return developerLayout({ title: `Edit: ${ext.name}`, developer, active: 'dashboard', csrf, content, config });
}

function renderSettings({ config, csrf, developer, totpSetup = null, notice = '', errorMessage = '' }) {
  const passkeys = Array.isArray(developer.passkeys) ? developer.passkeys : [];
  const passkeyRows = passkeys.length
    ? passkeys.map((passkey) => [
      '<div class="passkey-row">',
      `  <div><strong>${escapeHtml(passkey.name || 'Passkey')}</strong><p class="nb-hint">Added ${formatDate(passkey.createdAt)}</p></div>`,
      `  <form method="post" action="/developer/passkeys/delete" data-confirm="Are you sure? This passkey will stop working.">`,
      `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
      `    <input type="hidden" name="id" value="${escapeHtml(passkey.id)}">`,
      '    <button type="submit" class="nb-btn nb-btn--danger nb-btn--sm">Remove</button>',
      '  </form>',
      '</div>'
    ].join('\n')).join('\n')
    : '<p class="nb-hint">No passkeys yet.</p>';

  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/developer">← Developer dashboard</a>',
    '  <div class="page-head admin-head">',
    `    <h1 class="page-title">${escapeHtml(developer.username)}</h1>`,
    `    <p class="shop-lede">Signed in as ${escapeHtml(developer.username)}${developer.verified ? ' · verified developer' : ''}.</p>`,
    '  </div>',
    noticeHtml(notice, errorMessage),
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Auth ID</h2><span class="nb-badge ' + (developer.authIdEnabled ? 'nb-badge--success' : '') + '">' + (developer.authIdEnabled ? 'on' : 'off') + '</span></div>',
    developer.authIdEnabled
      ? [
        '    <p class="nb-hint">Your auth ID works as a second password at login. If you turn it off, you log in with your username and password only. You cannot see the auth ID again after signup.</p>',
        '    <form method="post" action="/developer/settings/auth-id/disable" data-confirm="Are you sure? You will log in with your username and password only, without the auth ID.">',
        `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '      <button type="submit" class="nb-btn nb-btn--danger">Turn off auth ID</button>',
        '    </form>'
      ].join('\n')
      : '    <p class="nb-hint">The auth ID is off. You log in with your username and password' + (developer.totp && developer.totp.confirmed ? ' and your 6 digit code' : '') + '.</p>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Two-factor authentication</h2><span class="nb-badge ' + (developer.totp && developer.totp.confirmed ? 'nb-badge--success' : '') + '">' + (developer.totp && developer.totp.confirmed ? 'on' : 'off') + '</span></div>',
    totpSetup
      ? [
        '    <p class="nb-hint">Scan this QR code with your authenticator app or password manager, then enter one 6 digit code to confirm.</p>',
        '    <div class="nb-card shop-form setup-totp">',
        '      <div class="qr-box">' + totpSetup.qr + '</div>',
        '      <div class="totp-secret">',
        '        <span class="nb-label">Manual setup key</span>',
        `        <code class="secret-code">${escapeHtml(totpSetup.secret)}</code>`,
        '        <p class="nb-hint">If the QR code does not scan, add this key in the app.</p>',
        '      </div>',
        '      <form method="post" action="/developer/settings/totp/confirm" class="totp-form">',
        `        <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '        <div class="nb-field">',
        '          <label class="nb-label" for="totpCode">6 digit code</label>',
        '          <input class="nb-input code-input" id="totpCode" name="totpCode" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code">',
        '        </div>',
        '        <button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Confirm 2FA</button>',
        '      </form>',
        '    </div>'
      ].join('\n')
      : (developer.totp && developer.totp.confirmed
        ? [
          '    <p class="nb-hint">2FA is on. Login needs your username, password' + (developer.authIdEnabled ? ', auth ID' : '') + ' and a 6 digit code from your authenticator app.</p>',
          '    <form method="post" action="/developer/settings/totp/disable" data-confirm="Are you sure? Two-factor authentication will be turned off.">',
          `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
          '      <button type="submit" class="nb-btn nb-btn--danger">Turn off 2FA</button>',
          '    </form>'
        ].join('\n')
        : [
          '    <p class="nb-hint">Add a 6 digit code from an authenticator app as an extra check at login.</p>',
          '    <form method="post" action="/developer/settings/totp/begin">',
          `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
          '      <button type="submit" class="nb-btn nb-btn--primary">Set up 2FA</button>',
          '    </form>'
        ].join('\n')),
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Passkeys</h2></div>',
    '    <p class="nb-hint">A passkey lets you log in with your device fingerprint, face or screen lock instead of your password, auth ID and 2FA code.</p>',
    `    ${passkeyRows}`,
    '    <div class="passkey-add" data-passkey-register data-options-url="/developer/passkeys/register/options" data-verify-url="/developer/passkeys/register" data-csrf="' + escapeHtml(csrf) + '">',
    '      <button type="button" class="nb-btn nb-btn--primary" data-passkey-register-button>Add a passkey</button>',
    '      <p class="nb-hint" data-passkey-status role="status"></p>',
    '    </div>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Email</h2><span class="nb-badge' + (developer.emailSubscribed ? ' nb-badge--success' : '') + '">' + (developer.emailSubscribed ? 'subscribed' : 'not subscribed') + '</span></div>',
    '    <p class="nb-hint">Email is optional and never used to log in. With an email you get updates about your extensions. The same email is subscribed to shop emails.</p>',
    '    <form method="post" action="/developer/settings/email" class="shop-form admin-form">',
    `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '      <div class="nb-field">',
    '        <label class="nb-label" for="email">Email <span class="field-optional">(optional)</span></label>',
    `        <input class="nb-input" id="email" name="email" type="email" maxlength="160" value="${escapeHtml(developer.email || '')}" autocomplete="email" autocapitalize="none" spellcheck="false">`,
    '      </div>',
    '      <label class="nb-checkbox check-row" for="emailSubscribed">',
    `        <input type="checkbox" id="emailSubscribed" name="emailSubscribed" value="yes"${developer.emailSubscribed ? ' checked' : ''}>`,
    '        <span>Email me about my extensions and shop news. Uncheck to unsubscribe, or use the unsubscribe link in any email.</span>',
    '      </label>',
    '      <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary">Save email settings</button></div>',
    '    </form>',
    '  </div>',
    '</div>'
  ].filter(Boolean).join('\n');

  return developerLayout({ title: 'Account settings', developer, active: 'settings', csrf, content, config });
}

function renderUnsubscribe({ config, token = '', developer = null, done = false, invalid = false }) {
  if (invalid) {
    return messagePage({
      config,
      title: 'Unsubscribe',
      heading: 'This link is not valid',
      message: 'The unsubscribe link is invalid or out of date. Log in and open account settings to change your email.',
      linkHref: '/developer/login',
      linkLabel: 'Log in'
    });
  }
  if (done) {
    const email = developer && developer.email ? developer.email : 'your email';
    return messagePage({
      config,
      title: 'Unsubscribed',
      heading: 'You are unsubscribed',
      message: `We will not send notification emails to ${email} unless you subscribe again. You can turn emails back on in account settings.`,
      linkHref: '/developer/settings',
      linkLabel: 'Account settings'
    });
  }
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">Unsubscribe from shop emails</h1>',
    `    <p class="shop-lede install-lede">Stop notification emails for the developer account <strong>${escapeHtml(developer && developer.username ? developer.username : '')}</strong> to <strong>${escapeHtml(developer && developer.email ? developer.email : '')}</strong>?</p>`,
    '    <form method="post" action="/developer/unsubscribe" class="shop-form">',
    `      <input type="hidden" name="token" value="${escapeHtml(token)}">`,
    '      <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Unsubscribe</button></div>',
    '    </form>',
    '    <p class="nb-hint">No login is needed for this link. You can subscribe again later in account settings.</p>',
    '  </div>',
    '</div>'
  ].join('\n');
  return developerLayout({ title: 'Unsubscribe', developer: null, active: '', csrf: '', content, config });
}

function renderReactivate({ config, developer, token }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">Reactivate your developer account</h1>',
    `    <p class="shop-lede install-lede">Reactivate <strong>${escapeHtml(developer.username)}</strong>? Your extensions stay in draft until you publish them again.</p>`,
    '    <form method="post" action="/developer/reactivate" class="shop-form">',
    `      <input type="hidden" name="token" value="${escapeHtml(token)}">`,
    '      <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Reactivate account</button></div>',
    '    </form>',
    '    <p class="nb-hint">No login is needed for this link. You will be logged in after reactivating.</p>',
    '  </div>',
    '</div>'
  ].join('\n');
  return developerLayout({ title: 'Reactivate account', developer: null, active: '', csrf: '', content, config });
}

function renderReactivated({ config, developer }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">Your account is active again</h1>',
    `    <p class="shop-lede install-lede">Welcome back, ${escapeHtml(developer.username)}. Your extensions are still drafts. Open each extension from your dashboard and publish it again when you are ready.</p>`,
    '    <div class="install-actions"><a class="nb-btn nb-btn--primary nb-btn--lg" href="/developer">Go to your dashboard</a></div>',
    '  </div>',
    '</div>'
  ].join('\n');
  return developerLayout({ title: 'Account reactivated', developer: null, active: '', csrf: '', content, config });
}

module.exports = {
  developerHeader,
  developerLayout,
  messagePage,
  renderSignup,
  renderAuthId,
  renderLogin,
  renderDashboard,
  renderNewExtension,
  renderSubmissionDetail,
  renderExtensionDetail,
  renderSettings,
  renderUnsubscribe,
  renderReactivate,
  renderReactivated,
  statusBadge
};
