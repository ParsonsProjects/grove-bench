import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseFilesProblem } from './check-release-files.mjs';

const VERSION = '0.0.0-alpha.9';
const INSTALLER = `Grove-Bench-Setup-${VERSION}.exe`;

let dir;

/** latest.yml as electron-builder writes it. */
function latest({ version = VERSION, file = INSTALLER, content = 'installer' } = {}) {
  const sha512 = createHash('sha512').update(content).digest('base64');
  return `version: ${version}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: 9\npath: ${file}\nsha512: ${sha512}\nreleaseDate: '2026-12-29T05:40:00.000Z'\n`;
}

const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-release-files-'));
  write(INSTALLER, 'installer');
  write(`${INSTALLER}.blockmap`, 'map');
  write('latest.yml', latest());
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('releaseFilesProblem', () => {
  it('passes the files of one build', () => {
    expect(releaseFilesProblem(dir, VERSION)).toBeNull();
    write('latest.yml', latest().replace(`version: ${VERSION}`, `version: '${VERSION}'`).replace(/\n/g, '\r\n'));
    expect(releaseFilesProblem(dir, VERSION)).toBeNull();
  });

  it('stops a release without latest.yml, the installer or its blockmap', () => {
    for (const file of [`${INSTALLER}.blockmap`, INSTALLER, 'latest.yml']) {
      fs.rmSync(path.join(dir, file));
      expect(releaseFilesProblem(dir, VERSION), file).toContain(`${file} is missing`);
    }
  });

  it('stops a latest.yml for another version, file or build', () => {
    expect(releaseFilesProblem(dir, '0.0.0-alpha.10')).toBe('latest.yml is for version 0.0.0-alpha.9, not 0.0.0-alpha.10.');
    write('latest.yml', latest({ file: 'Grove-Bench-Setup-0.0.0-alpha.8.exe' }));
    expect(releaseFilesProblem(dir, VERSION)).toBe(`latest.yml names Grove-Bench-Setup-0.0.0-alpha.8.exe, not ${INSTALLER}.`);
    write('latest.yml', latest({ content: 'another build' }));
    expect(releaseFilesProblem(dir, VERSION)).toBe(`The checksum in latest.yml isn't that of ${INSTALLER}.`);
    write('latest.yml', 'releaseDate: x\n');
    expect(releaseFilesProblem(dir, VERSION)).toBe('latest.yml is for version undefined, not 0.0.0-alpha.9.');
  });

  it('expects the installer name electron-builder.yml gives it', () => {
    const config = fs.readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
    expect(config).toContain('artifactName: Grove-Bench-Setup-${version}.${ext}');
  });
});
