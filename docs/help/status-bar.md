# Agent, Branch & Context

The foot of the message box shows live information about the open thread, as a row of small buttons beside **Attach** and **Send**. From the left: **Agent settings**, **Activity** and **Context**. Each opens a popup with the details. `Esc` or clicking outside closes a popup and puts the focus back on its button.

The thread's MCP servers and skills are in its **⋯** menu, at the top right of the thread. When a server isn't connected, the thread's header says so with an **MCP** button of its own.

In a narrow window the buttons shrink rather than disappear. The model name is cut shorter (hover for it in full), **Activity** keeps only its square, and **Context** keeps only its percentage. The list of keyboard shortcuts is under Keyboard Shortcuts in Help (`F1`).

## Agent Settings

A single **Agent settings** control, on one line: the model and the mode, then any control that is off its default, for example `Opus 5.5 · Ask · Low · Fast`. A long model name is cut short; hovering shows it in full, with the agent's name. Click it to open a popup with a line per setting, each saying what it's on: **Model**, then each control the provider declares for that model (Mode, Effort, Thinking, Speed), then **Agent** and **Plan usage**. For an agent Grove Bench asks about a project's own settings, **Ask again** under **Agent** lets you change your answer (see **Project Settings** in [The thread](thread-tab.md)). The models are listed already. Click another line to unfold it, which folds the one before; a setting with two or three short choices has them on its line. Each mode says under it what it lets the agent do. A change applies immediately and the popup stays open.

Picking another agent asks how to switch. **Switch and send the transcript** hands this thread to it: it starts its own session in the same worktree, and with your next message that isn't a slash command it gets a transcript of the thread so far (your messages with the text files attached to them, the replies and the list of files changed, without tool output), which goes to that agent's provider. Images and other files you attached are listed with the paths of their saved copies, so the agent can read them too. If that turn fails or is stopped before the agent has kept it, the message after carries it again. If the agent turns that message down twice (its model may not take one that long), the thread says so and goes on without the transcript: to send it again, switch to another agent and back. The transcript is sized to the new model's context window. When the thread is too long for it, the newest messages are sent, a very long one is cut (the text files attached to it first), and the agent can look up the rest with its `thread_read` tool, which runs without asking you. **Switch without it** does the same with no transcript, so the new agent starts knowing nothing but your files. Either way the turn that is running stops, and so do the agent's background agents and commands, which the thread lists. Messages queued behind that turn wait for **Resume**. The thread, the files and the checkpoints stay, the thread marks where the switch happened, the model, mode and controls change to the new agent's (the mode is kept when it offers it), and memory notes and other background work on the new agent only read what came after the switch. Only an automatic branch name can come from an earlier message: one the transcript covered, or the agent had itself. The same goes for jobs you gave to a [model API](settings.md#model-api).

Switching back to an agent the thread had before carries on in that agent's own session, on the model it was using, so it still remembers its part. The transcript then holds only what was said since, and what an earlier transcript held if the agent never got that one. If you kept earlier messages from it the last time (**Switch without it**), they stay kept, also when it starts afresh, which it does when its session is gone or when you rewound the thread past something it had seen.

**New thread instead** starts a draft with that agent in the same project and leaves this one as it is. In a draft (see [Getting started](getting-started.md#starting-a-thread)) every line can still change, the agent included.

### Usage

The **Plan usage** line shows the limit you're nearest to. Click it for all of them: one bar per rate-limit window (for example 5-hour and Weekly, plus per-model weekly windows when your plan has them) with the percentage used and when it resets. Like the context meter, each bar is a row of pixel blocks, here 5% each, in the same colours. It refreshes when you open the popup and after each turn, and live rate-limit headers keep it current in between. Usage is per sign-in, so every thread on the same account shows the same numbers. API-key and third-party sign-ins have no plan limits, and the popup says so instead.

### Mode

The operating mode controls how much the agent may do without asking:

| Mode | Color | Description |
|------|-------|-------------|
| **Ask** | Blue | Default mode: the agent checks with you before each edit or command. Reading files and read-only commands run without asking |
| **Plan** | Yellow | Planning mode — the agent explores and plans but doesn't edit files |
| **Edit** | Purple | Accept-edits mode — file edits inside the worktree are applied without asking; commands still prompt, ones that change files (`rm`, `cp`, `mkdir`) included |
| **Auto** | Cyan | Claude Code's native auto mode — a classifier model reviews each action instead of you. Read-only actions and in-worktree edits are approved; risky or out-of-scope actions (force push, `curl \| bash`, secrets, mass deletion) are blocked and shown as a status line rather than prompted. Not offered on models that don't support it (Haiku) |
| **Read-safe** | Green | Grove's own mode — edits and recognised read-only commands (file reads, `git status`, `git log`, `ls`, `grep`, …) run without asking. Anything that writes, reaches outside the worktree, touches the network, isn't on the allowlist, or holds something the shell would fill in or run (`$HOME`, `<(...)`) still prompts. With Claude Agent, an OS sandbox also keeps what commands write inside the worktree, but only where one can start: on Windows, once it has been set up. Without it, commands the check lets through run unconfined, so treat the check as a convenience, not protection. When you switch a running thread to Read-safe, the sandbox waits for the agent's next start |

Pick a mode in the Agent settings popup, or press `Alt+M` to cycle through them. The first four are Claude Code's own modes. Read-safe is Grove Bench's, so it sits under a line headed "Grove Bench" in the mode list and in Settings. With Claude Agent you can also type `/plan` for Plan and `/code` for Ask. They switch the mode at once, also while the agent works, and aren't sent to it. If a switch fails, the thread says so and stays in the mode it was in, and `Alt+M` skips that mode until you change the model or the agent starts again. Picking it from the list tries it again.

A thread keeps its mode when you close it, restart Grove Bench or hand it to another agent. Auto is the exception: the thread only comes back in Auto if that is also the agent's default mode in Settings, otherwise it comes back in that default. A mode the thread's agent or model doesn't have becomes Ask.

Agents other than Claude Code (Gemini CLI, GitHub Copilot CLI, OpenCode, Kiro CLI, Antigravity CLI and agents you add) get Ask, Edit and Read-safe. They have no OS sandbox, so in Read-safe the read-only check is the only thing between the agent and your files. Their own modes show as a second column, named by the agent (for example Gemini CLI's **Agent mode**). A mode that runs tools without asking, such as Gemini CLI's **YOLO**, shows in red. When the agent changes its own mode, for example leaving Plan by itself, the badge follows.

Some file edits still ask in Edit and Read-safe, as the file could make something run later: anything in a `.git` folder, and agents' own settings (`.claude`, `.mcp.json`, `.gemini`, `opencode.json`, `.opencode`, `.kiro`, `.agents` apart from its skills, `.vscode`, and Copilot's in `.github`). So does an edit through a link that leads out of the worktree. Claude Agent also asks about shell startup files and a few others.

With Claude Agent, the worktree here includes the other folders it may work in: ones your Claude settings add (`additionalDirectories`), and the worktree a subagent works in or Claude makes for itself. An edit anywhere else asks, in Read-safe too.

A Claude subagent whose own file sets a permission mode (`permissionMode`) follows that mode while the thread is in Ask, Edit or Read-safe. One with `acceptEdits` edits files and runs `rm`, `cp` and `mkdir` in the worktree without asking.

If your Claude settings or the project's have an `ask` rule or a hook that asks, you are asked in Edit and Read-safe too.

Read-safe and Auto differ in who decides: Read-safe uses a fixed allowlist inside Grove and asks you about everything else. Auto hands the decision to Claude's classifier and rarely prompts, so the agent can run tests, commit and so on without you, at the cost of a model making the call.

The Mode, Effort, Thinking and Speed columns are declared by the agent provider for the model you have selected, so the options you see are exactly the ones that provider and model support. Switching models can add or remove a column (for example, Fast speed is only offered on models that support it) and resets any choice the new model does not offer to its default.

## Activity

One word says what the agent is doing. While it's ready there is only a small square, which still opens the popup:

| Word | Meaning |
|------|---------|
| **Ready** | Waiting for your next message |
| **Thinking** (purple), **Writing**, or a tool's name (yellow) | The agent is working on it; a blue square pulses beside the word |
| **Needs you** (amber) | A permission prompt, a question or an MCP form is waiting for your answer in the thread. It shows over whatever the agent was doing |
| **Subagent** | Only a subagent's tools are still running, so the agent itself may be idle |
| **Background** | A background task is still running |
| **Compacting** | Project memory is being compacted |
| **Rate limited** (red) | Requests are being throttled |
| **Error** (red) | The last turn ended with an error. Send a message to carry on |

The button keeps one width whatever the word, so the bar doesn't shift. A rate-limit warning puts a small amber mark on its corner.

Click it for the details: what the agent is doing (with a running tool's command and how long it has taken), the rate limit and when it resets, the tools still running, the background tasks, and then the thread's **Tasks**, **Files** and **Last turn**. Under **Needs you**, **Show** goes back to the thread. A subagent's tools show which subagent they run in (**in Explore**); click one to open that subagent's thread.

### Tasks and Files

At the foot of the popup, two rows show what the thread holds besides its messages. Each shows only once there is something in it. Click **Tasks** to see the list in the popup; **‹ Activity** goes back.

**Tasks** is the agent's to-do list, for example `2 of 5 done` (cancelled tasks don't count). Done tasks are ticked and struck through, and the one in progress is in bold. **Show in thread** goes to the message that last changed the list. The list comes from Claude Code's to-do and task tools, the plan an ACP agent sends, and OpenCode's to-do tool. It is always the latest one, so a list from an earlier turn stays until the agent changes it.

**Files** counts the files that came into the thread. Click it to open them in the [Files tab](thread-tab.md#the-files-tab).

A subagent's own to-do list and screenshots stay in its thread.

### Last turn

The **Last turn** row says how long the last turn took. With an API key sign-in it also shows what the turn cost, estimated at list price (hover for the exact figure), with the thread's and today's totals and the tokens used. On a plan such as Pro or Max the cost is left out, because turns count toward the plan's limits rather than a bill; **Usage** in Agent settings shows how much of the plan you've used. The row shows once the thread's first turn has ended.

Two links under it are always there. **All usage** opens cost, tokens and time across every thread and model (see **The harvest** in [Settings](settings.md#the-harvest-usage)). **Limits & alerts** opens the settings for spending alerts.

## What next?

Once the agent has finished, a row above the message box offers what usually comes next: **Look at N changed files**, linked projects' included, which opens Changes beside the thread on a project that has some, and the branch's next step, such as **Create a pull request…**, which opens the Branch tab below. It goes while the agent works or waits for you.

## Branch

The **Branch** button at the top of the thread shows how far its branch has got on its way to merged, by the icon's shape:

| Icon | Meaning |
|------|---------|
| Branch | No pull request yet |
| Pull request | A PR is open |
| Pull request, dashed | A draft PR |
| Merge | The PR was merged |
| Pull request with an X | The PR was closed without merging |

Its colour says what matters most right now:

| Colour | Meaning |
|--------|---------|
| Red | The push or a check failed |
| Amber | Waiting on you, such as changes requested |
| Blue pulsing | Checks running |
| Green | Every step before the merge is done, on a PR that isn't a draft |
| Purple | Merged |
| Grey | The PR was closed without merging |
| Plain | A step is still to come, such as a push or a review |

A small green square on the button means the Branch tab has something for you to do now: commits to push, a PR to open, a failed push or check, commits to pull before a merge, changes requested, conflicts or a branch behind its base, or a PR that GitHub says is ready to merge (unless auto-merge will merge it). The icon pulses while there is PR activity you haven't looked at, and dims when the last fetch from GitHub failed, so it may be out of date. If a merge or rebase stopped part way, its word (for example **rebasing 1/2**) shows in amber beside the icon. Hovering the button says all of it in words, with the branch's name. In a thread that works in [more than one project](#linked-projects), it speaks for all of them. The thread's row in the sidebar has the same icon.

### The Branch tab

Click the **Branch** button, or press `Alt+6`, to open the Branch tab beside the thread. It's where you switch and push the branch, open a pull request, answer its reviews and follow it to merged. Click again to close it.

At the top is the branch. Click it to [change branch](#switching-branch). Beside it is what there is to push and pull.

Under it is the branch's pull request, once there is one: its number, title and state, with **⋯** for its other actions and ↗ to open it on GitHub. Then the branch it merges into, and how the review stands: who reviewed and how, and whom a review is asked of. When a reviewer has asked for changes, that is the next step even in a project whose rules don't require a review; you can still merge from beside it. A pull request from another branch than the one checked out says which. One from somebody else's fork, whose branch happens to have the same name as yours, is left out. It counts only when your branch is pushed to that fork, or was checked out from it. A line about merging shows only when GitHub says something the next step doesn't: conflicts with the base branch, behind it, or auto-merge on.

In a thread that works in more than one project, the **Project** switch over all of this picks whose branch the tab is about. See [Linked projects](#linked-projects).

At the foot, always in view, is the one thing to do now, and why, with the tab's one main button: **Push N commits**, **Create PR with agent** (or **Create PR manually…**), **Fix with agent**, **Send comments to agent**, **Retry push**, or one of the PR actions below. When GitHub has commits your branch doesn't as well as the other way round, git would refuse a push, so it says so in an amber box, with **Sort it out with agent** instead. The agent merges GitHub's commits in and pushes, or moves your branch to GitHub's copy when its commits were rewritten there, and asks you first if it would take a force push. When there's nothing to push and the pull request is ready, but GitHub has commits your branch doesn't (a teammate's, say), it offers **Pull with agent** so you can look at them before the merge. Without the GitHub CLI (`gh`), the tab says it needs it.

What you send the agent from here works like a message of your own: if it's busy, the turn waits in the queue at the end of the thread, where you can edit it or take it out. The button says **Queued** while it waits, then **The agent is on it**. It's greyed out only when the agent isn't running.

#### Publishing a project to GitHub

A project with no remote, such as one made with **New project**, has nowhere to push to. The foot then has **Publish to GitHub…**, which is in the [command palette](keyboard-shortcuts.md#command-palette) too. Pick who owns the repository (you, or an organization that lets you make one), its name, and whether it's **Private** (the default) or **Public**. Grove Bench makes the repository with your `gh` sign-in, adds it to the project as `origin` and pushes the base branch: the one set for the project, or its default. If it can't tell which that is, it asks you to set the base branch in **Settings > Projects** first. The dialog closes once the repository is made, and the push goes on in the tab. Commits on that branch go with their whole history, so before you make it public, check that none holds a password or key. Files you haven't committed and your threads' branches stay on this computer. Push those, or open their pull requests, as usual.

If the repository was made but the push failed, git's reason shows at the foot, with **Push base branch** to try again. If the repository was made but couldn't be added to the project, publish again with the same name and it's used. The same button shows for an `origin` you added yourself that nothing was pushed to yet. The base branch goes first because GitHub may take the first branch it gets as the default one, and a pull request needs it there to merge into. For another git host, add its address as `origin` in a terminal. There the tab pushes the branch, but has no pull requests: those are for GitHub, and for GitHub Enterprise once `gh auth login` has signed in to its host. Grove Bench only pushes to `origin`: if the project's remote has another name, a push says so, with the command that renames it.

#### Pull request actions

The PR actions run on GitHub with your `gh` sign-in, in the PR's own repository, and the tab only offers what GitHub says your account may do there. Where it can't offer the next step, it has **Open on GitHub** instead.

- **Ready to merge**: **Squash and merge**, **Merge** or **Rebase and merge**. The arrow beside it picks the method, greying out any the repository has turned off, and Grove Bench remembers your choice for the project. It asks before it merges, with **Delete the branch after merging**, which deletes it on GitHub; the thread keeps its own copy. That's ticked and locked when the repository deletes merged branches itself, and greyed when another open PR is based on the branch. It merges only the commit it showed: if anyone pushes meanwhile, GitHub refuses and nothing is merged, and if new commits show up while it's asking, it closes the question so you can look at them first. It also says what your branch has that the merge leaves out (files not committed, commits not pushed), read again as it asks, so the button waits a moment for that and it says so if it couldn't be read. It says whether the pull request has commits the thread doesn't.
- **Merge as it is…**: beside a step that comes first (a push or a pull, failed checks, changes requested), when GitHub would merge the pull request all the same. It asks in the same way, and says what it passes over.
- **A base branch with a merge queue**: **Add to merge queue** instead. The queue merges it when its turn comes, its own way, so there's no method to pick and no branch to delete yet.
- **Waiting on checks, a review or a rule**: **Turn on auto-merge**, which merges it once nothing stops it, with the method the arrow picks (with a merge queue, **Add to the queue when ready**). Once it's on, **Turn off**. If your account may bypass the base branch's rules (an admin, or on a ruleset's bypass list), **Merge anyway…** merges it now, skipping a merge queue too. It asks first, in red, listing what it skips, and GitHub records the bypass.
  When GitHub says the pull request is blocked and nothing it lists is why, the step reads **Blocked** and the **Branch** button isn't green. It can be a required check that hasn't started, or a conversation nobody resolved, which you can do under **Comments**. The pull request on GitHub says which.
- **Behind the base branch**: **Update branch** brings in the base's latest commits on GitHub, by a merge (the default) or, from the arrow, a rebase. Then the thread's own copy is brought up to date too, once GitHub has finished. It's left as it was, and the tab says why, if an agent is working in it, it's on another branch, or it doesn't match what GitHub had (commits not pushed or not pulled), so nothing in it is lost.
- **Conflicts with the base branch**: **Resolve with agent** has it merge the base branch in, resolve the conflicts and push. If it can't tell which side is right, it asks you.
- **Merged**: if the branch has commits from since the merge, pushed or not, the step is a new pull request for them: **More work since #N merged**. When where the merge left off was never fetched, the tab says it can't tell. Otherwise **Done** marks the thread as done. **Delete branch** is there if the branch is still on GitHub, and **Delete thread…** asks first, and says if anything isn't saved. A branch is only deleted while it's still the commit that was merged, no open PR comes from it or is based on it, and it isn't in a fork; otherwise it's kept and the tab says why.
- **⋯** has the rest: **Mark as draft**, **Turn on auto-merge** or **Turn off auto-merge**, **Update branch**, **Close PR** (without merging; you can reopen it), **Reopen PR** and **Delete branch on GitHub**. The tab says how each went.

If GitHub refuses an action, the tab says why. You can close it while an action runs: if it fails, Grove Bench tells you.

Between them are the checks and the comments. A dot says how each check stands:

| Dot | Meaning |
|-----|---------|
| Green | Done |
| Hollow and bright | The step to take now |
| Blue pulsing | Running, such as checks |
| Red | Failed, such as a check |
| Amber | Waiting on you, such as changes requested |
| Purple | Merged |
| Grey | The PR was closed without merging |
| Hollow and faint | Not reached yet, or a skipped check |

- **Checks**: every check by name, with how long it ran: the failed ones first, then the running ones, then the ones that passed, and the skipped ones (behind **Show the N that passed** when there are more than five). Skipped checks are counted apart, as they never ran. **new** means they failed since you last looked. A failed check stays until it's rerun, or the workflow has run again after it, even if another run has a check of the same name that passed. When GitHub says a check hasn't passed and none of those listed is the one, the next step is **Open on GitHub**, to see them all there.
  - **Log**, on each GitHub Actions job that failed, shows the end of the job's log in the Focus panel, scrolled to the last error. It works as soon as that job has finished, even while the rest of the run goes on.
  - **Rerun failed jobs** asks GitHub to run them again, and the jobs that need them. It waits until every job in the run has finished, as GitHub only reruns a finished run, then reads **Rerun requested** until the checks show it going.
  - Failing checks from other CI services are listed by name. Their logs are with the service that ran them: ↗ at the top gets you to the PR.
  - **Fix automatically when checks fail** sends the fix turn by itself. Ticked while checks are already failing, it sends one straight away. If the agent is busy (or at a usage limit) when they fail, the turn waits and goes out once the thread has been free for a few seconds, as long as CI is still failing on the same commit. While the window is minimized, that can take a few minutes. Pressing **Stop** drops a waiting turn. After 2 tries without CI going green, it asks for you: untick and tick it again for 2 more.
- **Comments**: the review comments on lines of code with their replies, what reviewers wrote with their review, and comments on the pull request as a whole, newest first. On a very long pull request (over 100 of one kind) it has the first and the newest, and says so if some in between are left out. **2 new** counts those since you last looked.
  - A comment on code shows the lines it's about. The file's name opens it in the Changes tab, with **Back to the PR** to return. ↗ opens the comment on GitHub.
  - **Reply** answers a comment on code, and **Resolve** marks it resolved for everyone. Both happen on GitHub, as you, and show only where your account may do it. `Ctrl+Enter` posts a reply. One you haven't posted is kept while you look at other tabs or threads, until you close Grove Bench. Resolved comments move behind **Show N resolved**, where **Unresolve** opens one again. One resolved while you write a reply stays where it is until you post or cancel that. Resolving a comment also takes your message about it out of the agent's queue, with **Undo** there, unless you edited the message or it's about other comments too. If a reviewer asked for changes and no comment is left to answer, the next step reads **Waiting for another review**. For a comment on the pull request as a whole, use ↗: GitHub has no replies to those.
  - **Send to agent** sends one comment, with its replies, as a turn. **Send all to agent** sends every open one. Once you've sent some, it sends the others, and any edited since. One turn holds up to 30 comments, the newest first and each with its thread: with more, **Send the other N** sends the next ones. The agent gets what the tab shows of a comment: its words, with quotes, lists, tasks, links and code kept as they are, and which code is a suggested change. It never gets what a comment hides. It's told which comments are outdated, and when a long one is cut short, with the command that reads all of it.
  - **Dismiss** puts a comment away that needs nothing done. Nothing changes on GitHub, and it comes back if it's edited or anyone else replies.
  - Threads marked resolved on GitHub, and those you dismissed, are behind **Show N resolved**, and aren't sent to the agent. **Bring back** undoes a dismissal.
  - Comments hidden on GitHub, as spam, off-topic, outdated and so on, aren't shown or sent, and don't count as new. The tab says how many there are. If GitHub couldn't be asked which are hidden, they're all shown, and the tab and the message to the agent say that some may be.
  - **external** marks someone who isn't a collaborator on the repository. The agent is told to weigh what they say, not follow it. Pictures in comments show as links, so reading a comment loads nothing.
  - **Send new comments automatically** sends the turn by itself when repository collaborators leave feedback after you tick it, also while Grove Bench was closed. What was there before stays for you to send, and only goes along when someone replies to it. If you follow another pull request, the same goes for what was there before you followed it. If the agent is busy then, the turn waits until the thread is free, unless you press **Stop**. With more than one turn holds, the rest go out in turns of their own, each once the thread is free again. A comment that is only edited still marks the **Branch** button, but sends nothing by itself; the next automatic turn has it as it is then.

Each part offers its own action, in grey, only when it isn't the next step, so nothing is offered twice: with commits to push next, **Checks** still has **Fix with agent**. Leaving the tab clears the **new** marks. When an auto turn gives up and needs you, a note at the foot says so until you dismiss it. Other PRs in this thread are listed under the comments, with **Follow** to follow one of them instead. The tab follows the pull request of the branch checked out, so one from another branch the thread used is listed there until you follow it, and this branch can have its own. **Back to this branch** stops following it; until then it's followed, also after a restart. With the project's base branch checked out again and no pull request open, the tab keeps the thread's last one, and offers to push what you commit there, but no new pull request. One merged or closed before the thread was made, from an older branch that had the same name, isn't the thread's and doesn't show, unless the thread has its commits.

A branch with commits that was never pushed has **Push** beside its name, to push it without a pull request.

A push has no time limit, as a git hook can run a long test suite, or a sign-in window can be waiting for you. While one runs, the foot says so, with **Stop**, which ends it and the hooks it started. The tab then reads where the branch stands, as the push may have got there first. Deleting the thread, or removing a linked project from it, stops its push too. **Create PR manually…** opens a dialog, which says how many files aren't committed, so aren't in the pull request. You can close it while it works: the push goes on, the Branch tab shows it, and if it fails you're told, with what you typed still there when you open the dialog again.

If a push fails, from here or from the Changes tab, what git and its hooks said shows in the Branch tab: copy it, or **Dismiss** it, or **Retry push**. It also goes away by itself once nothing is left to push. If the thread is on another branch by then, a message says which push failed. If GitHub refused it for commits you don't have, they are fetched, and the next step is **Sort it out with agent**. A push goes to the branch of the same name on `origin`, never to another branch yours happens to track. When the pull request's branch is in a fork that isn't your `origin`, the tab says which, as commits have to be pushed there from the terminal or by the agent. While no branch is checked out (an older commit is, say), or a rebase is unfinished, nothing is pushed and the error says why. A merge or rebase stopped part way has a line that opens the Changes tab, where you finish or abort it.

### Switching branch

Click the branch at the top of the Branch tab. Type to filter local and remote branches, then click one or press `Enter`. If the name you type doesn't exist yet, **Create branch** makes it from the current commit and switches to it.

- A branch that only exists on the remote gets a local branch that tracks it.
- Switching is refused while the checkout has uncommitted changes to files git tracks, so commit or stash them first. Untracked files stay where they are, and stop a switch only when the other branch has a file of the same name. Creating a new branch is still allowed: no files change, so your uncommitted work comes along.
- While a merge, rebase, cherry-pick or revert is unfinished you can't switch, or create a branch. Finish or abort it in the Changes tab first.
- A branch can only be checked out in one place. A branch in use by another worktree (your project folder included) can't be picked.
- The branch can't be clicked while the agent is working, a background agent included. Switch once it's done.
- Threads that share a checkout move together. For a direct thread that checkout is your project folder, so your editor sees the switch too.
- Closing a thread with "Also delete the branch" never deletes the project's default branch, even if the thread switched onto it.

### Linked projects

One thread can work in more than one of your projects: pick them with **Also works in** on a new thread, add one part way through, or let the agent ask for one. Each gets its own copy (a worktree) for the thread.

The project's name beside the thread's title is where they live. With a second one, it reads **api + web**, then **api + web +1** and so on. Click it to see each project with what is left to do there: files not committed, what there is to push and pull, and its pull request. The branch shows too when it isn't the thread's own branch name.

- **Changes** and **Branch** open that project in the tab. Both tabs have a **Project** switch at the top as well, and they stay on the same project.
- In the Branch tab a linked project works as the thread's own does: push, open a pull request, read its checks and comments, and merge. **Fix with agent** and the others go to this thread's agent, which is told which project it is about. Two things stay with the thread's own project: switching branch, and marking the thread as done after a merge.
- **Add a project…** has the thread work in another project from now on. It's also in the thread's menu in the sidebar. The thread's branch name is used there too: an existing branch of that name is continued if nothing has it checked out, otherwise it's made from the base branch set for that project in **Settings**, else its default branch. Setting it up can take a few minutes: you can close the dialog meanwhile, and are told if something goes wrong. Closing the thread cuts the setup short: it still works in the project, and says what that worktree may lack. Where a thread can't have one added, the row is grey and hovering it says why.
- **⋯** has **Open folder**, and **Remove from this thread…** for a linked project. Removing deletes the thread's copy of that project, and its branch too if you tick that and the thread made it. A message says so if the branch was kept. It warns first about uncommitted changes, commits on no branch and unpushed submodule commits there and, with the branch, about commits not on the default branch yet, and names the files git ignores that go too. If the copy is on a drive that isn't connected, connect it first. If the project's own folder is gone, nothing there can be checked: removing it then puts the copy's files in the trash, and a notice says where they are and when they are deleted.

Adding and removing restart the agent on the same thread so it takes the change, so both wait until the agent finishes, its background subagents included, and background commands it left running may stop. The agent is told about the change with your next message. The thread has to be open: a closed thread can't be told.

#### When the agent needs another project

An agent whose work reaches into another project doesn't need you to add it first. It can be any git repository on your PC, one of your projects in Grove Bench or not. Before the agent changes a file there, Grove Bench asks whether the thread may work in it, with the agent's reason or the file it is about to edit. For one that isn't in Grove Bench the question gives its folder too, and says that setting up the copy can run the repository's own code:

- **Add it to this thread**: the project is linked as above, without ending the turn, and the agent makes its changes in the thread's copy. An edit it was about to make in the project's own folder doesn't run there: the agent is given the same file in the copy
- **Not in this thread**: its edits to files there are refused for the rest of the thread. You can still add the project yourself (one that isn't in Grove Bench has to be added there first)

You're asked once for each project in a thread, in every mode, and only about changing files: reading another project never asks. Once a project is linked, edits in any other copy of it, such as its own folder or a second worktree you made, are refused, and the agent is pointed to the thread's copy. If nobody answers within 30 minutes, the edit doesn't run and a later turn can ask again. An edit in a folder that one of your own allow rules names, such as `edit(D:/notes/**)`, isn't asked about, and nor are folders in **Additional working directories**. A rule for a kind of file, such as `edit(*.md)`, doesn't count. These aren't asked about for edits either, and go by the thread's permission mode as before:

- A project that holds your home folder or the thread's own copy, as other programs keep their files there
- Another thread's copy of a project
- A repository in Windows' temporary folder, unless it's one of your projects, and a scratch worktree of any project there, such as one the agent made to try something
- A repository with no commits yet, such as one the agent has just started: it can't have a copy
- A repository on a network path (`\\server\share`), unless it's one of your projects

A submodule counts as part of the project it's in, unless you added it to Grove Bench itself.

A thread that works in the project folder (**Project folder** on the draft), or in another thread's worktree, can't have projects added, so it isn't asked either: its edits in other projects go by its permission mode.

It works with every agent, with two limits. An agent other than Claude Agent restarts once its turn ends to take the new folder, and an edit it makes without asking Grove Bench for permission isn't seen, so it can still land in the project's own folder. And for every agent, shell commands aren't checked, though the agent is told not to change other projects with them.

What is left to do is read when the thread is shown, then every minute, after each turn and when the window comes back into focus. If a copy's folder is gone, the list says so, and Grove Bench drops it the next time it starts, if the project's own folder is there and the copy wasn't on a drive that isn't connected.

## Speed

On models that support it, a **Speed** line switches between **Standard** and **Fast** output. Fast keeps the same model but returns responses more quickly.

## Effort

An **Effort** control sets how much the agent reasons before it acts. Higher effort means more thorough work, but it takes longer and uses your plan limits faster. Pick a level in the Agent settings popup, or press `Alt+E` to cycle through the levels the current model offers:

| Level | Meaning |
|-------|---------|
| **Low** | Fastest and cheapest; brief reasoning |
| **Medium** | Balanced speed and depth |
| **High** | Deep reasoning |
| **Extra** | Deeper than High; suits long coding and agentic work |
| **Max** | Uncapped reasoning; slow and token-hungry, for the hardest tasks |

Each model starts on its own default: **Medium** for Opus 5.6, Opus 5.5, Sonnet 5.6 and Haiku 5.5, **Extra** for Opus 4.7, and **High** for the others. Opus 4.6 and Sonnet 4.6 don't offer Extra. Haiku 4.5 has no effort setting.

Other agents list their own levels, which can depend on the model (OpenCode offers Low, High and Max on DeepSeek V4.1 Flash). `Alt+E` cycles those too.

## Thinking

On most models a **Thinking** control switches extended thinking **On** (the model decides when and how much to think, and Effort sets how much) or **Off**. Pick it in the Agent settings popup, or press `Alt+T` to toggle it.

- Opus 5.5 and 5.6, Sonnet 5.5 and 5.6, and Fable 5 always think, so they show no Thinking control. Use a lower Effort to make them faster.
- Haiku 4.5 has no Effort setting, so its Thinking control keeps fixed levels: **Off**, **Low**, **Medium**, and **High**.

While the agent reasons, **Activity** shows **Thinking** in purple next to the blue working square.

## MCP servers and skills

The thread's **⋯** menu (top right) has a row for each, with how many MCP servers are connected and how many skills are on. An **MCP 1/2** button shows in the thread's header only when something is wrong: amber when some servers are down but others are still connected, and red when none are connected. Click it to sign in or reconnect.

## MCP Servers

The **MCP servers** row opens the MCP drawer, where you manage the servers without restarting the thread. The counts refresh when each turn ends. Press `Esc`, click the close button or click outside it to close it. If you close it during a browser sign-in, the sign-in carries on, and opening the drawer again shows how it went. Switching to another thread closes the drawer. The drawer only offers the controls the thread's agent supports:

- Each server shows where it comes from (for example user, project, plugin or claude.ai), its status and its tool count
- Click the tool count to list the server's tools. Tools the server marks as destructive or read-only are tagged
- An estimate of how much of the context window the server's tool definitions use, so you can see which servers are worth disconnecting. "loaded on demand" means the agent only loads the tools when it searches for them
- A failed server shows its error, with a button to copy it
- **Reconnect** restarts a connection. **Sign in** starts the browser sign-in for a server that needs it
- Threads on the same agent share its sign-ins. Once a server connects after you sign in or reconnect it, your other open threads on that agent reconnect it too, in the background. A thread in the middle of a turn waits for the turn to end
- **Refresh** reconnects every server that needs a sign-in or failed, in this thread and your other open threads on the same agent, then checks each server's status. Servers that are already connected are left alone, and so is one whose browser sign-in is still under way (for up to 3 minutes)
- **Disconnect** turns a server off, and **Connect** turns it back on. How long a disconnect lasts depends on the agent: hover the button to see. With Claude Agent it applies to the whole project, not just this thread, so new threads in the project also start without it

New servers are added from Settings → MCP servers (Tool shed).

Each server in the drawer shows a status dot:

| Color | Meaning |
|-------|---------|
| Green | Connected |
| Blue pulsing | Connecting |
| Amber | Needs authentication |
| Gray | Disabled (disconnected) |
| Red | Failed |

## Skills

The **Skills** row says how many skills the thread's agent can use and how many are on. Click it to open the Skills drawer on the right. **This thread** lists them, each with **Run** (a new thread that uses it now) and **Schedule**, and the rest in its **⋯** menu (or right-click the skill): **Edit SKILL.md**, **Open folder** (shows the skill's `SKILL.md` in Explorer), **Who can use it…** (below) and, for Claude Agent, **Disable**. A turned-off skill keeps **Enable** in view. **Scheduled** lists every project's schedules. The clock on a project's header in the sidebar opens Scheduled too, and **Skills** at the foot of the sidebar opens it too. The drawer keeps the keyboard inside it until you close it with `Esc` or **×**. To start a thread with a skill and your own instructions, type `/` in a new thread's message box or use **Skills** at its foot (see [Starting a Thread](getting-started.md#starting-a-thread)).

**This thread** puts skills in sections by where they live: **Project** (in the project, for anyone working on it), **Personal** (in your user folder, for all your projects) and **Plugin and built-in** (reported by the running agent, with no file to edit). Click a section's heading to fold it. The search box above them finds skills by name or description in every section, folded or not; `Esc` clears it before closing the drawer.

### Scheduled skills

**Scheduled** starts a thread that uses a skill every few hours, or each day at a time you set. Schedules run while Grove Bench is open, in the tray included, and each run starts a thread, which uses your plan or tokens like any other. **Mode** names the one its threads start in by default, the project's own (**Project Settings**) if it has one. A run doesn't start, and its schedule's card says why:

- when its time passed more than 15 minutes ago, as Grove Bench was closed or the computer was asleep. Only the latest time counts: runs missed before it aren't caught up
- while as many of its threads as you set are still open, or three of its threads that failed are. Close or delete them and it goes on
- when its thread wouldn't have the skill. A thread on a new branch starts from the base branch, so a skill you haven't committed and merged there isn't in it yet: merge it, or set **Runs in** to **Project folder**. Claude Code needs neither when the base branch has no skills at all, for example because `.claude/skills` is in `.gitignore`: it then reads the ones in your project folder. The form says so when you pick such a skill, and **Run** in **This thread** says it too

**Run now** on a schedule's card starts one straight away, whatever is open.

### Which agents, and which projects

Skills are folders with a `SKILL.md` file, a format every agent Grove Bench knows reads. Where a skill's folder is decides who has it:

| Folder | Agents | Projects |
|---|---|---|
| The project's `.claude/skills` | Claude Agent (every account), and Copilot and OpenCode | This one |
| The project's `.agents/skills` | Every agent | This one |
| `~/.claude/skills` | Your first Claude account, and OpenCode | All |
| Another Claude account's folder, such as `~/.claude-work/skills` | That account only | All |
| `~/.agents/skills` | Every agent | All |

Claude Agent doesn't read `.agents/skills`, so it finds a shared skill through a small link file in its own folder, with the same name and description, which tells it to read the shared one. Links are plain files, so they work in git for your whole team, with or without Grove Bench. In a Claude Agent thread Grove Bench keeps them up to date by itself each time the drawer opens: it adds missing ones (for a personal skill, in every Claude account's folder), updates ones whose skill's name or description changed, and removes ones to skills that were deleted. Only links Grove Bench made are touched, and a change to a project's shows in the Changes tab for you to commit.

Each skill's card says who can use it, such as **In .claude/skills · This project** or **All agents · All my projects**. To change it, choose **Who can use it…** in its menu and pick:

- **Agents**: **Claude's folder** keeps it in `.claude/skills` (a personal skill's choice is named after the thread's Claude account, and keeps it in that account's folder); **All agents** moves it to `.agents/skills` at the same level, leaving links. Only asked in a Claude Agent thread
- **Projects**: **All my projects** copies a project skill to your user folder: `~/.agents/skills` for all agents, or the Claude account's own folder for Claude alone. The project keeps its copy for your team. A personal skill is in all your projects already

A line under the choices says what **Apply** will do. When a personal and a project skill have the same name, Claude Agent uses the personal one, so a Claude Agent thread lists that one; other agents' threads list the project's. **Add skill** saves a new skill in `.agents/skills`, in the project or, for a personal one, in your home folder, with its links. Saving a project skill, or changing who can use one, changes files in the project, which show in the Changes tab. For Claude Agent you can also turn skills off and get suggestions from your past threads.

### Editing a skill

**Edit SKILL.md** opens the skill's `SKILL.md` in the drawer as plain text, frontmatter included, so settings the Add skill form doesn't have (such as `allowed-tools`) stay as they are. **Save** (`Ctrl+S`) writes it back, keeping the file's line endings. For a shared skill it edits the file in `.agents/skills` and updates its links. Save refuses if the file changed after you opened it (**Save over it** keeps your version, and **Reload** shows the new one, asking first as it drops yours) or if the text changes the skill's `name`, since schedules, links and turned-off skills go by it. **Open in editor** opens the file in VS Code, Cursor or your default app instead. Leaving the editor, switching tab or closing the drawer with unsaved changes asks first.

## Context

**Context N%** and a bar of pixel blocks show how much of the agent's context window has been used. Each block is 20% (5% in the popup), and the block the usage is partway through shows dimmed. In a narrower bar the word **Context** goes first, then the blocks, leaving the percentage. Context is what the agent can hold in mind at once: your messages, its replies, files it read and command output. Pick another model and it's measured against that model's window at once. After a rewind it starts empty until the agent next replies. Near the limit, Claude Code clears old tool output first, then summarises the thread, so details from early on can be lost ([How Claude Code works](https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up)).

| Usage | Color | Meaning |
|-------|-------|---------|
| 0–40% | Green | Plenty of room |
| 40–70% | Yellow | Getting full |
| 70–85% | Amber | Running low |
| 85–100% | Red | Nearly full: the agent may start summarising older context |

Every filled block takes the colour. Tokens served from the prompt cache take up room like any others, so they count toward the percentage; the popup lists how many were read from or written to the cache.

Click the bar for details and two actions:

- **Summarise to free space** (`/compact`): replaces the earlier messages with a summary, so the agent has room to keep going. It keeps the gist, not every detail. Shown only for agents that can do it (Claude Agent, or an agent that lists a `compact` command)
- **Start fresh…** (`/clear`): clears the thread and the agent's memory of it. It asks you to confirm first. Your files are not changed, and the thread keeps its model, mode and other agent settings.

With **Show grove characters** on (Settings → General (The grove)), a strip of pixel grove also runs along the top of the message box. It starts with a few small plants and fills in as the thread uses its context window: grass and saplings first, then bushes and trees, until it is a full grove at 100%. Its leaves change with the bar's colour: summer green while there is plenty of room, then late summer, autumn, and rust when the context is nearly full. They turn a plant at a time in the run-up to each change, so by the time the bar changes colour the whole grove has. After `/compact`, `/clear` or a rewind it thins out and turns green again. Each thread grows its own grove, with the plants in their own random places. In the open thread you can watch it happen: new plants sprout one after another and rise out of the ground (unless your system is set to reduce motion).

## Rate Limiting

If the agent nears the API rate limit, a small amber mark appears on the **Activity** button, and its popup says how much of the limit is used and when it resets. Once requests are throttled, the button says **Rate limited** in red.

## Background Tasks

When the agent runs background tasks (subagents or long commands), the **Activity** popup lists them with their status, and the button says **Background** while one runs after the turn ends:

| Color | Meaning |
|-------|---------|
| Blue pulsing | Task running |
| Green | Task completed |
| Red | Task failed |

The square button beside a running task stops it, and **×** dismisses a finished one. Click a subagent's name in the list to open its thread, the same panel its line in the thread opens.
