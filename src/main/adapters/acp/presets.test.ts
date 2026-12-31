import { describe, it, expect, vi } from 'vitest';
import { ACP_PRESETS } from './presets.js';
import { JsonRpcError } from './rpc.js';
import { geminiPromptFile } from './gemini.js';
import { TERMINAL_SHELLS } from '../../../shared/types.js';
import { commandFor } from '../../../shared/shell-command.js';
import { SHARED_SKILLS_DIR } from '../../skills.js';

vi.mock('../../logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

const preset = (id: string) => ACP_PRESETS.find((p) => p.id === id)!;

describe('ACP_PRESETS', () => {
  it('starts each agent with its own ACP command, and keeps the ones not yet run on Windows in alpha', () => {
    expect(Object.fromEntries(ACP_PRESETS.map((p) => [p.id, [p.command, ...p.args, p.stage ?? 'ready'].join(' ')]))).toEqual({
      'gemini-cli': 'gemini --acp ready',
      'copilot-cli': 'copilot --acp ready',
      opencode: 'opencode acp alpha',
      'kiro-cli': 'kiro-cli acp alpha',
      'antigravity-cli': 'agy acp alpha',
    });
  });

  it('reads the shared skills for every agent, so the Skills drawer needs no links for them', () => {
    for (const p of ACP_PRESETS) {
      expect(p.skillDirs!.project, p.id).toContain(SHARED_SKILLS_DIR);
      expect(p.skillDirs!.user, p.id).toContain(SHARED_SKILLS_DIR);
    }
  });

  it('gives an agent the ways of its own its source shows, and no other agent', () => {
    const own = ACP_PRESETS.map(({ id, plainFileLinks, modeTextPrefix, cacheOutsideInput, keepsUnfinishedPrompts, promptFile }) =>
      [id, { plainFileLinks, modeTextPrefix, cacheOutsideInput, keepsUnfinishedPrompts, promptFile }]);
    expect(Object.fromEntries(own)).toEqual({
      'gemini-cli': { plainFileLinks: true, modeTextPrefix: '[MODE_UPDATE] ', promptFile: geminiPromptFile },
      'copilot-cli': {},
      opencode: { cacheOutsideInput: true, keepsUnfinishedPrompts: true },
      'kiro-cli': {},
      'antigravity-cli': {},
    });
  });

  it("tells Gemini CLI's failures that pass from a prompt its model won't take", () => {
    const passes = (code: number) => preset('gemini-cli').passingError!(new JsonRpcError(code, 'x'));
    expect([429, 500, 503].every(passes)).toBe(true);
    expect([400, 413, -32603].some(passes)).toBe(false);
  });

  it('installs on Windows from every shell', () => {
    for (const p of ACP_PRESETS) {
      for (const shell of TERMINAL_SHELLS) expect(commandFor(p.installCommand!, shell), `${p.id} ${shell}`).toBeTruthy();
    }
    expect(commandFor(preset('kiro-cli').installCommand!, 'cmd')).toBe('powershell.exe -NoProfile -Command "irm https://cli.kiro.dev/install.ps1 | iex"');
    expect(commandFor(preset('antigravity-cli').installCommand!, 'pwsh')).toBe('irm https://antigravity.google/cli/install.ps1 | iex');
  });
});
