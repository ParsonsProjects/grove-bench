# Changes Tab

The Changes tab (`Alt+2`, or the file button at the top of the thread) opens beside the thread and shows the git status of your thread's worktree, letting you review all file modifications the agent has made.

It keeps up as the agent works, when a command you type in the Terminal tab finishes within two minutes (its output stops for a second), when you open this tab or go to the thread, and when you come back to the window from another app, such as an editor you committed from. Threads that work in the same folder keep up together. If git is still reading after 5 minutes (a project on a network drive that has stopped answering, say), it is stopped and the tab says it couldn't read the changes.

**Overall** and **By turn** at its top switch between the changes as they stand now and what each turn did (see [Checkpoints](checkpoints-tab.md)).

In a thread that runs without git there is nothing to compare against, so the tab only says it needs git. Check the agent's edits in your editor or file explorer.

If git isn't installed, or is older than 2.23, a warning says so, with **Download Git** and **Re-check**: at the top of this tab, on the first screen, and when you start a thread. Without git, projects are plain folders. With an older git, threads still get their own branch, but rewinding and a few other steps fail.

## Linked projects

A thread that also works in other projects (**Also works in** on the draft) has a **Project** switch at the top of the tab: its own project first, then each linked one. The Branch tab has the same switch, and both stay on the same project. Pick a linked project to see the changes in the thread's copy of it, with **Committed** and **Uncommitted** as below. **Committed** compares against the base of the branch's pull request, else the base branch set in **Settings** (the project's own under **Projects**, or **Default base branch** under **Git & worktrees**), else that project's default branch. It's read only: nothing can be staged, reverted or committed there (push and open its pull request from the [Branch tab](status-bar.md#linked-projects), and ask the agent for the rest), and **Review changes** and **Branch…** stay with the thread's own project. The count on **Changes** adds the files not committed in linked projects to the thread's own. Line comments still go to the thread's agent, and say which project and copy they are about. Viewed marks and comments are kept for each project apart. The view is read when you open it, every few seconds while the agent works, after each turn and when you come back to the window.

## Committed and Uncommitted

The two tabs at the top of the file list, each with how many files it has:

- **Committed**: what the thread's commits changed since the branch left its base branch, like a pull request. It never shows edits that aren't committed yet. The line under the tabs names the base (for example **vs main**). When the branch has an open pull request, the base is the one the PR merges into, as it is on GitHub. Otherwise it's the base branch in Settings, or your project's default branch. If some of the commits aren't on GitHub yet, a line under the files says how many, for example **2 commits not pushed yet**.
- **Uncommitted**: what isn't committed yet. This is where you stage files and commit.

When the branch has more than one commit, **All commits** under the tabs opens a list of them, newest first. Pick one to see only what it changed, with viewed marks and comments of its own. Comments on it go to the agent and name the commit; to review the pull request on GitHub, go back to **All commits**. Merge commits aren't listed. If the commit you picked is amended or rebased, the tab goes back to all of them. In a branch with more than 300 commits, only the newest 300 are listed.

A file that was committed and then edited again is in both, each with its own part of the changes.

Until you pick a tab, Changes opens on the one that has something in it. When both do, that's **Committed** if the branch has an open pull request, and **Uncommitted** if not. It doesn't switch while you're looking at it: when the tab you're on becomes empty, it says how many files the other one has. Once you pick a tab, the thread keeps it until you close the app.

The count on **Changes** at the top of the thread is every file changed on the branch, committed or not, each counted once. The **±** count next to a thread in the sidebar counts uncommitted files only.

## File Categories

Files are organized into these groups:

- **Conflicts**: Files a merge, rebase or cherry-pick left in conflict (only when there are some). They come first, marked **U** in amber
- **Staged**: Files added to the git staging area, ready to be committed. Unstaging a renamed file unstages both names, so it then shows as the old file deleted and a new one
- **Changes**: Modified files that haven't been staged yet
- **Untracked**: New files that git isn't tracking yet. A git repository inside the project, such as a clone or another worktree, is listed here by its folder's name. It can't be staged or discarded: its commits may be nowhere else, so delete it, or add it as a submodule, yourself

## Viewing Diffs

Click any file to see its diff. An image shows as it was before and after the change. Two view modes are available:

- **Unified** — Shows changes inline with added lines in green and removed lines in red
- **Side-by-side** — Shows the old and new versions of the file next to each other

A line over the diff says what its lines can't show: that only line endings changed (CRLF to LF, or the other way round), that the newline at the end of the file came or went, or that the file can now be run as a program.

Characters that don't show, or that change the order text shows in, are written as codes, such as `<U+202E>`, here and in the edits in the thread. They can make code read as something it isn't. The ones a language or an emoji (a flag, say) is written with are left alone. A comment on such a line still sends the agent the line as it is.

**open in Changes** on an edit in the [thread](thread-tab.md) opens this tab at that file, in the project it's in: the thread's own, or a linked one. It shows the tab that has the file: **Uncommitted** when both do, or **Committed** when you came from a comment on the pull request. If neither has it (the edit was undone, or git ignores the file), the line above the list says so, and nothing switches. **Back to the thread**, at the right of that line, closes the panel and takes you back to the thread; it goes once you leave the tab another way.

## Finding text

Open or click in the Changes tab, or go there with `Alt+2`, and press `Ctrl+F` to find text in the file you're looking at. When the tab covers the thread, `Ctrl+F` works from anywhere. `Enter` goes to the next match and `Shift+Enter` to the previous one. `Esc` closes it and leaves you on the match's line, where `Enter` comments on it. With no match, it puts you back where you were.

It looks in the lines shown, in any case, so not in lines still hidden between the changes. The bar stays open as you go to other files. **By turn** has it too.

## Reviewing from the keyboard

`Alt+2` opens the tab, and pressing it again puts you on the selected file. In the file list, `Up` and `Down` move from file to file.

The diff is one stop for `Tab`. In it:

- `Up` and `Down` move from line to line, `Home` and `End` go to the ends, and `Page Up` and `Page Down` scroll
- `Enter` comments on the line. Hold `Shift` and press `Up` or `Down` first to pick several lines
- `Ctrl+Enter` saves the comment and `Esc` closes it, back on the line

While you're anywhere in this tab, except in a text box, these work on the selected file: `N` and `P` go to the next and previous part of the diff, `S` stages or unstages it (in **Uncommitted**), `V` switches between unified and side-by-side, and `X` marks it viewed and goes on to the next one. **Changes by turn** has the same keys, except `S`.

## Commenting on lines

Point at a line and click the **+** beside its number to comment on it. For several lines, shift-click the **+** of another line while the box is open. Your comments wait in the bar under the diff, from all files, until you choose:

- **Send to agent**: they go as one message, each with the code it's about (queued if the agent is busy)
- **To prompt**: they go in the message box, to edit before you send
- **Discard**: they're deleted

The agent can go on editing meanwhile. A comment stays with the code it was written on, also when that code moves up or down. If the code itself changes, or Grove Bench can't tell where it went, the comment is marked **outdated** and shown over the diff with the code as it was, and the agent is told so. If its lines only left the diff, because they were committed or staged since, it's shown over the diff but not marked, and the agent is told the line numbers are from when you wrote it. The bar stays while there are comments in it, even when no changed files are left.

A comment you started and didn't add isn't lost when you go to another file, tab or thread, or when its file leaves the list: click **1 unfinished comment** in the bar to go back to it. **Cancel** drops it. Comments you did add on a file that isn't in the list, because it was committed since or you're on the other tab, are behind **1 not in this list** in the bar: click it to read, edit or delete them.

A comment on a file's staged part isn't shown on its unstaged part, and the other way round. When only one of them is left, it's shown there.

## Files you've viewed

Tick **Viewed** over a diff once you've read it, or press `X`. The file gets a check in the list, the count above the list goes up, and the next file you haven't viewed opens. If the file changes again, the check goes and an amber dot takes its place.

A tick counts only where you made it: what is committed, what is uncommitted and each choice in **By turn** keep their own, and so do the staged and unstaged parts of one file.

## File Search

Use the **Filter files** box at the top of the file list to filter files by name. This is helpful when the agent has modified many files.

## Collapsing the file list

Click the panel button next to **Filter files** to fold the file list down to a thin rail, which gives the diff more room. The rail shows one status letter per file (M, A, D, U for a conflict, and so on). Click a letter to open that file, or use the arrow keys, and hover it to see the path. Click the panel button at the top of the rail to open the list again. **Overall** and **By turn** remember this separately.

## Edit History

When viewing a file that was modified by the agent during the current turn, an edit count (for example **3 edits**) appears in the diff header. Click it to expand the edit history for that file, showing each individual change the agent made.

## Reviewing the PR

When the branch checked out in the thread has an open pull request, **Committed** shows **Review changes…** under the file list. It opens a dialog where you write a summary and pick:

- **Comment**: feedback without approving
- **Approve**: you're happy for it to merge
- **Request changes**: it needs changes before it can merge

Comment and Request changes need a summary. The review is posted to GitHub with your `gh` account. **Approve** only works when your checkout is at the PR's latest commit, so the approval covers what you reviewed: push or pull first if they differ.

Line comments you wrote in **Committed** go with the review, each on its line in the PR. GitHub only takes comments on lines in the PR's diff, so a comment is quoted in the summary instead when its line isn't in the diff, or when the line reads differently in the PR than when you commented (for example, the code moved since). Once posted, those comments leave the Changes tab. With line comments waiting, **Post to PR #…** in the comment bar opens the same dialog.

GitHub doesn't let you approve or request changes on your own PR, so for a PR your `gh` account opened, only **Comment** is offered.

## Committing

**Commit** takes exactly the files listed under **Staged**, as they were when the list was read. If something else has been staged since, by the agent, another thread in the same folder or another program, nothing is committed: the list is read again, and a line says what changed. In a thread's own worktree, files staged by anything else while a commit hook runs wait for the next commit. In the project's own folder they go into this one, as with `git commit`.

A commit message you haven't used is kept over a restart.

What a commit hook stages itself, such as a formatter's fixes, goes into the commit. If the hook stops the commit, its fixes stay staged for your next try. If another program has the worktree's git files locked just then, a line under the commit box says which files are still staged as they were before the hook: stage them again before the next commit.

## Reverting Changes

Each modified file has a **Revert** button that resets it to its last committed state, or to its staged version when it has staged changes and you revert the unstaged ones. Use this if the agent made an unwanted change to a specific file. If the file changes while you're being asked, nothing is reverted and Grove Bench says so. New (untracked) files show **Discard** instead, which deletes the file. Both ask you to confirm first. Reverting a file that is new to git (staged as new, or added with `git add -N`) deletes it too, and the confirmation says so.

Reverting a renamed file undoes the rename: the old name comes back and the new one is deleted. If something else is at the old name by then, such as a new file or a folder, Revert stops and says so rather than overwrite it. Move it, then try again. Reverting a deleted file, which brings it back, works the same way. So does reverting the staged changes of a file that is gone from its place.

A file with a merge conflict has no **Revert**: resolve the conflict, or abort what stopped on it (see below).

A submodule isn't reverted either: undo its changes in its own folder. Files changed in it can't be staged here until they're committed there.

## Resolving conflicts

When the agent (or you, in the terminal) merges, rebases or cherry-picks and git stops on a conflict, the files it couldn't merge are listed under **Conflicts**, in **Uncommitted**. The diff header says how each one conflicts, in git's words (for example **Conflict: both modified**, or **deleted by them**). The diff shows the file as it is now against the commit checked out (HEAD), so the conflict markers git wrote into it (`<<<<<<<`, `=======` and `>>>>>>>`) show as added lines, in amber. Next to each marker, the diff names the side it starts or ends in plain words, since git's own can mislead: in a rebase git calls the branch you're rebasing onto **HEAD**, so that side reads **main, the branch you're rebasing onto**, and the other **your commit**. In a merge they read **feat, yours** and **coming in**.

While it's stopped, an amber strip across the top of the tab says what is under way and what's left, for example **Rebasing feat onto main, step 1 of 2. Resolve 1 conflict, then continue.** The **Branch** button at the top of the thread shows the same (**rebasing 1/2**), whichever tab you're on; a line at the top of the Branch tab brings you here.

Edit the file to keep what you want and remove the markers, or ask the agent to. Then, in **Uncommitted**, click **Mark resolved**. That stages the file, which is how git marks a conflict resolved. It isn't done while the file still has conflict markers, so a file isn't marked resolved with them still in it. Once every conflict is resolved, finish:

- **A merge** finishes with a commit, in **Uncommitted**. The commit box is filled in with git's message for it ("Merge branch 'main' into feat"), and **Commit** waits until no conflicts are left. If every conflict went your branch's way, so nothing is staged, the box still shows, as **Commit merge**. If files aren't staged, the box says how many the commit leaves out: a resolution you unstaged again would be one. If the merge ends some other way, git's message is taken out of the box again, unless you edited it.
- **A rebase, cherry-pick or revert** finishes with **Continue** in the strip, which keeps each commit's own message. There's no commit box meanwhile, as a commit would add another one. A rebase may stop again at a later commit's conflicts: the strip then shows the next step. A commit whose resolution leaves no change is dropped, as git's rebase does (with git's apply backend, the default before git 2.26, git asks you to skip it yourself, with `git rebase --skip` in the terminal). A rebase won't continue while files have changes that aren't staged: stage them or undo them first. When picking several commits, if git stopped before it could start the next one (a file in the way, say), git's continue would skip that commit, so the strip says so and its button reads **Skip** and the commit. To pick it instead, abort and start again.

To give up instead, click **Abort** in the strip, which asks first: the branch goes back to how it was before it started, and the conflicts you resolved are lost. If a commit was made by hand part way through picking several, git won't take the branch back, so there's no **Abort**: continue, or stop where it is with `git cherry-pick --quit` (`git revert --quit` for a revert) in the terminal. Continue and Abort wait while the agent is working, or another thread in the same folder is, since either may be the one running it.
