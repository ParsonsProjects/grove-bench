# Inbox: Plan

> **Status: proposal.** Nothing here is built. It joins up parts Grove already has (scheduled skills, follow-ups, PR auto mode, limits, the board) so threads start from triggers, and a plan-usage gate keeps them from using up the Claude subscription.

## The problem

Every thread starts with a click, and every trigger Grove knows about lives in its own place: schedules in the Skills drawer, follow-ups in their drawer, PR events per thread. Nothing decides *whether there is budget* for new work before it starts. The limits that exist act inside a thread once it is running, and the plan-usage alert only warns.

Assumed use, from the person asking: a Claude subscription (not an API key), and always supervised, or at least with the laptop on.

## What already exists

| Part | What it does | Gap for an inbox |
|---|---|---|
| Scheduled skills (`skill-schedules.ts`, `docs/skill-schedules-plan.md`) | Starts a thread on a timer, with a cap on open threads *per schedule* (`maxOpen`) | Time is the only trigger. No cap across schedules. An empty run (no issue to take) still costs a whole thread start, because the agent has to check the tracker itself |
| Follow-ups (`follow-ups.ts`) | Agents leave work for later; shown in a drawer and the board's first column | Starting one is a click |
| PR auto mode (`stores/pr.svelte.ts`) | Per thread: fixes failing CI and addresses trusted review comments, with at most 2 fix attempts per commit (`MAX_AUTO_FIX_ATTEMPTS`) | Only for a PR that a thread already has. Waits only at a hard rate limit (100%) |
| Limits (`shared/limits.ts`, `session-limits.ts`) | Pauses a thread before a tool call: spend per day and per thread, tool calls and minutes per turn | USD is an estimate on a subscription; the real limits are the plan windows. Spend only counts once a turn ends, so a running turn can't be stopped by it (`session-limits.ts:7`) |
| Plan usage (`adapters/claude-code.ts` `mapClaudeUsage`, `stores/planAlerts.svelte.ts`) | Reads the 5-hour and weekly windows with reset times; alerts at 80% (`planUsageAlertPercent`) | Alert only. A thread's queue pauses at a hard limit (`messages.svelte.ts` `isRateLimited`), not before |
| Board (`BoardPane.svelte`, `lib/board.ts`) | Columns: Follow-ups, Working, Needs you, Review, Done | Already looks like an inbox; it lacks a Queued column and actions on the cards |

## The idea

Three pieces, in this order of value:

1. **A gate** that every automatic start or automatic turn asks first: is there plan headroom, and is there room for one more thread?
2. **A queue** that triggers add to, instead of each one starting threads on its own.
3. **The board as the inbox**: a Queued column, and actions on the cards so most decisions need no trip into the thread.

### 1. The gate

One pure function in `src/shared/inbox-gate.ts`, used by the queue, by scheduled skills and by PR auto mode:

```ts
type GateResult =
  | { open: true }
  | { open: false; reason: 'plan' | 'slots' | 'review' | 'paused'; until?: number };

function gate(kind: 'start' | 'autoTurn', state: GateState, settings: GateSettings): GateResult;
```

It is closed when any of these holds:

- **Plan:** the 5-hour window is at or over `newWorkFiveHourPercent` (say 60%), or a weekly window is at or over `newWorkWeeklyPercent` (say 70%). `until` is that window's `resetsAt`, so the queue resumes by itself once the window resets. Automatic turns on threads already running use a higher pair (say 85% and 90%): finishing work in progress is worth more than starting new work. Prompts you type are never gated, as now.
- **Slots:** `maxWorking` threads started by the queue are already working (say 2).
- **Review:** `maxAwaitingReview` threads started by the queue are in Needs you or Review (say 4). This is the control that matters most if review, not starting threads, is the bottleneck: it stops Grove making work faster than you can read it.
- **Paused:** you pressed Pause on the inbox.

Why lower thresholds than 100%: the subscription is shared with your own interactive work. A queue that runs to the limit leaves you nothing for the next few hours.

**Stale usage.** Grove can only fetch plan usage through a connected thread (`agent-session.ts:1870`), and otherwise has the snapshot saved last time (`app-state.ts` `usageSnapshots`). Rule: if the snapshot is older than 15 minutes and no thread is connected, start at most one queued item; its first turn brings fresh figures with its rate-limit events.

### 2. The queue

Saved in `inbox.json` under userData, one list for every project, as follow-ups are. An item:

```ts
interface InboxItem {
  id: string;
  /** Unique per source, so the same issue never starts twice: 'github:owner/repo#123', 'linear:ENG-42', 'followup:<id>', 'schedule:<id>@<due time>'. */
  key: string;
  repoPath: string;
  source: 'followup' | 'github-issue' | 'linear' | 'schedule';
  title: string;
  /** Untrusted when it comes from an issue: sent to the agent as data, never as instructions. */
  body: string;
  url?: string;
  priority: 'high' | 'normal' | 'low';
  state: 'queued' | 'held' | 'started' | 'skipped';
  heldReason?: GateResult;
  threadId?: string;
  createdAt: number;
}
```

Each **source** is set up per project, the way a schedule is now: agent, skill, mode, new branch or project folder (reusing `ScheduleForm.svelte`). The thread's first message is the skill plus the item, as `skillRunPrompt` does for schedules.

Sources:

| Source | How Grove sees new work | Costs tokens to check? |
|---|---|---|
| Follow-ups | Already in `follow-ups.json`. Per project, choose: queue new ones automatically, or a Queue button on the card | No |
| GitHub issues with a label | `gh issue list --label <label> --json number,title,body,author,url,updatedAt` every few minutes, through `runInAgentHost` like the other gh calls | No |
| Linear | Linear's GraphQL API with a personal API key kept in `credentials.ts` ([Linear API docs](https://linear.app/developers/graphql), not checked from this session) | No |
| Schedules | A due schedule adds an item instead of starting a thread itself | Only when it runs |
| PR events (CI failed, review comments) | Stay with PR auto mode: they continue the thread that owns the PR, so they aren't queue items. They do ask the gate first (`autoTurn`) | Only when it runs |

The main win of Grove-side sources over today's "schedule a skill that asks Linear" is that checking for work costs nothing. Only an item that exists starts a thread.

**Trust.** Anyone can open an issue on a public repository, and the agent would act on its text. Only queue issues whose author is OWNER, MEMBER or COLLABORATOR, as PR auto mode already does for review comments (`lib/pr-watch.ts` `isTrustedAssociation`). Others show as queued but held, and need a click to start.

**Who starts the thread.** As with schedules, main keeps time and the queue, and the window starts the thread through `draftStore.startThreadFor`, so a queued thread looks and behaves like any other.

### 3. The board as the inbox

- A **Queued** column between Follow-ups and Working, with held items showing why ("Plan at 64%, resumes 15:40", "2 threads working", "4 waiting for review").
- Actions on cards, so the common answers take one click:
  - Queued: Start now (skips the gate, as Run now does for schedules), Skip, move up or down.
  - Needs you: Allow or Deny a permission, Continue or Stop at a limit, answer a question with its options.
  - Review: Open diff, Create PR, Merge (when checks pass), Close thread.
- An inbox bar above the board: Pause or Resume, the gate's state, and the plan windows.

A new inbox view was considered and dropped: the board already sorts threads by what they need, so a second list would be another place to click.

## Decisions

| Question | Choice | Why |
|---|---|---|
| Webhooks or polling | Polling | Grove is a desktop app with no public address. It already polls PRs every 60 seconds (`stores/pr.svelte.ts` `POLL_MS`) |
| Budget measure | Plan windows (percent), not USD | On a subscription the windows are what run out. USD stays for API-key users |
| Thresholds | Lower for new threads than for automatic turns on running ones | Abandoning half-done work wastes what it already used |
| Lock against starting twice | Grove's own record (`key`) | Works for every source. Moving a Linear issue to In Progress can stay the skill's job, as now |
| Untrusted issue text | Collaborators only start on their own; the text is sent as data | The same rule PR auto mode uses |
| Where it lives | The board, plus settings in Limits | No new view to learn |

## Phases

1. **Gate.** `inbox-gate.ts` with tests; scheduled skills and PR auto mode ask it; settings in Limits (thresholds, `maxWorking`, `maxAwaitingReview`). Useful on its own: it protects the plan from what already runs automatically.
2. **Queue and Queued column**, with follow-ups and schedules as sources.
3. **GitHub issue source**, collaborators only.
4. **Actions on board cards** for Needs you and Review.
5. **Linear source**, if the skill-based approach turns out too costly. Count empty schedule runs first to see.

## Open questions

- Is review or starting the bigger cost in clicks? It decides whether phase 4 should come before 2.
- Default thresholds: 60% and 70% are guesses. The usage ledger (`usage-ledger.ts`) could show what a typical queued thread uses of a window before picking them.
- Should one thread from the queue be allowed to run to the hard limit if it started under the threshold, or be paused at the higher threshold? Proposed: paused at the higher one, asking in the thread as limits do now.
- What counts as "done" for an item: thread closed, PR merged, or issue closed? It affects `maxAwaitingReview`.

## Risks

- **It runs only while Grove is open**, in the window or the tray (`close-to-tray.ts`). A laptop that sleeps stops it, and missed polls just run on wake; nothing piles up because the gate still applies.
- **Throughput is unproven**, as the schedules plan already says. Count per source how many started threads end in a merged PR, and drop sources that don't pay off.
- **Plan figures come from an experimental SDK call** (`/usage`, per the comment on `ClaudeUsageResponse`). If it changes, the gate should fail closed for new work (hold the queue) rather than open.
