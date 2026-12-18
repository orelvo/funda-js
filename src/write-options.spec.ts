import { describe, expect, it } from 'vitest';
import { FundaUsageError } from './errors';
import { controlKeys, plainDocument, plainUpdateOps, toIfGroup } from './write-options';

const c1 = { field: 'stock', operator: 'gte', value: 3 };
const c2 = { field: 'status', operator: 'eq', value: 'open' };

describe('toIfGroup', () => {
  it('a single condition is wrapped in an and group', () => {
    expect(toIfGroup(c1)).toEqual({ logic: 'and', filters: [c1] });
  });

  it('a group is sent as given', () => {
    const group = { logic: 'or' as const, filters: [c1, c2] };
    expect(toIfGroup(group)).toEqual(group);
  });

  it('an empty group is refused', () => {
    expect(() => toIfGroup({ logic: 'and', filters: [] })).toThrow(FundaUsageError);
    expect(() => toIfGroup({ logic: 'and' } as never)).toThrow(FundaUsageError);
    expect(() => toIfGroup('stock >= 3' as never)).toThrow(FundaUsageError);
  });
});

describe('controlKeys', () => {
  it('returns only the keys that were asked for', () => {
    expect(controlKeys(undefined)).toEqual({});
    expect(controlKeys({ signal: new AbortController().signal })).toEqual({});
    expect(controlKeys({ ifVersion: 3 })).toEqual({ if_version: 3 });
    expect(controlKeys({ ifVersion: 3n, if: c1 })).toEqual({ if: { logic: 'and', filters: [c1] }, if_version: 3n });
  });

  it('ifVersion must be a positive integer or bigint', () => {
    for (const ifVersion of [0, 1.5, -1, '3', 2 ** 53, 0n, null]) {
      expect(() => controlKeys({ ifVersion: ifVersion as never })).toThrow(FundaUsageError);
    }
  });

  it('refuses an option it does not know, so a misspelt condition is not silently dropped', () => {
    expect(() => controlKeys({ ifVerson: 3 } as never)).toThrow(/ifVerson/);
    expect(() => controlKeys({ ifAbsent: true } as never)).toThrow(/only.*put/);
    expect(() => controlKeys({ ifAbsent: true }, true)).not.toThrow();
  });
});

describe('plainDocument', () => {
  it('returns a new plain object with toJSON applied', () => {
    const source = { a: 1, when: new Date(0) };
    const plain = plainDocument(source, 'The document');
    expect(plain).toEqual({ a: 1, when: '1970-01-01T00:00:00.000Z' });
    expect(plain).not.toBe(source);
  });

  it('refuses the reserved top-level keys, also when they come out of toJSON', () => {
    expect(() => plainDocument({ if: 1 }, 'The document')).toThrow(/"if"/);
    expect(() => plainDocument({ if_version: 1 }, 'The document')).toThrow(/"if_version"/);
    expect(() => plainDocument({ toJSON: () => ({ if_version: 9 }) }, 'The document')).toThrow(FundaUsageError);
    expect(plainDocument({ rule: { if: 1, if_version: 2 } }, 'The document')).toEqual({
      rule: { if: 1, if_version: 2 },
    });
  });
});

describe('plainUpdateOps', () => {
  it('copies set, unset and inc key by key', () => {
    const ops = { set: { a: 1 }, unset: ['b'], inc: { c: 2n } };
    expect(plainUpdateOps(ops)).toEqual(ops);
    expect(plainUpdateOps({ set: { a: 1 } })).toEqual({ set: { a: 1 } });
    expect(Object.keys(plainUpdateOps({ inc: { c: 1 }, set: { a: 1 } }))).toEqual(['set', 'inc']);
  });

  it('refuses any other key and reserved first path segments', () => {
    expect(() => plainUpdateOps({ set: { a: 1 }, if_version: 9 })).toThrow(/if_version/);
    expect(() => plainUpdateOps({ set: { 'if.x': 1 } })).toThrow(FundaUsageError);
    expect(() => plainUpdateOps({ unset: ['if_version'] })).toThrow(FundaUsageError);
    expect(() => plainUpdateOps({ set: { 'rule.if': 1 }, unset: ['a.if_version'] })).not.toThrow();
  });
});
