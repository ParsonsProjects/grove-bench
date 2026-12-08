import { describe, it, expect } from 'vitest';
import { layoutGroveMap, roomHeight, MAP_SCALE, type MapProject, type MapThread } from './grove-map.js';
import { MAP_ART, GROUND, desks, fence, sceneryArt } from './grove-map-art.js';
import type { AgentSpriteState } from './agent-sprite.js';

const thread = (id: string, state: AgentSpriteState = 'ready', helpers = 0): MapThread => ({ id, name: `Thread ${id}`, state, helpers });
const project = (repo: string, n: number, color: string | null = '#61afef'): MapProject => ({
  repo, name: repo.slice(1), color, threads: Array.from({ length: n }, (_, i) => thread(`${repo}-${i}`)),
});

describe('roomHeight', () => {
  it('grows by a cluster of four desks, the last with a front row only past two', () => {
    expect(roomHeight(1)).toBe(roomHeight(2));
    expect(roomHeight(3)).toBe(roomHeight(4));
    expect(roomHeight(3)).toBeGreaterThan(roomHeight(2));
    expect(roomHeight(5)).toBeGreaterThan(roomHeight(4));
    expect(roomHeight(8)).toBeGreaterThan(roomHeight(6));
  });
});

describe('layoutGroveMap', () => {
  it('gives every open thread one seat, inside its project room', () => {
    const projects = [project('/a', 4), project('/b', 2), project('/c', 7), project('/d', 1)];
    const map = layoutGroveMap(projects);
    expect(map.rooms.map((r) => r.repo)).toEqual(['/a', '/b', '/c', '/d']);
    const ids = projects.flatMap((p) => p.threads.map((t) => t.id));
    expect(map.seats.map((s) => s.id).sort()).toEqual([...ids].sort());
    for (const p of projects) {
      const room = map.rooms.find((r) => r.repo === p.repo)!;
      for (const t of p.threads) {
        const seat = map.seats.find((s) => s.id === t.id)!;
        expect(seat.x, t.id).toBeGreaterThanOrEqual(room.x);
        expect(seat.x + seat.w, t.id).toBeLessThanOrEqual(room.x + room.w);
        expect(seat.y + seat.h, t.id).toBeLessThanOrEqual(room.y + room.h);
      }
    }
  });

  it('never lets two rooms, or two seats, overlap', () => {
    const map = layoutGroveMap([project('/a', 9), project('/b', 3), project('/c', 2), project('/d', 5), project('/e', 1)]);
    const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
      a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const [i, a] of map.rooms.entries()) for (const b of map.rooms.slice(i + 1)) expect(overlap(a, b), `${a.repo} ${b.repo}`).toBe(false);
    for (const [i, a] of map.seats.entries()) for (const b of map.seats.slice(i + 1)) expect(overlap(a, b), `${a.id} ${b.id}`).toBe(false);
  });

  it('seats the back row facing you, then the front row facing away, four to a cluster', () => {
    const map = layoutGroveMap([project('/a', 6)]);
    expect(map.seats.map((s) => s.facing)).toEqual(['front', 'front', 'back', 'back', 'front', 'front']);
    // The desk covers the back row's legs; the front row shows whole, with its screen.
    for (const s of map.seats) {
      expect(s.cropRows === null, s.id).toBe(s.facing === 'back');
      expect(s.screen === null, s.id).toBe(s.facing === 'front');
    }
  });

  it('puts a banner on threads that need you or failed, and none on the rest', () => {
    const map = layoutGroveMap([{ repo: '/a', name: 'a', color: null, threads: [thread('w', 'working'), thread('p', 'permission'), thread('q', 'asking'), thread('e', 'error')] }]);
    expect(Object.fromEntries(map.seats.map((s) => [s.id, s.callout]))).toEqual({ w: null, p: 'attention', q: 'attention', e: 'error' });
  });

  it('sits up to two subagents by a desk with nobody facing it', () => {
    const lonely = layoutGroveMap([{ repo: '/a', name: 'a', color: null, threads: [thread('x', 'working', 3), thread('y', 'working', 1)] }]);
    expect(lonely.helpers.map((h) => h.key)).toEqual(['x:0', 'x:1', 'y:0']);
    // A full cluster has someone facing every desk: no room for them.
    const full = layoutGroveMap([{ repo: '/a', name: 'a', color: null, threads: ['1', '2', '3', '4'].map((id) => thread(id, 'working', 2)) }]);
    expect(full.helpers).toEqual([]);
  });

  it('stacks rooms in the shorter column', () => {
    const map = layoutGroveMap([project('/a', 12), project('/b', 1), project('/c', 1), project('/d', 1)]);
    const [a, b, c, d] = map.rooms;
    expect(b.x).toBeGreaterThan(a.x);
    expect(c.x).toBe(b.x);
    expect(c.y).toBeGreaterThan(b.y);
    // /a is tall, so /d still goes under /b and /c.
    expect(d.x).toBe(b.x);
  });

  describe('across the width of the view', () => {
    const columnsOf = (map: ReturnType<typeof layoutGroveMap>) => new Set(map.rooms.map((r) => r.x)).size;
    const six = ['/a', '/b', '/c', '/d', '/e', '/f'].map((repo, i) => project(repo, 1 + (i % 3)));
    // A column is 88 art units: the room, the path beside it and the gaps.
    const column = 88 * MAP_SCALE;

    it('puts the rooms in as many columns as fit, and fills the width', () => {
      for (const [view, columns] of [[column * 2, 2], [column * 3 + 40, 3], [column * 5, 5]] as const) {
        const map = layoutGroveMap(six, 'night', view);
        expect(columnsOf(map), `${view}px`).toBe(columns);
        expect(map.width, `${view}px`).toBe(Math.floor(view / MAP_SCALE) * MAP_SCALE);
      }
    });

    it('keeps to one column in a narrow view, scrolling sideways only when even that is too wide', () => {
      const narrow = layoutGroveMap(six, 'night', column * 2 - 1);
      expect(columnsOf(narrow)).toBe(1);
      expect(narrow.width).toBe(Math.floor((column * 2 - 1) / MAP_SCALE) * MAP_SCALE);
      const tiny = layoutGroveMap(six, 'night', 300);
      expect(columnsOf(tiny)).toBe(1);
      expect(tiny.width).toBe(column);
    });

    it('uses no more columns than there are rooms, centred, with grass either side', () => {
      const map = layoutGroveMap([project('/a', 2), project('/b', 3)], 'night', 2400);
      expect(map.width).toBe(2400);
      expect(columnsOf(map)).toBe(2);
      const left = Math.min(...map.rooms.map((r) => r.x));
      const right = Math.max(...map.rooms.map((r) => r.x + r.w));
      expect(Math.abs(left - (map.width - right))).toBeLessThanOrEqual(MAP_SCALE * 12);
    });

    it('never lets rooms or seats overlap, or a room go off the map, at any width', () => {
      const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      for (const view of [300, 900, 1056, 1300, 1700, 2560, 3840]) {
        const map = layoutGroveMap([...six, project('/g', 9), project('/h', 4)], 'night', view);
        for (const [i, a] of map.rooms.entries()) {
          expect(a.x, `${view}px ${a.repo}`).toBeGreaterThanOrEqual(0);
          expect(a.x + a.w, `${view}px ${a.repo}`).toBeLessThanOrEqual(map.width);
          for (const b of map.rooms.slice(i + 1)) expect(overlap(a, b), `${view}px ${a.repo} ${b.repo}`).toBe(false);
        }
        for (const [i, a] of map.seats.entries()) for (const b of map.seats.slice(i + 1)) expect(overlap(a, b), `${view}px ${a.id} ${b.id}`).toBe(false);
      }
    });

    it('keeps the grass and the fireflies as thick on a wide map as a narrow one', () => {
      const density = (map: ReturnType<typeof layoutGroveMap>) => ({
        grass: map.scenery.filter((p) => p.fill === GROUND.night.patch).length / (map.cols * map.rows),
        flies: map.flies.length / map.cols,
      });
      const narrow = density(layoutGroveMap(six, 'night', column * 2));
      const wide = density(layoutGroveMap(six, 'night', column * 4));
      for (const key of ['grass', 'flies'] as const) {
        expect(wide[key] / narrow[key], key).toBeGreaterThan(0.9);
        expect(wide[key] / narrow[key], key).toBeLessThan(1.1);
      }
    });

    describe('paths', () => {
      // Enough rooms, of different heights, that every column has rooms
      // stacked in it, up to five columns.
      const many = Array.from({ length: 13 }, (_, i) => project(`/p${i}`, 1 + ((i * 5) % 9)));
      const layouts = [1, 2, 3, 4, 5].map((columns) => ({ columns, map: layoutGroveMap(many, 'night', column * columns) }));
      /** The paths as drawn, in art units: runs of the path colour more than
       *  one unit tall (art is drawn a row at a time). */
      const pathsOf = (map: ReturnType<typeof layoutGroveMap>) => map.scenery.filter((p) => p.fill === GROUND.night.path && p.h > 1);
      /** The rooms, in art units like the paths. */
      const roomsOf = (map: ReturnType<typeof layoutGroveMap>) =>
        map.rooms.map((r) => ({ x: r.x / MAP_SCALE, y: r.y / MAP_SCALE, w: r.w / MAP_SCALE, h: r.h / MAP_SCALE }));
      const touch = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
        a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
      const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

      it('lays out the columns asked for', () => {
        for (const { columns, map } of layouts) expect(new Set(map.rooms.map((r) => r.x)).size).toBe(columns);
      });

      it("joins every room's door to the path along the bottom", () => {
        for (const { columns, map } of layouts) {
          const paths = pathsOf(map);
          const bottom = paths.find((p) => p.x === 0 && p.w === map.cols)!;
          expect(bottom, `${columns} columns`).toBeDefined();
          const joined = new Set([bottom]);
          for (let grew = true; grew;) {
            grew = false;
            for (const p of paths) {
              if (!joined.has(p) && [...joined].some((q) => touch(p, q))) {
                joined.add(p);
                grew = true;
              }
            }
          }
          for (const room of roomsOf(map)) {
            // The door is the gap in the front step, 34 to 42 units in.
            const doorMid = room.x + 38;
            const out = [...joined].find((p) => p.y === room.y + room.h && p.x <= doorMid - 2 && p.x + p.w >= doorMid + 2);
            expect(out, `${columns} columns: room at ${room.x}, ${room.y}`).toBeDefined();
          }
        }
      });

      it('runs no path through a room, or down the outside of the outer rooms', () => {
        for (const { columns, map } of layouts) {
          const rooms = roomsOf(map);
          const left = Math.min(...rooms.map((r) => r.x));
          const right = Math.max(...rooms.map((r) => r.x + r.w));
          for (const p of pathsOf(map).filter((q) => q.w !== map.cols)) {
            for (const r of rooms) expect(overlap(p, r), `${columns} columns: ${JSON.stringify(p)}`).toBe(false);
            // One column has its path beside it; with more, pairs share
            // the one between them and an odd one out turns left.
            if (columns > 1) {
              expect(p.x, `${columns} columns: ${JSON.stringify(p)}`).toBeGreaterThanOrEqual(left);
              expect(p.x + p.w, `${columns} columns: ${JSON.stringify(p)}`).toBeLessThanOrEqual(right);
            }
          }
        }
      });

      it('puts lamp posts only by a path', () => {
        for (const { columns, map } of layouts) {
          const paths = pathsOf(map);
          const bottomY = paths.find((p) => p.w === map.cols)!.y;
          // Lamp posts among the rooms (not the garden's), from their glow:
          // a post is 5 units wide and stands a unit to the right of its path.
          const posts = map.glows.filter((g) => g.size === 220 && g.y / MAP_SCALE < bottomY);
          for (const g of posts) {
            const pathX = g.x / MAP_SCALE - 2.5 - 1 - 4;
            expect(paths.some((p) => p.x === pathX && p.h > p.w), `${columns} columns: lamp at ${g.x}, ${g.y}`).toBe(true);
          }
        }
      });
    });
  });

  it('leaves out projects with no open threads, and copes with none at all', () => {
    expect(layoutGroveMap([project('/a', 0), project('/b', 1)]).rooms.map((r) => r.repo)).toEqual(['/b']);
    const empty = layoutGroveMap([]);
    expect(empty.rooms).toEqual([]);
    expect(empty.seats).toEqual([]);
    expect(empty.height).toBeGreaterThan(0);
  });

  it('keeps the scenery on the map, in whole art units, and is the same every time', () => {
    const projects = [project('/a', 3), project('/b', 5, null)];
    const map = layoutGroveMap(projects);
    expect(map.width).toBe(map.cols * MAP_SCALE);
    expect(map.height).toBe(map.rows * MAP_SCALE);
    for (const p of map.scenery) {
      for (const v of [p.x, p.y, p.w, p.h]) expect(Number.isInteger(v), JSON.stringify(p)).toBe(true);
      expect(p.w).toBeGreaterThan(0);
      expect(p.h).toBeGreaterThan(0);
    }
    expect(layoutGroveMap(projects)).toEqual(map);
  });

  it('lights the rooms and the paths, and lets fireflies out over the grass only', () => {
    const map = layoutGroveMap([project('/a', 2), project('/b', 2)]);
    // A lantern per room, and lamp posts outside.
    expect(map.glows.length).toBeGreaterThan(map.rooms.length);
    for (const f of map.flies) {
      const inRoom = map.rooms.some((r) => f.x >= r.x && f.x < r.x + r.w && f.y >= r.y && f.y < r.y + r.h);
      expect(inRoom, JSON.stringify(f)).toBe(false);
    }
  });
});

describe('the grove by day', () => {
  const projects = [project('/a', 6), project('/b', 2)];

  it('is the same places as by night, so nobody moves when the theme changes', () => {
    const night = layoutGroveMap(projects, 'night');
    const day = layoutGroveMap(projects, 'day');
    expect(day.seats).toEqual(night.seats);
    expect(day.rooms).toEqual(night.rooms);
    expect(day.helpers).toEqual(night.helpers);
    expect(day.scenery.map(({ x, y, w, h }) => [x, y, w, h])).toEqual(night.scenery.map(({ x, y, w, h }) => [x, y, w, h]));
  });

  it('is in daylight colours, with the lamps off', () => {
    const day = layoutGroveMap(projects, 'day');
    expect(day.scenery[0].fill).toBe(GROUND.day.grass);
    expect(day.scenery.some((p) => p.fill === GROUND.night.grass)).toBe(false);
    expect(day.glows).toEqual([]);
    expect(layoutGroveMap(projects, 'night').glows.length).toBeGreaterThan(0);
  });
});

describe('grove map art', () => {
  const byTime = (time: 'night' | 'day') => Object.fromEntries(Object.entries(sceneryArt(time)).map(([k, v]) => [`${k} (${time})`, v]));
  const maps = { ...MAP_ART, ...byTime('night'), ...byTime('day'), DESKS_1: desks(1, false), DESKS_2: desks(2, true), FENCE: fence(13) };

  it('has rows of one width, drawn only in its own colours', () => {
    for (const [name, a] of Object.entries(maps)) {
      const w = a.rows[0].length;
      for (const row of a.rows) {
        expect(row, name).toHaveLength(w);
        for (const key of row) if (key !== '.') expect(a.pal, `${name}: ${key}`).toHaveProperty(key);
      }
    }
  });

  it('sizes the desks a seat wide each', () => {
    expect(desks(1, false).rows[0]).toHaveLength(22);
    expect(desks(2, true).rows[0]).toHaveLength(44);
    expect(desks(2, true).rows.length).toBeGreaterThan(desks(2, false).rows.length);
  });
});
