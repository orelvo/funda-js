import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');
const globalBundle = /GLOBAL_BUNDLE = '([^']+)'/.exec(readFileSync(new URL('scripts/bundles.mjs', root), 'utf8'))?.[1];

/** What the README must keep saying. One entry per point, so a deleted paragraph shows up by name. */
const required: Record<string, string[]> = {
  '1 direct connections only': ['createFunda({ url, key })', 'not available in this version'],
  '2 the server it needs': ['document door (`/docs/v1`)'],
  '3 runtimes': ['ES2023', 'Node 22'],
  '4 loading from a CDN': [`dist/${globalBundle}`, 'integrity=', 'crossorigin', '<CDN>', 'release notes'],
  '5 anon keys in a browser': ['fk_anon_', 'WorkerGlobalScope', 'jsdom'],
  '6 bare documents in, .data out': ['bare document', '`.data`'],
  '7 reserved keys and conditional writes': ['`if_version`', '`ifVersion`', '`ifAbsent`', '`condition_failed`'],
  '8 large integers': ['BigInt', 'store them as strings'],
  '9 local check is not the server check': ['does not mean the server will accept', 'datetime'],
  '10 counting': ['{ count, capped }', 'page.count_capped', '10,000', 'fetches one document', 'checkTypes()'],
  '11 sorting': ['{ type }', '`numeric`, not `number`', '`date`, not `datetime`', "nulls: 'first' | 'last'"],
  '12 whereDay': ['whereDay', '`datetime` field'],
  '13 mine': ['`mine()`'],
  '14 what an anon key cannot do': ['one document per `add`', 'at most 10 conditions', 'no `aggregate`', 'no batch'],
  '15 errors': ['FundaError', '`fields`', '`failedIndex`', '`network`', '`bad_response`', '`retryAfter`', 'TimeoutError', '**nothing was written**', 'up to 3 times', 'not `version_conflict`'],
  '16 no timeout': ['no built-in timeout', 'AbortSignal.timeout'],
  '17 aggregate': ['group_by', 'measures', '{ groups: [{ key, values }] }', '1 to 10'],
  '18 a batch commits once': ['`commit()` once'],
};

describe('README', () => {
  for (const [point, phrases] of Object.entries(required)) {
    it(`says: ${point}`, () => {
      for (const phrase of phrases) expect(readme, phrase).toContain(phrase);
    });
  }

  it('uses only the example host', () => {
    const hosts = [...readme.matchAll(/https?:\/\/([^\s/'"`)<>]+)/g)].map((match) => match[1]);
    expect(hosts.filter((host) => host !== 'funda.example' && host !== 'github.com')).toEqual([]);
  });
});
