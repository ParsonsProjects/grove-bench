<script lang="ts">
  /**
   * The Skills drawer's skill editor, in place of the This thread tab's list
   * while skillsPanelStore.edit is set, whichever thread is open meanwhile:
   * a skill's SKILL.md as text, frontmatter and all, so fields the Add Skill
   * form doesn't know (allowed-tools, model, ...) stay as they are. Save
   * writes it back (skills.ts saveSkillFile), unless the file changed since
   * it was read (then it offers to save over it, or to reload, which asks
   * first) or the text renames the skill. Leaving with unsaved changes asks
   * first, whether by Back, Cancel, Escape, the other tab or closing
   * the drawer (skillsPanelStore.unlessUnsaved).
   */
  import { onMount } from 'svelte';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { SKILL_GROUPS } from '../lib/skill-groups.js';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { focusWhenDone, moveFocus } from '../lib/return-focus.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { Textarea } from '$lib/components/ui/textarea/index.js';
  import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
  import ExternalLinkIcon from '@lucide/svelte/icons/external-link';

  const edit = $derived(skillsPanelStore.edit);
  /** The skill's thread's project, for a thread that isn't running. */
  const repoPath = $derived(store.sessions.find((s) => s.id === edit?.sessionId)?.repoPath ?? '');
  const label = $derived(SKILL_GROUPS.find((g) => g.id === edit?.skill.source)?.label ?? '');

  let error = $state('');
  /** The file changed on disk after it was read, so Save can't go ahead. */
  let stale = $state(false);
  let saving = $state(false);
  /** Reload asks before it drops the text. */
  let askingReload = $state(false);
  let textarea = $state<HTMLTextAreaElement | null>(null);

  /** Main's message, without Electron's "Error invoking remote method" wrapper. */
  const message = (e: unknown) => stripIpcErrorPrefix(errorMessage(e));

  async function load() {
    const current = skillsPanelStore.edit;
    if (!current?.skill.path) return;
    error = '';
    stale = false;
    const focus = focusWhenDone();
    try {
      const file = await window.groveBench.readSkill(current.sessionId, repoPath, current.skill.path);
      // Left, or opened another skill, while it read.
      if (skillsPanelStore.edit !== current) return;
      current.file = file;
      current.text = file.content;
      // The keyboard was on the skill's menu, or on Reload: both have gone.
      await focus(() => textarea);
      // At the top, where reading starts, not after the text just filled in
      if (document.activeElement === textarea) textarea?.setSelectionRange(0, 0);
    } catch (e) {
      if (skillsPanelStore.edit === current) error = message(e);
    }
  }

  /** Read the file again: at once with nothing to lose, else once asked. */
  function reload() {
    if (skillsPanelStore.unsaved) askingReload = true;
    else void load();
  }

  /** Save the text: against the file as it was read, or `over` the one that
   *  is there now. */
  async function save(over = false) {
    const current = skillsPanelStore.edit;
    // Not while a question about the changes waits for an answer.
    if (!current?.file || !current.skill.path || saving || !skillsPanelStore.unsaved || skillsPanelStore.pendingDiscard || askingReload) return;
    saving = true;
    error = '';
    try {
      const expected = over ? (await window.groveBench.readSkill(current.sessionId, repoPath, current.skill.path)).content : current.file.content;
      await window.groveBench.saveSkill(current.sessionId, repoPath, current.skill.path, expected, current.text);
      // Its name or description may have changed in a new thread's list.
      draftStore.forgetSkills();
      // The list comes back, reading the skills again.
      if (skillsPanelStore.edit === current) skillsPanelStore.edit = null;
    } catch (e) {
      error = message(e);
      // Main says why in words only, so read the file again to tell a
      // change on disk (Save over it or Reload) from a problem with the text.
      const now = await window.groveBench.readSkill(current.sessionId, repoPath, current.skill.path).catch(() => null);
      stale = !over && !!now && now.content !== current.file.content;
      if (stale) error = `${current.skill.name}'s SKILL.md changed after you opened it. Save your version over it, or reload to see the change.`;
    } finally {
      saving = false;
    }
  }

  async function openElsewhere() {
    const current = skillsPanelStore.edit;
    if (!current?.skill.path) return;
    try {
      await window.groveBench.openSkillInEditor(current.sessionId, repoPath, current.skill.path);
    } catch (e) {
      error = message(e);
    }
  }

  /** Ctrl+S saves, as in an editor, wherever the focus is in it. The key's
   *  code is for a layout where S types another letter. */
  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && askingReload) {
      // Answers the question, before it leaves the editor.
      e.preventDefault();
      e.stopPropagation();
      askingReload = false;
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 's' || e.code === 'KeyS')) {
      e.preventDefault();
      void save();
    }
  }

  // Cancel or Escape on "Discard your changes?" goes back to the text. (On
  // Discard this editor goes, and the list takes the keyboard.)
  let asked = false;
  $effect(() => {
    if (skillsPanelStore.pendingDiscard) askingReload = false;
    if (skillsPanelStore.pendingDiscard || askingReload) {
      asked = true;
    } else if (asked) {
      asked = false;
      void moveFocus(() => textarea);
    }
  });

  onMount(() => { void load(); });
</script>

{#if edit}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="flex flex-col h-full min-h-0 gap-2" onkeydown={handleKeydown}>
    <div class="flex items-center gap-1.5 min-w-0">
      <Button variant="quiet" size="icon-2xs" onclick={() => skillsPanelStore.leaveEdit()} title="Back to the skills" aria-label="Back to the skills"><ArrowLeftIcon /></Button>
      <span class="font-mono text-xs text-foreground truncate">{edit.skill.name}</span>
      {#if label}<Badge tone="muted">{label}</Badge>{/if}
      <span class="flex-1"></span>
      <Button
        variant="external"
        size="2xs"
        onclick={openElsewhere}
        disabled={!edit.file}
        title="Open SKILL.md in VS Code, Cursor or your default app"
      ><ExternalLinkIcon />Open in editor</Button>
    </div>
    {#if edit.file}
      <p class="text-caption text-muted-foreground font-mono truncate" title={edit.file.path}>{edit.file.path}</p>
      {#if edit.file.linkPath}
        <p class="text-caption text-muted-foreground">
          Kept in <span class="font-mono">.agents/skills</span> for every agent. Claude Agent reads it through a link in
          <span class="font-mono">.claude/skills</span>, which Save updates too.
        </p>
      {/if}
      <Textarea
        bind:ref={textarea}
        bind:value={edit.text}
        readonly={saving}
        spellcheck={false}
        aria-label="SKILL.md for {edit.skill.name}"
        class="flex-1 min-h-48 resize-none font-mono text-xs md:text-xs leading-relaxed"
      />
    {:else if !error}
      <div class="flex items-center justify-center py-8 text-muted-foreground">
        <Pulse class="mr-2" />
        <span class="text-xs">Reading SKILL.md…</span>
      </div>
    {/if}

    {#if error}
      <Notice tone="danger" class="break-words">
        {#snippet actions()}
          {#if stale}
            <Button variant="link" size="2xs" onclick={() => save(true)} title="Replace the file with your version. The change made to it meanwhile is lost">Save over it</Button>
          {/if}
          {#if stale || !edit.file}
            <Button variant="link" size="2xs" onclick={reload} title={edit.file ? 'Read SKILL.md again, dropping your changes' : 'Try reading SKILL.md again'}>Reload</Button>
          {/if}
        {/snippet}
        {error}
      </Notice>
    {/if}

    {#if skillsPanelStore.pendingDiscard}
      <Confirm
        message="Discard your changes to {edit.skill.name}?"
        confirm="Discard"
        onconfirm={() => skillsPanelStore.discardChanges()}
        oncancel={() => { skillsPanelStore.pendingDiscard = null; }}
      />
    {:else if askingReload}
      <Confirm
        message="Reload {edit.skill.name}? Your changes here are dropped."
        confirm="Drop them and reload"
        onconfirm={() => { askingReload = false; void load(); }}
        oncancel={() => { askingReload = false; }}
      />
    {:else}
      <div class="flex items-center gap-2">
        <span class="text-caption text-muted-foreground flex-1 min-w-0">
          {#if edit.skill.source === 'project'}
            Saves in the project, for anyone working on it.
          {:else}
            Saves in your user folder, for all your projects.
          {/if}
        </span>
        <Button variant="subtle" size="xs" onclick={() => skillsPanelStore.leaveEdit()}>Cancel</Button>
        <Button
          variant="subtle-primary"
          size="xs"
          onclick={() => save()}
          busy={saving}
          disabled={!edit.file || !skillsPanelStore.unsaved}
          title="Save SKILL.md (Ctrl+S)"
        >{saving ? 'Saving…' : 'Save'}</Button>
      </div>
    {/if}
  </div>
{/if}
