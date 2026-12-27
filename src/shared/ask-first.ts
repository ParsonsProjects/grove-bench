/**
 * Threads that must ask before tools run (askFirst: a GitHub label
 * automation's): which of an agent's control options may be used.
 */
import type { ControlDescriptor } from './types.js';

/** `value`, or for an option that skips asking before tools run (an ACP
 *  agent's YOLO mode, tone 'danger') one that asks: the control's default
 *  when it does, else its first that does. Throws when none does, for a
 *  thread that must ask first (a GitHub label automation's). */
export function askingValue(d: Pick<ControlDescriptor, 'label' | 'options' | 'default'>, value: string): string {
  const skips = (v: string) => d.options.find((o) => o.value === v)?.tone === 'danger';
  if (!skips(value)) return value;
  if (!skips(d.default)) return d.default;
  const asks = d.options.find((o) => o.tone !== 'danger');
  if (!asks) throw new Error(`Every ${d.label} option of this agent runs tools without asking, and this thread must ask first.`);
  return asks.value;
}
