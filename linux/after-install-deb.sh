#!/bin/sh
# Add the official Napture APT repository and signing key so APT updates
# Napture. The package version selects the stable or beta suite.
set -e

case "$1" in
  configure) ;;
  *) exit 0 ;;
esac

resources="/opt/Napture/resources"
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
