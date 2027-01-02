# Prompt Editor

The prompt editor at the bottom of the workspace is where you type instructions for the agent.

## Sending Messages

Type your message and press **Enter** to send. The agent will begin processing immediately.

For multi-line messages, use **Shift+Enter** to add a new line without sending.

## Larger Editor

For a long message, click the expand button beside the paperclip. The same message opens in a larger editor, where **Enter** adds a new line and **Ctrl+Enter** sends it (or adds it to the queue while the agent works). **Done** or **Escape** takes you back to the prompt editor with the text kept. You can paste images and drop files there too.

## Suggested Next Prompt

After a turn, the empty prompt editor may show a grey guess at your next message, such as "Run the tests". Press **Tab** to put it in the box, then **Enter** to send it or edit it first. Start typing to ignore it.

Claude Code makes its own suggestion from the thread's prompt cache, which costs little. Turn it off with **Suggest the next prompt** in **Settings → Background work (Tending)**.

Other agents don't make their own. Tick **Also suggest with other agents** there to ask them once per turn on their background model, which costs a model call each time (a [model API](settings.md#model-api) can do it instead). They are sent the thread's goal (or your first message, if it has no goal or switched agents), your last three messages and the end of the agent's latest reply: no tool output and no file contents.

There is no suggestion after a thread's first turn, in plan mode, after a turn that failed, or one you stopped. Claude Code also holds back while your plan is near its usage limit.

## Earlier Messages

Press **Up** in the empty prompt editor to bring back the last message you sent in this thread, slash commands included. Press **Up** again for the one before, and **Down** to come forward, back to the empty box. Then press **Enter** to send it again, or edit it first.

Once you edit the message or move the cursor, **Up** and **Down** move through its text as usual. Files that were attached don't come back, but `@` references do, as they are part of the text. Messages still in [the queue](#the-queue) aren't included: **Edit** opens those. Nor are `!` shell commands, which the terminal keeps.

## Put a Message Aside

Halfway through a message and need to send something else first? Press **Alt+S**. The text and its attachments are put aside, and the box is empty for the other message.

- Press **Alt+S** in the empty box to bring back the latest one.
- **Ctrl+C** with nothing selected empties the box too, as in a terminal, and puts the message aside.
- The note button beside the expand button shows how many are put aside. Click it for the list, which also has **Put this message aside**.
- Click any message in the list to put that one back. If you have something typed, the two swap, so nothing is lost.
- A file you attached that is still being read when the message in the box changes, as when you edit a queued message, is put aside by itself.
- **×** deletes one. You can undo that for 5 seconds.

Each thread has its own list, and it is still there after a restart. Large images and files may not be: a note tells you when they are too big to save.

## Unsent Messages

A message you haven't sent is saved on this PC as you type, with its attachments, so it is still in its message box after a restart. That goes for each thread's box, and for a new thread you haven't started: its row is at the top of the sidebar's list. The saved copy goes when you send the message, clear it, or delete the thread.

Large images and files may not be saved, and saved ones may go again when there is no more room: a note in that message box tells you. The text is kept either way.

If a new thread can't start, its first message goes back to the new thread's message box. If you have begun another by then, it waits under **Couldn't start** over the empty message box. Anything else you wrote in it, queued or not, is put aside for the next thread you start.

Closing a new thread before it has started keeps its first message too: it waits in that thread's paused queue, or under **Couldn't start** if the thread couldn't be made.

## File References

Type `@` followed by a filename to open the file picker. Select a file to reference it in your message: the agent will have that file's content as context, up to 100 KB of it. For an image, a PDF or another file that isn't text, it is told what the file is and opens it itself. If the file takes a while to read, the message waits in [the queue](#the-queue) until it has been, for at most 15 seconds.

A path with a space in it, or that ends in a bracket or other punctuation, goes in quotes: `@"My Docs/notes.txt"`. The file picker adds them.

An `@` that names nothing in the project, as in an email address or pasted code, is only text.

## Threads and Pull Requests

You can attach another thread or a pull request to a message, so the agent knows about it. This works in a thread and in a new thread's first message.

- **A thread**: type `@` and part of its name (use `-` for a space), and pick it from the top of the list. Or drag its row from the sidebar onto the message box. With only `@` typed you see the latest threads in this project. Type more to find threads in other projects too. In a new thread, `@` lists only threads, as there are no files to pick yet.
- **A pull request**: type `#` and its number, or a word from its title, branch or author. The list has the project's open pull requests. For a closed or merged one, type its whole number and press **Tab**. **Enter** just sends your message, as the number may be an issue's.

What you pick shows as a chip above the box. Click × to take it off again. In the sent message, click its chip to see exactly what the agent got:

- **A thread** gives its name, project, branch, messages, and the names of the files it changed. It has no tool output. A long thread keeps its first message and its newest ones.
- **A pull request** gives its title, state, description, list of changed files, and the comments that aren't resolved or hidden on GitHub, as GitHub shows them: text hidden in them isn't sent, and comments from people outside the repository are marked. The agent can read the changes themselves with `gh pr diff`.

Both are as they were when you picked them. Pick one again to get a newer copy, which replaces the old one. If the other thread ran on a different agent, attaching it sends its messages to this thread's provider. `/` and `!` commands can't take attachments, so they can't take these either.

Reading pull requests needs the GitHub CLI (`gh`), signed in.

## Slash Commands

Type `/` to see available commands:

- `/compact` — Compact the thread to free context space (agents that can, such as Claude Agent)
- `/clear` — Clear the thread and start fresh
- `/rewind` — Rewind to a previous checkpoint

Additional slash commands may be available depending on your agent configuration. A skill you've just added works before it is listed. A message that starts with a path (`/api/users returns 500`) is an ordinary message.

## File Attachments

Drag and drop files into the prompt editor, paste an image or a long piece of text, or click the paperclip to pick files. How each one reaches the agent depends on its type:

- **Text and code files** up to 100 KB are included in the message.
- **Images** (PNG, JPEG, GIF, WebP) up to 5 MB are sent for the agent to look at.
- **PDFs** are saved with the thread and the agent gets the path, then reads the pages it needs. Sending a whole PDF with the message would keep it in every later request, and a few could push the thread past the model's size limits.
- **Audio** clips up to 5 MB in a common format (MP3, WAV, AAC, OGG, FLAC, AIFF, M4A, Opus, WebM) are sent to agents that take audio, up to 10 MB in all per thread since you last switched agent. Other agents, Claude Code included, other formats and anything over those limits get the path.
- **Any other file** up to 25 MB is saved with the thread and the agent gets its path, so it can open the file with its own tools. Reading it doesn't ask you, unless one of your tool rules denies it. Text files over 100 KB and images over 5 MB are attached this way too, and so are images sent to an agent that can't take images.

**Long text you paste** (32 KB or more, such as a log) is attached as a text file, named by when you pasted it, instead of filling the box, here and in a new thread's first message. To paste it into the box anyway, press **Ctrl+Shift+V**. After a `/` or `!` command it always goes in the box, as those can't take files.

**Cells you copy from Excel** paste as their text, though Excel puts a picture of them on the clipboard too. To attach the picture, use **Copy as Picture** in Excel, or a screenshot.

Another file with the same name is attached under a new one, such as `index-2.ts`.

One message's attachments can add up to 50 MB. Hover a file's chip to see its size. Click × to remove it before sending.

You don't have to type anything: attachments on their own, such as a pasted screenshot, send as a message. Slash commands and `!` shell commands can't take attachments, so remove them first or send them in the next message. Rewinding to a message puts its attachments back in the box along with its text. What the box held is put aside, as `Alt+S` does.

## While the Agent is Working

While the agent is processing, the prompt editor shows a stop button (the red square). Click it to interrupt the agent mid-response. An agent run through ACP (Gemini CLI, Copilot CLI, OpenCode) that hasn't stopped after 10 seconds is ended, with anything it left running, and started again on the same thread.

You can keep typing while it works. **Enter**, or the send button (a list with a plus while the agent works), adds your message to the queue, and it is sent once the agent is free.

The queue pauses when you stop the agent, rewind, switch agents while a turn runs, the agent hits its plan's usage limit, a turn ends with an error (your sign-in expired, say), a message can't be delivered, or the agent stops by itself or can't start. That way queued messages don't go out into a turn you interrupted or one that can't run. A new message you send goes ahead of a paused queue. **Resume** in the queue sends the next one when you're ready.

A message that the usage limit turned away before the agent began to answer it isn't lost: it goes back to the front of the paused queue, marked **usage limit**, and leaves the thread until it goes again. That holds for one you typed as well as a queued one, but not for commands. Messages you steered in meanwhile come back too, behind it in their order. If you send the same message again yourself, the one in the queue goes. If the agent had begun to answer, the message stays in the thread as usual.

When a usage limit paused it, the queue shows when the limit resets and offers **Resume at reset**. The messages then go by themselves, one turn each, about a minute after the reset. **Keep paused** takes that back, and so does stopping the agent, rewinding or closing the thread. Grove Bench has to be running at the time (hidden in the tray is fine). If the PC is asleep, they go soon after it wakes, or once you open the thread if its agent didn't survive the sleep. After a restart of Grove Bench the queue is paused again, so turn it on again.

### The queue

Queued messages wait at the end of the thread, under the agent's latest reply, in the order they go. When one is sent, it leaves the queue and joins the thread as usual.

If you scroll up, the **Bottom** button shows how many are queued. If a panel covers the thread, a link above the message box shows it instead, and takes you back. A queue of more than five shows the first five, with **Show all** under them.

Each queued message shows its first line. Click it to see the whole message, and click again to fold it. On each message:

- **Edit** opens it in the message box. It keeps its place in the queue while you edit: **Enter** saves it there, and **Esc** or **Cancel** leaves it as it was. **Edit** on another message, **Send** and **Merge** save your changes first. Whatever you had typed in the box comes back afterwards. The message being edited, and the ones behind it, wait until you're done.
- The **up and down arrows** change the order.
- **×** removes it.
- **Send** (while the agent is idle) sends it now, ahead of the others. A paused queue stays paused for the rest.

With two or more messages queued, **Merge** joins them into one message, in order with a blank line between them, so they go in a single turn. Commands can't be merged. **Clear queue** removes them all.

Remove, Clear queue and Merge can be undone for 5 seconds with **Undo** at the top of the queue. It brings back only what they took out: messages you edited, moved or added since stay as they are. If you stopped the agent in the meantime, the queue comes back paused.

The queue is saved, with a message you were editing as you had changed it, so a restart doesn't lose it. A queue that comes back after a restart starts paused: **Resume** sends it. So does anything you sent that the agent didn't have yet when Grove Bench or the thread closed: a message sent while the agent was starting, a steer it hadn't read, a plan waiting to start fresh, or a new thread's first message. If the thread hadn't been made yet, the message waits under **Couldn't start** over the next new thread's message box instead.

Large images and files may not be saved: a note under the queue says so. A message that comes back without some of its files is marked **files gone**. It doesn't go by itself: the queue pauses when it is next. **Edit** it to attach them again, or click **Resume** to send it without.

### Steering (alpha, Claude only)

Steering gives a message to the agent in the turn it is running now, instead of waiting for the turn to end. The agent reads it once its current tool call finishes. Press **Alt+Enter** to steer, or hold **Alt** and click the send button (it shows an arrow turning right). **Send now** on a queued message steers that one.

A steered message waits 5 seconds at the top of the queue before it goes, with a pulsing square and **Take back**, which puts it back in the message box. After that it shows **Sent · not read yet** until the agent reads it, and then it appears in the thread where the agent read it, marked **steer**. A steer has no checkpoint of its own, so there is no rewinding to it.

- If the turn ends before a steer goes, it is sent as the next message instead. If the turn failed, the steer waits in the paused queue.
- If you stop the agent before it reads a steer, the steer goes back to the top of the paused queue, marked **not read**. Stopping then restarts the agent, which takes a moment longer than a normal stop. What the agent had running in the background (subagents, shells, monitors, a wakeup it had set itself) ends with it, and the thread says what did.
- Only text can be steered: a message with images or other files, and commands, wait in the queue. So does any message while Claude, new to the thread, still has to get its [transcript](status-bar.md), which goes with your next message.
- Only Claude can be steered so far. For other agents, Enter and Alt+Enter both queue.

To make Enter steer and Alt+Enter queue, change **While the agent works, Enter** in Settings > The grove.

## Tips

- Be specific about what you want — include file names, function names, or line numbers when possible
- Use `@` file references to point the agent at specific files
- For large tasks, break them into smaller steps and iterate
- If the agent goes in the wrong direction, interrupt it and clarify
