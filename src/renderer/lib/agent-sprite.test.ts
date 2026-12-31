import { describe, it, expect } from 'vitest';
import { agentSpriteState, agentLook, agentColors, toRuns, AGENT_SPRITES, AGENT_SPRITES_BACK, BACK_SPRITE_MAPS, SPRITE_MAPS, SPRITE_W, SPRITE_H, SIDE_WALK_MAPS, SIDE_WALK_W, SIDE_WALK_H, SKIN_TONES, HAIR_TONES, SCENERY_MAPS, SCENERY_PALETTE, type AgentSpriteInput } from './agent-sprite.js';

const base: AgentSpriteInput = { destroying: false, status: 'running', hasPending: false, isRunning: false, backgroundAgent: false, failed: false, needsAttention: false };

describe('agentSpriteState', () => {
  it('follows the status dot precedence', () => {
    expect(agentSpriteState({ ...base, destroying: true, status: 'error', hasPending: true })).toBe('removing');
    expect(agentSpriteState({ ...base, status: 'error', hasPending: true })).toBe('error');
    expect(agentSpriteState({ ...base, status: 'starting', isRunning: true })).toBe('starting');
    expect(agentSpriteState({ ...base, status: 'installing' })).toBe('installing');
    // The project's settings are asked about before the agent has started.
    expect(agentSpriteState({ ...base, status: 'starting', hasPending: true })).toBe('permission');
    expect(agentSpriteState({ ...base, status: 'installing', hasPending: true })).toBe('permission');
    expect(agentSpriteState({ ...base, hasPending: true, isRunning: true })).toBe('permission');
    expect(agentSpriteState({ ...base, isRunning: true, needsAttention: true })).toBe('working');
    expect(agentSpriteState({ ...base, backgroundAgent: true, needsAttention: true })).toBe('working');
    expect(agentSpriteState({ ...base, backgroundAgent: true, hasPending: true })).toBe('permission');
    expect(agentSpriteState({ ...base, status: 'stopped', needsAttention: true })).toBe('unread');
    expect(agentSpriteState({ ...base, failed: true, needsAttention: true })).toBe('error');
    expect(agentSpriteState({ ...base, failed: true, status: 'sleeping' })).toBe('error');
    expect(agentSpriteState({ ...base, failed: true, isRunning: true })).toBe('working');
    expect(agentSpriteState({ ...base, status: 'stopped' })).toBe('stopped');
    expect(agentSpriteState({ ...base, status: 'sleeping' })).toBe('sleeping');
    expect(agentSpriteState({ ...base, status: 'sleeping', needsAttention: true })).toBe('unread');
    expect(agentSpriteState(base)).toBe('ready');
  });
});

describe('sprite maps', () => {
  it('are all the same size', () => {
    for (const [name, map] of Object.entries(SPRITE_MAPS)) {
      expect(map, name).toHaveLength(SPRITE_H);
      for (const row of map) expect(row, `${name}: ${row}`).toHaveLength(SPRITE_W);
    }
  });

  it('keep the side-on walk frames the same size', () => {
    expect(SIDE_WALK_MAPS).toHaveLength(2);
    for (const map of SIDE_WALK_MAPS) {
      expect(map).toHaveLength(SIDE_WALK_H);
      for (const row of map) expect(row).toHaveLength(SIDE_WALK_W);
    }
  });

  it('put the project logo on every laptop, open or closed', () => {
    for (const [name, map] of Object.entries(SPRITE_MAPS)) {
      const hasLaptop = !name.startsWith('WALK');
      expect(map.some((row) => row.includes('o')), name).toBe(hasLaptop);
    }
  });

  it('keep the poses seen from behind on the same grid, on a chair', () => {
    for (const [name, map] of Object.entries(BACK_SPRITE_MAPS)) {
      expect(map, name).toHaveLength(SPRITE_H);
      for (const row of map) expect(row, `${name}: ${row}`).toHaveLength(SPRITE_W);
      expect(map[SPRITE_H - 2], name).toContain('k');
    }
  });

  it('show every state from behind with the front-on label and colour', () => {
    for (const [state, sprite] of Object.entries(AGENT_SPRITES)) {
      const behind = AGENT_SPRITES_BACK[state as keyof typeof AGENT_SPRITES_BACK];
      expect(behind.label, state).toBe(sprite.label);
      expect(behind.colorClass, state).toBe(sprite.colorClass);
      expect(behind.pulseSymbol, state).toBe(sprite.pulseSymbol);
      expect(behind.frames.length, state).toBeGreaterThanOrEqual(1);
    }
  });

  it('give every state a label, a colour and at least one frame', () => {
    for (const [state, sprite] of Object.entries(AGENT_SPRITES)) {
      expect(sprite.label, state).not.toBe('');
      expect(sprite.colorClass, state).toMatch(/^text-/);
      expect(sprite.frames.length, state).toBeGreaterThanOrEqual(1);
      expect(sprite.frames.length, state).toBeLessThanOrEqual(2);
    }
  });
});

describe('scenery maps', () => {
  it('have rows of one width, drawn only in scenery colours', () => {
    for (const [name, map] of Object.entries(SCENERY_MAPS)) {
      for (const row of map) {
        expect(row, `${name}: ${row}`).toHaveLength(map[0].length);
        for (const key of row.replaceAll('.', '')) expect(SCENERY_PALETTE, `${name}: ${key}`).toHaveProperty(key);
      }
    }
  });
});

describe('toRuns', () => {
  it('merges same-colour pixels into runs and skips gaps', () => {
    const runs = toRuns(['hh.s......', '..cc..cc..']);
    expect(runs.map(({ x, y, w }) => [x, y, w])).toEqual([
      [0, 0, 2],
      [3, 0, 1],
      [2, 1, 2],
      [6, 1, 2],
    ]);
    // Only state-coloured cells in the symbol columns count as the symbol.
    expect(runs.map((r) => r.symbol)).toEqual([false, false, false, true]);
    expect(runs[2].fill).toBe('currentColor');
    // Runs keep their map key so a look can recolour them.
    expect(runs.map((r) => r.key)).toEqual(['h', 's', 'c', 'c']);
  });
});

describe('agentColors', () => {
  it('adds the project colour to the look as the logo', () => {
    expect(agentColors('3f9a1c07', '#61afef')).toEqual({ ...agentLook('3f9a1c07'), o: '#61afef' });
  });

  it('leaves the logo to the fallback without a project colour', () => {
    expect(agentColors('3f9a1c07', null)).toEqual(agentLook('3f9a1c07'));
    expect(agentColors(undefined)).toEqual({});
  });
});

describe('agentLook', () => {
  it('gives the same seed the same look', () => {
    expect(agentLook('3f9a1c07')).toEqual(agentLook('3f9a1c07'));
  });

  it('pairs a skin tone with its own closed-eye shade and a hair colour', () => {
    const look = agentLook('3f9a1c07');
    expect(SKIN_TONES).toContainEqual({ s: look.s, z: look.z });
    expect(HAIR_TONES).toContain(look.h);
  });

  it('uses every skin tone and hair colour across conversation ids', () => {
    // Ids are the first 8 hex characters of a UUID.
    const ids = Array.from({ length: 300 }, (_, i) => (Math.imul(i + 1, 0x9e3779b1) >>> 0).toString(16).padStart(8, '0'));
    const looks = ids.map(agentLook);
    expect(new Set(looks.map((l) => l.s)).size).toBe(SKIN_TONES.length);
    expect(new Set(looks.map((l) => l.h)).size).toBe(HAIR_TONES.length);
  });
});
