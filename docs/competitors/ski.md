# SKI (justski.it): gap analysis

Checked 17 December 2026, from SKI's website only ([home][home], [pricing][pricing], [Windows][windows], [privacy][privacy]). Nobody here has run SKI, so everything said about it below is the company's own claim. Grove Bench's side comes from this repository.

## What SKI is

- "The voice-first coding harness for your Mac" ([home][home]). You talk to your agents and they talk back. Typing works too.
- macOS, and Windows 10 (2004+) or 11, x64. Linux is a waiting list ([home][home], [windows][windows]).
- Agents: Claude Code, Codex, Cursor, OpenCode, Antigravity and pi ([pricing][pricing]).
- A branch and worktree per chat, live diffs, PRs "by voice" ([home][home]).
- A "Hub" that answers "where do things stand?" across projects, and "chains" where one agent plans and another builds ([home][home]).
- Text is free with no limit. Voice uses credits: Free has 300 a month and 2 voice sessions at once, Pro is $20 a month for 2,000 credits and 12 sessions ([pricing][pricing]).
- Needs an account (Google or email link). Voice goes through SKI's server to Google's Gemini API and Vertex AI and, they say, isn't stored. Usage analytics are on by default ([privacy][privacy]).
- The Windows installer isn't code-signed yet, same as ours ([windows][windows]).

## Side by side

| Area | SKI (their claim) | Grove Bench today | Gap for us? |
| --- | --- | --- | --- |
| Platforms | macOS and Windows | Windows only (`TODO.md`, Platform) | Yes, already tracked |
| Agents built in | Claude Code, Codex, Cursor, OpenCode, Antigravity, pi | Claude Code; Gemini CLI, Copilot CLI and OpenCode over ACP; any other ACP agent added by hand (`docs/help/settings.md`) | Small: Codex, Cursor, Antigravity, pi have no preset |
| Worktree per thread | Yes | Yes | No |
| Live diff | Yes | Changes tab keeps up as the agent works (`docs/help/changes-tab.md`) | No |
| PRs | "Open the PR" by voice | Create PR, PR actions, CI and review watching | No, apart from voice |
| Voice input | Core of the product, multilingual | None (`TODO.md`, "Voice dictation in the prompt") | Yes |
| Spoken replies and alerts | Speaks results and "needs you" | Desktop notifications and a taskbar badge; nothing is spoken | Yes |
| Cross-project status | Hub gives one spoken answer | Agent Monitor and Board show every thread's state, but nothing sums it up | Partly |
| Plan with one agent, build with another | "Chains", one command | Plan approval, then a manual agent switch (`docs/help/thread-tab.md`) | Yes |
| Risky actions | "Routine work runs. Destructive work asks." | Ask, Plan, Auto (Claude's classifier), Read-safe, allow/deny rules | No |
| Price | Text free forever, voice paid | Free, source-available (FSL-1.1-MIT, `LICENSE`) | No |
| Account and cloud | Account required; voice and some text features go to Google via SKI | No account; content only goes to the agent's own provider | We are ahead |
| Checkpoints and rewind | Not mentioned | Per-turn checkpoints, rewind | We are ahead, or they don't say |
| Preview and browser tools | Not mentioned | Preview tab, agent browser tools | Same |
| Project memory | Not mentioned | Memory notes, auto-save, compaction | Same |
| Usage and cost | Voice credits only | Usage ledger across threads and models | Same |
| Terminal per thread | Not mentioned | PTY terminal per thread | Same |

"Not mentioned" means only that the website doesn't say. SKI may still have it.

## Gaps worth acting on

Ranked by value for effort.

1. **Spoken alerts (cheap, private).** Read out a short line when a thread finishes or needs you, with the system's own voices (`speechSynthesis`), so nothing leaves the machine. This is the part of SKI's pitch that doesn't need a cloud: "you hear the moment any of them needs you" ([home][home]). To check: that Electron on Windows lists the installed voices and speaks offline.
2. **Plan with one agent, build with another.** Add a choice to the plan-approval block that hands the approved plan to another agent or model. The pieces exist: plan mode, plan approval and `switchAgent`. The open TODO on handoff size (`agent-handoff.ts` cuts the transcript at 32,000 characters) matters less here, since only the plan needs to move.
3. **Voice dictation in the prompt.** Chromium's `webkitSpeechRecognition` fails with a "network" error in Electron, because it relies on Google's speech service and key ([Chromium-dev thread][chromium-speech], [Qiita][qiita-speech]). So a real feature needs a speech service the user picks, or a local engine. A free first step: Windows' own voice typing (`Win+H`) types into any text field, using Microsoft's online speech service ([Microsoft Q&A][ms-winh], [TweakTown][tweaktown-winh]). Check it works in the prompt, then say so on the prompt editor help page.
4. **Cursor and pi presets.** Both speak ACP: Cursor CLI through `agent acp` ([Cursor docs][cursor-acp]) and pi through `pi-acp` ([Zed's ACP page for pi][zed-pi]). They should already work as custom agents; test them, then add presets next to the planned Antigravity one.
5. **Status digest.** One short written summary across all projects: what finished, what needs you, which PRs are failing. It can be built from the data the Board and Agent Monitor already have, with no model call. Lower value than 1 to 4.
6. **macOS.** Already tracked. Worth noting that SKI covers both Mac and Windows, so Windows-only is no longer a reason to pick us over them.

## Gaps not worth chasing (for now)

- **A full voice-first loop** (real-time talkback, intent rebuilding from messy speech, mishearing repair). It needs a paid real-time voice service and an account system, which is why SKI charges for voice. It also cuts across our rule that a thread's content only goes to a provider the user picked (`TODO.md`, "Text generation without a coding agent"). Their own FAQ says talking is "often" slower than typing; their case is that you stop reading output ([home][home]). Spoken alerts (gap 1) get most of that benefit.
- **"One voice for all chats"** (a single voice that routes requests to the right chat). Experimental and off by default even in SKI ([privacy][privacy]).
- **Community gallery, referrals, Mac notch UI.** Not roadmap items for a Windows tool.

## Counterpoints and things to watch

- SKI's FAQ aims at tools like ours: "They orchestrate by clicking." ([home][home]). Their bet is that the limit is your attention, not the agents.
- With text free forever, price isn't a lever against them. Our differences are no account, no cloud in between, and the source being available.
- They claim "#1 Product of the Day" on Product Hunt ([home][home]). A launch-day signal, not proof of lasting use.
- The company name differs between pages: the site footer says Pattern AI Labs, the privacy policy says Nexbillion Labs Private Limited, Kerala, India ([home][home], [privacy][privacy]).
- Their marketing screenshot shows `src-tauri/src/panel.rs` and `NotchBar.svelte` ([home][home]). That hints at Tauri and Svelte, so likely a smaller install than Electron. An inference from a picture, not a fact.

## Sources

- SKI home page: [justski.it][home]
- SKI pricing: [justski.it/pricing][pricing]
- SKI on Windows: [justski.it/windows][windows]
- SKI privacy policy: [justski.it/privacy][privacy]
- Speech recognition in Electron: [Chromium-dev thread][chromium-speech], [Qiita write-up][qiita-speech]
- Windows voice typing: [Microsoft Q&A][ms-winh], [TweakTown][tweaktown-winh]
- Cursor CLI and ACP: [Cursor docs][cursor-acp]
- pi and ACP: [Zed][zed-pi]

[home]: https://justski.it/
[pricing]: https://justski.it/pricing
[windows]: https://justski.it/windows
[privacy]: https://justski.it/privacy
[chromium-speech]: https://groups.google.com/a/chromium.org/g/chromium-dev/c/RBZXqc0Zvmc
[qiita-speech]: https://qiita.com/akameco/items/b507d50e22b2e56e8827
[ms-winh]: https://learn.microsoft.com/en-us/answers/questions/5652137/how-to-turn-on-speech-to-text-windows-key-h-does-n
[tweaktown-winh]: https://www.tweaktown.com/guides/11495/windows-11-already-has-a-voice-typing-tool-and-it-is-the-one-most-people-are-not-using/index.html
[cursor-acp]: https://cursor.com/docs/cli/acp
[zed-pi]: https://zed.dev/acp/agent/pi
