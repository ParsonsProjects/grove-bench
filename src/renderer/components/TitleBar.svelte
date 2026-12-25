<script lang="ts">
  import { PIXEL_TREE } from '../lib/pixel-tree.js';
  import UpdateNotification from './UpdateNotification.svelte';
  import AgentMonitorTrigger from './AgentMonitorTrigger.svelte';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { helpStore } from '../stores/help.svelte.js';
  import { goHome } from '../lib/go-home.js';
  import { store } from '../stores/sessions.svelte.js';
  import { panelStore } from '../stores/panels.svelte.js';
  import { boardStore } from '../stores/board.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';

  /** The open thread's name, while the sidebar that shows it is collapsed. */
  const threadName = $derived.by(() => {
    if (!panelStore.isCollapsed('sidebar') || boardStore.open || draftStore.visible) return null;
    const session = store.sessions.find((s) => s.id === store.activeSessionId);
    return session ? session.displayName || session.branch || store.repoDisplayName(session.repoPath) : null;
  });

  // Help (with every help page) loads when first opened, then stays mounted.
  const loadHelpPanel = lazyComponent(() => import('./HelpPanel.svelte'));
  let helpOpened = $state(false);
  $effect(() => { if (helpStore.open) helpOpened = true; });

  /** F1 opens Help from anywhere in the app. It listens in the capture
   *  phase because the terminal (xterm) stops the keys it handles from
   *  bubbling, and stops F1 there so the shell doesn't get it too. */
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'F1' || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    helpStore.show();
  }
  $effect(() => {
    window.addEventListener('keydown', onKeydown, true);
    return () => window.removeEventListener('keydown', onKeydown, true);
  });

  let isMaximized = $state(false);

  let checkSeq = 0;
  async function checkMaximized() {
    const seq = ++checkSeq;
    const maximized = await window.groveBench.winIsMaximized();
    if (seq === checkSeq) isMaximized = maximized;
  }

  // Dragging a window edge fires resize many times a second: ask main once
  // it settles (maximizing fires resize too), not once per event.
  const RESIZE_SETTLE_MS = 150;
  $effect(() => {
    void checkMaximized();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void checkMaximized(), RESIZE_SETTLE_MS);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  });

  // Match pixel-bg: 4px rects on a 6px grid (4px pixel + 2px gap).
  const GRID = 6;        // 6px cell (matches pixel-bg's 6x6 tiling)
  const PX_SIZE = 4;     // 4px pixel size
  const TB_HEIGHT = 32;  // titlebar height in px
  const TB_WIDTH = 1600; // generate enough columns for wide screens
  const DISSOLVE_START_PX = TB_WIDTH * 0.28;
  const DISSOLVE_END_PX = TB_WIDTH * 0.58;

  function hash(a: number, b: number): number {
    let h = (a * 2654435761) ^ (b * 340573321);
    h = ((h >>> 16) ^ h) * 0x45d9f3b;
    h = ((h >>> 16) ^ h) * 0x45d9f3b;
    return ((h >>> 16) ^ h) >>> 0;
  }
  function rand(a: number, b: number): number {
    return (hash(a, b) % 10000) / 10000;
  }

  // Sky pixels (the palette's sky: the title bar is the sky over the
  // grove), snapped to the same 6px grid, dissolve left to right
  const bluePixels: { left: number; top: number; opacity: number; delay: number }[] = [];
  for (let i = 0; i < 40; i++) {
    const raw = (i / 40);
    const leftPx = Math.round((raw * raw * 0.65 * TB_WIDTH) / GRID) * GRID;
    const topPx = Math.round((((i * 17 + 3) % 80 + 10) / 100 * TB_HEIGHT) / GRID) * GRID;
    const opacity = 0.35 - raw * raw * 0.25;
    const delay = (i * 0.7) % 5;
    bluePixels.push({ left: leftPx, top: topPx, opacity, delay });
  }

  // All grey pixels generated on one grid — no tiling pattern in titlebar.
  // Solid on the left, disintegrating to the right. Single system = no seam.
  const greyPixels: { left: number; top: number; opacity: number; color: string }[] = [];

  for (let x = 0; x < DISSOLVE_END_PX; x += GRID) {
    for (let y = 0; y < TB_HEIGHT; y += GRID) {
      const dist = Math.max(0, (x - DISSOLVE_START_PX) / (DISSOLVE_END_PX - DISSOLVE_START_PX));

      // Before dissolve zone: all pixels survive
      // In dissolve zone: cubic dropout
      if (dist > 0) {
        const survive = 1 - dist * dist * dist;
        if (rand(x, y) > survive) continue;
      }

      // Displacement: only in dissolve zone, increases with distance
      let dx = 0, dy = 0;
      if (dist > 0) {
        const driftAmount = dist * dist * 40;
        dx = (rand(y * 7, x * 13) - 0.5) * driftAmount;
        dy = (rand(x * 11, y * 3) - 0.5) * driftAmount;
      }

      const isBlue = rand(x * 3, y * 7) > 0.75;
      const color = isBlue ? 'var(--pixel-sky)' : 'var(--pixel-ink)';
      const opacity = isBlue ? 0.02 : 0.025;

      greyPixels.push({
        left: x + dx,
        top: Math.max(0, Math.min(TB_HEIGHT - PX_SIZE, y + dy)),
        opacity,
        color,
      });
    }
  }

  // Lone scattered outlier pixels drifting far from the body
  for (let i = 0; i < 12; i++) {
    const left = DISSOLVE_END_PX + rand(i, 999) * TB_WIDTH * 0.15;
    const top = rand(i * 7, 333) * (TB_HEIGHT - PX_SIZE);
    const isBlue = rand(i, 77) > 0.6;
    greyPixels.push({
      left,
      top,
      opacity: isBlue ? 0.015 : 0.02,
      color: isBlue ? 'var(--pixel-sky)' : 'var(--pixel-ink)',
    });
  }
</script>

<div class="titlebar flex items-center h-8 bg-card border-b border-border select-none shrink-0 relative overflow-hidden">
  <!-- Individual pixels: solid grid on left, dissolving to scattered on right -->
  {#each greyPixels as g, i (i)}
    <span
      class="absolute"
      style="width:4px;height:4px;left:{g.left}px;top:{g.top}px;background:{g.color};opacity:{g.opacity};"
    ></span>
  {/each}

  <!-- Dissolving blue pixel trail -->
  {#each bluePixels as p, i (i)}
    <span
      class="titlebar-pixel absolute"
      style="
        width: 4px; height: 4px;
        left: {p.left}px;
        top: {p.top}px;
        background: var(--pixel-sky);
        --peak-opacity: {p.opacity};
        animation-delay: {p.delay}s;
      "
    ></span>
  {/each}

  <div class="flex-1 app-drag px-3 flex items-center h-full relative z-10">
    <!-- The way home: no thread open, so the landing shows (Pick a thread,
         or the grove map). Only the tree, so the name still drags the
         window and double-clicks to maximize. -->
    <button
      type="button"
      onclick={goHome}
      class="home-btn -ml-1.5 mr-0.5 h-6 px-1.5 flex items-center hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring transition-colors"
      title="Pick a thread (Ctrl+G)"
      aria-label="Grove Bench: pick a thread"
      aria-keyshortcuts="Control+G"
    >
      <svg width="11" height="13" viewBox="0 0 21 24" fill="none" class="shrink-0" aria-hidden="true">
        <!-- Pixel art tree: 2px pixels with 1px gaps on a 3px grid -->
        {#each PIXEL_TREE as p (`${p.x},${p.y}`)}
          <rect x={p.x} y={p.y} width="2" height="2" fill={p.fill}/>
        {/each}
      </svg>
    </button>
    <span class="text-xs text-muted-foreground shrink-0">Grove Bench</span>
    {#if threadName}
      <span class="ml-2 text-xs text-foreground truncate min-w-0" title={threadName} data-testid="title-thread">
        <span class="text-muted-foreground" aria-hidden="true">/</span> {threadName}
      </span>
    {/if}
    <UpdateNotification />
  </div>
  <div class="flex items-center h-full relative z-10">
    <AgentMonitorTrigger />
    <button
      onclick={() => helpStore.show()}
      class="win-btn h-full px-3 flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      title="Help (F1)"
      aria-label="Help"
    >
      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>
    </button>
    <button
      onclick={() => window.groveBench.winMinimize()}
      class="win-btn h-full px-3 flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      title="Minimize"
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
        <path d="M1 5h8" stroke="currentColor" stroke-width="1.2"/>
      </svg>
    </button>
    <button
      onclick={() => { window.groveBench.winMaximize(); setTimeout(() => void checkMaximized(), 50); }}
      class="win-btn h-full px-3 flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      title={isMaximized ? 'Restore' : 'Maximize'}
    >
      {#if isMaximized}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <rect x="0.5" y="2.5" width="7" height="7" rx="0.5" stroke="currentColor" stroke-width="1.2"/>
          <path d="M2.5 2.5V1.5a1 1 0 011-1h5a1 1 0 011 1v5a1 1 0 01-1 1H7.5" stroke="currentColor" stroke-width="1.2"/>
        </svg>
      {:else}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <rect x="0.5" y="0.5" width="9" height="9" rx="0.5" stroke="currentColor" stroke-width="1.2"/>
        </svg>
      {/if}
    </button>
    <button
      onclick={() => window.groveBench.winClose()}
      class="win-btn h-full px-3 flex items-center justify-center text-muted-foreground hover:bg-destructive hover:text-white transition-colors"
      title="Close"
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
        <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" stroke-width="1.2"/>
      </svg>
    </button>
  </div>
</div>

{#if helpOpened}
  {#await loadHelpPanel() then HelpPanel}
    <HelpPanel open={helpStore.open} topicId={helpStore.topicId} onclose={() => helpStore.close()} />
  {/await}
{/if}

<style>
  .app-drag {
    -webkit-app-region: drag;
  }
  .win-btn,
  .home-btn {
    -webkit-app-region: no-drag;
  }
  .titlebar-pixel {
    opacity: 0;
    animation: titlebar-glow 5s ease-in-out infinite;
  }
  /* Still, at half their peak, when the system asks for less motion. */
  @media (prefers-reduced-motion: reduce) {
    .titlebar-pixel {
      animation: none;
      opacity: calc(var(--peak-opacity, 0.1) / 2);
    }
  }
  @keyframes titlebar-glow {
    0%, 100% { opacity: 0; }
    50% { opacity: var(--peak-opacity, 0.1); }
  }
</style>
