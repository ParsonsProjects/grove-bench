import { describe, it, expect } from 'vitest';
import { initialControls } from './session-config.js';
import { askingValue } from '../shared/ask-first.js';
import type { ControlDescriptor } from '../shared/types.js';

const mode: ControlDescriptor = {
  id: 'acp:mode',
  label: 'Mode',
  default: 'default',
  options: [
    { value: 'default', label: 'Default' },
    { value: 'autoEdit', label: 'Auto Edit', tone: 'accent' },
    { value: 'yolo', label: 'YOLO', tone: 'danger' },
  ],
};
const adapter = { getControls: () => [mode] };

describe('a thread that must ask first', () => {
  it("starts in a mode that asks, whatever the saved default or the pick", () => {
    expect(initialControls(adapter, null, { 'acp:mode': 'yolo' }, null, true)).toEqual({ 'acp:mode': 'default' });
    expect(initialControls(adapter, null, undefined, { 'acp:mode': 'yolo' }, true)).toEqual({ 'acp:mode': 'default' });
    // Any thread else keeps it.
    expect(initialControls(adapter, null, { 'acp:mode': 'yolo' })).toEqual({ 'acp:mode': 'yolo' });
    // Edits without asking still ask before other tools.
    expect(initialControls(adapter, null, { 'acp:mode': 'autoEdit' }, null, true)).toEqual({ 'acp:mode': 'autoEdit' });
  });

  it("takes the first that asks when the default doesn't, and refuses when none does", () => {
    expect(askingValue({ ...mode, default: 'yolo' }, 'yolo')).toBe('default');
    const all = { label: 'Mode', default: 'yolo', options: [{ value: 'yolo', label: 'YOLO', tone: 'danger' as const }] };
    expect(() => askingValue(all, 'yolo')).toThrow('Every Mode option of this agent runs tools without asking');
  });
});
