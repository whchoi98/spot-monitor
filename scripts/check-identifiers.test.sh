#!/usr/bin/env bash
# Tests for scripts/check-identifiers.sh. Every value is fake and is assembled at run time,
# so this file itself stays clean when the check runs over the repository.
set -u

here=$(cd "$(dirname "$0")" && pwd)
check="$here/check-identifiers.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0

report() {
  if [ "$1" = ok ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "FAIL: $2" >&2
    [ -n "${3:-}" ] && echo "  output: $3" >&2
  fi
}

# expect_hit TEXT PATTERN_NAME [FILE_NAME]
expect_hit() {
  local d out rc
  d=$(mktemp -d -p "$tmp")
  printf '%s\n' "$1" > "$d/${3:-sample.txt}"
  out=$(bash "$check" "$d" 2>&1); rc=$?
  if [ "$rc" -eq 1 ] && grep -q ": $2\$" <<< "$out"; then
    report ok
  else
    report fail "expected a $2 hit (exit 1), got exit $rc" "$out"
  fi
}

# expect_clean TEXT
expect_clean() {
  local d out rc
  d=$(mktemp -d -p "$tmp")
  printf '%s\n' "$1" > "$d/sample.txt"
  out=$(bash "$check" "$d" 2>&1); rc=$?
  if [ "$rc" -eq 0 ]; then report ok; else report fail "expected clean: $1" "$out"; fi
}

# expect_clean_path RELATIVE_PATH TEXT
expect_clean_path() {
  local d out rc
  d=$(mktemp -d -p "$tmp")
  mkdir -p "$d/$(dirname "$1")"
  printf '%s\n' "$2" > "$d/$1"
  out=$(bash "$check" "$d" 2>&1); rc=$?
  if [ "$rc" -eq 0 ]; then report ok; else report fail "expected $1 to be skipped" "$out"; fi
}

# expect_hit_gz TEXT PATTERN_NAME: a gzip file is searched after decompression
expect_hit_gz() {
  local d out rc
  d=$(mktemp -d -p "$tmp")
  printf '%s\n' "$1" | gzip -c > "$d/sample.json.gz"
  out=$(bash "$check" "$d" 2>&1); rc=$?
  if [ "$rc" -eq 1 ] && grep -q ": $2\$" <<< "$out"; then
    report ok
  else
    report fail "expected a $2 hit inside a gzip file, got exit $rc" "$out"
  fi
}

acct="2109""87654321"
hex="0a1b2c3d4e5f6a7b""8"
cf="d2k4m6p8r0t1v""3"
pool="XyZaBcDe""F"

expect_hit  "arn:aws:iam::${acct}:role/x"                              aws-account-id
expect_hit  "${cf}.cloudfront.net"                                     cloudfront-domain
expect_hit  "sg-${hex}"                                                security-group-id
expect_hit  "subnet-${hex}"                                            subnet-id
expect_hit  "vpc-${hex}"                                               vpc-id
expect_hit  "ap-northeast-2_${pool}"                                   cognito-pool-id
expect_hit  "https://demo-app.auth.ap-northeast-2.amazon""cognito.com" cognito-domain
expect_clean 'apne2-az1 us-east-1a g6e.4xlarge 2026-12-19'             # AZ and type names are not identifiers
expect_clean_path infra/env.local.sh "sg-${hex}"                       # git-ignored file is not searched
expect_clean_path fixtures/dev-data/table.json "{\"p\":0.${acct}}"     # generated local data (a long decimal can look like an account ID)
expect_clean "arn:aws:iam::1234""56789012:role/x sg-01234""56789abcdef0" # documentation example values are allowed
expect_hit_gz "{\"sg\":\"sg-${hex}\"}"                                 security-group-id

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
