/**
 * Gemini CLI's API key. Google stopped serving Gemini CLI to personal Google
 * accounts on 18 June 2026 ("This client is no longer supported for Gemini
 * Code Assist for individuals"); API keys, Vertex AI and Code Assist
 * Standard or Enterprise still work, so a key saved in Grove is the way in
 * for most people.
 *
 * Gemini CLI reads the key from GEMINI_API_KEY only once it is set to sign in
 * with a key. Set to another sign-in, it uses that one, or turns session/new
 * down if it no longer works (the old Google sign-in). So the adapter asks it
 * to sign in with method 'gemini-api-key', passing the key in
 * `_meta['api-key']`. Gemini CLI then saves that choice in its own settings,
 * so it is asked once, not at every start (Gemini CLI 0.74.1,
 * acpSessionManager.ts and `authenticate` in acpRpcDispatcher.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRecord } from '../../persisted-state.js';
import { checkKeyWithGet, type KeyCheckFetch } from '../key-check.js';

/** Lists models, which any working key may do (Gemini API, models.list). */
const GEMINI_KEY_CHECK_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';

/** True when Google accepts the key, false when it refuses it (400 for a key
 *  that isn't valid, 401/403 for one that may not call the Gemini API), null
 *  when that couldn't be told (offline, a server error). */
export async function verifyGeminiKey(
  key: string,
  { fetchFn }: { fetchFn?: KeyCheckFetch } = {},
): Promise<boolean | null> {
  return checkKeyWithGet(GEMINI_KEY_CHECK_URL, { 'x-goog-api-key': key }, { refused: [400, 401, 403], label: 'gemini', fetchFn });
}

/** The sign-in method saved in Gemini CLI's own settings.json, which may have
 *  comments. Null when none is, or the file can't be read. */
export function geminiSignInMethod(env: Readonly<Record<string, string | undefined>>): string | null {
  try {
    const text = fs.readFileSync(path.join(env.GEMINI_CLI_HOME || os.homedir(), '.gemini', 'settings.json'), 'utf8');
    const settings: unknown = JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|\/\/.*|\/\*[\s\S]*?\*\//g, '$1'));
    const security = isRecord(settings) ? settings.security : null;
    const auth = isRecord(security) ? security.auth : null;
    const method = isRecord(auth) ? auth.selectedType : null;
    return typeof method === 'string' && method ? method : null;
  } catch {
    return null;
  }
}
