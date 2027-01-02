/**
 * Last check before the Release workflow publishes: the built files are what
 * installed copies need to update. They read latest.yml from the release, then
 * download the installer it names and compare its checksum, so a release with
 * no latest.yml, or one for another build, would stop every update.
 *
 * Runs in the job that holds the write token, so it only uses Node built-ins
 * and needs no install.
 *
 * Usage: node scripts/check-release-files.mjs <folder> <version>
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A value in the flat YAML electron-builder writes, without its quotes. */
function yamlValue(text, key) {
  const match = new RegExp(`^ *(?:- )?${key}: *(.*?) *$`, 'm').exec(text.replace(/\r/g, ''));
  return match?.[1].replace(/^(['"])(.*)\1$/, '$2');
}

/** What is wrong with the files in `dir` for a release of `version`, or null. */
export function releaseFilesProblem(dir, version) {
  const has = (file) => fs.existsSync(path.join(dir, file));
  if (!has('latest.yml')) return 'latest.yml is missing, so no installed copy would find this release.';
  const latest = fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8');
  const named = yamlValue(latest, 'version');
  if (named !== version) return `latest.yml is for version ${named}, not ${version}.`;
  // artifactName in electron-builder.yml
  const installer = `Grove-Bench-Setup-${version}.exe`;
  // `url` is what updates download; `path` is the same, for old ones.
  for (const key of ['url', 'path']) {
    const file = yamlValue(latest, key);
    if (file !== installer) return `latest.yml names ${file}, not ${installer}.`;
  }
  for (const file of [installer, `${installer}.blockmap`]) {
    if (!has(file)) return `${file} is missing.`;
  }
  const sha512 = createHash('sha512').update(fs.readFileSync(path.join(dir, installer))).digest('base64');
  if (yamlValue(latest, 'sha512') !== sha512) return `The checksum in latest.yml isn't that of ${installer}.`;
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, version] = process.argv.slice(2);
  const problem = dir && version ? releaseFilesProblem(dir, version) : 'Usage: node scripts/check-release-files.mjs <folder> <version>';
  if (problem) {
    console.log(`::error::${problem}`);
    process.exit(1);
  }
  console.log(`The files for ${version} are complete.`);
}
