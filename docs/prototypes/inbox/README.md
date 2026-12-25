# Inbox prototype

One list of threads on the left, the open conversation beside it, and a side panel (changes, terminal, preview) only when you ask for it. It replaces the three directions in [`app-directions`](../app-directions/README.md), which were hard to learn. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. One self-contained file, 20 sample threads, simulated agents. The bar at the top is not part of the design. The URL hash keeps the open thread and theme, e.g. `index.html#rounding-paper`. Made for a desktop window, 1100px and wider.

## How it works

- **The list** has four groups: Needs you, Unread, Working, Idle. Only threads that need you get a colored strip with the question. The rest are two quiet lines. The open thread stays where it is until you leave it, so nothing jumps while you read.
- **Tiles** along the top show one project. The number counts threads waiting for you there.
- **Questions, commands, edits and plans** appear in the conversation as one card with its buttons. The message box also answers: type instead of clicking.
- **When an agent finishes**, the thread offers one or two next steps that fit how it worked, and "Mark as done" is always top right. Done opens the next thread that needs you or is unread, with Undo.
- **Branches stay in the background.** One line under the message box says where the agent works. A PR shows up only when there is one.
- **The side panel** opens on the right with three tabs: Changes, Terminal and Preview. It's closed until you want it. Open it from the three icons at the top right or from the links in the conversation. Esc closes it. Each thread remembers its own tab.

| The thread worked in | Next steps offered |
|---|---|
| Its own copy | Open a PR, or merge into main. Green is what you did last time in that project |
| Your own files | Commit, or undo everything |
| A folder without git | None. The files are there |
| No files, just an answer | Go ahead (when the agent suggested a fix) |
| An open PR | The one thing it waits for: fix, send, merge |

## Where everything else went

One rule: **a feature lives with the thing it belongs to.** Nothing gets a button on the main screen just because it exists.

| It belongs to | What | Where |
|---|---|---|
| A message | Model, mode, effort, thinking, context, plan use | One button in the message box, e.g. "Opus 5.5 · Ask". Context gets its own line only from 80% full |
| A message | Skills | Type `/` |
| A thread | Checkpoints | Changes, one turn at a time. "Go back to before this" is there and on your own messages |
| A thread | Group, branch, time worked, tools | The ⋯ menu, top right |
| A thread | Tasks, activity, subagents | The conversation. No status bar |
| A project | Follow-ups, memory, skills and schedules, tools (MCP) | The project's page. Pick its tile, or click its name in a thread |
| A project | Follow-ups, again | Where the agent wrote one, on the New thread page, and on the board |
| The list | Views | The list's title. Open, Projects, Groups, Pull requests |
| The list | Board | The icon beside it. The same threads and groups as the list, laid out wide, with follow-ups first |
| The list | Reviews for you | A group in the list, under Unread |
| The app | Settings, usage | The gear at the bottom left |

**Find (`/`) goes everywhere.** Type "memory api" and press Enter. So a page you rarely use needs no button of its own.

Not in the prototype yet, with where I'd put them:

- **Filters and saving your own views:** in the view menu, as today.
- **Bookmarks:** a view in the same menu.
- **Thread goal and linked projects:** the ⋯ menu.
- **Accounts and other agents:** the agent button in the message box.
- **Grove map:** dropped. The New thread page shows the agents at work.

## The side panel

- **Changes.** The diff. Hover a line number to comment.
- **Terminal.** Your own, in the folder the thread works in, as in the app. What the agent runs stays in the conversation. A blue square on the tab says something is still running. The prototype knows a few commands (`npm run dev`, `npm test`, `git status`, `dir`) and says so for the rest.
- **Preview.** Your app, from the thread's own copy. Type an address or just a port. If nothing runs, one button starts the dev server and opens the page.
- **The agent's page.** When the agent checked its work in a browser, the conversation links to that page. You can look at it, or open it in yours.
- **Finishing a thread** stops its dev server and frees the port, as closing one does in the app.

Try it: open "Fix cart total rounding" and click "See the page". Then open "Label the checkout fields", press `Alt+3`, and run the app.

Keys: `N` new thread, `/` find, up and down through the list, `Alt+1` to `Alt+3` for the panel's tabs, `Esc` close. No key answers an agent, so a stray press can't allow a command.

## What came from Enjoy

The layout follows [enjoy.dev](https://enjoy.dev/what-is-enjoy/), whose simpler feel was the brief. Taken from its site and manual:

- project tiles above a list, and a list grouped by status ([inbox](https://enjoy.dev/help/conversations/use-your-inbox/), [statuses](https://enjoy.dev/help/conversations/conversation-statuses/))
- the question shown in the list, answered in the conversation ([questions](https://enjoy.dev/help/conversations/answer-agent-questions/))
- one action at the top that fits the thread, and marking work as done ([mark as completed](https://enjoy.dev/help/conversations/mark-as-completed/))

Different on purpose: rows are short, so more threads fit on screen. Waiting is always amber, never the project's color. Local merge, commit and undo sit in the thread.

## What is Grove

The app's own colors (Night and Paper), JetBrains Mono, square corners, 1px borders and the status colors, all from `BRAND.md`. Each thread's character shows its state. Each thread you finish plants a tree at the bottom of the list, and the agents at work sit on their benches on the New thread page. Pixelify Sans is used only for the wordmark and that page's title.

## What the app would still need

- The dev command for each project, for the button that starts it. Today the Preview tab only lists addresses it has seen in the terminal or the agent's output.
- New numbers for the tab keys. The app uses `Alt+2` for Changes, `Alt+4` for Terminal and `Alt+5` for Preview.
- "Mark as done" as a state of its own, next to closing a thread.
- Merge into main and commit as buttons. Today the help tells you to run `git merge` yourself.
- "Undo everything" for work in your own files. It would also drop edits you made there yourself, and the prototype says so before it does it.

## Weak spots

- With more than about nine threads needing you, Unread falls below the fold.
- The panel shows one tab at a time, so you can't watch the terminal and the page together. It takes under 40% of the window, and the preview has no full width view.
- Memory, skills and tools are two clicks away. That is fine for things you set up once, and wrong if you use them all day.
- Going back to before a thread's first message isn't in the prototype.
- Settings only shows General and Usage. The rest are listed, not drawn.
- The preview leaves out the app's back and forward buttons, developer tools, sign-ins and opening in your system browser.
- Not tested with users, and not in the packaged app.

Fonts: JetBrains Mono and Pixelify Sans (SIL OFL). Icons: Lucide (ISC).
