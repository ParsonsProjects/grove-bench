# Project Memory

Open the Memory panel from **Memory** in the sidebar (the brain icon when it's folded). Project memory stores persistent notes about your project that the agent can read and write across threads.

All of a project's threads share these files, and so do you. An agent can only write over or delete a file as it last saw it. If you or another thread changed it since, or the agent never read it, nothing is written: the agent gets the text as it is now, to bring together with its own.

## How It Works

Memory files are markdown documents organized into folders. They are stored per project, so each project has its own set of notes.

Memory is kept by the project's folder. If you moved or renamed a folder further up, add the project again from its new place: when it has no memory or follow-ups yet, and a project with the same folder name is gone from where it was, Grove Bench asks whether to **Bring over** that one's memory and follow-ups, and its own settings (base branch, permission mode and so on) if the new one has none. They move, so the old path no longer has them. **Not now** leaves them where they are, and you are asked again the next time you add the project. A project whose own folder got a new name isn't recognised, nor is one that still exists in its old place. Removing a project from Grove Bench keeps its memory and follow-ups.

When a thread starts, the agent gets:

- **conventions/ in full**, up to 6 KB, newest first (by `updatedAt`, or when the file was last changed if it has none). These are the rules it should always follow.
- **An index** of every other file: one line each with its path, title and description. The agent reads a file with `memory_read` when its topic matters to the task. Conventions past those 6 KB come first in it, under a heading that says they weren't loaded and are rules too. Whether the agent reads one is still up to it, so keep conventions short.

A project with no notes yet starts with its first thread: the agent is told how to save notes, and to write down the project's basics (tech stack, how to build and test it) once its work has shown it them. It isn't told to explore the project only for that.

Conventions changed while a thread is open, in the panel or by another thread, reach it after its next `/clear`, or when its agent is started again (it wakes from sleep, or you open the thread again). Its next message then tells the agent what they are now, and that they replace any it was told before. That adds their length to the message, once, and nothing when they are the same. An agent already at work isn't told, so use `/clear`, or say it yourself, when a new rule can't wait.

The index is taken when the thread starts. Notes saved during the thread don't appear in it, but the agent can see them with `memory_list`. Each file's one-line `description` (in its frontmatter) is what the agent sees before it decides to read the file, so keep it accurate. The date beside it (`updatedAt`) is set by Grove whenever an agent writes the file, and a date still to come counts as none.

## Search

The agent can also search memory with `memory_search`. It gives a few words and gets back the files that match best, each with its title, description and the line that matches. It then reads the ones it wants. Search looks at each file's title, description, path, text and anything else in its frontmatter except dates (the four standard folder names don't count, and only the first 256 KB of a file is searched), so it finds a fact even when the file's description doesn't mention it, and it finds files left out of the index. A word also matches longer words that start with it: "compact" finds "compaction". A plural also finds the singular, and accents don't matter, nor do letters such as ß (ss) or ł (l). When no file has a word, search looks for other forms of it: "queries" finds "query". A name written in mixed case is found by the whole name or a part of it: "GitHub" by "github", "git" or "hub". Notes in other languages work too. Chinese, Japanese and Korean are also searched by pairs of characters, so a word inside a sentence is found. Other languages written without spaces, such as Thai, only match a whole run of text or its start.

Search also covers archived thread notes (see below), unless the agent asks it not to. They rank a little below current files, and the agent is told they may be out of date.

## Folders

Memory is organized into four folders:

- **repo/** — Overview information about the repository (tech stack, structure, key files)
- **conventions/** — Coding conventions, naming patterns, and style guidelines
- **architecture/** — Data flow, module relationships, and architectural decisions
- **sessions/** — Thread notes: notes about one feature, task, bug or investigation, and plans. They expire (see below), so work-specific detail goes here rather than in architecture/

## Auto-Save

Auto-save is off until you turn on **Auto-save project memory** in **Settings → Background work (Tending)**, as it uses your plan or API key. For an agent other than Claude Agent, first pick a small **Background model** in **Settings → Grovekeepers (Agents)**: without one, saves use the model the agent starts on by itself, which may be a large one. Without auto-save, agents still save notes themselves with their memory tools.

With it on, a background model reads what's new in a thread and saves what's worth keeping. It runs after a turn finishes, once the thread has three messages from you or a fair amount of work, at most every 3 minutes per thread. It also runs before a `/clear` and when the agent compacts its context. One still waiting for its 3 minutes when you switch the thread to another agent runs right away, on the agent you leave. Each save is one call to the agent's **Background model**, or to a [model API](settings.md#model-api) if you gave it the job. The thread shows a line when something was saved.

A save may take up to 3 minutes (5 on a model API you run yourself). If three in a row fail in a thread, Grove Bench stops trying there and the thread says why. It starts again when you pick another background model, give the job to a model API or take it back, when **Try it** works for the model API, or when you restart Grove Bench. If a save works in another thread, this one gets one more try.

It gets what's new since the last save, up to 48 KB: your messages first, then what the agent said, then its commands and their output. Messages that don't fit wait for the next save. Output that doesn't fit is left out for good. How far a thread was saved is kept with the thread, so opening it again or restarting Grove Bench doesn't send its old turns once more. It doesn't get every memory file. It gets the full text of the ones that matter, up to 24 KB: the thread's own note, files the thread read or wrote, conventions/, then files whose title or description matches the conversation. The rest are listed in an index. It only rewrites files it was shown in full and that haven't changed since, and it refuses to cut a file down drastically. For a file it only saw in the index, it can add a short section at the end under a dated heading ("## Added 2026-10-12"), which compaction later merges in.

It is told to take rules for conventions/ only from your own messages, and never to save passwords or keys. That is an instruction to the model, not a guarantee, so look over conventions/ now and then.

Each thread has its own note, `sessions/<thread id>-<branch>.md`, and agents are asked to keep a thread's plan in `sessions/plan-<thread id>.md`.

## Thread Note Expiry

Thread notes are archived when they haven't been updated for 30 days, and only the 20 updated most recently are kept. A thread's own plan and note stay as long as the thread is in Grove Bench, however old they are, and don't count towards the 20. The index a new thread gets lists the 20 newest notes and says how many more there are. Archiving happens after every memory auto-save, when a thread starts and when you compact. A note's age is the later of its `updatedAt` frontmatter and the file's modification time, so a note that was just written is never archived by mistake. A note that can't be moved to the archive stays where it is. Archived notes go to a hidden folder inside the memory directory (`_pruned-sessions`), where they stay until you delete them.

The panel lists them under **archived/**, closed until you open it. Archived notes are read-only, and Delete is the only thing you can do with one. Agents find them with `memory_search` and may take them as current, so delete any that are wrong. The archive holds the only copy (backups don't include thread notes), so deleting one is permanent. To delete many at once, use **Clean up notes** (below). An agent that asks for a note by its old name gets the archived copy, and is told so. Agents can read archived notes but can't change or delete them, or any other of Grove's own files in the memory folder.

## Compaction

Memory grows as the agent saves notes across threads, and over time it collects duplicates, stale details, and statements that contradict newer discoveries. The **Compact** button at the bottom of the panel cleans up the project selected in the panel. It only runs when you press it, and only on that project.

Pressing **Compact** first shows what the run does, how many model calls it may use and what it uses, and nothing runs until you press **Start compacting**:

- **Agent**: the agent of the project's most recently used thread.
- **Model**: **Default** is that agent's **Background model** (Settings → Agents). Pick another model here to use it for this run only.
- **Planning prompt** (closed until you open it): the exact prompt the planning step will send. The merge prompts are built from the plan's reply, so they can only be shown once the run is going.

The run sends only the planning prompt you saw. If another thread saves memory while the dialog is open, pressing **Start compacting** sends nothing and the dialog shows the new prompt, to check and start again.

A run works in steps, each one model call:

1. **Planning.** The model reads every file's path, size, title, description and opening text (not the full text). It picks groups of files that overlap, and writes a one-line description for each file that has none. Grove adds those descriptions to the files' frontmatter without changing anything else.
2. **Merging**, up to 6 groups a run, largest overlaps first, up to 3 at a time (groups never share a file, so they can't overwrite each other). The agents for these steps start while planning runs, so they are ready when the plan is. Each step reads one group in full (under 48 KB) and merges it: repeated facts appear once, contradictions are resolved (the newer note wins, and your corrections always win), stale details are dropped, and sections auto-save added under "## Added" headings are folded in. Files with such sections are tidied first, even if the plan doesn't pick them. A step may only change its own files, or add new files for merged content, and each file must stay under 16 KB. A step whose files changed on disk while it ran (an auto-save in another thread, say) is skipped rather than overwriting that change.

If more groups are left, the summary says so: press **Compact** again to continue. Each step has its own timeout (**Compaction timeout** in Settings). If a step times out or fails, no new step starts and the ones already running finish. **Cancel** stops every running step. Either way, steps already finished stay applied and Undo still reverts them. A file over 48 KB is too large for any step: it is left alone, and the summary lists it.

While a run goes, **Model calls** in the panel opens to a list of each one: whether it is running, done, rejected (with the reason), failed or cancelled, the files it reads, and how long it took, split into waiting for the agent to start and the model writing its reply, with the prompt's and reply's sizes. **Prompt** shows what the call was sent, and the model the agent says it answered with (an agent that doesn't offer the model you picked uses its own). After the run, the list stays under **Last run's model calls**. The same timings go to the performance log (`memory compact` lines), so you can tell whether a slow run is spent starting the agent or waiting on the model.

Before a run changes anything, the files are saved as a timestamped snapshot inside the memory folder (the 5 most recent are kept). If the snapshot can't be saved, nothing is changed. A step is rejected, and the rest of the run carries on, when its result would leave under 15% of the text, only delete files, write a file over 16 KB or use a name Windows doesn't allow. If a merged file can't be written, the files it came from are kept.

After a run, a summary lists every file that was rewritten, removed, given a description or archived, with the reason for each merge, and says how many merges were rejected. **View** beside a file shows what changed in it. If every merge was rejected, the panel says nothing was changed. Why a run failed stays in the panel until you dismiss it or start another. The summary opens by itself only while Project memory is open and you aren't typing in it. Otherwise a notification offers it with **Review**. Closing the summary decides nothing: the panel goes on offering **Review**, until you press **Undo** or **Keep changes**, another run changes something (in any project), or Grove Bench restarts. After that, use **Backups**.

- **Undo** puts back the files that run changed. A file someone changed again since then is left alone, and Undo tells you which. Thread notes the run archived stay archived.
- **Backups** lists all snapshots: use **View** to see a snapshot's files before restoring it. **Restore** replaces everything in repo/, conventions/ and architecture/ with the snapshot, including changes made since. It takes a snapshot of the current state first, so the restore itself can be reversed.

Neither can be used while a compaction is running on the project. If one fails after you closed its window, the panel says why.

The Memory panel shows a budget meter (**Agent prompt budget**): how much of the 16 KB memory budget the conventions and the index take in the agent's system prompt, and when the last compaction changed something. If a convention is too long to be loaded in full, the meter says so and names it, so you can shorten or split it. If the index outgrows the budget, the meter says how many files were left out of it, and opens to list them. The agent can still find those with `memory_search` or `memory_list`, but only if it thinks to look, so compact or clean up when you see it.

**Clean up notes** lists thread notes older than a cutoff (a whole number of days, 1 or more) so you can check exactly what will be removed before deleting it. Archived notes are listed too, marked as archived. Notes with no known date come first, unticked. **Select all** and **Select none** tick or untick the whole list. This deletes memory files only: your threads in the sidebar are never touched. Unlike compaction, deleting thread notes is permanent, as backups don't include them. (To remove old *threads*, use **Clean up old threads** in the sidebar.)

**Auto-save project memory** (off by default) and **Compaction timeout** are in **Settings → Background work (Tending)**.

## Managing Memory

- **Browse** — Select a project and click through folders and files to read their contents. **Filter files** over the list finds them by name, title or description, archived ones too. The list and the open file follow what agents change meanwhile
- **Edit** — Click **Edit** to change a memory file. `Ctrl+S` saves. Saving sets the `updatedAt` in its frontmatter. Leaving with unsaved changes asks first, and if an agent or a compaction changed the file meanwhile, Save asks before writing over it
- **Create** — Use the + button to add a new memory file. A name that's already taken is refused, as is one Windows doesn't allow: no `< > : " | ? *`, no dot or space at the end, and no device names such as `con`
- **Delete** — Remove outdated or incorrect memory files. If the file changed while you were looking at it, you see its new text and are asked again

## Tips

- Memory helps the agent avoid repeating mistakes across threads
- If the agent keeps getting something wrong, add a note to the conventions folder
- Thread summaries help future threads understand context from past work
