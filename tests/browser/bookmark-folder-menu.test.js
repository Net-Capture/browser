/**
 * @jest-environment jsdom
 *
 * Folder menus ("Open Folders in a Menu") open the chosen bookmark as a tab and
 * mark its bookmark row active without expanding any folder in the list.
 */
const {
  loadRendererFixture,
  sendToolbarFolderItemClicked,
  sendToolbarFolderItemContextMenu
} = require('./helpers/renderer-fixture');

let bookmarks;
let renderer;

function folderTree() {
  return [
    {
      id: 'f-1',
      type: 'folder',
      title: 'Folder',
      isOpen: false,
      children: [
        { id: 'b-1', type: 'link', title: 'First', url: 'https://example.com/', favicon: null, tabId: null },
        { id: 'b-2', type: 'link', title: 'Second', url: 'https://second.example/', favicon: null, tabId: null }
      ]
    }
  ];
}

function folderElements() {
  return {
    folderBtn: document.querySelector('#bookmarks-container .bookmark-item[data-type="folder"]'),
    rows: Array.from(document.querySelectorAll('#bookmarks-container .bookmark-item[data-type="link"]'))
  };
}

beforeAll(async () => {
  renderer = loadRendererFixture();
  await Promise.resolve();
  await Promise.resolve();
  globalThis.createTab = renderer.createTab;
  globalThis.switchTab = renderer.switchTab;
  bookmarks = require('../../napture/renderer/bookmarks');
});

afterAll(() => {
  delete globalThis.createTab;
  delete globalThis.switchTab;
});

beforeEach(() => {
  window.tabs = [];
  window.activeTabId = null;
  window.customBookmarks = folderTree();
  window.currentSettings = { ...(window.currentSettings || {}), openFolderInMenu: true, folderHoverOpen: false };
  bookmarks.renderCustomBookmarks();
});

describe('Choosing a bookmark from a folder menu', () => {
  it('opens the bookmark as the active tab', () => {
    sendToolbarFolderItemClicked({ bookmarkId: 'b-1', url: 'https://example.com/' });

    expect(window.tabs).toHaveLength(1);
    expect(window.tabs[0].url).toBe('https://example.com/');
    expect(window.activeTabId).toBe(window.tabs[0].id);
    expect(window.customBookmarks[0].children[0].tabId).toBe(window.tabs[0].id);
  });

  it('highlights the opened bookmark without opening its folder', () => {
    sendToolbarFolderItemClicked({ bookmarkId: 'b-1', url: 'https://example.com/' });

    const { folderBtn, rows } = folderElements();
    const opened = rows.find((row) => row.dataset.id === 'b-1');
    const sibling = rows.find((row) => row.dataset.id === 'b-2');

    expect(opened.classList.contains('active')).toBe(true);
    // No folder is force-opened and the folder's saved state is untouched.
    expect(folderBtn.classList.contains('folder-open')).toBe(false);
    expect(window.customBookmarks[0].isOpen).toBe(false);
    // The rest of the folder's contents are not revealed.
    expect(sibling.classList.contains('folder-minimized-hidden')).toBe(true);
  });

  it('keeps opening the folder menu when its header is clicked', () => {
    sendToolbarFolderItemClicked({ bookmarkId: 'b-1', url: 'https://example.com/' });
    const showToolbarFolderMenu = jest.fn();
    window.naptureAPI.showToolbarFolderMenu = showToolbarFolderMenu;

    folderElements().folderBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(showToolbarFolderMenu).toHaveBeenCalledTimes(1);
  });

  it('opens the same context menu as a bookmark row when a folder menu row is right-clicked', () => {
    const shown = [];
    window.naptureAPI.showTabContextMenu = (items, coords) => shown.push({ items, coords });

    sendToolbarFolderItemContextMenu({ bookmarkId: 'b-1', x: 50, y: 60 });
    const bookmark = window.customBookmarks[0].children[0];
    bookmarks.showTabContextMenu(
      { clientX: 50, clientY: 60, preventDefault() {}, stopPropagation() {} },
      'bookmark-link',
      bookmark.id,
      bookmark
    );

    expect(shown).toHaveLength(2);
    expect(shown[0].coords).toEqual({ x: 50, y: 60 });
    expect(shown[0].items).toEqual(shown[1].items);
    expect(shown[0].items.map((item) => item.action).filter(Boolean))
      .toEqual(expect.arrayContaining(['copy-link', 'rename-tab', 'mute', 'duplicate-tab', 'delete-bookmark']));
    expect(shown[0].items.some((item) => item.label === 'Open in Container Tab' || item.action === 'open-in-container-tab')).toBe(true);
    expect(shown[0].items.some((item) => item.label === 'Move to')).toBe(true);
  });

  it('keeps the bookmark menu open after replacing a hover-opened folder menu', () => {
    jest.useFakeTimers();
    try {
      window.currentSettings = { ...(window.currentSettings || {}), openFolderInMenu: true, folderHoverOpen: true };
      window.naptureAPI.showToolbarFolderMenu = jest.fn();
      window.naptureAPI.hideToolbarFolderMenu = jest.fn();
      window.naptureAPI.showTabContextMenu = jest.fn();
      bookmarks.renderCustomBookmarks();

      const folderGroup = document.querySelector('#bookmarks-container .bookmark-folder-group');
      const folderBtn = folderGroup.querySelector('.bookmark-item');
      folderGroup.dispatchEvent(new window.MouseEvent('mouseenter'));
      expect(window.naptureAPI.showToolbarFolderMenu).toHaveBeenCalledTimes(1);

      // Leaving the folder starts its hover-close timer. Right-clicking a row
      // inside the menu then replaces the menu with the bookmark context menu.
      folderGroup.dispatchEvent(new window.MouseEvent('mouseleave', { relatedTarget: document.body }));
      sendToolbarFolderItemContextMenu({ bookmarkId: 'b-1', x: 50, y: 60 });
      jest.advanceTimersByTime(600);

      // The late folder leave must not close the bookmark context menu.
      expect(window.naptureAPI.hideToolbarFolderMenu).not.toHaveBeenCalled();
      expect(window.naptureAPI.showTabContextMenu).toHaveBeenCalledTimes(1);
      expect(folderBtn.dataset.menuOpened).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('Folder menu placement', () => {
  let sidebar;
  let originalPanelRect;

  beforeEach(() => {
    sidebar = document.getElementById('sidebar');
    originalPanelRect = sidebar.getBoundingClientRect;
  });

  afterEach(() => {
    sidebar.dataset.edge = 'left';
    sidebar.classList.add('chrome-panel--vertical');
    sidebar.classList.remove('chrome-panel--horizontal');
    if (originalPanelRect) sidebar.getBoundingClientRect = originalPanelRect;
    else delete sidebar.getBoundingClientRect;
  });

  function openMenuFor(edge, folderRect, panelRect) {
    sidebar.dataset.edge = edge;
    const horizontal = edge === 'top' || edge === 'bottom';
    sidebar.classList.toggle('chrome-panel--horizontal', horizontal);
    sidebar.classList.toggle('chrome-panel--vertical', !horizontal);
    if (panelRect) sidebar.getBoundingClientRect = () => panelRect;
    const showToolbarFolderMenu = jest.fn();
    window.naptureAPI.showToolbarFolderMenu = showToolbarFolderMenu;
    const folderBtn = document.querySelector('#bookmarks-container .bookmark-item[data-type="folder"]');
    folderBtn.getBoundingClientRect = () => folderRect;
    folderBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(showToolbarFolderMenu).toHaveBeenCalledTimes(1);
    return showToolbarFolderMenu.mock.calls[0][0];
  }

  it('opens the folder menu to the left of a right-side vertical panel', () => {
    const folderRect = { left: 820, right: 980, top: 110, bottom: 136, width: 160, height: 26 };
    const payload = openMenuFor('right', folderRect, {
      left: 800, right: 1000, top: 40, bottom: 700, width: 200, height: 660
    });

    expect(payload.placement).toBe('left');
    expect(payload.anchor).toEqual({ left: 820, right: 980, top: 110, bottom: 136 });
    expect(payload.x).toBeLessThan(folderRect.left);
    // The container stripes stay on the right edge of each row.
    expect(payload.containerSide).toBe('right');
  });

  it('opens the folder menu above a bottom horizontal panel', () => {
    const panelRect = { top: 620, bottom: 700, left: 0, right: 1000, width: 1000, height: 80 };
    const folderRect = { left: 140, right: 300, top: 634, bottom: 660, width: 160, height: 26 };
    const payload = openMenuFor('bottom', folderRect, panelRect);

    expect(payload.placement).toBe('above');
    expect(payload.anchor).toEqual({ top: 620, bottom: 700, left: 0, right: 1000 });
    expect(payload.x).toBe(140);
    expect(payload.y).toBe(620);
    expect(payload.containerSide).toBe('left');
  });

  it('keeps opening a folder menu to the right of a left-side vertical panel', () => {
    const folderRect = { left: 20, right: 180, top: 110, bottom: 136, width: 160, height: 26 };
    const payload = openMenuFor('left', folderRect, null);

    expect(payload.placement).toBeUndefined();
    expect(payload.x).toBe(184);
    expect(payload.containerSide).toBe('left');
  });
});
