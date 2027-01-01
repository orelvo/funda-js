// The local check against the shared cases: it must not refuse a legal filter. Query results are not
// checked; this package has no evaluator.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkFilter } from './check';

interface Case {
  name: string;
  query: unknown;
  expect: { error?: string; path?: string };
  /** By engine, why it cannot run the case as written. */
  skip?: Record<string, string>;
}

const shared = new URL('../node_modules/@orelvo/jsonb-query/contract/', import.meta.url);
const copies = new URL('./__fixtures__/contract/', import.meta.url);
const casesIn = (url: URL, reviver?: (key: string, value: unknown, context: { source: string }) => unknown) =>
  (JSON.parse(readFileSync(url, 'utf8'), reviver as Parameters<typeof JSON.parse>[1]) as { cases: Case[] }).cases;
const sharedFiles = readdirSync(shared).filter((name) => name.endsWith('.json'));
const copiedFiles = readdirSync(copies).filter((name) => name.endsWith('.json'));
const copied = copiedFiles.flatMap((name) => casesIn(new URL(name, copies)));
const refused = copied.filter((c) => c.expect.error);
const bigIntegers = copied.filter((c) => c.skip?.['funda-js']);

const SERVER_LIMIT = 'limits are the server\'s';
const PATH_GRAMMAR = 'the path grammar is the server\'s';
const DATE_FORMAT = 'date formats are the server\'s';
const NEEDS_DECLARATION = 'needs the field declaration';

/** Refused by the server, deliberately let through here. */
const LET_THROUGH: Record<string, string> = {
  'six levels deep': SERVER_LIMIT,
  'fifty-one conditions': SERVER_LIMIT,
  'a hundred and one nodes': SERVER_LIMIT,
  'a hundred and one terms': SERVER_LIMIT,
  'string of 1001 characters': SERVER_LIMIT,
  'a number written with 257 characters (one significant digit)': SERVER_LIMIT,
  'date array has no containsall': 'which operators a type has is the server\'s',
  'five path segments': PATH_GRAMMAR,
  'path with a quote': PATH_GRAMMAR,
  'date terms mixing a date and a datetime': DATE_FORMAT,
  'date range mixing a date and a datetime': DATE_FORMAT,
  'declared number given the string "30"': NEEDS_DECLARATION,
  'explicit dataType that disagrees with the declaration': NEEDS_DECLARATION,
  'declared datetime given a plain date': NEEDS_DECLARATION,
  'declared date given a datetime': NEEDS_DECLARATION,
};

/** Refused here with another category than the server's. */
const OTHER_KIND: Record<string, string> = {
  // The case says invalid; the shared validator calls an unknown dataType name unsupported.
  'field-spec type name instead of the wire name': 'unsupported',
};

describe('shared cases of @orelvo/jsonb-query', () => {
  const all = sharedFiles.flatMap((file) => casesIn(new URL(file, shared)).map((c) => ({ file, ...c })));

  it('are there', () => {
    expect(sharedFiles.length).toBeGreaterThan(0);
    expect(all.length).toBeGreaterThan(0);
  });

  it.each(all)('$file: $name passes', ({ query }) => {
    expect(checkFilter(query, 'where')).toEqual([]);
  });
});

describe('copied Funda cases', () => {
  it('are byte for byte what SOURCE records', () => {
    const recorded = [...readFileSync(new URL('SOURCE', copies), 'utf8').matchAll(/^([0-9a-f]{64})  (\S+)$/gm)];
    expect(recorded.map((m) => m[2]).sort()).toEqual([...copiedFiles].sort());
    expect(copiedFiles.length).toBeGreaterThan(0);
    for (const [, hash, file] of recorded) {
      expect(createHash('sha256').update(readFileSync(new URL(file!, copies))).digest('hex'), file).toBe(hash);
    }
  });

  it('have legal and refused cases, and every listed name is one of the refused', () => {
    const names = refused.map((c) => c.name);
    expect(refused.length).toBeGreaterThan(0);
    expect(copied.length).toBeGreaterThan(refused.length);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining([...Object.keys(LET_THROUGH), ...Object.keys(OTHER_KIND)]));
  });

  it.each(copied.filter((c) => !c.expect.error && !bigIntegers.includes(c)))('$name passes', ({ query }) => {
    expect(checkFilter(query, 'where')).toEqual([]);
  });

  it('an integer beyond 2^53 is refused as a number and passes as a BigInt', () => {
    expect(bigIntegers.map((c) => c.name)).toEqual(['big integer keeps precision', 'big integer off by one does not match']);
    for (const { query } of bigIntegers) {
      expect(checkFilter(query, 'where')).toEqual([expect.objectContaining({ kind: 'type_mismatch', path: 'where.filters[0].value' })]);
    }
    const exact = casesIn(new URL('funda-scalars.json', copies), (_key, value, { source }) =>
      typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) ? BigInt(source) : value,
    ).filter((c) => c.skip?.['funda-js']);
    expect(exact.map((c) => (c.query as { filters: { value: unknown }[] }).filters[0]!.value)).toEqual([12345678901234567890n, 12345678901234567891n]);
    for (const { query } of exact) expect(checkFilter(query, 'where')).toEqual([]);
  });

  it.each(refused)('$name', ({ name, query, expect: wanted }) => {
    const issues = checkFilter(query, 'where');
    if (name in LET_THROUGH) return expect(issues).toEqual([]);
    expect([...new Set(issues.map((issue) => issue.kind))]).toEqual([OTHER_KIND[name] ?? wanted.error]);
    if (wanted.path !== undefined) {
      // Engines point more or less deeply: one path must be the start of the other.
      const paths = issues.map((issue) => issue.path.replace(/^where\./, ''));
      expect(paths.some((path) => path.startsWith(wanted.path!) || wanted.path!.startsWith(path)), paths.join()).toBe(true);
    }
  });
});
