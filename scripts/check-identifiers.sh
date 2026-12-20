#!/usr/bin/env bash
# Fails when a file in the repository holds an environment identifier (account ID, CloudFront
# address, VPC resource ID, Cognito pool or domain). Real values belong in infra/env.local.sh.
#
#   scripts/check-identifiers.sh [DIR]     DIR defaults to the repository root
#
# Works without git: files are found with find. Prints "file:line: pattern-name" for each hit
# and exits 1; exits 0 when clean, 2 when a file could not be read.
set -u

root=${1:-$(cd "$(dirname "$0")/.." && pwd)}
[ -d "$root" ] || { echo "usage: $0 [DIR]" >&2; exit 2; }

# name<TAB>extended regex
patterns=$(cat <<'EOF'
aws-account-id	(^|[^0-9])[0-9]{12}([^0-9]|$)
cloudfront-domain	(^|[^a-z0-9])[a-z0-9]{13,14}\.cloudfront\.net
security-group-id	(^|[^A-Za-z0-9])sg-[0-9a-f]{8,17}([^0-9a-f]|$)
subnet-id	(^|[^A-Za-z0-9])subnet-[0-9a-f]{8,17}([^0-9a-f]|$)
vpc-id	(^|[^A-Za-z0-9])vpc-[0-9a-f]{8,17}([^0-9a-f]|$)
cognito-pool-id	[a-z]{2}-[a-z]+-[0-9]_[A-Za-z0-9]{9}([^A-Za-z0-9]|$)
cognito-domain	[a-z0-9-]+\.auth\.[a-z0-9-]+\.amazoncognito\.com
EOF
)

# Documentation example values that are safe to keep in docs and tests.
allow='111122223333|123456789012|d111111abcdef8\.cloudfront\.net|(sg|subnet|vpc)-0123456789abcdef0|ap-northeast-2_AbCdEfGhI|x\.auth\.ap-northeast-2\.amazoncognito\.com'

# Directories and files that are not searched. Fonts and images are skipped because their
# bytes look like digit runs; the lock file is skipped because of its integrity hashes.
# fixtures/dev-data is made by scripts/make-dev-data.mjs from files that are searched, and is git-ignored.
list_files() {
  find "$root" \
    \( -type d \( -name node_modules -o -name dist -o -name .local-data -o -name playwright-report \
       -o -name test-results -o -name .git -o -name .superpowers -o -path "$root/fixtures/dev-data" \) -prune \) -o \
    \( -type f ! -path "$root/infra/env.local.sh" ! -name package-lock.json \
       ! -name '*.woff2' ! -name '*.png' ! -name '*.ico' -print0 \)
}

# A gzip file is searched after decompression, so a recorded response cannot hide an identifier.
read_file() {
  case "$1" in
    *.gz) gzip -dc -- "$1" ;;
    *) cat -- "$1" ;;
  esac
}

scratch=$(mktemp)
trap 'rm -f "$scratch"' EXIT

hits=0
errors=0
while IFS= read -r -d '' file; do
  rel=${file#"$root"/}
  read_file "$file" 2>/dev/null | LC_ALL=C tr -d '\000' | LC_ALL=C sed -E "s/($allow)/EXAMPLE-VALUE/g" > "$scratch"
  if [ "${PIPESTATUS[0]}" != 0 ]; then
    echo "check-identifiers: cannot read $rel" >&2
    errors=$((errors + 1))
    continue
  fi
  while IFS=$'\t' read -r name regex; do
    [ -n "$name" ] || continue
    found=$(LC_ALL=C grep -n -a -E -e "$regex" "$scratch" | cut -d: -f1)
    for line in $found; do
      echo "$rel:$line: $name"
      hits=$((hits + 1))
    done
  done <<< "$patterns"
done < <(list_files)

if [ "$hits" -gt 0 ]; then
  echo "check-identifiers: $hits hit(s). Move real values to infra/env.local.sh." >&2
  exit 1
fi
if [ "$errors" -gt 0 ]; then
  echo "check-identifiers: $errors file(s) could not be read, so the check is not complete." >&2
  exit 2
fi
exit 0
