/**
 * What Gemini CLI's own files say, where Grove has to know: which policies
 * the user gave it. Read only: Grove never writes any of them.
 *
 * Checked against the source of Gemini CLI 0.74.1 (config/settings.ts,
 * policy/config.js, policy/toml-loader.js).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { isRecord } from '../../persisted-state.js';
import { writeFileAtomicSync } from '../../json-file.js';
import { logger } from '../../logger.js';

type Env = Readonly<Record<string, string | undefined>>;

/** Its settings may have comments, which it leaves out before it reads them. */
export function parseJsonWithComments(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, '').replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_all, string: string | undefined) => string ?? ''));
}

/** An object from one of its files. Null without one, or when it can't be read. */
function readSettings(file: string): Record<string, unknown> | null {
  try {
    const value = parseJsonWithComments(fs.readFileSync(file, 'utf8'));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** The folder its `.gemini` for the user is in. */
const geminiHome = (env: Env) => env.GEMINI_CLI_HOME || os.homedir();
const userSettings = (env: Env) => readSettings(path.join(geminiHome(env), '.gemini', 'settings.json'));

/** The settings for the whole computer: an administrator's, over the user's
 *  and under them. */
function systemSettings(env: Env): Array<Record<string, unknown> | null> {
  const file = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || 'C:\\ProgramData\\gemini-cli\\settings.json';
  return [readSettings(file), readSettings(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(file), 'system-defaults.json'))];
}

// ─── Subagents ───

/** A subagent runs its own tools, and Gemini CLI's default policy starts one
 *  without asking. 999 is the highest a rule can have. */
const NO_SUBAGENTS = `# Written by Grove Bench for the Gemini CLI threads it starts.
[[rule]]
toolName = "invoke_agent"
decision = "deny"
priority = 999
denyMessage = "Subagents are turned off in Grove Bench. Do the work yourself."
`;

/**
 * The arguments that turn its subagents off: a policy file added to the
 * user's own. `--policy` would take the place of theirs. `--admin-policy`
 * leaves those, but takes the place of the `adminPolicyPaths` setting, so
 * the user's are passed along. An administrator's stay as they are: with
 * those, and with a path that can't be passed, there are no arguments and
 * subagents stay on. (Since 0.36.0.)
 */
export function noSubagentsArgs(env: Env): string[] {
  const listed = (settings: Record<string, unknown> | null) => {
    const paths = settings?.adminPolicyPaths;
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
  };
  if (systemSettings(env).some((s) => listed(s).length > 0)) return [];
  const file = path.join(app.getPath('userData'), 'gemini-no-subagents.toml');
  const own = listed(userSettings(env)).map((p) =>
    p.replace(/\$(?:(\w+)|\{(\w+)\})/g, (all, bare?: string, braced?: string) => env[bare ?? braced ?? ''] ?? all));
  // It splits the argument at commas.
  if ([file, ...own].some((p) => p.includes(','))) {
    logger.warn('[gemini-cli] a policy path has a comma, so its subagents stay on');
    return [];
  }
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== NO_SUBAGENTS) writeFileAtomicSync(file, NO_SUBAGENTS);
  } catch (e) {
    logger.warn('[gemini-cli] could not write the policy that turns its subagents off:', e);
    return [];
  }
  return [file, ...own].flatMap((p) => ['--admin-policy', p]);
}
