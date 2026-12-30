/**
 * How a launch finds its program, and how a hosted launch's time splits.
 *
 * A command given by name (git, gh, npm, an ACP agent) is found on PATH only
 * (findOnPathOnly). Left to itself, Windows looks first in the folder the
 * program is to start in, which is a project's worktree here: a git.exe or
 * a gh.cmd committed there would run in place of the real one, before anyone
 * was asked about the project.
 *
 * The time splits into finding the program and the OS creating its process
 * (timeFinds). The freeze log saw launches of seconds, up to 50 s (28 Oct
 * to 3 Nov, a PC with AVG), and they hold the host meanwhile; which part is
 * slow says where to look. Finding it is cross-spawn's parse, which execa
 * runs before it spawns, and the agent host runs itself for a `findCommand`
 * spawn (process-host-spawn.ts): on Windows it stats each folder on PATH for
 * each PATHEXT extension, then opens what it found to read its first bytes
 * for a shebang. The rest is spawn(), which on Windows is CreateProcess,
 * where an antivirus checks the program before it runs. A program given by
 * its full path, with no search, spends next to none of its launch finding
 * it.
 *
 * Loaded by the hosts (process-host-child.ts), and by the main process for
 * what it runs itself while one is down (process-host.ts).
 */
import crossSpawn from 'cross-spawn';
import fs from 'node:fs';
import path from 'node:path';

type Parse = typeof crossSpawn._parse;
type Env = Record<string, string | undefined>;

/** Set for what Grove starts on Windows (never for the Terminal tab): cmd.exe
 *  then leaves its working folder out when it looks for a command, as an npm
 *  .cmd shim has it look for `node`. */
export const NO_CWD_LOOKUP = 'NoDefaultCurrentDirectoryInExePath';

/** Read a variable as Windows does, whatever its case (`Path`). */
function readEnv(env: Env, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name && env[k] !== undefined);
  return key === undefined ? undefined : env[key];
}

/** Whether a file is there to run. */
function isProgram(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    // The commands Store apps add (WindowsApps) are links stat can't follow.
    try {
      return fs.lstatSync(file).isSymbolicLink();
    } catch {
      return false;
    }
  }
}

/**
 * The full path of a command on Windows, from the full paths on PATH alone:
 * an empty or relative one is a folder of whatever project the command runs
 * in. Undefined when it isn't there. Searched for each time, so a program
 * installed, moved or removed while Grove runs is noticed.
 */
export function findOnPath(command: string, env: Env | undefined, exists: (file: string) => boolean = isProgram): string | undefined {
  // execa's `env` may hold only what it adds to this process's own.
  const read = (name: string) => (env && readEnv(env, name)) ?? readEnv(process.env, name);
  const extensions = (read('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  // `where.exe` has its extension already.
  if (extensions.some((e) => command.toLowerCase().endsWith(e.toLowerCase()))) extensions.unshift('');
  for (const entry of (read('PATH') ?? '').match(/(?:"[^"]*"|[^;])+/g) ?? []) {
    const folder = entry.replace(/"/g, '').trim();
    if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(folder)) continue;
    for (const extension of extensions) {
      const file = path.win32.join(folder, command + extension);
      if (exists(file)) return file;
    }
  }
  return undefined;
}

/** Whether a program is given by name, to be looked for here (findOnPath):
 *  only on Windows, and not when it is a path. */
export function isLookedUp(file: string): boolean {
  return process.platform === 'win32' && !/[\\/:]/.test(file);
}

/** The environment to start a program with: `env`, or this process's own,
 *  and on Windows NO_CWD_LOOKUP, unless `env` says something about that
 *  itself (undefined leaves it out: launchEditor). */
export function launchEnv(env: Env | undefined): Env | undefined {
  return process.platform === 'win32' && !(env && NO_CWD_LOOKUP in env) ? { ...(env ?? process.env), [NO_CWD_LOOKUP]: '1' } : env;
}

/** The error Node's spawn gives for a program that isn't there. */
export function notFoundError(file: string): Error {
  return Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT', syscall: `spawn ${file}`, path: file });
}

/**
 * Have cross-spawn's parse, which every launch by name goes through (execa's,
 * and createSpawnRunner's), find commands with findOnPath on Windows, and set
 * NO_CWD_LOOKUP for what they start. One that isn't on PATH throws ENOENT:
 * cross-spawn would leave it to cmd.exe to look for. Paths are left as they
 * are, and so is everything off Windows. Called once in each process that
 * launches programs.
 */
export function findOnPathOnly(target: { _parse: Parse } = crossSpawn, exists?: (file: string) => boolean): void {
  const parse = target._parse;
  target._parse = (command, args, options) => {
    if (process.platform !== 'win32') return parse.call(target, command, args, options);
    const env = launchEnv(options.env);
    if (!isLookedUp(command)) return parse.call(target, command, args, { ...options, env });
    const found = findOnPath(command, options.env, exists);
    if (!found) throw notFoundError(command);
    // Without the working folder: cross-spawn looks there first for the
    // program a script's first line names.
    const parsed = parse.call(target, found, args, { ...options, env, cwd: undefined });
    return { ...parsed, options: { ...parsed.options, cwd: options.cwd } };
  };
}

/**
 * Time every parse cross-spawn does in this process, execa's included, by
 * wrapping its `_parse` (execa calls it through the module, so it calls the
 * wrapper). What it returns, and what it throws, are unchanged. Returns a
 * function that gives the time the parses since its last call took
 * (undefined if there were none), and starts again from zero.
 */
export function timeFinds(
  target: { _parse: Parse } = crossSpawn,
  now: () => number = () => performance.now(),
): () => number | undefined {
  const parse = target._parse;
  let total: number | undefined;
  target._parse = (command, args, options) => {
    const start = now();
    try {
      return parse.call(target, command, args, options);
    } finally {
      total = (total ?? 0) + (now() - start);
    }
  };
  return () => {
    const ms = total;
    total = undefined;
    return ms;
  };
}
