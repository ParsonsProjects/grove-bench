# Grove Bench

Multi-agent git worktree orchestrator for Claude Code. Windows-native Electron desktop app that manages concurrent AI coding sessions, each in an isolated git worktree with a dedicated PTY terminal.

## Tech Stack

- **Runtime:** Electron 45 (main + renderer process)
- **UI:** Svelte 5, Tailwind CSS v4, Bits UI, xterm.js
- **Backend:** Node.js, node-pty, execa (git CLI), Zod
- **Build:** Vite, electron-builder (NSIS Windows installer)
- **Tests:** Vitest, Testing Library (Svelte), jsdom
- **Language:** TypeScript 5.7

## Project Structure

```
src/
  main/               # Electron main process
    index.ts           # App entry point
    preload.ts         # Context bridge (IPC exposure)
    ipc.ts             # IPC handler registration
    git.ts             # Git CLI wrapper (execa, through the process host)
    brought-in.ts      # What a merge, pull or rebase brought into the worktree during a turn, which By turn leaves out of its diff
    background-work.ts # Marks the app's own polling (git status, PR status) so its git never runs in the main process
    git-underway.ts    # git and gh commands under way for the user (a commit, a push), which quitting waits for
    process-host*.ts   # Utility processes git, gh and the agents' programs (claude, ACP agents) launch from, so launches can't freeze the window (3rd Vite entry)
    worktree-manager.ts
    new-branch.ts      # Checks a new thread's branch and base before it starts: the name, here and on origin, and whether the base exists
    new-project.ts     # Adds a project that isn't on this PC yet: a clone, or an empty one with git and a first commit
    publish-project.ts # Puts a project with no remote on GitHub: the repository, origin, and the base branch pushed first
    unattended-git.ts  # git that goes to the network with nobody to answer it: no prompts, stopped once it goes quiet (clones, submodules)
    worktree-submodules.ts # Checks out a new worktree's submodules, which git worktree add leaves empty, and counts the commits only they have before a worktree is deleted
    copy-files.ts      # Which untracked files (.env) a new worktree gets from the project folder: Grove's list or the project's own
    setup-command.ts   # A project's setup command (Settings > Projects), run in each new worktree before the agent starts
    console-output.ts  # What that command wrote, as text: UTF-8, or the PC's console code page
    linked-projects.ts # A thread's other projects, each a worktree on its branch: the folders, protected roots and instruction files the agent gets (docs/linked-projects-plan.md)
    link-project.ts    # Making those links: the checks, the worktree and its setup, for a new thread, Add a project and the agent's own ask
    session-project-links.ts # Asks the user, once for each project in a thread, when its agent wants to change another git repository, added to Grove or not (project_link, or an edit there), and links it on a yes
    git-repo-of.ts     # Which git repository a file outside a thread's folders is in, for that question
    agent-session.ts   # Session lifecycle management
    session-*.ts       # Session types, event log + history, closed threads' sidebar previews saved beside the logs, permission prompts, limits, skills, agent config, streamed text merged before IPC, context meter figures saved with the thread
    usage-ledger.ts    # Every turn's cost, tokens, time and models across threads (usage-ledger.jsonl), for the Usage dialog
    deleted-conversations.ts # Deletes a deleted thread's event log, once the usage ledger has all its turns
    token-usage-log.ts # [token-usage] lines in the app log: each background request's tokens, and what a new conversation's context holds after its first turn
    agent-conversation.ts # Which part of a thread its agent remembers, and the session an agent goes back to when the thread is switched back to it
    agent-handoff.ts   # The transcript an agent gets when a thread is switched to it, and thread_read for what it leaves out
    thread-reference.ts # What an agent gets of another thread attached to a message (@, or dropped on the message box)
    tool-calls.ts      # A thread's tool calls with the updates that fill them in applied
    agent-utils.ts     # Agent helper utilities
    terminal.ts        # node-pty management
    terminal-shell.ts  # The shells on this PC (Settings > Terminal shell), and what a terminal starts
    app-state.ts       # Persistent app state
    window-state.ts    # Window position/size persistence
    close-to-tray.ts   # Closing the window hides it in the tray (setting), with the tray icon and menu, and a one-time offer
    memory.ts          # Project memory system
    memory-operations.ts # Memory as a thread's agent works on it: it can't write over what changed since it read a file
    memory-autosave.ts # Saves what a thread taught to memory, after its turns (at most every 3 minutes)
    project-trust.ts   # Asks once per project before a thread uses the project's own agent settings, when those run something without asking; then only about something new or changed. Trust given in Claude Code itself counts
    moved-project.ts   # Offers a project just added the memory, follow-ups and own settings it had where its folder was before
    follow-ups.ts      # Work agents leave for later threads (follow-ups.json), for the grove-followups tools, the Follow-ups drawer and the board's Follow-ups column
    skill-schedules.ts # Skills run in a new thread on a schedule (docs/skill-schedules-plan.md)
    skill-sharing.ts   # Skills every agent can use: .agents/skills, with links in .claude/skills for Claude Code
    real-folders.ts    # Where a project folder that may be a link really is, so skills, settings and copied files are never written outside the project
    skill-check.ts     # Whether a new thread would have the skill it is to run, on the base branch or in the project folder
    settings.ts        # User settings
    update-note.ts     # Says an update is being installed when the app is opened meanwhile, and closes it before threads reopen
    update-space.ts    # Whether the drives have room for a downloaded update: one that runs out part way leaves no app
    prerequisites.ts   # Git/Claude detection & version checks
    catalogs.ts        # ACP Registry and models.dev, fetched daily (install commands, model sizes)
    windows-path.ts    # Folders added to PATH since the app started, so an agent just installed is found on Re-check
    plain-model.ts     # A model API (Anthropic, OpenAI, OpenRouter, Ollama, LM Studio or another) for the small background jobs the user ticks, in place of the thread's agent
    job-attempts.ts    # Counts failed tries of an automatic job per thread, afresh when something else does the job
    credentials.ts     # Encrypted API key storage (safeStorage), and encrypting values kept in settings.json
    logger.ts          # File-based logging
    app-log.ts         # The newest part of the app log, for the App log dialog
    rotating-log.ts    # Size-rotated log file (app log and performance.log share it)
    freeze-log.ts      # Main-process stalls, slow window frames (100 ms+), process launches, timed work, GC pauses, agent output, process CPU
    perf-*.ts          # performance.log, step timings (new/resume/wake), health line, traces
    git-status-parser.ts
    pr-actions.ts      # PR actions from the Branch tab: merge (or bypass), auto-merge, ready/draft, close/reopen, update branch, delete branch, reply to and resolve review threads
    preview.ts         # Preview tab: your page (WebContentsView) + the agent's (offscreen)
    preview-preload.ts # Your Preview page's preload (2nd entry of the preload Vite config): keeps its alerts shut while it's hidden, and exposes nothing
    preview-*.ts       # Preview URL rules, console log, network log, in-page scripts, keys, sign-in questions (HTTP Basic), DevTools calls (eval, emulation), one tool call and what it may still send
    attachments.ts     # Attached files and images tools return, served over grove-attachment://
    worktree-files.ts  # Worktree files the thread shows or opens (agent's images, links, files made)
    disk-usage*.ts     # What a thread's worktrees take on disk, added up in a worker thread (6th Vite entry), and which folders (node_modules, caches) can go while the thread stays
    turn-files*.ts     # Watches the worktree during a turn for the files it makes ("Files made"), from a worker thread (4th Vite entry)
    remove-tree*.ts    # Deletes removed threads' worktree folders one at a time, from a worker thread with asar support off (5th Vite entry)
    adapters/          # Agent adapter pattern
      index.ts         # Adapter exports
      types.ts         # Adapter interfaces
      registry.ts      # Adapter registry
      claude-code.ts   # Claude Code adapter implementation
      claude-steers.ts # Steers: messages sent into a running Claude turn, and when Claude reads them
      claude-schedules.ts # Prompts Claude schedules for itself (CronCreate, ScheduleWakeup), which idle sleep waits for
      claude-project-runs.ts # What a project's Claude Code files run without asking (hooks, MCP servers, plugins, helper commands), and whether the user trusts the folder in Claude Code
      claude-accounts.ts # Other Claude accounts: one adapter each, with its own CLAUDE_CONFIG_DIR
      acp/             # Agent Client Protocol adapter (Gemini CLI, Copilot CLI, OpenCode, Kiro CLI, Antigravity CLI, custom agents)
      file-attachments.ts # How attached files reach each agent (by path; audio inline for ACP agents that take it)
      grove-tools.ts   # Grove's memory, Preview, follow-up, thread and project tools, defined once
      grove-mcp-http.ts # Those tools over MCP HTTP, for agents other than Claude Code
      mcp-bridge/      # stdio bridge to that server, for agents without HTTP MCP (2nd Vite entry)
      preview-mcp-server.ts # Agent browser tools (grove-preview)
  renderer/            # Electron renderer (Svelte UI)
    App.svelte         # Root component
    main.ts            # Renderer entry
    components/        # Svelte components (~34 files)
      settings/        # Settings panel sections and shared setting rows
    lib/               # Utilities
    stores/            # Svelte stores (sessions, messages, settings, etc.)
    styles/            # CSS
  shared/
    types.ts           # Shared types between main/renderer
    shell-command.ts   # Commands to copy into a terminal (installs, sign-ins), a line for each shell
    drawn-text.ts      # Titles, names and paths others may have written, on one line of what an agent reads
    project-settings.ts # One project's own settings over the ones for all: base branch, naming rule, permission mode, files to copy
    grove-prompts.ts   # Which messages Grove wrote (its buttons, skill runs), so skill suggestions leave them out
    memory-file.ts     # Memory file names Windows allows, and stamping a file's date: main and the Memory panel
    markdown-limits.ts # Limits on the work marked and the browser do for a text, for drawing and the thread export
    plain-model.ts     # The model API's providers, jobs and address rules, for main and Settings
    brand.ts           # Brand palette, status colours, fonts (app, landing, window)
    cut-off.ts         # Turns cut off when Grove Bench stopped: finding them in a history, the Continue prompt, the notice's words
docs/                  # Design docs, user stories, ui-kit.md, brand/ (logo files)
BRAND.md               # Brand: logo, palette, type, voice
DESIGN.md              # Architecture & design document
TODO.md                # Gap analysis vs competitors
```

## Config Files

- `electron-builder.yml` — electron-builder config (NSIS installer, update feed)
- `vite.main.config.mjs` — Vite config for main process
- `vite.renderer.config.mjs` — Vite config for renderer
- `vite.preload.config.mjs` — Vite config for the preload scripts (Grove's window, your Preview page)
- `vitest.config.mts` — Test config (projects: main, renderer)
- `svelte.config.mjs` — Svelte compiler config
- `eslint.config.mjs`: ESLint flat config (typescript-eslint with type-aware rules, eslint-plugin-svelte). `eslint-suppressions.json` lists the errors the code had when it was added; only new ones fail. `scripts/check-lint-suppressions.mjs` fails CI if the list grows or names a file that is gone
- `knip.jsonc`: knip config: entry points from the Vite configs and HTML pages that knip doesn't find itself, and what it skips (`landing/`, except the file that imports the app's art from `src/`, and the UI kit's exports)
- `.npmrc`: npm settings. `min-release-age=7` only installs versions published 7+ days ago; `strict-allow-scripts` fails the install when a dependency's install script isn't approved or denied in `allowScripts` (package.json); `allow-git`, `allow-remote`, `allow-file` and `allow-directory` set to `none` only allow registry packages; `engine-strict` makes the `engines.npm` range (>=11.19.0, so every one of those settings works) a hard error. `landing/.npmrc` and `scripts/acp-spike/.npmrc` repeat them, and each package.json has its own `allowScripts`. `scripts/check-release-age.mjs` checks lockfile changes in the Dependency age workflow
- `overrides` (package.json): `tar` 8 has the fix for a high advisory, but `app-builder-lib` asks for `^7`. `node-gyp` 13 goes with it, as 12 calls `tar` in a way 8 rejects, and sets the `engines.node` range. Drop both once electron-builder asks for them itself

## Commands

```bash
npm start              # Run in dev mode (Vite dev server + Electron)
npm run build          # Build main, preload, and renderer
npm run dist           # Build + package NSIS installer into out/ (unsigned, never publishes)
npm run typecheck      # tsc, then svelte-check for .svelte components (CI runs both)
npm run lint           # ESLint (CI runs it)
npm run lint:prune     # Drop fixed errors from eslint-suppressions.json
npm run knip           # Unused files, exports and dependencies (CI runs it)
npm test               # Run all tests (vitest run)
npm run test:watch     # Watch mode
npm run test:coverage  # Run tests with coverage
npm run test:main      # Tests for main process only
npm run test:renderer  # Tests for renderer only
```

## Terminology

User-facing names and internal names differ on purpose:

- **Thread** (UI, help, docs) = `AgentSession` / `session:*` IPC / `sessions` store in code. It was called Conversation before, and some code names still say so (`ConversationGoal`, `showConversationGoal`, `getConversationGroups`); keep them so saved settings keep working. Keep "session" internally: it also names the provider's own resumable session (`providerSessionId`). Text sent to the model (prompts, tool descriptions) may still say "conversation".
- **The thread** (UI, help, docs) = the `'activity'` workspace tab in code (`WorkspaceTab`, `setActiveTab`): the chat, with Changes, Branch, Terminal, Preview and Files opening beside it. Its view modes are `ActivityViewMode` / `defaultActivityView`. It was called Activity, then the Thread tab; the code names stay so saved settings keep working.
- **By turn** (UI, help, docs) = the `'checkpoints'` workspace tab in code, shown as a half of Changes, whose other half is **Overall**. "Checkpoint" still names the snapshot itself.
- **Branch** (UI, help, docs) = the `'pr'` workspace tab in code (`PrPanel`, `PrButton`, `PrCheckout`). It was called PR, and code comments may still say "PR tab".
- **The message box's foot** = `StatusBar*.svelte`. It was a bar of its own before, and code comments may still say "status bar"; UI text says "message box".
- **Project** (UI, help, docs) = `repoPath` in code. Keep "repo" internally: `'project'` is already a Claude Code config scope (`'project' | 'user' | 'local'`) for MCP servers, skills and plugins.

Use the user-facing words in any new UI text, help page or doc. See `docs/projects-plan.md` for where projects are heading.

## Layout

- **Sidebar** (`Sidebar.svelte`): an inbox. `ProjectTiles` over it filter the list, the board and new threads to one project (`pickedProject.svelte.ts`); `ViewBar` picks the saved view, with Filter and Display in its menu. Opening the board folds the sidebar to its rail
- **A thread** (`WorkspacePane.svelte`): `ThreadHeader` (the title, the project's name, which lists, adds and removes the thread's linked projects (`ThreadProjects`), Done, Changes, Branch, Terminal, Preview, Files once it has some (those five go while the panel beside it, which has them as tabs, is open), and a ⋯ menu with the view, MCP, skills and the sidebar row's actions), the chat, with the queue (`MessageQueue`) stacked at its end, then the message box (`PromptEditor`, with `WhatNext` above it and `StatusBar` as its foot)
- **Adding a project** (`AddProjectDialog.svelte`, `addProjectStore`): a folder, a clone or a new one. A clone goes on with the dialog closed, in `AddProjectToast`
- **Beside it** (`SideDock.svelte`): one panel at a time, for Changes, Branch, Terminal, Preview and Files or for the Focus panel, a subagent and bookmarks. Under 760px, or at full width, it covers the chat
- **The Branch tab** (`PrPanel.svelte`): the branch (switched at the top) and under it its pull request, from push to merged, for the thread's project or a linked one (`ProjectSwitch`, shared with Changes). `PrCheckout` draws one: the checks (`PrChecks`) and the comments to read and send to the agent (`PrComments`) scroll; the next step stays at the foot (`PrFoot`), which for a project with no remote is `PublishDialog`. Asks to the agent (`AgentAsk`) queue while it works. The header's `PrButton` opens it and keeps every project's PR polled. `prStore` and main's PR and push calls are keyed by checkout id (`src/shared/checkout-id.ts`): the thread's id, or that and the linked project's folder
- **The Files tab** (`FilesPanel.svelte`): the files you attached, the agent made and tools returned (`threadItemsStore`). The activity popup's Files row opens it
- **A new thread** (`DraftPane.svelte`): the same layout, empty. The message box's foot has the agent's settings (`DraftAgentControl`) and where it runs (`DraftWhere`)
- Popups that hold settings are a line each (`PopupRow.svelte`), never columns
- A row's actions (close, rename, export...) live in `Sidebar.svelte`, which hands them to the header through `threadActions.svelte.ts`

## Architecture Notes

- Main process manages AgentSessions, each with a node-pty instance and git worktree
- IPC bridge via Electron contextBridge (preload.ts)
- Git operations use `execa` calling `git` CLI directly (not simple-git), via
  `runProcess` (`src/main/process-host.ts`), which runs git in a utility
  process so launching it never blocks the main process. The agents'
  programs (claude, ACP agents) start in a second one, the agent host
  (`spawnProcess`), and stream their stdio through it. Commands that can
  hang (gh, a push, the claude CLI's auth, mcp and plugin calls) run there too
  (`runInAgentHost`, `process-host-run.ts`), whose timeout kills the whole
  tree, so a hung one can't get the git host restarted
- Multiple concurrent agent sessions per repository
- Worktrees stored in a managed directory with short IDs (PATH_MAX safety)
- Windows-only (no cross-platform support in v1)
- Adapters describe tool calls with a provider-neutral `ToolView`
  (`src/shared/tool-view.ts`); the UI and Read-safe mode read that, never a
  provider's tool names. Events without one are read as Claude Code tools
- Colours come from the theme tokens in `src/renderer/styles/globals.css`,
  built from the brand palette in `src/shared/brand.ts` (dark: Night,
  light: Paper; BRAND.md). Light applies under `prefers-color-scheme: light`,
  which main sets from the Theme setting (`nativeTheme.themeSource`). Thread
  status uses the `status-*` tokens (`bg-status-working`), never `bg-primary`:
  blue is in progress, green done, amber needs you, red failed. Other
  colours use Tailwind's palette (`text-green-400`) in seven hues (red,
  amber, yellow, green, cyan, blue, purple); light mode swaps those shades
  for darker ones, and `light-theme.test.ts` fails if a component uses one
  with no light value or another hue. `brand.test.ts` fails if
  `globals.css` drifts from `brand.ts`
- UI is built from the kit in `src/renderer/lib/components/ui` (docs/ui-kit.md,
  drawn live at `/ui-kit.html` on the dev server): `Button` sizes `2xs`/`xs`
  for the app's dense rows (variants include `quiet-destructive` for delete
  icons, `subtle-primary` for a group's main action, the rest of the group
  grey, and `external` for links that leave the app: green acts, blue goes),
  `Badge`, `Kbd`, `Tabs`, `Segmented`, `Notice`,
  `SectionLabel`, `PanelHeader`, `Pulse`, `Logo`. Font sizes come from the
  scale (`text-micro` 10px, `text-caption` 11px, then Tailwind's), never
  `text-[10px]`. Import `tv` from `$lib/utils.js`, which knows those sizes
- Panels, dialogs and tabs that open on demand load on first use via
  `lazyComponent` (`src/renderer/lib/lazy-component.ts`), keeping their code
  (and libraries only they use, such as xterm) out of the startup bundle. A
  workspace tab loads through `LazyTab`, which says so if its code fails to
  load (Chromium keeps a failed import, so only a restart tries again)

## Key Dependencies

Vite bundles the renderer and nearly all of the main process, so
`dependencies` in package.json holds only what main loads from
`node_modules` at run time: the agent SDK, `electron-updater` and `node-pty`.
Everything else goes in `devDependencies`, or it ships in the installer
unused. `scripts/smoke-deps.mjs` checks the packaged app (Package workflow).

- `@anthropic-ai/claude-agent-sdk` — Claude Code agent integration
- `@modelcontextprotocol/sdk`: serves Grove's tools over MCP HTTP (bundled)
- `@xterm/xterm` — Terminal emulation in renderer
- `node-pty` — PTY spawning in main process
- `bits-ui` — UI component library
- `diff` — Diff computation for file changes
- `marked` + `highlight.js` + `dompurify` — Markdown rendering with syntax highlighting
- `fuse.js` — Fuzzy search
- `tailwind-merge` + `tailwind-variants` — Tailwind utility helpers
- `zod` — Schema validation
- `execa` — Git CLI wrapper
