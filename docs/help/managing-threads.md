# Threads Managing Threads

An agent can run other threads for you. Ask it to split a job into parts, and it can start a thread for each part, wait for them to finish, read what they did, send them more work, and close them when they are done. Each thread it starts is a normal thread: it shows in the sidebar, on its own branch in its own worktree, and you can open it, read it and type into it as usual.

Every agent can do this: Claude Code and the ACP agents (Gemini CLI, Copilot CLI, OpenCode and custom agents).

## What it can do

The agent uses nine tools from Grove Bench's `grove-threads` server:

- `thread_list`: the open threads, with what each one is doing (starting, working, waiting on you, idle or asleep). The ones it started come first
- `thread_read`: a thread's latest messages (its prompts and its agent's replies, without tool output) and the files its agent changed
- `thread_wait`: waits until a thread finishes its turn, or until all of them have. It returns at once when one is waiting on you, since only you can answer it. It waits 5 minutes unless the agent asks for longer (at most 10), and the agent can call it again
- `thread_start`: starts a thread with a first message
- `thread_message`: sends more to a thread that is idle or asleep
- `thread_stop`: stops a thread's turn, as **Stop** does
- `thread_close`: closes a thread, as the sidebar's **✕** does. Its worktree and branch are kept
- `thread_sleep`: puts an idle thread to sleep
- `thread_delete`: deletes a thread and its worktree, keeping its branch

## Which threads it can change

Reading and waiting work on any thread. Everything else works only on threads that agent started itself: it can't message, stop, close or delete your threads, or threads another agent started. Grove Bench remembers which thread started which, after a restart too.

Some limits keep it in hand:

- A thread can have at most 6 open threads it started
- A thread started by another thread can't start threads of its own
- A message is at most 20,000 characters
- It sends a message only when the thread is idle or asleep, never into a running turn
- It won't delete a thread whose worktree (or a linked project's) has uncommitted changes. It is told to have the thread commit first, or to leave it for you

## Asking you first

`thread_list`, `thread_read` and `thread_wait` run without asking you, like the memory tools. The rest ask like any other tool call, so the thread's [mode](status-bar.md#mode) and your **Always Allow** choices apply. In the Thread tab's Summary view, starting, messaging, stopping, closing, sleeping and deleting a thread stay in view.

## Starting a thread

A thread an agent starts opens in the same project, on a new branch, on the same agent with that agent's default model. The agent can pick another project, agent, model, permission mode or branch name, or the project folder instead of a new worktree. The new thread doesn't take the screen from what you are reading.

The new thread has none of the first thread's context, so its first message has to say everything: what to do, where, and what done looks like. Grove Bench adds a line to it saying which thread started it and that another agent wrote it, not you. Every later message it sends is marked the same way.

## Things to know

- Each thread is a full agent session and costs as much as one you start. Agents are told to start threads only when you asked for parallel work or agreed to it
- What `thread_read` returns is marked as notes, not instructions, because another agent wrote it
- A thread waiting to reconnect after Grove Bench restarts shows in the list again once it resumes

## Turning it off

Turn it off under **Settings → Agents (Grovekeepers) → Let the agent manage other threads**. The change applies to agents started after it.
