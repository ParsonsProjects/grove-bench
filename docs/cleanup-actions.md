# Clean-up actions

> **Status: to do.** Audit of `92f4f49`, 23 December 2026. Nothing here has been fixed yet.

**How it was checked.** Read-through of the main process, renderer, shared code, scripts and workflows, plus a click-through of the UI in demo mode (`demo.html`) in Chromium on Linux. Nothing was run in the real app on Windows. The smaller `lib/*.ts` files, the Plugins, Schedule and Add Skill screens and the landing page were only skimmed.

**Starting point is good.** Type checks, lint and knip pass, all 7,216 tests pass, and only 0.16% of the code is copy-pasted (jscpd, 60-token minimum). So this list is about logic, structure and journeys, not mess.

**Reading the list**

- **Size:** S, M or L is a rough guess: S = one small PR, M = one bigger PR, L = several PRs.
- **✔** = confirmed by a second look at the code, by running it, or on screen. **○** = found in one read of the code, so confirm it before fixing.
- Paths leave out `src/`. `comp/` is `renderer/components/`.

## 1. Fix first: safety and lost work

| # | Action | Where | Size | |
|---|---|---|---|---|
| 1 | **Update `cross-spawn` to 7.1.2.** 7.0.6 has a critical Windows command injection flaw when it launches `.cmd` files ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)). The app uses it for that: file names go to `code.cmd`. 7.1.2 still exports the private `_parse` the app calls. The bump is not in Dependabot PR #347. `npm audit fix` also updates `dompurify`. | `main/process-host-spawn.ts:323`, `main/editor-launch.ts` | S | ✔ |
| 2 | **Close the holes in Read-safe mode.** These are approved with no prompt: `cat <(touch pwned)`, `rg --pre ./x.sh foo`, `uniq a.txt src/b.ts` (overwrites `b.ts`), `cat $HOME/.ssh/id_rsa`, `cat </etc/passwd`, `cd / && cat etc/passwd`, `git reflog expire`, `printenv`. The OS sandbox may not start on Windows, so this check can be the only guard. Add each as a test. | `main/read-only-tools.ts` | M | ✔ |
| 3 | **Clean up: wait for the uncommitted-changes check.** Tick a row before its check returns and Remove gives no warning. | `comp/Sidebar.svelte:357, 2046` | S | ✔ |
| 4 | **Delete thread: say when the agent is working.** Close asks, but Delete, which can't be undone, doesn't. Name the thread too, not only the branch. | `comp/Sidebar.svelte:638, 2128` | S | ✔ |
| 5 | **Memory: "New file" must not overwrite** a note with the same name. | `comp/MemoryPanel.svelte:155`, `main/memory.ts:257` | S | ✔ |
| 6 | **Memory: keep edits when a save fails,** and ask before dropping unsaved text. | `comp/MemoryPanel.svelte:138`, `renderer/stores/memory.svelte.ts:224` | S | ✔ |
| 7 | **Memory: stop saving one project's note into another.** Switching project while a file loads can show A's text under B, and Save writes it to B. | `renderer/stores/memory.svelte.ts:148-240` | S | ✔ |
| 8 | **Memory: only delete a note once it is archived.** A failed archive is logged, then the note is deleted anyway. | `main/memory-compact.ts:256-324` | S | ✔ |
| 9 | **Memory: stop restore and compaction when the backup fails.** Both carry on, so there is no undo. | `main/memory-compact.ts:343, 451, 1057` | S | ✔ |
| 10 | **Memory auto-save: check the file hasn't changed** while the model was working, or it overwrites the newer text. | `main/memory-autosave.ts:429-467` | S | ✔ |
| 11 | **Write the thread log and memory files atomically.** A crash mid-write can cut them short. Merge the two `writeFileAtomic` helpers. | `main/session-event-store.ts:184`, `main/memory.ts:266`, `main/json-file.ts:158`, `main/fs-utils.ts:100` | M | ✔ |
| 12 | **Confirm `/clear`.** The "Start fresh…" button asks first; picking `/clear` runs at once. | `comp/PromptEditor.svelte:385, 514` | S | ✔ |

## 2. Fix next: the app says or does the wrong thing

| # | Action | Where | Size | |
|---|---|---|---|---|
| 13 | Stop must also drop the queued prompt while a Gemini, Copilot or OpenCode agent is starting. Today the agent can start editing after you stopped it. | `main/adapters/acp/acp-adapter.ts:1160` | S | ✔ |
| 14 | A failed mode change must roll back. The badge can say Plan while the agent can still edit. | `main/adapters/claude-code.ts:2717`, `main/agent-session.ts:1734` | S | ✔ |
| 15 | Stop guessing the mode from command output. Any line matching `mode.*code` flips the badge. | `main/adapters/claude-code.ts:414-425` | S | ✔ |
| 16 | A failed restart after Stop must mark the thread as failed. One of four copies of the launch code misses it. Use one helper. | `main/agent-session.ts:2413` | S | ✔ |
| 17 | Show an error when git fails at launch. Now the project's worktree threads vanish and lose their "open" state. | `main/worktree-manager.ts:1274-1347`, `renderer/App.svelte:286` | M | ✔ |
| 18 | Say when PR comments couldn't be fetched. Offline or signed out reads as "No review comments". | `main/gh.ts:633` | S | ✔ |
| 19 | Loading older history must not change the thread's current agent. | `renderer/stores/messages.svelte.ts:2574` | S | ✔ |
| 20 | Follow-ups: closed threads must not show as "In progress". The Board gets this right. | `comp/FollowUpsDrawer.svelte:58` | S | ✔ |
| 21 | Image diffs must respect the picked scope. They always compare HEAD with the disk. | `main/ipc.ts:1825, 1890` | M | ✔ |
| 22 | Look for `.env` and similar files each time. The list is saved at the first thread, so a later `.env` is never copied. | `main/worktree-manager.ts:2236` | S | ✔ |
| 23 | Squash dialog: list commits from the same base the squash uses. A stale local `main` lists other people's commits. | `main/git.ts:349` | S | ✔ |
| 24 | Ignore older PR fetches, so a merged PR doesn't flip back to open. | `renderer/stores/pr.svelte.ts:417` | S | ✔ |
| 25 | Undo Discard must bring the draft in front of the Board. | `renderer/stores/draft.svelte.ts:274` | S | ✔ |
| 26 | A failed history reload must keep the messages on screen. It clears them first. | `renderer/stores/messages.svelte.ts:748` | S | ✔ |
| 27 | "Check for updates" must not hide an update that is ready to install. | `main/auto-updater.ts:56-142` | S | ✔ |
| 28 | Stop polling linked projects for threads you can't see. | `renderer/stores/linked.svelte.ts:74` | S | ✔ |
| 29 | Give `git push` a time limit. | `main/git.ts:709` | S | ✔ |
| 30 | Smaller agent issues: leftover processes after background requests on Windows, `stoppedByUser` hiding a later crash, the wake check stopping a starting thread. | `acp-adapter.ts:606`, `agent-session.ts:2354, 3199` | M | ○ |
| 31 | Remove the saved entry when a project-folder thread fails to start, or it comes back at next launch. | `main/ipc.ts:459-480` | S | ○ |
| 32 | Two projects can share one memory folder (`foo-bar` and `foo\bar`). Rare, needs a migration. | `main/memory.ts:42` | M | ✔ |

## 3. User journey

### Failures nobody sees

| # | Action | Where | Size | |
|---|---|---|---|---|
| 33 | Permission prompt: show why Allow or Deny failed, and keep the typed reply. | `comp/PermissionBlock.svelte:89-142` | S | ✔ |
| 34 | "Open in editor": show the message main already sends ("Install the VS Code or Cursor CLI"). One helper for all callers. | `comp/FileOpBlock.svelte:33` and others | S | ✔ |
| 35 | Failed resume: show the error and Try again, not an endless "Starting agent…". | `renderer/App.svelte:413` | S | ✔ |
| 36 | Failed project load: show an error, not the first-run screen. It looks as if everything is gone. | `renderer/App.svelte:497` | S | ✔ |
| 37 | Report failed bookmarks, unstage, model change, copy and plugin list. | `main/bookmarks.ts:24`, `comp/ChangesReviewPanel.svelte:235`, `comp/SessionControlsPopover.svelte:85`, `main/adapters/claude-code.ts:2894` | M | ○ |

### Gaps and confusing steps

| # | Action | Where | Size | |
|---|---|---|---|---|
| 38 | New thread: accept pasted images and add the paperclip. Pasting a screenshot does nothing there, but works in a running thread. | `comp/DraftPane.svelte` | M | ✔ |
| 39 | Make "Add a project" easy to find. In the default view it sits at the bottom of the view menu. Also add it to the new thread's project picker. | `comp/ViewBar.svelte`, `comp/DraftStartPicker.svelte` | S | ✔ |
| 40 | Fix Getting Started: it points twice to a **+** next to a "Projects" heading that no longer exists. | `docs/help/getting-started.md:7, 38` | S | ✔ |
| 41 | Help: list numbers are cut off on the left. | `comp/HelpPanel.svelte`, `comp/MarkdownBlock.svelte:252` | S | ✔ |
| 42 | One rewind screen. The dialog and the Checkpoints tab number the same point differently, and only the dialog warns that linked projects stay as they are. | `comp/RewindDialog.svelte`, `comp/CheckpointsPanel.svelte` | M | ○ |
| 43 | Same confirm and undo rules everywhere: replace two native `confirm()` boxes, add undo to follow-up and bookmark delete, and to Ctrl+C clearing the message. | `comp/ReviewDiffPanel.svelte:1231`, `comp/UpdateNotification.svelte:31`, `comp/PromptEditor.svelte:416` | M | ✔ |
| 44 | Keyboard access: make the thread search a real dialog, show hover-only buttons on focus ("stage all" has no other way in). | `comp/SessionFinder.svelte`, `comp/ReviewDiffPanel.svelte:803` | M | ○ |
| 45 | Follow the system language for spell check. It is fixed to US English. | `main/spellcheck.ts:17` | S | ✔ |

## 4. Redundant UI

| # | Action | Size | |
|---|---|---|---|
| 46 | **Sidebar top:** hide the "Status is not Closed" chip on the untouched Open view, and hide status chips that count 0. They take three rows before the first thread. | S | ✔ |
| 47 | **"Needs you" shows in about eight places** for one prompt. At least drop the "Wants to edit a file: X" line right above the prompt that says the same. | S | ✔ |
| 48 | **Sidebar footer:** six icons with no labels, opening three ways (docked, overlay, dialog). Label them or fold the rare ones into a menu, and open Skills like Bookmarks and Follow-ups. | M | ✔ |
| 49 | **Context popup:** drop the skills and MCP counts (the next button shows them) and the thread's output tokens (Activity shows them). | S | ✔ |
| 50 | **Changes tab:** drop the dropdown that repeats the filtered file list under it. | S | ○ |
| 51 | **New thread:** "new branch from main, named from your message" is said twice, and the ticket hint again covers naming. Say it once. | S | ✔ |
| 52 | **Branch popup:** "No PR yet" shows twice. | S | ✔ |
| 53 | **First run:** the sidebar repeats the main "Add a project" button and shows filters with nothing to filter. | S | ✔ |
| 54 | **Clean up dialog:** cut the eight-sentence intro. Say "Delete", as the thread menu does, not "Remove". | S | ✔ |
| 55 | **Wording:** "Rename Agent" → "Rename thread", "activity thread" → "thread", "keeps the conversation" → "keeps the thread", "Skills popover" → "Skills drawer", "Interrupt turn" / "Stop" → one word. Fix "5 of 6 on , +2 suggested". | S | ✔ |

## 5. Dead code to delete

| # | Action | Size | |
|---|---|---|---|
| 56 | **Five IPC calls with no user:** `validateRepo`, `renameBranch`, `getEventHistory`, `getEventHistoryCount`, `onAppClosing`. Remove the channel, preload, type and mocks. Keep the main-side functions other code calls. | S | ✔ |
| 57 | **Old orchestration hooks:** `closeInputStream`, `onComplete`, `onEvent`, `injectEvent` and what only they feed (`agent-session.ts:2787-2806`), adapter `disposeAll` and `setDefault`, `toolUseMap`, `autoSaveInProgress`. | S | ✔ |
| 58 | **`createSession` options nobody passes:** `appendSystemPrompt`, `customSystemPrompt`, `allowedTools`, `outputFormat`, `sandbox`, `extraEnv`. Keep `AdapterConfig.sandbox`, which Read-safe uses. | S | ○ |
| 59 | **Unused functions:** `mergeNoCommit`, `abortMerge`, `checkAllPrerequisites`, `findSiblingNodeModules`, `getContextWindow`, and test-only `summarizeChecks` and `failingCheckNames`. | S | ✔ |
| 60 | **Unused theme code:** the `.dark` block never applies, as nothing sets that class. Also the chart and sidebar tokens nobody uses (`globals.css:296-334`). Keep `@custom-variant dark` until the last `dark:` class is gone. | S | ✔ |
| 61 | **Leftovers:** Docker path strip (`main/ipc.ts:159`), unused `shortcuts` prop (`ReviewDiffPanel.svelte:60`), five copies of the pixel backdrop. | S | ✔ |

## 6. Code structure

Do these after sections 1, 2 and 5, one extraction per PR. Each shrinks the next.

| # | Action | Size | |
|---|---|---|---|
| 62 | **`main/ipc.ts` (3,008 lines):** one function holds about 214 handlers. Split by area. Start with thread creation, where the setup steps are written twice and the linked-project copy can't be cancelled. | L | ○ |
| 63 | **`stores/messages.svelte.ts` (3,638):** move the queue and steering out first, then history paging. | L | ○ |
| 64 | **`main/agent-session.ts` (3,249) and `adapters/claude-code.ts` (3,067):** move out MCP, rewind and `transformMessage`, then cut up `runQuery` and `start()`, about 540 lines each. | L | ○ |
| 65 | **`comp/Sidebar.svelte` (2,318):** move out the clean-up, delete, remove-project, close and rename dialogs, sharing one "what you will lose" check. That stops 3 and 4 coming back. | L | ✔ |
| 66 | **`main/worktree-manager.ts` (2,317) and `shared/types.ts` (3,183):** move out the manifest store, and the IPC names and API type. | L | ○ |
| 67 | **Shared UI shells:** one popover (six copies of close-on-click and Escape), one drawer (two), one toast (four). | M | ○ |
| 68 | **Shared helpers:** one path check for the three case-sensitive ones in `ipc.ts` (`:158, :1718, :2968`), one worktree-list parser, one "load with retries". | M | ✔ |
| 69 | **Status bar:** two components exist only to load data. Move that to stores. | M | ○ |
| 70 | **Clear the 78 suppressed lint errors.** All but one are "unsafe any" rules, 16 in `AgentSettings.svelte`. | M | ✔ |

## 7. Dependencies, docs and scripts

| # | Action | Size | |
|---|---|---|---|
| 71 | Get the dependency PRs moving. The `npm audit` check fails on `main`, and #347 fails its tests and build. Split Electron and the agent SDK out of it. | M | ✔ |
| 72 | Before Electron 46 and 47: move off sync `safeStorage` and the old `console-message` arguments (`docs/electron-upgrade-plan.md`). | M | ✔ |
| 73 | `docs/user-stories.md`: remove the orchestration and Docker stories. That code is gone. | S | ✔ |
| 74 | `TODO.md`: drop the 94 finished items, keep the 77 open ones, and make one list of the Windows hand tests still owed. | S | ✔ |
| 75 | `DESIGN.md`: still says "conversation" and describes a New Conversation dialog. Update it, or cut it to what `CLAUDE.md` doesn't cover. | M | ✔ |
| 76 | Move finished plans and prototypes out of `docs/`, or delete them. Git keeps the history. | S | ✔ |

## 8. Your call

1. **Order against open PRs.** #350 (71 files) changes the "Needs me" flow and #265 the status bar. Merge or close them before 46-49, 65 and 69, or expect conflicts.
2. **Board and Grove map (both alpha, off by default).** Finish or drop? With the Board open the sidebar list stays, so each open thread shows twice, with two view bars and two search boxes.
3. **Grove names in Settings.** "Fences", "Tending" and "Seed packets" are the large text, with the real name small under it. I would swap them. The counter-argument is brand character.
4. **Always-on performance sampling.** On Windows `typeperf` runs nearly all the time with no off switch (`main/index.ts:242`, `main/perf-system.ts`). Put it behind a Diagnostics setting, or remove it?
5. **"Build fingerprint" strings** (`main/logger.ts:9`, `renderer/main.ts:7`). Fixed values, so every version logs the same build. If they are not a marker you put there on purpose, log the app version instead.
6. **Hand-run scripts.** Are `generate-icon`, `response-style-*` and `acp-spike` still used? `acp-spike` has its own lockfile and audit job.
