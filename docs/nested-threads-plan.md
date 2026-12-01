# Nested threads: Plan

> **Status: plan, nothing built.** Two Slack-like ideas for threads: **side
> threads** (ask about a thread without changing it) and **child threads**
> (one level of nesting in the sidebar). Side threads are Claude Code only at
> first; child threads work for every agent.

## What was agreed

- A side thread forks the thread's Claude Code session and runs a separate,
  read-only query. You can reply to it more than once.
- Side threads are kept, not thrown away.
- A thread started from a follow-up nests under the thread that added the
  follow-up.
- A child thread is in the same project as its parent.
- One level only. A child of a child goes under the top parent.
- Claude Code first.

## Why not Claude Code's `/btw`

`/btw` asks about the current work without adding the exchange to the
conversation. It can run while Claude is working, but it has no tools and
gives one answer per question ([interactive mode docs](https://code.claude.com/docs/en/interactive-mode)).
The SDK's runtime (0.3.281) has an `askSideQuestion` method on the query that
looks like what `/btw` uses, but it isn't in the published types
(`sdk.d.ts`), so it is undocumented and could change in any release.

A fork uses public options (`resume`, `forkSession`, `sessionId`), can read
files and takes follow-up replies. It is slower to start. If that turns out
too slow, look at `askSideQuestion` again.

## Why not Groups or the Subagent panel

- Groups (`stores/groups.svelte.ts`) list related threads across projects,
  flat, and a thread is in at most one group.
- The Subagent panel shows Claude's own subagents, which the agent starts,
  not you.

## Side threads

### Where you see it

- **Reply in side thread** in a message's right-click menu
  (`lib/activity-menu.ts`, beside Rewind to this message), and in the
  selection menu (`SelectionMenu.svelte`, beside Bookmark), which quotes the
  selected text in the first question.
- It opens in the dock beside the thread (`SideDock.svelte`), and stays in
  the thread it came from, as the Subagent panel does.
- The panel shows the anchored message at the top (a few lines; click to jump
  to it), then the side thread's messages, then a message box. Replies
  stream, and there is a Stop button.
- Under the anchored message in the thread: **2 replies**, which opens the
  panel. A back arrow in the panel lists the thread's side threads, newest
  first.
- On an answer: **Copy to message box** (puts it in the thread's message box,
  not sent). In the panel header: **Open as thread** (a child thread, below)
  and **Delete**.
- The panel says that files are read as they are now, not as they were at
  the anchored message, and that a running turn may be changing them.
- A side thread's status stays in the panel and on its "replies" link. It
  doesn't change the thread's status or the title bar counts.
- Hidden for a thread that isn't on Claude Code or has no
  `providerSessionId` yet.

### How it runs

**Fork.** The first reply starts a query with `resume: <thread's
providerSessionId>`, `forkSession: true` and `sessionId: <a uuid Grove
picks>`. The SDK allows a custom `sessionId` only together with
`forkSession` (`sdk.d.ts`). Later replies resume the side thread's own id,
without forking. The thread's own session is left alone: a fork goes to "a new
session ID rather than continuing the previous session" (`sdk.d.ts`, on
`forkSession`). Today the adapter only sets `forkSession` together with
`resumeSessionAt`, for rewind (`claude-code.ts:2165-2167`), so
`AdapterConfig` needs `forkSession` and `sessionId` of its own.

**What it sees.** The whole thread up to the fork point. The anchor only
decides where the side thread shows. Cutting the context at the anchor would
be "try again from here", which we dropped.

**Fork point.**

- Thread idle: the end of the thread.
- Turn running: Grove doesn't track a safe point mid-turn. The newest uuid can
  belong to a tool call whose result hasn't come back, and Grove drops the
  uuids of tool-result entries (`claude-code.ts:600-618`). So fork at the end
  of the last finished turn, as rewind does (`lastTurnUuid`,
  `agent-utils.ts:540-557`), using `resumeSessionAt`. Then add a short note,
  written by Grove, to the first side message: the running turn's text and
  tool calls so far, trimmed. The side agent knows what's happening without
  forking a half-written turn.

**Same prompt as the thread, so the cache can hit.** Use the thread's model,
controls (effort, thinking), permission mode, system prompt (with Grove's
appended memory and follow-ups text, `session-config.ts:132-157`), MCP
servers and Grove tool servers. Put the side instructions ("this is a side
question; you can only read; answer briefly; don't carry on the thread's
task") in the first user message. Changing the tools invalidates the whole
prompt cache, and changing the system prompt invalidates it from there on
([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)).
So read-only is enforced when a tool is called, not by changing the tool
list.

**Read-only, enforced by a PreToolUse hook.**

- Read-safe mode is not read-only. At the SDK level it is `acceptEdits`
  (`toSdkPermissionMode`, `claude-code.ts:291-297`).
- Grove's `allowedTools` is checked in `canUseTool`. The SDK only calls that
  for calls that need asking, so calls Claude Code approves itself (reads in
  the working folders, edits under `acceptEdits`, the user's allow rules)
  never reach it.
- A PreToolUse hook runs first, on every call, and its deny holds even in
  `bypassPermissions` ([permissions](https://code.claude.com/docs/en/agent-sdk/permissions),
  [hooks](https://code.claude.com/docs/en/hooks)). Grove already uses one
  for limits (`limitHook`, `claude-code.ts:268-288`).

So the side query gets a second PreToolUse hook. It lets through what
`isReadOnlyToolCall` accepts (`read-only-tools.ts:290-309`: Read, Grep, Glob
and the like in the worktree, read-only shell, git, gh and npm commands) and
Grove's read tools (`memory_list`, `memory_read`, `followup_list`, and the
Preview read tools). It denies everything else with a reason the agent sees,
including:

- Edit and Write
- other shell commands
- `memory_write` and `memory_delete`
- `followup_add` and `followup_done`
- `preview_click` and `preview_type`
- WebFetch and WebSearch (Read-safe doesn't auto-approve them either)
- tools from other MCP servers, because the hook can't tell their reads from
  their writes

The side query's `canUseTool` allows a read-only call and denies anything
else that reaches it, so it never prompts. The read-safe sandbox, with no
folder it may write to, is a second layer.

**Its own query.** The adapter is shared, and `start()` keeps each query's
state local (`claude-code.ts:2036-2044, 2212-2224`). But a thread's
`ManagedSession` has one slot each for `queryHandle`, `isStartingQuery` and
`pendingPermissions`. So side queries live in a new `SideThreadManager` in
main, with their own handle and emitter, and never touch those slots. A side
query never asks for permission, so there is no prompt to route.

**Lifetime.** One side query per thread at a time. It stays open while its
panel is open, and replies are sent into it. It closes when the panel
closes, when it has been idle for a few minutes, or when the thread is closed
or deleted.

**Cost and limits.**

- Pass the thread's running totals as `priorCostUsd`, `priorTokens` and
  `priorModels`. A fork's running total starts from the parent's
  (`running-cost.ts`), and without them the first reply is charged the whole
  thread's cost. The adapter seeds them only when resuming
  (`claude-code.ts:2212-2219`), which a fork is.
- Record each reply in the usage ledger under the thread, marked as a side
  reply (`recordOf`, `usage-ledger.ts:51`). Add it to the thread's spend and
  today's (`turnEnded`, `session-limits.ts:163-176`). Run the limit hook on
  the side query too.

### Data

- Kept in main, outside the events folder: the usage ledger's backfill reads
  every `.jsonl` there as a thread (`usage-ledger.ts:206-220`).
  - `userData/side-threads/<threadId>.json`: the list. Each `SideThread` has
    `id`, `anchorUuid`, `anchorIndex` (a hint), `anchorText` (a snippet),
    `providerSessionId`, `title` (the first question), `createdAt` and
    `lastAt`.
  - `userData/side-threads/<threadId>/<sideId>.jsonl`: its events, as
    `AgentEvent`s, so the thread's renderer can draw them.
- The anchor works like a bookmark's: `messageUuid`, plus an index that may go
  stale, looked up again with `findEventIndexByUuid`
  (`shared/types.ts:2714-2727`). Assistant events carry the SDK's uuid and
  user messages carry one Grove makes. Either works, because the anchor is
  never sent to the SDK.
- If a rewind or `/clear` removes the anchored message, the side thread stays
  and is listed as "Its message was rewound", with the snippet.
- Deleting a thread deletes its side threads.
- Markdown export leaves side threads out, as it does subagents.

## Child threads

### Data

- `parentSessionId?: string` on the manifest entry
  (`worktree-manager.ts:85-147`). Missing means top level, so no migration is
  needed. Copy it to `WorktreeInfo` wherever entries are copied by hand
  (`list()`, `getWorktreeOrManifest`, the `remove()` fallback) and to
  `SessionEntry` (`restore-worktrees.ts:45-61`).
- Set when the thread is made: `Draft` / `ThreadSetup` → `buildOpts` →
  `CreateSessionOpts` → `startNewSession`, which checks it and passes it to
  `create()` or `registerDirect()`.
- Main checks that the parent exists, is in the same project and isn't the
  thread itself. If the parent has a parent, it uses that one instead.
- **Move to top level** on a child's menu clears it.
- Deleting a parent: main clears `parentSessionId` on its children in the
  same manifest write that removes the parent. The renderer does the same in
  `forgetConversation` (`lib/forget-conversation.ts`). Closing a parent
  changes nothing.

### Where children come from

1. **Open as thread** in a side thread: the New thread draft, in the same
   project, with the parent set and the first message filled in with the
   anchored snippet and the side thread's questions and answers. You can edit
   it first.
2. **Follow-ups**: `openFollowUp` keeps the follow-up's `fromSessionId` on the
   draft, and `launch` uses it as the parent if that thread still exists.
   The parent is always in the same project: an agent's follow-up takes its
   thread's project (`main/follow-ups.ts:263-270`), and changing the draft's
   project drops the follow-up (`draft.svelte.ts:380-382`). A follow-up added
   by hand has no `fromSessionId`, so its thread isn't nested.
3. **New thread under this one** in the thread menu (`getContextMenuItems`,
   `Sidebar.svelte:206-230`).
4. Later: threads an agent starts itself (`TODO.md:182`).

### Sidebar

Today the sidebar has three lists: Threads (open tabs, flat), Groups (flat,
per group) and Projects (by project, then by branch when a branch has more
than one thread).

- **One rule everywhere:** a child is drawn under its parent when the parent
  is in the same list. Otherwise it is an ordinary row with a small "under
  *parent name*" caption. This holds in all three lists and under the triage
  filters, so a filter never hides a child.
- **Projects:** children leave the branch grouping and go under their parent.
  Branch groups hold top-level threads only. A parent inside a branch group
  puts its children one step further in.
- **Folding:** a parent row gets a chevron. Fold state lasts for this run
  only, as branch groups' does (`Sidebar.svelte:1091-1099`), and starts
  open. A folded parent shows its child count and the children's attention
  dots (`headerCounts` and `AttentionCounts`, `Sidebar.svelte:1164-1172`),
  so a child that needs you still shows.
- **Order:** children use the same sort as other rows (`session-sort.ts`).
  A parent's place depends on itself only.
- **Elsewhere:** Board cards and Agent monitor rows show the "under *parent*"
  caption. The finder stays as it is.

## Phases

1. **Child threads.** Data, sidebar, New thread under this one, follow-up
   auto-nest and Move to top level. Every agent, no SDK risk.
2. **Side threads, spike.** On Windows: fork a real thread, idle and mid-turn,
   and check cache reads and start time (below).
3. **Side threads, main.** `SideThreadManager`, the fork options, the hook,
   cost and storage.
4. **Side threads, UI.** The dock panel, the "replies" link, the list, Open
   as thread and Copy to message box.

## Tests

- `worktree-manager`: `parentSessionId` written and read back; cleared when
  the parent is removed; a child of a child goes to the top parent; a
  different project is refused.
- Draft: a follow-up start sets the parent; changing the project drops it; a
  deleted `fromSessionId` gives no parent.
- Sidebar: children under their parent in each list; the caption when the
  parent isn't in the list; a folded parent's counts.
- Side hook: allows read-only calls; denies Edit, Write, other shell
  commands, Grove's write tools and other MCP tools, in every permission
  mode.
- Fork options: the first reply sends `resume`, `forkSession` and
  `sessionId`; later replies send `resume` only; a mid-turn fork uses the
  last finished turn's uuid; the prior totals are passed.
- Ledger: a side reply is recorded under its thread and marked; side thread
  logs aren't read by the backfill.
- Anchor: found by uuid after a reload; shown as rewound when its message is
  gone.

## Still to check

- **Cache.** Does the first side reply read the thread's cache? Look at
  `cache_read_input_tokens` on its result. Anything in Claude Code's system
  prompt that changes between processes (Grove's follow-up titles, or
  anything Claude Code computes at start) would make it miss. A miss means
  the first reply pays for the whole context again: say so in the UI.
- **Forking a transcript that is being written.** The thread's Claude Code
  process keeps appending to it while the fork reads it, on Windows.
- **Transcript entries.** Does Claude Code write each content block as its
  own transcript entry? If it does, a mid-turn fork could include more of the
  running turn instead of Grove's note.
- **Start time.** How long a side query takes to start on Windows
  (`perf-steps`). If it's too slow, look at `askSideQuestion` again.
- **Claude Code's transcript files** for side forks: whether to delete them
  when a side thread or its thread is deleted.
- **Skill runs:** should a thread started by Run in a thread's Skills drawer
  (`startSkillThread`, `lib/skill-thread.ts`) nest under that thread too? It
  is the same kind of "started from this thread" as a follow-up.

## Decisions

| Question | Choice | Why |
|---|---|---|
| How side questions run | A fork and a separate query | Public options; reads files; takes replies. `askSideQuestion` is undocumented |
| Kept or thrown away | Kept | Agreed |
| What a side thread sees | The whole thread up to the fork point | The anchor is placement only |
| Mid-turn | Fork at the last finished turn, plus Grove's note of the running turn | No safe fork point is tracked mid-turn |
| How read-only is enforced | A PreToolUse hook | Runs on every call, before the permission flow, and holds in every mode |
| Tools and system prompt | Same as the thread | Lets the prompt cache hit |
| Follow-ups | Nest under the thread that added them | Agreed |
| Project | Same as the parent | Agreed |
| Depth | One level; a child of a child goes to the top parent | Agreed |
| Agents | Side threads: Claude Code. Child threads: all | Side threads need Claude Code's fork |
| Parent deleted | Children move to the top level | Nothing is lost with it |

## Sources

- [Claude Code interactive mode (`/btw`)](https://code.claude.com/docs/en/interactive-mode)
- [Agent SDK: configure permissions](https://code.claude.com/docs/en/agent-sdk/permissions)
- [Claude Code hooks](https://code.claude.com/docs/en/hooks)
- [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- `@anthropic-ai/claude-agent-sdk` 0.3.281, `sdk.d.ts`: `forkSession`,
  `sessionId`, `resumeSessionAt`, `persistSession`; `sdk.mjs`:
  `askSideQuestion`
