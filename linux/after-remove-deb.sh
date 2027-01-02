#!/bin/sh
# Remove the APT repository files that the Napture package added.
# Browser data in the user's home folder is kept when apt removes Napture.
set -e

case "$1" in
  remove|purge)
    # Unload and remove the AppArmor profile installed for the sandbox.
    if [ -f /etc/apparmor.d/napture ]; then
      if command -v apparmor_status >/dev/null 2>&1 && apparmor_status --enabled >/dev/null 2>&1; then
        if ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; } && command -v apparmor_parser >/dev/null 2>&1; then
          apparmor_parser --remove /etc/apparmor.d/napture || true
        fi
      fi
      rm -f /etc/apparmor.d/napture
    fi
    rm -f /etc/apt/sources.list.d/napture.list
    rm -f /usr/share/keyrings/napture-archive-keyring.gpg
    rm -f /var/lib/napture/package-manager
    rmdir /var/lib/napture 2>/dev/null || true
    echo "Napture removed. Your browser profile data in ~/.config/Napture was kept."
    ;;
esac

exit 0
