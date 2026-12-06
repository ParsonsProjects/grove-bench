/**
 * The device settings preview_emulate gives the agent's Preview page, and
 * how they read: to the agent (describeEmulation), on the Preview tab's last
 * action line (emulationAction) and as the badges under the agent's page
 * (emulationBadges). The DevTools commands that apply them are in
 * main/preview-devtools.ts.
 */

export type ColorSchemeSetting = 'light' | 'dark' | 'default';
export type NetworkPreset = 'none' | 'fast-4g' | 'slow-4g' | '3g' | 'offline';

export interface PreviewEmulation {
  /** prefers-color-scheme. 'default' follows Grove Bench's theme. */
  colorScheme: ColorSchemeSetting;
  /** prefers-reduced-motion: reduce. */
  reducedMotion: boolean;
  network: NetworkPreset;
  /** How many times slower scripts run. 1 is normal speed. */
  cpuSlowdown: number;
}

export const DEFAULT_EMULATION: Readonly<PreviewEmulation> = { colorScheme: 'default', reducedMotion: false, network: 'none', cpuSlowdown: 1 };

export const CPU_SLOWDOWN_MAX = 20;

/** Chrome DevTools' names for its presets, and what each one is. */
const NETWORK: Record<NetworkPreset, { name: string; label: string }> = {
  'none': { name: 'normal network', label: 'normal speed' },
  'fast-4g': { name: 'Fast 4G', label: 'Fast 4G (9 Mbps down, 1.5 Mbps up, 60 ms round trip)' },
  'slow-4g': { name: 'Slow 4G', label: 'Slow 4G (1.6 Mbps down, 750 kbps up, 150 ms round trip)' },
  '3g': { name: '3G', label: '3G (500 kbps each way, 400 ms round trip)' },
  'offline': { name: 'offline', label: 'offline' },
};

export function isDefaultEmulation(e: PreviewEmulation): boolean {
  return e.colorScheme === DEFAULT_EMULATION.colorScheme && e.reducedMotion === DEFAULT_EMULATION.reducedMotion
    && e.network === DEFAULT_EMULATION.network && e.cpuSlowdown === DEFAULT_EMULATION.cpuSlowdown;
}

/** The settings as the agent reads them back. */
export function describeEmulation(e: PreviewEmulation): string {
  return [
    `Colour scheme: ${e.colorScheme === 'default' ? 'Grove Bench\'s theme' : e.colorScheme}`,
    `Reduced motion: ${e.reducedMotion ? 'on' : 'off'}`,
    `Network: ${NETWORK[e.network].label}`,
    `CPU: ${e.cpuSlowdown === 1 ? 'normal speed' : `${e.cpuSlowdown}× slower`}`,
  ].join('\n');
}

/** A few words for the Preview tab's last action line. */
export function emulationAction(changed: Partial<PreviewEmulation>): string {
  const parts: string[] = [];
  if (changed.colorScheme) parts.push(changed.colorScheme === 'default' ? 'the app\'s colour scheme' : `${changed.colorScheme} mode`);
  if (changed.reducedMotion !== undefined) parts.push(changed.reducedMotion ? 'reduced motion' : 'normal motion');
  if (changed.network) parts.push(NETWORK[changed.network].name);
  if (changed.cpuSlowdown !== undefined) parts.push(changed.cpuSlowdown === 1 ? 'normal CPU' : `${changed.cpuSlowdown}× slower CPU`);
  return parts.length > 0 ? `Switched to ${parts.join(', ')}` : 'Checked the device settings';
}

/** The settings that differ from a normal page, one badge each: short
 *  text, and what it means for a tooltip. None for a normal page. */
export function emulationBadges(e: PreviewEmulation | null | undefined): Array<{ text: string; title: string }> {
  if (!e) return [];
  const badges: Array<{ text: string; title: string }> = [];
  if (e.colorScheme !== 'default') {
    badges.push({ text: e.colorScheme === 'dark' ? 'Dark' : 'Light', title: `The page is told you prefer ${e.colorScheme} mode (prefers-color-scheme), whatever Grove Bench's theme is` });
  }
  if (e.reducedMotion) badges.push({ text: 'Reduced motion', title: 'The page is told you prefer reduced motion (prefers-reduced-motion)' });
  if (e.network === 'offline') badges.push({ text: 'Offline', title: 'The page has no network: its requests fail' });
  else if (e.network !== 'none') badges.push({ text: NETWORK[e.network].name, title: `The page's network is slowed to ${NETWORK[e.network].label}, as in Chrome's developer tools` });
  if (e.cpuSlowdown > 1) badges.push({ text: `CPU ${e.cpuSlowdown}× slower`, title: `The page's scripts run ${e.cpuSlowdown} times slower, as on a slower device` });
  return badges;
}
