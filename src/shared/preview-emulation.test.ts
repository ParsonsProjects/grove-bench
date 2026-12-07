import { describe, it, expect } from 'vitest';
import { DEFAULT_EMULATION, describeEmulation, emulationAction, emulationBadges, isDefaultEmulation } from './preview-emulation.js';

describe('describing the settings', () => {
  it('reads them back', () => {
    expect(isDefaultEmulation({ ...DEFAULT_EMULATION })).toBe(true);
    expect(isDefaultEmulation({ ...DEFAULT_EMULATION, cpuSlowdown: 2 })).toBe(false);
    expect(describeEmulation({ colorScheme: 'dark', reducedMotion: true, network: 'slow-4g', cpuSlowdown: 4 })).toBe([
      'Colour scheme: dark',
      'Reduced motion: on',
      'Network: Slow 4G (1.44 Mbps down, 675 kbps up, 563 ms latency)',
      'CPU: 4× slower',
    ].join('\n'));
    expect(describeEmulation(DEFAULT_EMULATION)).toContain('Colour scheme: Grove Bench\'s theme');
  });

  it('names what changed for the Preview tab', () => {
    expect(emulationAction({ colorScheme: 'dark', network: 'slow-4g' })).toBe('Switched to dark mode, Slow 4G');
    expect(emulationAction({ colorScheme: 'default', reducedMotion: false, network: 'none', cpuSlowdown: 1 }))
      .toBe('Switched to the app\'s colour scheme, normal motion, normal network, normal CPU');
    expect(emulationAction({ network: 'offline', cpuSlowdown: 6 })).toBe('Switched to offline, 6× slower CPU');
    expect(emulationAction({})).toBe('Checked the device settings');
  });
});

it('labels each network preset with what Chrome DevTools applies', () => {
  const label = (network: 'fast-4g' | 'slow-4g' | '3g') => describeEmulation({ ...DEFAULT_EMULATION, network }).split('\n')[2];
  expect(label('fast-4g')).toBe('Network: Fast 4G (8.1 Mbps down, 1.35 Mbps up, 165 ms latency)');
  expect(label('slow-4g')).toBe('Network: Slow 4G (1.44 Mbps down, 675 kbps up, 563 ms latency)');
  expect(label('3g')).toBe('Network: 3G (400 kbps each way, 2000 ms latency)');
});

describe('emulationBadges', () => {
  it('shows nothing for a normal page', () => {
    expect(emulationBadges(null)).toEqual([]);
    expect(emulationBadges(undefined)).toEqual([]);
    expect(emulationBadges({ ...DEFAULT_EMULATION })).toEqual([]);
  });

  it('shows one badge per setting that differs', () => {
    expect(emulationBadges({ colorScheme: 'dark', reducedMotion: true, network: 'slow-4g', cpuSlowdown: 4 }).map((b) => b.text))
      .toEqual(['Dark', 'Reduced motion', 'Slow 4G', 'CPU 4× slower']);
    expect(emulationBadges({ ...DEFAULT_EMULATION, colorScheme: 'light' }).map((b) => b.text)).toEqual(['Light']);
    expect(emulationBadges({ ...DEFAULT_EMULATION, network: 'offline' }).map((b) => b.text)).toEqual(['Offline']);
  });

  it('says what each one means', () => {
    const [scheme, motion, net, cpu] = emulationBadges({ colorScheme: 'dark', reducedMotion: true, network: '3g', cpuSlowdown: 6 });
    expect(scheme.title).toContain('prefers-color-scheme');
    expect(motion.title).toContain('prefers-reduced-motion');
    expect(net.title).toContain('3G (400 kbps each way, 2000 ms latency)');
    expect(cpu.title).toContain('6 times slower');
  });
});
