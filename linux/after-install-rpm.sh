#!/bin/sh
# Add the official Napture DNF repository and signing key so DNF updates
# Napture. The package version selects the stable or beta channel.
set -e

resources="/opt/Napture/resources"

# Do not write a DNF repo for a key that is not there or with tools that cannot
# finish the setup. curl and gpg are checked as well: the repository
# instructions and key rotation need them.
missing=""
for tool in curl gpg rpm awk head install mkdir cat chmod; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing="$missing
- $tool"
  fi
done
if [ ! -d /etc/pki/rpm-gpg ]; then
  missing="$missing
- /etc/pki/rpm-gpg"
fi
if [ ! -f "$resources/repo-dnf/RPM-GPG-KEY-napture" ]; then
  missing="$missing
- $resources/repo-dnf/RPM-GPG-KEY-napture"
fi
if [ -n "$missing" ]; then
  message="Napture cannot start because these dependencies are missing:$missing

Install them with:
  sudo dnf install -y curl gnupg2

The Napture DNF repository was not added."
  printf '%s\n' "$message" >&2
  if command -v logger >/dev/null 2>&1; then
    logger -t napture "Skipped DNF repository setup: missing dependencies:$missing" 2>/dev/null || true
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

version="$(rpm -q --qf '%{VERSION}' napture 2>/dev/null | head -n 1 || true)"
channel="stable"
case "$version" in
  *beta*) channel="beta" ;;
esac

install -D -m 0644 "$resources/repo-dnf/RPM-GPG-KEY-napture" /etc/pki/rpm-gpg/RPM-GPG-KEY-napture
mkdir -p /etc/yum.repos.d
cat > /etc/yum.repos.d/napture.repo <<EOF
[napture]
name=Napture
baseurl=https://dnf.napture.xyz/repo/$channel/\$basearch/
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-napture
metadata_expire=1h
EOF
chmod 0644 /etc/yum.repos.d/napture.repo

mkdir -p /var/lib/napture
printf '%s\n' dnf > /var/lib/napture/package-manager
chmod 0644 /var/lib/napture/package-manager
