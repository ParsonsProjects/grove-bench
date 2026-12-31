# Other agents: the ACP adapter

Grove Bench keeps its native Claude Code adapter and adds one adapter for every
agent that speaks the Agent Client Protocol (ACP). This page records the audit
that led here, what changed, what is left, and the names the UI now uses.

## Why ACP

ACP is an open JSON-RPC protocol between editors and coding agents. Version 1
is stable, and stdio is the transport agents should support
([transports](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/transports.mdx)).
One ACP client reaches many agents:

- Gemini CLI: `gemini --acp`
  ([acp-mode.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md))
- GitHub Copilot CLI: `copilot --acp`
  ([changelog](https://github.com/github/copilot-cli/blob/main/changelog.md))
- Codex, through the separate `codex-acp` wrapper
  ([registry](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/get-started/registry.mdx))
- OpenCode: `opencode acp`, built in for open models such as DeepSeek through
  OpenRouter; its settings and why are in `docs/open-model-harnesses-plan.md`
- Kiro CLI: `kiro-cli acp`, built in as alpha
  ([docs](https://kiro.dev/docs/cli/acp/))
- Antigravity CLI: `agy acp`, built in as alpha
  ([docs](https://antigravity.google/docs/ide/extensions/acp/))

fx (`fx acp`) isn't built in: it
[runs on macOS and Linux only](https://github.com/vercel-labs/fx), and Grove
Bench is a Windows app.

The trade-off: ACP is the common ground, so Claude-only features (plan usage,
MCP server management, truncating rewind, per-model effort and thinking) stay
with the native Claude adapter. A native Codex adapter on the app-server
protocol is still in `TODO.md`.

## Audit and what changed

| # | Finding | Change |
|---|---|---|
| 1 | The UI, Read-safe mode and parts of main read Claude Code's tool names and input fields (`Edit`, `file_path`, `old_string`) | `src/shared/tool-view.ts`: a neutral `ToolView` (kind, path, edits or whole-file write, command, pattern, URL; since then also the MCP server and tool, a question's choices, and a sub-agent's kind and task). Adapters attach it; events without one are read as Claude Code tools, so saved history keeps working. New `tool_update` event for calls an agent fills in later |
| 2 | 8 of 12 capability flags were never read | The session manager passes a sandbox, output format, resume id and images only to agents that declare them. New `rewind` flag: rewinding on an agent without it starts a new conversation and says so. The composer skips images an agent can't take |
| 3 | Grove's memory and Preview tools were in-process Claude SDK servers | `grove-tools.ts` defines them once; `grove-mcp-http.ts` serves them over MCP Streamable HTTP on 127.0.0.1 with a per-query bearer token and a loopback Host check. Agents that can't connect over HTTP start Grove's stdio bridge instead (below) |
| 4 | Permissions relied on a per-call callback | ACP has one: `session/request_permission`. The ACP adapter answers from deny/allow rules, always-allow, the conversation's mode, then the user |
| 5 | Smaller Claude paths | Skill folders are named by the adapter (`SkillDirs`); adapters declare the files Grove writes into worktrees (`generatedFiles`) |

Correction to the first audit: the Plugins tab showing only for the default
agent is deliberate (`SettingsPanel.svelte` comment, `TODO.md`), not a bug.

## How the ACP adapter works

Code: `src/main/adapters/acp/`.

- **Start**: spawns the agent, sends `initialize` with no file system or
  terminal capability (the agent works on the worktree itself), then
  `session/resume`, `session/load` (replay hidden) or `session/new` in the
  worktree.
- **Turns**: `session/prompt`; message, thought, tool call, plan and usage
  updates become Grove events. A plan shows as one tool call per turn.
- **Grove's instructions** (path rules, project memory, your additions) go
  ahead of the first prompt of each new session, since ACP has no system prompt.
  Not ahead of a slash command, which must lead. They count as given once a
  turn ends without `promptDropped`, which the adapter sets on the result of a
  prompt that failed, was refused, was stopped or hit a limit before any
  answer: agents such as Gemini CLI take those out of the conversation.
  `promptRefused` beside it says that the agent turned the prompt down itself
  (or hit such a limit on it), not that it was stopped or that a connection,
  sign-in or usage limit failed it (`PASSING_ERROR`, and `passingError` in an
  agent's definition): the transcript of a switched thread stops being sent
  after two of those. After a restart, `instructionsDue` reads
  the same from the history.
- **`/clear`** is a `session/new` in the same process. The model and the
  agent's controls are set again before the thread hears of the new session,
  and the thread says which ones the agent refused. Every adapter says when its
  agent did a `/clear` (`conversation_cleared`); only that empties the thread
  and its history.
- **What only one agent does** is a field of its definition in `presets.ts`:
  Gemini CLI's plain paths in file links, its mode changes sent as text and
  its own requests to read a prompt's files (`promptFile`: allowed for files in
  the thread's attachments folder, unless a rule denies the read),
  OpenCode's cached tokens kept out of `inputTokens`. `readCall` reads what an
  agent says about a call outside the protocol's fields.
- **Where a command runs**: `folderOf` reads it from the call's input, for
  every agent (`cwd`, `workdir` and the like); Gemini CLI says it in text
  (`readCall`). A command in a folder other than the thread's
  (`ToolView.otherFolder`) is never approved by a rule that names the command,
  or by Read-safe. OpenCode 1 asks with the command alone
  (`requestOmitsFolder`), so its request waits up to half a second for the
  call that names the folder, and asks the user if none comes.
- **Modes**: Grove applies Ask, Edit and Read-safe itself, on the agent's
  permission requests. An agent that edits or runs a command without sending
  one is out of their reach; the thread says so once (`warnIfUnasked`). The agent's own modes and select options (Gemini's
  YOLO, Plan) are separate controls, learned from the first session and kept
  for the next launch. Modes that skip asking show in red (`agentModeTone`).
  When the agent changes a control itself (`current_mode_update`,
  `config_option_update`), the adapter sends `agent_controls` and the session
  manager records it, so the badge follows.
- **What the user picks** goes after the thread's saved choices and after a
  `/clear` under way (`pick`). After the latest pick the adapter always reports
  what the agent is on (`agent_controls`, `agent_model`), and so it does for a
  saved choice the agent takes late, unless the user has picked since.
- **Models**: from a config option in the `model` category, or Gemini's older
  `models` field with `session/set_model` (removed from the protocol, still
  used by Gemini CLI).
- **Grove's tools**: agents that declare `mcpCapabilities.http` get the
  address. Every other agent gets a stdio server to start, since stdio is
  the transport every ACP agent must support
  ([session setup](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/session-setup.mdx)).
  That server is Grove's own executable in Electron's Node mode
  (`ELECTRON_RUN_AS_NODE=1`) running `mcp-stdio-bridge.js`, which forwards
  each message to the HTTP server with the conversation's token
  (`adapters/mcp-bridge/`). electron-builder unpacks the script from
  app.asar, and `scripts/smoke-deps.mjs` checks the packaged app runs it.
  The HTTP server asks the adapter about every call (`groveToolGate`), so
  the deny rules hold and the Preview tools that act ask, whether the agent
  sent a permission request or not. When it did, the yes is matched to the
  call by the tool and all of its arguments, and is good for one call
  (`grove-approvals.ts`). A call that waits keeps the agent's client going
  with progress notes. A server counts as connected from the agent's first
  request to it, not from being offered (`mcpStatus`).
- **Folder trust** (`projectTrust`, `gemini-settings.ts`): Gemini CLI starts
  no MCP server and reads no project settings in a folder it doesn't trust,
  and over ACP it doesn't ask. Grove reads its own answer when it has one,
  and otherwise asks through `project-trust.ts` before the thread starts it
  with `GEMINI_CLI_TRUST_WORKSPACE`. It never writes Gemini CLI's files.
  A `.env` file is read as Gemini CLI's dotenv reads it, and any change to
  the file asks again, since most values aren't shown.
- **Sign-in**: done in the agent's own CLI, or with an API key saved in
  Grove. An `auth_required` error keeps the agent's own reason, says which
  command to run, and is remembered (`agentSignIn` in app state) so the next
  draft asks first. An agent with a CLI sign-in can be checked for real
  (`checkSignIn`: a throwaway session in an empty folder); once a check or a
  session gets in, it counts as signed in, not unchecked. A saved key is
  used over the agent's other sign-ins. Gemini CLI keeps to the sign-in in
  its own settings, so when that isn't the key's (`signInMethod`), or it
  turns the session down, Grove calls `authenticate` with the key's method
  (`gemini-api-key`), which Gemini CLI remembers. That also deletes the
  Google sign-in it had, so when it is set to another method the key is
  checked first (`verifyApiKey`): refused, the start fails and says so;
  couldn't be checked, it goes on with Gemini CLI's own sign-in, the thread
  says so, and the next start tries again. OpenCode uses a key it
  saved itself over the variable, so the inline config names Grove's.
- **Install**: Grove never installs anything. A missing agent shows its
  install command with a copy button: the ACP Registry's when it lists an
  npm or Python package for it, else the preset's.
- **Online lists** (`catalogs.ts`): the ACP Registry and models.dev, fetched
  at most once a day while Settings > Privacy allows it and kept in
  userData/catalogs. The registry gives install commands and the list
  under Other agents; models.dev gives each model's context size, so the
  context meter is right before the first reply.
- **Background tasks** (commit messages, branch names, memory notes) run as
  a one-off session with every tool request turned down.
- **Custom agents**: Settings → Agent → Other Agents (ACP). Read at launch.
  Their environment variables (`AcpAgentSetting.env`) can be keys, so main
  encrypts each value as it is typed (`sealSecret`): settings.json and the
  window only hold it encrypted, and it is decrypted when the agent starts.

## Not done yet

- Replying to a denied permission with a message: ACP's reject options carry
  no text, so the reply doesn't reach the agent.
- File system and terminal client capabilities (letting the agent read
  through Grove, or run commands in Grove's terminal).
- `session/close` and `session/list` (titles across restarts).
- Tested against a fake agent in `acp-adapter.test.ts`, not yet against real
  Gemini CLI or Copilot CLI on Windows. OpenCode has been run for real, on
  Linux with a fake OpenRouter (`scripts/acp-spike/`); a Windows run with a
  real key is still to come. Kiro CLI and Antigravity CLI were added from their
  docs and haven't been run at all: check their sign-in, that they ask before
  edits and commands, and that a thread reopens.

## Names

This branch first named single items in the UI (Trails for MCP servers,
Field guides for skills, Saplings for plugins, Nursery for the plugin
marketplace). Main's Settings redesign names Settings sections instead,
each with its plain name under it ("Tool shed" for MCP servers, "Seed
packets" for plugins; see `src/renderer/lib/settings-search.ts`), and keeps
the plain words everywhere else. The merge follows main, so the per-item
names are gone.
