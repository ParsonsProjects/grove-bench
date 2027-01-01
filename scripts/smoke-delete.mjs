/**
 * Smoke test for the packaged app: deletes a folder with the app's own delete
 * thread and checks that what the junctions in it lead to is still there.
 * npm and pnpm link a workspace's own packages into node_modules with
 * junctions, so following one deletes someone's source. The unit tests run in
 * plain Node, whose fs isn't built as Electron's is: only this shows what the
 * app does.
 *
 * Usage (after `npm run dist`): node scripts/smoke-delete.mjs
 * Or, to try the check itself in this Node, with symlinks for junctions off
 * Windows (after `npm run build:main`):
 *   node scripts/smoke-delete.mjs dist/main/remove-tree-worker.js
 *
 * Re-runs itself inside the packaged app with ELECTRON_RUN_AS_NODE=1, where
 * it starts remove-tree-worker.js from app.asar, as the app does.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const WORKER = 'remove-tree-worker.js';
const TIMEOUT_MS = 30_000;

function runInPackagedApp() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  // Windows is what ships; Linux lets the check run on a dev machine too.
  const [dir, exe] = process.platform === 'win32' ? ['win-unpacked', 'Grove Bench.exe'] : ['linux-unpacked', 'grove-bench'];
  const result = spawnSync(path.join(root, 'out', dir, exe), [fileURLToPath(import.meta.url)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
    timeout: 3 * TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

/** A folder of packages with a junction to a package of the workspace it is
 *  in, at the top and further down, in a folder of its own under `tmp`. */
function makeWorkspace(tmp, name) {
  const source = path.join(tmp, name, 'packages', 'ui', 'src');
  const modules = path.join(tmp, name, 'node_modules');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'index.ts'), 'keep');
  fs.mkdirSync(path.join(modules, 'left', 'node_modules', '@app'), { recursive: true });
  fs.writeFileSync(path.join(modules, 'left', 'index.js'), 'x');
  for (const link of [path.join(modules, 'ui'), path.join(modules, 'left', 'node_modules', '@app', 'ui')]) {
    fs.symlinkSync(path.join(tmp, name, 'packages', 'ui'), link, 'junction');
  }
  const kept = () => {
    try { return fs.readFileSync(path.join(source, 'index.ts'), 'utf8') === 'keep'; } catch { return false; }
  };
  return { modules, kept };
}

/** Whether something is at `file`, a link that leads nowhere included. */
const isThere = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;

/** Delete `folder` in the thread at `script`, as src/main/remove-tree.ts asks it to. */
function deleteInThread(script, folder) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(script);
    const timer = setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
    worker.once('message', (answer) => {
      clearTimeout(timer);
      void worker.terminate();
      if (answer?.type === 'done') resolve();
      else reject(new Error(`it answered ${JSON.stringify(answer)}`));
    });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`it stopped (exit code ${code}) without an answer`)));
    worker.postMessage({ id: 1, path: folder });
  });
}

/** `script`, or a copy of it outside app.asar when a thread can't load it from
 *  there in Node mode, which says nothing about the app itself. */
async function loadable(script, tmp) {
  try {
    await deleteInThread(script, path.join(tmp, 'never there'));
    return script;
  } catch (e) {
    console.log(`The delete thread doesn't run from ${script} (${e instanceof Error ? e.message : String(e)}); trying a copy of it.`);
  }
  // With the other built files, as it loads one of them.
  const copies = path.join(tmp, 'dist');
  fs.mkdirSync(copies);
  for (const name of fs.readdirSync(path.dirname(script)).filter((f) => f.endsWith('.js'))) {
    fs.writeFileSync(path.join(copies, name), fs.readFileSync(path.join(path.dirname(script), name)));
  }
  return path.join(copies, path.basename(script));
}

async function check(builtScript) {
  console.log(`${process.versions.electron ? `Electron ${process.versions.electron}, ` : ''}Node ${process.versions.node}, delete thread from ${builtScript}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-smoke-delete-'));
  const problems = [];
  try {
    const script = await loadable(builtScript, tmp);
    const packages = makeWorkspace(tmp, 'ours');
    await deleteInThread(script, packages.modules);
    if (isThere(packages.modules)) problems.push('the folder is still there');
    if (!packages.kept()) problems.push('the files a junction in the folder leads to are gone');

    // The folder can be a junction itself.
    const linked = makeWorkspace(tmp, 'link');
    const link = path.join(tmp, 'a-link');
    fs.symlinkSync(path.join(tmp, 'link', 'packages', 'ui'), link, 'junction');
    await deleteInThread(script, link);
    if (isThere(link)) problems.push('a folder that is a junction is still there');
    if (!linked.kept()) problems.push('the files of a folder that is a junction are gone');
  } catch (e) {
    problems.push(`the delete thread failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Only to know: why the app has a delete of its own (remove-tree-walk.ts).
  try {
    const plain = makeWorkspace(tmp, 'plain');
    fs.rmSync(plain.modules, { recursive: true, force: true });
    console.log(`For comparison, fs.rmSync here ${plain.kept() ? 'leaves' : 'DELETES'} the files a junction leads to.`);
  } catch (e) {
    console.log(`For comparison, fs.rmSync here fails on a folder with a junction: ${e instanceof Error ? e.message : String(e)}`);
  }

  await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => { /* a temporary folder */ });
  if (problems.length > 0) {
    console.log(`Deleting a folder with junctions in it: ${problems.join('; ')}.`);
    process.exit(1);
  }
  console.log('Delete thread OK: it deletes junctions, not what they lead to.');
  process.exit(0);
}

if (process.versions.electron) await check(path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'dist', 'main', WORKER));
else if (process.argv[2]) await check(path.resolve(process.argv[2]));
else runInPackagedApp();
