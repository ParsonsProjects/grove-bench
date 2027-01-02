# Landing page

The Grove Bench site, published to GitHub Pages by `deploy-landing.yml` on
pushes to main. A light, product-style page in Grove Bench's world: it turns
from morning to night as you scroll, and a path runs down its left edge. One
agent walks down it, trees sprout as it nears them, and at each section it
sits on a bench in that section's pose.

```bash
cd landing
npm run dev       # dev server
npm run build     # builds into landing/dist
```

## How the page is put together

- `index.html`: meta tags, structured data and the `<noscript>` fallback for
  crawlers. Keep the fallback's copy in step with `src/sections/content.js`.
- `src/App.svelte`: the page plus the analytics consent banner
  (`ConsentBanner.svelte`, `lib/analytics.js`; nothing is sent before
  consent, and posthog-js only downloads after it). **analytics choices** in
  the footer opens the banner again; declining there stops it and deletes
  what PostHog stored.
- `src/trail/`: the page layout (`Trail.svelte`) and the path (`Rail.svelte`).
- `src/sections/`: the sections and their copy (`content.js`), the
  day-to-night palette and type (`day.css`, with the same colours in
  `sky.js`), and scroll tracking with the "arrive" reveal
  (`scroll.svelte.js`).
- `src/shared/app/`: a copy of the app window's look, checked against the
  app in its demo mode (`demo.html`). The hero uses it with sample
  threads; visitors can click threads, tabs and the permission
  prompt. On phones the hero shows the sidebar and the open prompt instead,
  at full size.
- `src/shared/app-art.js`: the app's own sprite code from `src/renderer/lib`,
  so every pose, colour, look and scene is what the app draws, and its brand
  (`src/shared/brand.ts`: PALETTE, NIGHT, PAPER, STATUS, FONTS). The deploy workflow
  also runs when those files change.
- `src/lib/brand.js`: the brand for the page. `applyBrand()` (run by
  `main.js` before the page mounts) sets its colours and fonts as CSS
  variables, so stylesheets use `var(--forest)`, `var(--night-card)` or
  `var(--status-working)` rather than copies of the values.

## Share image

`public/og-image.png` (1200x630) is rendered from `og.html` and
`src/og/OgImage.svelte`, using the page's own characters and app sidebar.
To update it, run `npm run dev`, open `/grove-bench/og.html` in a 1200x630
window (Chrome DevTools' device toolbar works) and take a screenshot. The
build leaves `og.html` out of the site.

## Analytics events

Only after consent: `download_click`, `github_click` and `docs_click` (with a
`location` such as `trail-hero`), `footer_click` (with the link), and
`trail_conversation_open` when a visitor opens a sample thread in the
hero.

The deploy reads the PostHog project key from the `POSTHOG_API_KEY`
repository variable (Settings, Secrets and variables, Actions, Variables).
Without it the build leaves posthog-js out and sends nothing. For a local
build, set `VITE_POSTHOG_API_KEY` (and optionally `VITE_POSTHOG_HOST`).

### The look

Type, buttons and labels come from the app, not from a generic product page:

- Headings are plain sentence case in JetBrains Mono. The opening and
  closing lines are messages you send, with the thread's prompt mark,
  brand green bar and a blinking caret.
- Each section is labelled with a branch name (`Branch.svelte`): the trail is
  main and the sections branch off it.
- Buttons are the app's: square, flat, 1px edge.
- The founder note is a commit in the Terminal tab (`git log -1`, signed off
  by Parsons Projects; cmd.exe prompt, as the app's terminal uses).
- Straight after it, a heads-up note (`Honest.svelte`) says plainly that
  it's a vibe-coded side project, so bugs and changes are likely. Its
  character sits in the app's error pose. It's on a flat band in the
  founder note's end colour, and the walker passes it without stopping.
- What you get is a file added in the Changes tab, one green line each.
- The FAQ is a Thread: each question is your message, opening it shows the
  reply.
- Under the hero window, a line says what the thread you point at is
  doing, in the help pages' words. Opening the sleeping one wakes it.

### The path

- The agent starts on the first bench, half way down the window, and stands
  up when you scroll. It only steps while the page moves.
- At each section it sits down (the plain seated pose first, then the
  section's pose): ready, working, working, waiting for you, finished,
  asking, asleep.
- It never walks off either end: the last bench is at the end of the path,
  as far down as it can get, so at the bottom of the page it's asleep there.
- Each feature sits on a side path off the trail, pictures alternating
  sides. Side paths grow out as the agent nears them; any element with
  `data-spur` gets one.
- Trees ahead of it sprout as it nears them and stay grown. Lamps along the
  last stretch light up at night.
- The art is 4x on wide screens, 3x on mid-size and 2x on phones.

### Day into night

Each band's colours run into the next. The nav takes the exact colour of
the sky behind it and switches to light text over dark sky; its clock runs
from 08:00 to 22:00 with the page. The sunset band sinks the sun behind a
treeline as it scrolls up.

## Copy

Facts follow `README.md`, `docs/help` and the source (requirements, modes,
the FAQ's SmartScreen and privacy answers). Git is recommended, not
required (`src/main/prerequisites.ts`), and Claude Code is optional with an
API key, so the page never lists either as a must. The founder note is
signed Parsons Projects.

The app window shows the app's dark theme, its default, as a product shot on
the light page: NIGHT neutrals, leaf green as primary, and each thread status
in its dark colour (green working, amber needs you, blue finished a turn).
Around it the page follows the light theme: forest green buttons with white
text, deep sky links. The dusk and night bands switch to leaf green.

## Checked

- Chromium at 15 sizes, from 320x568 to 2560x1440, including the common
  Windows laptop sizes (1366x768, 1536x864) and the widths where the layout
  switches (760, 860, 900, 960). An audit script checked each one for
  sideways scrolling, clipped text, words past the edge, trail art over
  words and small tap targets on phones.
- With reduced motion, everything is visible and scenes rest on their last
  frame.
- Not yet: other browsers, real phones, screen readers.
