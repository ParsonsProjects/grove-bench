/**
 * Preview tab: a browser per conversation.
 *
 * Each conversation gets two pages. They use its project's storage partition
 * (cookies, localStorage), which every thread in the project shares and which
 * is kept on disk, so signing in once signs in both pages of every thread,
 * after a restart too (see previewPartition):
 *
 * - Your page: a WebContentsView in the Grove window. The renderer reports
 *   where the Preview tab's content area is and the view is placed on top of
 *   it. Native views draw above the HTML, so the renderer hides the view (and
 *   shows a snapshot) whenever a Grove menu or dialog overlaps it.
 * - The agent's page: an offscreen-rendered hidden window the agent's browser
 *   tools drive. Offscreen rendering keeps it painting while nobody is
 *   looking, so screenshots, clicks and typing work from any tab. A hidden
 *   WebContentsView stops painting and can't be captured reliably. The agent's
 *   page only opens local URLs (see preview-policy.ts).
 *
 * Both pages run sandboxed with no Node, and no preload but the one that keeps
 * your page's boxes shut while it's hidden (preview-preload.ts), deny permission
 * requests (except writing to the clipboard in your page) and are closed with the
 * conversation. The project's storage stays until Clear sign-ins or Remove
 * project.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, Menu, WebContentsView, app, clipboard, session as electronSession, shell } from 'electron';
import type { MenuItemConstructorOptions, NativeImage, PostBody, Session, WebContents, WebFrameMain } from 'electron';
import { IPC } from '../shared/types.js';
import type { PreviewBounds, PreviewCommand, PreviewFound, PreviewKeyForward, PreviewPageKind, PreviewPageState } from '../shared/types.js';
import { isLocalHostname, isLocalHttpUrl, normalizeTypedUrl } from '../shared/preview-url.js';
import { checkFileRequest, checkNavigation } from './preview-policy.js';
import { isPathInside } from './agent-utils.js';
import { PreviewLogins } from './preview-login.js';
import { PreviewLog, consoleLevel, formatLogEntries } from './preview-log.js';
import { keyPressEvents, parseKeyPress, previewKeyAction } from './preview-keys.js';
import { KEPT_SHUT, focusedScript, keepShutScript, locateScript, openInTabScript, quietWhileHiddenScript, readScript, type LocateResult, type PageReadResult } from './preview-scripts.js';
import { PreviewNetwork, contentLength, decodeBody, formatRequest, formatRequestList, isTextMime, type BodyResult, type NetworkRequest } from './preview-network.js';
import { PAGE_LEFT, emulationCommands, evaluateInPage, frameWasUsed, runInPage, type DevToolsSend } from './preview-devtools.js';
import { PreviewCall } from './preview-call.js';
import {
  CPU_SLOWDOWN_MAX, DEFAULT_EMULATION, describeEmulation, emulationAction, isDefaultEmulation, type PreviewEmulation,
} from '../shared/preview-emulation.js';
import type { PreviewOperations, PreviewScreenshot, PreviewTarget } from './adapters/types.js';
import { logger } from './logger.js';
import { within } from './within.js';

/** The agent's page viewport. A common laptop size; the agent can change it. */
const AGENT_DEFAULT_SIZE = { width: 1280, height: 800 };
const AGENT_MIN_SIZE = { width: 320, height: 240 };
const AGENT_MAX_SIZE = { width: 2560, height: 1600 };
/** Offscreen paint rate for the agent's page. Enough to watch; low CPU. */
const AGENT_FRAME_RATE = 10;
const LOAD_TIMEOUT_MS = 20_000;
/** How long a page that didn't load in time gets to run a trivial script,
 *  before it counts as stuck. */
const ANSWER_MS = 2_000;
/** How long a tool waits for a page that is still loading, before it uses
 *  what is there. */
const READY_MS = 5_000;
/** Longest any one browser tool call may take, so a stuck page can't stall
 *  the agent's turn. Longer than a load plus settling. */
const ACTION_TIMEOUT_MS = 45_000;
/** Pause after an action so scripts, transitions and fetches can land. */
const SETTLE_MS = 350;
const DEFAULT_READ_CHARS = 20_000;
/** Screenshots above this size are sent as JPEG instead of PNG. */
const MAX_PNG_BYTES = 1_500_000;
/** How much of the agent's page's network traffic the page keeps for
 *  preview_network's bodies. Set so a page with big downloads doesn't hold
 *  them all in memory. */
const NETWORK_BUFFER = { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 };

/** How long a click or key counts for a pop-up, as in Chrome's own blocker. */
const INPUT_COUNTS_MS = 5000;
/** How long an embedded frame gets to start opening its pop-up's address. */
const FRAME_OPENS_MS = 300;
/** How long an app gets to draw the page it changed to by itself. */
const ROUTE_DRAWN_MS = 300;

/** Errors that just mean a load was replaced by another one. */
const ERR_ABORTED = -3;

const PARTITION_PREFIX = 'grove-preview-';

/**
 * The storage partition a project's Preview pages share. `persist:` keeps it
 * on disk, under `<userData>/Partitions/<name>`, so sign-ins outlive the
 * thread and the app. The installed app encrypts its cookies there (the
 * enableCookieEncryption fuse, electron-builder.yml). A dev build runs plain
 * Electron with that fuse off, which can't read those cookies and leaves
 * the store unusable for the installed app, so it gets a store of its own.
 * Windows paths ignore case, so neither does the name.
 */
export function previewPartition(repoPath: string, packaged: boolean): string {
  const hash = createHash('sha256').update(path.resolve(repoPath).toLowerCase()).digest('hex').slice(0, 16);
  return `persist:${PARTITION_PREFIX}${packaged ? '' : 'dev-'}${hash}`;
}

/** Whether a request goes to a site other than this machine (any scheme:
 *  a dev server's ws:// socket is local too). */
export function isOffMachineRequest(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return !!u.hostname && !isLocalHostname(u.hostname);
}

/**
 * Whether a request goes without cookies, and its reply can't set any: one
 * to a site off this machine, from the agent's page or from a worker a
 * local page started. The agent's page only opens local pages, but those
 * can load or fetch from other sites, and the store is shared with your
 * page, so this keeps a page the agent writes from acting on a site you
 * signed in to, or signing you in to one as someone else.
 *
 * A service worker's request has no page (`owner` null) and its referrer is
 * its own origin, or none when it asks for none. A worker from a site you
 * opened in your page has that site's referrer and keeps its cookies; one
 * from a local page, or with no referrer, could be the agent's.
 */
export function blocksCookies(owner: PreviewPageKind | null, url: string, referrer: string | undefined): boolean {
  if (!isOffMachineRequest(url)) return false;
  if (owner) return owner === 'agent';
  return !isOffMachineRequest(referrer ?? '');
}

/** A header list without the named header, in any case. */
export function withoutHeader<T>(headers: Record<string, T>, name: string): Record<string, T> {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== name));
}

/** An address without a plain #anchor, which leaves the page as it is. An
 *  app can keep its page after the # too (#/settings). */
function routeOf(url: string): string {
  return url.replace(/#(?!!?\/).*$/, '');
}

function originOf(url: string): string {
  try { return new URL(url).origin; } catch { return ''; }
}

/**
 * The frame that asked for a pop-up. Electron only gives its referrer, which
 * names the frame's site. With none (a noreferrer link, a file), it's taken
 * to be the frame with the focus, where a click just landed. Null when that
 * would be a guess: the page holds another site's frame, and nobody clicked
 * or typed just now.
 *
 * That is still a guess: for a few seconds after you click or type in the
 * page, a frame that hides its referrer (some sandboxed ones always do) can
 * move the page, though you never clicked in that frame.
 */
function popupOpener(wc: Pick<WebContents, 'mainFrame' | 'focusedFrame'>, referrer: string, justUsed: boolean): WebFrameMain | null {
  const main = wc.mainFrame;
  const from = originOf(referrer);
  if (from) return originOf(main.url) === from ? main : main.framesInSubtree.find((f) => originOf(f.url) === from) ?? null;
  if (!justUsed && main.framesInSubtree.some((f) => f.origin !== main.origin)) return null;
  return wc.focusedFrame ?? main;
}

/**
 * The fields of a form sent to a new tab, to send them on with it. Null for
 * one that posts nothing, or that can't be sent on (files). Nothing says
 * which character set its page uses, so each byte past ASCII is kept as the
 * character x-user-defined has for it, which openInTab's form turns back into
 * that byte.
 */
function formFields(body: PostBody | null | undefined): [string, string][] | null {
  if (body?.contentType !== 'application/x-www-form-urlencoded') return null;
  const parts = body.data.map((part) => ('bytes' in part ? part.bytes : null));
  if (parts.includes(null)) return null;
  const keep = (byte: number) => String.fromCharCode(byte < 0x80 ? byte : 0xf700 + byte);
  const decode = (text: string) => text.replace(/\+/g, ' ')
    .replace(/%([\da-f]{2})/gi, (_, hex: string) => keep(parseInt(hex, 16)))
    .replace(/[\x80-\xff]/g, (char) => keep(char.charCodeAt(0)));
  return Buffer.concat(parts as Buffer[]).toString('latin1').split('&').filter(Boolean).map((field) => {
    const [name, ...value] = field.split('=');
    return [decode(name), decode(value.join('='))];
  });
}

/** What you typed, if it names a file in the worktree ("dist/index.html"). A
 *  web page that isn't there says so, rather than being looked up as a site. */
function typedFileUrl(input: string, worktreePath: string): string | null {
  const [, name, anchor] = /^([^#?:]+\.\w+)(#.*)?$/.exec(input.trim()) ?? [];
  if (!name || !worktreePath || /^[\\/]/.test(name) || isLocalHostname(name.split(/[\\/]/)[0])) return null;
  const file = path.resolve(worktreePath, name);
  if (isPathInside(path.resolve(worktreePath), file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return pathToFileURL(file).href + (anchor ?? '');
  // No site's name ends in .html, but its address may (example.com/a.html).
  if (/\.html?$/i.test(name) && !/^[^\\/]+\.[^\\/]+[\\/]/.test(name)) throw new Error(`There's no ${name} in this thread's worktree.`);
  return null;
}

/** Say something in your page's console, for Developer tools: it has no log. */
function noteInConsole(wc: WebContents, text: string): void {
  if (!wc.isDestroyed()) wc.mainFrame.executeJavaScript(`console.warn(${JSON.stringify(text)})`).catch(() => {});
}

interface UserPage {
  view: WebContentsView;
  state: PreviewPageState;
  visible: boolean;
  /** It had the keyboard as it was hidden. */
  hadKeyboard: boolean;
  logins: PreviewLogins;
  /** What find is looking for: its latest request, whose answer counts, and
   *  whether to look again once the page that came since has loaded. */
  find: { text: string; request: number; again: boolean } | null;
}

interface AgentPage {
  win: BrowserWindow;
  state: PreviewPageState;
  log: PreviewLog;
  /** Bumped on every offscreen paint, so the UI only fetches changed frames. */
  frameVersion: number;
  /** How to answer an alert or confirm the page opens. The action that may
   *  open one sets it; otherwise dialogs get OK. */
  dialogAnswer: 'accept' | 'dismiss';
  /** That action, until it is done. One that ended early stays, as its
   *  dialog may still come, until the page goes elsewhere. */
  dialogsOf: PreviewCall | null;
  /** Requests the page made, for preview_network. */
  network: PreviewNetwork;
  /** What preview_emulate set. Applied again whenever the debugger attaches. */
  emulation: PreviewEmulation;
  /** Attach the DevTools protocol client if it isn't (it can drop when the
   *  page's process restarts). */
  ensureDebugger: () => void;
  /** Settles once the protocol's Page and Network domains are on, and file
   *  pickers, printing and copying are shut. */
  devtoolsReady: Promise<void>;
  /** The blank first load of a new page (warmUpAgentPage), shared by every
   *  way of opening it. */
  warmUp: Promise<void> | null;
  /** True from that blank load until a real page commits: the blank page
   *  isn't shown as the page's address. */
  warmingUp: boolean;
  /** How many loads the page has started, and how many of them came up. */
  loadsStarted: number;
  loadsShown: number;
  /** The address the page is going to, until it comes up. Chromium holds a
   *  script sent over the DevTools protocol until then, and runs it in the
   *  new page. */
  goingTo: string | null;
  /** The load (by loadsStarted) that is over, or was waited for long enough:
   *  one that never ends holds up one tool, not all of them. */
  loadWaitedFor: number;
}

interface Entry {
  sessionId: string;
  worktreePath: string;
  repoPath: string;
  partition: string;
  user: UserPage | null;
  agent: AgentPage | null;
  /** Last bounds the renderer asked for; applied when your page is created. */
  viewport: PreviewBounds | null;
}

/** The fields read from the DevTools protocol's Page.javascriptDialogOpening. */
interface DialogOpening {
  type: string;
  message: string;
  defaultPrompt?: string;
}

function blankState(): PreviewPageState {
  return { url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null, crashed: false };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** loadURL rejects with ERR_ABORTED when the page starts another navigation
 *  (a script redirect) before the first one finishes. */
function isAborted(message: string): boolean {
  return /ERR_ABORTED|\(-3\)/.test(message);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Which of several matches an action took. */
function firstOf(matches: number): string {
  return matches > 1 ? ` (the first of ${matches} matches)` : '';
}

/** What a field holds after typing, when that isn't what was typed: one with
 *  a length limit, or an app that formats or refuses it. A password's value
 *  is never here, only its length. */
function fieldHolds(before: LocateResult, after: LocateResult | null, clear: boolean, text: string): string {
  if (!before.ok || !after?.ok || !after.holds) return '';
  const { value, length, loose } = after.holds;
  if (before.selected !== undefined) {
    if (value === before.selected) return '';
    return `The field shows ${value ? JSON.stringify(value) : 'no option'} now, so the page may have refused that, or taken it and reset the list.`;
  }
  if (!before.holds) return '';
  if (value === undefined) {
    const expected = text.length + (clear ? 0 : before.holds.length);
    return length === expected ? '' : `The field now holds ${length} ${length === 1 ? 'character' : 'characters'}, not ${expected}.`;
  }
  const same = (s: string) => s.replace(loose ? /\s+/g : /\r\n?/g, loose ? ' ' : '\n').trim();
  const expected = clear ? text : (before.holds.value ?? '') + text;
  if (loose ? (text ? same(value).includes(same(text)) : same(value) === '') : same(value) === same(expected)) return '';
  if (!value) return 'The field is empty now.';
  return `The field now holds ${JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}…` : value)}${value.length > 200 ? ` (${value.length} characters)` : ''}.`;
}

/** Electron's development-only security banner, printed into every page's
 *  console when the app isn't packaged. Not the page's own output. */
function isElectronNoise(message: string): boolean {
  return message.includes('Electron Security Warning');
}

export class PreviewManager {
  private window: BrowserWindow | null = null;
  private entries = new Map<string, Entry>();
  private configuredPartitions = new Set<string>();
  /** Agent tool calls per conversation, run one at a time in call order. */
  private queues = new Map<string, Promise<unknown>>();
  /** Those calls, waiting or running. */
  private calls = new Map<string, Set<PreviewCall>>();

  /** The Grove window your pages are placed in and state is sent to. */
  setWindow(win: BrowserWindow | null): void {
    this.window = win;
    // When Grove's UI reloads, the renderer forgets where your page goes and
    // would never hide it again; hide every page until it asks.
    win?.webContents.on('did-navigate', () => this.hideAll());
  }

  private hideAll(): void {
    for (const entry of this.entries.values()) {
      entry.viewport = null;
      this.applyViewport(entry, null);
    }
  }

  // ─── Lifecycle ───

  private ensureEntry(sessionId: string, worktreePath: string, repoPath: string): Entry {
    let entry = this.entries.get(sessionId);
    if (!entry) {
      const partition = previewPartition(repoPath, app.isPackaged);
      entry = { sessionId, worktreePath, repoPath, partition, user: null, agent: null, viewport: null };
      this.entries.set(sessionId, entry);
      this.configurePartition(partition);
    } else if (worktreePath) {
      entry.worktreePath = worktreePath;
    }
    return entry;
  }

  /** Close your page (Close page): its memory goes and its sound stops. The
   *  project's sign-ins stay. */
  closeUserPage(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    const page = entry?.user;
    if (!entry || !page) return;
    page.logins.drop();
    entry.user = null;
    entry.viewport = null;
    const win = this.window;
    const wc = page.view.webContents;
    if (!wc.isDestroyed() && wc.isFocused() && win && !win.isDestroyed()) win.webContents.focus();
    try { win?.contentView.removeChildView(page.view); } catch { /* window gone */ }
    if (!wc.isDestroyed()) wc.close();
    this.sendState(sessionId, 'user', null);
  }

  /** Close both pages. The project's storage (sign-ins) stays for its other
   *  threads and the next start. */
  close(sessionId: string): void {
    this.cancelCalls(sessionId);
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    this.closeUserPage(sessionId);
    this.entries.delete(sessionId);
    this.queues.delete(sessionId);
    if (entry.agent) {
      if (!entry.agent.win.isDestroyed()) entry.agent.win.destroy();
      this.sendState(sessionId, 'agent', null);
    }
  }

  /**
   * Sign out of everything in a project's Preview: cookies, storage, service
   * workers, the cache and HTTP sign-ins. Open pages reload, since they still
   * hold the old sign-in in memory.
   */
  async clearSignIns(repoPath: string): Promise<void> {
    const partition = previewPartition(repoPath, app.isPackaged);
    const ses = electronSession.fromPartition(partition);
    await Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]);
    logger.info(`[preview] cleared sign-ins for ${repoPath}`);
    for (const entry of this.entries.values()) {
      if (entry.partition !== partition) continue;
      for (const wc of [entry.user?.view.webContents, entry.agent?.win.webContents]) {
        if (wc && !wc.isDestroyed() && wc.getURL()) wc.reload();
      }
    }
  }

  /** Remove project: clear its stored sign-ins, if Preview was ever used
   *  there. Electron keeps the emptied folder. */
  async forgetProject(repoPath: string): Promise<void> {
    const name = previewPartition(repoPath, app.isPackaged).slice('persist:'.length);
    try {
      await fs.promises.access(path.join(app.getPath('userData'), 'Partitions', name));
    } catch {
      return;
    }
    await this.clearSignIns(repoPath);
  }

  /** Close the agent's page, e.g. when the conversation goes to sleep: nothing
   *  drives it then, and it would keep running the page's scripts and
   *  painting. Your page and the shared storage (logins) stay; the agent
   *  opens a new page with preview_open. */
  closeAgentPage(sessionId: string): void {
    this.cancelCalls(sessionId);
    const entry = this.entries.get(sessionId);
    const page = entry?.agent;
    if (!entry || !page) return;
    entry.agent = null;
    if (!page.win.isDestroyed()) page.win.destroy();
    this.sendState(sessionId, 'agent', null);
  }

  /** A call still waiting would act on a page that closed, or open it again
   *  with nobody left to close it. */
  private cancelCalls(sessionId: string): void {
    for (const call of this.calls.get(sessionId) ?? []) call.cancel('The browser was closed.');
  }

  closeAll(): void {
    for (const id of [...this.entries.keys()]) this.close(id);
  }

  // ─── Partition (shared by every page in a project) ───

  /** The thread and page a request came from: the partition is shared, so
   *  the handlers can't go by thread. */
  private ownerOf(webContentsId: number | undefined): { entry: Entry; kind: PreviewPageKind } | null {
    if (webContentsId === undefined) return null;
    for (const entry of this.entries.values()) {
      const user = entry.user?.view.webContents;
      if (user && !user.isDestroyed() && user.id === webContentsId) return { entry, kind: 'user' };
      const agent = entry.agent?.win;
      if (agent && !agent.isDestroyed() && agent.webContents.id === webContentsId) return { entry, kind: 'agent' };
    }
    return null;
  }

  private agentPageFor(webContentsId: number | undefined): AgentPage | null {
    const owner = this.ownerOf(webContentsId);
    return owner?.kind === 'agent' ? owner.entry.agent : null;
  }

  private configurePartition(partition: string): void {
    if (this.configuredPartitions.has(partition)) return;
    this.configuredPartitions.add(partition);
    const ses: Session = electronSession.fromPartition(partition);

    // Camera, microphone, notifications, geolocation, USB and the rest stay
    // off. Copy buttons still work in your page, but not in the agent's: it's
    // your clipboard, and the agent clicks.
    ses.setPermissionRequestHandler((wc, permission, callback) => {
      const copies = permission === 'clipboard-sanitized-write';
      const agent = this.agentPageFor(wc?.id);
      if (copies) agent?.log.add({ kind: 'page', level: 'warning', text: KEPT_SHUT.copy });
      else if (wc && this.ownerOf(wc.id)?.kind === 'user') noteInConsole(wc, `Grove Bench refused this page "${permission}". Pages in the Preview can't use the camera, microphone, location, notifications, full screen and the like. Open it in your system browser for that.`);
      callback(copies && !agent);
    });
    ses.setPermissionCheckHandler((wc, permission) => permission === 'clipboard-sanitized-write' && !this.agentPageFor(wc?.id));
    ses.setDevicePermissionHandler(() => false);

    // Files load only from inside the page's own worktree, and a page only
    // loads web file types itself: an iframe or a fetch could otherwise read
    // any file. A request no open page made (no worktree) loads no file.
    // No URL filter: 'file:///*' would miss UNC paths (file://server/share).
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (!details.url.startsWith('file:')) {
        callback({});
        return;
      }
      const owner = this.ownerOf(details.webContentsId);
      const agent = owner?.kind === 'agent' ? owner.entry.agent : null;
      const user = owner?.kind === 'user' ? owner.entry.user : null;
      void checkFileRequest(details.url, owner?.kind ?? 'agent', owner?.entry.worktreePath ?? '', details.resourceType).then((check) => {
        if (!check.ok) {
          agent?.log.add({ kind: 'page', level: 'warning', text: check.reason });
          if (user && details.resourceType !== 'mainFrame') noteInConsole(user.view.webContents, check.reason);
          logger.info(`[preview] ${owner?.entry.sessionId ?? 'no page'}: ${check.reason}`);
        }
        callback({ cancel: !check.ok });
      });
    });

    // Cookies to and from other sites, for requests the agent may have
    // written (blocksCookies).
    const blocked = (details: { webContentsId?: number; url: string; referrer: string }) =>
      blocksCookies(this.ownerOf(details.webContentsId)?.kind ?? null, details.url, details.referrer);
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      callback(blocked(details) ? { requestHeaders: withoutHeader(details.requestHeaders, 'cookie') } : {});
    });
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback(blocked(details) && details.responseHeaders
        ? { responseHeaders: withoutHeader(details.responseHeaders, 'set-cookie') }
        : {});
    });

    // The agent reads failed requests with preview_logs. Handlers look the page
    // up on each call: the partition outlives a closed and reopened page.
    ses.webRequest.onCompleted((details) => {
      if (details.statusCode < 400) return;
      const agent = this.agentPageFor(details.webContentsId);
      agent?.log.add({ kind: 'network', level: 'error', text: `${details.method} ${details.url} → ${details.statusCode}${details.statusLine ? ` ${details.statusLine.replace(/^HTTP\/[\d.]+ \d+ ?/, '')}` : ''}`.trimEnd() });
    });
    ses.webRequest.onErrorOccurred((details) => {
      if (details.error === 'net::ERR_ABORTED') return;
      const agent = this.agentPageFor(details.webContentsId);
      agent?.log.add({ kind: 'network', level: 'error', text: `${details.method} ${details.url} failed: ${details.error}` });
    });

    // Downloads from the agent's page would open a save dialog nobody asked for.
    ses.on('will-download', (event, item, wc) => {
      const agent = this.agentPageFor(wc?.id);
      if (!agent) return;
      event.preventDefault();
      agent.log.add({ kind: 'page', level: 'warning', text: `Download blocked: ${item.getURL()}` });
    });
  }

  // ─── Pages ───

  private ensureUserPage(entry: Entry): UserPage {
    if (entry.user) return entry.user;
    const win = this.window;
    if (!win || win.isDestroyed()) throw new Error('The Grove window is not ready.');
    const view = new WebContentsView({
      webPreferences: {
        partition: entry.partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        // An alert in a loop can be stopped, as in Chrome.
        safeDialogs: true,
        safeDialogsMessage: "Don't let this page show more boxes",
        preload: path.join(__dirname, '../preload/preview-preload.js'),
        // Runs the preload in frames too. None gets Node: nodeIntegration is off.
        nodeIntegrationInSubFrames: true,
      },
    });
    view.setBackgroundColor('#ffffff');
    view.setVisible(false);
    win.contentView.addChildView(view);
    const page: UserPage = { view, state: blankState(), visible: false, hadKeyboard: false, find: null, logins: new PreviewLogins((login) => this.updateState(entry, 'user', { login })) };
    entry.user = page;
    this.wirePage(entry, 'user', view.webContents);
    this.wireUserExtras(entry, view.webContents);
    if (entry.viewport) this.applyViewport(entry, entry.viewport);
    return page;
  }

  /** `from`: a page this one takes the place of, whose size, settings and
   *  logs go on. */
  private ensureAgentPage(entry: Entry, from?: AgentPage): AgentPage {
    if (entry.agent && !entry.agent.win.isDestroyed()) return entry.agent;
    const size = from?.state.size ?? AGENT_DEFAULT_SIZE;
    const win = new BrowserWindow({
      show: false,
      width: size.width,
      height: size.height,
      useContentSize: true,
      skipTaskbar: true,
      webPreferences: {
        offscreen: true,
        partition: entry.partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    const wc = win.webContents;
    wc.setFrameRate(AGENT_FRAME_RATE);
    wc.setAudioMuted(true);
    const page: AgentPage = {
      win,
      state: { ...blankState(), lastAction: from?.state.lastAction ?? null, size: { ...size }, ...(from?.state.emulation ? { emulation: from.state.emulation } : {}) },
      log: from?.log ?? new PreviewLog(),
      // On from the old one's, so the Preview tab fetches the new page.
      frameVersion: from ? from.frameVersion + 1 : 0,
      dialogAnswer: 'accept',
      dialogsOf: null,
      network: from?.network ?? new PreviewNetwork(),
      emulation: { ...(from?.emulation ?? DEFAULT_EMULATION) },
      ensureDebugger: () => {},
      devtoolsReady: Promise.resolve(),
      warmUp: null,
      warmingUp: false,
      loadsStarted: 0,
      loadsShown: 0,
      goingTo: null,
      loadWaitedFor: 0,
    };
    entry.agent = page;
    this.wireDevTools(page, wc);
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      page.loadsStarted++;
      page.goingTo = details.url;
    });
    wc.on('did-navigate', () => {
      page.loadsShown++;
      page.goingTo = null;
      if (!page.dialogsOf?.ended) return;
      page.dialogsOf = null;
      page.dialogAnswer = 'accept';
    });
    wc.on('did-stop-loading', () => {
      page.goingTo = null;
      page.loadWaitedFor = page.loadsStarted;
    });
    wc.on('paint', () => { page.frameVersion++; });
    wc.on('console-message', (_event, level, message, line, sourceId) => {
      if (isElectronNoise(message)) return;
      if (message === KEPT_SHUT.print || message === KEPT_SHUT.copy) {
        page.log.add({ kind: 'page', level: 'warning', text: message });
        return;
      }
      page.log.add({ kind: 'console', level: consoleLevel(level), text: message, source: sourceId ? `${sourceId}:${line}` : undefined });
    });
    win.on('closed', () => {
      if (entry.agent === page) entry.agent = null;
    });
    this.wirePage(entry, 'agent', wc);
    this.sendState(entry.sessionId, 'agent', page.state);
    return page;
  }

  /**
   * The DevTools protocol connection to the agent's page, kept for the page's
   * lifetime. It answers alert and confirm dialogs: nobody can click a
   * dialog on a hidden page, and an open one blocks it, so the action that
   * opened it and every later one would hang. What the dialog said and the
   * answer go in the log, so the action's result reports them. (Electron
   * doesn't support prompt().) It also records the page's requests for
   * preview_network, and keeps preview_emulate's settings applied. And it
   * keeps file pickers, print windows and copying shut (keepShut): those
   * would open on your screen or change your clipboard.
   */
  private wireDevTools(page: AgentPage, wc: WebContents): void {
    const send = async (method: string, params?: object, session?: string) => {
      try { await wc.debugger.sendCommand(method, params, session); } catch { /* the page or frame has gone */ }
    };
    // A frame from another site runs in a process of its own, with a DevTools
    // session of its own. It waits to be set up, so its scripts can't run first.
    const keepShut = (session?: string) => Promise.all([
      send('Page.enable', undefined, session),
      send('Page.setInterceptFileChooserDialog', { enabled: true }, session),
      send('Page.addScriptToEvaluateOnNewDocument', { source: keepShutScript(), runImmediately: true }, session),
      send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe' }] }, session),
    ]);
    wc.debugger.on('message', (_event, method: string, params: unknown) => {
      if (method === 'Target.attachedToTarget') {
        const frame = (params as { sessionId: string }).sessionId;
        // Only once the rest is done: sent together, the frame never loads.
        void within(keepShut(frame), 2000).then(() => send('Runtime.runIfWaitingForDebugger', undefined, frame));
        return;
      }
      if (method === 'Page.fileChooserOpened') {
        page.log.add({ kind: 'page', level: 'warning', text: KEPT_SHUT.files });
        return;
      }
      if (method.startsWith('Network.')) {
        page.network.handle(method, params);
        return;
      }
      if (method !== 'Page.javascriptDialogOpening') return;
      const dialog = params as DialogOpening;
      const accept = page.dialogAnswer === 'accept' || dialog.type === 'beforeunload';
      if (dialog.type !== 'beforeunload') {
        page.log.add({ kind: 'page', level: 'warning', text: `The page showed ${dialog.type}(${JSON.stringify(dialog.message)}) and it was answered ${accept ? 'OK' : 'Cancel'}.` });
      }
      wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept, promptText: dialog.defaultPrompt ?? '' }).catch(() => {});
    });
    page.ensureDebugger = () => {
      if (wc.isDestroyed() || wc.debugger.isAttached()) return;
      try {
        wc.debugger.attach('1.3');
      } catch (e) {
        logger.warn(`[preview] could not attach to the agent's page: ${errorText(e)}`);
        return;
      }
      // These resolve only once the page has a renderer, after its first
      // load, so aren't awaited here (agentOpen waits for them).
      page.devtoolsReady = Promise.all([
        keepShut(),
        send('Network.enable', NETWORK_BUFFER),
      ]).then(() => {});
      // A new connection starts with the page's real settings.
      if (!isDefaultEmulation(page.emulation)) {
        for (const { method, params } of emulationCommands(page.emulation)) wc.debugger.sendCommand(method, params).catch(() => {});
      }
    };
    page.ensureDebugger();
  }

  /** Navigation rules and state tracking shared by both pages. */
  private wirePage(entry: Entry, kind: PreviewPageKind, wc: WebContents): void {
    const update = (patch: Partial<PreviewPageState>) => {
      // Your page was closed and another opened: this one's last events aren't its.
      if (kind === 'user' && entry.user?.view.webContents !== wc) return;
      this.updateState(entry, kind, patch);
    };
    const log = (level: 'warning' | 'error', text: string) => {
      if (kind === 'agent') entry.agent?.log.add({ kind: 'page', level, text });
    };
    const guard = (event: { preventDefault(): void }, url: string) => {
      const check = checkNavigation(url, kind, entry.worktreePath);
      if (check.ok) return;
      event.preventDefault();
      log('warning', `Blocked navigation to ${url}: ${check.reason}`);
      // Only its kind: after a redirect the page would learn where it led.
      if (kind === 'user') noteInConsole(wc, url.startsWith('file:') ? "Blocked a link to a file outside this thread's worktree." : `Blocked a ${/^[a-z][a-z0-9+.-]*:/i.exec(url)?.[0] ?? ''} link. The Preview opens web pages and files in this thread's worktree.`);
      logger.info(`[preview] ${kind} page of ${entry.sessionId} blocked navigation to ${url}`);
    };

    wc.on('did-start-loading', () => update({ loading: true }));
    wc.on('did-stop-loading', () => update({ loading: false }));
    // The agent's new page loads about:blank first (warmUpAgentPage), which isn't its address.
    const warmingUp = () => kind === 'agent' && !!entry.agent?.warmingUp;
    wc.on('did-navigate', (_e, url) => { if (!(warmingUp() && url === 'about:blank')) update({ url, error: null, crashed: false }); });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) update({ url }); });
    wc.on('page-title-updated', (_e, title) => { if (!warmingUp()) update({ title }); });
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      update({ error: { code, description, url }, url: url || entry[kind]?.state.url || '' });
      log('error', `Failed to load ${url}: ${description} (${code})`);
    });
    wc.on('render-process-gone', (_e, details) => {
      update({ crashed: true, loading: false });
      log('error', `The page's process ended (${details.reason}).`);
    });
    // Links and redirects the page starts itself. loadURL is checked by the caller.
    wc.on('will-navigate', (event, url) => guard(event, url));
    wc.on('will-redirect', (event, url, _isInPlace, isMainFrame) => { if (isMainFrame) guard(event, url); });
    let lastInput = -Infinity;
    const noteInput = (type: string) => { if (/Down$/.test(type)) lastInput = Date.now(); };
    wc.on('input-event', (_e, input) => noteInput(input.type));
    // The first click in another site's frame only shows here.
    wc.on('before-mouse-event', (_e, mouse) => noteInput(mouse.type));
    // The click that opened this page wasn't in it.
    wc.on('did-navigate', () => { lastInput = -Infinity; });
    // Pop-ups and target=_blank open in the same page.
    wc.setWindowOpenHandler(({ url, referrer, postBody }) => {
      // One opened empty, to be filled later, would only blank this page.
      if (!url || url.startsWith('about:')) {
        log('warning', 'Blocked an empty pop-up window');
        if (kind === 'user') noteInConsole(wc, 'Blocked an empty pop-up window. In the Preview pop-ups open in the same page, so one a page opens empty and fills later (a print view, some sign-ins) needs your system browser.');
        return { action: 'deny' };
      }
      const fields = formFields(postBody);
      const blocked = () => {
        log('warning', `Blocked pop-up to ${url}`);
        if (kind === 'user') noteInConsole(wc, `Blocked pop-up to ${url}`);
      };
      const opener = checkNavigation(url, kind, entry.worktreePath).ok
        ? popupOpener(wc, referrer.url, Date.now() - lastInput < INPUT_COUNTS_MS)
        : null;
      if (opener) void this.openPopup(kind, wc, opener, url, !!referrer.url, fields).then((opened) => { if (!opened) blocked(); });
      else blocked();
      return { action: 'deny' };
    });
    // Local dev servers often use self-signed certificates.
    wc.on('certificate-error', (event, url, _error, _cert, callback) => {
      if (isLocalHttpUrl(url)) {
        event.preventDefault();
        callback(true);
      } else {
        callback(false);
      }
    });
    // A beforeunload prompt would otherwise block navigation and close silently.
    wc.on('will-prevent-unload', (event) => event.preventDefault());
  }

  /**
   * Open a pop-up's address in the page. The frame that asked goes there
   * itself, as with a link: loadURL would count as you typing the address,
   * which sends even SameSite=Strict cookies, and would let an embedded frame
   * move the whole page. Chromium stops a frame nobody clicked in from doing
   * that. It also stops one whose sandbox allows pop-ups but not moving the
   * page (an email preview), so in your page the page itself goes there for a
   * frame you did click in. False when neither goes.
   */
  private async openPopup(kind: PreviewPageKind, wc: WebContents, opener: WebFrameMain, url: string, referrer: boolean, fields: [string, string][] | null): Promise<boolean> {
    const main = wc.mainFrame;
    if (opener === main) {
      main.executeJavaScript(openInTabScript(url, referrer, fields ?? undefined)).catch(() => {});
      return true;
    }
    const frameUrl = opener.url;
    let moved = false;
    const onStart = (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (details.isMainFrame && !details.isSameDocument) moved = true; };
    wc.on('did-start-navigation', onStart);
    let scripts = true;
    // What Electron says of a frame whose sandbox has no scripts.
    opener.executeJavaScript(openInTabScript(url, referrer, fields ?? undefined)).catch((e: unknown) => { scripts = errorText(e) !== 'Script not run'; });
    await sleep(FRAME_OPENS_MS);
    if (wc.isDestroyed()) return true;
    wc.off('did-start-navigation', onStart);
    if (moved) return true;
    // The agent can't click in such a frame, and its page's DevTools
    // connection is taken.
    if (kind === 'agent') return false;
    // A form sent from the page itself would pass for the page's own.
    if (fields) return false;
    // One without scripts can't have asked by itself, so any click will do.
    if (!await frameWasUsed(wc.debugger, frameUrl, scripts) || wc.isDestroyed()) return false;
    wc.mainFrame.executeJavaScript(openInTabScript(url, false)).catch(() => {});
    return true;
  }

  /** Context menu and keyboard shortcuts for your page. */
  private wireUserExtras(entry: Entry, wc: WebContents): void {
    wc.on('before-input-event', (event, input) => {
      const action = previewKeyAction(input);
      if (!action) return;
      event.preventDefault();
      if (action.kind === 'page') {
        this.runCommand(wc, action.command);
        return;
      }
      const win = this.window;
      if (!win || win.isDestroyed()) return;
      win.webContents.focus();
      const forward: PreviewKeyForward = action.kind === 'focusAddress' || action.kind === 'find'
        ? { action: action.kind }
        : { action: 'key', key: input.key, code: input.code, ctrlKey: input.control, shiftKey: input.shift, altKey: input.alt, metaKey: input.meta };
      win.webContents.send(IPC.PREVIEW_KEY, entry.sessionId, forward);
    });

    // Grove's menus don't see a click in here.
    wc.on('before-mouse-event', (_event, mouse) => {
      const win = this.window;
      if (mouse.type === 'mouseDown' && win && !win.isDestroyed()) win.webContents.send(IPC.PREVIEW_KEY, entry.sessionId, { action: 'clicked' } satisfies PreviewKeyForward);
    });
    // For a frame the preload didn't run in: later than the page's own
    // scripts, but before most clicks and timers.
    wc.on('frame-created', (_event, { frame }) => {
      frame?.on('dom-ready', () => { frame.executeJavaScript(quietWhileHiddenScript()).catch(() => {}); });
    });

    const page = entry.user;
    wc.on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) page?.logins.leaveFor(details.url); });
    wc.on('did-redirect-navigation', (details) => { if (details.isMainFrame) page?.logins.sentOnTo(details.url); });
    wc.on('render-process-gone', () => page?.logins.drop());
    wc.on('login', (event, details, auth, callback) => {
      if (auth.isProxy || !page) return;
      if (page.logins.ask(page.state.url, details.url, auth.realm, details.firstAuthAttempt, callback)) event.preventDefault();
      else noteInConsole(wc, `${originOf(details.url)} asked for a name and password, and went without.`);
    });
    wc.on('found-in-page', (_event, { requestId, activeMatchOrdinal, matches, finalUpdate }) => {
      if (!finalUpdate || page?.find?.request !== requestId) return;
      this.sendFound(entry.sessionId, { at: activeMatchOrdinal, of: matches });
    });
    const lookAgain = () => {
      if (!page?.find) return false;
      page.find = { ...page.find, request: -1, again: true };
      this.sendFound(entry.sessionId, null);
      return true;
    };
    let route = '';
    /** Runs until the app should have drawn its other page. */
    let drawing: ReturnType<typeof setTimeout> | undefined;
    const stopWaiting = () => { clearTimeout(drawing); drawing = undefined; };
    wc.on('did-navigate', (_event, url) => {
      stopWaiting();
      route = routeOf(url);
      lookAgain();
    });
    // An app that changes page itself: nothing says when it has drawn it.
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || routeOf(url) === route) return;
      route = routeOf(url);
      if (!lookAgain()) return;
      stopWaiting();
      drawing = setTimeout(() => {
        drawing = undefined;
        if (wc.isDestroyed() || !lookAgain() || !page?.find) return;
        // Else it goes on from the match it was on, if that is still there.
        wc.stopFindInPage('clearSelection');
        this.find(entry.sessionId, page.find.text);
      }, ROUTE_DRAWN_MS);
    });
    wc.on('did-stop-loading', () => { if (page?.find?.again && !drawing) this.find(entry.sessionId, page.find.text); });

    wc.on('context-menu', (_event, params) => {
      const items: MenuItemConstructorOptions[] = [];
      if (params.linkURL) {
        if (/^https?:/i.test(params.linkURL)) {
          items.push({ label: 'Open Link in System Browser', click: () => { shell.openExternal(params.linkURL).catch(() => {}); } });
        }
        // writeText returns a promise since Electron 44: a failed copy
        // mustn't become an unhandled rejection.
        items.push({ label: 'Copy Link Address', click: () => { clipboard.writeText(params.linkURL).catch(() => {}); } }, { type: 'separator' });
      }
      if (params.isEditable) {
        items.push(
          { role: 'cut', enabled: params.editFlags.canCut },
          { role: 'copy', enabled: params.editFlags.canCopy },
          { role: 'paste', enabled: params.editFlags.canPaste },
          { role: 'selectAll' },
          { type: 'separator' },
        );
      } else if (params.selectionText) {
        items.push({ role: 'copy' }, { type: 'separator' });
      }
      items.push(
        { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: 'Reload', click: () => wc.reload() },
        { type: 'separator' },
        { label: 'Inspect Element', click: () => wc.inspectElement(params.x, params.y) },
      );
      const win = this.window;
      if (win && !win.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: win });
    });
  }

  private updateState(entry: Entry, kind: PreviewPageKind, patch: Partial<PreviewPageState>): void {
    // A closing page can still fire events; don't resurrect it in the UI.
    if (this.entries.get(entry.sessionId) !== entry) return;
    const page = kind === 'user' ? entry.user : entry.agent;
    if (!page) return;
    const wc = kind === 'user' ? entry.user!.view.webContents : entry.agent!.win.webContents;
    const history = wc.isDestroyed() ? null : wc.navigationHistory;
    page.state = {
      ...page.state,
      ...patch,
      canGoBack: history?.canGoBack() ?? false,
      canGoForward: history?.canGoForward() ?? false,
    };
    this.sendState(entry.sessionId, kind, page.state);
  }

  private sendState(sessionId: string, kind: PreviewPageKind, state: PreviewPageState | null): void {
    const win = this.window;
    if (win && !win.isDestroyed()) win.webContents.send(IPC.PREVIEW_STATE, sessionId, kind, state);
  }

  private pageContents(sessionId: string, kind: PreviewPageKind): WebContents | null {
    const entry = this.entries.get(sessionId);
    const wc = kind === 'user' ? entry?.user?.view.webContents : entry?.agent?.win.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  private runCommand(wc: WebContents, command: PreviewCommand): void {
    switch (command) {
      case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
      case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
      case 'reload': wc.reload(); break;
      case 'hardReload': wc.reloadIgnoringCache(); break;
      case 'stop': wc.stop(); break;
      case 'devtools':
        if (wc.isDevToolsOpened()) wc.closeDevTools();
        else wc.openDevTools({ mode: 'detach' });
        break;
    }
  }

  // ─── Renderer requests ───

  /** Load a URL the user typed or clicked. Throws a readable reason when the
   *  URL isn't allowed; load errors show up in the page state instead. */
  navigate(sessionId: string, worktreePath: string, repoPath: string, kind: PreviewPageKind, input: string): void {
    const url = typedFileUrl(input, worktreePath) ?? normalizeTypedUrl(input);
    if (!url) throw new Error(`"${input}" isn't a web address. Try something like localhost:3000.`);
    const check = checkNavigation(url, kind, worktreePath);
    if (!check.ok) throw new Error(check.reason);
    const entry = this.ensureEntry(sessionId, worktreePath, repoPath);
    if (kind === 'user') {
      this.ensureUserPage(entry).view.webContents.loadURL(url).catch(() => { /* did-fail-load reports it */ });
      return;
    }
    const page = this.ensureAgentPage(entry);
    void this.warmUpAgentPage(entry, page).then(() => {
      if (!page.win.isDestroyed()) page.win.webContents.loadURL(url).catch(() => { /* did-fail-load reports it */ });
    });
  }

  command(sessionId: string, kind: PreviewPageKind, command: PreviewCommand): void {
    const wc = this.pageContents(sessionId, kind);
    if (kind === 'user' && command === 'stop') this.entries.get(sessionId)?.user?.logins.drop();
    if (wc) this.runCommand(wc, command);
  }

  /** Your answer to what a site asked your page (PreviewPageState.login). */
  answerLogin(sessionId: string, id: number, signIn: { username: string; password: string } | null): void {
    this.entries.get(sessionId)?.user?.logins.answer(id, signIn);
  }

  /** Show your page at `bounds` (CSS pixels in the window), or hide it.
   *  `giveBack`: it gets the keyboard again if it had it when hidden. */
  setViewport(sessionId: string, bounds: PreviewBounds | null, giveBack = false): void {
    const entry = this.entries.get(sessionId);
    // The renderer only places a page it has seen state for.
    if (!entry) return;
    entry.viewport = bounds;
    if (bounds) {
      // Only one conversation's page is ever on screen.
      for (const other of this.entries.values()) {
        if (other !== entry && other.user?.visible) this.applyViewport(other, null);
      }
    }
    this.applyViewport(entry, bounds, giveBack);
  }

  private applyViewport(entry: Entry, bounds: PreviewBounds | null, giveBack = false): void {
    const page = entry.user;
    if (!page) return;
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      // The renderer measures in CSS pixels; views are placed in window
      // pixels, which differ when Grove's UI is zoomed.
      const win = this.window;
      const zoom = win && !win.isDestroyed() ? win.webContents.getZoomFactor() : 1;
      page.view.setBounds({
        x: Math.round(bounds.x * zoom),
        y: Math.round(bounds.y * zoom),
        width: Math.round(bounds.width * zoom),
        height: Math.round(bounds.height * zoom),
      });
      if (!page.visible) {
        page.view.setVisible(true);
        page.visible = true;
        // Not while another app is in front: this could bring Grove over it.
        if (giveBack && page.hadKeyboard && win?.isFocused()) page.view.webContents.focus();
        page.hadKeyboard = false;
      }
    } else if (page.visible) {
      // Hand focus back to Grove so typing doesn't go to a hidden page.
      const win = this.window;
      if (page.view.webContents.isFocused() && win && !win.isDestroyed()) {
        page.hadKeyboard = true;
        // Into this panel, not the message box it may have been in before.
        win.webContents.send(IPC.PREVIEW_KEY, entry.sessionId, { action: 'left' } satisfies PreviewKeyForward);
        win.webContents.focus();
      }
      page.view.setVisible(false);
      page.visible = false;
    }
  }

  /** Put the keyboard in your page: it is a view of its own, which Tab in
   *  Grove never reaches. Only while it's on screen, so typing can't go to a
   *  hidden page, and not while another app is in front, as in applyViewport.
   *  False says it stayed in Grove. */
  focusPage(sessionId: string): boolean {
    const page = this.entries.get(sessionId)?.user;
    if (!page?.visible || page.view.webContents.isDestroyed() || !this.window?.isFocused()) return false;
    page.view.webContents.focus();
    return true;
  }

  /** Find text in your page: null closes the search and leaves the match
   *  selected. Chromium takes the same text asked for again as a step, so
   *  that is only passed on for one, or for a page that is new. */
  find(sessionId: string, text: string | null, step?: 'next' | 'previous'): void {
    const page = this.entries.get(sessionId)?.user;
    const wc = page?.view.webContents;
    if (!page || !wc || wc.isDestroyed()) return;
    if (!text) {
      page.find = null;
      wc.stopFindInPage(text === null ? 'keepSelection' : 'clearSelection');
      this.sendFound(sessionId, null);
      return;
    }
    const again = page.find?.again ?? false;
    const going = page.find?.text === text && !again;
    if (page.state.crashed || (going && !step)) return;
    page.find = { text, request: wc.findInPage(text, { findNext: !going, forward: step !== 'previous' }), again: again && page.state.loading };
  }

  private sendFound(sessionId: string, found: PreviewFound | null): void {
    const win = this.window;
    if (win && !win.isDestroyed()) win.webContents.send(IPC.PREVIEW_FOUND, sessionId, found);
  }

  /** A picture of your page while it's on screen, for the renderer to show
   *  in its place while an overlay covers it. */
  async snapshot(sessionId: string): Promise<string | null> {
    const page = this.entries.get(sessionId)?.user;
    if (!page?.visible || page.view.webContents.isDestroyed()) return null;
    try {
      const img = await page.view.webContents.capturePage();
      return img.isEmpty() ? null : `data:image/jpeg;base64,${img.toJPEG(90).toString('base64')}`;
    } catch {
      return null;
    }
  }

  async agentFrame(sessionId: string, sinceVersion: number): Promise<{ version: number; dataUrl: string } | null> {
    const page = this.entries.get(sessionId)?.agent;
    if (!page || page.win.isDestroyed() || !page.state.url) return null;
    const version = page.frameVersion;
    if (version === sinceVersion) return null;
    try {
      const img = await page.win.webContents.capturePage();
      if (img.isEmpty()) return null;
      return { version, dataUrl: `data:image/jpeg;base64,${img.toJPEG(80).toString('base64')}` };
    } catch {
      return null;
    }
  }

  getState(sessionId: string): { user: PreviewPageState | null; agent: PreviewPageState | null } {
    const entry = this.entries.get(sessionId);
    return { user: entry?.user?.state ?? null, agent: entry?.agent?.state ?? null };
  }

  getStates(): Record<string, { user: PreviewPageState | null; agent: PreviewPageState | null }> {
    const all: Record<string, { user: PreviewPageState | null; agent: PreviewPageState | null }> = {};
    for (const id of this.entries.keys()) all[id] = this.getState(id);
    return all;
  }

  // ─── Agent tools ───

  /** The operations the agent's browser tools call, bound to a conversation. */
  operationsFor(sessionId: string, worktreePath: string, repoPath: string): PreviewOperations {
    const run = <T>(what: string, signal: AbortSignal | undefined, fn: (call: PreviewCall) => Promise<T>, action?: string) =>
      this.serial(sessionId, what, fn, { action, signal });
    return {
      open: (opts, signal) => run('Opening the page', signal, (call) => this.agentOpen(sessionId, worktreePath, repoPath, opts, call)),
      screenshot: (signal) => run('The screenshot', signal, (call) => this.agentScreenshot(sessionId, call)),
      read: (opts, signal) => run('Reading the page', signal, (call) => this.agentRead(sessionId, opts, call)),
      logs: (opts, signal) => run('Reading the log', signal, async () => this.agentLogs(sessionId, opts)),
      click: (target, opts, signal) => run('The click', signal, (call) => this.agentClick(sessionId, target, opts ?? {}, call), 'The click'),
      type: (target, text, opts, signal) => run('Typing', signal, (call) => this.agentType(sessionId, target, text, opts, call), 'The text'),
      evaluate: (script, signal) => run('The script', signal, (call) => this.agentEval(sessionId, script, call), 'The script'),
      network: (opts, signal) => run('Reading the requests', signal, () => this.agentNetwork(sessionId, opts)),
      emulate: (opts, signal) => run('Changing the device settings', signal, (call) => this.agentEmulate(sessionId, opts, call)),
      hover: (target, signal) => run('The hover', signal, (call) => this.agentHover(sessionId, target, call), 'The mouse move'),
      pressKey: (key, opts, signal) => run('The key press', signal, (call) => this.agentPressKey(sessionId, key, opts ?? {}, call), 'The key press'),
    };
  }

  /**
   * Run one tool call at a time per conversation, in call order: the agent
   * may send several at once (say an open and a screenshot), and each must
   * see the page the previous one left. A call that takes longer than
   * ACTION_TIMEOUT_MS fails so the agent's turn can't stall on a stuck page.
   * One that fails for that, for Stop or for a closed page is cancelled: it
   * waits for and sends nothing more, so the next never runs beside it.
   */
  private serial<T>(sessionId: string, what: string, fn: (call: PreviewCall) => Promise<T>, { action, signal }: { action?: string; signal?: AbortSignal } = {}): Promise<T> {
    const call = new PreviewCall(action);
    const calls = this.calls.get(sessionId) ?? new Set<PreviewCall>();
    this.calls.set(sessionId, calls.add(call));
    const onAbort = () => call.cancel('The agent stopped waiting for this call.');
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const result = previous.then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        call.check();
        timer = setTimeout(() => call.cancel(`${what} took longer than ${ACTION_TIMEOUT_MS / 1000}s. The page may be stuck in a long script or request.`), ACTION_TIMEOUT_MS);
        return await call.wait(fn(call));
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        calls.delete(call);
        if (calls.size === 0 && this.calls.get(sessionId) === calls) this.calls.delete(sessionId);
      }
    });
    this.queues.set(sessionId, result.catch(() => {}));
    return result;
  }

  /** The agent's page with something loaded on a URL it's allowed to act on. */
  private requireAgentPage(sessionId: string): AgentPage {
    const entry = this.entries.get(sessionId);
    const page = entry?.agent;
    if (!entry || !page || page.win.isDestroyed() || !page.state.url) {
      throw new Error('No page is open. Open one first with preview_open.');
    }
    if (page.state.crashed) throw new Error('The page crashed. Reload it with preview_open (no url).');
    const check = checkNavigation(page.state.url, 'agent', entry.worktreePath);
    if (!check.ok) throw new Error(`The page is on ${page.state.url}, which the agent's browser can't act on. ${check.reason}`);
    return page;
  }

  /** The agent's page for a tool that looks at it or acts on it, once the
   *  address it is going to is there: not the page before, nor half of it. */
  private async readyAgentPage(sessionId: string, call: PreviewCall): Promise<AgentPage> {
    const page = this.entries.get(sessionId)?.agent;
    const wc = page?.win.webContents;
    if (page && wc && !wc.isDestroyed() && wc.isLoading() && (page.goingTo || page.loadWaitedFor !== page.loadsStarted)) {
      const load = page.loadsStarted;
      await call.wait(this.waitForStop(wc, READY_MS));
      page.loadWaitedFor = load;
      // Nothing says that a load which turned out to be a download has ended
      // while the page itself still loads. Then a script isn't held.
      if (page.goingTo && !page.state.crashed) {
        page.ensureDebugger();
        const held = !(await call.wait(within(wc.debugger.sendCommand('Runtime.evaluate', { expression: '1' }).catch(() => {}), ANSWER_MS)));
        if (held && page.goingTo) throw new Error(`The page is still going to ${page.goingTo}, whose server hasn't answered yet. Try again in a moment, or open another address.`);
        page.goingTo = null;
      }
    }
    return this.requireAgentPage(sessionId);
  }

  /**
   * A new agent page gets its renderer on its first load, and the DevTools
   * protocol only starts reporting requests once it has one: the first
   * page's own scripts, styles and images would be missing from
   * preview_network. So a new page loads a blank page first and waits for
   * the protocol. The blank page isn't shown as the page's address, and
   * once a real page commits it's cleared from history, so Back doesn't go
   * there. preview_open and the Preview tab's address bar both come here.
   */
  private warmUpAgentPage(entry: Entry, page: AgentPage): Promise<void> {
    if (page.warmUp) return page.warmUp;
    const wc = page.win.webContents;
    if (wc.getURL()) return Promise.resolve();
    page.warmingUp = true;
    const committed = (_e: unknown, url: string) => {
      if (url === 'about:blank') return;
      wc.off('did-navigate', committed);
      page.warmingUp = false;
      if (wc.isDestroyed()) return;
      wc.navigationHistory.clear();
      this.updateState(entry, 'agent', {});
    };
    wc.on('did-navigate', committed);
    page.warmUp = (async () => {
      await wc.loadURL('about:blank').catch(() => {});
      await within(page.devtoolsReady, 2000);
    })();
    return page.warmUp;
  }

  private noteAction(sessionId: string, text: string): void {
    const entry = this.entries.get(sessionId);
    if (entry?.agent) this.updateState(entry, 'agent', { lastAction: { text, at: Date.now() } });
  }

  private async agentOpen(sessionId: string, worktreePath: string, repoPath: string, opts: { url?: string; width?: number; height?: number }, call: PreviewCall): Promise<string> {
    const started = Date.now();
    const entry = this.ensureEntry(sessionId, worktreePath, repoPath);
    const existing = entry.agent && !entry.agent.win.isDestroyed() ? entry.agent : null;

    let url: string | null = null;
    if (opts.url) {
      const raw = opts.url.trim();
      // A path like "/settings" opens on the current page's server.
      url = raw.startsWith('/') && existing?.state.url && /^https?:/.test(existing.state.url)
        ? new URL(raw, existing.state.url).href
        : normalizeTypedUrl(raw);
      if (!url) throw new Error(`"${opts.url}" isn't a URL. Use something like http://localhost:5173/.`);
      const check = checkNavigation(url, 'agent', entry.worktreePath);
      if (!check.ok) throw new Error(check.reason);
    } else if (!existing?.state.url) {
      throw new Error('No page is open yet. Pass a url, like http://localhost:5173/.');
    }

    let page = this.ensureAgentPage(entry);
    await call.wait(this.warmUpAgentPage(entry, page));
    if (opts.width || opts.height) {
      const width = clamp(opts.width ?? page.state.size!.width, AGENT_MIN_SIZE.width, AGENT_MAX_SIZE.width);
      const height = clamp(opts.height ?? page.state.size!.height, AGENT_MIN_SIZE.height, AGENT_MAX_SIZE.height);
      page.win.setContentSize(width, height);
      this.updateState(entry, 'agent', { size: { width, height } });
    }

    page.ensureDebugger();
    const mark = page.log.lastSeq;
    const target = url ?? page.state.url;
    this.noteAction(sessionId, url ? `Opened ${url}` : 'Reloaded the page');
    let note = '';
    let shown = page.loadsShown;
    let timedOut = !(await this.loadAgentPage(call, page, mark, target, !url, LOAD_TIMEOUT_MS));
    if (timedOut && !(await call.wait(this.answers(page)))) {
      if (page.loadsShown !== shown) {
        note = 'It doesn\'t answer: a script in it may be running without end.';
      } else {
        // The old page is stuck and the new one can't take its place. That
        // would go on for every address, so start over in a new page.
        note = 'The page before it had stopped answering (a script in it may run without end), so Grove closed it and opened this one in a new page.';
        entry.agent = null;
        page.win.destroy();
        page = this.ensureAgentPage(entry, page);
        await call.wait(this.warmUpAgentPage(entry, page));
        shown = page.loadsShown;
        const left = ACTION_TIMEOUT_MS - (Date.now() - started) - 3000;
        timedOut = !(await this.loadAgentPage(call, page, mark, target, false, Math.min(LOAD_TIMEOUT_MS, left)));
      }
    }
    await call.wait(sleep(SETTLE_MS));
    const size = page.state.size!;
    const cameUp = page.loadsShown !== shown;
    if (timedOut && cameUp) page.loadWaitedFor = page.loadsStarted;
    const soFar = !cameUp ? ' Its server hasn\'t answered yet. Look again in a moment: opening it again would start over.'
      : note ? '' : ' What it shows so far can be used.';
    const lead = timedOut
      ? `Still loading ${target} after ${Math.round((Date.now() - started) / 1000)}s.${soFar}`
      : `Opened ${page.state.url || target}${page.state.title ? ` ("${page.state.title}")` : ''} at ${size.width}×${size.height}.`;
    return [lead, note, this.newProblems(page, mark)].filter(Boolean).join('\n');
  }

  /** Load `target` (or reload the page) and wait for it, up to `ms`: false
   *  when it is still loading then. Throws when it can't load. */
  private async loadAgentPage(call: PreviewCall, page: AgentPage, mark: number, target: string, reload: boolean, ms: number): Promise<boolean> {
    call.check();
    const wc = page.win.webContents;
    let stopWaiting: (() => void) | undefined;
    const load = !reload ? wc.loadURL(target) : new Promise<void>((resolve, reject) => {
      const done = () => { cleanup(); resolve(); };
      const fail = (_e: unknown, code: number, description: string, _u: string, isMainFrame: boolean) => {
        if (isMainFrame && code !== ERR_ABORTED) { cleanup(); reject(new Error(`${description} (${code})`)); }
      };
      const cleanup = () => { wc.off('did-finish-load', done); wc.off('did-fail-load', fail); };
      stopWaiting = cleanup;
      wc.on('did-finish-load', done);
      wc.on('did-fail-load', fail);
      wc.reload();
    });

    try {
      return await call.wait(within(load, ms));
    } catch (e) {
      call.check();
      const message = errorText(e);
      if (!isAborted(message)) {
        const hint = /ERR_CONNECTION_REFUSED/.test(message) ? ' Nothing is listening there. Is the dev server running?' : '';
        // A blocked redirect only shows up as ERR_FAILED; the log says why.
        throw new Error([`Couldn't load ${target}: ${message}.${hint}`, this.newProblems(page, mark)].filter(Boolean).join('\n'), { cause: e });
      }
      // The page moved on (a script redirect) before it finished loading.
      // Wait for wherever it went; a blocked redirect leaves it where it was.
      return await call.wait(this.waitForStop(wc, ms));
    } finally {
      stopWaiting?.();
    }
  }

  /** Whether the page still runs scripts: one stuck in an endless one
   *  doesn't. Asked through its frame, not the DevTools protocol, which says
   *  nothing while the next address has yet to come up (goingTo): a slow
   *  server would pass for a stuck page. */
  private async answers(page: AgentPage): Promise<boolean> {
    const wc = page.win.webContents;
    let onCameUp!: () => void;
    // The page asked goes away with the question when the next one comes up.
    const cameUp = new Promise<void>((resolve) => { onCameUp = resolve; wc.once('did-navigate', onCameUp); });
    try {
      return await within(Promise.race([wc.mainFrame.executeJavaScript('1'), cameUp]), ANSWER_MS);
    } catch {
      // It refused the script, so it isn't stuck in one.
      return true;
    } finally {
      if (!wc.isDestroyed()) wc.off('did-navigate', onCameUp);
    }
  }

  private async agentScreenshot(sessionId: string, call: PreviewCall): Promise<PreviewScreenshot> {
    const page = await this.readyAgentPage(sessionId, call);
    const img: NativeImage = await page.win.webContents.capturePage();
    if (img.isEmpty()) throw new Error('The page has not drawn anything yet. Try again in a moment.');
    const { width, height } = img.getSize();
    let data = img.toPNG();
    let mimeType: PreviewScreenshot['mimeType'] = 'image/png';
    if (data.length > MAX_PNG_BYTES) {
      data = img.toJPEG(80);
      mimeType = 'image/jpeg';
    }
    this.noteAction(sessionId, 'Took a screenshot');
    return { data, mimeType, width, height, url: page.state.url };
  }

  private async agentRead(sessionId: string, opts: { selector?: string; maxChars?: number }, call: PreviewCall): Promise<string> {
    const page = await this.readyAgentPage(sessionId, call);
    const maxChars = clamp(opts.maxChars ?? DEFAULT_READ_CHARS, 500, 100_000);
    const res = await this.withDebugger(call, page, (send) => runInPage<PageReadResult>(send, readScript({ selector: opts.selector, maxChars })));
    if (!res.ok) throw new Error(res.error ?? 'Could not read the page.');
    this.noteAction(sessionId, opts.selector ? `Read ${opts.selector}` : 'Read the page');
    const parts = [`URL: ${res.url}`, `Title: ${res.title || '(none)'}`, ...(page.state.loading ? ['[Still loading, so more may come. Read it again in a moment.]'] : []), '', res.text || '(no visible text)'];
    if (res.truncated) parts.push(`\n[Text cut at ${maxChars} characters. Pass a selector or a larger maxChars to see more.]`);
    if (res.controls.length > 0) parts.push('', 'Controls:', ...res.controls.map((c) => `- ${c}`));
    if (res.moreControls > 0) parts.push(`[${res.moreControls} more not listed. Pass a selector to read one part of the page.]`);
    if (res.inner) parts.push('', 'preview_click, preview_type and selectors don\'t reach into frames and web components; preview_eval can.');
    if (res.otherFrames > 0) parts.push('', `[${res.otherFrames === 1 ? '1 frame' : `${res.otherFrames} frames`} not read, from another site or sandboxed. A screenshot shows ${res.otherFrames === 1 ? 'it' : 'them'}.]`);
    return parts.join('\n');
  }

  private agentLogs(sessionId: string, opts: { errorsOnly?: boolean; all?: boolean }): string {
    const page = this.entries.get(sessionId)?.agent;
    if (!page || page.win.isDestroyed()) throw new Error('No page is open. Open one first with preview_open.');
    let entries;
    let dropped = 0;
    if (opts.all) {
      entries = page.log.all();
      page.log.takeUnread();
    } else {
      ({ entries, dropped } = page.log.takeUnread());
    }
    const text = formatLogEntries(entries, { errorsOnly: opts.errorsOnly });
    const note = dropped > 0 ? `(${dropped} older entries were dropped before they could be read.)\n` : '';
    if (!text) return `${note}No ${opts.errorsOnly ? 'errors' : 'console or network messages'}${opts.all ? '' : ' since the last check'}.`;
    return note + text;
  }

  private async agentClick(sessionId: string, target: PreviewTarget, opts: { dialogs?: 'accept' | 'dismiss' }, call: PreviewCall): Promise<string> {
    const page = await this.readyAgentPage(sessionId, call);
    const mark = page.log.lastSeq;
    const before = this.loadMark(page);
    const found = await this.withDialogAnswer(call, page, opts.dialogs, async () => {
      const spot = await this.withDebugger(call, page, async (send) => {
        const first = await runInPage<LocateResult>(send, locateScript(target, 'click'));
        if (!first.ok) throw new Error(first.error);
        let at = { x: first.x, y: first.y };
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
        // Moving the mouse can move the element: a tooltip or hover style
        // elsewhere goes away and the layout shifts. Find it again. Hovering
        // can also change the element itself (Following shows Unfollow), so
        // if it can't be found now, click where it was.
        const now = await runInPage<LocateResult>(send, locateScript(target, 'click'));
        if (now.ok && (now.x !== at.x || now.y !== at.y)) {
          at = { x: now.x, y: now.y };
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
        }
        // Together, so a call that ends early can't leave the button held down.
        call.sending('The click');
        await Promise.all([
          send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 }),
          send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', buttons: 0, clickCount: 1 }),
        ]);
        // Never as clicked when it may well not have reacted.
        const { description, gotBy } = first;
        return { ...first, what: gotBy && !gotBy.control ? `${gotBy.description} around ${description}` : description };
      });
      this.noteAction(sessionId, `Clicked ${spot.what}`);
      await this.settle(call, page, before);
      return spot;
    });
    const { gotBy } = found;
    const through = !gotBy ? '' : gotBy.control
      ? `The mouse goes through it, so ${gotBy.description} around it got the click.`
      : `${found.description} doesn't get the mouse itself (pointer-events: none?), so this may have done nothing. Check before you go on.`;
    return [`Clicked ${found.what}${firstOf(found.matches)}.`, through, this.pageLine(page), this.newProblems(page, mark)].filter(Boolean).join('\n');
  }

  private async agentType(sessionId: string, target: PreviewTarget, text: string, opts: { clear?: boolean; submit?: boolean; dialogs?: 'accept' | 'dismiss' }, call: PreviewCall): Promise<string> {
    const page = await this.readyAgentPage(sessionId, call);
    const mark = page.log.lastSeq;
    const clear = opts.clear !== false;
    const before = this.loadMark(page);
    const { what, notes } = await this.withDialogAnswer(call, page, opts.dialogs, async () => {
      const typed = await this.withDebugger(call, page, async (send) => {
        const locate = async (purpose: 'look' | 'type' | 'typed') => {
          const res = await runInPage<LocateResult>(send, locateScript(target, purpose, clear, text));
          if (!res.ok) throw new Error(res.error);
          return res;
        };
        // Look first: the script that types can set the value itself, and a
        // stuck page would run it long after the call ended.
        const field = await locate('look');
        const sets = field.sets === true;
        if (sets) call.sending('The text');
        const loads = page.loadsStarted;
        const found = await locate('type');
        if (sets) {
          // The script already picked the option or set the value.
        } else if (text) {
          call.sending('The text');
          // Replaces the selection the script made when clearing.
          await send('Input.insertText', { text });
        } else if (clear) {
          call.sending('The text');
          await this.pressKey(send, 'Backspace', 8);
        }
        const verb = found.selected !== undefined ? `Chose "${found.selected}" in`
          : !text && clear ? 'Cleared'
            : `${sets ? 'Put' : 'Typed'} ${JSON.stringify(text.length > 80 ? text.slice(0, 80) + '…' : text)} into`;
        // Before Enter, which can take the field away.
        const after = await locate('typed').catch(() => null);
        call.check();
        // A field that submits itself (a sign-in code): Enter would land on
        // the page it went to.
        const left = page.loadsStarted !== loads;
        const enter = !!opts.submit && !left;
        if (enter) {
          call.sending('Enter');
          await this.pressKey(send, 'Enter', 13, '\r');
        }
        return {
          what: `${verb} ${found.description}${firstOf(found.matches)}${enter ? ' and pressed Enter' : ''}`,
          notes: [
            left ? '' : fieldHolds(field, after, clear, text),
            opts.submit && left ? 'The page went to another address by itself once the field was filled in, so Enter was not pressed.' : '',
          ],
        };
      });
      this.noteAction(sessionId, typed.what);
      await this.settle(call, page, before);
      return typed;
    });
    return [`${what}.`, ...notes, this.pageLine(page), this.newProblems(page, mark)].filter(Boolean).join('\n');
  }

  private async agentHover(sessionId: string, target: PreviewTarget, call: PreviewCall): Promise<string> {
    const page = await this.readyAgentPage(sessionId, call);
    const mark = page.log.lastSeq;
    const before = this.loadMark(page);
    // A mouseover handler can open a dialog: the lasting connection answers it.
    const found = await this.withDialogAnswer(call, page, undefined, () => this.withDebugger(call, page, async (send) => {
      const spot = await runInPage<LocateResult>(send, locateScript(target, 'hover'));
      if (!spot.ok) throw new Error(spot.error);
      call.sending('The mouse move');
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x, y: spot.y });
      return spot;
    }));
    this.noteAction(sessionId, `Hovered over ${found.description}`);
    await this.settle(call, page, before);
    return [`The mouse is over ${found.description}${firstOf(found.matches)}.${found.gotBy ? ` ${found.gotBy.description} around it gets the mouse there.` : ''} A screenshot shows any tooltip or hover menu.`, this.pageLine(page), this.newProblems(page, mark)].filter(Boolean).join('\n');
  }

  private async agentPressKey(sessionId: string, key: string, opts: { dialogs?: 'accept' | 'dismiss' }, call: PreviewCall): Promise<string> {
    const press = parseKeyPress(key);
    const page = await this.readyAgentPage(sessionId, call);
    const mark = page.log.lastSeq;
    const before = this.loadMark(page);
    const focus = await this.withDialogAnswer(call, page, opts.dialogs, async () => {
      const focused = await this.withDebugger(call, page, async (send) => {
        const where = await runInPage<string>(send, focusedScript());
        call.sending('The key press');
        // Together, so a call that ends early can't leave a key held down.
        await Promise.all(keyPressEvents(press).map((event) => send('Input.dispatchKeyEvent', event)));
        return where;
      });
      this.noteAction(sessionId, `Pressed ${press.label}`);
      await this.settle(call, page, before);
      return focused;
    });
    return [`Pressed ${press.label} in ${focus}.`, this.pageLine(page), this.newProblems(page, mark)].filter(Boolean).join('\n');
  }

  private async agentEval(sessionId: string, script: string, call: PreviewCall): Promise<string> {
    const page = await this.readyAgentPage(sessionId, call);
    const mark = page.log.lastSeq;
    const before = this.loadMark(page);
    const oneLine = script.replace(/\s+/g, ' ').trim();
    this.noteAction(sessionId, `Ran ${JSON.stringify(oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine)}`);
    const value = await this.withDialogAnswer(call, page, undefined, async () => {
      call.sending('The script');
      const result = await this.withDebugger(call, page, (send) => evaluateInPage(send, script));
      await this.settle(call, page, before);
      return result;
    });
    return [`Result: ${value}`, this.pageLine(page), this.newProblems(page, mark)].filter(Boolean).join('\n');
  }

  private async agentEmulate(sessionId: string, changes: Partial<PreviewEmulation>, call: PreviewCall): Promise<string> {
    const page = this.requireAgentPage(sessionId);
    const before = this.loadMark(page);
    const wc = page.win.webContents;
    page.ensureDebugger();
    // Settings set over a connection made just for this call would end with it.
    if (!wc.debugger.isAttached()) throw new Error('Grove couldn\'t connect to the page to change its settings. Reload it with preview_open (no url) and try again.');
    const given: Partial<PreviewEmulation> = {};
    if (changes.colorScheme !== undefined) given.colorScheme = changes.colorScheme;
    if (changes.reducedMotion !== undefined) given.reducedMotion = changes.reducedMotion;
    if (changes.network !== undefined) given.network = changes.network;
    if (changes.cpuSlowdown !== undefined) given.cpuSlowdown = clamp(changes.cpuSlowdown, 1, CPU_SLOWDOWN_MAX);
    const next: PreviewEmulation = { ...page.emulation, ...given };
    // Kept in step command by command, so if one fails partway the record
    // (sent again on reconnect) and the badges match what the page has.
    const applied: PreviewEmulation = { ...page.emulation };
    let done = false;
    try {
      for (const { method, params, sets } of emulationCommands(next)) {
        call.check();
        await call.wait(wc.debugger.sendCommand(method, params));
        Object.assign(applied, Object.fromEntries(sets.map((key) => [key, next[key]])));
      }
      done = true;
    } finally {
      page.emulation = applied;
      // The bar under the agent's page shows the settings that differ.
      const entry = this.entries.get(sessionId);
      if (entry) {
        this.updateState(entry, 'agent', {
          emulation: isDefaultEmulation(applied) ? null : { ...applied },
          ...(done && Object.keys(given).length > 0 ? { lastAction: { text: emulationAction(given), at: Date.now() } } : {}),
        });
      }
    }
    await this.settle(call, page, before);
    const reload = given.network && given.network !== 'none'
      ? 'The network setting applies to new requests: reload the page (preview_open with no url) to load it that way.'
      : '';
    return [`The page now runs with:\n${describeEmulation(next)}`, reload, 'These stay until you change them or the page closes.'].filter(Boolean).join('\n');
  }

  private async agentNetwork(sessionId: string, opts: { id?: string; filter?: string; include?: 'api' | 'all'; limit?: number }): Promise<string> {
    const page = this.entries.get(sessionId)?.agent;
    if (!page || page.win.isDestroyed()) throw new Error('No page is open. Open one first with preview_open.');
    const wc = page.win.webContents;
    const send: DevToolsSend | null = wc.debugger.isAttached() ? (method, params) => wc.debugger.sendCommand(method, params) : null;
    if (!opts.id?.trim()) {
      const list = formatRequestList(page.network.list(opts), { pageUrl: page.state.url, filter: opts.filter, include: opts.include });
      return send ? list : `${list}\n(New requests aren't being recorded: Grove lost its connection to the page. Reload it with preview_open, no url.)`;
    }
    const req = page.network.get(opts.id);
    if (!req) throw new Error(`No request ${opts.id.trim().startsWith('#') ? opts.id.trim() : `#${opts.id.trim()}`}. Call preview_network without id to list them; it keeps the last 300.`);
    const [request, response] = await Promise.all([this.requestBody(send, req), this.responseBody(send, page.network, req)]);
    return formatRequest(req, { request, response });
  }

  private async requestBody(send: DevToolsSend | null, req: NetworkRequest): Promise<BodyResult> {
    if (!req.hasPostData) return { kind: 'none' };
    if (req.postData !== undefined) return { kind: 'text', text: req.postData };
    if (!send) return { kind: 'unavailable', reason: 'not available (Grove lost its connection to the page)' };
    try {
      const res = await send('Network.getRequestPostData', { requestId: req.cdpId }) as { postData: string; base64Encoded?: boolean };
      const contentType = Object.entries(req.requestHeaders).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
      return decodeBody(res.postData, !!res.base64Encoded, contentType);
    } catch {
      return { kind: 'unavailable', reason: 'no longer available' };
    }
  }

  private async responseBody(send: DevToolsSend | null, network: PreviewNetwork, req: NetworkRequest): Promise<BodyResult> {
    if (req.type === 'WebSocket' || req.state === 'failed' || !network.holdsBody(req)) return { kind: 'none' };
    if (req.state === 'pending') return { kind: 'unavailable', reason: 'not finished yet' };
    // Chromium doesn't keep images' and fonts' bytes for DevTools, and the
    // agent couldn't read them anyway.
    if (req.mimeType && !isTextMime(req.mimeType)) return { kind: 'binary', bytes: contentLength(req.responseHeaders) };
    if (!send) return { kind: 'unavailable', reason: 'not available (Grove lost its connection to the page)' };
    try {
      const res = await send('Network.getResponseBody', { requestId: req.cdpId }) as { body: string; base64Encoded: boolean };
      return decodeBody(res.body, res.base64Encoded, req.mimeType);
    } catch { /* not in the buffer: see below */ }
    // A page's own HTML often isn't in the network buffer (it arrives before
    // the page's renderer reports), but the page still holds it.
    if (req.frameId && network.isLatestDocument(req)) {
      try {
        const res = await send('Page.getResourceContent', { frameId: req.frameId, url: req.url }) as { content: string; base64Encoded: boolean };
        return decodeBody(res.content, res.base64Encoded, req.mimeType);
      } catch { /* the frame has moved on */ }
    }
    return { kind: 'unavailable', reason: 'no longer available. The page drops bodies when it navigates away or its buffer fills; repeat the request and look again' };
  }

  private async pressKey(send: (method: string, params?: object) => Promise<unknown>, key: string, keyCode: number, text?: string): Promise<void> {
    const base = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    await Promise.all([
      send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(text ? { text, unmodifiedText: text } : {}) }),
      send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }),
    ]);
  }

  /** Real (trusted) input goes through the DevTools protocol, which works on
   *  an offscreen page without focus. The page's lasting connection (see
   *  wireDevTools: dialogs, network recording, device settings) is normally
   *  attached already; if that attach failed, this one lasts only for the
   *  action. Nothing is sent once the call has ended, and no script once the
   *  page goes elsewhere: that would run in the page after it. */
  private async withDebugger<T>(call: PreviewCall, page: AgentPage, fn: (send: DevToolsSend) => Promise<T>): Promise<T> {
    call.check();
    const dbg = page.win.webContents.debugger;
    const loads = page.loadsStarted;
    const attachedHere = !dbg.isAttached();
    if (attachedHere) dbg.attach('1.3');
    try {
      return await fn(async (method, params) => {
        call.check();
        if (method === 'Runtime.evaluate' && (page.goingTo || page.loadsStarted !== loads)) throw new Error(PAGE_LEFT);
        return call.wait(dbg.sendCommand(method, params));
      });
    } finally {
      if (attachedHere && dbg.isAttached()) {
        try { dbg.detach(); } catch { /* already gone */ }
      }
    }
  }

  /** Answer dialogs the action opens as asked, then go back to OK. Not after
   *  an action that ended early: the dialog it opens may still come. */
  private async withDialogAnswer<T>(call: PreviewCall, page: AgentPage, answer: 'accept' | 'dismiss' | undefined, fn: () => Promise<T>): Promise<T> {
    page.ensureDebugger();
    // What an action that ended early sent goes first, with its own answer.
    if (page.dialogsOf?.ended && page.dialogAnswer === 'dismiss') await this.withDebugger(call, page, (send) => runInPage(send, '1'));
    page.dialogsOf = call;
    page.dialogAnswer = answer ?? 'accept';
    try {
      return await fn();
    } finally {
      if (!call.ended) {
        page.dialogsOf = null;
        page.dialogAnswer = 'accept';
      }
    }
  }

  /** What the page was loading when an action began, for settle. */
  private loadMark(page: AgentPage): { loading: boolean; loads: number } {
    return { loading: page.win.webContents.isLoading(), loads: page.loadsStarted };
  }

  /** Wait for whatever the action started: a navigation, then a short pause.
   *  Not for a page that was loading `before` it already: an image that never
   *  arrives would hold up every action. */
  private async settle(call: PreviewCall, page: AgentPage, before: { loading: boolean; loads: number }): Promise<void> {
    const wc = page.win.webContents;
    await call.wait(sleep(SETTLE_MS));
    if (wc.isDestroyed() || !wc.isLoading()) return;
    if (before.loading && page.loadsStarted === before.loads) return;
    await call.wait(this.waitForStop(wc, LOAD_TIMEOUT_MS));
    await call.wait(sleep(SETTLE_MS));
  }

  /** True once the page stops loading, false if it's still loading after `ms`. */
  private async waitForStop(wc: WebContents, ms: number): Promise<boolean> {
    if (wc.isDestroyed() || !wc.isLoading()) return true;
    let onStop: (() => void) | undefined;
    const stopped = new Promise<void>((resolve) => { onStop = resolve; wc.once('did-stop-loading', onStop); });
    try {
      return await within(stopped, ms);
    } finally {
      if (onStop && !wc.isDestroyed()) wc.off('did-stop-loading', onStop);
    }
  }

  private pageLine(page: AgentPage): string {
    return `Page: ${page.state.url}${page.state.title ? ` ("${page.state.title}")` : ''}${page.state.loading ? ' (still loading)' : ''}`;
  }

  /** Errors, dialogs and blocked loads logged since `mark`, as a short note
   *  for the action's result. */
  private newProblems(page: AgentPage, mark: number): string {
    const problems = page.log.since(mark).filter((e) => e.level === 'error' || e.kind === 'page');
    if (problems.length === 0) return '';
    const shown = problems.slice(-5);
    const more = problems.length > shown.length ? ` (last ${shown.length} shown; preview_logs has the rest)` : '';
    return `New in the page's log${more}:\n${formatLogEntries(shown)}`;
  }
}

export const previewManager = new PreviewManager();
