# The Thread

The thread is where you work with your agent: its messages, tool calls and permission requests, with the message box under them.

Its header has the thread's name and project, then:

- **Done**: close the thread and go to the next one that needs you (see [Closed threads](sidebar.md#closed-threads))
- **Changes** (`Alt+2`), [**Branch**](status-bar.md#the-branch-tab) (`Alt+6`), **Terminal** (`Alt+4`), **Preview** (`Alt+5`) and [**Files**](#the-files-tab) (`Alt+7`; its button shows once the thread has files): open them in a panel beside the thread. The panel has the same places as tabs, so these buttons go while it is open. Click its **✕** or press `Alt+1` to close it. Drag its edge to change its width, or use its full-width button to give it the whole pane. In a narrow window it covers the thread, and a **Thread** button (an arrow when there's no room for the word) takes you back; the message box stays either way. Buttons with no room for them are lines in the **⋯** menu instead
- **⋯**: the thread's project, branch and agent, its [view](#controls), its MCP servers and skills, and everything on its [context menu](sidebar.md#context-menu)

## Thread Goal

A box at the top of the thread says what the thread is trying to get done. The agent writes it once, after its first reply, using its background model (or a [model API](settings.md#model-api) does, if you gave it the job). A long goal is cut off after two lines; click it to see all of it. Hovering the thread in the sidebar shows the goal too.

- **Edit** (pencil): type your own goal and press `Enter` (`Esc` cancels). A goal you typed is never replaced automatically. Clear the text to remove it, and the box goes with it.
- **Refresh**: write a new goal from the thread so far, for when the work has moved on. This replaces the current goal, including one you typed, and costs one model call.
- **Hide** (✕): close the box for this thread, which also takes the goal out of its sidebar tooltip. **Show the thread goal** in the thread's **⋯** menu brings it back.

A thread with no goal has no box. To give it one, open its **⋯** menu and choose **Add a goal…** to type it, or **Write a goal from the thread** to have the agent write it (one model call).

Goals are off until you tick **Show the thread goal** in **Settings > Tending**. Untick it to turn them off again; no goals are written while it is off.

## Message Types

### User Messages
Your messages appear with a green left border. These are the instructions and follow-ups you send to the agent.

Each message shows the time you sent it on the right; hover the time to see the full date. A divider marks where a new day starts (**Today**, **Yesterday**, or the date). Messages sent before Grove Bench kept these times show neither.

Files you attached show above the message text. Click a text file to read it in the Focus panel: a Markdown file rendered, anything else with line numbers. Click a PDF or audio file to open it in its default app; any other file is shown in File Explorer instead, so a click never runs a program. Images show as thumbnails; click one to see it full size, and press `Esc` or click outside to close it. See [Viewing images](#viewing-images) for stepping through them and saving a copy. Images and files stay when you reopen the thread. They are deleted with the thread, when you `/clear` it, or when you rewind to before the message or tool that showed them.

Hover a message to reveal the rewind icon (**Rewind to this message**). It opens the rewind dialog with that message selected and a preview of everything that would be undone (if the preview can't be read, only **Thread only** can go ahead until **Try again** works): files go back to how they were just before that message, and the message plus every turn after it are dropped. Dropped turns can't come back, but the files can: the rewind keeps a copy of them as they were, and leaves a line in the thread with **Bring them back**. If other threads work in the same folder, their changes go back too: the dialog names them, and the rewind waits until none of them is working. The message text is placed back in the prompt box so you can rephrase it and try again; anything you had typed there is [put aside](prompt-editor.md#put-a-message-aside). Tick **Thread only** in the dialog to keep the files and only reset the thread. In a thread that runs without git there are no checkpoints, so the dialog always resets only the thread and says the files stay as they are. With an agent that can't forget part of a thread (the ACP agents), the dialog says so: the agent starts afresh from that point and won't remember the earlier turns either. **By turn** in Changes (`Alt+3`) offers the same rewind with a full per-file diff.

A checkpoint is taken every time you send a message, before the agent starts working. If one could not be taken (for example a git error in the worktree), a notice appears under the message, and a rewind to it can only go ahead with **Thread only**.

### Assistant Responses
The agent's text responses are rendered as markdown with syntax highlighting for code blocks. A few HTML tags work in them, such as `<details>`, `<kbd>` and `<br>`; any other, and one that is never closed, shows as text. In your own messages every tag shows as you wrote it. A Markdown file you open can use more of them, such as `<center>`, and leave out the closing tags HTML lets it (`<li>`, `<p>`, `<td>`).

When a response shows an image saved in the thread's worktree (for example `![Home page](screenshots/home.png)`), the image appears in the response. A link to a file in the worktree opens it: a web page in the Preview tab, a Markdown file or any other text file (such as source code or a script) read-only in the Focus panel, and a PDF, image, video, audio file, spreadsheet or document in its default app. A link to a folder opens it in File Explorer. Clicking a link never runs a file: anything else is shown in its folder. A text file shows with line numbers. When the link names a line or lines (`src/app.ts:42`, or `src/app.ts#L42-L50`), it opens scrolled to them, with those lines highlighted. In a thread that works in other projects too, the same goes for a file in its copy of one, named by its full path, except that a web page there is shown in its folder. Paths outside the thread's worktrees don't load or open, and a link to a file that isn't there says so next to it.

Point at a link to see where it goes. When its text is a web address on another site than the one it opens, a click asks first, showing the real address.

Document-like responses — plans, reports, audits, anything with multiple headings, a table, or several code blocks — show a **Focus** button on hover. It opens the response rendered in the Focus panel, which is easier to read than the chat column (especially in Summary view). Plan-approval prompts have the same button so you can review a proposed plan before approving.

The Focus panel, a subagent's thread and your bookmarks open docked on the right, in the same place as Changes, Branch, Terminal and Preview, so the message box and the thread stay usable while you read: type, send and scroll as normal. Drag the panel's left edge to make it wider or narrower. To close it, click **×**, or click in the panel and press `Esc`; `Esc` in the message box leaves it open. The Focus panel and a subagent's thread stay with their thread: switch to another thread and back, and the panel is still open where you left it. If you open one panel while another is open, the new one shows; close it and the one before comes back.

### Tool Calls
When the agent uses tools (editing files, running commands, reading files), each action is shown as a collapsible block. Click to expand and see full details including inputs and outputs.

Common tool types:
- **Edit/Write** — File modifications shown as a diff
- **Bash** — Terminal commands with their output
- **Read** — Files the agent examined
- **Grep/Glob** — File and content searches

When a tool returns images, such as a screenshot from the Preview tab or an MCP browser tool, or an image file the agent read, they show as thumbnails under the tool. Click one to see it full size. When the agent writes an image file itself (an SVG, for example), it shows under the Write too.

An edit that went through has **open in Changes** in its diff's header (in Summary, on the edit's line too). It opens the [Changes tab](changes-tab.md) at that file, where the whole change shows at the full width of the pane, with **Back to the thread** to return. An edit in a linked project opens that project there. A file outside the thread's projects isn't in the Changes tab, so the link says so instead. Edits that failed or are still running, and threads without git, don't offer it.

### Files Made
When a turn creates or changes files in the worktree that are worth looking at, a **Files made** list appears just before the turn ends. It catches files made any way: a screenshot saved by a script the agent ran, a chart, a PDF or HTML report, a video from a test run. Images show as thumbnails; click one to see it full size. Other files are chips: click a web page to open it in the Preview tab, or a PDF, video, audio file, spreadsheet or document to open it in its default app. If a file is gone when you click it, its chip is greyed out.

The list leaves out source code, files in dependency, cache and compiled output folders (such as `node_modules`, `dist` and `coverage`), web pages the agent edited rather than created, files that a merge, a pull, a rebase or a branch switch brought in, and files outside the worktree (such as a temp folder). It goes by what changed in the folder, not by who changed it, so files that you, or another thread in the same folder, saved during the turn can show too. It shows up to 24 files and counts the rest. If so much changed at once that Grove Bench couldn't check every file, the list says it may have missed some, even when it found none. Images and pages that a build copies unchanged into a `build` or `out` folder are left out too. Images are copied when the turn ends, so an older turn keeps showing the image as it was, even after the agent saves a new one with the same name.

### The Files Tab
The **Files** tab beside the thread (`Alt+7`) lists every file that came into it, newest first, in three groups:

- **You attached**: images, text files and other files you added to your messages, or to an answer.
- **Made by the agent**: what each turn's **Files made** list shows.
- **From tools**: images a tool returned, such as a screenshot.

Click a file to open it the way it opens from the thread: an image full size, with arrows to step through the others listed; a text file in the Focus panel (Markdown rendered, anything else with line numbers); a web page in the Preview tab; and PDFs, media and documents in their default app. Close the Focus panel to get back to the list. Right-click an image to [download it](#viewing-images).

The folder button on a row shows the file in File Explorer: the agent's own file for one it made, and Grove's saved copy, which has a name of its own, for one you attached or a tool returned. A text file you attached doesn't have the button, as its text went inside your message and there is no file to show. The target button goes to the message the file came with. If that message is hidden in Focus view, the thread switches to Detailed to show it; in Summary, the turn it's in opens.

A file that came in more than once is listed once, at the latest message. Two different text files you attached under one name are both listed. One that is gone (a rewind took its message, or the agent deleted it) is greyed out once you try to open it, until the agent makes it again. Code the agent edits isn't listed here: it's in [Changes](changes-tab.md). A subagent's screenshots stay in its thread.

### Subagents
When the agent hands work to a subagent (the **Agent** tool), the thread shows one line for it in every view: the subagent's type, its task, how many tool calls it has made, and whether it is running or done, failed or was stopped. The subagent's own messages and tool calls stay out of the thread, so its notes are never mistaken for the agent's reply. Screenshots and other images the subagent's tools returned show under its line. Click the line, or the subagent among the running tools or background tasks in the message box's **Activity** popup, to open the subagent's thread in a panel docked beside the thread: the prompt it was given, its notes, its tool calls and its report, with its own **Detailed**, **Summary** and **Focus** picker. A subagent that started another one shows it the same way, with a back arrow to return. Click **×**, or press `Esc` in the panel, to close it. In threads recorded before Grove kept subagents' threads, a subagent's work shows in the main thread as it did then, and its panel shows only its result.

### Permission Requests
When the agent wants to perform an action that requires approval, a permission block appears with **Allow**, **Deny**, and a third button that approves every later call of the same kind in this thread. Its label says what it covers: **Allow all commands** for shell commands (any command, not just this one), **Allow all web fetches** for any web address, and **Always allow** plus the tool's name for other tools. These last while the thread is live, through idle sleep, until you close the thread or restart Grove Bench. On a file edit it reads **Allow all edits (Edit mode)**: it switches the thread to Edit mode, so file edits in the worktree, new files included, no longer ask, while commands and edits outside the worktree still do. It isn't there when the thread's mode already accepts edits. Switch back in the agent settings (`Alt+M`). Hover the button for details. For file edits, a diff preview is shown so you can review changes before approving. An edit to several files lists each one with its diff. What no diff can show (a notebook cell, a move, a file the agent named without its change) shows as the agent sent it. Characters that don't show, or that change the order text reads in, are written as codes such as `<U+202E>`, with a warning. A long command or edit is cut off at half the window's height, with a **Show all** button under it.

You can attach files to your answer when the agent asks a question: paste a screenshot into the answer box, drop files on the question, or click the paperclip. They can be the whole answer, with nothing typed or picked. The agent gets the path of each file and opens it with its own tools, images and text files included. The sizes are the same as for [files on a message](prompt-editor.md#file-attachments). They show under the question once you answer, and in the [Files tab](#the-files-tab).

An answer you haven't finished, or a reply to a plan, is still there if the window reloads while the agent waits. Attached files aren't kept, nor what you type when the question asks for something like a password or a key, or when it looks like one.

A request or question nobody answers within 30 minutes is closed, so the agent isn't left waiting forever. The block then says there was no answer, and the agent is told it timed out, so it can try another way or stop. A permission request still waiting when the agent ends its turn, or stops, is closed as denied. A background subagent works on after that, so what it asked stays open until you answer. Answer with the keyboard and it goes on to the next request, or to the message box when none is left. It lands on **Deny** (**Keep planning**, **Decline**, **Stop the turn**), never on what allows something, and a key you still hold from the last answer does nothing. The thread is marked **Needs you** while a request waits, and a desktop notification can tell you (see **Settings**).

### Project Settings

A project's files can hold settings for Claude Agent that can run things on your computer without asking:

- hooks, plugins, helper commands, environment variables and scheduled prompts
- MCP servers in `.mcp.json`, in the project or a folder above it, also ones the project turns off
- skills, commands and agents with hooks or MCP servers of their own, or that run commands without asking
- allow rules and extra folders, which let the agent act without asking you

Before the first thread that would load them starts, the thread lists what they are and asks. When the list is cut short, **Show all of it** shows the rest. For a variable you see its value only when that can change what runs, such as `NODE_OPTIONS`; the others are listed by name, as they may be secrets. Your answer covers every thread in the project:

- **Use them**: threads load the project's settings
- **Start without them**: the project's hooks, MCP servers, skills, agents and allow rules stay off. Its deny and ask rules still apply, and the agent is told to read its `CLAUDE.md` itself

You aren't asked if you already trusted the project's folder in Claude Code itself: what your main folder runs when Grove Bench first looks counts as a yes.

Later you're asked only about something new or changed, such as a hook a branch adds. An update of Grove Bench can also find something it didn't look for before. If a change comes while the agent works, it stays off and Grove Bench asks once the turn ends; until then a new effort or speed waits too. If you stop the thread or nobody answers within 30 minutes, it runs without them and the next thread asks. Your own settings, in your user folder, always load, and the allow rules Claude Code keeps for you in `.claude/settings.local.json` aren't asked about unless they were committed.

To change your answer, open the agent settings under the message box, click **Agent**, then **Ask again**. Grove Bench forgets the answer for what this project runs now, and the thread asks again. If the agent is working, it asks once the turn ends.

**Gemini CLI** has a question of its own. It uses a project's settings and `GEMINI.md`, and starts MCP servers, only in a folder it trusts, and each thread's worktree is a new folder to it. So Grove Bench asks once per project, even when the project's files run nothing, and lists the hooks, MCP servers, other settings, policies and `.env` variables they hold:

- **Use them**: Gemini CLI is told to trust the thread's folder
- **Start without them**: it works without the project's settings and `GEMINI.md`, and without any MCP server, Grove Bench's memory and Preview tools included. The thread says so once

The question names the variables in a `.env` file but hides most values, as they may be secrets. The project's commands, skills, subagents and extensions for Gemini CLI aren't listed, as none of them runs by itself in a thread.

You're asked again when what the files run changes, and after any change to a listed `.env` or policy file. You aren't asked when you have answered in Gemini CLI itself: by trusting the folder (or not) there, by turning its folder trust off, or with its `GEMINI_CLI_TRUST_WORKSPACE` variable. An answer about the project's main folder counts for its worktrees, except for what a branch adds. Grove Bench never changes Gemini CLI's own files.

Some things a project can run aren't covered by this question, so only work in projects you trust:

- **What a script contains.** You're asked about a hook that runs `node build.js`, but not again when `build.js` changes. A plugin in the project's skills folder is the exception: a change to any of its files is asked about, except ones git ignores, such as caches and logs.
- **Git hooks** the project sets up, such as Husky's. They run when git does, for Grove Bench and the agent as for you.
- **Install scripts**, when Grove Bench installs a new worktree's dependencies (see **Settings**).
- **Other agents** (Copilot, OpenCode and any you add). They load a project's own settings by their own rules, without this question, and those settings can run programs too.

### Plan Approval

In **Plan** mode the agent explores and writes a plan instead of changing files. When it is ready, a **plan ready** block shows the plan (**Focus** opens it in the Focus panel, and **Show all** the rest of a long one) and three choices, each explained when you hover it:

- **Approve**: the agent starts making the changes. The thread switches to **Edit** mode, so the plan's file edits don't each ask; commands still do.
- **Approve and start fresh…**: clears this thread's messages and sends the plan as a new first message, so the agent starts with a clean context. It asks you to confirm first. Your files are not changed. If you stop the agent or switch to another one before the plan goes, the plan is put in the message box. If you rewind, it is [put aside](prompt-editor.md#put-a-message-aside), as the box then holds the message you went back to.
- **Keep planning**: don't start yet. To say what to change, type in the box under the buttons and press **Enter**. An agent run through ACP (Gemini CLI, Copilot CLI, OpenCode) gets that as your next message, once its turn ends; until then it is first in [the queue](prompt-editor.md#the-queue).

### MCP Input Requests
An MCP server can ask you for input while the agent uses one of its tools. A block appears with the server's question. It is either a short form (fill it in and click **Submit**, or **Decline**) or a page to open in your browser, for example to sign in (**Open page**, or **Decline**). Your answers go to that server, so don't type passwords or API keys into a form. If the agent stops or the server gives up waiting, the block closes as cancelled.

### Thinking Blocks
Extended thinking from the agent appears as expandable sections. Click to see the agent's reasoning process.

### Turns Cut Off
If Grove Bench closes while an agent is working (you quit, it restarts to install an update, Windows shuts down or signs out, or it stops unexpectedly), that turn is cut off. Background subagents still working after a turn count as the agent working. When you open Grove Bench again, the thread shows an amber notice, **This turn was cut off**, saying why and when, and that the agent's last step may not have finished. What it had written of its reply by then stays in the thread, except after a crash or a power cut, which can lose it. Until you answer it or close the thread, it shows as waiting for you in the sidebar, and counts in the taskbar badge and the tray menu. Open a closed thread again and its notice is still there.

- **Continue** asks the agent to check where it got to and carry on. The message it sends is shown in the thread with a **continue** label. Messages you had queued go after it, one turn each.
- **Dismiss** leaves the thread as it is. Your queued messages stay paused until you click **Resume**.

Either way, the notice becomes a line in the thread saying when the turn was cut off. Sending any message answers it too. When more than one thread was cut off, or the one cut off isn't the thread that's open, a notice at the bottom right lists them, with **Continue all** and **Show them**; closing it leaves each thread's own notice in place. Nothing continues by itself.

A new thread that was still being set up (its worktree made, its dependencies installed) when Grove Bench closed keeps its first message: it waits in the thread's queue, and **Resume** sends it. Until then the thread shows as waiting for you. The rest of the setup isn't done again, so if something is missing from the worktree, run it in the Terminal tab first. If it was to work in other projects too, a notice in the thread names those it doesn't have yet: add them with **Add a project…** in the menu under the project's name.

### History That Can't Be Read or Saved
Each thread's history is a file on your PC, which another program (an antivirus or a backup) can hold for a moment. If Grove Bench can't read it, the thread says so and its agent doesn't start, rather than show an empty thread. Nothing is lost: close the thread and open it again.

If it can't be written for more than a few seconds, or the disk is full, a notice at the bottom right says so. Grove Bench keeps the newest messages in memory and saves them once it can, and the notice goes. Keep Grove Bench open until then, or those messages are lost.

### Turns in Summary

In Summary view, each prompt you send and everything the agent does for it is a turn, shown in three parts:

- **Your prompt**, with its time and the **Rewind** button.
- **The summary line**: how the turn went and how long it took (**Worked 3m 12s**, **Working**, **Waiting for you** or **Ended with an error**), then what its steps came to, each as a small icon and a number: a page for files read, a magnifier for searches, a pencil for files changed (with **+9 −2**), a prompt (`>_`) for commands, and a plug for other tools. A failed command adds **(1 failed)**, or **(1 failed → passed)** if it passed when run again. Point at a count for it in words; the pencil's count also lists the files. Then its cost. On a Claude plan the cost is left out, since your plan covers it. Click the line to show the steps under it, one line each: the kind of step as the same icons (a thought bubble for thinking, a globe for the web, a shield for a permission you answered; point at one for its name), what it worked on and how it went (lines read, **+2 −1** for an edit, **failed** for a command). The notes the agent wrote while working sit between them in smaller text. Click a step's line to see it in full: all of the command and its output, the edit's diff, the file it read. Click the summary line again to hide the steps.
- **The answer**, and anything that needs you or went wrong: a permission request, a question, an error. These never fold away. Subagents, and tools from MCP servers you added (they can act outside the project), stay in view too. Images a tool returned, and image files the agent wrote, show even while their step is folded.

When a command fails and the same command passes later in the same turn, the summary line says **→ passed**, and the two steps link to each other: **→ passed ↓** on the failed one's line and **← retry ↑** on the line of the one that passed. Point at either for what it means, and click it to scroll to the other. Only the exact same command counts, so `npm test` passing doesn't link to `npm test -- auth` failing.

While the agent works on a turn, its steps stay folded. The summary line shows how long it has been working, counting from your prompt, and the newest thing the agent wrote (as it writes it, or the last note) shows at the bottom of the turn, replaced as the next one comes; its earlier notes are in the steps. While it waits for you, that text sits above the request, so the buttons stay in view. The line under the summary says what the agent is doing now, such as **Running Bash npm test (8s)** or **Thinking...**, or what it is waiting on, as the sidebar words it, such as **Wants to run a command: npm run migrate**. Open the steps to watch them as they happen: the last five show, with **Show N earlier steps** above them for the rest. Once the turn ends, its steps stay as you left them: folded, unless you opened them, and then all of them show. If the agent carries on after that without a new prompt (when a background task finishes, say), the answer it had given stays where it is, what it does next shows under it, and the time and cost on the summary line are for both.

Every turn starts open. To fold a finished turn to one line, click the fold button at the right of its prompt. The line shows your prompt's first line, the files changed (the pencil and a number), the time, the cost and whether it went well; click it to open the turn again. Search, bookmarks and the **Activity** popup's file list open a folded turn, and its steps, when they jump to a message in it.

## Copying and the Right-Click Menu

A table wider than the thread scrolls sideways. Hover a code block or a table to reveal its copy icon. A table copies as cells: spreadsheets and documents paste a real table, and places that take plain text get the columns separated by tabs. For the Markdown source, Shift+click the copy icon, or right-click the table and choose **Copy table as Markdown**.

Select text to get **Bookmark** and **To prompt**, and **Comment** when the text is in a message. Your bookmarks open with `Ctrl+B` or **Bookmarks** in the sidebar's view menu, docked on the right like the Focus panel. Bookmarked text stays highlighted in blue in the thread, so you can see what you've already saved. A bookmark keeps the links in the text you selected, listed under it: web links, addresses written as plain text, and links to files in the thread's worktree. Click one to open it as you would in the thread. A local page, or a file that opens in Grove Bench, opens in the bookmark's own thread, so a file link needs that thread to still be open. A bookmark's copy icon copies its text with its links written in as Markdown.

### Commenting on Parts of a Reply

When the agent asks several things in one long reply, answer each where it is. Select the text you're answering, choose **Comment**, and type your reply in the box under it. `Ctrl+Enter` or **Add comment** saves it; `Esc` or **Cancel** drops it. The text stays highlighted in amber with an underline. Click it to open the comment again, to change or delete it.

Your comments are listed above the message box, under "sent with your next message". They go with the next message you send (from any tab), even if you type nothing: what you typed comes first, then each passage you commented on as a quote with your comment under it, in the order the passages come in the thread. A comment box still open when you send goes too, as typed. Click a comment in the list to go to its passage, loading older history if it has to; if the text is no longer in the thread, a notice says so and shows the text that will be quoted. **To prompt** puts them in the message box as text instead, to edit before sending, and **×** deletes one. A slash command or a `!` shell command leaves them for the next message, and so does saving a queued message you're editing.

Comments are kept per thread, so they're still there after you switch threads or restart Grove Bench (the message box says so if there's no room to save them). A comment whose message is no longer in the thread's history is still sent, quoting the text you selected; it just has nothing to highlight.

**To prompt** and **Copy to prompt** also write the selection's links in as Markdown, so the agent gets the addresses and not just the words. **Copy** puts them in as links for apps that paste formatted text, such as documents and chat apps.

Right-click anything in the thread for a menu of what you can do there. It lists the most specific things first:

- **Selected text**: **Copy**, **Bookmark selection**, **Copy to prompt**, and **Comment on selection** for text in a message
- **A code block, table or link**: **Copy code**, **Copy table**, **Copy table as Markdown**, **Copy link**
- **The message itself**: **Copy message**. Your messages also get **Rewind to this message**, and document-like responses get **Read in the Focus panel**. Tool calls offer **Copy command**, **Copy path**, **Copy pattern** or **Copy input**, and **Copy output**.

The **⋯** button on your messages and the agent's (**Message actions**, shown when you hover the message or reach it with `Tab`) opens the menu for the whole message, with **Comment on this message** and **Bookmark this message** as well, so neither needs the mouse. A long message is quoted by its first 2,000 characters.

Text boxes keep their own spell check menu, and images their own (see below).

### Viewing Images

Click any image thumbnail in the thread (one you attached, a tool's screenshot, or one in **Files made**) to see it full size. Use the arrows at the top, or the `Left` and `Right` arrow keys, to step through every image the thread shows, in order; the count says where you are, such as **3 of 7**. Images in older messages that haven't loaded yet (above **Load older messages**) aren't included until you load them. A subagent's panel steps through its own images.

Right-click an image, as a thumbnail or full size, for:

- **Download**: saves a copy to your Downloads folder, under the name it had (a number is added if that name is taken, as in `shot (1).png`). An image a tool returned has no name, so it's saved as `image-` and part of its content hash. For an image the agent made, it's the copy taken when the turn ended.
- **Open file location**: shows the image in File Explorer. An image you attached is shown as Grove's saved copy, which is named by its content hash (Grove doesn't keep where you attached it from). For an image the agent made, it's the agent's own file in the worktree, or the saved copy once that file is gone.

The same two actions are buttons at the top of the full-size view.

## Controls

- **Search** (`Ctrl+F`) — Search through the thread history. It finds words as the thread shows them, and the Markdown they are written in. Accents and the kind of quote mark don't count: `cafe` finds "café". What [subagents](#subagents) wrote isn't searched. `Up` and `Down` choose a match, `Enter` goes to its text, opening the step or showing the whole output it is in, and `Esc` closes the search
- **Thread view** — In the thread's **⋯** menu, with how many messages the view hides. Click it to pick **Detailed**, **Summary** or **Focus**; what you're reading stays in view. A view that hides messages is shown in green. Detailed shows everything, with what each turn took and cost where it ended (no cost on a Claude plan, which covers it). Summary shows each turn as your prompt, one summary line of what the agent did (its steps folded behind it) and its answer; see [Turns in Summary](#turns-in-summary). Focus shows only the agent's responses, its questions and your answers, plus images tools returned (without the tool call), warnings (such as an attached image the agent can't take) and the **Files made** list. In Focus, notes the agent writes while it works ("Let me check the config") fold into one line, such as **3 notes while working**; click it to read them. Its answer at the end of a turn, and anything it writes just before asking you something, stay open. Summary and Focus both keep the one-line entry for each subagent. New threads start in the view set by **Default thread view** in **Settings → General (The grove)**.
- **Width** — Summary and Focus are for reading, so the thread, its goal and the message box sit in one column in the middle of the pane, 800 pixels wide at 100% zoom; on a narrower window it fills the pane as before. Detailed uses the full width, so commands' output and diffs have room, while the agent's prose and your prompts stay at most 80 characters a line. To see a long diff wider in Summary or Focus, use **open in Changes** on it. While a panel is docked on the right, the message box spans the pane under both.
- **Scroll** — The view auto-scrolls to the latest message. Scroll up to browse history; new messages will appear at the bottom. With the keyboard in the chat (`F6`, or `Tab`), the arrow keys, `Page Up`, `Page Down` and `Home` scroll it, and `End` goes to the latest message and follows it again. Older messages load as you near the top, 50 at a time (in Summary, whole turns), and what you're reading stays where it is. A thread too short to scroll reads older history by itself until it fills the view (in Focus, the newest part of a thread can hold nothing it shows), and the **Load older** button at the top (older messages, or older events from history) loads more at any time. Going far back in **Detailed** or **Focus** (to a search result or a bookmark, say) leaves out the messages between there and the newest; they load as you scroll to them, or with **Load newer messages**.
