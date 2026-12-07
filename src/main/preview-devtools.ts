/**
 * What two of the agent's browser tools send over the DevTools protocol:
 * preview_eval (run a script in the page and bring its value back) and
 * preview_emulate (colour scheme, reduced motion, network and CPU speed;
 * the settings themselves are in shared/preview-emulation.ts). Separate
 * from PreviewManager so they can be tested without Electron.
 */
import { plainValueFunction } from './preview-scripts.js';
import { NETWORK_CONDITIONS, type PreviewEmulation } from '../shared/preview-emulation.js';

/** Sends one DevTools protocol command (webContents.debugger.sendCommand). */
export type DevToolsSend = (method: string, params?: object) => Promise<unknown>;

// ─── preview_emulate ───

/** The commands that put the page in `e`, each with the settings it sets.
 *  Each sets its whole area, so sending them all again (after the debugger
 *  reattaches) is safe. */
export function emulationCommands(e: PreviewEmulation): Array<{ method: string; params: object; sets: Array<keyof PreviewEmulation> }> {
  return [
    {
      method: 'Emulation.setEmulatedMedia',
      sets: ['colorScheme', 'reducedMotion'],
      params: {
        features: [
          // An empty value goes back to the real setting.
          { name: 'prefers-color-scheme', value: e.colorScheme === 'default' ? '' : e.colorScheme },
          { name: 'prefers-reduced-motion', value: e.reducedMotion ? 'reduce' : '' },
        ],
      },
    },
    { method: 'Network.emulateNetworkConditions', params: { ...NETWORK_CONDITIONS[e.network] }, sets: ['network'] },
    { method: 'Emulation.setCPUThrottlingRate', params: { rate: e.cpuSlowdown }, sets: ['cpuSlowdown'] },
  ];
}

// ─── preview_eval ───

/** Stops a script that runs this long without yielding (an endless loop). */
export const EVAL_TIMEOUT_MS = 30_000;
/** How long past EVAL_TIMEOUT_MS Grove waits before giving up on a script
 *  itself: a script that keeps running is stopped by Runtime.evaluate's own
 *  timeout, and its answer needs a moment to arrive. */
const EVAL_GRACE_MS = 2_000;
const MAX_RESULT_CHARS = 20_000;
let evalCount = 0;

const STOPPED = `The script ran for more than ${EVAL_TIMEOUT_MS / 1000}s without finishing and was stopped.`;
const STILL_WAITING = `The script was still waiting after ${EVAL_TIMEOUT_MS / 1000}s, on a promise that didn't settle, so Grove stopped waiting for it. The page may still finish it later.`;

/** The fields read from a DevTools protocol RemoteObject. */
interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}

interface ExceptionDetails {
  text: string;
  exception?: RemoteObject;
}

interface EvaluateResult {
  result: RemoteObject;
  exceptionDetails?: ExceptionDetails;
}

function thrown(details: ExceptionDetails, when: string): Error {
  const what = details.exception?.description ?? details.exception?.value ?? details.text;
  return new Error(`${when}: ${typeof what === 'string' ? what : JSON.stringify(what)}`);
}

/**
 * Run `script` in the page's main world, as the DevTools console does: the
 * last expression's value comes back, top-level await works, `let` can be
 * declared again (REPL mode) and the console's helpers ($, $$, $x) are
 * there. A promise it returns is awaited too, so `fetch(...).then(...)`
 * gives its result. Objects are turned into plain data in the page
 * (plainValueFunction), so DOM nodes, Maps and cycles read well. Throws with
 * what the script threw.
 *
 * A script that keeps running is stopped after EVAL_TIMEOUT_MS. One waiting
 * on a promise isn't running, so nothing stops it: Grove stops waiting
 * instead. Each call has its own object group, so one that settles late
 * can't free another call's objects.
 */
export async function evaluateInPage(send: DevToolsSend, script: string): Promise<string> {
  const group = `grove-preview-eval-${++evalCount}`;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(STILL_WAITING)), EVAL_TIMEOUT_MS + EVAL_GRACE_MS);
  });
  expired.catch(() => {});
  const sent: Array<Promise<unknown>> = [];
  const call = <T>(method: string, params: object): Promise<T> => {
    const answer = send(method, params);
    sent.push(answer);
    return Promise.race([answer, expired]) as Promise<T>;
  };
  try {
    let res: EvaluateResult;
    try {
      res = await call<EvaluateResult>('Runtime.evaluate', {
        expression: script,
        replMode: true,
        includeCommandLineAPI: true,
        awaitPromise: true,
        returnByValue: false,
        objectGroup: group,
        timeout: EVAL_TIMEOUT_MS,
      });
    } catch (e) {
      // The timeout fails the command itself, with a bare "Internal error"
      // (Electron 45). Other failures, such as the page navigating away, say so.
      if ((e as Error | null)?.message === 'Internal error' && Date.now() - started >= EVAL_TIMEOUT_MS) {
        throw new Error(STOPPED, { cause: e });
      }
      throw e;
    }
    if (res.exceptionDetails) throw thrown(res.exceptionDetails, 'The script threw');

    let value = res.result;
    if (value.subtype === 'promise' && value.objectId) {
      const awaited = await call<EvaluateResult>('Runtime.awaitPromise', { promiseObjectId: value.objectId, returnByValue: false });
      if (awaited.exceptionDetails) throw thrown(awaited.exceptionDetails, 'The promise it returned was rejected');
      value = awaited.result;
    }
    return clip(await plainText(call, value, group));
  } finally {
    clearTimeout(timer);
    const release = () => send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => {});
    void release();
    // A command still waiting adds its objects to the group when it settles.
    void Promise.allSettled(sent).then(release);
  }
}

async function plainText(call: <T>(method: string, params: object) => Promise<T>, value: RemoteObject, group: string): Promise<string> {
  if (value.type === 'undefined') return 'undefined';
  if (value.unserializableValue !== undefined) return value.unserializableValue;
  if (value.type === 'symbol') return value.description ?? 'Symbol()';
  if (!value.objectId) return JSON.stringify(value.value) ?? String(value.value);
  const plain = await call<EvaluateResult>('Runtime.callFunctionOn', {
    objectId: value.objectId,
    functionDeclaration: plainValueFunction(),
    returnByValue: true,
    objectGroup: group,
  });
  if (plain.exceptionDetails) return value.description ?? `[${value.type}]`;
  const data = plain.result.value;
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

function clip(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n[Result cut at ${MAX_RESULT_CHARS} characters. Return less, for example one property or .slice(0, 20).]`;
}
