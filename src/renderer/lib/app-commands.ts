/**
 * What the command palette (Ctrl+K) can do now. Each command goes the way
 * its button, menu or key does, so what those ask first is still asked. One
 * that can't be done now is left out, never listed off.
 *
 * Nothing here pushes, merges, commits or rewrites: the Git commands only
 * open the place where you do that yourself.
 *
 * With nothing typed, Enter runs the first one, so in every state that is
 * one that changes nothing: a panel, the setting in use, Rename, the finder.
 */
import type { Command } from './commands.js';
import { allPages } from './finder-pages.js';
import { goHome } from './go-home.js';
import { goInHistory } from './go-in-history.js';
import { interruptTurn } from './interrupt-turn.js';
import { ipcErrorText } from './mcp-errors.js';
import { hasAgentReply, VIEW_MODE_LABELS } from './message-view.js';
import { nextBranchStep, openNextStep } from './next-step.js';
import { openPanel } from './open-panel.js';
import { focusMessageBox } from './return-focus.js';
import { SETTINGS_INDEX } from './settings-search.js';
import { threadWorking } from './thread-working.js';
import { addProjectStore } from '../stores/addProject.svelte.js';
import { agentModelsStore } from '../stores/agentModels.svelte.js';
import { agentMonitorStore } from '../stores/agentMonitor.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { gitRequestStore } from '../stores/gitRequests.svelte.js';
import { goalStore } from '../stores/goals.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
import { threadActionsStore, type ThreadAction } from '../stores/threadActions.svelte.js';
import type { HistoryStep } from '../stores/threadHistory.svelte.js';
import { threadItemsStore } from '../stores/threadItems.svelte.js';
import { usageReportStore } from '../stores/usageReport.svelte.js';
import { ACTIVITY_VIEW_MODES, AGENT_CONTROL_PREFIX, CONTROL_IDS, type ControlDescriptor, type GroveBenchSettings } from '../../shared/types.js';

type Thread = NonNullable<typeof store.activeSession>;

/** Every command that can be run now. Read inside a $derived: it follows the
 *  stores it reads. */
export function allCommands(): Command[] {
  const thread = store.activeSession;
  // A thread that isn't connected shows no header or message box: only what
  // its row in the sidebar does can be done to it.
  const live = !!thread && thread.status !== 'stopped';
  return [
    ...(live ? threadCommands(thread) : []),
    ...(thread ? menuCommands(thread.id, live) : []),
    ...(live ? agentCommands(thread) : draftShows() ? draftAgentCommands() : []),
    ...(live && !thread.noGit ? gitCommands(thread.id) : []),
    ...goToCommands(),
    ...appCommands(),
  ];
}

/** The new thread not started yet is what the main pane shows. The board
 *  goes over it. */
const draftShows = () => draftStore.visible && !boardStore.open;

// ─── This thread ───

const PANELS = [
  { tab: 'changes', label: 'Changes', key: 'Alt+2', keywords: 'diff files edits review commit stage uncommitted', git: true },
  { tab: 'checkpoints', label: 'By turn', key: 'Alt+3', keywords: 'undo checkpoint rewind history changes', git: true },
  { tab: 'terminal', label: 'Terminal', key: 'Alt+4', keywords: 'shell console command line' },
  { tab: 'preview', label: 'Preview', key: 'Alt+5', keywords: 'browser web page app' },
  { tab: 'pr', label: 'Branch and PR', key: 'Alt+6', keywords: 'pull request github checks comments push', git: true },
  { tab: 'files', label: 'Files', key: 'Alt+7', keywords: 'attachments images made' },
] as const;

function threadCommands({ id, noGit }: Thread): Command[] {
  const group = 'This thread';
  const openTab = messageStore.getActiveTab(id);
  const files = threadItemsStore.get(id)?.files.length ?? 0;
  const view = messageStore.getViewMode(id);
  const offer = goalStore.offer(id);
  // The goal's card is over the chat, so that comes back if it's covered.
  const goal = (action: () => void) => () => { messageStore.showThread(id); action(); };
  return [
    // Without git the panels about changes only say why they are empty.
    ...PANELS.filter((p) => !(noGit && 'git' in p) && (p.tab !== 'files' || files > 0)).map((p): Command => ({
      id: `thread:panel:${p.tab}`, label: p.label, group, keywords: p.keywords, shortcut: p.key, current: openTab === p.tab,
      run: () => openPanel(id, p.tab),
    })),
    ...(openTab === 'activity' ? [] : [
      { id: 'thread:back', label: 'Back to the thread', group, keywords: 'chat close panel', shortcut: 'Alt+1', run: () => backToThread(id) } satisfies Command,
    ]),
    ...ACTIVITY_VIEW_MODES.map((mode): Command => ({
      id: `thread:view:${mode}`, label: `Thread view: ${VIEW_MODE_LABELS[mode]}`, group, keywords: 'show hide tool calls', current: view === mode,
      run: () => messageStore.setViewMode(id, mode),
    })),
    { id: 'thread:skills', label: 'Skills in this thread', group, run: () => skillsPanelStore.showThread() },
    ...(offer === 'show' ? [
      { id: 'thread:goal:show', label: 'Show the thread goal', group, run: goal(() => void goalStore.setHidden(id, false)) } satisfies Command,
    ] : []),
    ...(offer === 'add' ? [
      { id: 'thread:goal:add', label: 'Add a goal…', group, run: goal(() => { goalStore.editRequest = id; }) } satisfies Command,
    ] : []),
    ...(offer === 'add' && hasAgentReply(messageStore.getMessages(id)) ? [
      { id: 'thread:goal:write', label: 'Write a goal from the thread', group, run: goal(() => void goalStore.refresh(id)) } satisfies Command,
    ] : []),
  ];
}

/** As Alt+1: the message box takes the keyboard only when nothing has it. */
function backToThread(id: string): void {
  messageStore.setActiveTab(id, 'activity');
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  focusMessageBox(id);
}

/** Other words for the menu's actions, and a label that says more where the
 *  menu's own leans on the thread's row beside it. */
const MENU: Partial<Record<ThreadAction['icon'], { label?: string; keywords: string }>> = {
  rename: { label: 'Rename Thread…', keywords: 'title name' },
  folder: { keywords: 'worktree explorer directory' },
  export: { keywords: 'save markdown json' },
  link: { keywords: 'link worktree repository' },
  close: { keywords: 'stop end' },
  destroy: { label: 'Delete Thread…', keywords: 'remove worktree' },
  todo: { keywords: 'flag later' },
};

/** The sidebar row's menu, Rename first, and the header's Done by its Close. */
function menuCommands(threadId: string, live: boolean): Command[] {
  const seen = new Map<string, number>();
  const items = threadActionsStore.for(threadId);
  const ordered = [...items.filter((i) => i.icon === 'rename'), ...items.filter((i) => i.icon !== 'rename')];
  const done: Command = { id: 'thread:done', label: 'Done', group: 'This thread', keywords: 'finish close next thread', careful: true, run: () => threadActionsStore.finish(threadId) };
  return ordered.flatMap((item): Command[] => {
    // The groups share an icon, and two can share a name.
    const id = item.icon === 'add' ? `thread:add:${item.label}` : `thread:${item.icon}`;
    const nth = (seen.get(id) ?? 0) + 1;
    seen.set(id, nth);
    const command: Command = {
      id: nth > 1 ? `${id}#${nth}` : id,
      label: MENU[item.icon]?.label ?? item.label,
      group: 'This thread',
      keywords: MENU[item.icon]?.keywords,
      destructive: item.variant === 'destructive',
      careful: item.icon === 'close',
      run: item.action,
    };
    return live && item.icon === 'close' ? [done, command] : [command];
  });
}

// ─── Agent ───

function agentCommands({ id, agentType }: Thread): Command[] {
  return [
    ...(messageStore.getIsRunning(id) ? [
      { id: 'agent:stop', label: 'Stop the agent', group: 'Agent', keywords: 'interrupt cancel turn', careful: true, run: () => interruptTurn(id) } satisfies Command,
    ] : []),
    ...settingCommands({
      controls: messageStore.getControlDescriptors(id),
      valueOf: (control) => messageStore.getControlValue(id, control),
      setControl: (control, value) => void messageStore.setControl(id, control, value),
      models: agentModelsStore.get(agentType),
      model: messageStore.getModel(id),
      setModel: (model) => void agentModelsStore.switchTo(id, model),
    }),
  ];
}

/** The same settings for a thread not started yet. */
function draftAgentCommands(): Command[] {
  return settingCommands({
    controls: draftStore.descriptors,
    valueOf: (control) => draftStore.controlValue(control),
    setControl: (control, value) => draftStore.setControl(control, value),
    models: draftStore.models,
    model: draftStore.effectiveModel,
    setModel: (model) => draftStore.setModel(model),
  });
}

/** Whether a setting may change what the agent does without asking: the mode,
 *  and an ACP agent's own ones, as Grove can't tell what those do, but for
 *  the one it says is its effort. */
const mayLoosen = ({ id, role }: ControlDescriptor) =>
  id === CONTROL_IDS.permissionMode || (id.startsWith(AGENT_CONTROL_PREFIX) && !role);

/** Agent settings, an option each, the one in use first: the mode, the model
 *  and what else the agent has for it. Another agent isn't here, as that asks how to switch. */
function settingCommands({ controls, valueOf, setControl, models, model, setModel }: {
  controls: readonly ControlDescriptor[];
  valueOf: (controlId: string) => string;
  setControl: (controlId: string, value: string) => void;
  models: readonly { value: string; label: string }[];
  model: string;
  setModel: (value: string) => void;
}): Command[] {
  const group = 'Agent';
  const inUseFirst = (list: Command[]) => [...list.filter((c) => c.current), ...list.filter((c) => !c.current)];
  return [
    ...controls.flatMap((c) => inUseFirst(c.options.map((o): Command => ({
      id: `agent:control:${c.id}:${o.value}`,
      label: `${c.label}: ${o.label}`,
      group,
      keywords: c.id === CONTROL_IDS.permissionMode ? 'permission' : undefined,
      current: valueOf(c.id) === o.value,
      careful: valueOf(c.id) !== o.value && mayLoosen(c),
      run: () => { if (valueOf(c.id) !== o.value) setControl(c.id, o.value); },
    })))),
    ...inUseFirst(models.map((m): Command => ({
      id: `agent:model:${m.value}`, label: `Model: ${m.label}`, group, current: m.value === model, run: () => setModel(m.value),
    }))),
  ];
}

// ─── Git ───

function gitCommands(id: string): Command[] {
  const group = 'Git';
  const next = nextBranchStep(id);
  return [
    ...(next ? [
      { id: 'git:next-step', label: next.text, group, keywords: 'pr branch github next step', run: () => openNextStep(id, next) } satisfies Command,
    ] : []),
    ...(prStore.canPublish(id) ? [
      { id: 'git:publish', label: 'Publish to GitHub…', group, keywords: 'repository remote create push upload', run: () => { prStore.publishingFor = id; } } satisfies Command,
    ] : []),
    // A switch moves files under an agent at work, so the picker is off then.
    ...(threadWorking(id) ? [] : [
      { id: 'git:switch-branch', label: 'Switch branch…', group, keywords: 'checkout create new', run: () => gitRequestStore.ask(id, 'switch-branch') } satisfies Command,
    ]),
    { id: 'git:ops', label: 'Rebase, squash or cherry-pick…', group, keywords: 'branch commits', run: () => gitRequestStore.ask(id, 'git-ops') },
  ];
}

// ─── Go to ───

const PAGE_KEYS: Record<string, string> = { bookmarks: 'Ctrl+B', help: 'F1' };

/** A Settings section is found by the settings in it. */
const settingsWords = (section: string) =>
  SETTINGS_INDEX.filter((s) => s.section === section).map((s) => `${s.label} ${s.keywords ?? ''}`).join(' ');

function goToCommands(): Command[] {
  const group = 'Go to';
  const atHome = !store.activeSessionId && !boardStore.open && !draftShows();
  // The thread's name goes where a project's does: in the label, its words
  // would come before the commands they name ("Fix settings" over Settings).
  const visited = (step: HistoryStep, command: Pick<Command, 'id' | 'label' | 'keywords' | 'shortcut'>): Command[] => {
    const to = store.threadInHistory(step);
    return to ? [{ ...command, group, project: to.displayName || to.branch || 'New thread', run: () => goInHistory(step) }] : [];
  };
  return [
    { id: 'go:find', label: 'Find a thread…', group, keywords: 'search messages open switch', shortcut: 'Ctrl+R', run: () => { store.finderOpen = true; } },
    ...visited(-1, { id: 'go:back', label: 'Back to', keywords: 'previous last thread', shortcut: 'Alt+Left' }),
    ...visited(1, { id: 'go:forward', label: 'Forward to', keywords: 'next thread', shortcut: 'Alt+Right' }),
    ...(atHome ? [] : [
      { id: 'go:home', label: 'Home', group, keywords: 'pick a thread landing grove map', shortcut: 'Ctrl+G', run: goHome } satisfies Command,
    ]),
    ...allPages().filter((p) => !p.showing).map((p): Command => ({
      id: `go:${p.id}`, label: p.label, project: p.project, group, shortcut: PAGE_KEYS[p.id],
      keywords: p.id.startsWith('settings:') ? settingsWords(p.id.slice('settings:'.length)) : undefined,
      run: p.open,
    })),
    { id: 'go:usage', label: 'All usage', group, keywords: 'cost spend tokens report', run: () => { usageReportStore.open = true; } },
    { id: 'go:monitor', label: 'Agent monitor', group, keywords: 'running subagents shells activity', shortcut: 'Ctrl+Shift+A', run: () => { if (!agentMonitorStore.open) agentMonitorStore.toggle(); } },
  ];
}

// ─── App ───

const THEMES: { value: GroveBenchSettings['theme']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
];

function appCommands(): Command[] {
  const group = 'App';
  const many = store.repos.length > 1;
  // Where Ctrl+N starts it.
  const here = pickedProjectStore.path ?? store.activeSession?.repoPath ?? draftStore.draft?.repoPath ?? store.repos[0];
  const newThread = (repo: string): Pick<Command, 'label' | 'group' | 'project' | 'keywords' | 'run'> => ({
    label: 'New thread', group, project: many ? store.repoDisplayName(repo) : undefined, keywords: 'start session chat agent',
    run: () => draftStore.open(repo),
  });
  return [
    // With no project there is nowhere to start one.
    ...(here ? [
      // As Ctrl+N: with no project asked for, a draft set aside keeps its group.
      { id: 'app:new-thread', shortcut: 'Ctrl+N', ...newThread(here), run: () => draftStore.open(pickedProjectStore.path ?? store.activeSession?.repoPath ?? '') },
      ...store.repos.filter((r) => r !== here).map((r) => ({ id: `app:new-thread:${r}`, ...newThread(r) })),
    ] : []),
    { id: 'app:add-project', label: 'Add a project…', group, keywords: 'open folder repository', run: () => addProjectStore.show() },
    { id: 'app:clone-project', label: 'Clone a repository…', group, keywords: 'git github add project download', run: () => addProjectStore.show('clone') },
    { id: 'app:new-project', label: 'New project…', group, keywords: 'create add empty folder git init', run: () => addProjectStore.show('new') },
    { id: 'app:settings', label: 'Settings', group, keywords: 'preferences options', shortcut: 'Ctrl+,', run: () => { settingsStore.panelOpen = true; } },
    // Saving before they have loaded would put the defaults in their place.
    ...(settingsStore.loaded ? THEMES.map((t): Command => ({
      id: `app:theme:${t.value}`, label: `Theme: ${t.label}`, group, keywords: 'appearance colour color mode', current: settingsStore.current.theme === t.value,
      run: () => void setTheme(t.value),
    })) : []),
  ];
}

/** Saved on its own: edits still unsaved in Settings stay as they are. */
async function setTheme(theme: GroveBenchSettings['theme']): Promise<void> {
  if (settingsStore.current.theme === theme) return;
  try {
    await settingsStore.updateNow({ theme });
  } catch (e) {
    store.setError(`Couldn't save the theme: ${ipcErrorText(e)}`);
  }
}
