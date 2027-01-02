#!/usr/bin/env bash
# Uploads the release's Linux packages to the APT, DNF or Pacman repository.
#
#   APT_UPLOAD_TOKEN=... bash scripts/publish/upload-repo-package.sh apt
#   DNF_UPLOAD_TOKEN=... bash scripts/publish/upload-repo-package.sh dnf
#   PACMAN_UPLOAD_TOKEN=... bash scripts/publish/upload-repo-package.sh pacman
#
# Each package is split into 25 MB chunks and sent to the publisher. The
# publisher verifies the package, signs it and the repository metadata, and
# updates the stable or beta channel from scripts/publish/state.json.

set -euo pipefail
source "$(dirname -- "$0")/lib.sh"

TARGET="${1:-}"
case "$TARGET" in
  apt|dnf|pacman) ;;
  *) die "usage: upload-repo-package.sh apt|dnf|pacman" ;;
esac

load_release
if [ "$TARGET" = "apt" ]; then
  TOKEN_VAR="APT_UPLOAD_TOKEN"
  REPO_URL="${APT_REPO_URL:-https://apt.napture.xyz}"
  PACKAGE_PATTERN="napture-$VERSION-*linux*.deb"
elif [ "$TARGET" = "dnf" ]; then
  TOKEN_VAR="DNF_UPLOAD_TOKEN"
  REPO_URL="${DNF_REPO_URL:-https://dnf.napture.xyz}"
  PACKAGE_PATTERN="napture-$VERSION-*linux*.rpm"
else
  TOKEN_VAR="PACMAN_UPLOAD_TOKEN"
  REPO_URL="${PACMAN_REPO_URL:-https://pacman.napture.xyz}"
  PACKAGE_PATTERN="napture-$VERSION-*linux*.pkg.tar.zst"
fi

TOKEN="${!TOKEN_VAR:-}"
[ -n "$TOKEN" ] || die "$TOKEN_VAR is not set. Add the $TARGET repository upload token as a repository secret."
require_cmd curl "Install curl first."
require_cmd split "Install coreutils first."
if [ "$TARGET" = "apt" ]; then
  require_cmd dpkg-deb "dpkg-deb is needed to read .deb package metadata."
elif [ "$TARGET" = "dnf" ]; then
  require_cmd rpm "rpm is needed to read .rpm package metadata."
else
  require_cmd tar "tar is needed to read .pkg.tar.zst metadata."
  require_cmd zstd "zstd is needed to decompress .pkg.tar.zst metadata."
fi

shopt -s nullglob
files=("$REPO_ROOT"/dist/$PACKAGE_PATTERN)
shopt -u nullglob
((${#files[@]} > 0)) || die "no $TARGET packages in dist/ for $VERSION"

tmp=""
cleanup() {
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
}
trap cleanup EXIT

for file in "${files[@]}"; do
  [ -f "$file" ] || continue
  package="$(basename "$file")"
  if [ "$TARGET" = "apt" ]; then
    arch="$(dpkg-deb -f "$file" Architecture)"
    case "$arch" in
      amd64|arm64) ;;
      *) die "unsupported APT architecture '$arch' in $package" ;;
    esac
  elif [ "$TARGET" = "dnf" ]; then
    arch="$(rpm -qp --qf '%{ARCH}' "$file")"
    case "$arch" in
      x86_64|aarch64) ;;
      *) die "unsupported DNF architecture '$arch' in $package" ;;
    esac
  else
    arch="$(tar --zstd -xOf "$file" .PKGINFO 2>/dev/null \
      | awk -F= '$1 ~ /^[ \t]*arch[ \t]*$/ { gsub(/^[ \t]+|[ \t]+$/, "", $2); print $2; exit }')"
    case "$arch" in
      x86_64|aarch64) ;;
      *) die "unsupported Pacman architecture '$arch' in $package" ;;
    esac
    if ! tar --zstd -xOf "$file" .PKGINFO 2>/dev/null | grep -q '^[[:space:]]*pkgname[[:space:]]*=[[:space:]]*napture[[:space:]]*$'; then
      die "$package is not a napture package"
    fi
  fi

  tmp="$(mktemp -d "${TMPDIR:-/tmp}/napture-upload-XXXXXX")"
  split -b 25M -d -a 3 "$file" "$tmp/part-"
  mapfile -t parts < <(find "$tmp" -maxdepth 1 -type f -name 'part-*' | sort)
  total="${#parts[@]}"
  [ "$total" -gt 0 ] || die "could not split $package"

  upload_id="$(printf '%s-%s-%s' "$TARGET" "${GITHUB_RUN_ID:-local}" "$RANDOM$RANDOM" | tr -c 'A-Za-z0-9_-' '-' | cut -c1-64)"
  response_file="$tmp/response.json"
  index=0
  for part in "${parts[@]}"; do
    if [ "$index" -eq "$((total - 1))" ]; then expected=200; else expected=202; fi
    status="$(curl --http1.1 -sS --retry 5 --retry-all-errors --retry-delay 2 \
      --retry-max-time 900 --max-time 600 -o "$response_file" -w '%{http_code}' -X POST \
      "$REPO_URL/_publish?channel=$CHANNEL&arch=$arch" \
      -H "Authorization: Bearer $TOKEN" \
      -H "X-Upload-Id: $upload_id" \
      -H "X-Package-Name: $package" \
      -H "X-Chunk-Index: $index" \
      -H "X-Chunk-Total: $total" \
      --data-binary "@$part")" || die "upload request failed for $package"
    if [ "$status" != "$expected" ]; then
      body="$(cat "$response_file" 2>/dev/null || true)"
      die "upload of $package failed (HTTP $status, expected $expected): $body"
    fi
    index=$((index + 1))
  done

  rm -rf "$tmp"
  tmp=""
  step "Published $package to $TARGET ($CHANNEL/$arch)"
done
