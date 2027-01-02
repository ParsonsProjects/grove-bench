# Getting Started

Grove Bench lets you run several AI coding threads at the same time, with Claude Code or [another agent](#other-agents), each with its own terminal. In a git project, each thread works in its own copy of the project (a git worktree), so their changes stay apart. A folder without git works too, but its threads edit the folder directly.

## Quick Start

1. **Add a project**: click **Add a project** on the first screen (or **Add a project** in the sidebar's view menu) and pick your project's folder, clone a repository, or make a new project.
2. **Start a thread**: click **Start a thread**, or **New** in the sidebar.
3. **Sign in, the first time only**: the new thread asks for Claude credentials if it can't find any (see below).
4. **Say what to work on** and press `Enter`.

If [git](https://git-scm.com/downloads) isn't installed, the first screen and each new thread say so. Threads still run without it, but they edit your project folder in place.

## Signing In

The first time you start a thread, it may ask for the agent's credentials. Claude Agent runs on Claude Code, so it signs in the same way. There are two ways in:

- **Use your Claude plan** (Pro, Max, Team or Enterprise): install Claude Code (copy the install command shown, or **How to install Claude Code** opens Anthropic's setup page), run `claude auth login` in a terminal and sign in when it asks, then click **Re-check**. Grove Bench never sees your sign-in; the agent reads it itself.
- **Or use an API key**: paste an Anthropic API key (**Get a key** opens the Claude Console) and click **Save key**. Grove Bench checks the key with Anthropic before saving it, so a mistyped key is turned away there and then. If Anthropic can't be reached, the key is saved anyway and your first message shows whether it works. API usage is billed per use by Anthropic, separately from any Claude plan. The key is stored encrypted on this computer, and while saved it is used instead of a plan sign-in. You can change or remove it later in **Settings → Agents (Grovekeepers)**.

If you already set `ANTHROPIC_API_KEY`, just click **Re-check**.

If a thread can't sign in later (a key was revoked, or the plan sign-in expired), the thread says so with a link to **Settings → Agents (Grovekeepers)**, and new threads ask for credentials again until you replace or remove the key.

To see how an agent signs in, switch to another account or change the key later, open **Settings → Agents (Grovekeepers)**: each agent's group shows **Signed in**, **Not signed in** or the like next to its name.

### Other agents

Gemini CLI, GitHub Copilot CLI, OpenCode, Kiro CLI and Antigravity CLI are separate programs (the last three are in alpha: turn them on in [Settings](settings.md#other-agents-acp) first). When one isn't installed, a new thread shows the command that installs it with a copy button; run it in a terminal (Grove Bench never runs it for you), then click **Re-check**. The `npm` commands need [Node.js](https://nodejs.org). What you install while Grove Bench is open is found without a restart.

- **GitHub Copilot CLI** signs in with your GitHub Copilot plan: copy `copilot login`, run it in a terminal, then click **Check sign-in**. That starts Copilot CLI for a moment to see whether it lets Grove Bench in.
- **Gemini CLI** stopped working with personal Google accounts on 18 June 2026. A Gemini API key works (**Get a key** opens Google AI Studio; billed by Google through the Gemini API), as does a Gemini Code Assist Standard or Enterprise sign-in or Vertex AI set up in Gemini CLI itself. If Gemini CLI is set to sign in another way, the next thread switches it to the saved key. That signs Gemini CLI out of Google on this computer, in your own terminal too, so Grove Bench first checks that the key works. If Google refuses it, the thread says so and nothing is switched. If the check can't reach Google, the thread says so and goes on with the sign-in Gemini CLI has. To sign in again after removing the key, run `gemini` in a terminal, press `Esc` when it asks for a key and pick how to sign in.

When an agent turns the sign-in down, the thread shows the agent's own reason, and new threads with it ask you to sign in until a check or a thread gets through.

## Adding a Project

Click **Add** beside the project tiles at the top of the sidebar, or **Add a project** in its view menu, then say where it comes from:

- **A folder on this computer**: browse to your project's folder and select it. Pick a folder inside a git repository and the repository's top-level folder is added.
- **Clone a repository**: paste its address, or `owner/repo` for one on GitHub. A link to one of its pages on GitHub or GitLab works too, and so does a whole `git clone` line with nothing after the address.
- **A new project**: an empty folder with git set up and a first commit, which threads branch from. Git needs your name and email for that commit. It stays on this computer until you [publish it to GitHub](status-bar.md#publishing-a-project-to-github).

The project then appears in the sidebar, ready for new threads. **Clone a repository** and **New project** are in the [command palette](keyboard-shortcuts.md#command-palette) too, and both need git.

A clone or a new project always gets a folder of its own: pick its name and the folder it goes in. One that exists already is never written to. A clone can take a while. Close the dialog and it carries on, and a message at the bottom right says how far it is, with **Stop**. A clone that fails or is stopped is deleted, and a message says where its folder is if it couldn't be. One that has downloaded but has files Windows can't write, such as one with a name Windows doesn't allow, is kept and added, and a message names them. An empty repository gets a first commit, as threads need one to branch from; it stays on this computer until you push it. A repository's submodules aren't downloaded with it: a message says so, with the command that gets them.

Git can't ask for a password in Grove Bench. It uses the sign-in it already has, or its credential manager's own window. If a private repository fails, sign in from a terminal first (for GitHub, `gh auth login`), then try again. With SSH, connect to the server once in a terminal, so it's a known host. A key with a passphrase has to be in `ssh-agent` (run `ssh-add` in a terminal).

A folder that isn't a git repository (or any folder, when git isn't installed) is added as it is. Each thread in it works in the folder itself: there is no separate copy and no branch, the agent edits your files in place, and its edits can't be rewound. The **Changes** tab says it needs git, and rewinding a message only resets the thread. To get separate copies, branches and rewinding, run `git init` in the folder and make a first commit; the next thread you start there uses git. Threads that already exist keep running without it.

If Grove Bench can't read its list of threads when it starts, because another program has the file open or it is damaged, it says so and names the file. Your projects and threads are still there, and nothing is changed or cleaned up meanwhile. It tries again by itself, or click **Try again**.

## Starting a Thread

Click **New** in the sidebar, or press `Ctrl+N`. It starts in the project picked in the tiles, or else the one of the thread you have open. In the **Projects** view, **+** on a project's heading starts one there.

This opens an empty thread: nothing is created until you send the first message. Type what the agent should work on in the message box and press `Enter` (`Shift+Enter` adds a new line), or click the send button. For a long message, the expand button beside the paperclip opens it in a larger editor, where `Enter` adds a new line and `Ctrl+Enter` starts the thread. The paperclip attaches files; you can also drop or paste them. The message is optional: you can start empty and type in the thread. **Discard** throws it away; if it had a message or files, **Undo** at the bottom of the screen brings it back for a few seconds. Until you send it, it has a row at the top of the sidebar's list, so you can open another thread and come back to it.

Two buttons at the foot of the message box hold the choices, so you can check or change them before you send:

- **Agent settings** — Pick the agent, the model, the mode and the other controls the agent offers. A new draft uses the agent and model of the thread you had open, or your defaults. All of it can still change once the thread has started; another agent asks [how to switch](status-bar.md#agent-settings).
- **Project / branch** — Where the thread runs. Its popup says what sending will do, and lets you pick another project, and where the agent works:
  - **New branch** (the default) — A separate copy of the project (a worktree) on a new branch, so the agent's changes stay away from your other work. You don't have to name the branch. It starts with a temporary name (`grove/` and a short id) and is renamed after the agent's first reply, from your message and the style of the project's recent branch names. Put a ticket ID in the message (e.g. `API-123`) to have it included. To describe the style in your own words, set **Branch naming rule** in **Settings → Git & worktrees (Branches & roots)**. A branch that has already been pushed keeps its name. **Base branch** is prefilled with the one set for the project in **Settings → Projects (Plots)**, else **Default base branch** from **Settings → Git & worktrees (Branches & roots)**, or the project's default branch (e.g. `main`), and Grove Bench fetches its latest commits from `origin` first when it can. The branch starts from those: your project folder, and the copy of the base branch in it, stay as they are. A branch name that is taken, here or on `origin`, or that git won't accept is refused before the thread starts.
  - **Branch or PR** — A separate copy of an open pull request or a branch that already exists, local or remote. Grove Bench fetches its latest commits first when it can. Open pull requests are listed when the GitHub CLI (`gh`) is installed and signed in; ones from forks are not listed yet. Git checks a branch out in one place only, so branches checked out already (in the project folder, in another thread's copy, or in a worktree made outside Grove Bench) are listed apart under **Checked out already**, grayed out, with where they are. To work on the branch your project folder has checked out, pick **Project folder** instead.
  - **Project folder** — The agent works in the project folder itself, on whatever branch is checked out there. No separate copy is made and changes land in place.
  - **Also works in** (shown when you have more than one git project): Pick other projects the agent works in too, when one task changes more than one project. Each gets its own copy (a worktree), made for this thread, on the thread's branch name: an existing branch of that name is continued if nothing has it checked out, otherwise the branch is made from that project's default branch. A branch checked out there already is refused before the thread starts. The agent is told where each copy is, and edits to the project's own folder are refused, so the work stays in the copy. If you leave one out, the agent can [ask for it](status-bar.md#when-the-agent-needs-another-project) when it needs it. The branch is renamed in every project together. Linking needs a branch of the thread's own, so it isn't offered with **Project folder**. Claude Agent reads each linked project's `CLAUDE.md`; other agents are told which instruction files to read there. An agent other than Claude Agent may not be able to edit outside the project: the popup and the thread say so

To start with a skill, type `/` at the start of the message for the agent's skills in the project (arrows and `Enter` pick one, `Esc` closes the list). It works before a message you have already written too. The message then starts with "Use the `name` skill for this task.", and you write the task under it. Every agent understands this, and the thread is named after the skill and the task. Delete the line to take it off again.

The first time you use an agent, the new thread may ask for its credentials first (see [Signing In](#signing-in)).

### Start in the background

Press `Alt+Enter` in the message box or the larger editor to start the thread without opening it. You get an empty new thread on the same project, agent and model, so you can write the next one straight away. A message at the bottom right offers to open the thread you just started. If it can't start, your message comes back; if you have begun another by then, that one stays, and the first waits under **Couldn't start** over the empty message box. Click it to put it back. It is still there after a restart. An empty message box starts nothing on `Alt+Enter`.

## Interacting with an Agent

Once a thread is running, type your instructions in the **prompt editor** at the bottom of the workspace. The agent will:

1. Read and understand your request
2. Explore your codebase as needed
3. Make changes, run commands, and iterate
4. Ask for permission before potentially destructive actions

You can follow its progress in the thread and review file changes in the **Changes** tab.

## Finishing a Thread

When the agent is done, its work sits on the thread's own branch, in a separate copy of the project. To bring it into your main branch:

1. **Review**: open the **Changes** tab (`Alt+2`). **Uncommitted** shows what isn't committed yet; **Committed** shows what the thread's commits changed since it left its base branch.
2. **Commit**: stage files, write a message (or generate one) and click **Commit**. You can also ask the agent to commit for you.
3. **Open a pull request or merge**:
   - **Create PR with agent** or **Create PR manually…**, in the [Branch tab](status-bar.md#the-branch-tab) (`Alt+6`), pushes the branch and opens a pull request. It shows when the GitHub CLI (`gh`) is installed and signed in.
   - Without it, **& Push** next to **Commit** pushes the branch so you can open a pull request on your git host's website.
   - To merge without a pull request, run `git merge <branch>` in your project folder. The branch name is in the Branch tab.
4. **Tidy up**: right-click the thread and choose **Close Thread** (or click **Done** in the thread) to stop its agent and take it out of the **Open** view, or **Delete Thread** to remove its copy of the project.

A thread that works in the **Project folder** changes your files in place, so there is nothing to merge. The same goes for every thread in a project used without git.

If git has no name and email for the project, the new thread screen says so before you send, since the agent's commits would fail without them.
