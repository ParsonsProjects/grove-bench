<script lang="ts">
  /**
   * The Skills drawer's This thread tab: the skills the thread's agent can
   * use, in sections by where they live and searchable, each with Run (in a
   * new thread now), Schedule and, for one with a file, Edit (SkillEditor,
   * which the drawer shows in this tab's place); and the Add Skill dialog,
   * which writes to the shared `.agents/skills`. Share and Link keep skills
   * usable by every agent (skill-sharing.ts). For Claude Code, whose skills
   * Grove manages, also turning them off and on, and suggestions mined from
   * past threads.
   */
  import { onMount, tick } from 'svelte';
  import { DropdownMenu } from 'bits-ui';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { schedulesStore } from '../stores/schedules.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { mergeSkills } from '../lib/skills-merge.js';
  import { groupSkills, searchSkills } from '../lib/skill-groups.js';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { startSkillThread } from '../lib/skill-thread.js';
  import type { SkillPromptOpts } from '../lib/skill-prompt.js';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { focusWhenDone, keepFocus, moveFocus } from '../lib/return-focus.js';
  import type { SkillInfo, SkillReach, SkillSharing, SkillSuggestion } from '../../shared/types.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { menuItem, menuPanel, menuSeparator } from '$lib/components/ui/menu/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import PlayIcon from '@lucide/svelte/icons/play';
  import ClockIcon from '@lucide/svelte/icons/clock';
  import SparklesIcon from '@lucide/svelte/icons/sparkles';
  import RefreshIcon from '@lucide/svelte/icons/refresh-cw';
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
  import SkillCard from './SkillCard.svelte';

  let { sessionId }: { sessionId: string } = $props();

  // The dialog loads when first opened.
  const loadAddSkillDialog = lazyComponent(() => import('./AddSkillDialog.svelte'));

  let systemInfo = $derived(messageStore.getSystemInfo(sessionId));
  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let repoPath = $derived(session?.repoPath ?? '');
  /** The thread's agent: the skills listed are its own. */
  let agentId = $derived(session?.agentType ?? agentsStore.defaultId ?? '');
  /** Grove manages this agent's skills (turn off, suggest): Claude Code
   *  only, and only once the agent list says so. Any agent's skills can be
   *  run, scheduled and added. */
  let managed = $derived(agentsStore.loaded && agentsStore.supports(agentId, 'skills'));

  let addSkillOpen = $state(false);
  let diskSkills = $state<SkillInfo[]>([]);
  /** Whether the skills folders have been read yet, so an empty list isn't
   *  taken for no skills. */
  let skillsRead = $state(false);
  /** Why the last look at them, or at who can use them, failed. */
  let readError = $state('');
  let skillsBusy = $state<Record<string, boolean>>({});
  /** On-disk scan merged with the session's init report (plugin skills). */
  let allSkills = $derived(mergeSkills(diskSkills, systemInfo.skills));
  /** Claude Code's turned-off skills; another agent reading the same folder
   *  still uses them. */
  let disabledSkills = $derived(managed ? settingsStore.current.disabledSkills ?? [] : []);

  const searching = $derived(skillsPanelStore.query.trim().length > 0);
  /** The sections, holding only the skills the search matches. */
  const groups = $derived(groupSkills(searchSkills(allSkills, skillsPanelStore.query)));
  /** Escape clears a search before it closes the drawer, whose Escape
   *  listener is on the document. */
  function clearSearchOnEscape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !skillsPanelStore.query) return;
    e.preventDefault();
    e.stopPropagation();
    skillsPanelStore.query = '';
  }

  async function refreshSkills() {
    try {
      diskSkills = await window.groveBench.listSkills(sessionId, repoPath) ?? [];
      skillsRead = true;
      readError = '';
    } catch (err) {
      // Keeps the last snapshot.
      readError = stripIpcErrorPrefix(errorMessage(err));
    }
  }

  // ─── Where the keyboard goes when the control it was on goes ───

  let suggestButton = $state<HTMLElement | null>(null);
  let addButton = $state<HTMLElement | null>(null);
  /** A button on a skill's card, by the skill's name. */
  const cardButton = (kind: 'more' | 'run' | 'enable', name: string) =>
    [...document.querySelectorAll<HTMLElement>(`[data-skill-${kind}]`)].find((b) => b.getAttribute(`data-skill-${kind}`) === name);
  /** The card's ⋯ button, or its main one when it has no menu. */
  const cardButtons = (name: string) => [
    () => cardButton('more', name),
    () => cardButton('enable', name),
    () => cardButton('run', name),
  ];

  // ─── Who can use a skill ───

  /** Claude Code's own skills other agents can't see (skill-sharing.ts).
   *  Only asked for in a Claude Code thread. Null until read. */
  let sharing = $state<SkillSharing | null>(null);

  /** The thread's agent, as the drawer names it. */
  const agentName = $derived(agentsStore.get(agentId)?.displayName ?? 'this agent');
  /** Claude Code's own skills, which agents that read only `.agents/skills`
   *  can't see until shared. Only in a Claude Code thread. */
  const claudeOnly = $derived(managed ? new Set((sharing?.toShare ?? []).map((s) => s.path)) : new Set<string | undefined>());

  /** The skills folder a SKILL.md is in, as its last two folder names
   *  (`.claude/skills`, `.gemini/skills`): which agents read it isn't Grove's
   *  to say, as several read `.claude/skills`. */
  function folderOf(skillPath: string | undefined): string {
    const parts = (skillPath ?? '').split(/[\\/]/);
    return parts.slice(-4, -2).join('/');
  }

  /** Who can use a skill now. Grove moves only Claude Code's skills between
   *  its folders and the shared ones, so in another agent's thread that half
   *  isn't asked. */
  function reachOf(skill: SkillInfo): SkillReach {
    return {
      agents: skill.path && claudeOnly.has(skill.path) ? 'claude' : 'all',
      projects: skill.source === 'user' ? 'all' : 'project',
    };
  }

  /** Who can use a skill, in a few words, e.g. "In .claude/skills · This
   *  project" or "All agents · All my projects". */
  function reachLabel(skill: SkillInfo): string {
    const projects = skill.source === 'user' ? 'All my projects' : 'This project';
    if (managed && !sharing) return projects;
    const shared = managed
      ? reachOf(skill).agents === 'all'
      : /[\\/]\.agents[\\/]skills[\\/]/.test(skill.path ?? '');
    return `${shared ? 'All agents' : `In ${folderOf(skill.path)}`} · ${projects}`;
  }

  async function refreshSharing() {
    if (!managed) return;
    try {
      sharing = await window.groveBench.getSkillSharing(sessionId, repoPath) ?? { toShare: [] };
    } catch (err) {
      // Keeps the last snapshot.
      readError = stripIpcErrorPrefix(errorMessage(err));
    }
  }

  /** Claude Code's links, kept in line with the shared folders without
   *  asking: missing ones added, out-of-date ones updated, ones to deleted
   *  skills removed. Only links Grove made. A project's show in the Changes
   *  tab like any change. */
  async function keepLinks() {
    if (!managed) return;
    try {
      const { skipped } = await window.groveBench.linkSkills(sessionId, repoPath);
      linkProblems = [...new Set(skipped.map((s) => s.reason))]
        .map((reason) => ({ reason, skills: skipped.filter((s) => s.reason === reason).map((s) => s.name) }));
    } catch (err) {
      linkProblems = [{ reason: stripIpcErrorPrefix(errorMessage(err)), skills: [] }];
    }
  }

  /** The links the last look couldn't add, update or remove, by why: Claude
   *  Code can't see those skills, or sees them as they were. */
  let linkProblems = $state<{ reason: string; skills: string[] }[]>([]);
  /** "a, b, c and 4 more". */
  const someOf = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

  async function refresh() {
    await keepLinks();
    await refreshSkills();
    await refreshSharing();
  }

  // Links are kept once the agent list says this is a Claude Code thread.
  let linksKept = false;
  $effect(() => {
    if (!managed || linksKept) return;
    linksKept = true;
    void refresh();
  });

  /** The "Who can use it" form, open on one skill's card. */
  let reachForm = $state<({ skill: SkillInfo } & SkillReach) | null>(null);
  let reachBusy = $state(false);
  /** What the last change did, until dismissed. */
  let reachDone = $state<{ skill: string; text: string } | null>(null);
  let reachEl = $state<HTMLElement | null>(null);

  function openReach(skill: SkillInfo) {
    reachDone = null;
    reachForm = { skill, ...reachOf(skill) };
  }

  /** What Apply will do, as a sentence; empty when nothing would change. */
  const reachPlan = $derived.by(() => {
    if (!reachForm) return '';
    const now = reachOf(reachForm.skill);
    if (now.projects === 'project' && reachForm.projects === 'all') {
      return reachForm.agents === 'all'
        ? 'Copies it to ~/.agents/skills, for every agent in all your projects, linked for each Claude account. The project keeps its copy as it is.'
        : `Copies it to ${agentName}'s own folder, for all your projects. Agents that don't read that folder won't see it. The project keeps its copy as it is.`;
    }
    if (now.agents === reachForm.agents) return '';
    const level = now.projects === 'project' ? "the project's" : 'your';
    return reachForm.agents === 'all'
      ? `Moves it to ${level} .agents/skills, where every agent looks, leaving a link so ${agentName} still finds it.`
      : `Moves it back into ${folderOf(reachForm.skill.path)}. Agents that don't read that folder won't see it.`;
  });

  async function applyReach() {
    const form = reachForm;
    if (!form?.skill.path || reachBusy || !reachPlan) return;
    reachBusy = true;
    const focus = focusWhenDone();
    try {
      await window.groveBench.setSkillReach(sessionId, repoPath, form.skill.path, { agents: form.agents, projects: form.projects });
      // Other agents and projects may have it now, in a new thread's list too.
      draftStore.forgetSkills();
      const copied = form.skill.source === 'project' && form.projects === 'all';
      const where = form.projects === 'all' ? 'all your projects' : 'this project';
      const text = copied
        ? `"${form.skill.name}" is in all your projects now, ${form.agents === 'all' ? 'for every agent' : `in ${agentName}'s own folder`}. The project keeps its copy for your team.`
          + (managed ? ` ${agentName} uses yours where both are.` : '')
        : form.agents === 'all'
          ? `"${form.skill.name}" is for every agent in ${where} now.`
          : `"${form.skill.name}" is back in ${folderOf(form.skill.path)} now.`;
      reachDone = { skill: form.skill.name, text };
      reachForm = null;
      await focus(...cardButtons(form.skill.name));
    } catch (err) {
      store.setError(`Couldn't change who can use "${form.skill.name}": ${stripIpcErrorPrefix(errorMessage(err))}`);
    } finally {
      reachBusy = false;
      const at = document.activeElement;
      await refresh();
      // A skill now in all your projects moves to another section, where its
      // card is a new one.
      await tick();
      if (at && !at.isConnected) void focus(...cardButtons(form.skill.name));
    }
  }

  function closeReach() {
    const name = reachForm?.skill.name;
    reachForm = null;
    if (name) void moveFocus(...cardButtons(name));
  }

  /** Escape closes the form before it closes the drawer. */
  function closeReachOnEscape(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeReach();
  }

  // ─── A card's menu (⋯, or right-click): what doesn't fit on it ───

  /** The open menu: its skill, and the ⋯ button or the point it opens at. */
  let menu = $state<{ skill: SkillInfo; anchor: HTMLElement | { getBoundingClientRect: () => DOMRect } } | null>(null);
  /** Where the keyboard goes as the menu closes, when what was chosen opened
   *  something. Otherwise it goes back where it was. */
  let afterMenu: (() => Element | null | undefined) | null = null;

  /** What a skill's menu offers. Turning one off sits apart: it's not about
   *  its file. */
  function menuItems(skill: SkillInfo) {
    const items: { label: string; action: () => void; disabled?: boolean; separator?: boolean }[] = [];
    if (skill.path && skill.source !== 'session') {
      items.push({ label: 'Edit SKILL.md', action: () => skillsPanelStore.editSkill(sessionId, skill) });
      items.push({ label: 'Open folder', action: () => void showFolder(skill) });
      items.push({
        label: 'Who can use it…',
        action: () => {
          openReach(skill);
          afterMenu = () => reachEl?.querySelector('[role="radio"][aria-checked="true"]:not(:disabled)');
        },
        disabled: reachBusy || (managed && !sharing),
      });
    }
    if (managed && !disabledSkills.includes(skill.name)) {
      items.push({ label: 'Disable', action: () => void setSkillEnabled(skill.name, false), disabled: skillsBusy[skill.name], separator: items.length > 0 });
    }
    return items;
  }

  /** Show the skill's SKILL.md in Explorer: for a Claude Code link, the
   *  shared skill's. */
  async function showFolder(skill: SkillInfo) {
    if (!skill.path) return;
    try {
      await window.groveBench.showSkillFolder(sessionId, repoPath, skill.path);
    } catch (err) {
      store.setError(`Couldn't open the folder "${skill.name}" is in: ${stripIpcErrorPrefix(errorMessage(err))}`);
    }
  }

  /** Under the card's ⋯ button, which also closes it. */
  function toggleMenu(e: MouseEvent, skill: SkillInfo) {
    const anchor = e.currentTarget as HTMLElement;
    menu = menu?.anchor === anchor ? null : { skill, anchor };
  }

  /** At the pointer, on a right-click on the card. */
  function openMenuAt(e: MouseEvent, skill: SkillInfo) {
    if (menuItems(skill).length === 0) return;
    e.preventDefault();
    const point = new DOMRect(e.clientX, e.clientY, 0, 0);
    menu = { skill, anchor: { getBoundingClientRect: () => point } };
  }

  async function setSkillEnabled(name: string, enabled: boolean) {
    const focus = focusWhenDone();
    skillsBusy = { ...skillsBusy, [name]: true };
    try {
      await settingsStore.setSkillDisabled(name, !enabled);
    } catch { /* settingsStore.error carries the message */ }
    finally {
      skillsBusy = { ...skillsBusy, [name]: false };
      // Enable goes once pressed, and ⋯ with it when Disable was all it had
      void focus(...cardButtons(name));
    }
  }

  /** Run a skill now in a new thread on this thread's agent and model. The
   *  new thread takes the screen, so the drawer closes once it starts; if it
   *  doesn't, the drawer stays as it was, with the reason in a toast. */
  async function runSkill(skill: SkillInfo) {
    if (!repoPath || !agentId) return;
    const started = await schedulesStore.runSkill({
      repoPath,
      agentId,
      model: messageStore.getModel(sessionId) || undefined,
      skill: skill.name,
      note: '',
      start: store.isFolderProject(repoPath) ? 'folder' : 'new',
      permissionMode: '',
      fromFile: skill.source !== 'session',
    });
    if (started) skillsPanelStore.close();
  }

  // ─── Skill suggestions (mined from session history) ───

  let suggestions = $state<SkillSuggestion[]>([]);
  let analyzingSuggestions = $state(false);
  /** What the last Suggest found when it found nothing new, or why it
   *  failed, until the next one. */
  let suggestNote = $state<{ text: string; failed: boolean } | null>(null);
  /** The suggestion Add Skill was opened from: it goes once the skill is
   *  made or handed to the agent, whatever name it gets. */
  let addSkillFrom: string | null = null;
  let addSkillInitial = $state<{ name: string; description: string; instructions: string; scope?: 'project' | 'user' } | null>(null);

  async function refreshSuggestions() {
    if (!repoPath) return;
    try {
      suggestions = await window.groveBench.getSkillSuggestions(repoPath) ?? [];
    } catch { /* keep the last snapshot */ }
  }

  async function analyzeSuggestions() {
    if (analyzingSuggestions || !repoPath) return;
    analyzingSuggestions = true;
    suggestNote = null;
    try {
      const before = suggestions.map((s) => s.id);
      suggestions = await window.groveBench.analyzeSkillSuggestions(repoPath) ?? [];
      if (suggestions.length === 0) {
        suggestNote = { text: 'No suggestions. One comes from a request or command that recurs in at least 3 threads and is worth a skill.', failed: false };
      } else if (suggestions.every((s) => before.includes(s.id))) {
        suggestNote = { text: 'Nothing new to suggest since the last look.', failed: false };
      }
    } catch (err) {
      suggestNote = { text: `Couldn't read this project's threads for suggestions: ${stripIpcErrorPrefix(errorMessage(err))}`, failed: true };
    } finally {
      analyzingSuggestions = false;
    }
  }

  /** Dismissed from its ✕: on to the one that takes its place. */
  function dismissFromList(id: string) {
    const at = suggestions.findIndex((s) => s.id === id);
    void dismissSkillSuggestion(id);
    void moveFocus(
      () => [...document.querySelectorAll('[data-suggestion-dismiss]')].at(Math.min(at, suggestions.length - 1)),
      () => suggestButton,
    );
  }

  async function dismissSkillSuggestion(id: string) {
    suggestions = suggestions.filter((s) => s.id !== id);
    try {
      await window.groveBench.dismissSkillSuggestion(repoPath, id);
    } catch { /* worst case it reappears on the next analysis */ }
  }

  function createFromSuggestion(s: SkillSuggestion) {
    addSkillInitial = { name: s.name, description: s.description, instructions: s.draftInstructions };
    addSkillFrom = s.id;
    addSkillOpen = true;
  }

  /** The suggestion a skill came from is done with: `from`, or one of its
   *  name when it was typed in by hand. */
  function resolveSuggestion(name: string, from: string | null) {
    const suggested = suggestions.find((s) => s.id === from) ?? suggestions.find((s) => s.name === name);
    if (suggested) void dismissSkillSuggestion(suggested.id);
  }

  /** A thread is starting for a skill handed to the agent. The other
   *  suggestions wait: the next one moves up under the pointer, where a
   *  second click would start one for it too. */
  let handingOver = $state(false);

  /** Hand a skill to the agent in a new thread. Its suggestion is resolved
   *  straight away, as for a manual create, so it can't be handed off twice
   *  while the thread starts. If the thread can't start,
   *  the Add Skill dialog opens with the skill, so nothing is lost; the
   *  drawer closes only once the thread starts, as it holds that dialog. */
  async function askAgent(skill: SkillPromptOpts, from: string | null) {
    if (handingOver) return;
    handingOver = true;
    resolveSuggestion(skill.name, from);
    const started = await startSkillThread(sessionId, skill).finally(() => { handingOver = false; });
    if (started) {
      skillsPanelStore.close();
      return;
    }
    // The dialog shows over whatever is on screen, so only over this thread.
    if (store.activeSessionId !== sessionId) return;
    addSkillInitial = { name: skill.name, description: skill.description, instructions: skill.notes ?? '', scope: skill.scope };
    addSkillOpen = true;
  }

  /** Hand the suggestion to the agent, with the mined evidence as draft notes. */
  function askAgentFromSuggestion(s: SkillSuggestion) {
    void askAgent({
      name: s.name,
      description: s.description,
      scope: 'project',
      notes: `${s.draftInstructions}\n\nEvidence from past threads (${s.rationale}):\n${s.evidence.map((e) => `- ${e}`).join('\n')}`,
    }, s.id);
  }

  onMount(() => {
    void agentsStore.load();
    // The rest (links, what only Claude Code has) once the agent list says
    // this is a Claude Code thread: the effect above.
    const edited = skillsPanelStore.lastEdited;
    skillsPanelStore.lastEdited = null;
    const focus = focusWhenDone();
    void refreshSkills().then(() => {
      if (edited) void focus(...cardButtons(edited));
    });
    void refreshSuggestions();
  });
</script>

<div class="flex items-center gap-2 mb-3">
  <span class="text-xs text-muted-foreground flex-1 min-w-0 truncate">
    {agentsStore.get(agentId)?.displayName ?? agentId} · {store.repoDisplayName(repoPath)}
  </span>
  <!-- Add skill is the tab's main action, green as Schedule a skill is on
       the other tab; the rest stay grey. -->
  {#if managed}
    <Button
      bind:ref={suggestButton}
      variant="subtle"
      size="2xs"
      onclick={analyzeSuggestions}
      busy={analyzingSuggestions}
      title="Look for requests and commands you repeat in this project's threads, and ask a model which are worth a skill. Costs a model call when something new recurs."
      aria-describedby="skills-suggest-cost"
    ><SparklesIcon />{analyzingSuggestions ? 'Scanning…' : 'Suggest'}</Button>
  {/if}
  <Button variant="subtle" size="icon-2xs" onclick={refresh} title="Re-scan skill directories" aria-label="Refresh skills"><RefreshIcon /></Button>
  <Button
    bind:ref={addButton}
    variant="subtle-primary"
    size="2xs"
    onclick={() => { addSkillFrom = null; addSkillOpen = true; }}
    title="Author a new skill every agent can use — write it yourself or hand it to the agent"
  ><PlusIcon />Add skill</Button>
</div>

{#if settingsStore.error}
  <Notice tone="danger" class="mb-2 break-words">{settingsStore.error}</Notice>
{/if}

{#if suggestNote}
  <Notice tone={suggestNote.failed ? 'danger' : 'info'} class="mb-3 break-words">
    {#snippet actions()}
      <Button variant="quiet" size="icon-2xs" onclick={() => { suggestNote = null; void moveFocus(() => suggestButton); }} title="Dismiss" aria-label="Dismiss"><XIcon /></Button>
    {/snippet}
    {suggestNote.text}
  </Notice>
{/if}

{#if linkProblems.length > 0}
  <Notice tone="warning" title="{agentName} may not find every shared skill" class="mb-3 break-words">
    {#snippet actions()}
      <Button variant="subtle" size="2xs" onclick={refresh}>Try again</Button>
    {/snippet}
    {#each linkProblems as problem (problem.reason)}
      <p>{problem.skills.length > 0 ? `Couldn't update the link to ${someOf(problem.skills)}` : "Couldn't update the links"}: {problem.reason}</p>
    {/each}
  </Notice>
{/if}

{#if reachDone}
  {@const done = reachDone}
  <Notice tone="success" class="mb-3">
    {#snippet actions()}
      <Button variant="quiet" size="icon-2xs" onclick={() => { const { skill } = done; reachDone = null; void moveFocus(...cardButtons(skill), () => addButton); }} title="Dismiss" aria-label="Dismiss"><XIcon /></Button>
    {/snippet}
    {done.text}
  </Notice>
{/if}

{#if readError}
  <Notice tone="danger" class="mb-3 break-words">
    {#snippet actions()}
      <Button variant="subtle" size="2xs" onclick={refresh}>Try again</Button>
    {/snippet}
    {skillsRead ? 'These skills may be out of date' : `Couldn't read all of ${agentName}'s skills`}: {readError}
  </Notice>
{/if}

{#if allSkills.length > 0}
  <Input
    type="search"
    bind:value={skillsPanelStore.query}
    onkeydown={clearSearchOnEscape}
    placeholder="Search skills by name or description"
    aria-label="Search skills"
    class="h-7 text-xs md:text-xs mb-3"
  />
{/if}

{#each groups as group (group.id)}
  {@const open = searching || !skillsPanelStore.collapsed.includes(group.id)}
  <section class="mb-3" aria-labelledby="skills-group-{group.id}">
    <SectionLabel as="h3" class="mb-1.5">
      <!-- Search shows every match, so sections only fold without one. -->
      <button
        type="button"
        id="skills-group-{group.id}"
        class="flex w-full min-w-0 items-center gap-1 text-start uppercase hover:text-foreground disabled:hover:text-muted-foreground"
        aria-expanded={open}
        disabled={searching}
        onclick={() => skillsPanelStore.toggleGroup(group.id)}
      >
        <ChevronRightIcon class="size-3 shrink-0 transition-transform {open ? 'rotate-90' : ''}" />
        {group.label}
        <Badge tone="muted" count>{group.skills.length}</Badge>
        <span class="ms-auto ps-2 truncate normal-case tracking-normal font-normal">{group.hint}</span>
      </button>
    </SectionLabel>
    {#if open}
      <div class="space-y-2">
        {#each group.skills as skill (skill.name)}
          {@const disabled = disabledSkills.includes(skill.name)}
          <SkillCard name={skill.name} active={!disabled} struck={disabled} nameTitle={skill.path ?? skill.name} oncontextmenu={(e: MouseEvent) => openMenuAt(e, skill)}>
            {#if skill.description}
              <div class="line-clamp-2" title={skill.description}>{skill.description}</div>
            {/if}
            {#if skill.path && skill.source !== 'session'}
              <div class="mt-0.5 text-micro">{reachLabel(skill)}</div>
            {/if}
            {#if skill.unreadable}
              <div class="mt-0.5 text-micro text-amber-400">Its SKILL.md couldn't be read just now. Another program may have it open.</div>
            {/if}
            {#if skill.worktreeOnly}
              <div class="mt-0.5 text-micro text-amber-400">Only in this thread's branch so far: a new thread won't have it until it's committed and merged.</div>
            {/if}
            {#if reachForm && reachForm.skill.name === skill.name}
              <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
              <div bind:this={reachEl} class="mt-2 pt-2 border-t border-border space-y-2" role="group" aria-label="Who can use {skill.name}" onkeydown={closeReachOnEscape}>
                {#if managed}
                  <div class="flex items-center gap-2">
                    <span class="w-14 shrink-0">Agents</span>
                    <Segmented.Root bind:value={reachForm.agents} aria-label="Agents">
                      <Segmented.Item value="claude">{skill.source === 'project' ? "Claude's folder" : `${agentName}'s folder`}</Segmented.Item>
                      <Segmented.Item value="all">All agents</Segmented.Item>
                    </Segmented.Root>
                  </div>
                {/if}
                <div class="flex items-center gap-2">
                  <span class="w-14 shrink-0">Projects</span>
                  <!-- A personal skill is in every project already. -->
                  <Segmented.Root bind:value={reachForm.projects} aria-label="Projects">
                    <Segmented.Item value="project" disabled={skill.source === 'user'}>This project</Segmented.Item>
                    <Segmented.Item value="all">All my projects</Segmented.Item>
                  </Segmented.Root>
                </div>
                <p class="text-foreground">{reachPlan || 'No change.'}</p>
                <div class="flex justify-end gap-2">
                  <Button variant="subtle" size="2xs" onclick={closeReach}>Cancel</Button>
                  <Button variant="subtle-primary" size="2xs" onclick={applyReach} busy={reachBusy} disabled={!reachPlan}>{reachBusy ? 'Applying…' : 'Apply'}</Button>
                </div>
              </div>
            {/if}
            {#snippet actions()}
              {#if !disabled}
                <Button
                  variant="subtle-primary"
                  size="2xs"
                  data-skill-run={skill.name}
                  onclick={() => runSkill(skill)}
                  busy={schedulesStore.startingSkill({ repoPath, agentId, skill: skill.name })}
                  disabled={skill.worktreeOnly}
                  title={skill.worktreeOnly
                    ? "A new thread won't have this skill until it's committed and merged"
                    : store.isFolderProject(repoPath)
                      ? 'Run this skill now in a new thread in the project folder'
                      : 'Run this skill now in a new thread on a branch of its own'}
                  aria-label="Run {skill.name} in a new thread"
                ><PlayIcon />Run</Button>
                <Button
                  variant="subtle"
                  size="2xs"
                  onclick={() => skillsPanelStore.editSchedule(repoPath, { agentId, skill: skill.name })}
                  disabled={skill.worktreeOnly}
                  title={skill.worktreeOnly ? "A scheduled thread won't have this skill until it's committed and merged" : 'Run this skill on a schedule'}
                  aria-label="Schedule {skill.name}"
                ><ClockIcon />Schedule</Button>
              {/if}
            {/snippet}
            {#snippet end()}
              <!-- A turned-off skill's one action stays in view. -->
              {#if managed && disabled}
                <Button variant="subtle-primary" size="2xs" data-skill-enable={skill.name} onclick={() => setSkillEnabled(skill.name, true)} busy={skillsBusy[skill.name]} title="Re-enable this skill">Enable</Button>
              {/if}
              {#if menuItems(skill).length > 0}
                <Button
                  variant="quiet"
                  size="icon-2xs"
                  data-skill-more={skill.name}
                  onclick={(e: MouseEvent) => toggleMenu(e, skill)}
                  title="More actions"
                  aria-label="More for {skill.name}"
                  aria-haspopup="menu"
                  aria-expanded={menu?.skill.name === skill.name}
                ><EllipsisIcon /></Button>
              {/if}
            {/snippet}
          </SkillCard>
        {/each}
      </div>
    {/if}
  </section>
{:else}
  {#if searching && allSkills.length > 0}
    <p class="text-xs text-muted-foreground mt-4 text-center">No skills match "{skillsPanelStore.query.trim()}".</p>
  {:else if skillsRead}
    <p class="text-xs text-muted-foreground mt-4 text-center">{agentsStore.get(agentId)?.displayName ?? 'This agent'} has no skills in this project yet.</p>
  {:else if !readError}
    <p class="flex items-center justify-center gap-2 mt-4 text-xs text-muted-foreground" role="status"><Pulse size="xs" /> Reading {agentName}'s skills…</p>
  {/if}
{/each}

{#if managed && suggestions.length > 0}
  <div class="mt-3 pt-3 border-t border-border">
    <SectionLabel class="mb-1.5">Suggested from your threads</SectionLabel>
    <div class="space-y-2">
      {#each suggestions as suggestion (suggestion.id)}
        <div>
          <div class="flex items-center gap-1.5">
            <span class="w-1.5 h-1.5 bg-blue-400 shrink-0"></span>
            <span class="font-mono text-xs truncate text-foreground flex-1 min-w-0" title={suggestion.description}>{suggestion.name}</span>
            <Button variant="subtle-primary" size="2xs" onclick={() => createFromSuggestion(suggestion)} title="Open the Add Skill dialog prefilled with this suggestion">Create</Button>
            <Button
              variant="subtle"
              size="2xs"
              onclick={() => askAgentFromSuggestion(suggestion)}
              disabled={handingOver}
              title={store.isFolderProject(repoPath)
                ? 'Start a new thread in the project folder where the agent writes this skill, with the mined evidence as notes'
                : 'Start a new thread on a branch of its own where the agent writes this skill, with the mined evidence as notes'}
            >Ask agent</Button>
            <Button variant="subtle" size="icon-2xs" data-suggestion-dismiss onclick={() => dismissFromList(suggestion.id)} title="Dismiss — this suggestion won't come back" aria-label="Dismiss suggestion"><XIcon /></Button>
          </div>
          <div class="text-muted-foreground text-micro ml-3" title={suggestion.evidence.join('\n')}>{suggestion.rationale}</div>
        </div>
      {/each}
    </div>
  </div>
{/if}

<p class="text-muted-foreground text-caption mt-3 pt-3 border-t border-border">
  {#if managed}
    <span id="skills-suggest-cost">Suggest asks a model about what you repeat, which costs a model call when something new recurs.</span>
    Turning a skill off applies to all projects, when a thread's agent (re)starts. Running turns keep their current skills.
    Grove keeps {agentName}'s links to skills in <span class="font-mono">.agents/skills</span> up to date in <span class="font-mono">.claude/skills</span> when a thread starts and when this opens.
  {:else}
    Skills from {agentsStore.get(agentId)?.displayName ?? 'this agent'}'s own folders. Turn them off there.
  {/if}
</p>

<!-- Bits UI's menu rather than ContextMenu, which leaves the keyboard in a
     dialog it opens over: this one takes it from the drawer's focus trap and
     gives it back, so a screen reader reads each item. -->
<DropdownMenu.Root bind:open={() => menu !== null, (open) => { if (!open) menu = null; }}>
  {#if menu}
    {@const { skill, anchor } = menu}
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        customAnchor={anchor}
        align="start"
        sideOffset={2}
        collisionPadding={4}
        aria-label={skill.name}
        class={menuPanel({ padding: 'list', class: 'z-[60] min-w-[160px] whitespace-nowrap outline-none' })}
        onInteractOutside={(e: PointerEvent) => {
          // Its ⋯ button closes it itself, on the click that follows
          if (anchor instanceof HTMLElement && anchor.contains(e.target as Node)) e.preventDefault();
        }}
        onCloseAutoFocus={(e: Event) => {
          if (!afterMenu) return;
          e.preventDefault();
          void moveFocus(afterMenu);
          afterMenu = null;
        }}
      >
        {#each menuItems(skill) as item (item.label)}
          {#if item.separator}<DropdownMenu.Separator class={menuSeparator} />{/if}
          <DropdownMenu.Item disabled={item.disabled} onSelect={item.action} class={menuItem({ class: 'data-disabled:opacity-50' })}>
            {item.label}
          </DropdownMenu.Item>
        {/each}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  {/if}
</DropdownMenu.Root>

{#if addSkillOpen}
  {#await loadAddSkillDialog() then AddSkillDialog}
    <AddSkillDialog
      {sessionId}
      initial={addSkillInitial}
      onclose={() => {
        addSkillOpen = false;
        addSkillInitial = null;
        // A suggestion's Create goes once the skill is made
        void keepFocus(() => addButton);
      }}
      oncreated={(skill: SkillInfo) => {
        void refresh();
        resolveSuggestion(skill.name, addSkillFrom);
      }}
      onaskagent={(skill: SkillPromptOpts) => void askAgent(skill, addSkillFrom)}
    />
  {/await}
{/if}
