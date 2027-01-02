#!/bin/sh
# Add the official Napture APT repository and signing key so APT updates
# Napture. The package version selects the stable or beta suite.
set -e

case "$1" in
  configure) ;;
  *) exit 0 ;;
esac

resources="/opt/Napture/resources"

# Do not write an APT source for a keyring that is not there or with tools that
# cannot finish the setup. curl and gpg are checked as well: the repository
# instructions and key rotation need them, and a fresh image may not ship curl.
missing=""
for tool in curl gpg dpkg-query awk head install mkdir cat chmod; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing="$missing
- $tool"
  fi
done
if [ ! -d /usr/share/keyrings ]; then
  missing="$missing
- /usr/share/keyrings"
fi
if [ ! -f "$resources/repo-apt/napture-archive-keyring.gpg" ]; then
  missing="$missing
- $resources/repo-apt/napture-archive-keyring.gpg"
fi
if [ -n "$missing" ]; then
  message="Napture cannot start because these dependencies are missing:$missing

Install them with:
  sudo apt install -y curl gnupg

The Napture APT repository was not added."
  printf '%s\n' "$message" >&2
  if command -v logger >/dev/null 2>&1; then
    logger -t napture "Skipped APT repository setup: missing dependencies:$missing" 2>/dev/null || true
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

version="$(dpkg-query -W napture 2>/dev/null | awk '{print $2}' | head -n 1 || true)"
channel="stable"
case "$version" in
  *beta*) channel="beta" ;;
esac

install -D -m 0644 "$resources/repo-apt/napture-archive-keyring.gpg" /usr/share/keyrings/napture-archive-keyring.gpg
mkdir -p /etc/apt/sources.list.d
cat > /etc/apt/sources.list.d/napture.list <<EOF
deb [signed-by=/usr/share/keyrings/napture-archive-keyring.gpg] https://apt.napture.xyz/repo $channel main
EOF
chmod 0644 /etc/apt/sources.list.d/napture.list

mkdir -p /var/lib/napture
printf '%s\n' apt > /var/lib/napture/package-manager
chmod 0644 /var/lib/napture/package-manager
