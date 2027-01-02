# Thread States & Colors

Each thread displays a colored dot in the sidebar indicating its current state. The colors match the headings of the sidebar's **Open** view, and its filter chips in other views, except that red threads count under **Needs you**:

- **Amber**: needs you
- **Blue**: working (starting up counts, and so does a background agent still running after the turn)
- **Green**: finished a turn you haven't looked at yet, or marked unread
- **Red**: something went wrong. Counted under **Needs you**
- **Gray**: quiet, nothing to do. The **Idle** chip lists the open ones, ready or sleeping. Closed threads come under no chip

With **Show grove characters** on, a small pixel agent shows the state instead, wearing the same color. Its pose tells the gray states apart: sitting when ready, asleep when sleeping or closed. The plain dot does the same with a hollow square for sleeping and closed. Hover either one to see the state's name.

## Thread Status

| Color | Animation | State | Description |
|-------|-----------|-------|-------------|
| 🟠 Amber | Pulsing | **Waiting for you** | The agent is waiting for you to approve an action, answer a question, or say whether to go on past a limit. It can ask before it has started, too: whether to use the project's own agent settings, say. Also a thread whose turn was cut off when Grove Bench closed: the line under its name says **Cut off when Grove Bench closed** (see [Turns cut off](thread-tab.md#turns-cut-off)), and a new thread whose first message is still here, as Grove Bench or the thread was closed before the agent had it: the line says **Your first message hasn't been sent** |
| 🔵 Blue | Pulsing | **Working** | The agent is processing, reading files, or generating a response, or a background agent it started is still running. The row says which: **Background agent:** and its task. A background command such as a dev server doesn't count: it gets a badge of its own (see Background Commands below) |
| 🔵 Blue | Pulsing | **Starting** | Thread is initializing |
| 🔵 Blue | Pulsing | **Installing** | Dependencies are being installed |
| 🟢 Green | Flashing | **Finished a turn** | The agent finished while you were in another thread or another app, or you marked it unread. If a background agent was still running, it shows once that's done too |
| 🔴 Red | None | **Error** | The thread's last turn ended with an error (the line under its name says **Ended with an error**), or its agent couldn't start (the line says why), or stopped by itself in the middle of a turn (it crashed, say). It stays red until another turn runs |
| ⚪ Light gray | None | **Ready** | Thread is active and idle, waiting for input |
| ⚫ Gray, hollow | None | **Sleeping** | Idle for a while, so its agent was shut down to save memory and CPU, still open from when Grove Bench last closed, or its agent stopped by itself while it had nothing to do. Still open; wakes when you open it |
| ⚫ Gray, hollow | None | **Closed** | You closed the thread |
| ⚫ Muted | Pulsing | **Deleting** | Thread is being removed |

If your system is set to reduce motion, the dots stay still; the colour still tells you the state.

The same colours carry through the app: blue is always something in progress, green something done (or a button that acts), amber something waiting for you. In the thread, a permission, a question and an MCP form that wait for an answer are all amber, and turn grey once answered (an allowed permission turns green, a denied one red).

## Background Commands

A blue terminal badge with a count, on the line under a thread's name, means its agent left commands running in the background: a shell such as a dev server or a test watcher, or a monitor. The badge is blue, as anything still running is, but the thread's dot isn't: a dev server can run for as long as the thread is open, and the thread would never look done. Hover the badge to see what each one is running. With the sidebar folded to a rail, a small terminal icon beside the thread's dot or character says the same. A long command the agent is waiting on in the middle of a turn isn't counted: the thread shows as working instead. Closing the thread stops them.

## What to Do

- **Amber**: Action required. Switch to this thread and answer the request in the thread.
- **Blue**: The agent is working. Wait for it to finish or check the thread for details.
- **Green**: Open the thread to see what the agent did.
- **Red**: Something went wrong. Check the thread for error details, then send a message to carry on: that starts the agent again if it stopped or couldn't start. Opening a thread whose agent stopped starts it again too. If it stops again straight away in the open thread, Grove Bench leaves it until you send a message or open the thread again. Messages you had queued wait until you click **Resume**.
- **Light gray**: The agent is idle and ready for your next instruction.
- **Hollow gray, sleeping**: The thread is asleep. Open it or send it a message and its agent starts again where it left off, with the same mode and "always allow" choices. Its terminal and anything running there were left alone. The agent's page in the Preview tab was closed; your page stays. Set how long a thread waits before sleeping in Settings → Background work (Tending).
- **Hollow gray, closed**: You closed the thread. Its agent, background commands and terminal have been shut down, including any dev servers they started. Open it again (`Ctrl+R` finds it) and its agent starts again, in the mode it was in (see [Mode](status-bar.md#mode)).
