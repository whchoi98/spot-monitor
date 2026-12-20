// Checks the built web app (packages/web/dist) for what makes it installable and usable offline.
// `npm run build` runs it after the build; it exits with 1 and one line per problem.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = process.argv[2] ?? fileURLToPath(new URL('../packages/web/dist', import.meta.url));
const problems = [];
const read = (name) => (existsSync(join(dist, name)) ? readFileSync(join(dist, name), 'utf8') : null);

const REQUIRED = ['index.html', 'sw.js', 'manifest.webmanifest', 'boot.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
for (const name of REQUIRED) if (!existsSync(join(dist, name))) problems.push(`missing file: ${name}`);

const html = read('index.html');
if (html != null) {
  if (!/<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/.test(html)) problems.push('index.html has no link to /manifest.webmanifest');
  // the content security policy allows scripts from files only
  if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) problems.push('index.html has an inline script');
}

const manifestText = read('manifest.webmanifest');
if (manifestText != null) {
  const manifest = JSON.parse(manifestText);
  if (manifest.display !== 'standalone') problems.push(`manifest display is ${manifest.display}, not standalone`);
  for (const icon of manifest.icons ?? []) {
    if (!existsSync(join(dist, icon.src))) problems.push(`manifest icon is not in the build: ${icon.src}`);
  }
  if ((manifest.icons ?? []).length < 3) problems.push('manifest has fewer than three icons');
}

const sw = read('sw.js');
if (sw != null) {
  // files the app cannot start without have to be stored on install
  for (const name of ['index.html', 'boot.js', 'manifest.webmanifest', 'icons/icon-192.png']) {
    if (!sw.includes(`"${name}"`)) problems.push(`sw.js does not precache ${name}`);
  }
  if (!/assets\/index-[\w-]+\.js/.test(sw)) problems.push('sw.js does not precache the app script');
  if (!/assets\/[\w-]+\.woff2/.test(sw)) problems.push('sw.js does not precache the fonts');
  if (!sw.includes('sm-data')) problems.push('sw.js has no sm-data cache rule');
  if (!sw.includes('StaleWhileRevalidate')) problems.push('sw.js has no stale-while-revalidate rule');
  if (!sw.includes('statuses:[200]') && !sw.includes('statuses: [200]')) problems.push('sw.js does not limit cached answers to status 200');
  if (!sw.includes('NavigationRoute')) problems.push('sw.js has no navigation fallback');
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-web-dist: ${problem}`);
  process.exit(1);
}
console.log(`check-web-dist: ${dist} has the manifest, the service worker, the icons and the precache list`);
