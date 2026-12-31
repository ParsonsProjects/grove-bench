import { describe, it, expect } from 'vitest';
import { branchFor, threadLabels } from './also-send.js';

const names: Record<string, string> = { claude: 'Claude Agent', work: 'Claude (work)', copilot: 'Copilot' };
const labels = (...targets: [agentId: string, model: string, label: string][]) =>
  threadLabels(targets.map(([agentId, model, label]) => ({ agentId, model, label })), (id) => names[id]);

describe('threadLabels', () => {
  it('is the model, with the agent only where the model alone does not tell them apart', () => {
    expect(labels(['claude', 'opus', 'Opus'], ['claude', 'haiku', 'Haiku'])).toEqual(['Opus', 'Haiku']);
    expect(labels(['claude', 'opus', 'Opus'], ['work', 'opus', 'Opus'])).toEqual(['Claude Agent Opus', 'Claude (work) Opus']);
    expect(labels(['claude', 'opus', 'Opus'], ['copilot', 'auto', 'Auto'])).toEqual(['Opus', 'Copilot Auto']);
    expect(labels(['copilot', '', 'Copilot'], ['copilot', '', 'Copilot'])).toEqual(['Copilot', 'Copilot']);
  });
});

describe('branchFor', () => {
  it('puts the model on the end in letters git takes', () => {
    expect(branchFor('fix/login', 'Sonnet 5.6')).toBe('fix/login-sonnet-5-6');
    expect(branchFor('fix/login', 'Claude (work) Opus')).toBe('fix/login-claude-work-opus');
    expect(branchFor('fix/login', '模型')).toBe('fix/login-also');
  });
});
