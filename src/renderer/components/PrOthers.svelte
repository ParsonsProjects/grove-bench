<script lang="ts">
  /**
   * The thread's other PRs, in the PR tab: a replaced PR on the same branch,
   * a stacked PR into another base, or one the agent opened from a second
   * branch. Only one PR is followed at a time; Follow swaps it.
   */
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { prStore } from '../stores/pr.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { prShipTrack } from '../lib/ship-track.js';
  import type { PrInfo } from '../../shared/types.js';
  import ShipDot from './ShipDot.svelte';
  import PrSection from './PrSection.svelte';

  let { id, prs }: { id: string; prs: PrInfo[] } = $props();
</script>

<PrSection label="Other PRs in this thread" testid="other-prs">
  {#each prs as other (other.number)}
    {@const track = prShipTrack(other)}
    <!-- Coloured as the header's icon would be, were it followed. -->
    <div class="flex items-center gap-2">
      <ShipDot state={track.stage.state} />
      <span
        class="min-w-0 flex-1 truncate text-muted-foreground"
        title="{other.title ? `${other.title}: ` : ''}{other.headRefName ?? '?'} → {other.baseRefName ?? '?'} ({track.summary})"
      ><span class="text-foreground">#{other.number}</span> {other.isDraft ? 'draft' : (other.state ?? 'open').toLowerCase()}{other.title ? `: ${other.title}` : ''}</span>
      <Button
        variant="link"
        size="inline"
        onclick={() => prStore.setPrimary(id, other.number)}
        aria-label="Follow #{other.number}"
        title="Follow this PR instead: this tab, alerts and automatic turns switch to it"
      >
        Follow
      </Button>
      <Button variant="external" size="icon-2xs" onclick={() => window.groveBench.openExternal(other.url)} title="Open #{other.number} on GitHub" aria-label="Open #{other.number} on GitHub">
        <ExternalLink />
      </Button>
    </div>
  {/each}
</PrSection>
