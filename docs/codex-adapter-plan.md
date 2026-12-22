# Codex adapter: Plan

> **Status: not started.** A native adapter for Codex over `codex app-server`,
> next to the Claude Code and ACP adapters. The protocol was tried for real on
> Linux with Codex CLI 0.179.0, no sign-in and a fake model server. Nothing has
> been tried on Windows, which is the only platform Grove ships on, so phase 0
> comes first and can stop the rest.

## Why, when Codex already works

Codex runs in Grove today through the `codex-acp` wrapper, as an ACP agent
(`docs/acp-adapter-plan.md`). Grove's ACP adapter has `rewind`, `usage` and
`compact` off, so on Codex a rewind starts the agent afresh, the status bar has
no plan usage, and there is no Compact.

`codex app-server` is the interface OpenAI documents for building Codex into
another app ([docs](https://developers.openai.com/codex/app-server)), and Orca
uses it for its Codex chats
([source](https://github.com/stablyai/orca/tree/322d64476b12a7b7ad8559e249ed62ca782b762d/src/main/codex)).
It gives Grove:

| | `codex-acp` in Grove today | App-server |
|---|---|---|
| Rewind | Starts a new conversation | Keeps the turns before the rewind point |
| Plan usage | None | `account/rateLimits/read` |
| Message into a running turn | Queued for the next turn | `turn/steer` |
| Compact | None | `thread/compact/start` |
| Who decides approvals | Depends on what the wrapper asks | Grove, set per thread |

**The case against.** It is a second protocol to keep up with, and
`codex --help` still marks `app-server` as experimental. Some of the gap could
be `codex-acp` features Grove doesn't use: that hasn't been checked, and phase 0
does. If the wrapper can do rewind and approvals well enough, stop there.

## What was tested

Real CLI 0.179.0 on Linux, driven over stdio.

| Check | Result |
|---|---|
| Handshake (`initialize`, then `initialized`) | Works |
| Grove's `JsonRpcConnection` as it is | Fails: Codex leaves `jsonrpc` out of its messages and `rpc.ts` rejects those lines |
| Same, with that check relaxed | Works; Codex accepts the `jsonrpc` field Grove sends |
| Approve and decline a command, decline a patch | Works |
| Change the approval policy on a later turn | Works |
| `thread/resume` in a new process | Works; earlier turns and instructions are kept |
| `thread/resume` for a missing thread | Error: `no rollout found for thread id ...` |
| `thread/fork` with `lastTurnId`, in a new process | Works; the model got the first turn and not the second |
| `turn/steer`, `turn/interrupt` | Work |
| Grove-style MCP server over HTTP with a bearer token, passed in `thread/start` `config` | Works |
| `developerInstructions` | Reach the model |
| `model/list` without signing in | 12 models |

**Not tested:** Windows, Codex's Windows sandbox, signing in, real plan figures,
images, questions (`item/tool/requestUserInput`), compaction, sub-agents.

## Approvals

This is the part to get right: Grove's Ask, Edit and Read-safe modes only mean
something if Codex asks before it acts.

What Codex asked about, over six shell commands (reads and writes inside and
outside the folder, `node -e`, `curl`) and one patch:

| `approvalPolicy` + `sandbox` | Commands | Patch |
|---|---|---|
| `untrusted` + `read-only` or `workspace-write` | Asked for all 6 | Asked |
| `on-request` + `read-only` | Never asked; writes failed in the sandbox | Asked |
| `on-request` + `workspace-write` | Never asked | Never asked |

**Choice: `untrusted` + `workspace-write`, with `approvalsReviewer: 'user'`**, set
on every `thread/start`, `thread/resume` and `thread/fork` so the user's
`config.toml` can't loosen them. Each request goes through `decideToolCall`
(`tool-policy.ts`), then `onPermissionRequest`, as for ACP agents.

Orca's Ask uses `on-request` + `read-only`
([source](https://github.com/stablyai/orca/blob/322d64476b12a7b7ad8559e249ed62ca782b762d/src/shared/agent-launch/permissions/codex-permission-policy.ts)).
Don't copy it: commands would run without Grove seeing them first.

Things the tests turned up:

- **The user's own Codex rules skip Grove.** With `prefix_rule(["touch"], allow)`
  in `CODEX_HOME/rules`, the command ran with no request. Grove can't stop that,
  so reuse the ACP adapter's `warnIfUnasked` notice.
- **A command can ask twice.** Codex runs an approved command in its sandbox. If
  that fails it asks again: "command failed; retry without sandbox?". Every
  `git commit` in a worktree does this, as the git data is in the main checkout,
  and adding `.git` to `writable_roots` didn't help. An allow rule or Always
  allow covers both requests. After a one-off Allow, or Read-safe's own
  approval, the second one is put to the user, worded as leaving the sandbox.
- **Match rules on the real command.** Requests carry
  `/bin/bash -lc 'cat a.txt | head -3'`. Unwrap it for rules and Read-safe, and
  if it doesn't unwrap exactly, keep the whole string so it asks. Don't use
  Codex's own `commandActions`: for that command it listed only `cat a.txt`.
- **Never send `acceptWithExecpolicyAmendment`.** For `git status && touch x` it
  offered to allow `git status` from then on. Always allow stays in Grove.
- **A patch request has no diff.** It only has an `itemId`. The files and diffs
  are in the `item/started` event before it, so keep those by id. If it is
  missing, ask with no path, so Edit mode can't approve it.
- **MCP tool approvals come as elicitations**, marked
  `_meta.codex_approval_kind: "mcp_tool_call"`. Send them to `decideToolCall` as
  tool calls, not to `onElicitation`. Tools with `readOnlyHint` aren't asked about.
- **A denial loses its message.** The model only sees "rejected by user". Send the
  user's words after it with `turn/steer`.

Unknown requests from Codex get "method not found", and unknown approval kinds
are declined.

## How it maps to Grove

| Grove | App-server |
|---|---|
| `start` | Spawn `codex app-server` through `spawnProcess`, handshake, then `thread/start` |
| `resumeSessionId` | `thread/resume`; "no rollout found" becomes `ResumeNotFoundError` |
| `resumeAtUuid` | `thread/fork` with `lastTurnId`. Stamp every assistant event's `uuid` with its turn id and `findRewindForkPoint` works as it is |
| `sendMessage`, `interrupt` | `turn/start`, `turn/interrupt` |
| `getModels`, `setModel` | `model/list` (skip `hidden`), `model` on the next `turn/start` |
| Reasoning control | Each model's `supportedReasoningEfforts` |
| `appendSystemPrompt` | `developerInstructions`, on new threads only |
| Grove's memory, follow-up and Preview tools | `grove-mcp-http.ts`, passed as `config.mcp_servers` |
| `getContextTokens`, context size | `thread/tokenUsage/updated` (`last`, `modelContextWindow`) |
| `getUsage` | `account/rateLimits/read` |
| `generateText` | An `ephemeral` thread, every request declined |
| `checkSignIn` | `account/read`; the user signs in with `codex login` |

Fork, not `thread/revert`: revert also worked, but it changes the original
thread, while Grove already treats a rewind as a fork into a new provider
session. Grove's checkpoints still restore the files.

`toolView` comes from the item type: `commandExecution` is `shell`, `fileChange`
is `edit`, `mcpToolCall` fills `mcp`, `webSearch` is `web_search`.

## Code

```
src/main/adapters/json-rpc.ts    moved from acp/rpc.ts, with an option to accept
                                 messages without `jsonrpc` (ACP stays strict)
src/main/adapters/codex/
  codex-adapter.ts               the adapter and its query handle
  protocol.ts                    only the types Grove uses, copied from
                                 `codex app-server generate-ts`, version noted
  mapping.ts                     items to events and ToolViews, command unwrapping
  fake-codex.test-fixture.mjs    a scripted app-server, like fake-acp-agent
```

- Uses the user's own `codex`. Grove doesn't bundle it.
- Minimum version 0.179.0, the one tested. Orca allows 0.136.0; lower ours only
  after testing.
- `experimentalApi` stays off. Start, resume, fork and turns worked without it.
- Requests time out (30 seconds, as Orca does), except turns waiting on the user.
- `stage: 'alpha'`, so it is off until turned on in Settings > Agents. `codex-acp`
  keeps working, and existing threads stay on it.
- Aim for about the ACP adapter's size (1,500 lines). Orca's Codex folder is
  about 75,000 lines, much of it for shared servers and history syncing that
  Grove doesn't need.

## Phases

0. **Windows check.** A script in `scripts/codex-spike/` that repeats the tests
   above on Windows with a real sign-in: the launch through npm's `.cmd` shim, the
   approval table, how PowerShell commands are worded, whether the sandbox needs
   setup, a commit in a worktree. Also try `codex-acp` on the same list. **Stop
   if** `untrusted` doesn't ask for every command, or `codex-acp` is close enough.
1. **First version, alpha.** Threads, turns, approvals, models and reasoning,
   resume, rewind, Grove's tools, background text, sign-in check, stop.
2. **Plan usage**, then steering, images, questions and compaction.
3. **If wanted:** several Codex accounts (one `CODEX_HOME` each, like
   `claude-accounts.ts`), skills on and off, sub-agents.

Plan usage leads phase 2 because of automations (PR #350): its gate lets work
through when an agent reports no plan figures, so until then only the thread cap
and Pause hold back automations that run on Codex.

## Tests

- Mapping and unwrapping: pure functions, with items recorded from the real CLI.
- Against the fake app-server: each mode's approvals, the second sandbox request,
  a patch with no earlier item, MCP approvals, an unasked command, resume not
  found, rewind, a process that dies mid-turn.
- `json-rpc.ts`: ACP still rejects a message without `jsonrpc`.

## Open questions

1. **Sandbox:** `workspace-write` means a second prompt on each commit.
   `danger-full-access` asks once, but a command the user's own Codex rules allow
   then runs with no prompt and no sandbox. Suggested: `workspace-write`.
2. **Plan mode:** leave it out at first, as for ACP agents? Codex has a
   `collaborationMode` for turns, but it isn't in the stable types. Suggested:
   leave it out.
