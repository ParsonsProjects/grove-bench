import { describe, it, expect } from 'vitest';
import { compareVersions, highestVersion, incrementPrerelease, nextVersion, shippedPackagesChanged } from './next-version.mjs';

describe('compareVersions', () => {
  it('orders by major, minor, then patch', () => {
    expect(compareVersions('1.0.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.0.9')).toBeGreaterThan(0);
    expect(compareVersions('0.0.10', '0.0.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('puts a pre-release before its full version', () => {
    expect(compareVersions('1.0.0-alpha.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-alpha.1')).toBeGreaterThan(0);
  });

  it('compares pre-release numbers as numbers', () => {
    expect(compareVersions('0.0.0-alpha.10', '0.0.0-alpha.9')).toBeGreaterThan(0);
  });

  it('follows the SemVer 2.0.0 example order', () => {
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    for (let i = 1; i < ordered.length; i++) {
      expect(compareVersions(ordered[i - 1], ordered[i]), `${ordered[i - 1]} < ${ordered[i]}`).toBeLessThan(0);
    }
  });

  it('ignores build metadata', () => {
    expect(compareVersions('1.0.0+build.2', '1.0.0+build.1')).toBe(0);
  });
});

describe('highestVersion', () => {
  it('takes the highest v-prefixed version tag', () => {
    expect(highestVersion(['v0.0.0-alpha.9', 'v0.0.0-alpha.10', 'v0.0.0-alpha.2'])).toBe('0.0.0-alpha.10');
  });

  it('ignores tags that are not versions', () => {
    expect(highestVersion(['vnext', 'v1', '2.0.0', 'v0.0.0-alpha.1'])).toBe('0.0.0-alpha.1');
  });

  it('is null with no version tags', () => {
    expect(highestVersion([])).toBeNull();
  });
});

describe('incrementPrerelease', () => {
  it('adds one to the last number', () => {
    expect(incrementPrerelease('0.0.0-alpha.2')).toBe('0.0.0-alpha.3');
    expect(incrementPrerelease('0.0.0-alpha.9')).toBe('0.0.0-alpha.10');
  });

  it('adds .0 when the last part is not a number', () => {
    expect(incrementPrerelease('0.1.0-beta')).toBe('0.1.0-beta.0');
  });

  it('drops build metadata', () => {
    expect(incrementPrerelease('0.1.0-alpha.1+abc')).toBe('0.1.0-alpha.2');
  });
});

describe('nextVersion', () => {
  it('releases package.json when it is higher than the last release', () => {
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.7', changed: false })).toEqual({ version: '0.0.0-alpha.8' });
    expect(nextVersion({ base: '1.0.0', last: '0.0.0-alpha.12', changed: true })).toEqual({ version: '1.0.0' });
  });

  it('releases package.json when nothing has been released', () => {
    expect(nextVersion({ base: '0.0.0-alpha.1', last: null, changed: true })).toEqual({ version: '0.0.0-alpha.1' });
  });

  it('releases a package.json bump from a push to main', () => {
    expect(nextVersion({ base: '0.1.0-alpha.1', last: '0.0.0-alpha.9', changed: true, bumpOnly: true })).toEqual({ version: '0.1.0-alpha.1' });
  });

  it('skips a push to main that does not bump past the last release', () => {
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: true, bumpOnly: true })).toHaveProperty('skip');
  });

  it('skips when nothing shipped has changed', () => {
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: false })).toHaveProperty('skip');
  });

  it('releases the next pre-release after a pre-release', () => {
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.8', changed: true })).toEqual({ version: '0.0.0-alpha.9' });
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: true })).toEqual({ version: '0.0.0-alpha.10' });
  });

  it('skips after a full version, which only a bump or a hand-picked version follows', () => {
    expect(nextVersion({ base: '1.0.0', last: '1.0.0', changed: true })).toHaveProperty('skip');
  });

  it('releases a version asked for by hand when it is higher than the last release', () => {
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: false, override: '1.0.0' })).toEqual({ version: '1.0.0' });
    expect(nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: false, override: 'v0.0.0-alpha.10' })).toEqual({ version: '0.0.0-alpha.10' });
  });

  it('refuses a version asked for by hand that is not higher than the last release', () => {
    expect(() => nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: true, override: '0.0.0-alpha.9' })).toThrow(/not higher/);
  });

  it('refuses versions that are not semver', () => {
    expect(() => nextVersion({ base: '0.0.0-alpha.8', last: null, changed: true, override: 'patch' })).toThrow(/not a valid version/);
    expect(() => nextVersion({ base: 'next', last: null, changed: true })).toThrow(/not a valid version/);
  });

  it('refuses versions npm version would rewrite, so the tag matches the installer', () => {
    for (const override of ['1.0.0+build.1', '1.0.0-alpha.01', '01.0.0']) {
      expect(() => nextVersion({ base: '0.0.0-alpha.8', last: null, changed: true, override }), override).toThrow(/not a valid version/);
    }
    expect(() => nextVersion({ base: '0.0.0-alpha.8+x', last: null, changed: true })).toThrow(/not a valid version/);
  });

  it('accepts pre-release parts that only start with a digit', () => {
    expect(nextVersion({ base: '0.0.0-alpha.8', last: null, changed: true, override: '1.0.0-alpha.0abc' })).toEqual({ version: '1.0.0-alpha.0abc' });
  });

  it('releases only alphas, betas and full versions, the ones installs update between', () => {
    for (const version of ['1.0.0-alpha.1', '1.0.0-beta', '1.0.0-beta.2', '1.0.0']) {
      expect(nextVersion({ base: version, last: '0.0.0-alpha.9', changed: true })).toEqual({ version });
    }
    for (const version of ['1.0.0-rc.1', '1.0.0-0', '1.0.0-alphabet.1', '1.0.0-Beta.1']) {
      expect(() => nextVersion({ base: version, last: '0.0.0-alpha.9', changed: true }), version).toThrow(/not a valid version/);
      expect(() => nextVersion({ base: '0.0.0-alpha.8', last: '0.0.0-alpha.9', changed: true, override: version }), version).toThrow(/not a valid version/);
    }
    expect(() => nextVersion({ base: '0.0.0-alpha.8', last: '1.0.0-rc.1', changed: true })).toThrow(/not a valid version/);
  });
});

describe('shippedPackagesChanged', () => {
  /** package.json and its lockfile: marked ships, vitest and its tinyspy don't. */
  function project({ marked = '15.0.0', shared = '1.0.0', vitest = '4.0.0', tinyspy = '2.0.0', ...fields } = {}) {
    const devDependencies = { marked: `^${marked}`, vitest: `^${vitest}` };
    return {
      pkg: { name: 'app', version: '0.0.0-alpha.8', scripts: { build: 'vite build' }, devDependencies, ...fields },
      lock: {
        version: fields.version,
        packages: {
          '': { version: fields.version, devDependencies },
          'node_modules/marked': { version: marked, dependencies: { shared: '^1.0.0' } },
          'node_modules/shared': { version: shared },
          'node_modules/vitest': { version: vitest, dependencies: { shared: '^1.0.0', tinyspy: '^2.0.0' } },
          'node_modules/tinyspy': { version: tinyspy },
        },
      },
    };
  }

  it('leaves out test, lint and type tooling, what only it uses, and the version', () => {
    expect(shippedPackagesChanged(project(), project())).toBe(false);
    expect(shippedPackagesChanged(project(), project({ vitest: '4.1.0', tinyspy: '2.1.0' }))).toBe(false);
    expect(shippedPackagesChanged(project(), project({ version: '0.0.0-alpha.9' }))).toBe(false);
    const added = project();
    added.pkg.devDependencies.knip = '^6.0.0';
    added.lock.packages['node_modules/knip'] = { version: '6.0.0' };
    expect(shippedPackagesChanged(project(), added)).toBe(false);
    expect(shippedPackagesChanged(added, project())).toBe(false);
  });

  it("counts the app's packages, what they use, and the rest of package.json", () => {
    expect(shippedPackagesChanged(project(), project({ marked: '15.0.1' }))).toBe(true);
    expect(shippedPackagesChanged(project(), project({ shared: '1.0.1' }))).toBe(true);
    expect(shippedPackagesChanged(project(), project({ scripts: { build: 'vite build --minify' } }))).toBe(true);
    expect(shippedPackagesChanged(project(), project({ overrides: { shared: '1.0.0' } }))).toBe(true);
    const moved = project();
    moved.pkg.dependencies = { marked: moved.pkg.devDependencies.marked };
    delete moved.pkg.devDependencies.marked;
    expect(shippedPackagesChanged(project(), moved)).toBe(true);
    const removed = project();
    delete removed.pkg.devDependencies.marked;
    delete removed.lock.packages['node_modules/marked'];
    expect(shippedPackagesChanged(project(), removed)).toBe(true);
  });
});
