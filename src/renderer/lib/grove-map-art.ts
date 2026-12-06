/**
 * The grove map's scenery (Settings > Grove map): pixel maps and their
 * colours, drawn on the map's 6px grid. The grove is at night in the dark
 * theme and by day in the light one: the same places, in other colours.
 * The greens are the logo's leaves, and the wood is the logo's bark and
 * roots. People are not here: they are the grove characters
 * (agent-sprite.ts), drawn over the scenery.
 *
 * Each map is rows of one width; '.' is empty, every other key must be in
 * the map's palette (grove-map.test.ts checks).
 */
import { PALETTE, NIGHT, PAPER } from '../../shared/brand.js';

type Palette = Record<string, string>;

/** A map and the colours of its keys. */
export interface Art {
  rows: string[];
  pal: Palette;
}

const art = (rows: string[], pal: Palette): Art => ({ rows, pal });

/** Night in the dark theme, day in the light one. */
export type MapTime = 'night' | 'day';

/** The ground and paths. */
export const GROUND: Record<MapTime, Record<'grass' | 'patch' | 'tuftDark' | 'tuftLight' | 'path' | 'pathEdge' | 'pebble' | 'pebbleLight' | 'bed' | 'bedEdge', string>> = {
  night: {
    grass: '#132013', patch: '#162616', tuftDark: '#1f3a23', tuftLight: '#284a2c', path: '#3d3026', pathEdge: '#2f251d',
    pebble: '#4a4642', pebbleLight: '#57534e', bed: '#2f241c', bedEdge: '#4a382c',
  },
  day: {
    grass: '#6fa553', patch: '#7cb05d', tuftDark: '#5a9444', tuftLight: '#4f8a3c', path: '#c9ad80', pathEdge: '#ad9064',
    pebble: '#b39b74', pebbleLight: '#a08a66', bed: '#7a5a3e', bedEdge: '#5f4530',
  },
};

/** Flowers in the grass and the beds, as in the context grove. */
export const BLOOMS = ['#e8c65a', '#e88aa6', '#e6e1d6'];

/** A log cabin room, one per project: dark wood by night, sunlit by day. */
export const ROOM: Record<MapTime, Record<'wallCap' | 'log' | 'logSeam' | 'trim' | 'side' | 'sideInner' | 'step' | 'stepTop' | 'floor' | 'floorAlt' | 'shadow', string>> = {
  night: {
    wallCap: '#3f3025', log: PALETTE.root, logSeam: '#5a4436', trim: PALETTE.bark, side: '#4a382c', sideInner: '#3f3025',
    step: PALETTE.root, stepTop: PALETTE.bark, floor: '#6f5644', floorAlt: '#684f3e', shadow: 'rgba(0, 0, 0, 0.35)',
  },
  day: {
    wallCap: '#7a5c40', log: '#a07c56', logSeam: PALETTE.bark, trim: '#c09a6e', side: PALETTE.bark, sideInner: '#7a5c40',
    step: PALETTE.bark, stepTop: '#b08a62', floor: '#d4b088', floorAlt: '#c9a57d', shadow: 'rgba(40, 70, 30, 0.28)',
  },
};

/** The map's colours outside the canvas: the grass around it, the room
 *  signs, the desk screens when off, lamp light, fireflies by night and
 *  cloud shadows by day. GroveMap.svelte sets them as CSS variables. The
 *  sign's text keeps 4.5:1 on its wood. */
export const SCENE: Record<MapTime, Record<'backdrop' | 'signFill' | 'signEdge' | 'signShadow' | 'signText' | 'signCount' | 'screenEdge' | 'screenOff' | 'lampLight' | 'lampLightFar' | 'firefly' | 'cloud' | 'cloudFar' | 'dusk', string>> = {
  night: {
    backdrop: '#0e140e', signFill: ROOM.night.wallCap, signEdge: PALETTE.bark, signShadow: '#241c15', signText: NIGHT.bright,
    signCount: '#e6e1d6', screenEdge: '#57534e', screenOff: '#262c33', lampLight: 'rgb(255 214 150 / 0.15)',
    lampLightFar: 'rgb(255 214 150 / 0.05)', firefly: '#e8e2a0', cloud: 'transparent', cloudFar: 'transparent', dusk: 'rgb(0 0 0 / 0.5)',
  },
  day: {
    backdrop: '#4f8a3f', signFill: PALETTE.bark, signEdge: PALETTE.root, signShadow: '#5f4530', signText: PAPER.background,
    signCount: PAPER.background, screenEdge: '#57534e', screenOff: '#3a4048', lampLight: 'transparent', lampLightFar: 'transparent',
    firefly: 'transparent', cloud: 'rgb(40 70 40 / 0.14)', cloudFar: 'rgb(40 70 40 / 0.06)', dusk: 'rgb(60 90 40 / 0.2)',
  },
};

const LEAVES: Palette = { a: PALETTE.leaf, b: PALETTE.moss, c: PALETTE.fern, d: '#2f8040', e: PALETTE.forest, t: PALETTE.bark, T: PALETTE.root };
/** The leaves' outline and the shade under a tree, darker by night. */
const LEAF_EDGE: Record<MapTime, Palette> = { night: { O: '#10241a', S: '#0b130c' }, day: { O: '#2a5a2c', S: '#4f8a3f' } };

const ROUND_TREE_ROWS = [
  '....OOOOOO....', '..OOaaaabbOO..', '.OaaaabbbbbbO.', 'OaaabbbbbbbccO', 'OabbbbbbbbcccO', 'ObbbbbbbbccccO',
  'ObbbbbbbccccdO', 'ObbbbbbcccdddO', '.ObbcccccdddO.', '.OccccccdddeO.', '..OOcdddeeOO..', '....OOttOO....',
  '......tT......', '......tT......', '.....TtTT.....', '....SSSSSS....',
];
const PINE_ROWS = [
  '.....OO.....', '....OaaO....', '...OabbcO...', '...ObbccO...', '..OabbccdO..', '..ObbccddO..',
  '.OabbcccddO.', '.OObbccddOO.', '..OabbccdO..', '.OabbbccddO.', 'OabbbcccdddO', 'ObbbccccddeO',
  'OObcccdddeOO', '.OOOOddOOOO.', '.....tT.....', '.....tT.....', '....STTS....',
];
const SMALL_TREE_ROWS = ['..OOOO..', '.OaabbO.', 'ObbbbccO', 'ObbbccdO', '.OccddO.', '..OttO..', '...tT...', '..STTS..'];
const BUSH_ROWS = ['..OOOO..', '.OabbcO.', 'ObbbccdO', 'ObccddeO', '.OOOOOO.'];
const POND_ROWS = [
  '.....OOOOOOOOOOOO.....', '...OOwwwwwwwwwwwwOO...', '..OwwwwWwwwwwwwwwwwO..', '.OwwwwwwwwwwllwwwwwwO.',
  'OwwwwwwwwwwlLlwwwwwwwO', 'OwwwwwllwwwwlwwwwWwwwO', 'OwwwwlLlwwwwwwwwwwwwwO', '.OwwwwlwwwwwwwwwwwwwO.',
  '..OwwwwwwwwwWwwwwwwO..', '...OOwwwwwwwwwwwwOO...', '.....OOOOOOOOOOOO.....',
];
const LAMP_POST_ROWS = ['.OOO.', 'OgggO', 'OgggO', 'OgggO', '.OmO.', '..m..', '..m..', '..m..', '..m..', '..m..', '..m..', '..m..', '..m..', '..m..', '.mmm.', 'mmmmm'];
const LANTERN_ROWS = ['.mmm.', 'mgggm', 'mgggm', '.mmm.', '..m..', '..m..', '..m..', '..m..', '..m..', '..m..', '..m..', '.mmm.', 'mmmmm'];
const WINDOW_ROWS = ['FFFFFFFFFF', 'FnnnnFnnnF', 'FnxnnFnuuF', 'FnnnnFnuuF', 'FFFFFFFFFF', 'FnnnnFnnnF', 'FnnnxFnnnF', 'FnnnnFnnnF', 'FFFFFFFFFF', 'SSSSSSSSSS'];

/**
 * The maps whose colours change with the time of day: trees and bushes, the
 * pond, the lamps (lit by night, off by day), and the room windows (stars
 * and a moon, or sky and the sun).
 */
export function sceneryArt(time: MapTime) {
  const day = time === 'day';
  const leaves = { ...LEAVES, ...LEAF_EDGE[time] };
  const glass = day ? '#d6d3d1' : '#f3e6c4';
  return {
    ROUND_TREE: art(ROUND_TREE_ROWS, leaves),
    PINE: art(PINE_ROWS, leaves),
    SMALL_TREE: art(SMALL_TREE_ROWS, leaves),
    BUSH: art(BUSH_ROWS, leaves),
    POND: art(POND_ROWS, day
      ? { O: '#8a857e', w: '#4f9fb0', W: '#8fd0d8', l: PALETTE.fern, L: '#e88aa6' }
      : { O: '#4a4642', w: '#1b3236', W: '#2e5257', l: PALETTE.fern, L: '#e88aa6' }),
    LAMP_POST: art(LAMP_POST_ROWS, { O: '#3f3f46', g: glass, m: '#57534e' }),
    LANTERN: art(LANTERN_ROWS, { m: '#57534e', g: glass }),
    WINDOW: art(WINDOW_ROWS, day
      ? { F: '#9a7652', n: '#a6d6f0', x: PAPER.background, u: '#f5d76e', S: '#b08a62' }
      : { F: '#9a7652', n: '#1e2a3a', x: '#e6e1d6', u: '#e6e1d6', S: '#b08a62' }),
  };
}

export const ROCK = art(['.rr.', 'rRrr', '.RR.'], { r: '#6b6560', R: '#4a4642' });
export const MUSHROOM = art(['.cc.', 'cccc', '.ss.'], { c: '#a0805a', s: '#e6e1d6' });

/** The scenery's park bench, as in the empty states. */
export const BENCH = art(['WWWWWWWWWWWW', '.w........w.', 'wwwwwwwwwwww', '.W........W.', '.W........W.'], { w: PALETTE.bark, W: PALETTE.root });

export const SIGNPOST = art([
  'wwwwwwww', 'wWWWWWWw', 'wwwwwwww', '...W....', '...W....', '...W....', '...W....', '...W....', '..WWW...',
], { w: PALETTE.bark, W: PALETTE.root });

/** A fence `n` units long: a post every six units and two rails. */
export function fence(n: number): Art {
  const row = (rail: boolean) => Array.from({ length: n }, (_, x) => (x % 6 === 0 ? 'P' : rail ? 'r' : '.')).join('');
  return art([row(false), row(true), row(false), row(true), row(false)], { P: PALETTE.root, r: PALETTE.bark });
}

// Inside a room.
export const CLOCK = art(['.WWW.', 'WpppW', 'WpkpW', 'WppkW', '.WWW.'], { W: PALETTE.bark, p: '#e6e1d6', k: '#3f3025' });

export const NOTICE_BOARD = art([
  'FFFFFFFFFFFF', 'FkppkkyykppF', 'FkppkkyykppF', 'FkkkkkkkkkkF', 'FyykppkkkyyF', 'FyykppkkkyyF', 'FFFFFFFFFFFF',
], { F: '#4f3b2f', k: '#a0805a', p: '#d6d3d1', y: '#e8c65a' });

export const BOOKSHELF = art([
  'OOOOOOOOOO', 'OBBBBBBBBO', 'O1234B561O', 'O1234B561O', 'O1234B561O', 'OWWWWWWWWO',
  'O56B12344O', 'O56B12344O', 'O56B12344O', 'OWWWWWWWWO', 'O3B6145B2O', 'O3B6145B2O',
  'O3B6145B2O', 'OWWWWWWWWO', 'O214B6B33O', 'O214B6B33O', 'O214B6B33O', 'OWWWWWWWWO', 'OBBBBBBBBO', 'OOOOOOOOOO',
], { O: '#3f3025', W: PALETTE.bark, B: '#2e231b', 1: '#7a4a3a', 2: '#4a5a7a', 3: '#5a6a3a', 4: '#8a7a4a', 5: '#6a4a6a', 6: '#4a6a6a' });

const POT: Palette = { l: PALETTE.moss, m: PALETTE.fern, t: '#8a5a40', T: '#6a4430' };
export const BIG_PLANT = art(['...lml...', '.lmlmlml.', 'lmlmlmlml', '.lmlmlml.', '..lmlml..', '...lml...', '..ttttt..', '..TtttT..', '..TtttT..', '...TTT...'], POT);
export const DESK_PLANT = art(['lml', 'mlm', 'ttt', '.T.'], POT);


const WOOD: Palette = { w: PALETTE.bark, W: PALETTE.root, p: '#e6e1d6', q: '#a8a29e' };
export const CRATE = art(['WWWWWWWW', 'WwwwwwwW', 'WWwwwwWW', 'WwWwwWwW', 'WwwWWwwW', 'WWWWWWWW'], WOOD);
export const PAPERS = art(['pppp.', 'pqqpp', 'ppppp'], WOOD);
export const MUG = art(['pp.', 'ppp', 'pp.'], WOOD);

// Each room's own touch: the props of the Preview, Changes and Checkpoints
// tabs' empty states (agent-sprite.ts), in the same colours.
const PROP: Palette = { W: PALETTE.root, b: '#4a7aaa', p: '#d6d3d1', k: '#a8a29e', g: '#6b7f8e', G: '#4f5f6b', l: PALETTE.leaf, m: '#57534e', r: '#c2553d' };
export const EASEL = art(['....W....', 'WWWWWWWWW', 'WbbbbbbbW', 'WpkkkkppW', 'WpppppppW', 'WpkkpkkpW', 'WWWWWWWWW', '.W..W..W.', '.W..W..W.', 'W...W...W', 'W...W...W'], PROP);
export const WATERING_CAN = art(['....GGG.', '...G...G', 'g..ggggg', '.g.ggggg', '..gggggg', '...GGGGG'], PROP);
export const SPROUT = art(['l.l', '.l.', '.l.'], PROP);
export const FLAG = art(['.m....', '.mrrrr', '.mrrr.', '.mrrrr', '.m....', '.m....', '.m....', '.m....', '.m....', '.m....', 'mmm...'], PROP);

/** Desks pushed together, `cols` seats wide. Two-sided: a back half the back
 *  row works at, a seam, and a front half for the front row. */
export function desks(cols: number, twoSided: boolean): Art {
  const w = cols * 22;
  const line = (fill: string, seam = '') =>
    Array.from({ length: w }, (_, x) => (x === 0 || x === w - 1 ? 'O' : seam && x % 22 === 0 ? seam : fill)).join('');
  const rows = [line('H')];
  for (let i = 0; i < (twoSided ? 3 : 4); i++) rows.push(line('w', 'v'));
  if (twoSided) {
    rows.push(line('v'));
    for (let i = 0; i < 3; i++) rows.push(line('w', 'v'));
  }
  rows.push(line('F'), line('G'));
  const legs = Array.from({ length: w }, (_, x) => (x === 1 || x === w - 2 || (cols > 1 && (x === w / 2 - 1 || x === w / 2)) ? 'k' : '.')).join('');
  return art([...rows, legs, legs], { O: '#3f3025', H: '#c09a6e', w: '#a07c56', v: PALETTE.bark, F: PALETTE.root, G: '#4f3b2f', k: '#3f3025' });
}

/** Exported for tests: every map that is the same by day and by night. */
export const MAP_ART = {
  ROCK, MUSHROOM, BENCH, SIGNPOST, CLOCK, NOTICE_BOARD, BOOKSHELF, BIG_PLANT, DESK_PLANT, CRATE, PAPERS, MUG, EASEL,
  WATERING_CAN, SPROUT, FLAG,
};
