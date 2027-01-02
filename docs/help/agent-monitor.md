# Agent Monitor

The agent monitor shows what every thread is running, in every project, in one place: what each thread's agent is doing now, the subagents it has started, and the shells and monitors it left running in the background. From it you can stop any of them, or jump to the thread.

## Opening it

Click the activity icon (a pulse line) in the title bar, just left of Help (**?**), or press `Ctrl+Shift+A`. Press `Esc`, the **✕** or `Ctrl+Shift+A` again to close it.

Beside the icon, the title bar shows how many threads need you, or failed (amber), and how many are working (blue); with nothing to count it shows the icon alone. They count every open thread, snoozed ones too. The sidebar's **Needs you** and **Working** filters count only the threads in the view and project you picked, so those can show fewer. Hover the icon for the numbers in words.

## What it shows

Threads are grouped by project. Each row says what it is doing now:

- A tool and what it runs on, in yellow, such as **Bash** `npm test`, with how long it has been running.
- **Thinking**, **Writing** or **Working**.
- **Needs you** and what the agent is waiting for, such as "Wants to edit a file".
- When nothing runs, the thread's state, such as **Ready** or **Sleeping**. See [Thread states & colors](session-states.md).

Under a thread are its running **subagents** (with their kind, such as Explore, and what they were asked to do), any **workflow** or **remote agent** it started, and its **shells** and **monitors**: commands the agent left running after its turn, such as a dev server or a watch on a CI run.

**Running** lists only threads with something running, waiting on you or failed, the same threads the title bar counts, starting up and installing included. **All threads** lists every open thread. Closed threads aren't listed: their agents have stopped. The filter box narrows the list to threads, tools, files, subagents or shells that match what you type. It has the cursor when the monitor opens.

Click a row to see more on the right:

- **A thread:** what it is doing, its subagents and background commands, and its last few tool calls.
- **A subagent:** what it was asked, the tool it is running, its recent tool calls, and for a background one its tokens and how long it has run.
- **A shell or monitor:** the command it runs.

The right side stays on what you picked, or on the first row until you pick one, even when that has finished.

With the keyboard, the list is one `Tab` stop: `Up`, `Down`, `Home` and `End` go through its rows, and the right side follows. From a row, `Tab` goes to its **■**, then to the buttons on the right.

The monitor updates every second while it is open. While the pointer or the keyboard is in the list, a row that has finished stays for up to ten seconds, its **■** greyed out, so the others don't move as you go to press one. One that no longer matches the filter but is still running stays as long, and its **■** works.

## Stopping things

The **■** at the end of a row stops it:

- **A thread:** interrupts its turn, as the message box's Stop button does. The agent stays up for your next message. Background subagents, shells and monitors keep running. What a background subagent asked you stays open. If the agent hadn't read a message you steered it with, it has to restart to stop, and they end too: the thread then lists them.
- **A background subagent, shell or monitor:** stops just that one.
- **A subagent the turn is waiting on:** can't be stopped on its own, so its **■** is greyed out. Interrupt the turn to stop it.

When the list moves as you go to press a **■**, a click or tap on one that has just come to that place does nothing for a moment (about half a second). One that came under a pointer you haven't moved waits until you move it. Then click again.

## Jumping to a thread

**Open thread** brings the thread up and closes the monitor. **Answer in the thread** does the same for a thread waiting on you. For a subagent, **Open its thread** also opens the subagent's own thread beside it, as clicking its Agent call does.

## Limits

- Subagents show for Claude Code threads. Other agents (Gemini CLI, GitHub Copilot CLI, OpenCode) don't report subagents to Grove Bench, so for them the monitor shows the thread's own work only.
- The monitor shows what the agents report, not the processes on your computer. It can't yet show how much memory or CPU each agent uses.
