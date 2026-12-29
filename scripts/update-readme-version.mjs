#!/usr/bin/env node
// Pins the documented Clavis image version and the package version at release
// time. The release workflow runs this before tagging so README examples always
// reference a concrete image tag instead of `latest`.
//
// Usage: node update-readme-version.mjs <version> [--check]
//   <version>  Release tag ("v0.1.2") or bare semver ("0.1.2").
//   --check    Do not write; exit 1 if any file would change.
//
// Files updated:
//   README.md             ghcr.io/itsmunim/clavis:(latest|vX.Y.Z) -> ghcr.io/itsmunim/clavis:vX.Y.Z
//   docs/setup-journey.md same image-reference replacement
//   docs/index.html      same image-reference replacement
//   package.json          "version" field -> X.Y.Z
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..');

const args = process.argv.slice(2);
const check = args.includes('--check');
const versionArg = args.find((arg) => arg !== '--check');

if (!versionArg) {
  console.error('Usage: node scripts/update-readme-version.mjs <version> [--check]');
  process.exit(1);
}

const semver = versionArg.replace(/^v/i, '');
if (!/^\d+\.\d+\.\d+$/.test(semver)) {
  console.error(`Invalid semantic version: ${versionArg}`);
  process.exit(1);
}
const tag = `v${semver}`;

const imagePattern = /ghcr\.io\/itsmunim\/clavis:(latest|v\d+\.\d+\.\d+)/g;
const updates = [
  {
    file: 'README.md',
    update: (content) => content.replace(imagePattern, `ghcr.io/itsmunim/clavis:${tag}`),
  },
  {
    file: join('docs', 'setup-journey.md'),
    update: (content) => content.replace(imagePattern, `ghcr.io/itsmunim/clavis:${tag}`),
  },
  {
    file: join('docs', 'index.html'),
    update: (content) => content.replace(imagePattern, `ghcr.io/itsmunim/clavis:${tag}`),
  },
  {
    file: 'package.json',
    update: (content) => content.replace(/"version":\s*"[^"]*"/, `"version": "${semver}"`),
  },
];

let changed = false;
for (const { file, update } of updates) {
  const path = join(repoRoot, file);
  const before = readFileSync(path, 'utf8');
  const after = update(before);
  if (before === after) {
    console.log(`Up to date ${file}`);
    continue;
  }
  if (check) {
    console.error(`${file} is not pinned to ${tag}; run scripts/update-readme-version.mjs ${tag}`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(path, after);
  console.log(`Pinned ${file} to ${tag}`);
  changed = true;
}

if (!changed && !process.exitCode) {
  console.log(`All files pinned to ${tag}.`);
}
