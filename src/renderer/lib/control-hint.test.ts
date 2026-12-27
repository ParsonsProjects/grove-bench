import { describe, it, expect } from 'vitest';
import { controlSummary } from './control-hint.js';
import type { ControlDescriptor } from '../../shared/types.js';

const mode: ControlDescriptor = {
  id: 'permissionMode',
  label: 'Mode',
  default: 'default',
  options: [
    { value: 'default', label: 'Ask', description: 'Asks first' },
    { value: 'plan', label: 'Plan', description: 'Plans only' },
  ],
};
const effort: ControlDescriptor = {
  id: 'effort',
  label: 'Effort',
  default: 'high',
  options: [{ value: 'high', label: 'High', description: 'Deep reasoning' }, { value: 'low', label: 'Low' }],
};

describe('controlSummary', () => {
  const toned: ControlDescriptor = {
    ...mode,
    options: [{ value: 'default', label: 'Ask', tone: 'info' }, { value: 'plan', label: 'Plan', tone: 'warning' }],
  };

  it('always gives the mode, with its tone, and leaves controls at their default out', () => {
    const values: Record<string, string> = { permissionMode: 'plan', effort: 'high' };
    expect(controlSummary([toned, effort], (id) => values[id])).toEqual({
      mode: { id: 'permissionMode', label: 'Plan', tone: 'warning' },
      details: [],
    });
  });

  it('lists a control once it leaves its default', () => {
    const values: Record<string, string> = { effort: 'low' };
    expect(controlSummary([toned, effort], (id) => values[id]).details).toEqual([{ id: 'effort', label: 'Low' }]);
  });

  it('has no mode for an agent without one', () => {
    expect(controlSummary([effort], () => undefined)).toEqual({ mode: undefined, details: [] });
  });
});
