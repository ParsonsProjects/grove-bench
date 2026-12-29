# Settings

Open Settings from the gear at the foot of the sidebar, or press `Ctrl+,`. Each section has a grove name, with its plain name under it (for example **Tool shed** for MCP servers). Pick a section on the left, or type in **Search settings** to find a setting by name, or by either section name: press `Enter` or click a result to go straight to it. `Escape` clears the search, and a second `Escape` closes Settings.

Changes save as you make them; there is no Save button. Toggles and lists save at once, text fields once you pause typing, and number fields when you leave the field or press `Enter`. A number that isn't valid shows a message under the field and isn't saved. The bottom of the panel says when all changes are saved. If a save fails it shows the error, keeps your change and offers **Try again**. If you close Settings before a change is saved, a message in the corner says so; the change waits in Settings until Grove Bench closes.

## The grove (General)

- **Default thread view**: The view new threads start in (Summary, Focus or Detailed). Each thread can switch from its **⋯** menu (see [The thread](thread-tab.md#controls))
- **Default diff view**: How the Changes tab first shows a file's changes, with a small example of each: **Unified** (removed and added lines in one column) or **Side-by-side** (the old and new file next to each other). Each file can switch there with its unified / side-by-side button, or `V`
- **Board (alpha)**: Adds a board button to the sidebar, over the list. The board shows your open [follow-ups](follow-ups.md) and then your open threads as cards in columns: **Follow-ups**, **Working**, **Needs you** (a prompt is waiting, or the thread stopped with an error), **Review** (finished for now, not merged yet) and **Done** (its pull request was merged or closed). See [Board](sidebar.md#board-alpha). Still being tested, so off by default
- **Grove map (alpha)**: When no thread is open, the main pane shows your open threads as people at desks in a pixel grove, one room per project, in as many columns as fit the window (by day in the light theme, at night in the dark one), in place of the **Pick a thread** list. Each person shows their thread's status the way the grove characters do, with its name on a tag; a banner floats over any that needs you or has failed. Click someone to open their thread, and drag the map to look around. From the keyboard, `Tab` goes from one person to the next, and `Enter` opens their thread. Click the tree logo at the left of the title bar, or press `Ctrl+G`, to get back to it from a thread (with the setting off, that takes you to the **Pick a thread** list). Still being tested, so off by default
- **Theme**: **System** (the default) follows your Windows light or dark setting, or pick **Dark** or **Light**. It changes as soon as you pick it. Menus, and pages in the Preview tab that have their own light and dark styles, follow it too
- **Show grove characters**: Small pixel agents show each thread's status: in the sidebar in place of the status dot, in permission and question prompts, when no thread is open, on the Changes, Checkpoints and Preview tabs while they have nothing to show (each with its own touch: a watering can, a flag, an easel), and while a thread starts up again, where its agent walks through the grove. A pixel grove also grows along the top of the message box as the thread fills its context window, and its leaves turn from summer green to autumn as it nears the limit. When you open a sleeping or closed thread, its agent first wakes up on a bench, then walks off; click or press any key to skip straight to the chat. When you start a new thread, its agent walks up to that bench below your first message, sits down and starts typing, and stays there until the first reply shows. The pose shows the state as well as the colour: typing while working, a question mark while it waits for you, waving after it finishes a turn, asleep when closed or sleeping (grey). Each thread's agent has its own skin tone and hair colour, and keeps them wherever it appears. On by default
- **Project colors**: The accent color for each project in the sidebar. **Use default** puts a project back on its default color
- **Always on top**: Keep the Grove Bench window above other windows
- **Spell checking**: Check spelling in the prompt editor
- **When you close the window**: **Quit Grove Bench** (the default) stops every thread, and they reopen next time you start it. **Keep running in the tray** hides the window instead, and threads keep working. Click the Grove Bench icon in the notification area (by the clock; it may be under the ^ arrow) to open the window again, or right-click it for a menu that says how many threads are working or need you, with **Open Grove Bench** and **Quit Grove Bench**. The first time the window goes to the tray, a notification says where it went. While this is set to Quit, the first time you close the window with threads still working, Grove Bench asks whether to keep running in the tray instead (**Keep running in the tray**, **Quit Grove Bench** or **Cancel**), and doesn't ask again once you've picked one. A downloaded update installs when Grove Bench quits, so with the tray it waits until you quit from the tray menu or click **Restart to update** in the title bar
- **Updates**: Shows the version you're running, with a link to all releases. **Check for updates** checks now and says what it found. With **Download updates automatically** on (the default), a new version downloads in the background and installs the next time you quit. When it's ready, **Restart to update** appears in the title bar to install it straight away: it stops every thread the way quitting does (asking first if any are still working), installs, and reopens Grove Bench, where your threads reopen. **What's new** next to it opens that version's release notes. With the option off, the title bar shows **Update available** and waits for you to click it to download. Updates are only checked in the installed app

## Grovekeepers (Agents)

Each group in this section folds: click its heading to fold it away or open it again. The default agent's group and **All agents** start open, the rest start folded, and each stays as you left it until Grove Bench restarts. Searching for a setting opens the group it is in.

There is one group per agent, each with:

- **Sign-in**: How the agent signs in, first in its group. A label next to the agent's name says where it stands, so you can see it with the group folded: **Signed in**, **Not signed in**, **API key** (a saved key is used), **Key refused**, **Not installed**, or **Not checked** (Grove Bench finds out when a thread starts). When the agent isn't signed in, the ways in are listed one under the other:
  - **Use your plan**: the agent's own sign-in command with a copy button (`claude auth login` for Claude Agent), to run in a terminal (PowerShell). Then click **Check sign-in**. For Claude Agent that reads Claude Code's own sign-in, and Grove Bench also checks again when you come back to the window. For Gemini CLI and GitHub Copilot CLI it starts the agent for a moment to see whether it gets in. When the agent's program isn't installed, the command that installs it comes first
  - **Or use your API key**: paste a key and click **Save key** (stored encrypted on this computer). While a key is saved it is used instead of the sign-in, so the sign-in steps are hidden until you remove it

  Once the agent is signed in, the ways in fold under **Switch account or use an API key**
- **Default model**: Pick the model new threads with this agent start on. The list comes from the agent itself and updates after a thread starts, so new models appear without an app update. **Default** follows the agent's own default model (shown in brackets). A model ID typed in an older version stays in the list, marked "custom"
- **Background model**: The model used for this agent's background tasks: memory notes, memory compaction, commit messages, skill suggestions and thread goals. **Default** is the agent's own cheap model (Haiku 4.5 for Claude Agent). Each task runs on the agent of the thread it belongs to, so a thread's content only goes to the provider you chose for it. If that agent is no longer set up, Grove Bench asks which agent to use before writing a commit message or goal for the thread, and skips its memory notes
- **Default permission mode**: The mode new threads with this agent start in. Only the modes the agent offers on its default model are listed. See [Mode](status-bar.md#mode) for what each mode allows. For Claude Agent:
  - **Ask**: checks with you before each edit or command; reading files and read-only commands run without asking
  - **Plan**: explores and plans without editing files
  - **Edit**: accepts file edits inside the worktree
  - **Auto**: Claude's classifier approves or blocks each action instead of asking
  - **Read-safe**: Grove Bench's own mode, under the "Grove Bench" divider. Accepts edits and read-only commands; everything else asks
  - For agents that speak ACP (Gemini CLI, GitHub Copilot CLI and any you add), Grove Bench applies the modes itself, on the requests the agent sends before it runs a tool. **Ask** puts every request to you, **Edit** approves file edits inside the worktree, and **Read-safe** also approves read-only commands inside the worktree. The agent's own modes and options (for example Gemini CLI's YOLO or Plan) show as separate controls once a thread has started
- **Default effort**, **Default thinking**, **Default speed**: The thread controls the agent declares for its default model (for Claude Agent, each one shows only when the default model offers it). Pick the value new threads start with; each thread can still change it from the message box

If a thread starts on a model that doesn't offer the saved mode, it starts in Code instead.

**All agents** holds the settings that apply to every agent:

- **Default agent** (shown when more than one agent is offered): The agent new threads start on. **Same as the open thread** (the default) starts a new thread on the open thread's agent, or Claude Agent when none is open. Each new thread can still pick another agent before it starts. The **Plugins** section stays with Claude Agent whatever you pick here
- **System prompt append**: Instructions added to every thread. **Preview** shows the Markdown formatted, **Write** shows the text to edit. The expand button beside them opens it in a larger editor, with the same switch
- **Additional working directories**: Folders outside the project that agents can also use. Claude Agent gets them in every thread. Other agents get them only if they say they can use folders outside the project; if one doesn't, the thread says so when it starts. Applies to agents started after the change
- **Response style**: Normal, or one of three "caveman" styles that cut the agent's wording to shorten its replies. They don't ask it to think less or use fewer tools, so its total token use can drop much less than its replies do. Code blocks stay normal. **Caveman lite** drops filler and hedging, **Caveman full** also drops articles, and **Caveman ultra** compresses the most, with abbreviations
- **Show thinking summaries** (shown when an agent offers it, such as Claude Agent): Show a short summary of the model's thinking in the thread. Newer Claude models send no thinking text unless asked, so with this off their thinking doesn't show. Some older models, such as Haiku 4.5, may still show theirs. It doesn't change how much the model thinks or what it costs. Applies to agents started after the change (on by default)
- **Let the agent use the Preview browser**: Give the agent its own page in the [Preview tab](preview-tab.md#the-agents-browser) to open local pages, take screenshots, read, click and type in. Applies to agents started after the change (on by default)

### Claude accounts

Use more than one Claude account, such as a work plan next to a personal one. Click **Add account** in the **Claude Agent** group, give the account a name and, if you like, a folder, and click **Add account**. Each account has its own Claude Code folder (`.claude-<name>` in your home folder unless you pick one), which holds its sign-in, thread history, settings, MCP servers and plugins. The dialog shows the folder it will use, and says so when the name or folder is already taken. You can paste a path straight from Explorer's **Copy as path**, and use `%USERPROFILE%`-style variables or `~`. Your first account keeps `~/.claude` and works as before.

The account shows up straight away as its own agent, **Claude Agent (Name)**, in the agent picker for new threads, with its own group under Claude Agent showing its folder. Sign in from that group: copy the sign-in command into PowerShell (it runs Claude Code's own `claude auth login` with the account's folder, then clears that setting again), or save an API key for that account. A thread stays on the account it started on.

To remove an account, click **Remove** in its group. It stops being offered for new threads at once. Threads already on it keep working until Grove Bench restarts; after that they can't start, and nothing from them is sent to another agent unasked: memory notes are skipped, and writing a commit message or a goal first asks which agent to use. The folder stays on this computer, so adding an account with the same name and folder brings back its sign-in and history.

Good to know:

- An account ignores Claude credentials set in your environment (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, the Bedrock and Vertex switches) and `ANTHROPIC_BASE_URL`, so a key or gateway set in your shell can't stand in for it. Your first account still uses them. To send an account through a gateway, set it in that account folder's `settings.json`
- **MCP servers** can be managed for any account: pick it under **Agent**. The **Plugins** section manages your first account only; for another account, run `claude plugin` in PowerShell after the `$env:CLAUDE_CONFIG_DIR` part of its sign-in command
- Threads on another account are named by Grove Bench rather than by Claude
- Claude Code has been reported to read some files, such as your personal `CLAUDE.md`, from `~/.claude` for every account ([anthropics/claude-code#30230](https://github.com/anthropics/claude-code/issues/30230))
- If your organisation's managed settings only allow its own Claude accounts on this computer, other accounts won't start here

### Other agents (ACP)

Grove Bench can run any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) over stdio. Gemini CLI (`gemini --acp`) and GitHub Copilot CLI (`copilot --acp`) are built in: install one (`npm install -g @google/gemini-cli` or `npm install -g @github/copilot`), sign in (a Gemini API key, or `copilot login` in a terminal), and pick it as the agent for a new thread. Add others, such as Codex through `codex-acp`, with a name, the command (a name on PATH or a full path) and its arguments (in double quotes if one has spaces), or pick one under **From the ACP Registry**: each shows how to install it (a command to copy, or a download) and **Use** fills in the form with the registry's own command, which downloads the package the first time it starts. Nothing is installed or added until you do it. Restart Grove Bench after adding or removing one.

OpenCode (`opencode acp`) is built in too, for open models such as DeepSeek. It is in **alpha**: still being tested, so it stays out of the agent list until you tick **Enable OpenCode** in its group under [Grovekeepers (Agents)](#grovekeepers-agents), and it is marked Alpha where it shows. Claude Agent stays the default. Turning it off again only hides it for new threads; ones already on OpenCode keep working. Install it with `npm install -g opencode-ai`. It uses the providers you signed in to with `opencode auth login`, or save an OpenRouter API key under **Sign-in**: new threads then start on DeepSeek V4.1 Flash through OpenRouter, and you can pick any other model OpenCode lists in the message box's agent settings. Grove Bench starts OpenCode so that it asks before it edits files, runs commands or fetches pages (so your mode and tool rules apply), so its own Plan mode can't edit files, and with a password on the local server OpenCode runs, which would otherwise let any program on this computer use it and read your saved keys. OpenCode's subagents are turned off, because their questions never reach Grove Bench and the turn would hang. A project's own `opencode.json` can still undo the asking in one case: a `"*": "allow"` rule for the build agent written after its other rules. If OpenCode then acts without asking, the thread says so.

With ACP agents:

- Grove Bench's memory and Preview browser tools are offered to every ACP agent. They are served on this computer only, with a key for each thread. Agents that can't connect to a server by address start a small bridge program that comes with Grove Bench
- Rewinding a thread starts the agent on a new session from that point, since ACP agents can't forget part of one
- Your mode and tool rules work on the requests an agent sends before it acts. If an agent edits a file or runs a command without asking, the thread says so once, since nothing Grove Bench does can stop it. Set the agent to ask first (for Gemini CLI, leave YOLO off)
- Their skills can be run, scheduled and added, but not turned off or suggested. Plugins and plan usage are not managed for them

## The gate (Permissions)

Control how the agent handles actions that need approval. The mode new threads start in is set per agent, under [Grovekeepers (Agents)](#grovekeepers-agents).

- **Tool allow rules** / **Tool deny rules**: Rules the app applies before the agent asks. Matching actions run without asking (allow) or are refused (deny), and deny rules win. A change counts at once, for running threads too. A rule is `<tool>` or `<tool>(<glob>)`, where `<tool>` is a neutral keyword that works for every agent: `shell` (the glob matches the command, for both Bash and PowerShell, and for a command Claude leaves running with its Monitor tool), `edit` and `read` (the file path), `web` (the URL), `agent` (the sub-agent prompt), `question`, or `mcp` (the server and tool, as `<server>__<tool>`; for agents other than Claude Agent, only Grove Bench's own `grove-memory` and `grove-preview` tools can be told apart as MCP tools). A provider's own tool name also works, e.g. `PowerShell(git push *)` for PowerShell commands only. `*` matches anything. Examples: `shell(npm run *)`, `edit(src/**)`, `read(**/.env*)`, `web(*github.com*)`, `mcp(github__*)`. A rule that is already in the list can't be added twice
  - **Chained commands**: a shell command joined with `&&`, `||`, `;`, `|`, `|&`, `&` or a line break (in PowerShell: `;`, `|`, `&&`, `||` or a line break) is checked one part at a time. Allow rules must match every part, so `shell(npm run *)` approves `npm run lint && npm run test` but not `npm run build && rm -rf ~`. A deny rule applies if it matches any part
  - **Commands that can't be split safely**, such as ones using `$(...)`, backticks, `${...}`, `(...)` outside quotes, here-docs or `#` comments, are only approved by a rule for every shell command (`shell` or `shell(*)`), and only when you have no deny rule for shell commands. Otherwise the agent asks you
  - **PowerShell** commands also can't be split safely when they use `{...}` script blocks, `@(...)`, here-strings, the `&` call operator, typographic quotes, or a quote inside a word with a dash, such as `--format="%h %s"`. A backslash is a plain character in PowerShell, so `echo a\; b` is two commands
  - **Checking a rule**: when you add a rule, a rule that can never match, such as one with an unclosed bracket (`shell(rm *`), is refused with a note on how to fix it. A rule that looks like a slip but could be meant, such as a command with no brackets (`shell npm test`) or a word that isn't a keyword (`shel(npm *)`), shows a hint first; press **Add anyway** to keep it. Saved rules that can never match are marked with `!`
  - **Examples** under each list put a rule in the field for you to edit before adding it
  - **PowerShell aliases and case**: for PowerShell, deny rules ignore case and also catch a command's built-in aliases, so `shell(Remove-Item *)` denies `rm ~`, `del ~`, `ri ~`, `rd ~`, `erase ~`, `rmdir ~` and `remove-item ~`. Only the command name is expanded, not its parameters, so `shell(Remove-Item -Recurse *)` misses `rm -r ~`: write deny rules for the command name. Allow rules stay exact, so `shell(Get-ChildItem *)` doesn't approve `ls` or `get-childitem`. Add a rule for each spelling you want approved. Bash rules are always exact

## Branches & roots (Git & worktrees)

- **Default base branch**: The branch new worktrees start from (e.g. `main`). Leave it empty to use each project's default branch
- **Branch naming rule**: How to name a branch when a new thread starts without one, in your own words (e.g. `<type>/<ticket>-<short-description>`). Leave it empty to copy the style of the project's recent branch names
- **Worktree folder**: Where new worktrees go. Leave it empty to use the app's data folder (`%APPDATA%\grove-bench\worktrees`). A short folder on a [Dev Drive](https://learn.microsoft.com/windows/dev-drive), such as `D:\wt`, can make installs faster. Use a full path, outside the app's data folder and outside the project. One longer than 60 characters, about as long as the default, gets a warning, because Git and many build tools on Windows stop at 260 characters. Worktrees made there are locked in git (`git worktree lock`), so they aren't pruned while their drive isn't connected; Grove unlocks one when you delete its thread, so to remove one yourself, run `git worktree unlock` first. Worktrees already made stay where they are
- **Auto-install dependencies**: Install dependencies automatically when a worktree is created (off by default), with the package manager the project's lockfile names (npm, pnpm, Yarn or Bun; npm when there is none). Installs use your own package cache, so packages the project folder already installed aren't downloaded again
- **Submodules in new worktrees**: A new worktree's submodules start as empty folders. For a project that has them, Grove can check them out before installing dependencies: **All levels** (submodules inside submodules too), **Top level only**, or **Off** (the default). It's off by default because checkpoints and rewind don't cover the files inside a submodule yet: rewinding leaves an agent's changes there in place. Grove doesn't change the project's git config to do it, and keeps to the submodules a `submodule.active` setting picks, if the project has one. Each worktree fetches its own copy, which can take a while for large ones. If it fails (no network, or a submodule you can't sign in to), the thread says so, shows the command to run in the Terminal tab once that's sorted, and still starts

## Bells (Notifications)

- **Desktop notifications**: Native OS notifications, shown only while the window is unfocused: when an agent finishes a turn, when it's waiting on a permission, a question or a limit, on PR activity (new CI failures, review comments), and when plan usage reaches your alert level (see **Fences (Limits & alerts)** below). Clicking a notification jumps to the thread
- **Flash the taskbar button**: The taskbar button also flashes; it stops as soon as the window regains focus
- **Badge the taskbar icon**: Show how many threads need you as a count on an amber square over the taskbar icon
- **Send a test notification**: Shows one straight away, even with the Grove Bench window in front. If it doesn't appear, Windows is holding it back: check **Settings > System > Notifications** in Windows, where Grove Bench needs to be allowed and **Do not disturb** (Focus assist on Windows 10) turned off

## Fences (Limits & alerts)

- **Plan usage alert**: When a plan usage window (the 5-hour or weekly one) reaches this percent, say so in the app, and as a desktop notification while the window isn't focused. Once per window until it resets. Only agents that report plan usage can raise it: Claude Code, signed in with a plan. 0 turns it off. Default 80%
- **Automatic work**: Work Grove starts by itself, automations (timed, or starting a thread for each follow-up) and PR auto mode's turns, waits while one of these holds. What you start or answer yourself never waits. An automation's run that waits is skipped and noted in it, with why; a PR auto turn waits and goes out once nothing holds it, as it does at a usage limit. See [Automatic work](sidebar.md#automatic-work) for the button in the title bar
  - **Pause automatic work**: Nothing automatic starts. Also in the title bar. It stays paused after a restart
  - **Hold automatic work once the 5-hour window reaches**: Per account: each Claude account has its own plan windows, so one near its limit only holds its own work. 0 turns it off. Default 60%
  - **Hold automatic work once a weekly window reaches**: The weekly window for all models, and those for one model. 0 turns it off. Default 70%
  - **Run at most ... threads from automations at once**: A thread counts while it works or waits on your answer to a permission or question, not once it has finished, failed or been cut off by a restart: those wait for you without holding up the rest. Threads you start yourself don't count, and neither do PR auto turns, which run in a thread already open. A thread a schedule's **Run now** starts does count, as it runs the schedule's skill, though **Run now** itself is never held 0 turns it off. Default 2
  - Only agents that report plan usage (Claude Code, signed in with a plan) are held for it. When an account's figures are more than 15 minutes old, one thread from an automation starts on it and its first turn brings fresh ones; others wait until they do. A thread waiting on you brings none, so it doesn't hold them up. Just after Grove Bench starts, PR auto turns wait until the saved figures are read
- **Limits**: When one is reached, the thread pauses before its next tool call and shows **Limit reached** in the thread, waiting for you like a permission prompt. **Continue** lets it go on for another round of the limit (another $5, another 100 tool calls); **Stop the turn** ends the turn and holds any queued prompts until you resume them. With no answer in 30 minutes the turn stops. Each limit is off at 0, the default
  - **Pause a thread once it has spent**: The thread's spend over its whole life, in USD
  - **Pause every thread once today's spend reaches**: Spend across all threads since midnight, your time
  - **Pause a turn after ... tool calls**: Catches a turn that keeps going. Subagents' tool calls count toward their turn too
  - **Pause a turn after ... minutes**: Time spent waiting on you (a permission, a question) doesn't count
- Spend is the agent's own estimate, counted when each turn ends, so a turn already running finishes before a spend limit can pause it. For Claude Code signed in with a plan, it is the list price of what the turn used, not what you are billed. Agents that don't report a cost are never paused for spend. Background work (memory notes, commit messages) isn't counted
- Claude Code is checked before every tool call. Other agents can only be paused before the calls they ask you about, so one set to act without asking runs on until it next asks

## The harvest (Usage)

What every thread has used, removed threads included, over **Today**, **7 days**, **30 days** or **All time**: cost, tokens in and out, agent time and turns, then the same **By model** and **By thread**. The message box's **All usage** link (in the Activity popup) opens it as a dialog.

- **Cost** is each agent's own estimate, as the spend limits count it. On a Claude subscription (Pro, Max and others) your plan covers it; see [Claude Code costs](https://code.claude.com/docs/en/costs). An agent that reports no cost shows $0.00
- **Agent time** adds up how long each turn took, so threads running side by side can add up to more than the clock. A turn's time goes to the thread's main model (the one that has done the most in the thread), so a subagent's model gets its tokens and cost but not the time
- Turns are recorded as they end, so a thread's figures stay after it's removed, rewound or cleared. Turns from before Grove recorded them are added from threads' history the first time you open it: they have no model and are dated by the prompt before them. A turn the agent started itself, with no prompt of its own, or whose prompt has no date, shows only in **All time**
- **Model not recorded** holds those older turns, and any turn whose agent didn't name a model (some agents don't, and a turn that failed to start has none)
- Background work (memory notes, commit messages) isn't counted

## Tending (Background work)

Memory, skill suggestions and thread goals run on each thread's own agent, using its background model (see [Grovekeepers (Agents)](#grovekeepers-agents)).

- **Auto-save project memory**: see [Project memory](memory.md)
- **Compaction timeout**: Stop a compaction step (planning, or merging one group) that runs longer than this many seconds, from 30 to 3600 (an hour). A value saved outside that range is moved into it. Default 300 (5 minutes)
- **Suggest the next prompt**: After each turn, show a guess at your next message in the empty prompt editor; press **Tab** to use it. Claude Code makes it from the thread's prompt cache, which costs little, and a Claude Code thread already running picks up a change when its agent next starts. On by default; see [Prompt editor](prompt-editor.md#suggested-next-prompt)
- **Also suggest with other agents**: Ask agents that don't make their own suggestion (Gemini, Copilot, OpenCode and others) for one after every turn, on their background model. Each is a model call. Off by default, and only available while **Suggest the next prompt** is on
- **Suggest skills automatically**: After each finished turn, look for requests and commands you repeat and suggest skills for them. Each run is a model call. Off by default; the **Suggest** button in the Skills drawer (**Skills** in the sidebar, or in the thread's **⋯** menu) does the same on demand
- **Show the thread goal**: Pin a line at the top of the thread saying what the thread is for, written after its first reply. Hovering the thread in the sidebar shows it too. Each goal is one model call, plus one each time you press **Refresh**. Off by default; see [The thread](thread-tab.md)
- **Sleep idle threads after**: Once this many minutes have passed since a thread last did anything (you sent it a message, or it finished a turn), its agent is shut down to save memory and CPU. Opening a thread just to read it doesn't restart the count, but a thread you've just left always gets 5 more minutes (or this many, if fewer): one you leave after its count has run out sleeps 5 or 6 minutes later, so going back to it soon after doesn't have to wake it again. A thread never sleeps while it's open, working, waiting on you or running a background task. The thread stays in the **Open** view with its mode and "always allow" choices, and wakes when you open it or send it a message. Its terminal keeps running; the agent's page in the Preview tab closes. 0 turns it off. Default 30 minutes

## Tool shed (MCP servers)

View the MCP servers configured for an agent and add new ones without leaving the app:

- **Agent** picks whose servers to list, when more than one agent can manage MCP servers. It starts with the open thread's agent
- **Project** picks which project's servers to list. Project and local servers belong to one project, so the list starts with the open thread's project. Pick **None** to see only your user servers
- The list shows each configured server with its live health status (the check can take a few seconds)
- **Remove** asks you to confirm before it removes a server. Removing a project server changes the project's `.mcp.json`, which your team may share
- Servers the agent can't remove, such as a plugin's, show who owns them and how to turn them off instead. With Claude Agent: a plugin's servers are turned off under Plugins (Seed packets), and claude.ai connectors on claude.ai
- With agents that approve project servers before connecting them (Claude Agent does, for `.mcp.json`), an unapproved server shows **needs approval**, and its health isn't checked until you click **Approve**. Threads connect a project's servers once you say to use the project's settings (see [The thread](thread-tab.md)). Only approve servers you trust: they run on your machine
- **Add server** (top right of the section) opens a dialog to register a new server by name, transport (stdio command, HTTP, or SSE), and scope:
  - **User**: available in all projects on this machine
  - **Project**: shared with your team via `.mcp.json` in the chosen project's repository
  - **Local**: only this machine, only the chosen project
- stdio servers accept arguments and environment variables (one `KEY=value` per line). Put an argument with spaces in double quotes, such as `"C:\My Files"`; HTTP/SSE servers accept request headers (one per line)
- **Paste JSON** adds servers from a config you copied, such as a server's README or Claude Desktop's `mcpServers` block. It shows what it found before you add it
- If adding fails, the error shows in the dialog and what you typed stays, so you can fix it and try again. Once a server is added the dialog closes and the section says what was added
- New and restarted threads pick up added servers automatically; running threads must be restarted

## Seed packets (Plugins)

Browse and manage MCP server plugins that extend the agent's capabilities. Plugins can provide additional tools like web search, database access, or integration with external services. **Installed** lists yours, where you can turn each one off or remove it (Remove asks to confirm); **Discover** lists plugins you can install. One action runs at a time; if it fails, the plugin's card says why.

## Hedges (Privacy)

- **Send anonymous usage data**: Helps improve Grove Bench. No personal information or code is collected. Off unless you agree to it. Turning it off also deletes the random ID your usage was sent under, so if you turn it on again you start as someone new
- **Send crash reports**: When something goes wrong, send the error message and stack trace with the usage data. Needs usage data on. Never includes prompts, code or project paths
- **Look up agents and models online**: Once a day, download two public lists: the [ACP Registry](https://github.com/agentclientprotocol/registry) (agents that speak ACP, their latest versions and install commands) and [models.dev](https://models.dev) (each model's context size and price). The last copy is kept, so it works offline. Nothing about you or your projects is sent. On by default

## Field notes (Diagnostics)

For tracking down slowness. Nothing here leaves your computer.

- **Performance log**: freezes (when the app stopped responding, and what it was doing), how long each new thread, resume and wake took step by step, how long each memory compaction call took, and a summary every 10 minutes are written to `performance.log` in the logs folder. The summary includes how much memory the agents use, with everything they started (MCP servers, shells, dev servers), by program, and the largest of those processes. **Show performance log** opens the folder with it selected. Send it along when reporting something slow, or when the app uses a lot of memory
- **Record a performance trace**: records what every part of the app does for 10 seconds and saves it as a file. Start it, then do the slow thing, such as starting a new thread. Open the file at ui.perfetto.dev. It holds timings, file paths and page addresses, not thread text. The newest 5 are kept
