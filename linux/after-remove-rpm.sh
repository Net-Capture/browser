#!/bin/sh
# Remove the DNF repository files that the Napture package added.
# Browser data in the user's home folder is kept when dnf removes Napture.
set -e

if [ "$1" = "0" ]; then
  rm -f /etc/yum.repos.d/napture.repo
  rm -f /etc/pki/rpm-gpg/RPM-GPG-KEY-napture
  rm -f /var/lib/napture/package-manager
  rmdir /var/lib/napture 2>/dev/null || true
  echo "Napture removed. Your browser profile data in ~/.config/Napture was kept."
fi

exit 0
