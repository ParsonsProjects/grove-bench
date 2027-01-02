# Sidebar & Projects

The sidebar on the left is your inbox: every open thread, with what needs you first. From the top:

- **Projects** (when you have more than one): a tile for each, with how many of its threads need you. Click one to keep the list, the [board](#board-alpha) and new threads to that project, and **All** (or the tile again) for every project. Opening a thread from another project goes back to **All**. Right-click a tile to start a thread there, open its scheduled skills or remove the project, and click **Add** to add one
- **Follow-ups**, **Memory** and **Skills**: what belongs to a project rather than to a thread (see [Follow-ups](follow-ups.md), [Project Memory](memory.md) and [Skills](status-bar.md#skills)). Skills opens on the open thread's skills, or on **Scheduled** when no thread is open. With a project picked, Memory opens on it, its follow-ups come first, and the number counts only its own
- **The view in use**, then **Search threads** (`Ctrl+R`), the board (when it's on) and **New** (`Ctrl+N`)
- **The threads**, and under them the pull requests [waiting for my review](#waiting-for-my-review)
- At the foot, **how many threads are closed**, and how many are [snoozed](#snoozing-a-thread) when any are: click a count to list them. Then clean-up, settings and the button that folds the sidebar

The list goes through a **view**: a saved way of filtering, grouping and ordering threads. You start with five views. **Open** is the live working set, under a heading for each status: **Needs you** first, then **Error**, **Working**, **Unread** and **Idle**. **Projects** lists each project (a folder, usually a git repository) with all of its threads, closed ones too. **Groups** lists threads that belong to one piece of work, usually in different projects. **Needs me** has the threads waiting on you, with something new, or stopped with an error, and **Pull requests** the threads with an open or draft pull request, by review. See Views below to change them or make your own.

Search goes to pages as well as threads: type **memory api** or **settings git** and press `Enter`. To do something rather than find it, press `Ctrl+K` for the [command palette](keyboard-shortcuts.md#command-palette).

## Views

The view's name is over the list, with how many threads it lists. Click it to pick another view; each one shows its count. The same menu has **New view**, **Rename view**, **Delete view** (it asks first, and the last view can't be deleted), **Reset starter views** (puts the five starter views back as they came and keeps your own), **Filter** and **Display** (below), **Bookmarks**, **Add a project** and **New group**. From the keyboard, the menu opens on the view in use: **Up** and **Down** move through it, **Enter** picks, and **Esc** closes it.

Two rows of that menu change the view:

- **Filter** (with how many filters are on): which threads the view lists. Each filter is a field, **is** or **is not**, and the values to match, for example **Status is not Closed** or **Project is api-service**. A filter with no values picked hides nothing. With two or more, choose whether a thread must match **all** of them or **any**. The fields are Status, Project, Group, Last active, Created, Agent, Pull request, Review, To do, Kind (worktree, direct or plain folder) and Works in (the thread's project and any it also works in). Pull requests are checked for open threads only, so a closed thread can show an old state
- **Display**: **Group by** puts the threads under headings by one of those fields, or Branch; **Then by** adds a second level of headings under each one. **Order by** sets the order inside each heading (Last active, Created, Name, Status or Project), and the arrow next to it flips it. **Show empty headings** lists a heading even when no thread is under it (the Projects view has it on, so every project's **+** is there). **Rows show** picks what each row's second line and right side show. **Icon** changes the view's icon

Filters you add show as chips under the view's name (one a starter view came with doesn't, as its name says it); click one to change it, or its **✕** to take it off. A change to a view shows **Changed** under its name, with **Save** (keep it), **Save as new** (keep it as a new view, and put this one back as it was) and **Revert** (put it back). Changes you don't save last until Grove Bench restarts.

The thread you have open is always listed, even when the view's filters leave it out: opening an unread thread in **Needs me** marks it read, but its row stays, and a thread you just started shows in any view. It stays listed after you close it, until you open another thread or pick another view.

Under a heading, a branch gets a heading of its own only when two or more threads share it. Click any heading to fold it; Grove Bench remembers which headings are folded in each view. A project's heading keeps its buttons: the bin removes the project, the clock opens its scheduled skills, and **+** starts a thread in it. Right-click it, or the project's tile, for those and **Project settings** (its base branch, permission mode and files to copy). A group's heading has **+** to start a thread in the group, the two-box button to ungroup, and its menu on right-click.

## Projects

In a view grouped by project (such as **Projects**), each project you have added has a heading. Today a project is a single folder: a git repository, or a plain folder used without git (see Getting Started). Its name is shown with a colored accent unique to that project.

Threads within a project are listed below the project name. If multiple threads share the same branch, they are listed together under that branch name. Click the branch name to fold them.

To remove a project, hover its heading and click the bin. Grove Bench asks first and says what goes with it: every thread in the project, its copy of the project (worktree) and its conversation, which can't be brought back. It warns you when any of them is still running (its agent will be stopped) or has uncommitted changes, commits on no branch, commits in a submodule that aren't pushed, or a file copied from the project, such as `.env`, that isn't the same as the project's, and it names the files git ignores that go too. You can also delete their branches, and it warns you when a branch has commits its base branch doesn't. If it can't check a thread (its copy is broken or gone, or git doesn't answer within 15 seconds), it says how many, and **Remove** waits until you tick **Remove anyway**. If the project has no branch by the base branch's name, it says so: set its **Base branch** in Settings (Projects) to the one it uses. The project folder itself is never touched. A project that a thread in another project also works in (**Also works in**) can't be removed until that thread is deleted: the dialog names it.

## Groups

A group is a few threads that belong to one piece of work, usually one per project. For example, an API change in one project and the web change that uses it in another. Each thread still runs in its own project with its own agent, branch and project instructions. The group only lists them together, so you can see how the whole piece of work is going.

- **Start a group**: right-click a thread and choose **New Group…**, or choose **New group** in the view menu. Starting a group from the view menu opens a new thread, and the group is made when you send its first message.
- **Add a thread**: right-click it and choose **Add to** the group, or click **+** on the group's heading to start a new one in it. A new one opens in a project the group has nothing in yet, and starts on the same branch name as the others, so the work has one branch name in every project. If the project already has that branch, the thread continues on it, unless something else has it checked out (another thread, or the project folder itself): then Grove Bench says so and you pick another name. You can change the project or branch before you send the first message, or click **✕** next to the group's name at the bottom of the message box to start it outside the group. Starting a new thread from a project's **+** instead also takes it out of the group.
- **Leave a group**: right-click the thread and choose **Remove from** the group. A thread is in at most one group, so **Move to** puts it in another.
- **Finish**: right-click the group's heading and choose **Close all 3 threads** (however many are open), which closes each of them (see Closed threads below). **Rename group** is there too. **Ungroup** (also the two-box button on the heading) removes the group and keeps its threads.

Groups are short-lived. A group goes away when its last thread leaves it or is deleted. A grouped thread shows its group's name on its second line, except in a view grouped by group, where the heading says it. Groups don't share memory, skills or settings: those still belong to each project.

## Thread List

Each thread in the sidebar shows:

- **Status dot** — A colored indicator showing the thread's current state (see [Thread States](session-states.md)). With **Show grove characters** on (Settings → General (The grove), on by default), a small pixel agent shows the state instead
- **Thread name** — Either the branch name or a custom name you've assigned. It has the first line to itself
- **What it asks**: a thread that needs you has the question, or the command or file it wants to go ahead with, on an amber strip under its name. A failed one says so on a red strip
- **Second line**: its group, if it is in one, its agent (off unless you turn it on), which project it belongs to (when you have more than one), then what the agent is doing or last said. On the right: its pull request number, and how many files have changed
- **Active indicator** — The currently selected thread is highlighted

Each view's **Rows show** (in Display) turns these parts on or off, and a row leaves out what its heading already says.

Click a thread to switch to it. The workspace will show that thread's activity, changes, and terminal. Click the open thread again to deselect it and go back to the landing screen, or to your new thread if you have one being written.

### From the keyboard

`F6` moves between the parts of the window, the thread list among them. The list is one `Tab` stop, folded to its rail or not:

- `Up` and `Down` move through the threads and headings, `Home` and `End` go to the first and last
- `Enter` opens the thread and puts you in its message box
- `Delete` does what the row's **✕** or bin does: closes an open thread (asking first if it is still working), or deletes a closed one (always asking first)
- `F2` renames the thread
- `Shift+F10`, or the menu key, opens the [context menu](#context-menu) of a thread, a group's heading or a project's tile
- `Enter` on a heading folds it, and `Tab` from a heading goes on to its own buttons

If the thread you are on moves to another heading, you move with it. If it goes from the list, you land on the next one.

To tell one thread's agent about another thread, drag that thread's row onto the message box ([more](prompt-editor.md#threads-and-pull-requests)).

To change the sidebar's width, drag its right edge, or go to it with `Tab` (after the buttons at the foot) and press `Left` or `Right`, or `Home` and `End` for the narrowest and widest.

## Waiting for my review

Under the list, **Waiting for my review** lists the open pull requests in your projects that ask you, or a team you're on, for a review, newest first, with each one's author and whether it is a draft. It needs the GitHub CLI (`gh`), signed in. With more than one project, each pull request sits under its project's name. The section is hidden while there are none.

- **Review** opens a new thread on the pull request's branch, with a first message asking the agent to review it and not to change, push or post anything. Nothing is sent until you send it, so you can change the message first. It runs like any thread on that branch, so the agent can still push to it if you ask it to. If you're already writing a new thread, Send or discard it first
- Click a pull request's number to open it on GitHub
- Once a thread is on its branch, the pull request leaves this list and shows as that thread, in the **Pull requests** view among others
- Pull requests from forks aren't listed yet, as their branch isn't in your project: the section says how many there are

Grove Bench looks every five minutes, one project at a time, and not while its window is hidden (unless it runs in the tray). The refresh button on the heading looks again now. Click the heading to fold the section; it stays folded after a restart.

## Board (alpha)

Turn on **Board (alpha)** in Settings → General (The grove) to get a board button over the list. The board shows every open thread as a card, in place of the thread you had open, and the sidebar folds to its rail to give it the width. Each card is in a column for its stage, after a column of work for later:

- **Follow-ups**: open [follow-ups](follow-ups.md), work an agent or you left for a later thread, highest [priority](follow-ups.md#priority) first. **Start thread** opens a new thread with it as the first message, **Done** marks it done, **Close** closes it without doing it, the priority on the right changes it, and **+** adds one. One leaves the column while a thread started from it is open, and comes back, with **Start another**, if that thread is closed before the work is done
- **Working**: the agent is working or starting up
- **Needs you**: a permission prompt or question is waiting, or the thread stopped with an error. These cards have an amber edge
- **Review**: finished for now. It stays here until its pull request is merged or closed. A card with something new since you last looked (a finished turn, or a pull request alert such as a new review) has a green edge and says **New**. One whose pull request needs you has an amber edge, and its pull request badge says why: **Changes requested**, **Checks failing** or **Conflicts** (a draft doesn't count, as it isn't ready for review)
- **Done**: its pull request was merged or closed. It goes back to **Review** if its branch gets more work after that. Close the thread when you're done with it, and its card goes

A card shows the thread's status (its grove character or dot), its name, project and branch, the same line the sidebar shows under it (what the agent is doing or last said), and its pull request with how it stands (for example **Checks failing**, **Approved**, **Merged**, or **Blocked** when GitHub won't merge it and doesn't say why here). A thread started from a follow-up names it along the bottom of its card (marked **done** or **closed** once it is); click that line to show the follow-up in the Follow-ups list. Click the rest of the card to open its thread; the board closes. Click **Back to the list** to go back to the thread you had open before. The project tiles are at the top here too. Closed threads aren't on the board.

The board has its own views, apart from the sidebar's, picked under its title the same way: the view's name with its menu of views, **Filter**, **Display**, the **Changed** line while it has unsaved changes, and a chip for each filter. It starts with **All**, **By project** and **By group**. A view's filters work as in the sidebar, on open threads only, so its Status filter has no **Closed**. Follow-ups only have a project, so a view that filters on anything else hides them all, and the Follow-ups column says so; a view with only **Project** filters keeps the follow-ups in those projects.

**Display** sets the lanes and the card order. **Lanes** splits the board into a row per value of any field but Status (the columns already show that): for example **Project**, **Group**, **Agent**, **Pull request** or **Last active**. Follow-ups go in their project's row, in **No group**, or else in a **Follow-ups** row at the end. **Cards** orders the thread cards in each column: **Unread first** puts the ones with something new since you last looked at the top, then the ones whose pull request needs you, then the rest, each most recently active first; **Last active** goes by the last message or finished turn alone. The columns are always the stages.

**Filter cards** keeps the cards whose name, branch, project, line or pull request number has every word you type, and the follow-ups whose title, details or project has them. Grove Bench remembers the board's views and the one in use; the text filter is empty again when Grove Bench restarts. With the sidebar folded to its rail, the board button under **+** opens and closes the board.

## Collapsing the sidebar

Click the panel button at the bottom right of the sidebar to fold the sidebar down to a thin rail. The rail shows one status dot (or grove character) per open thread, and you can click one to switch to it (click the open one again to deselect it) or right-click it for the context menu. Hover a dot to see its name, and its goal when goals are on. Above them, a **+** starts a new thread (once you have one, it shows as a dashed square for the draft). The rail also keeps search, bookmarks, [follow-ups](follow-ups.md), memory, skills, clean-up and settings. To add a project, open the sidebar. Views and the filters are only in the full sidebar, so the rail always lists every open thread. It lists them in the order of the view you last used, when that view is ordered by **Name** or **Last active**; the landing screen does too. Click the panel button at the top of the rail to open the sidebar again. Grove Bench remembers whether it was collapsed.

## Pinning a thread

Right-click a thread and choose **Pin to Top** to keep it first. In a view with headings, pinned threads go under **Pinned** at the top and not under their usual heading; in a plain list, on the rail and on the landing screen they come first, and in a plain list a pin shows on the row. Among themselves they keep the view's order. A pin only moves a thread up: a view whose filters leave the thread out still leaves it out, so a closed thread that is pinned shows in **Projects** but not in **Open**. The pin stays until you choose **Unpin** or delete the thread. The board keeps its own order.

## Snoozing a thread

Snooze an open thread you can't get on with yet, such as one waiting for a review. Right-click it, choose **Snooze…**, then pick **In an hour**, **This evening** (18:00), **Tomorrow** (09:00), **Next week** (Monday, 09:00) or a time of your own. The thread leaves the list, the chips, the rail, the landing screen and the board until then. If it was the open one, the next thread that needs you opens, as with **Done**. **Undo** shows for a few seconds.

Its agent isn't stopped: one that is working carries on. When the time is up the thread comes back unread, with a desktop notification if Grove Bench isn't in front. If Grove Bench was closed at that time, it comes back the next time you start it. It comes back sooner when:

- its agent needs you, fails or finishes a turn, including a turn you start by opening it and sending a message
- its pull request has an alert, or you mark it unread
- you close it, which ends the snooze

The **N snoozed** count at the foot of the sidebar lists the snoozed threads, soonest back first, each with when it is due. Right-click one and choose **End Snooze** to bring it back now. Opening one to read it doesn't end its snooze. A thread that needs you or has failed can't be snoozed: answer it or close it first. A snoozed thread you flagged **To do** still shows under that chip.

## Status chips

In a view without status headings, chips above the list let you narrow it to what matters right now, without changing the view. (Under status headings, as in **Open**, the headings do that, and only **To do** shows, once you've flagged a thread.) Each shows how many of the view's threads it has. The first four are states, and a thread is in at most one of them:

- **Needs you**: the agent is waiting on a permission or a question, or the thread's last turn ended with an error or its agent stopped by itself partway through
- **Working**: a turn is in progress, a background agent (a subagent or workflow) is still running after one, or the thread is starting up
- **Unread**: the agent finished a turn or stopped before it did (or a PR alert arrived) while you were in another thread or another app, or you marked it unread
- **Idle**: open and quiet, ready or asleep. Closed threads come under none of the four

The last, **To do**, lists the threads you flagged to come back to (see below), whatever their state. So a thread can count under **Working** and **To do** at once. While it's on, the list shows every flagged thread, closed ones too, whatever the view's filters, under the view's headings and in its order. So no flagged thread is out of sight.

Click a chip to show only those threads, and click it again to show them all. The chips aren't part of the view: they go back to showing all when Grove Bench restarts. When the sidebar is narrow the chips show just their dot and count; hover one for its name.

The same counts (except Idle) appear on each heading, so you can see at a glance which project or group has agents waiting on you, or threads to come back to.

## Coming back to a thread

Right-click a thread and choose **Mark as To Do** to keep track of something you want to follow up. A ring shows next to its name, and the **To do** chip lists every flagged thread. The flag stays when you open the thread, close it or restart Grove Bench. It goes only when you right-click and choose **Clear To Do**, or delete the thread.

**Mark as Unread** is the lighter option for an open thread: it shows as unread (green) until you next open it, the same as when its agent finishes while you're elsewhere. Marking the thread you have open keeps it unread until you open it again. **Mark as Read** clears it without opening the thread. Closed threads don't offer Mark as Unread, as closing one counts as dealing with it.

## Closed threads

To put a thread aside, whether it's done or you'll come back to it later, click **Done** at the top of the thread, right-click it and choose **Close Thread**, or hover it and click the **✕**. **Done** also opens the next thread in the list's project that needs you, or else one with something new. This shuts down its agent, background commands and terminal, including any dev servers they started, and takes it out of **Open**. If it's still working (in the middle of a turn, or a background agent is running), Grove Bench asks first, as closing cuts that work off.

For a few seconds after closing, a message offers **Undo**, once for all of a group's threads closed together. It puts each thread back as it was: in **Open**, unread or snoozed if it was, and on screen if you had it open, which starts its agent again. A turn that closing stopped stays stopped: send a message to go on with it.

The count at the foot of the sidebar lists closed threads, latest first, and views such as **Projects** show them faded. Its copy of the project and its branch are kept, so you can go back to it: press `Ctrl+R` to find it, or `Ctrl+Shift+T` for the last one you closed. Opening it starts its agent again and puts it back in **Open**.

## Context Menu

Right-click a thread, or press `Shift+F10` on it, to access:

- **Pin to Top** or **Unpin**: keep the thread at the top of the list (see Pinning a thread above)
- **Snooze…** or **End Snooze**: take an open thread off the list until a time you pick (see Snoozing a thread above)
- **Mark as To Do** or **Clear To Do**: flag the thread to come back to, or clear the flag (see Coming back to a thread above)
- **Mark as Unread** or **Mark as Read**: show an open thread as unread until you next open it, or clear that
- **Rename** — Give the thread a custom display name
- **Open Folder** — Open the worktree directory in your file explorer
- **Add a Project…**: have the thread also work in another of your git projects from now on, through a copy (worktree) of it made on the thread's branch name. Shown while there's a project left to add, and grey, with the reason when you hover it, for a thread that is closed or has no copy of its own. See [Linked projects](status-bar.md#linked-projects)
- **Export Thread…**: save the thread to a file. As Markdown it has the messages, what the agent asked you with the answers it offered, and a line for each tool call, without tool output, thinking or the contents of attached files; pick JSON in the save dialog for every event the thread saved
- **Close Thread** — Shut down a live thread's agent and take it out of **Open**, but keep the thread, so you can pick it up again later
- **New Group…**, **Add to**, **Move to**, **Remove from**: put the thread in a group, or take it out (see Groups above)
- **Delete Thread**: remove the thread and its copy of the project, and optionally its branch. It warns first when files have uncommitted changes, or, if you also delete the branch, when the branch has commits its base branch doesn't have. It also warns when the thread's copy has commits on no branch (made while an older commit was checked out, say), as those can be lost even if you keep the branch. The same goes for commits in its submodules that aren't pushed, those left behind on no branch there too, and for stashes: a submodule's commits are kept with the thread's copy, not on its branch. So are those of another repository inside the copy, such as one the agent cloned there, but not of one deeper inside a folder git ignores: it doesn't look further in those. Files git ignores (build output, or an `.env` that isn't the same as the project's) go too, and it names them. Packages and caches a tool fills again aren't named, nor are files copied from the project and still the same. Commits in a PR that was merged into the base branch don't count, even if it was squashed: it says which PR has them. A thread that also works in other projects takes its copies of them with it, and it checks those the same way; their branches are deleted too only if the thread made them, and one whose copy couldn't be read only once it's merged. If it can't check (the thread's copy is broken or gone, its copy of another project is on a drive that isn't connected, the project has no branch by the base branch's name, or git doesn't answer within 15 seconds), it says so, and **Delete** waits until you tick **Delete anyway**. The branch is the one the copy is on now. One the agent made itself, or one the thread had moved off, is only deleted once it's merged, a squash merged PR included, and kept if it has commits since; if any branch is kept, a message says which and why. If the copy is on a drive that isn't connected, or the project's folder isn't there, the rest is removed once it's back, and a message then names any branch that was kept. Its conversation is deleted from this computer with it and can't be brought back, so use **Export Thread…** first if you want to keep it. What it cost still counts under [Usage](settings.md#the-harvest-usage). Copies the agent itself keeps, such as Claude Code's own history, aren't touched

Hovering a row shows its full name and, when goals are on (see [The thread](thread-tab.md)), what the thread is trying to get done. Hovering it, or moving to it from the keyboard, also shows a quick button (`Delete` presses it): an **✕** to close an open thread (it asks first if the thread is still working), or a bin to delete a closed one (it always asks first).

Closing or deleting the thread you have open takes you back to the landing screen. Only **Done** opens another thread in its place.

Grove Bench also starts on the landing screen. The threads you had open are listed there and in **Open**, and none of them starts its agent until you open it.

### When a project's folder isn't there

If a project's folder isn't found when Grove Bench starts, such as one on a drive that isn't connected, the project stays in the list and says so, and its threads aren't listed. They are kept: connect the drive or put the folder back, then restart Grove Bench or add the project again, and they are back as they were, open, unread or snoozed. Removing the project meanwhile deletes its threads that run in the project folder, with their conversations. Those with their own copy of the project stay out of sight, and come back if you add the project again from the same place.

If git doesn't answer for a project when Grove Bench starts, its threads are listed as they were last time, and a message says so.

### When a project was deleted and cloned again

A new clone doesn't know the copies (worktrees) your threads worked in, so those threads can't go on and leave the list. Their files aren't deleted straight away: a notice names the threads, and **Open folder** shows the files, so you can copy out work you hadn't pushed. They are deleted a week after the notice was first shown. It comes back each time you start Grove Bench until you close it, and closing it doesn't delete the files any sooner.

A thread whose copy of the project was deleted outside Grove Bench leaves the list too. The same notice names it, with the branch its commits are on. There are no files left to show. When only a thread's copy of another project went to the trash, the notice says that, and the thread stays.

## Starting threads and adding projects

- **New thread**: the **New** button over the list (or `Ctrl+N`) starts a draft in the project picked in the tiles, or else the open thread's. The draft has a row at the top of the list until you send its first message or discard it, and **New** goes back to it. One with a message in it is still there after a restart, or when you remove its project: pick another project for it, then send it. Each project heading also has its own **+**, which starts a thread in that project
- **Add a project**: the **Add** tile, a row in the view menu, and the last row of a view grouped by project

## At the foot

- **N closed**: list the closed threads, by day. Open one to carry on with it, which goes back to your view; so does clicking the count again, or **Back**
- **N snoozed**, when any are: list the snoozed threads, soonest back first. Click it again, or **Back**, to go back to your view. In a narrow sidebar both counts are an icon and a number
- **Clean up old threads** (broom icon) — Review and remove closed threads inactive past a chosen cutoff. Removal deletes the worktree and the thread's conversation, which can't be brought back (branches are kept unless you opt in). Threads with uncommitted changes, commits on no branch, or commits in a submodule that aren't pushed, are flagged and left unselected, so nothing with unsaved work is removed unless you explicitly tick it. So are those where a file copied from the project, such as `.env`, isn't the same as the project's, whichever of the two changed. Other files git ignores are only named, as most threads have some. **Select all** says how many it leaves out for that reason. Threads marked To do show **to do**, pinned ones show **pinned**, and both are left out the same way, by **Select all** and **Select merged** too. If you tick one yourself, the confirmation says so. When the GitHub CLI is available, each row also shows the state of the pull request on its branch (open, draft, merged, closed or none), and **Select merged** ticks only the threads whose PR has been merged. Running threads are never listed. To get space back and keep the threads, use **Disk space**, linked at its foot (see [Settings](settings.md))
- **Settings** (gear icon, or `Ctrl+,`): open application settings
- **Fold** (panel icon): fold the sidebar down to its rail

You can also access **Help** (? icon) from the title bar, next to the window controls in the top right.
