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

## Round 3: one app, five ways to finish

**Open it:** `round-3.html`, the same way as `index.html` (e.g. `round-3.html#timeline-paper`). It replaces round 2, which joined the three directions but ended nearly every thread in a pull request.

| Part | Its job | How you get there |
|---|---|---|
| Queue | Home. The next thing that needs you | `Q` |
| Timeline | What happened while you were away, and all twenty threads on one screen | `T`, or "See what happened" |
| Review desk | One thread: read the result, then decide | "Review changes", "Read the answer", or `/` to find any thread |

What a thread can end in depends on where it worked. The choices are the same in every view, and their keys never move:

| Thread | In the sample | Choices |
|---|---|---|
| Its own branch, no PR | 9 | Open a PR, merge into main, mark as done |
| A branch with a PR | 3 | The app's next step for the PR (`ship-track.ts`) |
| Your own checkout | 3 | Commit on main, undo everything, mark as done |
| A plain folder, no git | 2 | Mark as done |
| Changed nothing | 3 | Mark as done, or go ahead with what the answer suggests |

- **The PR track only shows once there is a PR.**
- **The green choice follows what you did last in that project.** The order stays put, so a key never changes meaning.
- **A result stays in the queue until you decide.** Without a PR, finished work is easy to forget.
- **Merging and undoing ask first,** and say what else they touch, such as another thread's uncommitted edits.
- **Agents waiting come before results.** The list splits into "Agents waiting" and "Yours to decide".

What the app doesn't do yet, and this would need:

- **Merge into main** without a PR. Today the help says to run `git merge` yourself (`docs/help/getting-started.md`).
- **Mark as done** as a state saved with the thread, and the last choice saved per project.
- **Undo everything** exists as a rewind in the Checkpoints tab, but that also takes the turns out of the thread. Here the conversation stays.
- **Go ahead** needs the agent to say what it suggests in a form the app can read. A plain reply works today.
- **File previews in a plain folder.** The Changes tab needs git, so this would build on "Files made" in the Thread tab.

Still weak:

- 15 of the 20 sample threads need you, partly because results no longer leave by themselves. There is no way to mark several as done at once.
- A command that times out after 30 minutes is still denied. No layout fixes that.
- The grove fits nine working agents at 1440 wide and six at 1100. Past that it scrolls sideways.
- The timeline scrolls below 1440 x 900.

Open questions:

- Is "Mark as done" worth a keypress for every answer, or should reading one be enough?
- Should merging into main also push?
