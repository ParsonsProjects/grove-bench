# Checkpoints (By Turn)

**By turn** in the Changes tab (`Alt+3`) lets you track how your files changed turn by turn and rewind to a previous point in the thread. A checkpoint is a snapshot of the worktree taken each time you send a message, before the agent acts on it. You can also start a rewind straight from a message in the thread: hover it and click the rewind icon.

Checkpoints are git commits kept out of your branches, so a thread that runs without git has none: the tab only says it needs git. Rewinding from a message in the thread still rewinds the messages, but files stay as they are.

Checkpoints cover the thread's own project only. A thread that also works in other projects (**Also works in**) doesn't rewind their files: the rewind dialog, **Restore files** and **Rewind all** say so.

## Checkpoint List

The left panel shows a numbered list of checkpoints. Each entry includes a brief description of what the agent was about to do at that point, along with `+added`/`−deleted` line counts showing how much that turn changed. Click a checkpoint to preview it.

At the top of the list, **All turns** shows the cumulative diff of everything that changed since the thread started — the full thread diff across every turn.

While it is open, the tab keeps up as the agent works, when a turn ends, and when you come back to the window or the thread. The turn you picked stays picked.

If git couldn't take the snapshot for a message, its row says **No snapshot** and can't be picked. What its turn changed is shown with the checkpoint before it, which says so. A git repository inside your project that has no commits yet (a new `git init`) is left out of checkpoints, as git can't take it in. So is a file git can't read, usually as another program has it open, and a file over 100 MB that git doesn't track. The tab names them, and a rewind leaves them as they are.

If the list or its counts can't be read, the tab says why and offers **Try again**.

Click the panel button next to the checkpoint count to fold the list down to a thin rail of turn numbers. Click a number to preview that turn (hover it to see the message), or the icon at the top for **All turns**. The file list next to the diff folds the same way (see the Changes tab help). Both remember whether they were collapsed.

## Diff Preview

When you select a checkpoint, the right panel shows a diff with two modes:

- **This turn** — What that specific turn changed: the difference between this checkpoint and the next one (or the current files, for the latest turn), without what git brought in (see below).
- **Since here** — Everything that changed since this checkpoint, which is exactly what a rewind to this point would undo.

A file still on disk that git ignores by now (the turn added `build/` to `.gitignore`, say) is marked **I**, now ignored, and isn't in the counts.

### Merges, pulls and rebases

When a turn merges `main`, pulls or rebases, the changes that come in aren't its work. **This turn** and **All turns** leave them out, of the diff and of the counts in the list, and a line over the diff says how many files that is. **Since here** still has them all, as a rewind undoes them too.

Some of what came in can still show:

- A file the thread had already changed in what you're looking at (that turn, or any turn in **All turns**) shows whole, with what came in, as the two can't be told apart.
- A file with a conflict shows, however it was resolved: by hand, by taking one side, or by skipping the commit in a rebase.
- Commits made while the turn ran, that no remote has, count as the thread's: a subagent's branch merged back, for example.
- A merge that isn't committed yet shows in full. So does any merge or rebase with a Git older than 2.38, except where your branch had nothing of its own (a fast-forward).

## Rewind Options

When you're ready to rewind, you have two choices. Each asks first, says what it will discard, and switches the diff to **Since here** when files would change. That list is read as you ask, so it is what the rewind would undo now; if it can't be read, the tab says so and the files can't be put back until it can:

- **Rewind all** — Restores both the files and the thread to the checkpoint state. Every change made since is replaced, your own edits included, and files created since are deleted; a copy of them is kept (see below). Ignored files are left alone, and so is one that was ignored at the checkpoint and has been committed since. The exception is a file that was not yet ignored at the checkpoint: it goes back to what it was, and the copy keeps the newer content. Files you marked with `git update-index --skip-worktree` are left alone too, as checkpoints don't have your edits to them.
- **Thread only** — Resets only the thread to the checkpoint. Files on disk are left as-is.

Either way, this turn and the ones after it leave the thread, and the checkpoints after this one are deleted. That part can't be undone.

The files can be. Before restoring them, Rewind all and Restore files keep a copy of the files as they are, and the thread shows a line saying so, with **Bring them back**. Each line brings back its own copy, and bringing one back keeps a copy of the files it replaces in turn, so you can always swap back. Only files come back: a follow-up the rewind opened again stays open, so mark it done again yourself if its work is back. What was staged comes back staged, unless the branch has a new commit since the copy was made: then those changes come back unstaged. The lines stay in the thread when a later rewind goes further back, and after a `/clear`, each with the time its copy was made. Copies are kept for as long as the thread. Bring them back waits while the agent, or a background agent of the thread, is working. If the copy can't be made, nothing is restored; if restoring fails partway, the thread says so and offers the copy from just before. If Grove Bench quits partway, that copy is offered when you next open the thread.

Other threads that work in the same folder share its files, so what they changed goes back too: the question names them. While one of them is working, nothing is restored: wait for it to finish, then try again. **Thread only** still works.

Background agents the thread itself still has running would go on changing the files. **Rewind all** and **Thread only** stop them, and the question says so; **Restore files** waits until they are done.

If the thread's agent marked follow-ups done or closed since then, their work goes back with the files. **Rewind all** and **Restore files** name them and offer to reopen them, ticked; they are reopened once the rewind is done. **Thread only** doesn't, as that work is still in the files. Nor do follow-ups you marked yourself or ones in a linked project show there.

Files inside a submodule, or another git repository in your project, are left as they are, whichever commit the project goes back to. So are the files in a folder that was one at the checkpoint and isn't any more. By turn doesn't show edits in there that aren't committed, and lists its new commits as one change to its folder, under **Since here** too, though a rewind doesn't undo them.

A commit doesn't stop a rewind: Rewind all still takes the files on disk back, so they then show as changes that undo the commit. The commit itself stays in the branch's history.

A merge, rebase, cherry-pick or revert that started after the checkpoint and isn't finished does stop one: going back would leave it open, and finishing it later would drop the changes it was bringing in. Finish or abort it in Changes first, then rewind. **Thread only** still works.

A checkpoint whose message is no longer in the thread (one from before a `/clear`, or the target of an earlier rewind) can only have its files restored; the thread is left untouched. It shows a single **Restore files** button in place of the two above.

After a rewind, the agent keeps its memory of the thread up to the rewind point and genuinely forgets the turns that were rewound away. An agent that can't forget part of a thread (the ACP agents) starts afresh instead, without the earlier turns either; the question says so. One caveat: project memory files (the Memory panel) are not rolled back — notes the agent saved during rewound turns are kept, so it may still recall facts it wrote to memory.

## When to Use Checkpoints

Checkpoints are useful when:

- The agent went down the wrong path and you want to try a different approach
- A series of changes introduced a bug and you want to roll back
- You want to keep file changes but reset the thread context (use **Thread only**)
