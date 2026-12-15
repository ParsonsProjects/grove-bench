/**
 * The grove map (alpha, Settings > Grove map): where everything goes when
 * no thread is open. Each project is a log cabin room; each of its open
 * threads is a person at a desk. Desks are pushed together in fours: the
 * back row faces you, the front row faces away, its screens lit in the
 * thread's status colour. Rooms stack in as many columns as the view has
 * room for, joined by paths, with a garden below and trees in the space
 * between; the grass runs to the view's edges.
 *
 * Everything here is plain data on a 6px grid ("art units"), so the layout
 * can be tested without a DOM. GroveMap.svelte draws the scenery on a canvas
 * and the people, tags and banners on top.
 */
import type { AgentSpriteState } from './agent-sprite.js';
import {
  type Art, type MapTime, GROUND, BLOOMS, ROOM, ROCK, MUSHROOM, BENCH, SIGNPOST, CLOCK, NOTICE_BOARD, BOOKSHELF, BIG_PLANT,
  DESK_PLANT, CRATE, PAPERS, MUG, EASEL, WATERING_CAN, SPROUT, FLAG, fence, desks, sceneryArt,
} from './grove-map-art.js';

/** Screen pixels per art unit. */
export const MAP_SCALE = 6;

/** A room's width, its back wall's height, and the desks' left edge. */
const ROOM_W = 76;
const WALL_H = 16;
const DESK_X = 16;
/** A seat's width: one desk. */
const SEAT_W = 22;
/** The first back row's top, and the distance from one cluster of four
 *  desks to the next, room for the banners in between. */
const FIRST_ROW = 25;
const CLUSTER_STRIDE = 37;
/** A column of rooms: the room 6 units in, then the path its rooms turn to
 *  2 units past the room, then the gap to the next column. */
const COLUMN_W = 88;
const COLUMN_PAD = 6;
const GUTTER_GAP = 2;
const PATH_W = 4;
/** The gap between rooms in a column (a path runs through it). */
const FIRST_ROOM_Y = 12;
const ROOM_GAP = 16;
/** The door: a gap in the front step, centred. */
const DOOR_X = 34;
const DOOR_W = 8;
/** The garden as drawn for two columns of rooms; a wider map adds more of
 *  it either side, a step at a time. */
const GARDEN_W = 176;
const GARDEN_H = 44;
const GARDEN_STEP = 44;
/** The back row's people show down to their laptop: the desk hides the rest. */
const BACK_ROW_ROWS = 7;

export interface MapThread {
  id: string;
  name: string;
  state: AgentSpriteState;
  /** Background agents (subagents) it is running now. */
  helpers: number;
}

export interface MapProject {
  repo: string;
  name: string;
  /** The project colour, or null when there is none to show. */
  color: string | null;
  /** Its open threads, in sidebar order. */
  threads: MapThread[];
}

/** One rectangle of scenery, in art units. */
export interface Pixel { x: number; y: number; w: number; h: number; fill: string }

/** A thread's seat. Positions are screen pixels on the map. */
export interface MapSeat {
  id: string;
  /** Its project, whose room it is in. */
  repo: string;
  name: string;
  state: AgentSpriteState;
  projectColor: string | null;
  /** 'front': back row, facing you. 'back': front row, facing its desk. */
  facing: 'front' | 'back';
  /** The click area. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The person, relative to the click area; `cropRows` hides what the
   *  desk covers. */
  spriteX: number;
  spriteY: number;
  cropRows: number | null;
  /** The name tag's centre and top, and the banner's top. */
  tagX: number;
  tagY: number;
  calloutY: number;
  /** The front row's lit screen, relative to the click area. */
  screen: { x: number; y: number } | null;
  callout: 'attention' | 'error' | null;
}

/** A subagent at work beside its thread's desk. Screen pixels. */
export interface MapHelper { key: string; repo: string; seed: string; projectColor: string | null; x: number; y: number }

/** A room, for its sign. Screen pixels. */
export interface MapRoom { repo: string; name: string; color: string | null; threads: number; x: number; y: number; w: number; h: number }

/** A pool of lamp light, centred on x, y. Screen pixels. */
export interface MapGlow { x: number; y: number; size: number }

/** A firefly. Screen pixels, and a delay so they don't blink together. */
export interface MapFly { x: number; y: number; delay: number }

export interface GroveMapLayout {
  /** The scenery's size in art units (the canvas), and on screen. */
  cols: number;
  rows: number;
  width: number;
  height: number;
  rooms: MapRoom[];
  seats: MapSeat[];
  helpers: MapHelper[];
  /** Back to front. */
  scenery: Pixel[];
  glows: MapGlow[];
  flies: MapFly[];
}

interface Rect { x: number; y: number; w: number; h: number }

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 });

/** FNV-1a over two numbers: the same spot always gets the same thing. */
function hash2(a: number, b: number): number {
  let h = 0x811c9dc5;
  for (const n of [a, b, a * 31 + b]) {
    h ^= n & 0xffff;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

/** Mulberry32: a small seeded random number generator, giving [0, 1). */
function seeded(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A room's height for `n` threads: a cluster of four desks per four
 *  threads, the last with a front row only when it has more than two. */
export function roomHeight(n: number): number {
  const clusters = Math.max(1, Math.ceil(n / 4));
  const last = n - (clusters - 1) * 4;
  return FIRST_ROW + CLUSTER_STRIDE * (clusters - 1) + (last > 2 ? 35 : 27);
}

function callout(state: AgentSpriteState): MapSeat['callout'] {
  if (state === 'permission' || state === 'asking') return 'attention';
  if (state === 'error') return 'error';
  return null;
}

/** Turns a map into runs of one colour, placed at x, y. */
function draw(out: Pixel[], a: Art, x: number, y: number): void {
  a.rows.forEach((row, dy) => {
    let dx = 0;
    while (dx < row.length) {
      const key = row[dx];
      if (key === '.' || !(key in a.pal)) {
        dx++;
        continue;
      }
      let w = 1;
      while (row[dx + w] === key) w++;
      out.push({ x: x + dx, y: y + dy, w, h: 1, fill: a.pal[key] });
      dx += w;
    }
  });
}

const size = (a: Art): { w: number; h: number } => ({ w: a.rows[0].length, h: a.rows.length });

/** How many columns of rooms fit `viewWidth` screen pixels: as many as
 *  fit, at least one, and no more than there are rooms. */
function mapColumns(rooms: number, viewWidth: number): number {
  return Math.max(1, Math.min(rooms, Math.floor(viewWidth / (COLUMN_W * MAP_SCALE))));
}

/** `time` follows the theme: night in the dark one, day in the light one.
 *  `viewWidth`, in screen pixels: the width to fill, with the rooms in as
 *  many columns as fit and centred, the grass running out to the edges.
 *  When one column is wider than that, the map is one column wide. */
export function layoutGroveMap(projects: MapProject[], time: MapTime = 'night', viewWidth = GARDEN_W * MAP_SCALE): GroveMapLayout {
  const M = MAP_SCALE;
  // The same places by day and by night, in their own colours; only the
  // night has lamp light.
  const groundColours = GROUND[time];
  const roomColours = ROOM[time];
  const { ROUND_TREE, PINE, SMALL_TREE, BUSH, POND, LAMP_POST, WINDOW, LANTERN } = sceneryArt(time);
  const lit = time === 'night';
  const shown = projects.filter((p) => p.threads.length > 0);

  const columns = mapColumns(shown.length, viewWidth);
  /** The map's width, in art units. */
  const mapW = Math.max(columns * COLUMN_W, Math.floor(viewWidth / M));
  const firstColumn = Math.floor((mapW - columns * COLUMN_W) / 2);
  const columnX = (c: number) => firstColumn + c * COLUMN_W + COLUMN_PAD;
  /** The path down the right of column `c`. */
  const gutterX = (c: number) => columnX(c) + ROOM_W + GUTTER_GAP;
  /** The one a column's rooms turn to: columns in pairs share the path
   *  between them; a column left over uses the one on its left, or on its
   *  right when it's the only one. */
  const gutterOf = (c: number) => (c % 2 === 1 || (c + 1 === columns && c > 0) ? c - 1 : c);

  // Rooms, into the shortest column (the leftmost of those as short).
  const columnY: number[] = Array.from({ length: columns }, () => FIRST_ROOM_Y);
  const placed = shown.map((p, index) => {
    const column = columnY.indexOf(Math.min(...columnY));
    const h = roomHeight(p.threads.length);
    const room = { project: p, index, column, x: columnX(column), y: columnY[column], w: ROOM_W, h };
    columnY[column] += h + ROOM_GAP;
    return room;
  });
  const lowest = Math.max(FIRST_ROOM_Y, ...placed.map((r) => r.y + r.h));
  const mainPathY = lowest + 12;
  const gardenY = mainPathY + PATH_W + 2;
  const rowsTotal = gardenY + GARDEN_H;

  // A path along the bottom. The lowest room in each column walks straight
  // down to it; a room with another under it turns along the gap between
  // them to a path between the columns.
  const paths: Rect[] = [{ x: 0, y: mainPathY, w: mapW, h: PATH_W }];
  const lastInColumn = new Set(Array.from({ length: columns }, (_, c) => placed.filter((r) => r.column === c).pop()));
  const gutterTop = new Map<number, number>();
  for (const r of placed) {
    const bottom = r.y + r.h;
    const doorMid = r.x + DOOR_X + DOOR_W / 2;
    if (lastInColumn.has(r)) {
      paths.push({ x: doorMid - PATH_W / 2, y: bottom, w: PATH_W, h: mainPathY - bottom });
      continue;
    }
    paths.push({ x: doorMid - PATH_W / 2, y: bottom, w: PATH_W, h: 6 });
    const gutter = gutterOf(r.column);
    const gx = gutterX(gutter);
    paths.push(gx > doorMid
      ? { x: doorMid - PATH_W / 2, y: bottom + 5, w: gx + PATH_W - (doorMid - PATH_W / 2), h: PATH_W }
      : { x: gx, y: bottom + 5, w: doorMid + PATH_W / 2 - gx, h: PATH_W });
    gutterTop.set(gutter, Math.min(gutterTop.get(gutter) ?? Infinity, bottom + 5));
  }
  for (const [gutter, top] of gutterTop) {
    if (top < mainPathY) paths.push({ x: gutterX(gutter), y: top, w: PATH_W, h: mainPathY - top });
  }

  // What the scenery mustn't cover: rooms (with their shadow) and paths.
  const taken: Rect[] = [
    ...placed.map((r) => grow({ x: r.x, y: r.y, w: r.w, h: r.h + 2 }, 2)),
    ...paths.map((p) => grow(p, 1)),
    { x: 0, y: mainPathY - 1, w: mapW, h: rowsTotal - mainPathY + 1 },
  ];
  const isFree = (r: Rect) => r.x >= 0 && r.x + r.w <= mapW && r.y >= 0 && !taken.some((t) => overlaps(r, t));

  const ground: Pixel[] = [{ x: 0, y: 0, w: mapW, h: rowsTotal, fill: groundColours.grass }];
  const rand = seeded(7);
  // As thick on a wide map as a narrow one.
  const spread = mapW / GARDEN_W;
  for (let i = 0; i < Math.round((rowsTotal / 3.5) * spread); i++) {
    ground.push({ x: Math.floor(rand() * mapW), y: Math.floor(rand() * rowsTotal), w: 2 + Math.floor(rand() * 5), h: 1 + Math.floor(rand() * 3), fill: groundColours.patch });
  }
  for (let i = 0; i < Math.round(rowsTotal * spread); i++) {
    const x = Math.floor(rand() * (mapW - 3));
    const y = Math.floor(rand() * (rowsTotal - 2));
    const fill = rand() < 0.5 ? groundColours.tuftDark : groundColours.tuftLight;
    ground.push({ x, y, w: 1, h: 1, fill }, { x: x + 2, y, w: 1, h: 1, fill }, { x: x + 1, y: y + 1, w: 1, h: 1, fill });
  }
  for (let i = 0; i < Math.round((rowsTotal / 6) * spread); i++) {
    ground.push({ x: Math.floor(rand() * mapW), y: Math.floor(rand() * rowsTotal), w: 1, h: 1, fill: BLOOMS[i % BLOOMS.length] });
  }
  for (const p of paths) {
    ground.push({ ...p, fill: groundColours.path }, { x: p.x, y: p.y, w: p.w, h: 1, fill: groundColours.pathEdge });
    for (let i = 0; i < Math.round((p.w * p.h) / 9); i++) {
      ground.push({ x: p.x + 1 + Math.floor(rand() * Math.max(1, p.w - 2)), y: p.y + 1 + Math.floor(rand() * Math.max(1, p.h - 2)), w: 1, h: 1, fill: rand() < 0.5 ? groundColours.pebble : groundColours.pebbleLight });
    }
  }

  // Scenery that stands in the grass, drawn back to front.
  const standing: { art: Art; x: number; y: number }[] = [];
  const glows: MapGlow[] = [];
  const stand = (a: Art, x: number, y: number) => standing.push({ art: a, x, y });
  const lamp = (x: number, y: number) => {
    stand(LAMP_POST, x, y);
    if (lit) glows.push({ x: (x + 2.5) * M, y: (y + 2) * M, size: 220 });
  };

  // The treeline along the top.
  for (let x = 0, i = 0; x < mapW - 6; x += 12, i++) {
    const a = i % 3 === 1 ? ROUND_TREE : PINE;
    stand(a, x - (a === ROUND_TREE ? 1 : 0), -9 + Math.floor(hash2(x, 1) * 5));
  }

  // Lamps by the paths rooms turn to (between columns, or beside the one
  // column), where there's room. Not by a gap between columns that no
  // room turns to, which has no path.
  const usedGutters = new Set(Array.from({ length: columns }, (_, c) => gutterOf(c)));
  for (const gutter of usedGutters) {
    for (let y = FIRST_ROOM_Y + 18; y + 16 < mainPathY; y += 44) {
      const spot = { x: gutterX(gutter) + PATH_W + 1, y, w: 5, h: 16 };
      if (isFree(spot)) {
        lamp(spot.x, spot.y);
        taken.push(spot);
      }
    }
  }

  // The space between: a big tree where a 20-unit square is free, else a
  // smaller thing, chosen by place so it stays put.
  for (let y = 2; y + 20 <= mainPathY - 1; y += 10) {
    for (let x = 0; x + 20 <= mapW; x += 10) {
      const cell = { x, y, w: 20, h: 20 };
      if (!isFree(cell) || hash2(x, y) > 0.55) continue;
      const a = hash2(y, x) < 0.5 ? ROUND_TREE : PINE;
      const { w, h } = size(a);
      const spot = { x: x + Math.floor(hash2(x + 3, y) * (20 - w)), y: y + Math.floor(hash2(x, y + 3) * (20 - h)), w, h };
      stand(a, spot.x, spot.y);
      taken.push(spot);
    }
  }
  const small = [SMALL_TREE, BUSH, BUSH, ROCK, MUSHROOM];
  for (let y = 2; y + 10 <= mainPathY - 1; y += 10) {
    for (let x = 0; x + 10 <= mapW; x += 10) {
      const cell = { x, y, w: 10, h: 10 };
      const roll = hash2(x + 101, y);
      if (!isFree(cell) || roll > 0.7) continue;
      const a = small[Math.floor(hash2(x, y + 101) * small.length)];
      const { w, h } = size(a);
      const spot = { x: x + Math.floor(hash2(x + 7, y) * (10 - w)), y: y + Math.floor(hash2(x, y + 7) * (10 - h)), w, h };
      stand(a, spot.x, spot.y);
      taken.push(spot);
    }
  }

  // The garden, below the path along the bottom: drawn for two columns,
  // centred. A narrower map shows the middle of it; a wider one gets more
  // either side, out to the edges. Trees and fences may run off an edge;
  // the rest is left out unless it's all on the map.
  const g = gardenY;
  const gx = Math.floor((mapW - GARDEN_W) / 2);
  const onMap = (x: number, w: number) => x >= 0 && x + w <= mapW;
  const touchesMap = (x: number, w: number) => x + w > 0 && x < mapW;
  const put = (a: Art, x: number, y: number) => {
    if (onMap(x, size(a).w)) stand(a, x, y);
  };
  const edge = (a: Art, x: number, y: number) => {
    if (touchesMap(x, size(a).w)) stand(a, x, y);
  };
  const gardenLamp = (x: number) => {
    if (onMap(x, size(LAMP_POST).w)) lamp(x, g + 2);
  };
  const garden: Pixel[] = [];
  for (const bed of [{ x: gx + 66, y: g + 8 }, { x: gx + 66, y: g + 16 }, { x: gx + 96, y: g + 8 }, { x: gx + 96, y: g + 16 }]) {
    if (!onMap(bed.x, 14)) continue;
    garden.push({ x: bed.x, y: bed.y, w: 14, h: 5, fill: groundColours.bedEdge }, { x: bed.x + 1, y: bed.y + 1, w: 12, h: 3, fill: groundColours.bed });
    for (let i = 0; i < 6; i++) {
      garden.push({ x: bed.x + 2 + i * 2, y: bed.y + 1, w: 1, h: 1, fill: BLOOMS[(i + bed.y) % BLOOMS.length] }, { x: bed.x + 2 + i * 2, y: bed.y + 2, w: 1, h: 1, fill: groundColours.tuftLight });
    }
  }
  if (onMap(gx + 8, size(POND).w)) draw(garden, POND, gx + 8, g + 10);
  edge(fence(38), gx + 1, g);
  edge(fence(36), gx + 48, g);
  edge(fence(36), gx + 92, g);
  edge(fence(38), gx + 137, g);
  for (const x of [30, 50, 118, 140]) put(BENCH, gx + x, g + 18);
  put(SIGNPOST, gx + 160, g + 8);
  for (const [a, x, y] of [[ROCK, 32, g + 12], [ROCK, 4, g + 8], [ROCK, 84, g + 14], [MUSHROOM, 26, g + 28], [MUSHROOM, 61, g + 26], [MUSHROOM, 128, g + 30]] as const) put(a, gx + x, y);
  for (const [a, x] of [[ROUND_TREE, 0], [PINE, 22], [ROUND_TREE, 44], [PINE, 70], [ROUND_TREE, 98], [PINE, 124], [ROUND_TREE, 146], [PINE, 164]] as const) {
    edge(a, gx + x, g + 27 + Math.floor(hash2(x, g) * 3));
  }
  gardenLamp(gx + 44);
  gardenLamp(gx + 133);
  // More of it either side, a stretch at a time: a fence with a gate
  // between stretches, two trees, and now and then a bench, a rock or a
  // small tree, chosen by place so it stays put.
  for (let n = 0; gx - n * GARDEN_STEP > 0 || gx + GARDEN_W + n * GARDEN_STEP < mapW; n++) {
    for (const x of [gx - (n + 1) * GARDEN_STEP, gx + GARDEN_W + n * GARDEN_STEP]) {
      if (!touchesMap(x, GARDEN_STEP)) continue;
      // Positive, for the hash.
      const at = x - gx + 4096;
      edge(fence(36), x + 4, g);
      edge(hash2(at, 1) < 0.5 ? ROUND_TREE : PINE, x + 2, g + 27 + Math.floor(hash2(at, g) * 3));
      edge(hash2(at, 2) < 0.5 ? ROUND_TREE : PINE, x + 24, g + 27 + Math.floor(hash2(at + 24, g) * 3));
      const roll = hash2(at, 3);
      if (roll < 0.35) put(BENCH, x + 16, g + 18);
      else if (roll < 0.6) {
        put(ROCK, x + 10, g + 12);
        put(MUSHROOM, x + 32, g + 26);
      } else if (roll < 0.8) put(SMALL_TREE, x + 18, g + 10);
      if (n % 2 === 1) gardenLamp(x < gx ? x + GARDEN_STEP - 2 : x - 2);
    }
  }

  standing.sort((a, b) => (a.y + a.art.rows.length) - (b.y + b.art.rows.length));
  const trees: Pixel[] = [];
  for (const s of standing) draw(trees, s.art, s.x, s.y);

  // The rooms, and the people in them.
  const roomsOut: MapRoom[] = [];
  const seats: MapSeat[] = [];
  const helpers: MapHelper[] = [];
  const inside: Pixel[] = [];
  for (const r of placed) {
    const p = r.project;
    const px = (x: number) => (r.x + x) * M;
    const py = (y: number) => (r.y + y) * M;
    const at = (x: number, y: number, w: number, h: number, fill: string) => inside.push({ x: r.x + x, y: r.y + y, w, h, fill });
    at(0, r.h, ROOM_W, 2, roomColours.shadow);
    // Floor, a two-tone check.
    at(2, WALL_H, ROOM_W - 4, r.h - WALL_H - 2, roomColours.floor);
    for (let y = WALL_H; y < r.h - 2; y += 4) {
      for (let x = 2 + (((y - WALL_H) / 4) % 2) * 4; x < ROOM_W - 2; x += 8) at(x, y, Math.min(4, ROOM_W - 2 - x), Math.min(4, r.h - 2 - y), roomColours.floorAlt);
    }
    // Back wall: logs under a cap, a trim along the floor.
    at(0, 0, ROOM_W, WALL_H, roomColours.log);
    for (let y = 3; y < WALL_H - 1; y += 3) at(0, y, ROOM_W, 1, roomColours.logSeam);
    at(0, 0, ROOM_W, 1, roomColours.wallCap);
    at(0, WALL_H - 1, ROOM_W, 1, roomColours.trim);
    // Side walls, and the step in front with its door.
    at(0, 0, 2, r.h, roomColours.side);
    at(1, WALL_H, 1, r.h - WALL_H, roomColours.sideInner);
    at(ROOM_W - 2, 0, 2, r.h, roomColours.side);
    at(ROOM_W - 2, WALL_H, 1, r.h - WALL_H, roomColours.sideInner);
    at(0, r.h - 2, DOOR_X, 2, roomColours.step);
    at(0, r.h - 2, DOOR_X, 1, roomColours.stepTop);
    at(DOOR_X + DOOR_W, r.h - 2, ROOM_W - DOOR_X - DOOR_W, 2, roomColours.step);
    at(DOOR_X + DOOR_W, r.h - 2, ROOM_W - DOOR_X - DOOR_W, 1, roomColours.stepTop);

    const color = p.color ?? '#a8a29e';
    const decor: Pixel[] = [];
    const place = (a: Art, x: number, y: number) => draw(decor, a, r.x + x, r.y + y);
    place(WINDOW, 18, 6);
    place(WINDOW, 48, 6);
    place(CLOCK, 36, 8);
    place(NOTICE_BOARD, 62, 6);
    place(BOOKSHELF, 3, 7);
    place(BIG_PLANT, 64, 16);
    const touch = r.index % 3;
    if (touch === 0) place(EASEL, 64, 30);
    if (touch === 1) {
      place(WATERING_CAN, 62, 32);
      place(SPROUT, 71, 35);
    }
    if (touch === 2) place(FLAG, 66, 28);
    if (touch !== 1) place(CRATE, 66, r.h - 9);
    place(LANTERN, 3, r.h - 18);
    if (lit) glows.push({ x: px(5.5), y: py(r.h - 16), size: 150 });

    p.threads.forEach((t, i) => {
      const cluster = Math.floor(i / 4);
      const inCluster = Math.min(4, p.threads.length - cluster * 4);
      const k = i % 4;
      const top = FIRST_ROW + cluster * CLUSTER_STRIDE;
      const deskX = DESK_X + (k % 2) * SEAT_W;
      if (k === 0) {
        const twoSided = inCluster > 2;
        // The rug, three rings in the project colour over the floor.
        const rug = { x: DESK_X - 3, y: top - 2, w: 50, h: twoSided ? 23 : 25 };
        at(rug.x, rug.y, rug.w, rug.h, mix(color, roomColours.floor, 0.3));
        at(rug.x + 1, rug.y + 1, rug.w - 2, rug.h - 2, mix(color, roomColours.floor, 0.12));
        at(rug.x + 2, rug.y + 2, rug.w - 4, rug.h - 4, mix(color, roomColours.floor, 0.2));
        at(rug.x + 3, rug.y + 3, rug.w - 6, rug.h - 6, mix(color, roomColours.floor, 0.12));
        place(desks(inCluster > 1 ? 2 : 1, twoSided), DESK_X, top + 7);
      }
      const front = k < 2;
      if (front) {
        place(PAPERS, deskX + 2, top + 8);
        place(MUG, deskX + 16, top + 8);
        const seatY = top - 8;
        seats.push({
          id: t.id, repo: p.repo, name: t.name, state: t.state, projectColor: p.color, facing: 'front',
          x: px(deskX), y: py(seatY), w: SEAT_W * M, h: 16 * M,
          spriteX: (t.state === 'starting' ? 12 : 8) * M, spriteY: 8 * M, cropRows: BACK_ROW_ROWS,
          tagX: 11 * M, tagY: 4 * M, calloutY: 0,
          screen: null, callout: callout(t.state),
        });
        const facingSeatTaken = k + 2 < inCluster;
        if (!facingSeatTaken) {
          for (let n = 0; n < Math.min(2, t.helpers); n++) {
            helpers.push({ key: `${t.id}:${n}`, repo: p.repo, seed: `${t.id}:helper:${n}`, projectColor: p.color, x: px(deskX + 3 + n * 8), y: py(top + 16) });
          }
        }
      } else {
        place(DESK_PLANT, deskX + 17, top + 12);
        const seatY = top + 8;
        seats.push({
          id: t.id, repo: p.repo, name: t.name, state: t.state, projectColor: p.color, facing: 'back',
          x: px(deskX), y: py(seatY), w: SEAT_W * M, h: 21 * M,
          spriteX: 8 * M, spriteY: 4 * M, cropRows: null,
          tagX: 11 * M, tagY: 13 * M + 2, calloutY: 17 * M,
          screen: { x: 8 * M, y: 0 }, callout: callout(t.state),
        });
      }
    });
    inside.push(...decor);
    roomsOut.push({ repo: p.repo, name: p.name, color: p.color, threads: p.threads.length, x: px(0), y: py(0), w: ROOM_W * M, h: r.h * M });
  }

  // Fireflies over the open grass.
  const fly = seeded(23);
  const flies: MapFly[] = [];
  const flyCount = Math.round(18 * spread);
  for (let tries = 0; flies.length < flyCount && tries < flyCount * 22; tries++) {
    const x = Math.floor(fly() * mapW);
    const y = Math.floor(fly() * rowsTotal);
    if (!placed.some((r) => overlaps({ x, y, w: 1, h: 1 }, { x: r.x, y: r.y, w: r.w, h: r.h }))) {
      flies.push({ x: x * M, y: y * M, delay: Math.round(fly() * 300) / 100 });
    }
  }

  return {
    cols: mapW,
    rows: rowsTotal,
    width: mapW * M,
    height: rowsTotal * M,
    rooms: roomsOut,
    seats,
    helpers,
    scenery: [...ground, ...garden, ...trees, ...inside],
    glows,
    flies,
  };
}

/** `a` over `b` at strength `t`, for the rugs: the project colour woven into
 *  the floor. Both are #rrggbb; anything else stands in as grey. */
function mix(a: string, b: string, t: number): string {
  const pa = parseInt(/^#[0-9a-f]{6}$/i.test(a) ? a.slice(1) : 'a8a29e', 16);
  const pb = parseInt(b.slice(1), 16);
  return '#' + [16, 8, 0].map((s) => Math.round(((pa >> s) & 255) * t + ((pb >> s) & 255) * (1 - t)).toString(16).padStart(2, '0')).join('');
}
