# Grove Bench - Multi-Agent Git Worktree Orchestrator

> Design Document v0.3
>
> v0.3 changes: Switched UI framework from React to Svelte 5. Replaced React hooks with Svelte stores and actions. Updated project structure and dependencies accordingly.
>
> v0.2 changes: Fixed fabricated CLAUDE_CODE_PROJECT_DIR env var with real Claude Code config. Added worktree dependency/config file handling (Section 6). Replaced simple-git with execa + git CLI. Added Windows file locking handling to cleanup flows. Switched to short IDs for PATH_MAX safety. Added git version check and shell detection. Added error handling strategy (Section 13). Pinned Electron version.

## 0. Terminology

This document uses the internal names. In the UI, help pages and user docs the same things are called:

| Internal (this doc, code) | User-facing |
|---|---|
| session, `AgentSession`, `session:*` IPC | conversation |
| repo, `repoPath` | project |

"Session" stays internal because it also names the provider's resumable session (`providerSessionId`). "Project" stays out of the code because Claude Code already uses it as a config scope (`project` / `user` / `local`). The plan for projects that are not a single git repository is in `docs/projects-plan.md`.

## 1. Problem Statement

Running multiple AI coding agents (starting with Claude Code) on the same repository requires manual git worktree setup, multiple terminal windows, and careful branch management. There's no unified Windows-native tool that handles worktree lifecycle and provides a multi-pane terminal environment for parallel agent work.

## 2. Goals (v1)

- Electron app for Windows that manages multiple concurrent agent sessions
- Automatic git worktree creation and cleanup per agent
- Each agent gets a real interactive terminal (PTY) scoped to its worktree
- Soft directory scoping so agents stay within their worktree (ergonomic safety net, not a hard sandbox)
- Session state persistence across app restarts
- Support Claude Code as the first agent, with an adapter pattern for future agents

## 3. Non-Goals (v1)

- Cross-platform (macOS/Linux) support
- Task orchestration, auto-assignment, or GitHub issue integration
- Container-based sandboxing

> **Note:** Several former non-goals have since been implemented: built-in diff viewer (`DiffView.svelte`, `DiffBlock.svelte`), session persistence (`app-state.ts`, `window-state.ts`), an adapter pattern for multiple agent types (`src/main/adapters/`), settings UI, slash commands, MCP server connections, drag-and-drop image attachments, and auto-update (`auto-updater.ts`).

## 4. Architecture

### 4.1 Process Model

```
┌─────────────────────────────────────────────────────────┐
│                    Electron Main Process                 │
│                                                         │
│  ┌──────────────┐  ┌──────────────┐  ┌─────── ─ ─    │
│  │  AgentSession │  │  AgentSession │  │  ...N sessions │
│  │  - node-pty   │  │  - node-pty   │  │  - node-pty   │
│  │  - worktree   │  │  - worktree   │  │  - worktree   │
│  │  - branch     │  │  - branch     │  │  - branch     │
│  └──────┬───────┘  └──────┬───────┘  └──────┬── ─ ─   │
│         │                 │                 │           │
│  ┌──────┴─────────────────┴─────────────────┴───────┐   │
│  │              WorktreeManager (execa + git CLI)    │   │
│  └──────────────────────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────────┐   │
│  │              IPC Bridge (contextBridge)            │   │
│  └──────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────┘
          │              │              │
          ▼              ▼              ▼
┌─────────────────────────────────────────────────────────┐
│                  Electron Renderer Process               │
│                                                         │
│  ┌──────────────┐  ┌──────────────┐  ┌─────── ─ ─    │
│  │  TerminalPane │  │  TerminalPane │  │  ...N panes    │
│  │  (xterm.js)   │  │  (xterm.js)   │  │  (xterm.js)   │
│  └──────────────┘  └──────────────┘  └─────── ─ ─      │
│                                                         │
│  ┌──────────────────────────────────────────────────┐   │
│  │              Sidebar / Controls                    │   │
│  │  - Repo selector                                  │   │
│  │  - New agent button                               │   │
│  │  - Active agents list                             │   │
│  │  - Agent status indicators                        │   │
│  └──────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────┘
```

One copy of the app runs at a time (`app.requestSingleInstanceLock()` in `src/main/index.ts`). Every build, the installed app and `npm start` alike, keeps its data in `%APPDATA%\grove-bench`, and two copies would resume the same threads, start a second agent on each transcript and write the same event logs. A second launch hands over to the first, which comes to the front, and quits.

### 4.2 Key Components

#### WorktreeManager

Responsible for all git worktree operations. Uses `execa` to call the `git` CLI directly (simpler and lighter than `simple-git`, which would only be used via `.raw()` anyway).

```typescript
interface WorktreeConfig {
  repoPath: string;       // absolute path to the main repo
  branchName: string;     // branch to create for the worktree
  baseBranch?: string;    // branch to base off (default: current HEAD)
}

interface WorktreeInfo {
  id: string;             // short unique id (8 chars, e.g. "a3f8b2c1")
  path: string;           // absolute path to worktree directory
  branch: string;         // branch name
  repoPath: string;       // parent repo path
  createdAt: number;      // timestamp
}

class WorktreeManager {
  // Creates worktree at <repoPath>/.grove-wt/<short-id>/
  async create(config: WorktreeConfig): Promise<WorktreeInfo>;

  // Removes worktree with Windows-safe retry logic (see Section 7.2)
  async remove(id: string, deleteBranch?: boolean): Promise<void>;

  // Lists all grove-bench-managed worktrees for a repo
  async list(repoPath: string): Promise<WorktreeInfo[]>;

  // Validates that a path is a git repo
  async validateRepo(path: string): Promise<boolean>;

  // Copies untracked files (.env, etc.) from main checkout to worktree
  async copyUntrackedFiles(worktreeId: string, files: string[]): Promise<void>;
}
```

**Worktree location strategy:**

Worktrees are created in the app's data folder, `%APPDATA%\grove-bench\worktrees\<repo-hash>\<short-id>\`, where `repo-hash` is the first 8 hex characters of the project path's SHA-256 and `short-id` the first 8 characters of a UUID. The manifest (`manifest.json`), each project's `config.json`, the trash (`.trash`) and the folders of removed threads still being deleted (`.removing`, Section 7.2) live there too. Short IDs help avoid Windows' 260-character PATH_MAX limit, which is a real concern when combined with deep `node_modules` paths. (An earlier version of this document put worktrees in `<repoPath>/.grove-wt/<short-id>/`.)

Settings > Git > **Worktree folder** puts new worktrees in another folder instead, as `<folder>\<repo-hash>\<short-id>\`: a short folder on a Dev Drive, say, which can make installs faster. The manifest and config stay in the data folder. How that folder is handled:

- **Real path.** The folder is resolved with `fs.realpath` (the native call) before use, because git records a worktree under its real path, through a mapped or `subst` drive, a junction or a symlink. A typed path wouldn't match `git worktree list`, and the orphan check would take a live worktree for a leftover. The resulting path is recorded in the manifest (`path`), since the setting can change.
- **Refused locations.** A folder inside the data folder (whose scan would take its project folders for leftovers) or inside the project (its git status and tools would see every worktree).
- **Locked worktrees.** They are made with `git worktree add --lock`, git's own answer for worktrees on a drive that isn't always connected: no prune, the user's or `git gc`'s, drops git's record of one it can't see. `remove()`, the deferred removal and the orphan check unlock one before removing it.
- **Drive not connected.** A worktree whose folder isn't there isn't called an orphan, and a deferred removal there stays pending, until the folder is back.
- **No leftover scan.** The sweep's scan for folders missing from the manifest covers the data folder only: the user's folder may hold their own folders, or another Windows account's worktrees. There only the manifest says what is Grove's. Orphans found from the manifest go to that folder's own `.trash`, so the move stays on its drive, and only names the trash gives are purged from it. A worktree left by a create that failed before its manifest entry was written stays (git still lists it), and a folder no longer named by the setting or any worktree isn't purged any more.

Alternative considered: Full UUIDs as directory names -- rejected because a path like `C:\Users\username\Documents\Projects\my-app\.grove-worktrees\550e8400-e29b-41d4-a716-446655440000\node_modules\@scope\package\dist\index.js` easily exceeds 260 characters. 8-char IDs give us 16^8 (4 billion) unique values, more than enough for any number of concurrent sessions.

#### AgentSessionManager

Manages the lifecycle of individual agent sessions (PTY + worktree pairing).

```typescript
interface AgentSession {
  id: string;
  worktree: WorktreeInfo;
  pty: IPty;              // node-pty instance
  status: 'starting' | 'running' | 'stopped' | 'error';
  agentType: 'claude-code'; // extensible later
}

interface CreateSessionOpts {
  repoPath: string;
  branchName: string;
  baseBranch?: string;
}

class AgentSessionManager {
  private sessions: Map<string, AgentSession>;
  async createSession(opts: CreateSessionOpts): Promise<AgentSession>;
  async destroySession(id: string): Promise<void>;
  async destroyAll(): Promise<void>;

  // Write user input to the agent's PTY
  write(id: string, data: string): void;

  // Resize the agent's PTY
  resize(id: string, cols: number, rows: number): void;

  // Subscribe to PTY output
  onData(id: string, callback: (data: string) => void): void;
}
```

#### IPC Layer

Electron's contextBridge exposes a safe API to the renderer. No direct access to Node APIs from the renderer.

```typescript
// preload.ts — exposed via contextBridge
interface GroveBenchAPI {
  // Repo operations
  selectRepo(): Promise<string | null>;          // opens native folder picker
  validateRepo(path: string): Promise<boolean>;

  // Session operations
  createSession(opts: CreateSessionOpts): Promise<{ id: string; branch: string }>;
  destroySession(id: string): Promise<void>;
  listSessions(): Promise<SessionInfo[]>;

  // Terminal I/O
  termWrite(sessionId: string, data: string): void;
  termResize(sessionId: string, cols: number, rows: number): void;
  onTermData(sessionId: string, callback: (data: string) => void): () => void;
  offTermData(sessionId: string): void;  // explicit cleanup alternative

  // App lifecycle
  onAppClosing(callback: () => void): void;
}
```

**Note on IPC cleanup:** The `onTermData` return value (a cleanup function) works because the closure is created inside the preload script, which runs in the renderer's JS context. `contextBridge.exposeInMainWorld` correctly proxies returned functions. However, as a safety net, `offTermData` provides an explicit cleanup path that doesn't rely on return value proxying. The `TerminalPane` component should call `offTermData` in its `onDestroy` lifecycle.

#### PreviewManager (Preview tab)

`src/main/preview.ts` gives each conversation a browser with two pages. Every page in a project shares one storage partition, kept on disk (`persist:grove-preview-<hash of the project path>`, `previewPartition`), so a sign-in carries across the project's threads and restarts. Closing a thread leaves it; **Clear sign-ins** (`preview:clearSignIns`) and Remove project clear it (`clearStorageData`, `clearCache`, `clearAuthCache`) and open pages in the project reload. The installed app encrypts cookies on disk with the `enableCookieEncryption` fuse (`electron-builder.yml`): Electron's default stores them as plain text ([Electron fuses](https://raw.githubusercontent.com/electron/electron/refs/heads/main/docs/tutorial/fuses.md), the source electron-builder's `electronFuses` option cites). On Windows Chromium protects the key with DPAPI, which stops other users and a copied disk but not malware running as the user ([Google Security Blog, July 2024](https://security.googleblog.com/2024/07/)). localStorage and IndexedDB aren't encrypted. The fuse is one way: a build without it can't read those cookies and leaves the store unusable for the installed app, so dev builds (`npm start`, plain Electron, fuse off) use their own partition (`grove-preview-dev-<hash>`). Because the partition is shared, its `webRequest` handlers find the page a request came from by `webContentsId` (`ownerOf`), not by thread:

- **Your page** is a `WebContentsView` added to the Grove window. The renderer's `PreviewPanel` checks its content box every frame and reports changes (`preview:setViewport`); main places the view there (scaled by the Grove page's zoom factor, since CSS pixels and window pixels differ when the UI is zoomed), or hides it (`null`) when the tab, conversation or page mode changes. When Grove's UI reloads, main hides every page (the reloaded renderer doesn't know where they were) and the renderer catches up with `preview:getStates`. Native views draw above the HTML, so the panel samples a grid of points with `elementFromPoint`; when anything else is on top (a dropdown, dialog, the finder) it asks for a snapshot (`preview:snapshot`), shows it as an `<img>`, then hides the view until the overlay goes.
- **The agent's page** is a hidden `BrowserWindow` with `offscreen: true`, created on the agent's first browser tool call. A hidden or never-shown `WebContentsView` stops painting: `capturePage()` fails with "Current display surface not available for capture", ignores resizes and loses its surface on cross-site navigation. Offscreen rendering keeps painting (10 fps), so screenshots, clicks and typing work whatever tab the user is on. The renderer shows it read-only by polling `preview:agentFrame`, which only returns a frame when a paint happened since the last one.

The agent's tools are an in-process SDK MCP server (`src/main/adapters/preview-mcp-server.ts`, server `grove-preview`) over the adapter-neutral `PreviewOperations`: `preview_open`, `preview_screenshot`, `preview_read`, `preview_logs`, `preview_network`, `preview_hover`, `preview_emulate`, `preview_click`, `preview_type`, `preview_press_key`, `preview_eval`. The first seven only look, or change only what the agent's own page shows, and run without a prompt for every agent, as the memory tools do (`isAutoAllowedGroveTool`, applied by the shared tool policy, `src/main/tool-policy.ts`), but only from a Grove server the agent was given in that thread: with the Preview tools off, a call named for `grove-preview` comes from some other server that took the name, and asks; click, type, press key and eval can change the app's data (a click on Delete, a script that calls its API) and go through the normal permission prompt. Over ACP, Grove's tools are recognised only by names that include the server (`grove-memory_memory_read`, `memory_list (grove-memory MCP Server)`): Gemini CLI titles a call with arguments `memory_read(path: …)`, which another server's tool could share, so those still ask. A thread's calls run one at a time in call order (the agent may send an open and a screenshot together), and each fails after 45 seconds so a stuck page can't stall the turn. Clicks and typing are real input events sent over the DevTools protocol (`webContents.debugger`, attached for the page's lifetime). The same connection answers `alert`/`confirm` dialogs, which would otherwise block the hidden page and every later call: OK by default, Cancel when the action passes `dialogs: 'dismiss'`, and the dialog's text goes in the log so the action reports it. The scripts that find, scroll to and focus the element (`src/main/preview-scripts.ts`) take the agent's selector or text as JSON, never as code, and scroll with `behavior: 'instant'` so pages with `scroll-behavior: smooth` report the final position. A click finds the element again after the mouse moves onto it, since moving the mouse can shift the layout (a tooltip from an earlier hover goes away); if hovering changed the element so it no longer matches (Following shows Unfollow), it clicks where the element was. `settings.previewAgentTools` turns the server off for agents started afterwards.

The other tools use the same DevTools connection, the way chrome-devtools-mcp does, but on the page the user can watch:

- **`preview_network`**: the connection has the `Network` domain on (`NETWORK_BUFFER` caps what the page keeps for bodies), and `PreviewNetwork` (`src/main/preview-network.ts`) builds the last 300 requests from its events, one per redirect hop. The list shows page loads, fetch/XHR, sockets and failures unless asked for all. With an id it fetches the bodies (`Network.getRequestPostData`, `Network.getResponseBody`; a page's own HTML from `Page.getResourceContent`, since the network buffer often lacks it). Images and other binary bodies are reported by size only. `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie` values are hidden, keeping the scheme and cookie names, and so are headers whose names suggest a key or token (`X-API-Key`, `X-Auth-Token`, `X-CSRF-Token`). The domains only switch on once the page has a renderer, so a new agent's page loads `about:blank` first and waits for them (`warmUpAgentPage`, for `preview_open` and the Preview tab's address bar alike; the blank page is never shown as the address, and is cleared from history once a real page commits); otherwise the first page's scripts and images go unrecorded (checked with Electron 45). Chromium drops bodies when the page navigates away. Network events arrive for the page's whole life, including the ones the recorder ignores (`dataReceived`, socket frames, server-sent messages), and `Network.enable` has no option to leave them out: on a page streaming about 1,000 events a second they cost about 6% of a core in the main process (2 to 3% with the domain off, 8 to 9% on; Electron 45, measured), as steady small work rather than stalls
- **`preview_eval`** (`src/main/preview-devtools.ts`): `Runtime.evaluate` in REPL mode with `includeCommandLineAPI`, as the DevTools console runs it (top-level `await`, `let` again, `$$`, `$x`), with a 30 s `timeout` that stops a runaway loop (the command then fails with a bare "Internal error" in Electron 45). That timeout doesn't cover a script waiting on a promise, which isn't running, so Grove stops waiting itself 2 s later; each call has its own object group, so one that settles late can't free another's objects. A returned promise is awaited with `Runtime.awaitPromise`. An object is turned into plain data in the page (`plainValueInPage`: DOM nodes as a short tag, Maps, Sets, Headers, styles, cycles; `toJSON` where there is one; the browser's own prototype getters, so a `Response` or `navigator` isn't `{}`, but never the page's), stopping at about 40,000 characters so a big graph is neither walked nor sent whole, and the result is cut at 20,000 characters
- **`preview_emulate`**: `Emulation.setEmulatedMedia` (`prefers-color-scheme`, `prefers-reduced-motion`), `Network.emulateNetworkConditions` with Chrome DevTools' presets and adjustment factors (Fast 4G, Slow 4G, 3G, offline; from `NetworkManager.ts` in devtools-frontend) and `Emulation.setCPUThrottlingRate`. The settings live on the page (`AgentPage.emulation`), survive reloads and are sent again if the connection reattaches. The ones that differ from normal go to the renderer in `PreviewPageState.emulation` (null when all are normal), and the bar under the agent's page shows them as badges (`emulationBadges`, `src/shared/preview-emulation.ts`, which also holds the words the agent and the last action line use)
- **`preview_hover`** sends one `mouseMoved`; **`preview_press_key`** reads "Control+Shift+A" (`parseKeyPress`, `src/main/preview-keys.ts`) into key events: modifiers down, the key, modifiers up. A key that types goes as `keyDown` with its text; others as `rawKeyDown`, which is how Chromium runs editing shortcuts such as Control+A

Rules (`src/main/preview-policy.ts`, `src/main/preview.ts`):

- Your page opens any http(s) URL; the agent's page only local ones (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`). Both open `about:blank` and `file://` URLs inside the conversation's worktree; the agent's page only `.html`/`.htm` ones. Top-level navigations are checked on load, `will-navigate` and `will-redirect`; pop-ups load in the same page. The frame that asked for the pop-up opens the address itself, as a link to the whole tab would (`popupOpener`, `openInTabScript`). `loadURL` counted as you typing it, so sites got their `SameSite=Strict` cookies, and an embedded frame could move the page; now Chromium refuses that from a frame nobody clicked in. Electron doesn't say which frame asked, so it's found by the referrer, or taken to be the frame with the focus when there is none and you clicked or typed in this page in the last 5 seconds. That is a guess: just after a click anywhere in the page, a frame that hides its referrer (as some sandboxed ones always do) can still move the page without a click of its own. Chromium also refuses a frame whose sandbox allows pop-ups but not moving the page, such as an email preview: in your page, if you did click in that frame, the page itself opens the address (`openPopup`), so for such a link the site asking is the page's, not the frame's. Whether you did is Chromium's own record (`navigator.userActivation`), read over a short DevTools connection in a JavaScript world the frame can't fake (`frameWasUsed`). A pop-up that's dropped leaves a line in the agent's page's log or your page's console. A load that ends in `ERR_ABORTED` because the page redirected itself counts as loaded once the redirect finishes
- Every `file://` request, frames and scripts included, goes through `webRequest.onBeforeRequest` (`checkFileRequest`): it must be inside the worktree, and a web file type (HTML, CSS, JS, source maps, WebAssembly, images, fonts, media) unless it's the page itself in your page. Otherwise an HTML file could read a `.env` or a key file: into a screenshot in the agent's page, getting round the user's read rules, or off to a server from yours. Pages, frames and fetches go by the real path and the real file's type, so a link can't stand in for either; a file whose real path can't be read doesn't load. Scripts, styles, images, fonts and media go by the name only, since `node_modules` or `dist` is often linked to the main checkout's and a page can't read those as text. What was blocked goes in the agent's page's log, or in your page's console
- Both pages run with `sandbox`, `contextIsolation` and no Node. The agent's page has no preload. Yours has one (`src/main/preview-preload.ts`), which exposes nothing: in every document, frames included (`nodeIntegrationInSubFrames`, which gives no Node here), it runs `quietWhileHidden` before the page's own scripts, so an alert or confirm of a page out of sight doesn't open over Grove. Permission requests are denied except `clipboard-sanitized-write` in your page; device access is denied; downloads from the agent's page are cancelled
- The agent's page can't open a window on your screen or copy to your clipboard when the agent clicks: the DevTools connection closes file pickers (`Page.setInterceptFileChooserDialog`), and a script run in every document first (`keepShut`, `Page.addScriptToEvaluateOnNewDocument`) turns off `print()` and `execCommand('copy')`, which no permission covers. A frame from another site has a DevTools session of its own (`Target.setAutoAttach`) and waits until it's set up. Each goes in the page's log. Keys the agent presses still use the clipboard (Control+C, Control+V)
- Every `file://` request is checked against the worktree of the page that made it; a request no open page made loads no file
- Requests to hosts off this machine from the agent's page, or from a worker a local page started, go without `Cookie` and their `Set-Cookie` is dropped (`blocksCookies`, `onBeforeSendHeaders`, `onHeadersReceived`). So a local page the agent writes can't make signed-in requests to a site you use in your page, or plant a sign-in there (login CSRF). A service worker's request has no `webContentsId` and its referrer is its own origin (or none), so a worker counts as the agent's unless its referrer is off this machine; checked with Electron 33. Electron applies both header changes to the request and the cookie jar (checked too)
- Certificate errors are accepted for local hosts only, for dev servers with self-signed certificates
- Console messages, uncaught errors, failed loads, blocked navigations and files, dialogs, file pickers, printing and copying it was refused, and 4xx/5xx or failed requests from the agent's page go to a 300-entry log (`src/main/preview-log.ts`) that `preview_logs` reads

Keys pressed in your page are handled in `before-input-event` (`src/main/preview-keys.ts`): browser keys run on the page and Grove's window shortcuts (listed once in `src/shared/grove-shortcuts.ts`: `Alt+1..5`, `Alt+M/T/E`, `Ctrl+B`, `Ctrl+N`, `Ctrl+Shift+T`) and `Ctrl+L` are sent back to the renderer (`preview:key`), which replays them as a window `keydown`. The pages close on `session:close`, `session:destroy` and when the Grove window closes; the agent's page also closes on `session:sleep`, since nothing drives it while the agent is asleep (the agent's pages are windows, so leaving them open would stop `window-all-closed` from quitting the app). Events a closing page still fires are ignored.

#### Images and files the agent makes

The thread shows what the agent makes, not just what it says:

- **Images a tool returns** (an MCP screenshot, Grove's `preview_screenshot`, `Read` on a .png) are saved to the thread's attachments folder (`src/main/attachments.ts`) and shown under the tool call, in every view: Focus shows the images alone. A subagent's show under its line in the thread too.
- **Files made in a turn**: while a turn runs, `src/main/turn-files.ts` watches the worktree (`fs.watch`, recursive) and notes changed paths of kinds worth looking at (images, PDFs, web pages, video, audio, spreadsheets, Office documents). At the end of the turn, files still there and written or created since it began (a copy keeps its original's date) are sent as a `files_made` event just before the result. A turn the user interrupts still lists its files; a stop (which a rewind uses, about to put files back), a sleep or a close drops the watch, all through one `endTurnFiles`, so a watch never carries into the next turn. Dependency, cache and compiled-output folders (`node_modules`, `dist`, `target`, `coverage` and the like) are skipped, but not `out` or `build`, where scripts save reports too: there, only a copy with an old date is left out, as builds copy static files. When Windows drops changes, the folder is looked through as the turn ends, for 1.2 s at most, and the event is marked `incomplete` if some may still be missed. A web page counts only when the turn created it and didn't `Edit` it, and the list stops at 24 files. Up to 12 PNG/JPEG/GIF/WebP images (5 MB each) are copied to the attachments folder, named by a hash taken off the main thread, so older turns keep showing the image as it was. Files outside the worktree (a temp folder) aren't seen. The watch runs in a worker thread (`turn-files-worker.ts`), not the main process: on Windows libuv does disk work for every change on the thread that holds the watch, so every file a running turn touched (an install, git, a build) cost the main process that. The thread sends only the paths a turn could list, a batch every 100 ms, and turns in the same folder share one watch; if it can't load, the watches run in the main process as before.
- **Images and links in a reply** that name a worktree file (`![home](shots/home.png)`, `[report](out/report.html)`): images load over `grove-attachment://worktree/<id>/<path>`, and links to the same kinds of file the turn list shows open it. Relative and absolute paths and `file://` URLs all work: the renderer keeps a local link's path in `data-local-href`, since DOMPurify drops an absolute one from `href`. A trailing `?query` is ignored and a `#anchor` carries over to the Preview tab. Links to other files (source code) do nothing, so a link the agent wrote can't open a script.

`src/main/worktree-files.ts` checks every such path: it must resolve, symlinks followed, inside the worktree, and only image types are served. Opening one from the thread sends a web page to the Preview tab, opens PDFs, media, spreadsheets, Office files and raster images in their default app, and only shows anything else (scripts, SVGs, macro files) in its folder.

### 4.3 Renderer / UI

Svelte 5 app with a simple layout:

```
┌─────────────────────────────────────────────────────┐
│  [Repo: ~/projects/my-app]  [+ New Agent]           │
├──────────┬──────────┬──────────┬────────────────────┤
│  Agents  │          │          │                    │
│          │ Terminal 1│ Terminal 2│ Terminal 3        │
│  ● auth  │          │          │                    │
│  ● api   │ claude   │ claude   │ claude             │
│  ○ (add) │          │          │                    │
│          │          │          │                    │
│          │          │          │                    │
│          │          │          │                    │
└──────────┴──────────┴──────────┴────────────────────┘
```

Panes are resizable. Clicking an agent in the sidebar focuses its terminal. Panes can be toggled between split and tabbed view.

UI dependencies:
- Svelte 5 (with runes for reactivity)
- xterm.js + @xterm/addon-fit + @xterm/addon-web-links
- Bits UI (component library)
- Tailwind CSS v4 (utility-first styling)

**Why Svelte over React:** The renderer UI is thin (sidebar, terminal panes, dialogs, toasts). Svelte's lighter approach is a better fit: no virtual DOM overhead, less boilerplate, and xterm.js lifecycle management is cleaner as a Svelte action than a React hook with `useEffect` cleanup. Svelte 5's runes (`$state`, `$derived`, `$effect`) give us fine-grained reactivity without the `useState`/`useCallback` ceremony.

**xterm.js as a Svelte action:**

```typescript
// actions/terminal.ts
import { Terminal } from 'xterm';
import { FitAddon } from '@xterm/addon-fit';

export function terminal(node: HTMLElement, sessionId: string) {
  const term = new Terminal({ cursorBlink: true, fontSize: 14 });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(node);
  fitAddon.fit();

  // Wire up IPC
  term.onData((data) => window.groveBench.termWrite(sessionId, data));
  const cleanup = window.groveBench.onTermData(sessionId, (data) => term.write(data));

  const resizeObserver = new ResizeObserver(() => {
    fitAddon.fit();
    window.groveBench.termResize(sessionId, term.cols, term.rows);
  });
  resizeObserver.observe(node);

  return {
    destroy() {
      cleanup();
      window.groveBench.offTermData(sessionId);
      resizeObserver.disconnect();
      term.dispose();
    }
  };
}
```

Usage in a component is then just `<div use:terminal={session.id}></div>`, which is considerably cleaner than the React equivalent.

**Build tooling note:** Electron Forge supports Vite via `@electron-forge/plugin-vite`. The Svelte renderer compiles through Vite using `@sveltejs/vite-plugin-svelte`. The main process stays plain TypeScript compiled by Vite's Node target. An alternative is `electron-vite` which is purpose-built for Electron + Vite, but Forge has broader ecosystem support and better packaging/distribution out of the box.

## 5. Sandboxing Strategy

### 5.1 Worktree Isolation (Structural)

Each agent operates on its own git branch in its own worktree directory. This means:
- File changes in one agent's worktree don't appear in another's
- Each agent has its own working tree state
- Merging happens explicitly through git, not accidentally

### 5.2 Directory Scoping (Soft Enforcement)

Claude Code uses the shell's current working directory (`cwd`) as its project directory. By spawning each agent's shell with `cwd` set to the worktree path, Claude Code naturally scopes itself to that directory.

Additional layers of soft enforcement:

**Layer 1: `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1`**

This env var tells Claude Code to reset the working directory back to the project root after each bash command. It discourages agents from `cd`-ing outside their worktree, though it doesn't prevent it completely.

**Layer 2: Per-worktree `.claude/settings.local.json`**

When creating a worktree, the app generates a `.claude/settings.local.json` file with Grove's commit attribution settings and the project's `.mcp.json` approvals. It has no deny rules.

A project's own Claude Code files can run things without asking (hooks, `.mcp.json` servers, plugins, `apiKeyHelper`, `env`, scheduled prompts, skills that run commands as they load), or let the agent (`permissions.allow`, `additionalDirectories`), and the Agent SDK loads them with no folder trust question. Grove scans for them before a thread starts and asks once per project, then only about something new or changed (`project-trust.ts`). A project the user already trusts in Claude Code isn't asked about: what its main folder runs at Grove's first look counts as a yes. Claude Code ignores a project's allow rules and extra folders until its folder is trusted there, but a branch in a worktree of a trusted project can add some, so they are asked about too, unless they are in a local settings file git doesn't track (the user's own answers). A file Grove can't read as the CLI does is listed rather than passed over. While a change waits for an answer, effort and speed wait too: setting them has the CLI read the changed files. What a listed script contains isn't watched, nor are git hooks. Without a yes the thread loads only the user's settings.

Earlier versions also denied `Read(../../**)` and `Edit(../../**)`, meant to keep Claude's file tools out of other worktrees and the main checkout. Neither rule did that: in tests with the agent SDK 0.3.281, Read, Grep and Write still reached the main checkout. Worse, Claude Code read `Read(../../**)` as covering the worktree itself (it sits two levels below the `worktrees` folder), so Grep and Glob searches there found no files. Before each start in a worktree, Grove removes those two rules from its settings file and keeps the rest.

Rules that would work need absolute paths (`Edit(//c/path/to/repo/**)`). Grove doesn't write them: in the modes that ask, Layer 3 already asks before edits outside the worktree, and a deny rule would refuse even edits the user wants to approve.

**Layer 3: Claude Code's interactive permission model**

Claude Code already prompts the user before performing file operations and shell commands. This acts as a human-in-the-loop check.

In Edit and Read-safe the SDK runs in its `default` mode and Grove approves the plain edits itself (`canUseTool`, `editsInsideWorktree`). The SDK's `acceptEdits` would also run `rm`, `cp`, `mkdir` and the like in the worktree without asking. Edits Claude Code gives a reason to ask about (a file it guards, an `ask` rule, Plan mode, a path outside its folders) still go to the user. One without a reason is inside its folders, some of which Grove doesn't know of (a subagent's worktree, `additionalDirectories` in the user's settings), so Grove takes its word for that and only checks for git's files and agents' settings. Grove's deny rules and a linked project's own folder are checked in a PreToolUse hook, as `canUseTool` never hears about the calls Claude Code runs by itself. That hook answers `ask` for a command that can't be split while there is a deny rule for shell commands. Read-safe's sandbox (`readSafeSandbox`) confines commands, not the file tools.

**Honesty note:** This is soft scoping, not a hard sandbox. A determined agent (or a prompt injection) could theoretically bypass these restrictions via raw shell commands. For the target use case (your own team running trusted agents on your own code), this is sufficient. For stronger isolation, see Docker-based sandboxing in v2 considerations.

### 5.3 What This Sandboxing Actually Protects Against

To be clear: this is an **ergonomic safety net**, not a security boundary. The goal is preventing accidental cross-contamination between parallel agents, not defending against malicious actors.

What it prevents:
- Agent A accidentally editing files that Agent B is working on
- Agents stepping on each other's branches or working trees
- In the modes that ask (Layer 3), edits to the main checkout or anywhere else outside the worktree without your approval. In auto mode Claude Code's classifier decides instead, and bypass mode doesn't ask

What it does NOT prevent:
- Arbitrary shell commands (Claude Code can run them by design — that's the point)
- Network access (agents can fetch packages, hit APIs, etc.)
- A malicious prompt injection that explicitly tells the agent to escape its directory

If stronger isolation is needed later, the path is Docker containers per agent (v2 consideration).

## 6. Worktree Dependency & Config File Handling

Git worktrees only contain tracked files. When creating a new worktree for a Node.js project, the following will be missing:
- `node_modules/` (all dependencies)
- `.env`, `.env.local` and similar untracked config files
- Build output (`dist/`, `.next/`, etc.)
- Any other gitignored files the project depends on

### 6.1 Dependencies (node_modules)

**v1 approach: Let the agent handle it.**

The agent's first task in a new worktree will often require running `npm install` (or `pnpm install`, `yarn`, etc.). This is the simplest approach and avoids complexity in v1. The tradeoff is slower session startup, especially for large projects.

The "New Agent" dialog should display a note: "New worktrees don't include node_modules. Your agent may need to run `npm install` before starting work."

**Auto-install (opt-in):** with Settings > Git > **Auto-install dependencies** on, a new worktree with a `package.json` gets an install before the agent starts (`src/main/deps-install.ts`). It uses the package manager the project's lockfile names (looked for in package-manager-detector's order: Bun, pnpm, Yarn, npm), else the one `package.json` names in `packageManager`, else npm. Installs use the user's own package cache, which the main checkout's install has usually filled already; npm also skips the audit request (`--no-audit`). If the team uses `pnpm`, its content-addressable store means installs are near-instant and deduped on disk.

**Future improvements:**
- Copy `node_modules` from another worktree of the project when its lockfile matches, which skips install scripts and native builds
- Symlink `node_modules` from the main checkout (fast, zero disk cost, but risky if agents install different packages)

### 6.2 Untracked Config Files (.env, etc.)

**Approach: copy a configurable list of files.**

After making a worktree, the app copies `.env`, `.env.local`, `.env.development`, `.npmrc` and `.nvmrc` from the project folder, those that are there and that git doesn't track. A project can have its own list (Settings > Projects), with wildcards such as `apps/*/.env`. It is kept in `settings.json` under `projectSettings` (`ProjectSettings.copyFiles`), and `src/main/copy-files.ts` finds the files.

### 6.3 Why Not Symlink Everything?

Symlinks are tempting but cause real problems:
- `node_modules` symlinks break when agents install different packages (one agent adds a dep, another can't find it)
- Some tools (especially on Windows) don't follow symlinks reliably
- Symlinked `.env` means all agents share the same config, which may not be desired if agents need different `PORT` values

For v1, explicit file copying is safer and more predictable.

## 7. Agent Lifecycle

### 7.1 Creating a Session

```
User clicks "+ New Agent"
  → Prompt for branch name (auto-suggest based on convention, e.g. "agent/feature-name")
  → WorktreeManager.create() -- creates branch + worktree directory
    → Auto-add .grove-wt to .gitignore if not present
    → Copy untracked files (.env, etc.) from main checkout per repo config
    → Generate .claude/settings.local.json (attribution, .mcp.json approvals)
  → AgentSessionManager.createSession()
    → (No git version check here: startup only warns below 2.23)
    → Verify claude CLI is available (where.exe claude)
    → Detect preferred shell (pwsh > powershell > cmd)
    → Spawn node-pty with cwd = worktree path
    → Connect PTY output to renderer via IPC
  → New terminal pane appears in UI
  → User interacts directly with Claude Code in the terminal
```

### 7.2 Destroying a Session

```
User clicks "X" on agent pane OR closes app
  → AgentSessionManager.destroySession()
    → Send SIGTERM to PTY (on Windows: pty.kill())
    → Wait up to 5 seconds for graceful exit
    → Force kill if still running
    → Wait 500ms for Windows file handles to release
  → Prompt: "Delete branch <branch-name>?" (default: yes for clean branches, no if commits exist)
  → WorktreeManager.remove()
    → Move the folder to <root>\.removing\<id>~<time> (a rename on the same drive)
    → git worktree remove --force --force <path> (its folder is gone, so git
      just forgets it, and its branch is free). Never git worktree prune: that
      also forgets the user's own worktrees on a drive that isn't connected
    → Optionally: git branch -d <branch> (-D for a branch Grove created)
    → Manifest entry kept hidden (pendingRemoval, removingPath) until the files go
    → The delete thread (remove-tree.ts) deletes the files in the background,
      one folder at a time, with Electron's asar support off; then the entry goes
    → If the folder can't be moved (a file in it held open):
      → The delete thread deletes what it can where it is, then git forgets it as above
      → What is left is tried again later, and the thread stays hidden
    → Never git worktree remove on a folder that is there, nor Node's own
      recursive delete: on Windows that one goes into junctions and deletes
      what they lead to (remove-tree-walk.ts deletes the junction itself)
```

The Disk space dialog frees space without removing a thread. For a closed one it deletes the folders git ignores that a package manager or a tool fills again (`refilledFolders` in `src/main/disk-usage.ts`), each moved to `.removing` first as above, so a folder goes whole or not at all.

Deleting many threads at once (Clean Up Old Threads) runs one after another,
each returning once its folder has moved, so the wait isn't the deletes'.
The sweep finishes a delete that a quit cut short, and deletes anything in
`.removing` with no manifest entry once it is 10 minutes old.

### 7.3 App Shutdown

```
App close event (before-quit)
  → TerminalManager.killAll()
  → AgentSessionManager.closeAll()
    → Same as closing each conversation: kill the agent process tree, deny
      pending permissions, flush the event log
  → App exits

Worktrees, branches and checkpoint refs are kept: conversations reopen on the
next launch. Only an explicit delete removes a worktree (Section 7.2).
```

## 8. Technical Considerations

### 8.1 node-pty on Windows

`node-pty` uses Windows ConPTY (available since Windows 10 1809). Key points:

- **Native module**: node-pty is a native Node addon. Version 1.1.0 ships Node-API prebuilds, which load in any Electron version, so it is not rebuilt (`npmRebuild: false` in `electron-builder.yml`).
- **Shell selection**: Should detect the best available shell rather than hardcoding. See shell detection below.
- **ConPTY quirks**: ConPTY can have rendering issues with certain escape sequences. xterm.js handles most of these, but testing is needed with Claude Code's specific output (spinner animations, syntax highlighting, etc.).

**Shell detection (priority order):**

```typescript
async function detectShell(): Promise<string> {
  const candidates = ['pwsh.exe', 'powershell.exe', 'cmd.exe'];
  for (const shell of candidates) {
    try {
      await execAsync(`where.exe ${shell}`);
      return shell;
    } catch {
      continue;
    }
  }
  return 'cmd.exe'; // fallback, always present on Windows
}
```

`pwsh.exe` (PowerShell 7+) is preferred over `powershell.exe` (Windows PowerShell 5.1) because it has better UTF-8 support, faster startup, and more consistent behaviour. Users can override this in app settings.

**Spawning the PTY:**

```typescript
import { spawn } from 'node-pty';

const shell = await detectShell();

const pty = spawn(shell, [], {
  name: 'xterm-256color',
  cols: 80,
  rows: 30,
  cwd: worktreePath,
  env: {
    ...process.env,
    // Keeps Claude Code from cd-ing away from the worktree after each command
    CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
  },
});
```

**Open question:** Should we spawn Claude Code directly (`spawn('claude', [], ...)`) or spawn a shell and let the user invoke claude themselves? Direct spawn is simpler but less flexible. Shell spawn lets users run git commands, install packages, etc. alongside claude.

**Recommendation:** Spawn a shell. Users may want to run other commands in the same terminal (e.g. `npm install` before starting claude). The worktree is the sandbox, not the process.

### 8.2 xterm.js Integration

xterm.js in the renderer communicates with node-pty in the main process via IPC:

```
Renderer                    Main Process
xterm.onData(data) ──IPC──> pty.write(data)     (user types)
xterm.write(data)  <──IPC── pty.onData(data)    (agent outputs)
FitAddon.fit()     ──IPC──> pty.resize(cols,rows) (terminal resizes)
```

**Performance note:** Terminal output can be very high throughput (e.g. `cat` a large file). The IPC channel needs to handle this without dropping data or freezing the UI. Electron's IPC is async and handles this reasonably well, but we should:
- Batch rapid PTY output before sending to renderer (debounce at ~16ms / 1 frame)
- Use `ipcRenderer.on` (not `ipcRenderer.invoke`) for streaming data

### 8.3 Git Operations via execa

We use `execa` to call the `git` CLI directly rather than `simple-git`. The reason: `simple-git` doesn't have native worktree methods, so every call would be `git.raw()` anyway. Direct `execa` calls are lighter, have fewer dependencies, and avoid native module rebuild issues.

git runs from the **process host** (`process-host.ts`), an Electron utility process, not from the main process (gh, and git that asks origin, run from the agent host, below). Starting a process is synchronous: on Windows, the PATH search (every PATH folder for every PATHEXT extension) and CreateProcess together held the main process for tens of ms per call, and sometimes seconds, freezing the window. `runProcess()` takes execa's arguments and sends them to the host; before the host is started (before the app is ready), after a host that never came up has failed three times in a row, and once it has stopped at quit, it runs execa in the main process as before. A host that has come up before isn't given up on: after three failures in a row it starts again every minute (`BACKOFF_RESTART_DELAY_MS`), and commands run in the main process meanwhile. On 27 Oct, on a PC too busy to start processes in time, the host gave up for good and every git launch after that froze the window, for up to 42 s. A command asked for while the host starts, or restarts after a crash, waits for it and is sent once it is up, in order: at launch the app restores every project and thread, dozens of git calls in its first seconds, which used to start in the main process. It waits 5 s at most (`HOST_WAIT_MS`: a utility process normally starts in well under a second, and a restart takes a 2 s pause plus a start), or until that start fails, and then runs in the main process; its timeout counts from when it is sent. While commands wait for the host it is asked every 15 s whether it is there (`HOST_PING`), as most git commands have no timeout that would show it isn't; once 20 in a row go unanswered (`MAX_UNANSWERED_PINGS`, five minutes, not counting the PC's sleep) it is restarted, as one that died. If the host dies, the commands it was running are stopped; read-only ones wait for the restart, ahead of commands asked for since, and are sent again (they run in the main process only as those would, or if a host already died running them), and the rest fail, since they may already have done their work. A caller can mark a command safe to run again (`idempotent`: taskkill, ps, the `where` lookups): it runs again like a read-only one when the host dies, and in the main process when the host stops answering or stops at quit, so a terminal's processes (and an agent's, when the agent host can't kill them, below) are still killed. Killing can't wait for a restart (the processes keep running until then, and a quit has only so long), so taskkill and ps are also `urgent`: when the host isn't up, or dies under them, they run in the main process at once. A command that has exited is answered though something it started runs on with its output open (a git hook that leaves a server running): once its output has been quiet for a second, or after 10 s, its exit code and its output so far are the answer, and what it left running is left alone (`process-host-leftover.ts`; the same for `runInAgentHost()`, below).

Every program Grove starts by name (git, gh, claude, npm, an ACP agent) is found on PATH only (`findOnPathOnly`, `process-host-launch.ts`). Windows, cmd.exe and cross-spawn look in the folder the program is to start in first, which is a project's worktree, so a `git.exe` or `gh.cmd` committed to a project ran in place of the real one. Empty and relative PATH entries are skipped for the same reason, and a command that isn't on PATH fails with ENOENT. The search is done for each launch, in the host, so a program installed or moved while the app runs is found. What Grove starts also gets `NoDefaultCurrentDirectoryInExePath=1`, so cmd.exe leaves the working folder out when an npm shim has it look for `node`; the Terminal tab doesn't get it.

The agents' programs start the same way, from a second utility process, the **agent host** (`spawnProcess()`, `process-host-spawn.ts`): Claude Code's claude binary, and every ACP agent. An ACP agent is usually an npm `.cmd` shim, which Node's `spawn` can't start on Windows, so its request sets `findCommand` and the host runs cross-spawn's parse first, as execa does: it finds the command on PATH with PATHEXT and runs a shim through cmd.exe with its arguments escaped. The freeze log measured every claude.exe launch from the main process at 1 s or more, and up to 21 s on a PC running an antivirus. `spawnProcess()` returns at once with a stand-in for the ChildProcess the agent SDK expects (stdin, stdout, exit code, kill); the host starts the process and streams its input and output both ways, decoded as UTF-8 so no character is split. A spawn asked for while the host is starting waits for it, since the open thread's agent starts within seconds of launch. Agents get their own host because the git host is restarted when a command goes unanswered, and a restart stops whatever the host started: when the agent host dies, its agents are stopped, with all they started, and reported as exited. (What a dead host left is killed from the other one. Nobody holds those processes any more, so taskkill is given the program's name beside the pid, in case Windows has given the pid to another.) When a thread closes, sleeps or is deleted, the agent host also kills its agent's process tree (`HostedProcess.killTree`, a `kill-tree` request answered by `tree-killed`, which comes before the process's `close`), with taskkill (ps and SIGKILL off Windows) started from there. The host holds the agent's process until it exits, and Windows doesn't give a process's pid to another while a handle to it is open, so the pid it kills by is still the agent's; the main process needs no pid for it, so an agent closed just after it launched, before the host has reported its pid, is killed too. A process started in the main process while the agent host is down has its tree killed from there, with taskkill in the git host, and so does one whose host doesn't answer within 10 s (`TREE_KILL_ANSWER_MS`: a launch an antivirus holds keeps the host busy for up to 21 s), by the pid the host reported: the host, still running, still holds the process unless it has said it exited. A tree kill that fails stops the process itself. npm install's abort and the time limits of `runInAgentHost()` kill the same way. The claude CLI's auth, mcp and plugin calls run there too (`runInAgentHost()`, `process-host-run.ts`), as spawned processes whose output is collected in the main process: a plugin install has no time limit and `mcp list` can hang, so in the git host one would be stopped by, or cause, a restart. So does every git command that origin answers (`gitToOrigin()` in `git.ts`: a fetch, a push, `ls-remote`): on Windows the git on PATH is often a wrapper, and killing it alone leaves the git it started waiting on the network. So does every gh call (`gh.ts`): gh waits on the network, and on Windows a timeout that kills gh alone can leave a process it started holding the pipes, so the host never answers; on 23 Oct a hung `gh pr` got the git host restarted, failing two checkpoints' `git add` and a `git commit-tree`. Their time limit is kept in the main process, counted from when the process has started rather than while it waits for a restarting agent host (that wait has its own bound, `START_WAIT_MS`), and kills the whole tree (`HostedProcess.killTree`, above), not just cmd.exe or gh, and fails the call as timed out without restarting either host. Their output isn't counted as the agents' output in the health line (`agentOutput: false`). gh is found on PATH as execa finds it (`findCommand`), `gh api --input -` gets its stdin (`input`), and calls that only read (`isReadOnly`) are `idempotent`, so they run once more if the agent host dies under them.

**Background work** is the git and gh the app runs on its own to keep the screen current: git status, a branch's sync and PR status, which branch a thread is on. Its IPC handlers run inside `inBackground()` (`background-work.ts`, an `AsyncLocalStorage`), so every command they start is marked `background`, however deep in `git.ts`. A background command never runs in the main process once the host has been started (unless a host that never came up has given up): where another command would run there, it waits for the host, 30 s at most (`BACKGROUND_WAIT_MS`), none while the host waits out a back-off, and then fails, and its caller keeps what it showed. In the agent host, background gh is host-only. At most four background commands run in the git host at once (`MAX_BACKGROUND_IN_HOST`), two of them for one project (`MAX_BACKGROUND_PER_REPO`); the rest are sent as those finish, so a dozen threads ending their turns together don't start a burst of git on a busy PC. Each is stopped after five minutes (`BACKGROUND_LIMIT_MS`), with all it started, and fails as timed out, as do those waiting behind it for the same project: a project on a drive that has stopped answering holds each read of it for ever, and would take every place. Changes then says it couldn't be read. A read someone waits on (Changes opened, a tab picked, the delete dialogs: `awaited`) doesn't wait behind the others. The PR sweep spaces itself out too: after a sweep with a refresh of 5 s or more, the next waits twice as long, up to 8 minutes.

A command's deadline (its timeout plus a minute) only restarts the host when it fires on time, and when the host hasn't answered anything since the command was sent: one that has is slow, not hung (a busy PC can take seconds to start each process), so the command fails as timed out but the host keeps running what it has. Windows counts system sleep in timers, so a deadline set before sleep fires the moment the computer wakes, before the host has had a chance to answer; on 9 Oct that restarted the host. A deadline that fires 30 s or more late gives the command its full time again instead (`LATE_DEADLINE_MS`). A host killed for not answering takes no new commands until it has restarted (they wait for the restart, as above, and urgent ones run in the main process at once), and the command that found it out fails as timed out, or runs again in the main process if it is idempotent.

```typescript
import { runProcess } from './process-host.js';

async function git(args: string[], cwd: string) {
  const result = await runProcess('git', args, { cwd });
  return result.stdout;
}

// Create worktree with new branch
await git(['worktree', 'add', '-b', branchName, worktreePath, baseBranch], repoPath);

// Remove worktree (with force fallback for Windows file locking)
try {
  await git(['worktree', 'remove', worktreePath], repoPath);
} catch {
  await git(['worktree', 'remove', '--force', worktreePath], repoPath);
}

// List worktrees
const output = await git(['worktree', 'list', '--porcelain'], repoPath);

// Forget one worktree whose folder is gone (not prune, which forgets them all)
await git(['worktree', 'remove', '--force', '--force', worktreePath], repoPath);

// Check git version
const version = await git(['--version'], repoPath);
// Parses "git version 2.43.0.windows.1" -> [2, 43, 0]
```

**Edge case:** If the app crashes without cleaning up, worktrees are left behind. On next launch, we should detect orphaned `.grove-wt` directories and offer to clean them up.

**Edge case:** Git prevents checking out the same branch in two worktrees. The app must enforce unique branch names per agent session.

### 8.4 Prerequisite Detection

Checks run in the background at startup and never block the app. The last
result is cached in `app-state.json` and shown at the next launch while a fresh
check runs. Git gates only git-backed features; agent credentials are asked for
when the user starts a conversation.

**Git availability and version:**

```typescript
async function checkGit(): Promise<{ available: boolean; version?: string; meetsMinimum?: boolean }> {
  try {
    const { stdout } = await execAsync('git --version');
    // stdout: "git version 2.43.0.windows.1"
    const match = stdout.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) return { available: false };
    const [major, minor] = [parseInt(match[1]), parseInt(match[2])];
    // Require git 2.23+: rewinding uses git restore, Continue cherry-pick --skip
    return { available: true, version: stdout.trim(), meetsMinimum: major > 2 || (major === 2 && minor >= 23) };
  } catch {
    return { available: false };
  }
}
```

If git is not found or below 2.23, a notice says so at the top of the Changes tab, on the first screen and when starting a thread. Nothing is blocked: without git, projects are plain folders; with an older git, threads still get worktrees, but the steps below fail. Git 2.5 introduced worktrees; 2.23 added `git restore`, which rewinding uses, and `cherry-pick --skip` / `revert --skip`, which Continue uses for a pick resolved to no change.

**Claude Code availability:**

```typescript
async function findClaudeCode(): Promise<string | null> {
  try {
    // where.exe is the Windows equivalent of which
    const { stdout } = await execAsync('where.exe claude');
    return stdout.trim().split('\n')[0]; // first match
  } catch {
    return null;
  }
}
```

Conversations don't need the installed CLI: the Agent SDK runs its own bundled Claude Code binary unless `pathToClaudeCodeExecutable` is set ([quickstart](https://code.claude.com/docs/en/agent-sdk/quickstart)). The CLI is used to read an existing sign-in (`claude auth status --json`) and for MCP and plugin configuration. Both CLI calls have a time limit so a hung CLI can't stall the check.

**Credentials.** The agent is ready when any of these is true:

- An API key is saved in the app. It is encrypted with Electron `safeStorage` in `<userData>/credentials.json` (`src/main/credentials.ts`), never sent to the renderer, and passed to the agent as `ANTHROPIC_API_KEY`. While saved it wins over a CLI sign-in, which matches how Claude Code treats that variable ([env vars](https://code.claude.com/docs/en/env-vars)).
- `ANTHROPIC_API_KEY` or a provider switch (`CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`, `_FOUNDRY`, `_ANTHROPIC_AWS`) is set in the environment.
- `claude auth status` reports a sign-in.
- `claude auth status` can't be read: it didn't start, timed out or printed no sign-in. That says nothing about the sign-in, so the agent counts as ready but unchecked (`authUnchecked`) and the reason goes to the log. A missing sign-in then comes back as an auth error when the thread starts. Only `"loggedIn": false` counts as signed out; the CLI reports it with exit code 1 ([CLI reference](https://code.claude.com/docs/en/cli-reference)).

If none is, the New Conversation dialog shows an API key field and a Re-check button instead of the form. The key can be changed or removed later in Settings > Agent.

Settings > Agents puts each agent's sign-in first in its group, under a **Sign-in** heading, with a badge on the group's title so it shows when the group is folded (`AgentSignIn.svelte`, `src/renderer/lib/sign-in-state.ts`): Signed in, Not signed in, API key, Key refused, Key not checked, Not installed or Not checked. Not signed in, it lists the ways in, each in its own block: the CLI's own sign-in command, for the user to run in their terminal, and the API key field. Signed in, both fold under **Switch account or use an API key**. Claude's command is `claude auth login`, which goes straight to the sign-in and exits; plain `claude` asks only on first launch, so it can't switch account ([authentication](https://code.claude.com/docs/en/authentication)). **Check sign-in** asks the agent itself where it can (`signInCheckable`, which starts it briefly), else runs the core check again, which for Claude reads `claude auth status`. Because people sign in from another window, the core check also runs when the section opens and when the window gets focus back, while an agent there waits for a sign-in or install that check can see. A sign-in check that couldn't tell (the agent didn't start, or timed out) changes nothing and says why, and a core check that failed says so too, rather than repeating the old answer as "Still not signed in". Such a message shows only while the state it was about holds.

That makes checks overlap with key changes more often, so neither may undo the other. Main reads every agent's key state again in the same tick as it caches and sends a core check (`savedCoreStatus`), so a key saved during a check, whose own reply goes out first, survives it. The renderer drops the answer to a core check that started before a key change or sign-in check landed (`prerequisitesStore`), since that may have read the state from before it, and counts running checks, so one ending doesn't re-enable Check sign-in while another runs. An ACP agent whose last check or session got in reports it as signed in, not unchecked.

A pasted key is checked before it is saved (`AgentAdapter.verifyApiKey`; for Claude, one `GET /v1/models` call, [List Models](https://platform.claude.com/docs/en/api/models/list)): a 401 turns it away next to the field, and when the provider can't be reached it is saved and marked unchecked. Skipped when `ANTHROPIC_BASE_URL` points conversations elsewhere. A key can still fail later (revoked, typo saved offline): the SDK flags the reply `authentication_failed`, the adapter turns it into an `error` event with `auth` and `keyRejected` set and its own sign-in help in place of the CLI's text, the thread links to Settings > Agents, and main marks the saved key refused (`markApiKeyRejected`). A refused key counts as no credentials (`agentReady`), so new conversations ask again until it is replaced or removed.

**Several agents.** Every check above runs for each registered adapter, and `PrerequisiteStatus.agents` holds the result per adapter id. Saved keys, default models (`settings.defaultModels`) and the Settings > Agent groups are per adapter too. The New Conversation dialog shows an Agent picker when more than one adapter is registered and asks for the picked agent's credentials; the status bar lists the models of the conversation's own agent. **Default agent** (Settings > Agents, `settings.defaultAgent`) picks the agent new threads start on; left at "Same as the open thread", a new thread takes the open thread's agent, else the built-in default, Claude Code (`AgentSummary.isDefault`, `adapterRegistry.getBuiltInDefault`). A pick that isn't offered for new threads (an alpha agent turned off, a removed account) is ignored, by the same rule in main (`pickedDefaultAgent`) and the renderer (`agentsStore.pickedDefaultId`). Calls that name no agent use the default; one that names an agent that isn't registered is refused rather than sent to the default (`resolveAdapter`, skills, worktree settings). The Settings MCP tab picks its agent; the Plugins tab configures the built-in agent and is hidden when it doesn't support plugins.

**Several Claude accounts.** Claude Code keeps an account's sign-in, history, settings, MCP servers and plugins in one folder, picked with `CLAUDE_CONFIG_DIR` ([Log in with multiple accounts](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts)). Each account in `settings.claudeAccounts` registers as its own Claude adapter (`claude-account-<id>`, `src/main/adapters/claude-accounts.ts`), so per-adapter keys, default models, model lists, background tasks and the manifest's `adapterType` need nothing new. `adapterType` also resumes a thread on the account it started on, which matters because its transcript is in that account's folder. The default account stays `claude-code` with `~/.claude`.

Accounts are added from the Claude agent's **Add account** button (its adapter declares `capabilities.accounts`). The dialog asks main to check the name and folder as they are typed (`newClaudeAccount`): the id comes from the name and is saved with the entry, so the agent and its default folder (`~/.claude-<id>`) stay the same if the name changes; a typed folder loses Explorer's quotes, expands `%NAME%` and `~`, and is saved as an absolute path; a name whose id is taken, the home folder, the default account's folder and another account's folder are turned away. Main registers the adapter at once and the renderer saves the entry like any other setting. Removing an account only takes it out of the settings: the agent list marks it `account.removed`, so it isn't offered for new threads or shown in Settings, while threads already on it keep it until a restart. After that its threads can't start, and their background tasks are treated like those of any agent that is gone (see Background tasks).

An account agent:

- runs Claude Code, `claude auth status`, `claude mcp` and `claude plugin` with `CLAUDE_CONFIG_DIR` set to its folder, and keeps user skills in `<folder>/skills`.
- drops the credentials, provider switches, `ANTHROPIC_BASE_URL` and `ANTHROPIC_CUSTOM_HEADERS` inherited from Grove's environment (`INHERITED_SIGN_IN_ENV`), which Claude Code would otherwise use over the folder's sign-in ([authentication precedence](https://code.claude.com/docs/en/authentication#authentication-precedence)). Its own saved key still wins, as for the default account, and is checked with Anthropic directly.
- signs in with Claude Code's own `claude auth login`, which the user runs in PowerShell with the folder set (the command clears the variable afterwards, and doubles every character PowerShell reads as a single quote, including the typographic ones), so the authentication rules below still hold: Grove never reads the sign-in.
- has no provider title for its threads: the SDK's `getSessionInfo` reads transcripts in Grove's own process, from Grove's `CLAUDE_CONFIG_DIR`, and takes no folder.

**Background tasks.** Memory notes, memory compaction, commit messages and skill suggestions call `adapter.generateText()` (`src/main/background-tasks.ts`). Each runs on the agent of the conversation it belongs to, so a conversation's content only goes to the provider chosen for it. The manifest records every conversation's agent (`adapterType`), which also lets a restart resume it on the same agent. When that agent is gone (a custom agent taken out of Settings, a removed Claude account, after a restart), nothing is sent to another provider unasked: a task the user starts (a commit message, a new goal) asks which agent to use instead (`backgroundAgentStore`, `BackgroundAgentDialog`) and keeps the answer for that thread until restart, and automatic ones (memory notes) are skipped (`backgroundAgentFor` returns null, `recordedAgent` throws without a `substitute`). Project-level tasks use the project's most recently used agent that is still there, else the default agent: manual compaction any agent, skill suggestions only an agent with skills, and suggestions only read that agent's conversations. The model is the user's pick in `settings.backgroundModels`, else the adapter's own `backgroundModel` (Claude: the SDK's current Haiku), else the agent's default. Manual compaction is the one exception: its confirm dialog (`previewCompaction`) shows the agent, the model and the planning prompt before anything runs, and a model picked there applies to that run only. The run sends only the planning prompt the dialog showed (it checks `planDigest`, and when memory changed meanwhile it sends nothing and the dialog opens again), and each step reports the model the agent says it answered with (`onModel`), which can differ from the one asked for when the agent doesn't offer it. Its merge steps run up to 3 at once, on agents started while planning runs (`prepareText`; Claude: the SDK's `startup()`), with the merge instructions as the system prompt and the files in the message.

**Model lists.** The Claude adapter reads the SDK's list (`Query.supportedModels()`) once per run: at launch, from a query that sends no prompt (`refreshModels`, called by `refreshAgentModels` after the restore, and for a Claude account when it is added), or when a thread starts if that comes first; a thread that starts during the launch read reads the list itself if that read fails. It caches the list in `app-state.json` (`modelCatalogs`) for the next launch. There is no built-in list: before the first read, new threads start on the SDK's own default model and background tasks on the `haiku` alias (Settings then shows the background model as "Default" alone). The SDK lists aliases (`opus`, `sonnet`, `haiku`) with the model each resolves to; Grove keeps the resolved id so saved choices keep matching, skips the account's `default` row (Grove has its own Default), and lists Opus first so new threads still start on Opus. The SDK's effort levels, adaptive thinking, fast mode and auto mode drive the session controls. With no model picked, every control is offered and Claude Code downgrades what the model can't take; a model the SDK has never described (a custom id) gets none, and Grove sends no effort or thinking setting for it. A model the SDK stops listing stays in the saved list, marked `retired`: the pickers, the default and background tasks skip it, and threads still on it keep its controls. Effort starts on Default, the model's own default effort: Grove sends no effort and clears the session's (`effortLevel: null`) before the thread's first message, as picking Default mid-thread does, so an effort saved in Claude Code's settings doesn't apply. The SDK doesn't say which models can't turn thinking off, so that short list (`THINKING_ALWAYS_ON`) is the one model fact kept in code. Context sizes come from each turn's `modelUsage` (kept per model with the list, matched by id without date or `[1m]` suffix), then models.dev's `anthropic` entries; the models `supportsLargeContext` sends the 1M beta for count as 1M until a turn reports otherwise. When the list changes, or models.dev changes a size shown, the main process sends `agent:modelsChanged` and the status bar and Settings refetch.

**Authentication rules.** Anthropic's terms decide which sign-in paths the app may offer ([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)):

- **Allowed: the user's own Claude subscription through Claude Code.** The terms don't prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". The user signs in with `claude auth login`, which is Anthropic's own flow. Grove only runs `claude auth status` to see whether they are signed in. It never reads, stores or forwards the sign-in token; the agent process reads it itself.
- **Allowed: the user's own API key or cloud provider credentials,** billed to the user under their own agreement.
- **Not allowed: a Claude login inside Grove.** Third-party developers may not offer Claude.ai login in their own apps, collect or store Claude.ai credentials or session tokens, or route requests through Free, Pro or Max credentials on their users' behalf. Don't add a "Sign in with Claude" button or read the CLI's stored tokens without Anthropic's approval.
- **Keep the binary as published.** Don't modify the bundled Claude Code binary or remove or disable any of its sign-in methods.
- **Don't pay for or resell usage.** Each user brings their own subscription, key or cloud credentials.
- **Commercial Terms.** Running Claude Code inside a product requires agreeing to Anthropic's Commercial Terms of Service, which also govern the Agent SDK.
- **Naming.** Plain-text statements that Grove runs Claude Code are fine. The agent is labelled "Claude Agent" in the UI, as the SDK branding guidelines suggest for menus. Don't use "Claude Code" or Anthropic's names or logos as part of Grove's own product, feature or company name.

For anything these rules don't settle, Anthropic asks developers to contact its sales team.

## 9. Project Structure

> **Note:** This is a simplified overview. See `CLAUDE.md` for the current detailed structure.

```
grove-bench/
├── package.json
├── tsconfig.json
├── svelte.config.mjs            # Svelte config
├── forge.config.mjs             # Electron Forge config
├── vite.main.config.mjs         # Vite config for main process
├── vite.renderer.config.mjs     # Vite config for renderer
├── vite.preload.config.mjs      # Vite config for preload
├── vitest.config.mts            # Test config
├── src/
│   ├── main/                    # Electron main process
│   │   ├── index.ts             # App entry point
│   │   ├── ipc.ts               # IPC handler registration
│   │   ├── git.ts               # Typed git CLI wrapper (execa)
│   │   ├── worktree-manager.ts
│   │   ├── agent-session.ts     # Session lifecycle
│   │   ├── agent-utils.ts       # Agent helper utilities
│   │   ├── prerequisites.ts     # Git/Claude detection & version checks
│   │   ├── terminal.ts          # node-pty management
│   │   ├── preload.ts           # contextBridge definitions
│   │   ├── app-state.ts         # Persistent app state
│   │   ├── memory.ts            # Project memory system
│   │   ├── memory-autosave.ts
│   │   ├── logger.ts            # File-based logging
│   │   └── adapters/            # Agent adapter pattern
│   │       ├── types.ts         # Adapter interfaces
│   │       ├── registry.ts      # Adapter registry
│   │       └── claude-code.ts   # Claude Code adapter
│   ├── renderer/                # Svelte UI
│   │   ├── main.ts              # Svelte app entry
│   │   ├── App.svelte
│   │   ├── components/          # ~34 Svelte components
│   │   ├── lib/                 # Utilities
│   │   ├── stores/              # Svelte stores (sessions, messages, settings, etc.)
│   │   └── styles/              # CSS
│   └── shared/
│       └── types.ts             # Shared types between main/renderer
├── docs/                        # Design docs, user stories
└── landing/                     # GitHub Pages landing site
```

## 10. Dependencies

> **Note:** See `package.json` for the authoritative dependency list. Key production dependencies:

| Package | Purpose |
|---------|---------|
| electron | App shell (v33.x) |
| node-pty | PTY for terminals (native module) |
| @xterm/xterm | Terminal emulator UI (v6) |
| @xterm/addon-fit | Auto-resize terminal |
| @xterm/addon-web-links | Clickable URLs in terminal |
| execa | Git CLI wrapper |
| @anthropic-ai/claude-agent-sdk | Claude Code agent integration |
| bits-ui | UI component library |
| marked + highlight.js + dompurify | Markdown rendering |
| fuse.js | Fuzzy search |
| zod | Schema validation |
| diff | Diff computation |
| tailwind-merge + tailwind-variants | Tailwind utility helpers |

## 11. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| node-pty fails to rebuild for Electron | Medium | High (blocks everything) | Test early. Fallback: raw child_process with manual ANSI handling (worse UX) |
| ConPTY rendering glitches with Claude Code output | Medium | Low (cosmetic) | Test Claude Code's spinner/color output. xterm.js handles most edge cases |
| Worktree cleanup fails on crash | High | Medium (disk clutter, git state) | Orphan detection on startup. Retry logic with force removal. Manual cleanup instructions in README |
| Windows file locking prevents worktree deletion | High | Medium (stuck worktrees) | Kill PTY + 500ms delay + force remove + fs.rm fallback |
| Claude Code not installed on user's machine | High | Medium (dead feature) | Detection + clear install instructions at session creation time |
| Git not installed or too old | Medium | High (blocks everything) | Check at startup and warn below 2.23, with an install link |
| Git worktree branch conflicts | Low | Medium | Enforce unique branch naming. Validate before creation |
| High memory usage with many xterm instances | Low | Low | xterm.js is lightweight. node-pty processes are the main cost |
| Claude Code changes its CLI interface | Medium | High | Abstract the agent spawn config. Pin to known-good version in docs |
| PATH_MAX exceeded on Windows | Medium | Medium (broken dependencies) | Short IDs (8 chars), short dir name (.grove-wt), document as requirement |
| Missing node_modules in worktrees confuses users | High | Low (expected, documented) | Display note in "New Agent" dialog. Agent can npm install as first step |
| Missing .env files break agent workflow | High | Medium | Auto-copy configurable untracked files from main checkout |

## 12. Open Questions

1. **Branch naming convention**: Auto-generate (e.g. `grove/agent-1-<timestamp>`) or let users pick? Recommendation: let users pick with auto-suggest.
2. **Worktree base branch**: Always branch from `main`/`master`, or let users choose? Recommendation: default to current HEAD, allow override.
3. **Agent type config**: Even though v1 is Claude Code only, should the data model support an `agentType` field now for forward compatibility? Recommendation: yes, it's cheap.
4. **Telemetry**: Any usage tracking? Recommendation: no, this is an internal tool.

## 13. Error Handling Strategy

The app needs to surface errors clearly since things will go wrong (worktree creation fails, PTY crashes, git conflicts, etc.).

### 13.1 Error Categories

| Category | Example | How it surfaces |
|----------|---------|-----------------|
| Prerequisite failure | Git not found or too old, no agent credentials | Git: a notice with Download Git and Re-check on the first screen, in a new conversation and at the top of the Changes tab. Credentials: API key step in the New Conversation dialog. Neither blocks the app. |
| Worktree creation failure | Branch already exists, disk full, permission denied | Error toast + details. Session creation aborted, no terminal opens. |
| PTY crash | Claude Code exits unexpectedly, shell crashes | Terminal shows exit message in red. Agent status changes to "stopped". User can destroy and recreate. |
| Worktree cleanup failure | File locked by another process | Warning toast. Retry button. Flag for cleanup on next startup. |
| IPC error | Message serialization failure | Log to console. Should be rare, indicates a bug. |

### 13.2 UI Elements

- **Status bar** at the bottom of each terminal pane showing agent status (running/stopped/error)
- **Toast notifications** for non-blocking errors (worktree cleanup issues, background warnings)
- **Modal dialogs** for blocking errors (can't create session)
- **Terminal inline messages** for PTY-level events (process exited, connection lost)

### 13.3 Logging

All errors log to a file at `%APPDATA%/grove-bench/logs/`. Useful for debugging when things go wrong. Log rotation: keep last 5 files, max 10MB each.

## 14. v2 Considerations (Out of Scope, Documented for Later)

- Support for Codex, Gemini CLI, Aider, and other agents (adapter pattern is in place)
- Docker-based sandboxing
- Cross-platform support (macOS, Linux)
- Shared CLAUDE.md / agent instructions per worktree
- Agent-to-agent communication (one agent's output feeds another)
- Git operations UI (merge, rebase, cherry-pick between agent branches)

> **Already implemented since v0.3:** Built-in diff viewer, session persistence, settings UI, slash commands, skills, MCP server connections, drag-and-drop image attachments, auto-update via electron-updater (see `docs/electron-install.md`).
