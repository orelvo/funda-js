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
    const { signal } = new AbortController();
    expect(controlKeys(undefined)).toEqual({ body: {}, ifAbsent: false, signal: undefined });
    expect(controlKeys({ signal })).toEqual({ body: {}, ifAbsent: false, signal });
    expect(controlKeys({ ifVersion: 3 }).body).toEqual({ if_version: 3 });
    expect(controlKeys({ ifVersion: 3n, if: c1 }).body).toEqual({ if: { logic: 'and', filters: [c1] }, if_version: 3n });
    expect(controlKeys({ ifAbsent: true }, true)).toMatchObject({ body: {}, ifAbsent: true });
  });

  it('ifVersion must be a positive integer or bigint', () => {
    for (const ifVersion of [0, 1.5, -1, '3', 2 ** 53, 0n, null]) {
      expect(() => controlKeys({ ifVersion: ifVersion as never })).toThrow(FundaUsageError);
    }
  });

  it('refuses options that are not a plain object, so an array or a Map is not read as "no condition"', () => {
    for (const options of [[], new Map([['ifVersion', 3]]), null, 'ifVersion', new (class {})()]) {
      expect(() => controlKeys(options as never)).toThrow(/plain object/);
    }
    expect(() => controlKeys(Object.assign(Object.create(null), { ifVersion: 3 }))).not.toThrow();
  });

  it('refuses an option it does not know, so a misspelt condition is not silently dropped', () => {
    expect(() => controlKeys({ ifVerson: 3 } as never)).toThrow(/ifVerson/);
    expect(() => controlKeys({ ifAbsent: true } as never)).toThrow(/only.*put/);
    expect(() => controlKeys({ ifAbsent: true }, true)).not.toThrow();
  });

  it('reads every option exactly once', () => {
    const reads: Record<string, number> = {};
    const count = <V>(name: string, value: V): V => {
      reads[name] = (reads[name] ?? 0) + 1;
      return value;
    };
    const options = {
      get if() {
        return count('if', c1);
      },
      get ifVersion() {
        return count('ifVersion', 3);
      },
      get ifAbsent() {
        return count('ifAbsent', false);
      },
      get signal() {
        return count('signal', undefined);
      },
    };
    controlKeys(options, true);
    expect(reads).toEqual({ if: 1, ifVersion: 1, ifAbsent: 1, signal: 1 });
  });

  it('the condition is plain data: a toJSON on it is applied once, before it is checked', () => {
    const viaToJSON = { toJSON: () => c1 } as never;
    const { body } = controlKeys({ if: viaToJSON });
    expect(body.if).toEqual({ logic: 'and', filters: [c1] });
    expect(JSON.stringify(body.if)).toBe(JSON.stringify({ logic: 'and', filters: [c1] }));
    for (const result of [undefined, null, 'x', [c1], { logic: 'and', filters: [] }, { logic: 'and' }]) {
      expect(() => controlKeys({ if: { toJSON: () => result } as never })).toThrow(FundaUsageError);
    }
    expect(() => controlKeys({ if: { logic: 'or', filters: { toJSON: () => [] } } as never })).toThrow(FundaUsageError);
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

  it('checks the shape of set, unset and inc, so a reserved path cannot hide in a wrong shape', () => {
    const wrong = [
      { set: ['if'] },
      { set: 'if' },
      { set: null },
      { unset: 'if' },
      { unset: { 0: 'if' } },
      { unset: ['a', 5] },
      { unset: [['if']] },
      { inc: 5 },
      { inc: ['if_version'] },
      { set: ['if'], unset: 'if', inc: 5 },
      { set: { toJSON: () => ['if'] } },
    ];
    for (const ops of wrong) expect(() => plainUpdateOps(ops), JSON.stringify(ops)).toThrow(FundaUsageError);
    expect(() => plainUpdateOps({ set: {}, unset: [], inc: {} })).not.toThrow();
    expect(() => plainUpdateOps({ unset: ['a', 'if.b'] })).toThrow(/if\.b/);
    expect(() => plainUpdateOps({ inc: { a: 1, 'if_version.x': 1 } })).toThrow(FundaUsageError);
  });

  it('refuses any other key and reserved first path segments', () => {
    expect(() => plainUpdateOps({ set: { a: 1 }, if_version: 9 })).toThrow(/if_version/);
    expect(() => plainUpdateOps({ set: { 'if.x': 1 } })).toThrow(FundaUsageError);
    expect(() => plainUpdateOps({ unset: ['if_version'] })).toThrow(FundaUsageError);
    expect(() => plainUpdateOps({ set: { 'rule.if': 1 }, unset: ['a.if_version'] })).not.toThrow();
  });
});
