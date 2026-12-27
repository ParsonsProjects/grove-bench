import { describe, it, expect } from 'vitest';
import { tileName, TILE_LINE } from './tile-name.js';

describe('tileName', () => {
  it.each([
    ['web', ['web']],
    ['grove-bench', ['grove-', 'bench']],
    ['api-service', ['api-', 'service']],
    ['groveBench', ['grove', 'Bench']],
    ['my_app.web', ['my_', 'app.web']],
    // Nowhere to break, but it fits in two lines.
    ['workspaces', ['workspac', 'es']],
    // Too long: the end is what tells these two apart.
    ['customer-portal-web', ['custome…', 'web']],
    ['customer-portal-api', ['custome…', 'api']],
    ['averyveryverylongname', ['averyve…', 'longname']],
  ])('%s', (name, lines) => {
    expect(tileName(name)).toEqual(lines);
    for (const line of tileName(name)) expect(line.length).toBeLessThanOrEqual(TILE_LINE);
  });
});
