import type { ControlDescriptor, CreateSessionOpts, SkillInfo } from '../../shared/types.js';
import { CONTROL_IDS } from '../../shared/types.js';
import { deriveSessionName } from '../../shared/session-name.js';
import { tempBranchName } from '../../shared/temp-branch.js';
import { withAttachmentLabel } from '../../shared/prompt-text.js';
import { withSkill } from '../../shared/skill-line.js';
import { errorMessage } from '../../shared/error-message.js';
import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
import { store as sessionStore } from './sessions.svelte.js';
import { pickedProjectStore } from './pickedProject.svelte.js';
import { boardStore } from './board.svelte.js';
import { groupStore } from './groups.svelte.js';
import { promptStash, type StashedPrompt } from './promptStash.svelte.js';
import { todoStore } from './todo.svelte.js';
import { pinStore } from './pins.svelte.js';
import { snoozeStore } from './snooze.svelte.js';
import { messageStore } from './messages.svelte.js';
import { arrivalScene } from './arrivalScene.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { resolveBaseBranch } from '../lib/base-branch.js';
import { saveFirstMessage } from '../lib/queue-storage.js';
import { findControl } from '../lib/control-shortcuts.js';
import { attachmentPayload, type AttachedFile } from '../lib/file-attachments.js';
import { buildOutgoingMessage } from '../lib/prompt-file-refs.js';
import { branchFor, MAX_ALSO_TO, sameTarget, threadLabels, type AlsoTo } from '../lib/also-send.js';
import { trackEvent } from '../lib/analytics.js';
import { followUpsStore } from './followUps.svelte.js';
import { followUpPrompt, type FollowUp } from '../../shared/follow-ups.js';
import { buildReviewPrPrompt } from '../lib/pr-prompt.js';
import type { OpenPrSummary } from '../../shared/types.js';

/**
 * A new conversation before its first message. Opening one creates nothing:
 * the choices that are fixed once a conversation starts (project, agent,
 * where it runs) sit at the bottom of the draft's message box, and sending the first message
 * creates the worktree, starts the agent and sends the message.
 */

/** Where a draft conversation will run once it starts. */
export type DraftStart =
  /** A separate copy (worktree) on a new branch. An empty name starts on a
   *  placeholder branch that is renamed after the first reply. */
  | { kind: 'new'; branchName: string; baseBranch: string }
  /** A separate copy of a branch that already exists, e.g. a PR's head. */
  | { kind: 'existing'; branch: string; pr?: { number: number; title: string } }
  /** The project folder itself, on whatever branch it has checked out. */
  | { kind: 'folder' };

export interface Draft {
  repoPath: string;
  agentId: string;
  /** Model picked for this draft; '' means the agent's default model. */
  model: string;
  /** Control values picked for this draft (mode included). Controls not
   *  listed start on the saved default. */
  controls: Record<string, string>;
  start: DraftStart;
  /** The first message, as typed so far. */
  text: string;
  /** Files dropped on the draft, sent with the first message. */
  attachments: AttachedFile[];
  /** Group the conversation joins once it starts. */
  groupId?: string;
  /** A group made with this conversation once it starts (from New group).
   *  Not made before, so a discarded draft leaves no empty group. Never set
   *  together with groupId. */
  newGroupName?: string;
  /** Other projects the thread also works in, each through its own worktree
   *  on the thread's branch name (docs/linked-projects-plan.md). Not for a
   *  thread in the project folder. */
  linkedRepos?: string[];
  /** The follow-up this draft was started from (openFollowUp): the thread
   *  is noted against it once it starts. */
  followUpId?: string;
  /** More agents and models the first message goes to, each in a thread of
   *  its own. As ticked: `alsoTo` leaves out those that don't apply now. */
  alsoTo?: AlsoTo[];
}

/** Whether a draft has a first message to send: something typed, or
 *  attachments on their own. */
function hasMessage(d: Pick<Draft, 'text' | 'attachments'>): boolean {
  return !!d.text.trim() || d.attachments.length > 0;
}

/** A thread started for the caller (startThread): its project, first
 *  message and, optionally, agent, model, where it runs and control values
 *  (mode included). */
export interface ThreadSetup {
  repoPath: string;
  text: string;
  agentId?: string;
  model?: string;
  start?: DraftStart;
  controls?: Record<string, string>;
  /** false: start without taking the screen. */
  focus?: boolean;
  /** Refuse an agent that isn't offered (turned off, removed, unknown)
   *  instead of using the default agent: a skill's tools may only be set up
   *  in the agent it names. */
  strictAgent?: boolean;
  /** Leave the refusal toast to the caller, which gets the reason back. */
  quiet?: boolean;
}

/** What startThreadFor did: the new thread's id, or why it didn't start. */
export type ThreadStart = { id: string } | { error: string };

/** The group a draft joins, or the one it starts. */
export type DraftGroup = { groupId: string } | { newGroupName: string };

export interface DraftModelOption {
  value: string;
  label: string;
}

/** The linked projects a draft sends: those ticked that are still git
 *  projects other than its own, as its control shows them. A project
 *  removed, or found not to be git, since it was ticked is left out. */
function linkedOf(d: Draft): string[] {
  return (d.linkedRepos ?? []).filter((r) => r !== d.repoPath && sessionStore.repos.includes(r) && !sessionStore.isFolderProject(r));
}

const newBranchStart = (branchName = ''): DraftStart => ({ kind: 'new', branchName, baseBranch: '' });

/** The draft starts a new branch named after its group's branch. Main then
 *  continues that branch if the project has it already (continueBranch). */
function onGroupBranch(d: Draft): boolean {
  if (!d.groupId || d.start.kind !== 'new') return false;
  const groupBranch = groupStore.sharedBranch(d.groupId, d.repoPath);
  return !!groupBranch && d.start.branchName.trim() === groupBranch;
}

/** Where a new draft in `repo` starts: a new branch, or the folder itself
 *  for a project that isn't a git repository (the only place it can run).
 *  In a group, the new branch takes the group's branch name, so the work has
 *  one branch name in every project it touches. */
const defaultStart = (repo: string, groupId?: string): DraftStart =>
  sessionStore.isFolderProject(repo)
    ? { kind: 'folder' }
    : newBranchStart(groupId ? groupStore.sharedBranch(groupId, repo) : '');

class DraftStore {
  draft = $state<Draft | null>(null);
  error = $state('');
  /** Models and controls the draft's agent offers (controls for the model
   *  the draft would start on). */
  models = $state<DraftModelOption[]>([]);
  descriptors = $state<ControlDescriptor[]>([]);

  /** The draft agent's skills in its project, for the / menu and the
   *  Skills button, without Claude Code's turned-off ones. */
  skills = $state<SkillInfo[]>([]);
  /** Whether a fresh list of `skills` is on its way. */
  skillsLoading = $state(false);
  /** Where `skills` came from: nothing yet, the list the agent had last
   *  time (not checked in this draft yet), or a load for this draft. */
  private skillsFrom = $state<'none' | 'remembered' | 'loaded'>('none');

  /** Looking for the agent's skills with no list to show yet, not even an
   *  empty one, so the Skills button and the / menu say they're looking.
   *  Looking again, they keep showing the list they have. */
  get lookingForSkills(): boolean {
    return this.skillsLoading && this.skillsFrom === 'none';
  }

  /** The draft the Discard button dropped, kept until DraftUndoToast lets
   *  it go, so a message isn't lost to a misclick. */
  discarded = $state<Draft | null>(null);

  /** Set aside for the landing (the title bar logo, Ctrl+G): kept, but not
   *  shown until its sidebar row opens it again or a thread opens. */
  aside = $state(false);

  /** Counts the times the draft was asked for, so one already on screen
   *  puts the keyboard back in its message box (DraftPane). */
  focusRequest = $state(0);

  /** What Start in background last started, until its toast goes or one of
   *  them is opened (BackgroundStartToast). */
  startedOutOfSight = $state<{ ids: string[] } | null>(null);

  /** Guards against an older agent-info load landing after a newer one. */
  private infoRequest = 0;
  /** Messages put aside (Alt+S) in threads main then refused: the next one
   *  the user starts gets them. Not on the draft, which may not come back. */
  private leftAside: StashedPrompt[] = [];
  /** The agent and project `skills` is being loaded for. */
  private skillsFor = '';
  /** The newest skills load: an older one's answer is dropped. */
  private skillsRequest = 0;
  /** The last list each agent had in each project, by `skillsFor` key, and
   *  the load that answered it, for as long as the app runs. Shown at once
   *  the next time, while a fresh list loads, as listing the skills can
   *  take a while. */
  private skillsSeen = new Map<string, { list: SkillInfo[]; request: number }>();
  /** The newest load when the lists were last forgotten: an answer from an
   *  older one may be from before the change, so it isn't kept. */
  private skillsForgotten = 0;

  /** Whether the main pane shows the draft: one exists and no conversation
   *  is open over it. */
  get visible(): boolean {
    return !!this.draft && !sessionStore.activeSessionId && !this.aside;
  }

  /**
   * Open the draft in `repoPath` (default: the open conversation's project,
   * then the first project) and show it. An existing draft keeps its message
   * and moves to that project. A new one takes its agent from `agentId` when
   * given, else the user's default agent (Settings > Agents), else the open
   * conversation, and the open conversation's model when the agent matches.
   * With `group`, the conversation joins that group (or starts it) when it
   * starts. Opened for
   * a project without one (a project's +, a conversation's controls), an
   * existing draft leaves its group: it is no longer that group's work.
   */
  open(repoPath = '', opts: { agentId?: string; group?: DraftGroup } = {}): void {
    const active = sessionStore.activeSession;
    const repo = repoPath || (!this.draft && pickedProjectStore.path) || active?.repoPath || this.draft?.repoPath || sessionStore.repos[0] || '';
    if (!repo) return;

    if (this.draft) {
      if (opts.group) this.setGroup(opts.group);
      else if (repoPath) this.setGroup(null);
      if (repo !== this.draft.repoPath) this.setRepo(repo);
      if (opts.agentId && opts.agentId !== this.draft.agentId) this.setAgent(opts.agentId);
    } else {
      // The agent asked for, else the user's default agent, else the open
      // conversation's (when the user hasn't picked a default). An alpha
      // agent the user hasn't turned on isn't offered, even when the open
      // conversation runs on it.
      const agentId = this.offeredAgent(opts.agentId) || agentsStore.pickedDefaultId
        || this.offeredAgent(active?.agentType) || agentsStore.defaultId || '';
      // Same agent as the open conversation: start on its model too.
      const model = active && active.agentType === agentId ? messageStore.getModel(active.id) : '';
      const groupId = opts.group && 'groupId' in opts.group ? opts.group.groupId : undefined;
      this.draft = {
        repoPath: repo, agentId, model, controls: {}, start: defaultStart(repo, groupId), text: '', attachments: [],
        ...opts.group,
      };
      this.error = '';
      // A new draft takes over from one discarded before: Undo can't bring
      // that back over this one.
      this.discarded = null;
      void this.prefillBaseBranch(repo);
      void this.loadAgentInfo();
      void this.refreshKind(repo);
    }
    sessionStore.activeSessionId = null;
    this.aside = false;
    this.focusRequest++;
    // The draft takes the main pane, so the board (alpha) gives way.
    boardStore.close();
  }

  /** Bring an existing draft back into view. */
  show(): void {
    if (!this.draft) return;
    sessionStore.activeSessionId = null;
    this.aside = false;
    this.focusRequest++;
    boardStore.close();
  }

  discard(): void {
    this.draft = null;
    this.error = '';
    this.models = [];
    this.descriptors = [];
    this.skills = [];
    this.skillsFor = '';
    this.skillsLoading = false;
    this.skillsFrom = 'none';
    this.skillsRequest++;
  }

  /** Skills were added or changed in the app: forget the lists seen so far,
   *  so the next draft doesn't show one without the change, and look again
   *  for this draft's. */
  forgetSkills(): void {
    this.skillsSeen.clear();
    this.skillsForgotten = this.skillsRequest;
    if (this.draft) void this.loadSkills();
  }

  /** Discard from the Discard button, keeping a draft with a message or
   *  files so Undo can bring it back. */
  discardWithUndo(): void {
    const d = this.draft;
    this.discard();
    if (d && hasMessage(d)) this.discarded = d;
  }

  /** Bring back what discardWithUndo dropped, unless a new draft was opened
   *  since: that one is the user's now. */
  undoDiscard(): void {
    const d = this.discarded;
    this.discarded = null;
    if (!d || this.draft) return;
    this.draft = d;
    void this.loadAgentInfo();
    sessionStore.activeSessionId = null;
  }

  setText(text: string): void {
    if (this.draft) this.draft.text = text;
  }

  /** A draft with a message or files of its own: opening a follow-up would
   *  only show it (openFollowUp), so the board says so instead. */
  get hasMessage(): boolean {
    return !!this.draft && hasMessage(this.draft);
  }

  /** Open the draft in a follow-up's project with the follow-up as its first
   *  message, to look over and send. A draft with a message or files of its
   *  own is only shown, so nothing typed is lost: false. */
  openFollowUp(f: FollowUp): boolean {
    if (this.draft && hasMessage(this.draft)) {
      this.show();
      return false;
    }
    this.open(f.repoPath);
    if (!this.draft || this.draft.repoPath !== f.repoPath) return false;
    this.draft.text = followUpPrompt(f);
    this.draft.followUpId = f.id;
    return true;
  }

  /** Open the draft on a PR's branch, from Waiting for my review, with a
   *  review prompt as its first message to look over and send. A draft with
   *  a message or files of its own is only shown, so nothing typed is lost:
   *  false. */
  openReview(repoPath: string, pr: Pick<OpenPrSummary, 'number' | 'title' | 'author' | 'headRefName'>): boolean {
    if (this.draft && hasMessage(this.draft)) {
      this.show();
      return false;
    }
    this.open(repoPath);
    if (!this.draft || this.draft.repoPath !== repoPath) return false;
    this.setStart({ kind: 'existing', branch: pr.headRefName, pr: { number: pr.number, title: pr.title } });
    this.draft.text = buildReviewPrPrompt(pr);
    // An empty draft opened from a follow-up is this review now.
    delete this.draft.followUpId;
    return true;
  }

  /** List the draft agent's skills in its project: when either changes, and
   *  again as a skill menu opens. Another agent's go at once, replaced by
   *  the list it had last time, if any; an answer for an agent or project
   *  the draft has since left, or from an older load, is only remembered. */
  async loadSkills(): Promise<void> {
    const d = this.draft;
    const key = d?.agentId && d.repoPath ? `${d.agentId}\n${d.repoPath}` : '';
    const request = ++this.skillsRequest;
    if (key !== this.skillsFor) {
      const seen = d && key ? this.skillsSeen.get(key) : undefined;
      this.skills = d && seen ? this.withoutTurnedOff(d.agentId, seen.list) : [];
      this.skillsFrom = seen ? 'remembered' : 'none';
    }
    this.skillsFor = key;
    this.skillsLoading = !!d && !!key;
    if (!d || !key) return;
    const { agentId, repoPath } = d;
    try {
      const list = await window.groveBench.listAgentSkills(agentId, repoPath);
      // The agent's list in that project even if the draft has moved on,
      // unless a newer answer is in already or it's from before a change.
      const seen = this.skillsSeen.get(key);
      if (request > this.skillsForgotten && (!seen || seen.request < request)) this.skillsSeen.set(key, { list, request });
      if (request !== this.skillsRequest) return;
      this.skills = this.withoutTurnedOff(agentId, list);
      this.skillsFrom = 'loaded';
    } catch (err) {
      console.warn('[draft] could not list the agent\'s skills:', err);
      // A remembered list this draft couldn't check may name skills that
      // are gone: drop it rather than offer them.
      if (request === this.skillsRequest && this.skillsFrom === 'remembered') {
        this.skillsSeen.delete(key);
        this.skills = [];
        this.skillsFrom = 'none';
      }
    } finally {
      if (request === this.skillsRequest) this.skillsLoading = false;
    }
  }

  /** Claude Code's skills without those turned off in Settings. */
  private withoutTurnedOff(agentId: string, list: SkillInfo[]): SkillInfo[] {
    const off = agentsStore.supports(agentId, 'skills') ? settingsStore.current.disabledSkills ?? [] : [];
    return list.filter((s) => !off.includes(s.name));
  }

  /** Start the first message by asking for `skill` (null: for none), keeping
   *  what follows. */
  useSkill(skill: string | null): void {
    if (this.draft) this.draft.text = withSkill(this.draft.text, skill);
  }

  addAttachments(files: AttachedFile[]): void {
    if (this.draft) this.draft.attachments = [...this.draft.attachments, ...files];
  }

  removeAttachment(index: number): void {
    if (this.draft) this.draft.attachments = this.draft.attachments.filter((_, i) => i !== index);
  }

  /** Whether Start sends a first message along with starting the thread. */
  get sendsMessage(): boolean {
    return !!this.draft && hasMessage(this.draft);
  }

  /** Why the draft's files can't go with its first message, or null. */
  get attachmentProblem(): string | null {
    const d = this.draft;
    if (!d?.attachments.length) return null;
    const text = d.text.trim();
    // Files go ahead of the text, so the command would no longer lead it.
    if (text.startsWith('/')) return "A slash command can't take attached files. Remove them, or send them in the next message.";
    return null;
  }

  setRepo(repo: string): void {
    if (!this.draft || repo === this.draft.repoPath) return;
    this.draft.repoPath = repo;
    // A thread can't link its own project.
    if (this.draft.linkedRepos?.includes(repo)) this.draft.linkedRepos = this.draft.linkedRepos.filter((r) => r !== repo);
    // Branches belong to the old project, and so does a follow-up.
    this.resetToNewBranch();
    delete this.draft.followUpId;
    void this.refreshKind(repo);
  }

  /** Check what the project is now: git may have been installed, or
   *  `git init` run in a folder project, since launch. When it changed, the
   *  draft goes back to that kind of project's default start. */
  private async refreshKind(repo: string): Promise<void> {
    let kind: Awaited<ReturnType<typeof window.groveBench.repoKind>>;
    try {
      kind = await window.groveBench.repoKind(repo);
    } catch {
      return;
    }
    if (kind === 'missing') return;
    const folder = kind === 'folder';
    if (folder === sessionStore.isFolderProject(repo)) return;
    sessionStore.setFolderProject(repo, folder);
    if (this.draft?.repoPath === repo) this.resetToNewBranch();
  }

  /** Back to the default place to run: a new branch from the project's
   *  default branch. */
  resetToNewBranch(): void {
    if (!this.draft) return;
    this.setStart(defaultStart(this.draft.repoPath, this.draft.groupId));
    void this.prefillBaseBranch(this.draft.repoPath);
  }

  /** Whether the draft starts on its group's branch name, which it continues
   *  if the project has that branch already. */
  get onGroupBranch(): boolean {
    return !!this.draft && onGroupBranch(this.draft);
  }

  /** The name of the group the draft joins or starts, or null. */
  get groupName(): string | null {
    const d = this.draft;
    if (d?.groupId) return groupStore.get(d.groupId)?.name ?? null;
    return d?.newGroupName ?? null;
  }

  /** Start outside the group. */
  leaveGroup(): void {
    this.setGroup(null);
  }

  /** Join a group, start a new one, or (null) leave it. The branch follows:
   *  joining an existing group starts on its branch name, and leaving drops
   *  that name. A branch the user picked otherwise stays. */
  private setGroup(group: DraftGroup | null): void {
    const d = this.draft;
    if (!d) return;
    const same = group
      ? ('groupId' in group ? d.groupId === group.groupId : d.newGroupName === group.newGroupName)
      : !d.groupId && !d.newGroupName;
    if (same) return;
    const hadGroupBranch = onGroupBranch(d);
    delete d.groupId;
    delete d.newGroupName;
    if (group) Object.assign(d, group);
    if ((group && 'groupId' in group) || hadGroupBranch) this.resetToNewBranch();
  }

  /** `id` when new conversations may use it (agentsStore.isOffered), else ''. */
  private offeredAgent(id: string | null | undefined): string {
    return id && agentsStore.isOffered(id, settingsStore.current.enabledAlphaAgents) ? id : '';
  }

  setAgent(agentId: string): void {
    if (!this.draft || agentId === this.draft.agentId || !this.offeredAgent(agentId)) return;
    this.draft.agentId = agentId;
    // Models and controls are the agent's own.
    this.draft.model = '';
    this.draft.controls = {};
    void this.loadAgentInfo();
  }

  setModel(model: string): void {
    if (!this.draft || model === this.effectiveModel) return;
    this.draft.model = model;
    void this.loadAgentInfo({ keepModels: true });
  }

  setControl(controlId: string, value: string): void {
    if (!this.draft) return;
    this.draft.controls = { ...this.draft.controls, [controlId]: value };
  }

  /** Step a control to its next option (Alt+M, Alt+T, Alt+E), as
   *  messageStore.cycleControl does for a thread. The control it changed, or
   *  undefined when the agent has none for it. */
  cycleControl(controlId: string): ControlDescriptor | undefined {
    const control = findControl(this.descriptors, controlId);
    if (!control?.options.length) return undefined;
    const at = control.options.findIndex((o) => o.value === this.controlValue(control.id));
    this.setControl(control.id, control.options[(at + 1) % control.options.length].value);
    return control;
  }

  /** Why the draft can only go to one agent as it is set up, or null. Each
   *  thread needs a branch of its own, made for it. */
  get oneAgentOnly(): string | null {
    const d = this.draft;
    if (!d) return null;
    if (sessionStore.isFolderProject(d.repoPath)) return "This project isn't a git repository, so its threads would share one folder";
    if (d.start.kind !== 'new') return 'Each thread needs a branch of its own: pick New branch first';
    if (onGroupBranch(d)) return "Only one thread can be on the group's branch: give this one another name first";
    return null;
  }

  /** What the draft starts on, as one of the agents it is sent to. */
  get ownTarget(): AlsoTo {
    const agentId = this.draft?.agentId ?? '';
    const model = this.effectiveModel;
    const label = this.models.find((m) => m.value === model)?.label || model || agentsStore.get(agentId)?.displayName || agentId;
    return { agentId, model, label };
  }

  /** The other agents and models Start sends the message to: those ticked,
   *  less the draft's own and any that can't be used now. */
  get alsoTo(): AlsoTo[] {
    if (!this.draft?.alsoTo || this.oneAgentOnly) return [];
    const own = this.ownTarget;
    return this.draft.alsoTo.filter((t) => !sameTarget(t, own) && this.offeredAgent(t.agentId));
  }

  /** Send the message to another agent or model as well, or no longer. */
  toggleAlsoTo(target: AlsoTo): void {
    const d = this.draft;
    if (!d) return;
    const picked = this.alsoTo;
    if (picked.some((t) => sameTarget(t, target))) d.alsoTo = picked.filter((t) => !sameTarget(t, target));
    else if (picked.length < MAX_ALSO_TO) d.alsoTo = [...picked, target];
  }

  /** Where the draft runs. The mode stays as it is: a PR starts on the
   *  saved default like any branch (it used to switch to Plan, but a branch
   *  with an open PR is only listed as the PR, so your own branches did too). */
  setStart(start: DraftStart): void {
    if (!this.draft) return;
    this.draft.start = start;
  }

  /** The model the draft would start on. */
  get effectiveModel(): string {
    const d = this.draft;
    if (!d) return '';
    return d.model || settingsStore.current.defaultModels?.[d.agentId] || this.models[0]?.value || '';
  }

  /** A control's value as the draft would start: picked, saved default, or
   *  the control's own default. */
  controlValue(controlId: string): string {
    const d = this.draft;
    const descriptor = this.descriptors.find((c) => c.id === controlId);
    if (!d || !descriptor) return '';
    const offered = (v: string | undefined): v is string => !!v && descriptor.options.some((o) => o.value === v);
    const picked = d.controls[controlId];
    if (offered(picked)) return picked;
    const saved = settingsStore.current.adapterDefaults?.[d.agentId]?.[controlId];
    return offered(saved) ? saved : descriptor.default;
  }

  private offers(controlId: string, value: string): boolean {
    return !!this.descriptors.find((c) => c.id === controlId)?.options.some((o) => o.value === value);
  }

  private async prefillBaseBranch(repo: string): Promise<void> {
    // A folder without git has no branches to start from.
    if (sessionStore.isFolderProject(repo)) return;
    const base = await resolveBaseBranch(repo);
    const d = this.draft;
    if (d && d.repoPath === repo && d.start.kind === 'new' && !d.start.baseBranch) {
      d.start = { ...d.start, baseBranch: base };
    }
  }

  /** Load the agent's models and its controls for the effective model. */
  async loadAgentInfo(opts: { keepModels?: boolean } = {}): Promise<void> {
    const request = ++this.infoRequest;
    if (!this.draft) return;
    if (!this.draft.agentId) {
      await agentsStore.load();
      if (this.draft && !this.draft.agentId) this.draft.agentId = agentsStore.defaultId ?? '';
    }
    const agentId = this.draft?.agentId;
    if (!agentId) return;
    try {
      if (!opts.keepModels) {
        const models = await window.groveBench.getModels(agentId);
        if (request !== this.infoRequest) return;
        this.models = models.map((m) => ({ value: m.id, label: m.label }));
      }
      const descriptors = await window.groveBench.getAdapterControls(agentId, this.effectiveModel || null);
      if (request !== this.infoRequest) return;
      this.descriptors = descriptors;
      // Drop picks the new model doesn't offer.
      if (this.draft) {
        const kept = Object.entries(this.draft.controls).filter(([id, v]) => this.offers(id, v));
        this.draft.controls = Object.fromEntries(kept);
      }
    } catch (e) {
      console.warn('[draft] could not load the agent\'s models and controls:', e);
    }
  }

  /** The projects the draft could also work in: the git projects other
   *  than its own. */
  get linkableRepos(): string[] {
    const d = this.draft;
    if (!d) return [];
    return sessionStore.repos.filter((r) => r !== d.repoPath && !sessionStore.isFolderProject(r));
  }

  /** Link a project to the draft, or unlink it. */
  toggleLinkedRepo(repo: string): void {
    const d = this.draft;
    if (!d || repo === d.repoPath) return;
    const linked = d.linkedRepos ?? [];
    d.linkedRepos = linked.includes(repo) ? linked.filter((r) => r !== repo) : [...linked, repo];
  }

  /** The create options for the draft. Only what the user picked is sent;
   *  everything else starts on main's defaults, as before. */
  buildOpts(d: Draft, baseBranch: string): CreateSessionOpts {
    const { [CONTROL_IDS.permissionMode]: mode, ...others } = d.controls;
    const base = {
      repoPath: d.repoPath,
      ...(d.agentId ? { adapterType: d.agentId } : {}),
      ...(d.model ? { model: d.model } : {}),
      ...(Object.keys(others).length > 0 ? { controls: others } : {}),
      ...(mode ? { permissionMode: mode as CreateSessionOpts['permissionMode'] } : {}),
      // Main refuses links for a thread in the project folder.
      ...(d.start.kind !== 'folder' && linkedOf(d).length > 0 ? { linkedRepos: linkedOf(d) } : {}),
    };
    switch (d.start.kind) {
      case 'folder':
        return { ...base, branchName: '', direct: true };
      case 'existing':
        return { ...base, branchName: d.start.branch, useExisting: true };
      case 'new':
        return {
          ...base, branchName: d.start.branchName.trim(), baseBranch: baseBranch || undefined,
          ...(onGroupBranch(d) ? { continueBranch: true } : {}),
        };
    }
  }

  /** Create the conversation and send the draft's message as its first turn.
   *  Its row is in the sidebar from the moment this is called, under an id
   *  picked here, while main checks the branch and sets up. Returns whether
   *  it started; if main refuses, the row goes and the draft comes back with
   *  the error.
   *  Its other agents (`alsoTo`) get a thread each once the first is under
   *  way, so what main refuses for every one is said once, on the draft.
   *  In the `background` the threads don't take the screen: an empty draft
   *  set up the same way does. */
  async start({ background = false } = {}): Promise<boolean> {
    const draft = this.draft;
    if (!draft) return false;
    // A copy: changes made to the draft object later must not leak into the
    // conversation being created.
    const d = $state.snapshot(draft);
    if (d.start.kind === 'existing' && !d.start.branch) return false;
    if (this.attachmentProblem) return false;
    const alsoTo = $state.snapshot(this.alsoTo);
    if (alsoTo.length > 0 && !hasMessage(d)) return false;
    if (!sessionStore.repos.includes(d.repoPath)) {
      this.error = 'This project was removed. Pick another project at the bottom of the message box.';
      return false;
    }
    // An alpha agent turned off in Settings while this draft was open.
    if (d.agentId && !this.offeredAgent(d.agentId)) {
      const name = agentsStore.get(d.agentId)?.displayName ?? d.agentId;
      this.error = `${name} is turned off. Turn it on in Settings → Agents, or pick another agent at the bottom of the message box.`;
      return false;
    }
    // One message to several models would give their threads much the same
    // automatic name, so each is named after its model. One thread is named
    // as usual.
    const own = this.ownTarget;
    const labels = threadLabels([own, ...alsoTo], (id) => agentsStore.get(id)?.displayName ?? id);
    const task = deriveSessionName(d.text.trim());
    const nameOf = (label: string) => (task ? `${label}: ${task}` : label);
    // The mode shown, for all of them: main falls back to an agent's own
    // default when it doesn't have it.
    const mode = this.controlValue(CONTROL_IDS.permissionMode);
    if (background) this.startAnew(d);
    else this.discard();
    let refused = false;
    // Named after its model, so it is started on that one, not on whatever
    // the default is by then.
    const started = await this.launch(alsoTo.length > 0 ? { ...d, model: own.model } : d, (message, onScreen) => {
      refused = true;
      // Back to the draft, message and all, unless one with a message or
      // files has been opened since: that one is kept and the error goes in
      // a toast.
      if (!this.draft || !hasMessage(this.draft)) {
        this.draft = draft;
        this.error = message;
        void this.loadAgentInfo();
      }
      if (this.draft !== draft || !(onScreen || this.visible)) {
        sessionStore.setError(`The thread couldn't start: ${message}`);
      }
    }, { focus: !background, ...(alsoTo.length > 0 ? { name: nameOf(labels[0]) } : {}) });
    if (refused) return false;
    const others = alsoTo.map((target, i) => ({ ...target, label: labels[i + 1], name: nameOf(labels[i + 1]) }));
    const ids = [started, ...await this.startOthers(d, others, mode, started)].filter((id) => id !== null);
    if (background && ids.length > 0) this.startedOutOfSight = { ids };
    return ids.length > 0;
  }

  /** Start a draft's other threads, one after the other, out of sight. The
   *  ones main refuses are said together once all have been tried. `first`
   *  is the thread started before them, if it wasn't closed meanwhile. */
  private async startOthers(d: Draft, targets: (AlsoTo & { name: string })[], mode: string, first: string | null): Promise<string[]> {
    const ids: string[] = [];
    const errors: string[] = [];
    // A group the draft starts is made with its first thread: the rest join it.
    let groupId = d.groupId;
    let last = first;
    for (const { agentId, model, label, name } of targets) {
      if (d.newGroupName && last) groupId = groupStore.groupOf(last)?.id;
      const start = d.start.kind === 'new' && d.start.branchName.trim()
        ? { ...d.start, branchName: branchFor(d.start.branchName.trim(), label) }
        : d.start;
      const { newGroupName, ...rest } = d;
      const id = await this.launch({
        ...rest, agentId, model, start,
        // Another agent's controls are its own, but for the mode.
        controls: { ...(agentId === d.agentId ? d.controls : {}), ...(mode ? { [CONTROL_IDS.permissionMode]: mode } : {}) },
        ...(groupId ? { groupId } : newGroupName ? { newGroupName } : {}),
      }, (message) => { errors.push(`${label}: ${message}`); }, { focus: false, name });
      if (id) ids.push(id);
      last = id ?? last;
    }
    if (errors.length > 0) {
      sessionStore.setError(`${errors.length === 1 ? "One thread couldn't" : `${errors.length} threads couldn't`} start. ${errors.join(' ')}`);
    }
    return ids;
  }

  /** An empty draft in place of one just started in the background, in the
   *  same project with the same agent settings, for the next message. */
  private startAnew(d: Draft): void {
    this.draft = { repoPath: d.repoPath, agentId: d.agentId, model: d.model, controls: d.controls, start: defaultStart(d.repoPath), text: '', attachments: [] };
    this.error = '';
    this.focusRequest++;
    void this.prefillBaseBranch(d.repoPath);
  }

  /**
   * Start a thread set up by the caller rather than typed into the draft,
   * with `text` as its first message (Add Skill's "Ask Agent to Write It").
   * The user's own draft, if they have one, is left as it is. The agent is
   * picked as open() picks it; without `start` it runs where a new draft
   * would, and in a project without git it runs in the folder whatever
   * `start` says. Returns whether it started; a refusal goes in a toast,
   * and the thread that was on screen comes back.
   */
  async startThread(setup: ThreadSetup): Promise<boolean> {
    return 'id' in (await this.startThreadFor(setup));
  }

  /** startThread, saying what it did: the new thread's id, or why it didn't
   *  start (a scheduled skill notes it). See ThreadSetup for the extra options. */
  async startThreadFor(setup: ThreadSetup): Promise<ThreadStart> {
    const refuse = (error: string): ThreadStart => {
      if (!setup.quiet) sessionStore.setError(`The thread couldn't start: ${error}.`);
      return { error };
    };
    const repo = setup.repoPath;
    if (!sessionStore.repos.includes(repo)) return refuse('its project was removed');
    if (setup.strictAgent && setup.agentId) {
      // Agents load on first use; a schedule can run before anything used them.
      await agentsStore.load();
      if (!agentsStore.loaded) return refuse("its agent couldn't be checked");
      if (!agentsStore.get(setup.agentId) || !this.offeredAgent(setup.agentId)) return refuse('its agent is turned off or was removed');
    }
    const agentId = this.offeredAgent(setup.agentId) || agentsStore.defaultId || '';
    const d: Draft = {
      repoPath: repo,
      agentId,
      // The model belongs to the agent asked for.
      model: agentId === setup.agentId ? setup.model ?? '' : '',
      controls: setup.controls ?? {},
      start: (!sessionStore.isFolderProject(repo) && setup.start) || defaultStart(repo),
      text: setup.text,
      attachments: [],
    };
    // The new row takes the screen; a refusal shouldn't leave the landing
    // screen where the asking thread was.
    const shown = sessionStore.activeSessionId;
    // Kept when the thread is closed while it starts, which launch() doesn't report.
    let error = 'it was closed while it started';
    const id = await this.launch(d, (message, onScreen) => {
      if (onScreen && shown && sessionStore.sessions.some((s) => s.id === shown)) {
        sessionStore.activeSessionId = shown;
      }
      error = message;
      if (!setup.quiet) sessionStore.setError(`The thread couldn't start: ${message}`);
    }, { focus: setup.focus });
    return id ? { id } : { error };
  }

  /** Add the thread's row, create it in main and send `d.text` (with its
   *  attachments) as its first message once main has it. `refused` runs when
   *  main refuses a thread that is still open, with whether its row was on
   *  screen. `name` is one to keep, rather than a stand-in for the automatic
   *  one. The new thread's id, or null when it didn't start. */
  private async launch(
    d: Draft, refused: (message: string, onScreen: boolean) => void, { focus = true, name }: { focus?: boolean; name?: string } = {},
  ): Promise<string | null> {
    const text = d.text.trim();
    // Text files go in the message text; images and other files alongside it.
    const { tags, images, files } = attachmentPayload(d.attachments);
    const sent = hasMessage(d)
      ? {
          outgoing: buildOutgoingMessage(tags, text),
          ...(images.length > 0 ? { images } : {}),
          ...(files.length > 0 ? { files } : {}),
        }
      : null;
    const direct = d.start.kind === 'folder';
    const id = crypto.randomUUID().slice(0, 8);
    // Name the row from the message straight away; the automatic name
    // replaces it after the first reply.
    const placeholderName = name ?? (text ? deriveSessionName(text) : null);
    // The row replaces the draft's now, not once main's checks are done:
    // they run git a few times, which takes a while on Windows. Every thread
    // shows as starting until main says otherwise.
    sessionStore.addSession({
      id,
      branch: provisionalBranch(d, id),
      repoPath: d.repoPath,
      status: 'starting',
      ...(d.agentId ? { agentType: d.agentId } : {}),
      createdAt: Date.now(),
      ...(direct ? { direct: true } : {}),
      // What the renderer knows of the project; main's reply settles it.
      ...(direct && sessionStore.isFolderProject(d.repoPath) ? { noGit: true } : {}),
      ...(placeholderName ? { displayName: placeholderName } : {}),
      ...(!direct && linkedOf(d).length > 0 ? { linkedRepos: linkedOf(d) } : {}),
    }, focus);
    // One started out of sight (a scheduled skill) leaves them for the user's.
    if (focus && this.leftAside.length > 0) {
      promptStash.adopt(id, this.leftAside);
      this.leftAside = [];
    }
    // The draft's box goes, so the keyboard waits for the thread's.
    if (focus) sessionStore.messageBoxFocus = id;
    const stopsBefore = messageStore.userStopCount(id);
    if (sent) {
      // The chat shows the agent walking to its bench until the first reply.
      arrivalScene.begin(id);
      messageStore.addSentMessage(id, sent);
      // Main has it in the history only once the thread is set up.
      saveFirstMessage(id, {
        ...sent, displayText: withAttachmentLabel(d.attachments.map((a) => a.name), text), typed: { text, attachments: d.attachments },
      });
      sessionStore.updateLastActive(id);
    }
    try {
      // No base picked yet (still resolving, or cleared): use the project's
      // default rather than whatever the project folder has checked out.
      const baseBranch = d.start.kind === 'new'
        ? (d.start.baseBranch.trim() || await resolveBaseBranch(d.repoPath))
        : '';
      // Closed or deleted while the base branch was looked up: main never
      // heard of it, so there is nothing to reopen.
      if (!this.stillOpen(id)) {
        dropRow(id);
        return null;
      }
      const opts = { ...this.buildOpts(d, baseBranch), id, ...(name ? { displayName: name } : {}) };
      const result = await window.groveBench.createSession(opts);
      const mode = d.start.kind === 'folder' ? 'direct' : d.start.kind;
      trackEvent('session_created', {
        mode,
        withPrompt: !!sent,
        ...(d.start.kind === 'new' ? { autoBranch: !opts.branchName } : {}),
        ...(d.start.kind === 'existing' ? { picked: d.start.pr ? 'pr' : 'branch' } : {}),
        ...(opts.permissionMode ? { startMode: opts.permissionMode } : {}),
      });
      // Main has the last word on the branch, the agent and git.
      sessionStore.confirmSession(id, {
        branch: result.branch,
        agentType: result.agentType,
        noGit: !!result.noGit,
        // A direct thread's agent is up by now; a worktree thread goes on
        // through installing to running.
        ...(direct ? { status: 'running' as const } : {}),
      });
      // A group ungrouped while this ran is gone, and add() does nothing.
      if (d.groupId) groupStore.add(d.groupId, id);
      else if (d.newGroupName) groupStore.create(d.newGroupName, [id]);
      if (d.followUpId) void followUpsStore.started(d.followUpId, id);
      // Main holds a prompt sent during setup until the agent is ready. Not
      // for a thread closed or deleted meanwhile: main closes that one once
      // it's up.
      if (sent && this.stillOpen(id)) {
        window.groveBench.sendMessage(id, sent.outgoing, sent.images, sent.files);
        // Stopped before main had it to stop: main puts it in the history,
        // and doesn't give it to the agent.
        if (messageStore.userStopCount(id) !== stopsBefore) void window.groveBench.stopSession(id);
      }
      return id;
    } catch (e) {
      let message = stripIpcErrorPrefix(errorMessage(e));
      const onScreen = sessionStore.activeSessionId === id;
      // Closed or deleted while main was checking: the user is done with it,
      // so the draft stays gone and nothing is reported.
      const dropped = !this.stillOpen(id);
      const putAside = promptStash.list(id);
      dropRow(id);
      if (dropped) return null;
      if (putAside.length > 0) {
        this.leftAside = [...putAside, ...this.leftAside];
        message = `${message.replace(/\.$/, '')}. What you put aside in it will be in the next thread you start.`;
      }
      refused(message, onScreen);
      return null;
    }
  }

  /** Whether the thread's row is still in the Threads list: not closed
   *  (stopped) or deleted. */
  private stillOpen(id: string): boolean {
    const row = sessionStore.sessions.find((s) => s.id === id);
    return !!row && row.status !== 'stopped';
  }
}

/** Take away the row start() added, and what the thread showed. */
function dropRow(id: string): void {
  sessionStore.removeSession(id);
  // It can be flagged, pinned or snoozed while it starts.
  todoStore.forget(id);
  pinStore.forget(id);
  snoozeStore.end(id);
  messageStore.destroySession(id);
  promptStash.clear(id);
  arrivalScene.end(id);
}

/** The branch the row shows until main replies: the one main will use, as
 *  far as the renderer can tell. A folder thread's checked-out branch is
 *  only known to main. */
function provisionalBranch(d: Draft, id: string): string {
  switch (d.start.kind) {
    case 'folder':
      return '';
    case 'existing':
      return d.start.branch;
    case 'new':
      return d.start.branchName.trim() || tempBranchName(id);
  }
}

export const draftStore = new DraftStore();
