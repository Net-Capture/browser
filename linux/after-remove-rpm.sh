#!/bin/sh
# Remove the DNF repository files that the Napture package added.
set -e

if [ "$1" = "0" ]; then
  rm -f /etc/yum.repos.d/napture.repo
  rm -f /etc/pki/rpm-gpg/RPM-GPG-KEY-napture
  rm -f /var/lib/napture/package-manager
  rmdir /var/lib/napture 2>/dev/null || true
fi

exit 0
