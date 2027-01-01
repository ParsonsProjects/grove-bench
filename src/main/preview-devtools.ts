/**
 * What two of the agent's browser tools send over the DevTools protocol:
 * preview_eval (run a script in the page and bring its value back) and
 * preview_emulate (colour scheme, reduced motion, network and CPU speed;
 * the settings themselves are in shared/preview-emulation.ts). Also what
 * your page asks about a pop-up from an embedded frame (frameWasUsed).
 * Separate from PreviewManager so they can be tested without Electron.
 */
import type { Debugger } from 'electron';
import { plainValueFunction } from './preview-scripts.js';
import { NETWORK_CONDITIONS, type PreviewEmulation } from '../shared/preview-emulation.js';
import { within } from './within.js';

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

// ─── Grove's own scripts (preview-scripts.ts) ───

/**
 * Run one of Grove's scripts in the page's main world and return its value.
 * Not webContents.executeJavaScript, which waits for the page to finish
 * loading: one that never does (an image that doesn't arrive) would take
 * every tool with it.
 */
export async function runInPage<T>(send: DevToolsSend, expression: string): Promise<T> {
  let res: EvaluateResult;
  try {
    res = await send('Runtime.evaluate', { expression, returnByValue: true }) as EvaluateResult;
  } catch (e) {
    if (!WENT_ELSEWHERE.test((e as Error | null)?.message ?? '')) throw e;
    throw new Error(PAGE_LEFT, { cause: e });
  }
  if (res.exceptionDetails) throw thrown(res.exceptionDetails, 'Grove\'s script failed in the page');
  return res.result.value as T;
}

export const PAGE_LEFT = 'The page went to another address in the middle of this. Look at it before you try again.';

/** What Chromium says of a script whose page is replaced. */
const WENT_ELSEWHERE = /navigated or closed|context was destroyed|cannot find (?:default execution )?context/i;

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

// ─── Pop-ups from an embedded frame ───

const FRAME_CHECK_MS = 2_000;

interface FrameTree {
  frame: { id: string; url: string };
  childFrames?: FrameTree[];
}

const framesIn = (tree: FrameTree): FrameTree['frame'][] => [tree.frame, ...(tree.childFrames ?? []).flatMap(framesIn)];

/**
 * Whether someone clicked or typed in the frame at `url` since it loaded: the
 * record Chromium itself goes by when a frame wants to move the tab. A page
 * can fake what `navigator` tells its own scripts, so this reads it in a
 * JavaScript world the page can't reach, over a connection made for the
 * question. `every`: when several frames have the address, all of them must
 * have been used, as there's no telling which one asked.
 */
export async function frameWasUsed(dbg: Debugger, url: string, every: boolean): Promise<boolean> {
  // Another pop-up's question.
  if (dbg.isAttached()) return false;
  const address = url.replace(/#.*$/, '');
  // Frames in a process of their own have a session of their own.
  const sessions: (string | undefined)[] = [undefined];
  const attaching: Promise<unknown>[] = [];
  const attachFrames = (session?: string) =>
    dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] }, session);
  const onMessage = (_event: unknown, method: string, params: unknown) => {
    if (method !== 'Target.attachedToTarget') return;
    const { sessionId } = params as { sessionId: string };
    sessions.push(sessionId);
    attaching.push(attachFrames(sessionId));
  };
  const used: boolean[] = [];
  const ask = async () => {
    await attachFrames();
    // Grows as frames inside frames attach.
    for (const attached of attaching) await attached;
    for (const session of sessions) {
      const { frameTree } = await dbg.sendCommand('Page.getFrameTree', {}, session) as { frameTree: FrameTree };
      for (const frame of framesIn(frameTree)) {
        if (frame.url !== address) continue;
        const { executionContextId } = await dbg.sendCommand('Page.createIsolatedWorld', { frameId: frame.id }, session) as { executionContextId: number };
        const { result } = await dbg.sendCommand('Runtime.evaluate', { expression: 'navigator.userActivation.hasBeenActive', contextId: executionContextId }, session) as { result: RemoteObject };
        used.push(result.value === true);
      }
    }
  };
  dbg.on('message', onMessage);
  try {
    dbg.attach('1.3');
    if (!await within(ask(), FRAME_CHECK_MS)) return false;
  } catch {
    return false; // The page or a frame has gone.
  } finally {
    dbg.off('message', onMessage);
    try { dbg.detach(); } catch { /* already gone */ }
  }
  return used.length > 0 && (every ? used.every(Boolean) : used.some(Boolean));
}
