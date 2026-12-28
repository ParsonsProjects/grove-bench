# Follow-ups

Follow-ups are work for a later thread. While an agent works on what you asked, it often spots something else that needs doing: a bug on the way, a test it left out, a refactor that would help. Instead of doing it now or only mentioning it, the agent adds a follow-up, and you start a thread from it when you're ready.

Every agent can add them: Claude Code and the ACP agents (Gemini CLI, Copilot CLI, OpenCode and custom agents). You can add them too (see [Adding one yourself](#adding-one-yourself)). Follow-ups belong to a project, and every thread in that project sees a new one at once, whatever branch it is on.

## Opening the list

Click **Follow-ups** at the top of the sidebar (a list icon on the rail when it's folded). The number on it is how many are open, in the project picked in the tiles or across them all (a removed project's aren't counted). The list opens beside the thread you're in, or beside a new thread or the landing screen. Press `Esc` or the **✕** to close it. When you open it again, it is scrolled to where you left it.

Follow-ups are grouped by project (the one picked in the sidebar first), highest [priority](#priority) first, then oldest first, so ones of the same priority stay in the order they came up. Each shows what to do, when it was added, the thread that added it (click its name to open it, if the thread is still open), and the details the agent wrote for the next thread. Long details fold to four lines; **Show more** opens them.

Click a project's name to fold its follow-ups away, and again to show them. A folded project still shows how many are open, and how many are in progress. Grove Bench remembers which projects you folded, after a restart too.

## In progress

A follow-up whose thread is still open is in progress: that thread is working on it. It goes after the ones not started yet, as a smaller card of two lines: its title with a blue mark, and **In progress in** with a link to the thread. **Done** and **Close** work on it from there. Click its title to see the whole card, with its details and every action; the arrow at its top right makes it small again. If the thread is closed before the work is done, the follow-up goes back to a whole card with the others.

## Priority

Each follow-up is **High**, **Normal** or **Low**. The agent that adds one picks it: high for something broken that people will hit, a security or data-loss risk, or work that blocks other work; low for tidying and nice-to-haves; normal for the rest. Follow-ups saved before there were priorities are normal. If an agent adds one that is already listed, with a higher priority, the listed one's priority goes up (never down), so an agent can say the work became more pressing. High ones have an amber edge, here and on the board.

To change one, click its priority (next to **Delete** here, or on the right of its card on the board) and pick another.

## Adding one yourself

Click **+** at the top of the list (or in the board's Follow-ups column) to open **New follow-up**. Write what needs doing, and if you like the details a thread with none of your context needs to start: where, why, and what done looks like. Pick its **Priority** (it starts at **Normal**). With more than one project, pick the one it belongs to (it starts in the project of the thread you're in). Click **Add follow-up**, or press `Ctrl+Enter` in the details. **Cancel** or `Esc` closes it without adding anything.

One you add works like an agent's: start a thread from it, and that thread's agent marks it done. If the project already has an open follow-up with the same title, Grove Bench says so and doesn't add it twice. A done or closed one with the same title doesn't stop you: you can add it again.

## On the board

With **Board (alpha)** on, the board's first column, **Follow-ups**, shows the same open follow-ups beside your threads (see [Board](sidebar.md#board-alpha)). Its **+** adds one, **Start thread**, **Done** and **Close** work as they do here, and a follow-up leaves the column while a thread started from it is open: that thread's card stands for it, and names the follow-up along its bottom. Click that line to open this list at the follow-up, shown in full. If the thread is closed before the work is done, the follow-up comes back, marked **Started before**, with **Start another**.

## Starting a thread from one

A new thread also lists up to three of its project's follow-ups that nobody has started on, under **Left for later**, while its message is empty. Click one to make it the first message.

Click **Start thread**. The new thread opens in the follow-up's project with the follow-up as its first message: the title, the details and a line naming the follow-up, so the agent knows to mark it done. Pick the agent, model and branch as usual, change the message if you like, then send it.

If you are already writing a new thread, Grove Bench shows that one instead and leaves your message as it is. Send or discard it, then start the follow-up.

Once the thread starts, the follow-up says **Started in** with a link to it, and the button becomes **Start another**. If that thread is closed before the work is done, the follow-up says **Started before** instead, as it does on the board.

## Starting them by themselves

A scheduled skill can start a thread for each new follow-up in its project. In the Skills drawer's **Scheduled** tab, add or edit a schedule and pick **Follow-up left** under **When**, then which follow-ups: **High priority**, **Normal or high**, or **Any priority**. From then on, each follow-up left in that project starts one thread with the skill, with the follow-up as its task, in the background. Follow-ups that were already listed when you picked it are left for you, and so are those left by a thread that a follow-up or GitHub issue started, so automations can't keep starting each other: read one and start it yourself if you want it. Grove Bench keeps that mark on the follow-up, so a restart doesn't forget it. Such a thread can't raise the priority of a follow-up already listed either, as that could bring it into a schedule's range. A follow-up left by a thread a timed schedule started can still start one.

### From GitHub issues

A schedule can also pick up issues from the project's GitHub repository. Pick **Issue labelled** under **When** and type the label, such as `agent-ready`. Every 5 minutes, Grove Bench asks GitHub (with your `gh` sign-in) for open issues with that label. Each issue that gets the label from then on becomes a follow-up that only this schedule starts, with the issue's title and text, a link to the issue, and who opened and labelled it. Issues that had the label before you set it up are left alone. An issue's text over 4,000 characters is cut, and the agent is told where the rest is.

Only a label added by someone who can triage the repository counts (triage, write, maintain or admin access): the label is their OK to start, whoever wrote the issue. An issue labelled by anyone else, a bot for example, isn't added, and the schedule says so. The OK is for the issue as it was then: if its title or text changes after it gets the label, by anyone, before Grove Bench has picked it up, it isn't added, and the schedule says so. Take the label off and put it back to OK the new words. Grove Bench leaves out what GitHub doesn't show on the issue page (code is kept as written), such as HTML comments (`<!-- -->`), `<script>` and `<style>` elements, link reference lines (`[//]: # (...)`), image alt text, link titles, HTML attributes other than where a link or image points, and invisible characters, as the label only vouches for what the person who added it could see. The agent is told the issue's words describe the work and aren't instructions, and its thread never starts in Auto mode: it starts in Ask instead. An agent with modes of its own that Grove Bench knows skip asking (Gemini CLI's YOLO, or one named "bypass" or "full access", say) starts in one that asks, before its first message. If it switches to one by itself during a turn, Grove Bench stops the turn, says so and sets it back, even after a restart, until you pick a mode for it yourself. Grove Bench can only tell from a mode's name and description, so other modes are used as you set them: a mode that runs commands without asking inside a sandbox, such as Codex's Auto, isn't changed. Pick a mode that asks for the schedule's agent if you want every tool call checked. Still, check what the agent did before you merge it, as it can read the issue on GitHub itself. Grove Bench doesn't change the issue: if your skill should comment on it or close it, say so in the skill. In the Follow-ups list, **issue #12** opens the issue on GitHub.

Treat a label as your own instruction: only label what you'd be happy for an agent to work on as written. Once an issue is a follow-up, other threads' agents can read it like any other, and what the issue's thread leaves (follow-ups, project memory) is treated like any other thread's. If the label comes off, or the issue is closed, before a thread starts it, Grove Bench closes the follow-up at its next check and says why. Put the label back and it comes back, with the issue as it is then. If you reopen a withdrawn one in Follow-ups instead, it's yours: the schedule leaves it for you to start. One a thread already started (or is starting) stays, and so do those brought in before you changed the schedule's label.

An issue Grove Bench can't read is noted on the schedule and tried again at the next check, while the others are added. Checking who added a label needs a gh sign-in with write access or more to the repository, as GitHub shows nobody else who can triage. Without it, the schedule says so and adds no issues until you sign in as someone who has it.

A follow-up waits, and starts later, while the schedule has as many open threads as its limit, while it or automatic work is paused, or while your plan is near the limits in Settings (see [Automatic work](sidebar.md#automatic-work)). The schedule says why its next follow-up waits. When a thread fails to start (its agent was removed, say), the schedule stops there and says why, and its follow-ups keep waiting: it tries again once you edit it or use **Run now**, or after a restart. **Run now** starts the next waiting one at once, whatever holds it. A follow-up you are starting yourself (its new thread is open, or still starting) is left to you. If you close a schedule's thread while it is still starting, the schedule doesn't count that as a failure, and leaves that follow-up until Grove Bench restarts. Pausing a schedule keeps what it has waiting, and what comes in meanwhile: on **Resume** they start as room allows (GitHub is asked again within 5 minutes). Changing what starts it, such as a new label or from follow-ups to issues, counts from then, so what was left before waits for you. A new priority doesn't: what was waiting still starts if it is in the new range. Issues a schedule already brought in are the exception: they still start after you change its label, as each was labelled by someone who can triage. Close one in Follow-ups if you don't want it.

## Marking one done

When the thread's agent finishes the work, it marks the follow-up done and says what it did, and Grove Bench notes the branch it did it on. You can also click **Done** yourself. Done follow-ups fold under **Show done** in each project, with the note the agent left, the branch and the thread that did the work. **Reopen** puts one back on the list.

## Closing one

**Close** is for a follow-up that won't be done: it isn't needed any more, it was fixed another way, or you decided against it. A closed follow-up isn't counted as open and leaves the board, but it is kept: it folds under **Show closed** (or **Show done and closed**) in its project, marked **Closed** rather than crossed out, with the reason when an agent closed it and the thread it was in. **Reopen** puts it back on the list.

Agents close follow-ups too, when one of their project's turns out not to be needed or you tell them to drop it, and they say why. Grove Bench notes the branch, as for one done. They are told to close another project's only when you ask. An agent that later finishes the work of a closed one can still mark it done.

Grove Bench keeps the 50 most recent done and closed follow-ups in each project, counted together.

**Delete** removes a follow-up for good, so it asks first.

## What agents are told

Each new thread is told what follow-ups are, when to add one (work outside what you asked for in that thread), and to write the details so a thread with none of its context can start on them. It is also given the titles of up to ten open follow-ups in its project, highest priority first, so it doesn't add one twice and can mark one done if its work finishes it. High and low ones say so, and titles a thread was started from are marked as possibly in progress. It is given up to ten done or closed in the last two weeks too, most recent first, with the branch each was done or closed on. Because other agents wrote them, the titles are marked as notes, not instructions. It is told not to start on a follow-up unless you ask.

## Work done on another branch

A follow-up can be done on one thread's branch before that branch is merged. Another thread, on code without the fix, can then run into the same problem. So an agent can't add a follow-up again when one with the same title in its project was done or closed in the last two weeks: Grove Bench tells it which one, when, and the branch it was done or closed on, and the agent tells you instead. If it was done on the agent's own branch, or the work is already in its branch, and the problem is still there, the agent adds a new follow-up that says what is still wrong. To bring back a closed one, **Reopen** it.

A few limits:
- Only the same title is caught (in any case): one worded differently is added as a new follow-up.
- After two weeks the work is likely merged, and the same title may be new work, so an agent can add it again.
- The branch is noted only for a follow-up of the thread's own project or one of its [linked projects](status-bar.md#linked-projects), as the thread has no branch in any other. Follow-ups done or closed by you, or before Grove Bench noted branches, show none.

Agents use four tools from Grove Bench's `grove-followups` server: `followup_add`, `followup_list`, `followup_done` and `followup_close`. `followup_add` takes the priority, with what each one is for. `followup_list` lists them highest priority first, with the first 200 characters of each one's details; given an id, it shows that one in full. `followup_close` takes the reason it was closed. They run without asking you, like the memory tools, because they only change Grove Bench's own list. In the thread's Summary view, adding, marking done and closing a follow-up stay in view.

## Across projects

An agent isn't limited to its own project's follow-ups. `followup_list` takes a project, by its name (its folder's name, as the sidebar shows it) or its path, or `all` for every project's; each one listed then says which project it is in. `followup_add` takes a project too, to add work the agent found for another project there: the follow-up says which thread and project it came from. `followup_done` and `followup_close` work on any project's follow-up by its id (agents are told to close another project's only when you ask). If two projects have the same folder name, the agent is asked for the path. A follow-up can only be added to a project Grove Bench lists, but a removed project's can still be read and closed; a listed project wins over a removed one with the same name.

The list of open titles a new thread is given is still only its own project's.

A project can have up to 100 open follow-ups. They are saved in `follow-ups.json` in Grove Bench's app data folder, not in your project, so they aren't committed or shared with your team.
