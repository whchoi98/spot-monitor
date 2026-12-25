import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lockWithVersion, manifestWithVersion, releaseNotes, versionProblems } from './release.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

const MANIFEST = `{
  "name": "@spot-monitor/api",
  "version": "0.1.0",
  "files": ["dist", "src"],
  "scripts": { "build": "npm run build -w @spot-monitor/web" },
  "dependencies": {
    "@spot-monitor/shared": "0.1.0",
    "fastify": "0.1.0"
  }
}
`;

describe('manifestWithVersion', () => {
  it('sets the version and the packages of this repository, and nothing else', () => {
    expect(manifestWithVersion(MANIFEST, '1.0.0')).toBe(
      MANIFEST.replace('"version": "0.1.0"', '"version": "1.0.0"')
        .replace('"@spot-monitor/shared": "0.1.0"', '"@spot-monitor/shared": "1.0.0"'),
    );
  });

  it('refuses what is not X.Y.Z', () => {
    for (const bad of ['v1.0.0', '1.0', '1.0.0-beta.1', '01.0.0', '', undefined]) {
      expect(() => manifestWithVersion(MANIFEST, bad)).toThrow(/X\.Y\.Z/);
    }
  });

  it('refuses a file without a version', () => {
    expect(() => manifestWithVersion('{\n  "name": "x"\n}\n', '1.0.0')).toThrow(/no version/);
  });
});

describe('lockWithVersion', () => {
  const lock = JSON.stringify({
    name: 'spot-monitor',
    version: '0.1.0',
    packages: {
      '': { name: 'spot-monitor', version: '0.1.0' },
      'node_modules/@spot-monitor/api': { resolved: 'packages/api', link: true },
      'node_modules/other': { version: '0.1.0', dependencies: { x: '0.1.0' } },
      'packages/api': { name: '@spot-monitor/api', version: '0.1.0', dependencies: { '@spot-monitor/shared': '0.1.0', fastify: '0.1.0' } },
    },
  }, null, 2) + '\n';

  it('sets the root, the packages of this repository and the dependencies between them', () => {
    const next = JSON.parse(lockWithVersion(lock, '1.0.0'));
    expect(next.version).toBe('1.0.0');
    expect(next.packages[''].version).toBe('1.0.0');
    expect(next.packages['packages/api'].version).toBe('1.0.0');
    expect(next.packages['packages/api'].dependencies).toEqual({ '@spot-monitor/shared': '1.0.0', fastify: '0.1.0' });
  });

  it('leaves the packages of others and the links alone', () => {
    const next = JSON.parse(lockWithVersion(lock, '1.0.0'));
    expect(next.packages['node_modules/other']).toEqual({ version: '0.1.0', dependencies: { x: '0.1.0' } });
    expect(next.packages['node_modules/@spot-monitor/api']).toEqual({ resolved: 'packages/api', link: true });
  });
});

const CHANGELOG = `# Changelog

<a id="english"></a>

# English

## [Unreleased]

### Added
- Not yet

## [1.1.0] - 2027-01-02

### Added
- Add a thing

### Fixed
- Fix a thing

## [1.0.0] - 2026-12-25

### Added
- Add the site

[Unreleased]: https://example.com/compare/v1.1.0...HEAD
[1.1.0]: https://example.com/compare/v1.0.0...v1.1.0

---

<a id="korean"></a>

# 한국어

## [Unreleased]

## [1.1.0] - 2027-01-02

### Added
- 기능 추가

### Fixed
- 오류 수정

## [1.0.0] - 2026-12-25

### Added
- 사이트 추가

[Unreleased]: https://example.com/compare/v1.1.0...HEAD
`;

describe('releaseNotes', () => {
  it('gives the entries of one version, English first and then Korean', () => {
    expect(releaseNotes(CHANGELOG, '1.1.0')).toBe(`## English

### Added
- Add a thing

### Fixed
- Fix a thing

## 한국어

### Added
- 기능 추가

### Fixed
- 오류 수정
`);
  });

  it('stops before the links and the line between the languages', () => {
    const notes = releaseNotes(CHANGELOG, '1.0.0');
    expect(notes).toBe('## English\n\n### Added\n- Add the site\n\n## 한국어\n\n### Added\n- 사이트 추가\n');
  });

  it('refuses a version that one language does not have, or that has no entry', () => {
    expect(() => releaseNotes(CHANGELOG, '2.0.0')).toThrow(/English.*2\.0\.0/);
    expect(() => releaseNotes(CHANGELOG.replace(/(한국어[\s\S]*)## \[1\.1\.0\]/, '$1## [1.0.9]'), '1.1.0')).toThrow(/Korean.*1\.1\.0/);
    expect(() => releaseNotes(CHANGELOG.replace('### Added\n- 사이트 추가\n', ''), '1.0.0')).toThrow(/Korean.*1\.0\.0/);
  });
});

describe('the version of this repository', () => {
  it('is the same in every package file, the lock file, the changelog and the README', () => {
    expect(versionProblems((path) => read(path))).toEqual([]);
  });

  it('reports a file that was left behind', () => {
    const behind = (path) => (path === 'packages/api/package.json' ? read(path).replace(/"@spot-monitor\/shared": "[^"]+"/, '"@spot-monitor/shared": "0.0.1"') : read(path));
    expect(versionProblems(behind)).toEqual([expect.stringContaining('packages/api/package.json')]);
  });
});
