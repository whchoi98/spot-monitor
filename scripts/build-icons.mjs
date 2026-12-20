// Builds the PNG icons of the web app manifest from packages/web/src/assets/icon.svg.
// Run it after the SVG changes: node scripts/build-icons.mjs
// The three PNG files are part of the source tree; swConfig.test.ts checks their sizes.
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const SOURCE = fileURLToPath(new URL('../packages/web/src/assets/icon.svg', import.meta.url));
const OUT = fileURLToPath(new URL('../packages/web/public/icons/', import.meta.url));
/** The square behind the mark. A maskable icon is cut to a circle or a rounded square, so it is filled to its edges with this. */
const BACKGROUND = '#11151D';
/** A maskable icon keeps its mark inside the middle 80%; the whole icon is drawn smaller than that. */
const MASKABLE_SCALE = 0.72;

const svg = await readFile(SOURCE);
if (!svg.toString('utf8').includes(`fill="${BACKGROUND}"`)) {
  throw new Error(`icon.svg no longer uses ${BACKGROUND} as its background: change BACKGROUND in this script to match`);
}
await mkdir(OUT, { recursive: true });

const render = (size) => sharp(svg, { density: 300 }).resize(size, size).png({ compressionLevel: 9 });

await render(192).toFile(`${OUT}icon-192.png`);
await render(512).toFile(`${OUT}icon-512.png`);

const inner = Math.round(512 * MASKABLE_SCALE);
await sharp({ create: { width: 512, height: 512, channels: 4, background: BACKGROUND } })
  .composite([{ input: await render(inner).toBuffer(), gravity: 'centre' }])
  .png({ compressionLevel: 9 })
  .toFile(`${OUT}icon-maskable-512.png`);

console.log(`icons written to ${OUT}`);
