#!/bin/sh
# Remove the APT repository files that the Napture package added.
# Browser data in the user's home folder is kept when apt removes Napture.
set -e

case "$1" in
  remove|purge)
    rm -f /etc/apt/sources.list.d/napture.list
    rm -f /usr/share/keyrings/napture-archive-keyring.gpg
    rm -f /var/lib/napture/package-manager
    rmdir /var/lib/napture 2>/dev/null || true
    echo "Napture removed. Your browser profile data in ~/.config/Napture was kept."
    ;;
esac

exit 0
