<script lang="ts">
  import { tick } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import MarkdownBlock from './MarkdownBlock.svelte';
  import { topics, type HelpTopic } from '../help/index.js';
  import { headingSlugs, readPageLink, withPageLinks } from '../help/links.js';

  interface Props {
    open: boolean;
    onclose: () => void;
    /** Topic to show when the panel opens (a link to a page). */
    topicId?: string | null;
  }

  let { open, onclose, topicId = null }: Props = $props();

  let selectedTopicId = $state(topics[0].id);

  $effect(() => {
    if (open && topicId && topics.some((t) => t.id === topicId)) selectedTopicId = topicId;
  });
  let contentEl: HTMLDivElement;

  const selectedTopic = $derived(topics.find(t => t.id === selectedTopicId) ?? topics[0]);

  // Group topics by section, preserving order
  const sections = $derived.by(() => {
    const map = new Map<string, HelpTopic[]>();
    for (const topic of topics) {
      const group = map.get(topic.section);
      if (group) {
        group.push(topic);
      } else {
        map.set(topic.section, [topic]);
      }
    }
    return map;
  });

  // Reset scroll when topic changes
  $effect(() => {
    selectedTopicId; // track
    if (contentEl) {
      contentEl.scrollTop = 0;
    }
  });

  /** Open the page and heading a link in a page names. The keyboard goes to
   *  the heading, so Tab and a screen reader go on from there. */
  async function openPageLink(href: string) {
    const { page = selectedTopicId, heading } = readPageLink(href);
    if (!topics.some((t) => t.id === page)) return;
    selectedTopicId = page;
    await tick();
    const headings = [...contentEl.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')];
    const at = heading ? headingSlugs(headings.map((h) => h.textContent ?? '')).indexOf(heading) : 0;
    const target = headings[at];
    if (!target) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    contentEl.scrollTop += target.getBoundingClientRect().top - contentEl.getBoundingClientRect().top;
  }
</script>

<Dialog.Root {open} onOpenChange={(o) => { if (!o) onclose(); }}>
  <Dialog.Content class="sm:max-w-4xl max-h-[90vh] flex flex-col">
    <Dialog.Header>
      <Dialog.Title>Help</Dialog.Title>
      <Dialog.Description class="sr-only">Learn how to use Grove Bench and what the interface elements mean.</Dialog.Description>
    </Dialog.Header>

    <div class="flex gap-3 flex-1 min-h-0 overflow-hidden">
      <!-- Topic sidebar -->
      <nav aria-label="Help pages" class="w-48 shrink-0 overflow-auto border-r border-border pr-3">
        {#each sections as [section, sectionTopics] (section)}
          <div class="mb-3">
            <SectionLabel>{section}</SectionLabel>
            {#each sectionTopics as topic (topic.id)}
              <button
                onclick={() => selectedTopicId = topic.id}
                aria-current={selectedTopicId === topic.id ? 'page' : undefined}
                class="w-full text-left text-xs px-2 py-1 transition-colors
                  {selectedTopicId === topic.id ? 'bg-sidebar-accent text-foreground' : 'text-muted-foreground hover:bg-sidebar-accent/50'}"
              >
                {topic.title}
              </button>
            {/each}
          </div>
        {/each}
      </nav>

      <!-- Content area -->
      <div class="flex-1 min-w-0 overflow-auto text-sm" bind:this={contentEl}>
        <MarkdownBlock content={withPageLinks(selectedTopic.content)} onanchor={(href: string) => void openPageLink(href)} />
      </div>
    </div>

    <Dialog.Footer>
      <Button variant="secondary" onclick={onclose}>Close</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
