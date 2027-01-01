#!/bin/sh
# Remove the pacman repository files that the Napture package added.
# Browser data in the user's home folder is kept when pacman removes Napture.
set -e

# fpm wraps this body in post_remove, which pacman runs on remove and upgrade.
# Only clean up on a real removal, not when no packaged files remain for an
# upgrade. pacman passes the new package version to post_upgrade, so use the
# package marker only when the binary is really gone.
if [ -x /opt/Napture/napture ] || [ -d /opt/Napture/resources/repo-pacman ]; then
  exit 0
fi

if [ -f /etc/pacman.conf ]; then
  tmp="$(mktemp)"
  awk '
    $0 == "# BEGIN NAPTURE REPOSITORY" { skip = 1; next }
    $0 == "# END NAPTURE REPOSITORY" { skip = 0; next }
    !skip { print }
  ' /etc/pacman.conf > "$tmp" && mv "$tmp" /etc/pacman.conf || rm -f "$tmp"
fi
rm -f /etc/pacman.d/napture.gpg
rm -f /var/lib/napture/package-manager
rmdir /var/lib/napture 2>/dev/null || true
echo "Napture removed. Your browser profile data in ~/.config/Napture was kept."

exit 0
