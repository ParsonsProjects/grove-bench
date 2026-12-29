# Control API: Plan

> **Status: draft, not started.** Grove grows a trigger type each time a source matters (timing, follow-ups, a GitHub label that was built and taken out). This plan stops that: Grove offers one local way for other programs to drive it, and triggers live outside it. Grove stays the place work runs and is limited; it never needs to know what Linear, Jira or a webhook is.

Assumed use, as in `docs/inbox-plan.md`: a Claude subscription, the laptop on, one person. The files below that `main` doesn't have yet (`docs/inbox-plan.md`, the automation gate, the follow-up trigger) come with #350.

## The problem

1. **Every source is a new feature.** "Start a thread with skill X when a Linear ticket gets label Y" means Linear code in Grove, then the same again for Jira, Sentry or a CI failure. The GitHub label trigger showed the cost: a poller, a trust model and hidden-text stripping for one source, taken out after many review rounds.
2. **Only the window can act.** Adding an automation, starting a thread with a skill, or changing a thread's model are all clicks. A script, another tool or an agent can't do any of it.

## What already exists

| Part | Where | What this plan uses it for |
|---|---|---|
| Grove's tools over MCP HTTP: 127.0.0.1, a free port, a bearer token per query, Host checked against DNS rebinding | `adapters/grove-mcp-http.ts` | The transport and its safety checks |
| Tool definitions: a zod shape and a `run`, defined once | `adapters/grove-tools.ts` (`grove-memory`, `grove-followups`, `grove-preview`) | How control actions are defined |
| Thread start from a setup (project, skill, prompt, agent, model, follow-up) | `draftStore.startThreadFor` (renderer) | The one start path: an API start goes through it |
| Main asks the window to start due runs | `SKILL_SCHEDULE_DUE`, `skill-schedules.ts` | The pattern for main handing an action to the window |
| The gate: Pause, the cap on threads at once, plan limits per account | `shared/automation-gate.ts`, `stores/automationGate.svelte.ts` (renderer) | Applies to every start from outside |
| Automations, follow-ups and their loop guard | `skill-schedules.ts`, `follow-ups.ts` (`fromAutomation`, `automation-threads.json`) | What the API reads and changes |
| Model, mode and control changes | `AGENT_SET_MODEL`, `AGENT_SET_MODE`, `AGENT_SET_CONTROL` | Thread actions |
| One copy of the app | `requestSingleInstanceLock`, `second-instance` in `index.ts` | A second launch hands over; the CLI must not start a second Grove |

## The design

### One set of actions, one transport

- **Actions are defined once**, as `grove-tools.ts` defines tools: a name, a zod input shape, a description and a `run`. A new file, `control-actions.ts`.
- **They are served as one MCP server, `grove-control`**, over the same Streamable HTTP code as `grove-mcp-http.ts`, but long-lived: one server for the app, started when the setting is on, not one per agent query.
- **The CLI is a thin MCP client.** `grove <action> --flag value` (for example `grove followup add --project grove-bench --tag linear:agent-ready --title "…"`) reads the address from the control file and its token from the `GROVE_CONTROL_TOKEN` environment variable, calls the tool and prints the result as JSON. Scripts and schedulers (Windows Task Scheduler, n8n, a cron job) use the CLI. Agents and MCP-aware tools connect to `grove-control` directly.
- **No REST API besides it** in v1. MCP is already bundled and gives schemas and descriptions for free. A second transport can come later if a caller can't speak MCP.

### What main does and what the window does

Starting a thread and the gate live in the renderer, so an action that starts or limits work is **handed to the window**, as due runs are (`SKILL_SCHEDULE_DUE`): main sends it and awaits the answer, with a timeout. With no window (Grove starting, or closed), such an action is refused with "Grove Bench isn't open", never queued unseen. Closing to the tray keeps the window, so it still works then.

Actions that only read or change saved data (list, add a follow-up, edit an automation) run in main, as the IPC handlers do now, and tell the window as they do now (`FOLLOW_UPS_CHANGED`, `SKILL_SCHEDULES_CHANGED`).

Moving the gate into main would let main start threads without the window, but it's a large change with little gain while Grove only runs with its window. Left for later.

### The actions (v1)

| Group | Action | Notes |
|---|---|---|
| Read | `projects_list`, `threads_list` (status, project, model, started by), `automations_list`, `followups_list`, `gate_status` | No side effects |
| Follow-ups | `followup_add` (project, title, details, priority, **tags**, **source**), `followup_done`, `followup_close` | The main way in for triggers: see below |
| Automations | `automation_save` (create or edit, the same fields as the form), `automation_pause`, `automation_resume`, `automation_delete`, `automation_run_now` | Same validation as the form (`skill-schedule-schema.ts`) |
| Threads | `thread_start` (project, prompt, skill, agent, model, mode, branch), `thread_send`, `thread_set_model`, `thread_set_mode`, `thread_stop` | `thread_start` goes through the gate |
| Gate | `automations_pause`, `automations_resume` | The title bar's Pause |

### Triggers live outside: tags on follow-ups

The way a source starts work is to **add a follow-up**, not to start an agent:

1. A follow-up gains `tags?: string[]` (free text, such as `linear:agent-ready`) and `source?: { name: string; url?: string; id?: string }`, shown on its card. Grove reads neither: they are for matching and for you.
2. The follow-up trigger gains an optional tag: **Follow-up** with tag `linear:agent-ready` starts that automation's skill only for follow-ups that have the tag. Priority still applies.
3. An adapter (a script, a scheduled job, a relay for webhooks) turns "ticket got label X" into `grove followup add … --tag …`. An item Grove has seen before is never added twice (**Seen items**, below), so a poller can run every few minutes.

**Seen items.** Grove keeps every `source.id` it has taken, by project and source name, apart from the follow-ups themselves. `followup_add` with one it has seen adds nothing and returns `existing`, with the follow-up's state (open, done, closed or removed). Checking only open follow-ups isn't enough: an agent marks its follow-up done when the work is on a branch, while the ticket stays open and labelled until the PR merges. Today's title check covers that for two weeks (`endedLately` in `follow-ups.ts`), and not at all once the ticket is renamed or the follow-up is removed, so the next check would start the work again. To do an item again, **Reopen** its follow-up and start it yourself; an adapter that means new work on the same ticket sends a new id (the ticket's id and what changed). Ids are small, so they are kept until the project is removed from Grove.

That keeps one path for automatic work: the drawer shows what came in, the queue shows what waits, and the cap, plan limits, Pause and the loop guard all apply. `thread_start` exists for callers that want a thread now, and it goes through the gate too.

### Who can call it

- **Off by default.** Settings › Automations: **Let other programs control Grove Bench**, with what that allows.
- **Loopback only**, with the Host check of `grove-mcp-http.ts`.
- **A token for each caller, made by you.** In Settings you name the caller (`linear-to-grove`) and pick what it may do; Grove shows its token once and keeps only a hash of it. You give it to the program as an environment variable, or in Windows Credential Manager. Each can be revoked on its own. `%APPDATA%\grove-bench\control.json` holds only the port, never a token.
- **Three scopes**: `read` (the Read group only), `add` (Read, and `followup_add`) and `full`. An adapter needs `add` and nothing more: with it, a program can queue work but not start a thread, change an automation or lift Pause.
- **This is not a wall against your own agents.** An agent in a Grove thread runs as you, so it can read any file or environment variable you can, and a token kept in a file by default would hand every thread the way to start more. Not writing one anywhere makes it harder to come by, and `add` limits what a leaked one does: at most, follow-ups that an automation starts within the cap, the plan limits and Pause. Only make a `full` token for something you run by hand, and don't keep it where threads run. The setting's help says this in as many words.
- **Every call is logged** (`control.log`, rotated like the app log): when, the caller's name (from its token, not the client name MCP sends, which anyone can set), the action and whether it was allowed.
- **Threads started through it say so**: the thread's header shows **Started by `<caller>`** as it shows an automation's chip, and they count as automation threads for the cap and the loop guard, so what they leave doesn't start more automatically.
- **Text from callers is your instruction.** Grove doesn't strip or wrap it: it can't know the format, and choosing what a source sends is the adapter's job, which you wrote or picked. The help says so plainly.
- **Grove doesn't give its agents `grove-control`.** You can add it to an agent yourself, with a token. A thread able to start threads is a loop and a way round the cap's intent.

### Adapters: anyone can write one, often with an LLM

The control API is small on purpose, so that a person (or an agent working for one) can connect a platform Grove has never heard of in an afternoon. That puts the hard parts in code nobody reviews closely, so Grove spells out what an adapter must do and checks what it can.

**The contract.** An adapter that brings work in:

1. **Adds follow-ups, never threads.** It calls `followup_add`; an automation decides what starts. `thread_start` is for callers that mean "now", not for sources.
2. **Gives each item a stable `source.id`** (the platform's own id, not its title or number, which change), so polling every few minutes adds nothing twice, even once the work is done (**Seen items**, above).
3. **Picks items by something a person controls**: a label, an assignee, a status a person sets. Never "every new ticket": tickets are often written by customers or outsiders, and everything an adapter adds is read as your instruction. This is the only gate, so the help and the skill below say it plainly.
4. **Tags with `<platform>:<what picked it>`**, such as `linear:agent-ready` or `sentry:assigned-to-me`, so automations can match it and you can see where it came from.
5. **Keeps keys out of the file**, Grove's token included: an environment variable, or Windows Credential Manager. Never in the script, never in the follow-up.
6. **Handles the platform's limits**: pagination, rate limits (back off on 429), and a clear message on a bad key.
7. **Supports a dry run**: with `--dry-run` it prints what it would add and calls nothing that changes data.
8. **Fails loudly and changes nothing on error**: an exit code other than 0 and one line saying why, so whatever runs it can show that it stopped.

**What Grove checks.** `followup_add` refuses a call without a `source.id` from a non-person caller, a tag that isn't `name:value`, and details over the limit, each with a message that says how to put it right. `grove followup add --dry-run` validates without saving. Follow-ups an adapter added show their source and tags in the drawer, so the first run can be checked before an automation acts on them.

**A skill that writes adapters.** Grove ships a skill, `write-source-adapter`, that any agent in a thread can use: "connect Sentry issues assigned to me to Grove". It carries the contract above, the Linear example (appendix), the `grove-control` tool schemas and a checklist the agent works through before it's done: dry run passes, `source.id` is stable, the filter is one a person controls, no key in the file, and how to schedule it. It writes the adapter into a folder you choose, not into a project's code.

**Two ways to bring work in**, both supported:

| | An adapter script | A timed automation with the platform's MCP server |
|---|---|---|
| Code | A small script, often generated | None: a skill that looks for work and calls `followup_add` |
| Cost per check | Nothing | Plan usage on every run |
| Who picks the items | Fixed rules in code | The agent, each time |
| Needs | Node (or any language), a scheduler, a key | The platform's MCP server set up in the agent |
| Fits | Frequent checks, exact rules | Platforms with an MCP server, rare checks, fuzzy rules ("anything that looks like a bug in auth") |

### Not in this plan

- **Webhooks.** A desktop app has no public address. A webhook source needs a relay (a tunnel, or a small cloud function that adds the follow-up through a tunnel) or a poller. Where "laptop closed" matters, a cloud tool fits better: Linear's agent delegation sends an `AgentSessionEvent` when a ticket is delegated ([Linear](https://linear.app/developers/agent-interaction)), and Claude Code's cloud scheduled tasks start from a schedule, an API call or a GitHub event ([Claude Code](https://code.claude.com/docs/en/routines)).
- **Adapters shipped in Grove.** Examples in `docs/` (a Linear poller in a few lines of TypeScript) are fine; maintained per-source code is what this plan avoids.
- **Code running inside Grove.** pi runs TypeScript extensions in its own process, with your permissions ([pi](https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/docs/extensions.md)). Grove keeps adapters out of process: one that hangs or crashes can't take the app or its threads with it.

## Phases

1. **The server and reads.** `control-actions.ts`, the long-lived `grove-control` server, the setting, the callers' tokens and scopes, `control.json`, the log, the Read group, and the CLI. Proves the transport with nothing that starts work.
2. **Follow-ups in, by tag.** `tags` and `source` on follow-ups (saved, shown, kept when edited), `followup_add` through the API with the seen items and the checks above, `--dry-run`, and the tag on the follow-up trigger in the form. The Linear-label case works end to end with the appendix's script. Then the `write-source-adapter` skill and the adapter contract in the help.
3. **Automations and the gate.** `automation_*` and `automations_pause/resume`.
4. **Threads.** `thread_start` through the window and the gate, then `thread_send` and the model, mode and stop actions. **Started by** on the thread.

Each phase ships on its own; later ones can wait.

## Decisions to make

1. **Can Grove tell its own agents' calls apart?** On Windows it could look up which process owns a connection and refuse one started by its agent host. It costs native code, and an agent can still get round it by having something else make the call (a scheduled task, say). Leaning: not in v1; the scopes limit the damage instead.
2. **Does `thread_start` take a mode that skips asking?** Automations already can (an automation's mode is yours to set). Refusing it for API starts is safer; allowing it matches automations. Leaning: allow it only for the `full` token, logged, and off unless a second setting is on.
3. **CLI name and install.** A `grove` command on PATH needs the installer to add it, or ship it as `GroveBench.exe --control …` handed over through `second-instance`. The second avoids PATH but ties the CLI to the app's start-up time.
4. **Tags: free text or declared?** Free text is simplest; a list of known tags in Settings catches typos in triggers. Leaning: free text, with the form suggesting tags already seen.
5. **Should reads include thread content** (messages, diffs)? Useful for dashboards, but it's your code and conversations. Leaning: not in v1.
6. **Does Grove run adapters itself?** Today each adapter needs its own scheduled job, and with five of them nothing shows that one stopped. Grove could keep a list of **sources**: a command and an interval ("`node linear-to-grove.ts` every 5 minutes"), run out of process with no agent, showing when each last ran, how many items it added and its last error, and stopping while automatic work is paused. For: one place to see every source, no scheduler to set up, keys handed in from Grove's encrypted store (`credentials.ts`). Against: Grove runs code you give it on a timer, which is close to what this plan avoids; a source that hangs needs a timeout and a kill (the agent host's `runInAgentHost` already has both); and it only runs while Grove is open, as scheduled jobs needn't. Leaning: yes, after phase 2, if more than one adapter is in use, with the command shown in full when it's added and each run logged.

## Open questions

- Does any caller need events (a thread finished, a turn needs you) rather than polling `threads_list`? MCP has notifications, but a CLI can't hold them. Possibly a later `grove watch`.
- How does this sit with `docs/projects-plan.md` as projects change?

## Appendix: an example adapter

A Linear poller for phase 2, written against the API as this plan proposes it (`control.json`, a token with the `add` scope, `grove-control`, and `followup_add` with `tags` and `source`), so it won't run until then. It follows the contract except the dry run and backing off on HTTP 429, which a real one would add. Linear details: a personal API key goes in `Authorization` with no `Bearer` ([Linear](https://linear.app/developers/graphql)), and the label filter is from Linear's filtering docs ([Linear](https://linear.app/developers/filtering)). Priority 1 to 4 as urgent, high, normal and low comes from third-party API docs ([sim.ai](https://docs.sim.ai/tools/linear)); Linear's UI calls 3 Medium ([Linear](https://linear.app/docs/priority)).

```ts
/**
 * Linear label -> Grove follow-up adapter (example).
 *
 * Polls Linear for open issues with a label and adds each one to Grove as a
 * follow-up tagged `linear:<label>`. An automation in Grove with the trigger
 * "Follow-up" and tag `linear:agent-ready` then starts its skill for each,
 * within Grove's cap, plan limits and Pause.
 *
 * NOTE: this targets the planned control API (docs/control-api-plan.md),
 * which isn't built yet: `control.json`, the `grove-control` server and the
 * `followup_add` tool's `tags` and `source` fields are as the plan proposes.
 *
 * Run every few minutes (Windows Task Scheduler, cron, n8n), for example:
 *   npx tsx linear-to-grove.ts
 * with LINEAR_API_KEY and GROVE_CONTROL_TOKEN set (from Settings, with the
 * "add" scope).
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// ─── Settings ───

const LABEL = 'agent-ready';
/** The Grove project (as Grove names it) the follow-ups go to. */
const PROJECT = 'grove-bench';
/** Only this Linear team's issues (its key, e.g. ENG). Empty for all. */
const TEAM_KEY = 'ENG';

// ─── Linear ───

interface LinearIssue {
  id: string;
  identifier: string; // ENG-123
  title: string;
  description: string | null;
  url: string;
  priority: number; // 0 none, 1 urgent, 2 high, 3 normal/medium, 4 low
}

const ISSUES_QUERY = `
  query Labelled($filter: IssueFilter) {
    issues(first: 50, filter: $filter) {
      nodes { id identifier title description url priority }
    }
  }`;

/** Open issues with the label, in the team if one is set. */
function issueFilter(): Record<string, unknown> {
  return {
    labels: { name: { eq: LABEL } },
    state: { type: { nin: ['completed', 'canceled'] } },
    ...(TEAM_KEY ? { team: { key: { eq: TEAM_KEY } } } : {}),
  };
}

async function labelledIssues(): Promise<LinearIssue[]> {
  const apiKey = process.env.LINEAR_API_KEY;
  if (!apiKey) throw new Error('Set LINEAR_API_KEY to a Linear personal API key.');
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    // A personal API key goes in Authorization as is, with no "Bearer".
    headers: { 'Content-Type': 'application/json', Authorization: apiKey },
    body: JSON.stringify({ query: ISSUES_QUERY, variables: { filter: issueFilter() } }),
  });
  const body = (await res.json()) as { data?: { issues: { nodes: LinearIssue[] } }; errors?: { message: string }[] };
  if (!res.ok || body.errors?.length) {
    throw new Error(`Linear: ${body.errors?.map((e) => e.message).join('; ') ?? `HTTP ${res.status}`}`);
  }
  return body.data!.issues.nodes;
}

/** Linear's priority as Grove's follow-up priority. */
function grovePriority(p: number): 'high' | 'normal' | 'low' {
  if (p === 1 || p === 2) return 'high';
  if (p === 4) return 'low';
  return 'normal';
}

// ─── Grove ───

interface ControlFile {
  url: string; // http://127.0.0.1:<port>/mcp/grove-control
}

/** Where Grove writes its control address, once the setting is on. */
async function readControlFile(): Promise<ControlFile> {
  const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  const file = path.join(appData, 'grove-bench', 'control.json');
  try {
    return JSON.parse(await readFile(file, 'utf8')) as ControlFile;
  } catch {
    throw new Error(`No ${file}: is Grove Bench open, with "Let other programs control Grove Bench" on?`);
  }
}

async function connectToGrove(): Promise<Client> {
  const token = process.env.GROVE_CONTROL_TOKEN;
  if (!token) throw new Error('Set GROVE_CONTROL_TOKEN to a token with the "add" scope, from Grove Bench\'s settings.');
  const { url } = await readControlFile();
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'linear-to-grove', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

// ─── Run ───

async function main(): Promise<void> {
  const issues = await labelledIssues();
  if (issues.length === 0) return;

  const grove = await connectToGrove();
  try {
    for (const issue of issues) {
      // Safe to repeat every poll: Grove adds nothing for a source id it has
      // seen before, even once that follow-up is done.
      const result = await grove.callTool({
        name: 'followup_add',
        arguments: {
          project: PROJECT,
          title: `${issue.identifier}: ${issue.title}`,
          details: `${issue.description ?? '(No description.)'}\n\n${issue.url}`,
          priority: grovePriority(issue.priority),
          tags: [`linear:${LABEL}`],
          source: { name: 'Linear', id: issue.id, url: issue.url },
        },
      });
      if (result.isError) console.error(`${issue.identifier}: Grove refused it:`, result.content);
      else console.log(`${issue.identifier}: added or already there`);
    }
  } finally {
    await grove.close();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
```
