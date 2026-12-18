import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as {
  private?: boolean;
  version: string;
  dependencies?: unknown;
  scripts: Record<string, string>;
};

// Without "private", merging to main sends the package's current version to the publish approval.
// So an open package at 0.0.0 must come with the changeset that turns it into a real version.
it('an open package has a changeset for its first version, or already has a version', () => {
  if (pkg.private === true || pkg.version !== '0.0.0') return;
  const changesets = readdirSync(new URL('.changeset/', root))
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .map((name) => readFileSync(new URL(`.changeset/${name}`, root), 'utf8'));
  expect(changesets.some((text) => text.includes("'@orelvo/funda-js': minor"))).toBe(true);
});

it('the package has no runtime dependencies and no install hooks', () => {
  expect(pkg.dependencies).toBeUndefined();
  expect(Object.keys(pkg.scripts).filter((name) => /^(pre|post)?install$|^prepare$/.test(name))).toEqual([]);
});
