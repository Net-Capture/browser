// Linux package-manager detection for APT, DNF and pacman installs.
//
// The .deb, .rpm and Arch packages add their repository and write a marker
// file in post-install. The in-app updater checks that marker so package-manager
// installs stay on APT, DNF or pacman, while tarballs and AppImages keep the
// in-app updater.
const fs = require('fs');
const childProcess = require('child_process');

const PACKAGE_MANAGER_MARKER_PATH = '/var/lib/napture/package-manager';
const APT_UPDATES_MESSAGE = 'Napture updates come from APT.';
const DNF_UPDATES_MESSAGE = 'Napture updates come from DNF.';
const PACMAN_UPDATES_MESSAGE = 'Napture updates come from pacman.';

function normalizePackageManager(value) {
  const manager = String(value == null ? '' : value).trim().toLowerCase();
  return manager === 'apt' || manager === 'dnf' || manager === 'pacman' ? manager : null;
}

function packageManagerForInstallKind(kind) {
  if (kind === 'deb') return 'apt';
  if (kind === 'rpm') return 'dnf';
  if (kind === 'pacman') return 'pacman';
  return null;
}

function updateMessageForManager(manager) {
  if (manager === 'apt') return APT_UPDATES_MESSAGE;
  if (manager === 'dnf') return DNF_UPDATES_MESSAGE;
  if (manager === 'pacman') return PACMAN_UPDATES_MESSAGE;
  return null;
}

function detectPackageManagerMarker(options = {}) {
  const markerPath = options.markerPath || PACKAGE_MANAGER_MARKER_PATH;
  const fsImpl = options.fs || fs;
  try {
    if (!fsImpl.existsSync(markerPath)) return null;
    return normalizePackageManager(fsImpl.readFileSync(markerPath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function detectLinuxPackageOwner(options = {}) {
  const execPath = options.execPath || process.execPath;
  const execFileSync = options.execFileSync || childProcess.execFileSync;
  const owners = [
    { kind: 'rpm', cmd: 'rpm', args: ['-qf', execPath] },
    { kind: 'deb', cmd: 'dpkg-query', args: ['-S', execPath] },
    { kind: 'pacman', cmd: 'pacman', args: ['-Qo', execPath] }
  ];
  for (const owner of owners) {
    try {
      execFileSync(owner.cmd, owner.args, { stdio: 'ignore', timeout: 3000 });
      return owner.kind;
    } catch (e) {
      // ENOENT (manager not installed) or non-zero (file not owned by it).
    }
  }
  return null;
}

// Package manager for an installed copy from the post-install marker. Used by
// the settings page route before the updater registers its IPC handlers.
function detectManagedPackageManager(options = {}) {
  if (options.platform && options.platform !== 'linux') return null;
  if (options.isPackaged === false) return null;
  return detectPackageManagerMarker(options);
}

module.exports = {
  PACKAGE_MANAGER_MARKER_PATH,
  APT_UPDATES_MESSAGE,
  DNF_UPDATES_MESSAGE,
  PACMAN_UPDATES_MESSAGE,
  normalizePackageManager,
  packageManagerForInstallKind,
  updateMessageForManager,
  detectPackageManagerMarker,
  detectLinuxPackageOwner,
  detectManagedPackageManager
};
