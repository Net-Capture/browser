#!/bin/sh
# Add the official Napture pacman repository and signing key so pacman updates
# Napture. This body is wrapped by fpm in post_install and reused as
# post_upgrade by linux/after-install-pacman.sh via electron-builder's fpm arg.
# The package version selects the stable or beta channel.
set -e

resources="/opt/Napture/resources"

# Do not change pacman.conf or the keyring with tools that are missing. curl and
# gpg are checked as well: the repository instructions and key rotation need
# them.
missing=""
for tool in curl gpg pacman pacman-key awk head install tr mktemp rm chmod cat; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing="$missing
- $tool"
  fi
done
if [ ! -d /etc/pacman.d ]; then
  missing="$missing
- /etc/pacman.d"
fi
if [ ! -f "$resources/repo-pacman/napture.gpg" ]; then
  missing="$missing
- $resources/repo-pacman/napture.gpg"
fi
if [ ! -f "$resources/repo-pacman/fingerprint" ]; then
  missing="$missing
- $resources/repo-pacman/fingerprint"
fi
if [ -n "$missing" ]; then
  message="Napture cannot start because these dependencies are missing:$missing

Install them with:
  sudo pacman -S --needed curl gnupg

The Napture pacman repository was not added."
  printf '%s\n' "$message" >&2
  if command -v logger >/dev/null 2>&1; then
    logger -t napture "Skipped pacman repository setup: missing dependencies:$missing" 2>/dev/null || true
  fi
  # Package post-install runs before Electron starts, so use the desktop's
  # native dialog helper when a display is available.
  if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    if command -v zenity >/dev/null 2>&1; then
      zenity --error --no-markup --title="Napture" --text="$message" >/dev/null 2>&1 || true
    elif command -v kdialog >/dev/null 2>&1; then
      kdialog --title "Napture" --error "$message" >/dev/null 2>&1 || true
    elif command -v xmessage >/dev/null 2>&1; then
      xmessage -center "$message" >/dev/null 2>&1 || true
    fi
  fi
  exit 0
fi

version="$(pacman -Q napture 2>/dev/null | awk '{print $2}' | head -n 1 || true)"
channel="stable"
case "$version" in
  *beta*) channel="beta" ;;
esac

install -D -m 0644 "$resources/repo-pacman/napture.gpg" /etc/pacman.d/napture.gpg
fingerprint="$(tr -d '[:space:]' < "$resources/repo-pacman/fingerprint")"
if [ -n "$fingerprint" ]; then
  pacman-key --add /etc/pacman.d/napture.gpg >/dev/null 2>&1 || true
  pacman-key --lsign-key "$fingerprint" >/dev/null 2>&1 || true
fi

# Add or refresh the marked [napture] block in pacman.conf.
conf="/etc/pacman.conf"
begin="# BEGIN NAPTURE REPOSITORY"
end="# END NAPTURE REPOSITORY"
tmp="$(mktemp)"
awk -v begin="$begin" -v end="$end" '
  $0 == begin { skip = 1; next }
  $0 == end { skip = 0; next }
  !skip { print }
' "$conf" > "$tmp" 2>/dev/null || true
{
  cat "$tmp"
  printf '%s\n' "$begin"
  printf '[napture]\n'
  printf 'SigLevel = Required DatabaseOptional\n'
  printf 'Server = https://pacman.napture.xyz/repo/%s/$arch\n' "$channel"
  printf '%s\n' "$end"
} > "$conf"
rm -f "$tmp"
chmod 0644 "$conf"

mkdir -p /var/lib/napture
printf '%s\n' pacman > /var/lib/napture/package-manager
chmod 0644 /var/lib/napture/package-manager
