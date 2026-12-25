# App direction prototypes

Three ways the whole app could work, drawn from the brand kit (`BRAND.md`, `src/shared/brand.ts`, `docs/ui-kit.md`) and the app's logic, not from today's screens. No sidebar, no workspace tabs, no status bar. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. It's one self-contained file (fonts and icons inlined). The bar at the top switches between designs and between Night and Paper. The URL hash keeps your choice, e.g. `index.html#timeline-paper`.

All three run on the same ten sample threads and the same simulated agents, and state carries over when you switch. Allow a command in one and it's working in the others. "Start over" resets it. Made for a desktop window, 1100px and wider.

## The three directions

| | 1 · Queue | 2 · Timeline | 3 · Review desk |
|---|---|---|---|
| The idea | You are the bottleneck, so the app brings you the next thing that needs you | Time is what you lose with many agents, so show it | The code is the product, so it is the page |
| Main view | One card at a time, with everything needed to decide | A lane per thread. Amber stripes are time spent waiting for you | The branch's diff as one document, with the agent's reasons and your comments in the margin |
| Threads live in | The pile, soonest to time out first. Busy and sleeping ones sit in the grove below | Lanes, grouped by project | Folders along the bottom |
| Answering | `1` `2` `3`, or type a reply | Allow or Deny in the lane, the rest in the panel below | Beside the code. An edit waiting for permission shows in place, marked "Not applied yet" |
| Built for | Clearing a backlog fast | Coming back after a break | Careful review before a PR |
| Weak spot | You don't choose the order, and there's no overview | Dense. Short turns are slivers. Worst for one long thread | Weak while there are no changes yet (plans, questions, research) |

## Try this

1. **Queue:** press `2` then `Enter` to answer the question, then `1` to allow the next one. Clear the pile to see the empty state.
2. **Timeline:** allow the webhook edit from its lane. Arrow keys move between threads and turns.
3. **Review desk:** hover a line in the cart fix, comment on it and send. Then open "Check webhook signatures" to see an edit that isn't applied yet. "Create PR with agent" goes through checks to merge.

## Taken from the app

- Permission buttons and what they cover (`always-allow.ts`), the 30 minute timeout (`PERMISSION_TIMEOUT_MINUTES`), and plan approval switching to Edit mode (`PermissionBlock.svelte`).
- The five ship steps and one next step (`ship-track.ts`), and asking before a merge (`PrNext.svelte`).
- Line comments that go with your next message, the agent modes, and the status colors and characters (`agent-sprite.ts`).

## Two rules the queue needs

- **The card you're reading never changes by itself.** New requests join behind it.
- **Answer keys do nothing for the first 0.7 seconds of a new card,** so pressing `1` twice can't allow a command you haven't read. The key hints fade in to show it.

## What a real build would need

- **When a request arrived.** `permission_request` has no time (`src/shared/types.ts`). The queue's order and countdown, and the timeline's amber stripes, both need one. `user_message` and `result` have `at`, so the turn blocks can be drawn today, except for older history without it.
- **When you were away.** Main can tell whether the window is in front (`notifications.ts`), but doesn't keep a record.
- **Which turn made which change.** The desk's margin notes assume each hunk links back to a message. Edits carry their old and new text, so many can be matched, but not changes made by shell commands or by you. Those would have no note.
- **Closed threads, search, settings, memory, follow-ups, terminal and preview** have no place in these designs yet.

## Where they bend the brand

- The queue's headline is 22px JetBrains Mono. The type scale stops at 16px.
- The timeline's stripes are a new pattern: amber still means "needs you", but as a length of time.

## My take

Build the **Queue** first. It changes the most about working with many agents and needs one new field. The Review desk is the best place for its "Review changes" button to lead, so those two fit together.

I'd keep the Timeline as a second view, not the home screen. It's the best answer to "what happened while I was gone?", but that's a question you ask a few times a day.

The case against the queue: it can push you to answer fast rather than well. If you mostly run one or two threads, it's also more ceremony than help, and the Review desk is the better base.

None of this is tested with users. It's judgment from the code and the brand kit.

## Open questions

- ~~How many threads do you usually have open at once?~~ Ten or more, which favors the queue. The desk's folders start to scroll sideways at that count, so it would need another way to pick a thread.
- Should the queue order by time left, or by project, so you switch context less?
- Is a timeline worth it for a thread that runs one long turn?

## Round 2: the three as one app, with twenty threads

**Open it:** `round-2.html`, the same way as `index.html` (e.g. `round-2.html#timeline-paper`). Twenty sample threads across four projects: 13 need you, 4 are working and 3 are quiet.

| Part | Its job | How you get there |
|---|---|---|
| Queue | Home. The next thing that needs you | `Q` |
| Timeline | What happened while you were away, and all twenty threads on one screen | `T`, or "See what happened" |
| Review desk | One thread: its changes, its conversation, its PR | "Review changes" in either view, or `/` to find any thread |

`Esc` goes back to where you came from. On the desk, `J` goes to the next card.

What changed to make twenty work:

- **The desk's folders are gone.** They were full at ten. The finder (`/`) and "Next in the queue" replace them.
- **The queue has an order switch.** Time left (the default), or Project, which finishes one project before the next. Under 5 minutes left always goes first.
- **The grove names only the threads at work.** Quiet ones share a corner.
- **The timeline's panel opens when you pick a lane,** so all twenty lanes fit at 1440 x 900. It can show only the ones that need you.
- **Failed checks and requested changes are cards too,** with the app's own next step (`ship-track.ts`).

Still weak:

- The grove fits nine working agents at 1440 wide and six at 1100. Past that it scrolls sideways.
- Below 1440 x 900 the timeline scrolls.
- With twenty threads and a 30 minute timeout, a long break still means requests denied while you were out. The queue makes that visible but doesn't solve it. A longer timeout, or none, may matter more than any layout.

Open questions:

- Which order did you keep: Time left or Project?
- Should a denied-by-timeout request come back as a card, so you can allow it late?
