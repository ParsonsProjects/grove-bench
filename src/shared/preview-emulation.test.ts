import { describe, it, expect } from 'vitest';
import { DEFAULT_EMULATION, describeEmulation, emulationAction, emulationBadges, isDefaultEmulation } from './preview-emulation.js';

describe('describing the settings', () => {
  it('reads them back', () => {
    expect(isDefaultEmulation({ ...DEFAULT_EMULATION })).toBe(true);
    expect(isDefaultEmulation({ ...DEFAULT_EMULATION, cpuSlowdown: 2 })).toBe(false);
    expect(describeEmulation({ colorScheme: 'dark', reducedMotion: true, network: 'slow-4g', cpuSlowdown: 4 })).toBe([
      'Colour scheme: dark',
      'Reduced motion: on',
      'Network: Slow 4G (1.6 Mbps down, 750 kbps up, 150 ms round trip)',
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
    expect(net.title).toContain('3G (500 kbps each way, 400 ms round trip)');
    expect(cpu.title).toContain('6 times slower');
  });
});
