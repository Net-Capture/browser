// The context menu overlay used to have room for a single nested panel, and the
// overlay HTML builder gave every level the same panel index, so a third level
// (Download Media › Audio › MP3) could never appear. These tests render the real
// menu HTML from main.js and walk the chain in a jsdom overlay.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..', '..');
// The menu builder lives in the extracted overlay module, which is part of the
// main process; read both so the source assertions keep their full coverage.
const main = fs.readFileSync(path.join(root, 'napture', 'main.js'), 'utf8')
  + fs.readFileSync(path.join(root, 'napture', 'main', 'overlays.js'), 'utf8');
const { menuDepth } = require(path.join(root, 'napture', 'styles', 'design-tokens.js'));

const QUALITY = (label, kind, quality) => ({
  label,
  action: 'page-actions-download-media',
  payload: { kind, quality }
});

// What page-actions.js hands to the context menu on a YouTube page.
const MEDIA_MENU = [
  {
    label: 'Download Media',
    icon: '<svg viewBox="0 0 24 24"></svg>',
    submenu: [
      {
        label: 'Audio',
        submenu: [{
          label: 'MP3',
          submenu: [
            QUALITY('128 kbps — smallest file', 'audio', '128'),
            QUALITY('192 kbps — balanced', 'audio', '192'),
            QUALITY('320 kbps — best quality', 'audio', '320')
          ]
        }]
      },
      {
        label: 'Video',
        submenu: [{
          label: 'MP4',
          submenu: [
            QUALITY('360p — smallest file', 'video', '360'),
            QUALITY('1080p — Full HD', 'video', '1080')
          ]
        }]
      }
    ]
  },
  { type: 'separator' },
  { label: 'View Page Source', action: 'page-actions-view-source' }
];

/** Run main.js's own menu HTML builder so panel indices are the real ones. */
function renderMenuHtml(template) {
  const start = main.indexOf('const renderItems = (items) => {');
  const end = main.indexOf('const parentMenu = renderItems(template);');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);

  // The builder reaches menu actions through the overlay module's accessor.
  const contextMenuActions = new Map();
  const sandbox = {
    submenus: [],
    contextMenuActions,
    getContextMenuActions: () => contextMenuActions,
    nextActionIndex: 0,
    escapeHtml: (value) => String(value == null ? '' : value),
    menuOuterHeight: () => 30
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(
    main.slice(start, end) + '\nglobalThis.renderItemsForTest = renderItems;',
    context,
    { filename: 'main-renderItems.js' }
  );

  const rendered = sandbox.renderItemsForTest(template);
  return { parentHtml: rendered.html, submenus: sandbox.submenus };
}

/** Load the real overlay document with a stubbed bridge. */
function loadOverlay() {
  const start = main.indexOf('  <div id="menuRoot">');
  const end = main.indexOf('</html>', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);

  const overlay = main
    .slice(start, end)
    .replace('${JSON.stringify(sitePalette.POPUP_TOKENS)}', '[]')
    .replace('${MENU_GEOMETRY.submenuGap + MENU_GEOMETRY.width}', '219');

  const dom = new JSDOM('<!DOCTYPE html><html><body>' + overlay + '</body></html>', {
    runScripts: 'dangerously',
    pretendToBeVisual: true
  });
  const { window } = dom;
  window.naptureAPI = { contextMenuAction: (index) => { window.lastAction = index; } };
  return window;
}

function showMenu(window, template) {
  const { parentHtml, submenus } = renderMenuHtml(template);
  window.updateContent(parentHtml, true, null, submenus, 'right', menuDepth(template));
  return { parentHtml, submenus };
}

function panelOf(window, level) {
  return window.document.getElementById(
    level === 0 ? 'menuContainer' : level === 1 ? 'submenuContainer' : 'submenuContainer' + level
  );
}

function rowLabeled(window, level, label) {
  return Array.from(panelOf(window, level).querySelectorAll('.nb-menu__item'))
    .find((row) => row.textContent.trim() === label);
}

function hover(window, element) {
  element.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }));
}

describe('context menu panel indices', () => {
  it('points every nested row at its own panel', () => {
    const { parentHtml, submenus } = renderMenuHtml(MEDIA_MENU);
    // Audio/Video, Audio › MP3, MP3 qualities, Video › MP4, MP4 qualities.
    expect(submenus).toHaveLength(5);

    const dom = new JSDOM('<body>' + parentHtml + '</body>');
    const download = dom.window.document.querySelector('.nb-menu__item.has-submenu');
    expect(download.textContent.trim()).toBe('Download Media');

    const downloadPanel = submenus[Number(download.dataset.submenu)];
    expect(downloadPanel.html).toContain('Audio');
    expect(downloadPanel.html).toContain('Video');
    expect(downloadPanel.html).not.toContain('kbps');

    const audioDom = new JSDOM('<body>' + downloadPanel.html + '</body>');
    const audio = audioDom.window.document.querySelector('.nb-menu__item.has-submenu');
    expect(audio.textContent.trim()).toBe('Audio');

    const audioPanel = submenus[Number(audio.dataset.submenu)];
    expect(audioPanel.html).toContain('MP3');
    expect(audioPanel.html).not.toContain('kbps');

    const mp3Dom = new JSDOM('<body>' + audioPanel.html + '</body>');
    const mp3 = mp3Dom.window.document.querySelector('.nb-menu__item.has-submenu');
    expect(mp3.textContent.trim()).toBe('MP3');
    expect(submenus[Number(mp3.dataset.submenu)].html).toContain('192 kbps');
  });
});

describe('context menu safe triangle', () => {
  const SIMPLE_MENU = [
    { label: 'Parent', submenu: [{ label: 'Child A', action: 'a' }, { label: 'Child B', action: 'b' }] },
    { label: 'Other', submenu: [{ label: 'Other child', action: 'c' }] }
  ];

  function setRect(element, rect) {
    element.getBoundingClientRect = () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height
    });
  }

  function pointerOver(window, element, x, y) {
    element.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true, clientX: x, clientY: y }));
  }

  it('keeps a submenu open while the pointer crosses a sibling row inside the triangle', () => {
    const window = loadOverlay();
    showMenu(window, SIMPLE_MENU);
    const parent = rowLabeled(window, 0, 'Parent');
    const other = rowLabeled(window, 0, 'Other');
    const panel = panelOf(window, 1);
    setRect(parent, { left: 0, top: 0, width: 215, height: 28 });
    setRect(other, { left: 0, top: 28, width: 215, height: 28 });
    setRect(panel, { left: 219, top: 0, width: 215, height: 60 });

    pointerOver(window, parent, 100, 14);
    expect(parent.getAttribute('aria-expanded')).toBe('true');
    expect(panel.textContent).toContain('Child A');

    // The pointer is on the way to the submenu's near corners, so the sibling
    // row must not steal the hover or close the panel.
    pointerOver(window, other, 210, 40);
    expect(other.getAttribute('aria-expanded')).not.toBe('true');
    expect(panel.classList.contains('is-hidden')).toBe(false);
    expect(panel.textContent).toContain('Child A');
  });

  it('switches to a sibling row when the pointer is outside the triangle', () => {
    const window = loadOverlay();
    showMenu(window, SIMPLE_MENU);
    const parent = rowLabeled(window, 0, 'Parent');
    const other = rowLabeled(window, 0, 'Other');
    const panel = panelOf(window, 1);
    setRect(parent, { left: 0, top: 0, width: 215, height: 28 });
    setRect(other, { left: 0, top: 28, width: 215, height: 28 });
    setRect(panel, { left: 219, top: 0, width: 215, height: 60 });

    pointerOver(window, parent, 100, 14);
    pointerOver(window, other, 20, 45);
    expect(other.getAttribute('aria-expanded')).toBe('true');
    expect(panel.textContent).toContain('Other child');
  });

  it('mirrors the triangle when the submenu opens to the left', () => {
    const window = loadOverlay();
    const { parentHtml, submenus } = renderMenuHtml(SIMPLE_MENU);
    window.updateContent(parentHtml, true, null, submenus, 'left', menuDepth(SIMPLE_MENU));
    const parent = rowLabeled(window, 0, 'Parent');
    const other = rowLabeled(window, 0, 'Other');
    const panel = panelOf(window, 1);
    setRect(parent, { left: 219, top: 0, width: 215, height: 28 });
    setRect(other, { left: 219, top: 28, width: 215, height: 28 });
    setRect(panel, { left: 0, top: 0, width: 215, height: 60 });

    pointerOver(window, parent, 320, 14);
    pointerOver(window, other, 225, 40);
    expect(other.getAttribute('aria-expanded')).not.toBe('true');
    expect(panel.classList.contains('is-hidden')).toBe(false);
  });
});

describe('context menu nesting', () => {
  it('walks Download Media › Audio › MP3 › quality in the overlay', () => {
    const window = loadOverlay();
    showMenu(window, MEDIA_MENU);

    hover(window, rowLabeled(window, 0, 'Download Media'));
    expect(rowLabeled(window, 1, 'Audio')).toBeTruthy();
    expect(rowLabeled(window, 1, 'Video')).toBeTruthy();
    expect(panelOf(window, 1).style.left).toBe('219px');

    hover(window, rowLabeled(window, 1, 'Audio'));
    expect(rowLabeled(window, 2, 'MP3')).toBeTruthy();
    expect(panelOf(window, 2).style.left).toBe('438px');

    hover(window, rowLabeled(window, 2, 'MP3'));
    expect(panelOf(window, 3).textContent).toContain('192 kbps');
    expect(panelOf(window, 3).style.left).toBe('657px');

    panelOf(window, 3).querySelector('.nb-menu__item').click();
    expect(window.lastAction).toBe(0);
  });

  it('switches from audio to video without leaking the old panel', () => {
    const window = loadOverlay();
    showMenu(window, MEDIA_MENU);

    hover(window, rowLabeled(window, 0, 'Download Media'));
    hover(window, rowLabeled(window, 1, 'Audio'));
    hover(window, rowLabeled(window, 2, 'MP3'));
    expect(panelOf(window, 3).classList.contains('is-hidden')).toBe(false);

    hover(window, rowLabeled(window, 1, 'Video'));
    expect(rowLabeled(window, 2, 'MP4')).toBeTruthy();
    expect(panelOf(window, 3).classList.contains('is-hidden')).toBe(true);
  });

  it('mirrors the columns when the chain opens to the left', () => {
    const window = loadOverlay();
    const { parentHtml, submenus } = renderMenuHtml(MEDIA_MENU);
    window.updateContent(parentHtml, true, null, submenus, 'left', menuDepth(MEDIA_MENU));

    expect(panelOf(window, 0).style.left).toBe('657px');
    hover(window, rowLabeled(window, 0, 'Download Media'));
    expect(panelOf(window, 1).style.left).toBe('438px');
    hover(window, rowLabeled(window, 1, 'Audio'));
    expect(panelOf(window, 2).style.left).toBe('219px');
  });

  it('closes only the deepest panel on Escape and clears stale panels', () => {
    const window = loadOverlay();
    showMenu(window, MEDIA_MENU);

    hover(window, rowLabeled(window, 0, 'Download Media'));
    hover(window, rowLabeled(window, 1, 'Audio'));
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(panelOf(window, 2).classList.contains('is-hidden')).toBe(true);
    expect(panelOf(window, 1).classList.contains('is-hidden')).toBe(false);

    window.updateContent('<button class="nb-menu__item">Reload</button>', true, null, [], 'right', 0);
    expect(panelOf(window, 1).classList.contains('is-hidden')).toBe(true);
    expect(panelOf(window, 2).classList.contains('is-hidden')).toBe(true);
  });
});
