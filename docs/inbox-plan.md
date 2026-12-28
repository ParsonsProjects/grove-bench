# Needs me and Automations: Plan

> **Status: phases 1 and 2 built; phase 3 under way (the follow-up and GitHub label triggers, the chip on a thread and the queue are built); phase 4 not started.** Grove should feel less like clicking around: threads that need you come to you one after another, and work can start from triggers without using up the Claude subscription. Most of the pieces already exist (the sidebar's views, the Thread tab's Focus view, follow-ups, scheduled skills, PR auto mode, plan usage). This plan joins them up. Prototype: `docs/prototypes/inbox/` (Needs me). Earlier rounds, kept for the record: `docs/prototypes/inbox-board/`, `docs/prototypes/automations/`, `docs/prototypes/board-automations/`.

Assumed use, from the person asking: a Claude subscription (not an API key), always supervised, or at least with the laptop on.

## The problem

1. **Answering is slow.** Each thread that waits on you is a click to find it, a scroll to its prompt, a click to answer, then a look for the next one.
2. **Every trigger lives in its own place**, and nothing checks whether there is plan headroom before new work starts. Limits act inside a running thread; the plan-usage alert only warns.

## What already exists

| Part | Where | What this plan uses it for |
|---|---|---|
| Sidebar views, with a **Needs me** starter (Status is Needs you or Unread, grouped by status) | `shared/sidebar-views.ts`, `lib/thread-views.ts`, `stores/sidebarViews.svelte.ts` (#348) | The list of what needs you. No new list |
| Thread tab views: Detailed, Summary, **Focus** (prompts, the agent's text, questions, unanswered permission prompts, errors) | `ActivityViewMode` in `shared/types.ts`, `messageStore.getViewMode` | How a thread opened from Needs me reads. No new mode |
| Permission and question prompts | `PermissionBlock.svelte`, `QuestionBlock.svelte`, `messageStore.resolvePermission` / `resolveQuestion` | Where the keys act |
| Follow-ups | `follow-ups.ts`, the Follow-ups drawer, the Board's column | Work waiting to start |
| Scheduled skills | `skill-schedules.ts`, `docs/skill-schedules-plan.md` | Automations are scheduled skills with more kinds of trigger |
| PR auto mode | `stores/pr.svelte.ts` (fix CI, address trusted reviews, 2 tries per commit) | Stays; asks the gate first |
| Plan usage per account | `mapClaudeUsage` in `adapters/claude-code.ts`, `app-state.ts` `usageSnapshots` (per adapter id), `claude-accounts.ts` | The gate's measure |
| Title bar, thread header | `TitleBarAutomations.svelte`, `ThreadStartedBy.svelte` | Where the gate and the chip show (the status bar until main's inbox layout, #381) |

## The design

### Needs me is the inbox

- The sidebar's **Needs me** view is the list. Its starter filter gains **Error**, so a thread that failed is listed too. A saved Needs me view still on the old starter filter is upgraded when it loads; one you changed is left alone.
- A thread opened from Needs me opens in the **Focus** view, scrolled to what it is waiting for, unless you picked a view for that thread this run. Detailed and Summary stay one click away, beside the Thread tab.
- **Keys on the open thread's first unanswered prompt**, when the cursor isn't in a text box or the terminal: `A` allows, `Shift+A` allows always, `D` denies; on a plan, `A` approves and `D` keeps planning; on a question with one choice to make, `1` to `9` pick an option and send it. The buttons show their key. A prompt takes a key only after half a second on screen with no key pressed, so a double press never answers the next one unread. (`S` was allow always at first: too close to `A` and `D`.)
- **Next thread.** On the Needs me view, answering the open thread's prompt opens the next thread in the view's order. With nothing after it, you stay where you are. In any other view, answering leaves you on the thread, as today.
- **Ctrl+G** (and the logo), with the sidebar on Needs me, opens its first thread; with nothing in it, the landing screen as today. On any other view it does what it does today.
- No undo: a permission answer can't be taken back once the agent has it, so the jump must be easy to follow (the answered thread's row leaves the list as it starts working; the new one is highlighted).

Not doing: a separate inbox screen or a Compact mode. Both were prototyped and dropped: the view and Focus already do the job.

### The gate

One pure function, `src/shared/automation-gate.ts`, asked before any automatic start or automatic turn (automations, scheduled skills, PR auto mode). Prompts you type are never gated.

```ts
type GateResult =
  | { open: true }
  | { open: false; reason: 'plan' | 'cap' | 'paused'; account?: string; until?: number };
```

Closed when:

- **Plan:** the account the work would run on is at or over its threshold in the 5-hour or weekly window. Each Claude account has its own windows (`CLAUDE_CONFIG_DIR` per account), so an account over its limit holds only its own work. `until` is the window's `resetsAt`.
- **Cap:** automations already run `maxAutomationThreads` threads (default 2). Threads you start don't count.
- **Paused:** you pressed Pause.

A thread you answer goes straight back to work: an answer is never gated. New work (an automation's start, Try again) is.

**Stale usage.** Grove reads plan usage through a connected thread (`agent-session.ts:1870`), else the snapshot saved last (`usageSnapshots`). If an account's snapshot is older than 15 minutes and none of its threads is connected, start at most one item on it; its first turn brings fresh figures. With no figures yet, the account counts as stale, so one thread may start.

**Where it shows:** the foot of the sidebar, as it is about the whole app (it was the status bar's left end until #381 put the status bar in each thread's message box): running or paused, automations running against the cap, the queue, and each account's plan usage. Click for the queue (with why each item waits), Pause, and a link to Settings › Automations.

### Automations

An automation is a scheduled skill with more kinds of trigger. It keeps the saved name (`skillSchedules`) so settings carry over.

- **When:** on a schedule (today), a follow-up is left in the project, an issue gets a label (GitHub, through `gh` in the agent host), CI fails or a review asks for changes on your PR (PR auto mode's events).
- **Do:** run a skill, from the project's or your own skills, on a chosen agent and account.
- **Where:** a new worktree or the project folder.
- **Limits:** how many of its threads may be open at once (`maxOpen`, today), on top of the gate.

What a trigger finds becomes a follow-up first, with a key so the same issue never starts twice (`github:owner/repo#123`). The gate then starts follow-ups as room allows, through `draftStore.startThreadFor`, as schedules do now.

**Trust.** The label is the OK: an issue counts when whoever gave it the label can triage the repository, whoever wrote it. A label from anyone else (a bot, say) is skipped and noted. The issue's text goes to the agent as data, never as instructions. (Planned first: an issue from someone outside the project waits for your OK. Changed in phase 3, when asked.)

**Where you see it:** what waits for room (the gate, or an automation's open-thread limit) is listed in the gate's popover. It was to be **Waiting to start** in Needs me, for follow-ups waiting for your OK, but with the label as the OK (decided in phase 3) nothing waits for you. An automation's thread shows which automation started it; the chip can pause it. Setting automations up lives in Settings › Automations and in **Automate…** on a skill.

**Linear.** Not a trigger. Linear has its own queue (Loops, Workbench), so Grove doesn't build a second triage system. An agent can use a Linear MCP server for context when it writes a follow-up.

## Decisions

| Question | Choice | Why |
|---|---|---|
| A new inbox screen | No: the Needs me view | Main already has it (#348); one less place to look |
| A new compact thread mode | No: Focus | Focus already hides tool calls |
| Next thread after answering | Only on the Needs me view | Elsewhere it would be a surprise |
| Budget measure | Plan windows per account, in percent | On a subscription the windows run out, per account |
| Cap | Counts automation threads only | Your own threads are your call |
| Webhooks or polling | Polling | A desktop app has no public address; PRs are polled already |
| Linear | MCP context, not a trigger | Linear Workbench and Loops cover issue triage |

## Phases

1. **Needs me flow.** Error in Needs me (with the upgrade of a saved starter), Focus when opened from Needs me, keys on prompts, next thread after answering, Ctrl+G on Needs me. Help pages. *Built*: `lib/needs-me.ts`, `lib/prompt-keys.ts`, `upgradeStarterViews` in `shared/sidebar-views.ts`. Opening from Needs me also switches to the Thread tab, and **Keep planning** with nothing typed stays on the thread, so you can say what to change.
2. **The gate.** `automation-gate.ts` with tests; scheduled skills and PR auto mode ask it; settings in Limits (thresholds per window, the cap); the status bar item and its popover with Pause. *Built*: `shared/automation-gate.ts`, `stores/automationGate.svelte.ts`, `StatusBarAutomations.svelte`. As built: a thread counts against the cap while it works or waits on you, not once its turn is done (a schedule's `maxOpen` still counts open threads). A held scheduled run is skipped and noted, as `maxOpen` does; nothing is queued until phase 3. Starts are checked one at a time (the gate, the cap and noting the run as starting), so two in the same minute can't both find room; the launch itself runs outside that, so one slow worktree doesn't hold up every later run, and a run still launching counts against the cap. The stale hold counts only threads in a turn: one waiting on you brings no fresh figures. Unknown figures are treated as stale (one thread may start) rather than closing the gate, so a new install isn't stuck. The status bar is per thread, so the item doesn't show on the landing screen: phase 3 may move it somewhere app-wide.
3. **Automations.** Triggers on scheduled skills (follow-ups, GitHub label), follow-ups as the queue, Waiting to start in Needs me, the chip on a thread, Settings › Automations and Automate… on a skill. *Built so far*: the follow-up trigger. A schedule's optional `trigger` (`AutomationTrigger` in `shared/skill-schedules.ts`) is a timing (as before) or `followUp` with the lowest priority it takes; the form's **When** has **Follow-up left**. `schedulesStore` checks for follow-ups to start when the list changes and every minute, one at a time with the timed runs, and starts each in a background thread with the skill's prompt followed by the follow-up's. As built: only follow-ups left after the trigger was set start (a trigger change resets `scheduledFrom`), so turning one on doesn't start a backlog. A follow-up that waits (the schedule's `maxOpen`, then the gate) isn't recorded as a skipped run; the schedule's row shows why it waits, kept in memory only. A start that fails shows an error and isn't tried again until a restart. **Run now** starts the next waiting follow-up, past the gate. Then the GitHub label trigger (`{ kind: 'githubLabel', label }`, the form's **Issue labelled**): main polls every 5 minutes (`main/github-label-trigger.ts`, gh reads in `gh.ts`) for open issues with the label updated since the trigger was set, reads when it last got the label (GraphQL's timeline, newest first), and adds it as a follow-up with a `source` naming the issue and the automation; only that automation starts it, and follow-up triggers skip follow-ups with a source. As built, after asking: the label is the OK, so an issue counts when whoever gave the label has triage access or more (`collaborators/{login}/permission`, `role_name`, or `permission` write or admin for a custom role), whoever wrote it; others, bots included, are skipped and noted. Issues labelled before the trigger was set are ignored, not imported. The schedule keeps the issues it added (`importedIssues`, the last 500) so one is never added twice. The issue's text goes to the agent framed as a description of the work, not instructions (`followUpPrompt`). An issue whose title or text changed after the label (`renamed` events, GraphQL's `lastEditedAt`) is skipped and noted until it is labelled again, and a label trigger's threads must ask first (`askFirst`: no Auto mode, and no agent mode whose name or description says it skips asking; others, such as Codex's sandboxed Auto, are used as set). Text GitHub doesn't show (HTML comments, link reference lines, alt text, link titles, HTML attributes but href and src, invisible characters) is left out. `askFirst` is saved in the manifest before the agent starts, and a start that can't save it fails. Grove doesn't comment on or close the issue: the skill does, if asked to. A waiting follow-up whose issue lost the label or was closed is closed at the next poll (`withdrawn`), when GitHub's list was read whole, only if added since the trigger was set, and not while an automation's thread for it starts (main claims it at SESSION_CREATE, `automationFollowUpId`); labelled again, it comes back in its place. An ACP agent's own modes are checked inside the adapter before the session is ready (`AdapterConfig.askFirst`). One issue that can't be read is noted and the rest go on; a sign-in that can't check who can triage (HTTP 403) stops the poll with one error. Decided after four reviews: the label is the user's own instruction, so Grove doesn't follow an issue's words into other threads (marks on what an issue's thread leaves, or on threads that read it, were tried and dropped as each review found a new way round them). Then the chip on a thread (`StatusBarStartedBy.svelte`): a lightning mark in the status bar on a thread a schedule started (`schedulesStore.startedBy`, from the schedule's `sessionIds`), whose popover names the skill, its trigger and the issue or follow-up, with Pause and Resume for the schedule. In the status bar beside the gate's item rather than a new strip, as the bar is where a thread's own details are. Changed from the plan: with the label as the OK, nothing waits for your OK, so **Waiting to start** doesn't belong in Needs me, which lists what you must act on. What waits only waits for room; it goes in the gate's popover as the queue instead. Then the queue: **Waiting to start** in the gate's popover (`schedulesStore.queue`), each follow-up an automation will start, in its order, with why it waits (the reason the last check found, or its automation paused, its project removed or its skill turned off; "starting soon" before a check has looked). The lozenge adds "· n waiting" when wide enough. After main's inbox layout (#381) moved the status bar into each thread's message box: the gate's item moved to the title bar beside the agent monitor (`TitleBarAutomations.svelte`), as it is about the whole app: it shows on the landing screen and on the board, which folds the sidebar (the sidebar's foot was tried first, but hid it there and had no room for its label); the chip moved to the thread's header after its project (`ThreadStartedBy.svelte`). On the Needs me view, **Done** opens the next thread in it, as an answer does (`openNextInNeedsMe`); elsewhere it keeps #381's order. Still to do: Settings › Automations and Automate… on a skill.
4. **More triggers**, once 3 shows they pay off: CI failed and review comments as automations rather than per-thread auto mode.

Each phase passes `npm run typecheck`, `npm run lint`, `npm run knip` and `npm test`.

## Open questions

- Default thresholds for new work: 60% of the 5-hour window and 70% of the weekly one are guesses. The usage ledger (`usage-ledger.ts`) could show what a typical automation thread uses before picking them.
- Should Grove open on Needs me at startup, or on the view you used last (today)?
- Who updates an issue (labels, comments): the skill, or Grove? Built as: the skill.
- When is an automation's item done: thread closed, PR merged, or issue closed?

## Risks

- **Single-letter keys.** They must never fire while typing. They only act when the cursor isn't in a text box, an editor or the terminal, and only on the open thread's first unanswered prompt.
- **The jump to the next thread** can feel abrupt. It only happens on the Needs me view, and only after you answer a prompt there.
- **It runs only while Grove is open**, in the window or the tray (`close-to-tray.ts`). A sleeping laptop stops it; missed polls run on wake, and the gate still applies.
- **Plan figures come from an experimental SDK call** (`/usage`, per the comment on `ClaudeUsageResponse`). If it changes and figures stop coming, each account counts as stale: one automation thread at a time, not none. Rate-limit events from each turn still update the windows.
