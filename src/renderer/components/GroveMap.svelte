<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
  import AgentSprite from './AgentSprite.svelte';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { sessionSpriteState } from '../lib/session-sprite-state.js';
  import { sessionRepoColor } from '../lib/session-repo-color.js';
  import { agentUp } from '../lib/thread-working.js';
  import { AGENT_SPRITES, SPRITE_W, type AgentSpriteState } from '../lib/agent-sprite.js';
  import { layoutGroveMap, MAP_SCALE, type MapProject, type MapThread } from '../lib/grove-map.js';
  import { SCENE, BLOOMS, type MapTime } from '../lib/grove-map-art.js';
  import { focusMessageBox } from '../lib/return-focus.js';
  import { takeFocusOnShow } from '../lib/list-focus.js';
  import { prefersLight, onColorSchemeChange } from '../lib/terminal-theme.js';

  /**
   * The grove map (alpha, Settings > Grove map): the landing when no thread
   * is open, in place of the Pick a thread list. The same open threads, as
   * people at desks in a room per project (lib/grove-map.ts lays it out).
   * Click someone to open their thread; drag the map to look around. Each
   * person is a button, so Tab and Enter do it too.
   *
   * The scenery is one canvas, drawn at one pixel per art unit and scaled up
   * with crisp edges. The people are the grove characters (AgentSprite),
   * with their states, colours and labels, drawn over it with their tags.
   */

  // The same threads as Pick a thread, a room per project. Not in the
  // sidebar's order, which can change as threads work (the Age sort): a map
  // stays put. Rooms follow the Projects list, and people sit in the order
  // their threads started.
  let projects = $derived.by((): MapProject[] => {
    const byRepo = new Map<string, MapProject>();
    const started = new Map<string, number>();
    for (const s of store.openConversations) {
      let p = byRepo.get(s.repoPath);
      if (!p) {
        p = { repo: s.repoPath, name: store.repoDisplayName(s.repoPath), color: sessionRepoColor(s.id), threads: [] };
        byRepo.set(s.repoPath, p);
      }
      started.set(s.id, s.createdAt ?? 0);
      p.threads.push({
        id: s.id,
        name: s.displayName || s.branch || 'New thread',
        state: sessionSpriteState(s),
        helpers: agentUp(s) ? backgroundTaskStore.runningAgents(s.id).length : 0,
      });
    }
    const place = (repo: string) => {
      const i = store.repos.indexOf(repo);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    const byStart = (a: MapThread, b: MapThread) => (started.get(a.id) ?? 0) - (started.get(b.id) ?? 0) || a.id.localeCompare(b.id);
    return [...byRepo.values()]
      .sort((a, b) => place(a.repo) - place(b.repo) || a.repo.localeCompare(b.repo))
      .map((p) => ({ ...p, threads: [...p.threads].sort(byStart) }));
  });
  // Day in the light theme, night in the dark one, following the Theme
  // setting as it changes.
  let light = $state(prefersLight());
  $effect(() => onColorSchemeChange((isLight) => { light = isLight; }));
  let time = $derived<MapTime>(light ? 'day' : 'night');
  let scene = $derived(SCENE[time]);

  // The map fills the view's width, its rooms in as many columns as fit.
  // Measured in whole art units, so it's laid out again only when that
  // changes. 0 until measured (and in tests): two columns.
  let viewport = $state<HTMLDivElement>();
  let viewUnits = $state(0);
  $effect(() => {
    const el = viewport;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => { viewUnits = Math.floor(el.clientWidth / MAP_SCALE); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });

  let map = $derived(layoutGroveMap(projects, time, viewUnits > 0 ? viewUnits * MAP_SCALE : undefined));

  // The scenery only changes with the rooms: which projects, their colours
  // and how many threads each has, and the map's width, not what the
  // threads are doing.
  let shape = $derived(`${time}\u0002${map.cols}\u0002` + projects.map((p) => `${p.repo}\u0000${p.color ?? ''}\u0000${p.threads.length}`).join('\u0001'));

  // Cloud shade crosses the map (cloud-drift, from 520px off the left edge
  // to 100px off the right) at 1720px in 140s, whatever its width.
  let cloudSeconds = $derived(Math.round(((map.width + 620) * 140) / 1720));

  let canvas = $state<HTMLCanvasElement>();
  $effect(() => {
    void shape;
    const el = canvas;
    if (!el) return;
    const { scenery, cols, rows } = untrack(() => map);
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = el.getContext('2d');
    } catch {
      // No canvas (tests): the people and their tags still show.
    }
    if (!ctx) return;
    // Sized here, not in the markup: resizing a canvas clears it, and the
    // markup can catch up after this has drawn (when the width was measured
    // in the same update), leaving it blank.
    if (el.width !== cols) el.width = cols;
    if (el.height !== rows) el.height = rows;
    ctx.clearRect(0, 0, el.width, el.height);
    for (const p of scenery) {
      ctx.fillStyle = p.fill;
      ctx.fillRect(p.x, p.y, p.w, p.h);
    }
  });

  /** Each state's screen: lit in the status colour while something is
   *  going on, dark when the thread is quiet. */
  const SCREEN_CLASS: Partial<Record<AgentSpriteState, string>> = {
    working: 'bg-status-working',
    starting: 'bg-status-working',
    installing: 'bg-status-working',
    permission: 'bg-status-attention',
    asking: 'bg-status-attention',
    unread: 'bg-status-unread',
    error: 'bg-status-error',
  };

  // Drag to look around. The click that ends a drag opens nobody; the next
  // one does, from the keyboard too.
  let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  let dragged = false;

  function onScrollbar(e: PointerEvent, el: HTMLDivElement): boolean {
    const box = el.getBoundingClientRect();
    return (el.offsetWidth > el.clientWidth && e.clientX - box.left >= el.clientWidth)
      || (el.offsetHeight > el.clientHeight && e.clientY - box.top >= el.clientHeight);
  }

  function onpointerdown(e: PointerEvent) {
    // A new press: whatever ended the last drag has passed.
    dragged = false;
    // A scrollbar scrolls the usual way.
    if (e.button !== 0 || !viewport || onScrollbar(e, viewport)) return;
    drag = { x: e.clientX, y: e.clientY, left: viewport.scrollLeft, top: viewport.scrollTop, moved: false };
  }
  function onpointermove(e: PointerEvent) {
    if (!drag || !viewport) return;
    // The button came up somewhere the map didn't hear it: the drag is over.
    if ((e.buttons & 1) === 0) {
      drag = null;
      return;
    }
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      drag.moved = true;
      viewport.setPointerCapture?.(e.pointerId);
    }
    if (drag.moved) {
      viewport.scrollLeft = drag.left - dx;
      viewport.scrollTop = drag.top - dy;
    }
  }
  function onpointerup() {
    if (drag?.moved) {
      dragged = true;
      // The click, if any, comes in the same task as this.
      setTimeout(() => { dragged = false; }, 0);
    }
    drag = null;
  }

  onMount(() => void takeFocusOnShow(() => viewport));

  function open(id: string) {
    if (dragged) return;
    store.activeSessionId = id;
    store.clearNeedsAttention(id);
    focusMessageBox(id);
  }
</script>

<div
  class="flex-1 min-h-0 flex flex-col bg-background"
  style="--map-backdrop: {scene.backdrop}; --sign-fill: {scene.signFill}; --sign-edge: {scene.signEdge}; --sign-shadow: {scene.signShadow}; --sign-text: {scene.signText}; --sign-count: {scene.signCount}; --screen-edge: {scene.screenEdge}; --screen-off: {scene.screenOff}; --lamp-light: {scene.lampLight}; --lamp-light-far: {scene.lampLightFar}; --firefly: {scene.firefly}; --cloud: {scene.cloud}; --cloud-far: {scene.cloudFar}; --dusk: {scene.dusk}"
>
  <div class="flex items-center flex-wrap gap-x-3 gap-y-1 px-3 py-2 border-b border-border shrink-0">
    <h1 class="font-pixel text-base text-foreground/90">Pick a thread</h1>
    <p class="text-caption text-muted-foreground">Click someone to open their thread, or choose one from the sidebar. Drag the map to look around, or go from one to the next with Tab.</p>
  </div>

  <div
    bind:this={viewport}
    class="map-viewport flex-1 min-h-0 overflow-auto"
    role="presentation"
    {onpointerdown}
    {onpointermove}
    {onpointerup}
    onpointercancel={onpointerup}
  >
    <div
      class="relative mx-auto overflow-hidden select-none"
      style="width: {map.width}px; height: {map.height}px; --map-width: {map.width}px"
      role="group"
      aria-label="Threads by project"
      data-grove-map
      data-time={time}
    >
      <canvas
        bind:this={canvas}
        class="map-scenery absolute inset-0"
        style="width: {map.width}px; height: {map.height}px"
        aria-hidden="true"
      ></canvas>

      {#each map.rooms as room (room.repo)}
        <section class="absolute" style="left: {room.x}px; top: {room.y}px; width: {room.w}px; height: {room.h}px" aria-label={room.name}>
          <!-- The room's sign, on its back wall. Part of the scenery, so in its colours. -->
          <div class="room-sign absolute left-1/2 -translate-x-1/2 top-1.5 flex items-center gap-2 px-2.5 py-1 whitespace-nowrap">
            {#if room.color}<span class="size-2 shrink-0" style="background: {room.color}" aria-hidden="true"></span>{/if}
            <h2 class="font-pixel text-base leading-4">{room.name}</h2>
            <span class="text-caption room-sign-count">{room.threads} {room.threads === 1 ? 'thread' : 'threads'}</span>
          </div>

          {#each map.helpers.filter((h) => h.repo === room.repo) as h (h.key)}
            <span class="absolute pointer-events-none" style="left: {h.x - room.x}px; top: {h.y - room.y}px" aria-hidden="true">
              <AgentSprite state="working" seed={h.seed} projectColor={h.projectColor} scale={MAP_SCALE / 2} facing="back" />
            </span>
          {/each}

          {#each map.seats.filter((s) => s.repo === room.repo) as seat (seat.id)}
            <button
              type="button"
              class="seat absolute text-left focus-visible:outline-2 focus-visible:outline-ring hover:bg-accent/40"
              style="left: {seat.x - room.x}px; top: {seat.y - room.y}px; width: {seat.w}px; height: {seat.h}px"
              aria-label="{seat.name}: {AGENT_SPRITES[seat.state].label}"
              title={seat.name}
              data-seat={seat.id}
              data-region-focus
              onclick={() => open(seat.id)}
            >
              {#if seat.screen}
                <span
                  class="screen absolute {SCREEN_CLASS[seat.state] ?? 'screen-off'}"
                  style="left: {seat.screen.x}px; top: {seat.screen.y}px; width: {SPRITE_W * MAP_SCALE * 0.6}px; height: {MAP_SCALE * 3}px"
                  aria-hidden="true"
                ></span>
              {/if}
              <span
                class="absolute overflow-hidden"
                style="left: {seat.spriteX}px; top: {seat.spriteY}px; {seat.cropRows ? `height: ${seat.cropRows * MAP_SCALE}px` : ''}"
              >
                <AgentSprite state={seat.state} seed={seat.id} projectColor={seat.projectColor} scale={MAP_SCALE} facing={seat.facing} />
              </span>
              <span
                class="absolute -translate-x-1/2 flex items-center gap-1.5 max-w-32 px-1.5 py-0.5 bg-card border border-border text-caption leading-3.5 text-foreground whitespace-nowrap"
                style="left: {seat.tagX}px; top: {seat.tagY}px"
              >
                <span dir="auto" class="truncate">{seat.name}</span>
              </span>
              {#if seat.callout}
                <span
                  class="absolute -translate-x-1/2 flex items-center gap-1.5 px-1.5 py-px bg-card border text-caption leading-3.5 whitespace-nowrap
                    {seat.callout === 'error' ? 'border-status-error text-status-error' : 'border-status-attention text-status-attention'}"
                  style="left: {seat.tagX}px; top: {seat.calloutY}px"
                >
                  <Pulse tone={seat.callout} size="xs" motion={seat.callout === 'error' ? 'none' : 'pulse'} />
                  {seat.callout === 'error' ? 'Error' : 'Needs you'}
                </span>
              {/if}
            </button>
          {/each}
        </section>
      {/each}

      <!-- Over everything, taking no clicks: lamp light and fireflies by
           night; butterflies and drifting cloud shade by day. -->
      {#each map.glows as g, i (i)}
        <span class="glow absolute pointer-events-none" style="left: {g.x - g.size / 2}px; top: {g.y - g.size / 2}px; width: {g.size}px; height: {g.size}px" aria-hidden="true"></span>
      {/each}
      {#each map.flies as f, i (i)}
        {#if time === 'day'}
          <span class="butterfly absolute pointer-events-none" style="left: {f.x}px; top: {f.y}px; animation-delay: {f.delay}s; --wing: {BLOOMS[i % BLOOMS.length]}" aria-hidden="true"></span>
        {:else}
          <span class="firefly absolute pointer-events-none" style="left: {f.x}px; top: {f.y}px; animation-delay: {f.delay}s" aria-hidden="true"></span>
        {/if}
      {/each}
      {#if time === 'day'}
        {#each [40, 380, 640] as top, i (i)}
          <span
            class="cloud absolute pointer-events-none"
            style="left: 0; top: {top}px; animation-duration: {cloudSeconds}s; animation-delay: {-Math.round(cloudSeconds * (20 + i * 50) / 140)}s"
            aria-hidden="true"
            data-cloud
          ></span>
        {/each}
      {/if}
      <span class="vignette absolute inset-0 pointer-events-none" aria-hidden="true"></span>
    </div>
  </div>
</div>

<style>
  /* Colours come from SCENE (grove-map-art.ts), by day or by night. */
  .map-viewport {
    background: var(--map-backdrop);
    cursor: grab;
  }
  .map-viewport:active {
    cursor: grabbing;
  }
  .map-scenery {
    image-rendering: pixelated;
  }
  .room-sign {
    background: var(--sign-fill);
    border: 2px solid var(--sign-edge);
    box-shadow: 0 4px 0 var(--sign-shadow);
    color: var(--sign-text);
  }
  .room-sign-count {
    color: var(--sign-count);
  }
  .screen {
    border: 1px solid var(--screen-edge);
  }
  .screen-off {
    background: var(--screen-off);
  }
  .glow {
    mix-blend-mode: screen;
    background: radial-gradient(closest-side, var(--lamp-light), var(--lamp-light-far) 50%, transparent 100%);
  }
  .firefly {
    width: 4px;
    height: 4px;
    background: var(--firefly);
    animation: firefly-glow 3.2s ease-in-out infinite;
  }
  @keyframes firefly-glow {
    0%, 100% { opacity: 0.1; }
    50% { opacity: 0.9; }
  }
  /* Two pixels of wing either side, folding as it flies. */
  .butterfly {
    width: 6px;
    height: 4px;
    background: var(--wing);
    box-shadow: 6px 0 0 var(--wing);
    animation: butterfly-flutter 2.4s ease-in-out infinite;
  }
  @keyframes butterfly-flutter {
    0%, 100% { transform: translate(0, 0) scaleX(1); }
    25% { transform: translate(4px, -6px) scaleX(0.4); }
    50% { transform: translate(10px, -2px) scaleX(1); }
    75% { transform: translate(5px, 4px) scaleX(0.4); }
  }
  /* A cloud's shadow passing over, slowly. */
  .cloud {
    width: 420px;
    height: 200px;
    mix-blend-mode: multiply;
    background: radial-gradient(closest-side, var(--cloud), var(--cloud-far) 60%, transparent 100%);
    animation: cloud-drift 140s linear infinite;
  }
  /* From just off the left edge to just off the right, whatever the width. */
  @keyframes cloud-drift {
    from { transform: translateX(-520px); }
    to { transform: translateX(calc(var(--map-width) + 100px)); }
  }
  .vignette {
    box-shadow: inset 0 0 180px 30px var(--dusk);
  }
  @media (prefers-reduced-motion: reduce) {
    .firefly {
      animation: none;
      opacity: 0.6;
    }
    .butterfly,
    .cloud {
      animation: none;
    }
  }
</style>
