<script lang="ts">
  /** Under Committed's files: some of the commits aren't on GitHub yet. */
  let { count }: { count: number } = $props();
</script>

<p class="border-t border-border px-2 py-1.5 shrink-0 text-micro text-muted-foreground" data-testid="unpushed-note">
  {count} commit{count === 1 ? '' : 's'} not pushed yet
</p>
