#!/usr/bin/env bash
# Rebuilds the web fonts from the @fontsource packages (dev dependencies of packages/web).
#   text-*.woff2  Pretendard, the body font: Latin and the 2,350 Hangul syllables of KS X 1001
#                 (the full file with every syllable is about 770 KB a weight)
#   mono-*.woff2  JetBrains Mono, for figures, type names and times: digits and Latin only
# styles/fonts.test.ts reads the two range lists below and checks that every character of the UI
# strings is in the body font.
# Usage: scripts/build-fonts.sh        (after `npm install`; needs uv and python3)
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/packages/web/src/assets/fonts"
text_src="$root/node_modules/@fontsource/pretendard/files"
mono_src="$root/node_modules/@fontsource/jetbrains-mono/files"

text_ranges='U+0020-007E,U+00A0-00FF,U+2010-2015,U+2018-201D,U+2022,U+2026,U+2030,U+2032-2033,U+203B,U+20A9,U+2190-2193,U+2212,U+3131-318E'
mono_ranges='U+0020-007E,U+00A0,U+00B0,U+00D7,U+2013,U+2026,U+2212'

hangul="$(mktemp)"
trap 'rm -f "$hangul"' EXIT
python3 -c "import sys; sys.stdout.write(''.join(bytes([row, cell]).decode('euc-kr') for row in range(0xB0, 0xC9) for cell in range(0xA1, 0xFF)))" > "$hangul"

subset() { # <source> <output> <unicodes> [file with more characters]
  [[ -f "$1" ]] || { echo "no source font: $1 (run npm install)" >&2; exit 1; }
  uv run --quiet --with fonttools --with brotli pyftsubset "$1" \
    --unicodes="$3" ${4:+--text-file="$4"} --flavor=woff2 --layout-features='*' --output-file="$2"
}
subset "$text_src/pretendard-latin-400-normal.woff2" "$out/text-regular.woff2" "$text_ranges" "$hangul"
subset "$text_src/pretendard-latin-600-normal.woff2" "$out/text-semibold.woff2" "$text_ranges" "$hangul"
subset "$mono_src/jetbrains-mono-latin-400-normal.woff2" "$out/mono-regular.woff2" "$mono_ranges"
subset "$mono_src/jetbrains-mono-latin-600-normal.woff2" "$out/mono-semibold.woff2" "$mono_ranges"
ls -l "$out"/*.woff2
