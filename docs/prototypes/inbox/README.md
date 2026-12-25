# Inbox prototype

One list of threads on the left, the open conversation beside it, and the changes only when you ask for them. It replaces the three directions in [`app-directions`](../app-directions/README.md), which were hard to learn. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. One self-contained file, 20 sample threads, simulated agents. The bar at the top is not part of the design. The URL hash keeps the open thread and theme, e.g. `index.html#rounding-paper`. Made for a desktop window, 1100px and wider.

## How it works

- **The list** has four groups: Needs you, Unread, Working, Idle. Only threads that need you get a colored strip with the question. The rest are two quiet lines. The open thread stays where it is until you leave it, so nothing jumps while you read.
- **Tiles** along the top show one project. The number counts threads waiting for you there.
- **Questions, commands, edits and plans** appear in the conversation as one card with its buttons. The message box also answers: type instead of clicking.
- **When an agent finishes**, the thread offers one or two next steps that fit how it worked, and "Mark as done" is always top right. Done opens the next thread that needs you or is unread, with Undo.
- **Branches stay in the background.** One line under the message box says where the agent works. A PR shows up only when there is one.
- **Changes** open on the right. Hover a line number to comment. Esc closes them.

| The thread worked in | Next steps offered |
|---|---|
| Its own copy | Open a PR, or merge into main. Green is what you did last time in that project |
| Your own files | Commit, or undo everything |
| A folder without git | None. The files are there |
| No files, just an answer | Go ahead (when the agent suggested a fix) |
| An open PR | The one thing it waits for: fix, send, merge |

Keys: `N` new thread, `/` find, up and down through the list, `Esc` close. No key answers an agent, so a stray press can't allow a command.

## What came from Enjoy

The layout follows [enjoy.dev](https://enjoy.dev/what-is-enjoy/), whose simpler feel was the brief. Taken from its site and manual:

- project tiles above a list, and a list grouped by status ([inbox](https://enjoy.dev/help/conversations/use-your-inbox/), [statuses](https://enjoy.dev/help/conversations/conversation-statuses/))
- the question shown in the list, answered in the conversation ([questions](https://enjoy.dev/help/conversations/answer-agent-questions/))
- one action at the top that fits the thread, and marking work as done ([mark as completed](https://enjoy.dev/help/conversations/mark-as-completed/))

Different on purpose: rows are short, so more threads fit on screen. Waiting is always amber, never the project's color. Local merge, commit and undo sit in the thread.

## What is Grove

Night and Paper, JetBrains Mono, square corners, 1px borders and the status colors, all from `BRAND.md`. Each thread's character shows its state. Each thread you finish plants a tree at the bottom of the list, and the agents at work sit on their benches on the New thread page. Pixelify Sans is used only for the wordmark and that page's title.

## What the app would still need

- "Mark as done" as a state of its own, next to closing a thread.
- Merge into main and commit as buttons. Today the help tells you to run `git merge` yourself.
- "Undo everything" for work in your own files. It would also drop edits you made there yourself, and the prototype says so before it does it.

## Weak spots

- With more than about nine threads needing you, Unread falls below the fold.
- Terminal, preview, usage and settings have no place yet.
- Not tested with users, and not in the packaged app.

Fonts: JetBrains Mono and Pixelify Sans (SIL OFL). Icons: Lucide (ISC).
