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

export interface NetworkConditions {
  offline: boolean;
  /** Least time from sending a request to its response starting, ms. */
  latency: number;
  /** Bytes per second; -1 is no limit. */
  downloadThroughput: number;
  uploadThroughput: number;
}

/**
 * Chrome DevTools' own presets, with the adjustment factors it applies to
 * them (front_end/core/sdk/NetworkManager.ts in devtools-frontend). DevTools
 * titles them "Fast 4G", "Slow 4G" (called "Fast 3G" before May 2024) and "3G".
 */
export const NETWORK_CONDITIONS: Record<NetworkPreset, NetworkConditions> = {
  'none': { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  'fast-4g': { offline: false, latency: 60 * 2.75, downloadThroughput: 9 * 1000 * 1000 / 8 * 0.9, uploadThroughput: 1.5 * 1000 * 1000 / 8 * 0.9 },
  'slow-4g': { offline: false, latency: 150 * 3.75, downloadThroughput: 1.6 * 1000 * 1000 / 8 * 0.9, uploadThroughput: 750 * 1000 / 8 * 0.9 },
  '3g': { offline: false, latency: 400 * 5, downloadThroughput: 500 * 1000 / 8 * 0.8, uploadThroughput: 500 * 1000 / 8 * 0.8 },
  'offline': { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
};

const NETWORK_NAMES: Record<NetworkPreset, string> = {
  'none': 'normal network', 'fast-4g': 'Fast 4G', 'slow-4g': 'Slow 4G', '3g': '3G', 'offline': 'offline',
};

function rate(bytesPerSecond: number): string {
  const bits = bytesPerSecond * 8;
  return bits >= 1_000_000 ? `${+(bits / 1_000_000).toFixed(2)} Mbps` : `${Math.round(bits / 1000)} kbps`;
}

/** A preset with the speeds and latency it actually applies. */
function networkLabel(preset: NetworkPreset): string {
  if (preset === 'none') return 'normal speed';
  if (preset === 'offline') return 'offline';
  const c = NETWORK_CONDITIONS[preset];
  const speeds = c.downloadThroughput === c.uploadThroughput
    ? `${rate(c.downloadThroughput)} each way`
    : `${rate(c.downloadThroughput)} down, ${rate(c.uploadThroughput)} up`;
  return `${NETWORK_NAMES[preset]} (${speeds}, ${Math.round(c.latency)} ms latency)`;
}

export function isDefaultEmulation(e: PreviewEmulation): boolean {
  return e.colorScheme === DEFAULT_EMULATION.colorScheme && e.reducedMotion === DEFAULT_EMULATION.reducedMotion
    && e.network === DEFAULT_EMULATION.network && e.cpuSlowdown === DEFAULT_EMULATION.cpuSlowdown;
}

/** The settings as the agent reads them back. */
export function describeEmulation(e: PreviewEmulation): string {
  return [
    `Colour scheme: ${e.colorScheme === 'default' ? 'Grove Bench\'s theme' : e.colorScheme}`,
    `Reduced motion: ${e.reducedMotion ? 'on' : 'off'}`,
    `Network: ${networkLabel(e.network)}`,
    `CPU: ${e.cpuSlowdown === 1 ? 'normal speed' : `${e.cpuSlowdown}× slower`}`,
  ].join('\n');
}

/** A few words for the Preview tab's last action line. */
export function emulationAction(changed: Partial<PreviewEmulation>): string {
  const parts: string[] = [];
  if (changed.colorScheme) parts.push(changed.colorScheme === 'default' ? 'the app\'s colour scheme' : `${changed.colorScheme} mode`);
  if (changed.reducedMotion !== undefined) parts.push(changed.reducedMotion ? 'reduced motion' : 'normal motion');
  if (changed.network) parts.push(NETWORK_NAMES[changed.network]);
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
  else if (e.network !== 'none') badges.push({ text: NETWORK_NAMES[e.network], title: `The page's network is slowed to ${networkLabel(e.network)}, as in Chrome's developer tools` });
  if (e.cpuSlowdown > 1) badges.push({ text: `CPU ${e.cpuSlowdown}× slower`, title: `The page's scripts run ${e.cpuSlowdown} times slower, as on a slower device` });
  return badges;
}
