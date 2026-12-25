#!/usr/bin/env node
// Two steps of a release that are easy to get wrong by hand. The whole procedure is in README.md.
//
//   node scripts/release.mjs version X.Y.Z   writes the version into every package.json, the lock
//                                            file and the badge of README.md
//   node scripts/release.mjs notes X.Y.Z     prints the entries of CHANGELOG.md for the GitHub
//                                            release, English first and then Korean
//
// `npm version --workspaces` cannot do the first one: the packages ask for each other by exact
// version, so npm looks for the old one in the public registry and stops halfway.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OWN = '@spot-monitor/';
const BADGE = /(\/badge\/Version-)[^-]+(-)/;

function assertVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) {
    throw new Error(`the version must have the form X.Y.Z, got: ${version ?? 'nothing'}`);
  }
}

/** The text of a package.json with the version set; everything else keeps its form. */
export function manifestWithVersion(text, version) {
  assertVersion(version);
  const line = /^( {2}"version": ")[^"]+(")/m;
  if (!line.test(text)) throw new Error('no version in this package.json');
  return text.replace(line, `$1${version}$2`).replace(/("@spot-monitor\/[a-z-]+": ")[^"]+(")/g, `$1${version}$2`);
}

/** The text of package-lock.json with the version set for the root and for packages/. */
export function lockWithVersion(text, version) {
  assertVersion(version);
  const lock = JSON.parse(text);
  lock.version = version;
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path !== '' && !path.startsWith('packages/')) continue;
    entry.version = version;
    for (const name of Object.keys(entry.dependencies ?? {})) {
      if (name.startsWith(OWN)) entry.dependencies[name] = version;
    }
  }
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** The two language halves of the changelog. */
function halves(changelog) {
  const [english, korean = ''] = changelog.split('<a id="korean"></a>');
  return { English: english, Korean: korean };
}

/** The entries of one version in one half: up to the next version, the links or the dividing line. */
function entriesOf(half, language, version) {
  const lines = half.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`## [${version}] - `));
  if (start < 0) throw new Error(`the ${language} half of CHANGELOG.md has no version ${version}`);
  const length = lines.slice(start + 1).findIndex((line) => /^(## |\[[^\]]+\]: |---$)/.test(line));
  const body = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n').trim();
  if (!body.includes('\n- ')) throw new Error(`the ${language} half of CHANGELOG.md has no entry for ${version}`);
  return body;
}

export function releaseNotes(changelog, version) {
  assertVersion(version);
  const { English, Korean } = halves(changelog);
  return `## English\n\n${entriesOf(English, 'English', version)}\n\n## 한국어\n\n${entriesOf(Korean, 'Korean', version)}\n`;
}

/** The files that do not carry the version of the root package.json. `read` takes a path from the root. */
export function versionProblems(read) {
  const { version } = JSON.parse(read('package.json'));
  const lockText = read('package-lock.json');
  const problems = [];
  const packages = Object.keys(JSON.parse(lockText).packages).filter((path) => path.startsWith('packages/'));
  for (const path of packages.map((dir) => `${dir}/package.json`)) {
    if (read(path) !== manifestWithVersion(read(path), version)) problems.push(`${path}: not ${version} throughout`);
  }
  if (lockText !== lockWithVersion(lockText, version)) problems.push(`package-lock.json: not ${version} throughout`);
  for (const [language, half] of Object.entries(halves(read('CHANGELOG.md')))) {
    const latest = /^## \[(\d[^\]]*)\]/m.exec(half)?.[1];
    if (latest !== version) problems.push(`CHANGELOG.md: the latest version of the ${language} half is ${latest}, not ${version}`);
  }
  if (!read('README.md').includes(`/badge/Version-${version}-`)) problems.push(`README.md: the badge does not show ${version}`);
  return problems;
}

function main([command, version]) {
  const at = (path) => new URL(`../${path}`, import.meta.url);
  const read = (path) => readFileSync(at(path), 'utf8');
  if (command === 'notes') {
    process.stdout.write(releaseNotes(read('CHANGELOG.md'), version));
    return;
  }
  if (command !== 'version') throw new Error('usage: node scripts/release.mjs <version|notes> X.Y.Z');
  const lockText = read('package-lock.json');
  const packages = Object.keys(JSON.parse(lockText).packages).filter((path) => path.startsWith('packages/'));
  // everything is worked out before the first file is written, so a mistake leaves no half-changed version
  const next = new Map([['package-lock.json', lockWithVersion(lockText, version)]]);
  for (const path of ['package.json', ...packages.map((dir) => `${dir}/package.json`)]) next.set(path, manifestWithVersion(read(path), version));
  const readme = read('README.md');
  if (!BADGE.test(readme)) throw new Error('README.md has no version badge');
  next.set('README.md', readme.replace(BADGE, `$1${version}$2`));
  for (const [path, text] of next) writeFileSync(at(path), text);
  console.log(`${version} written into ${next.size} files`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exit(1);
  }
}
