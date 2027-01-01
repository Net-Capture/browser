#!/bin/sh
# Add the official Napture DNF repository and signing key so DNF updates
# Napture. The package version selects the stable or beta channel.
set -e

resources="/opt/Napture/resources"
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
