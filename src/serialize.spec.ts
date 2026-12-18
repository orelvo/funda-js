import { describe, expect, it } from 'vitest';
import { FundaUsageError } from './errors';
import { serialize, toPlain } from './serialize';

const shared = { a: 1 };
const cyclic: Record<string, unknown> = { name: 'loop' };
cyclic.self = { back: cyclic };

/** Inputs that serialize without throwing; also used for the toPlain round trip. */
const samples: unknown[] = [
  { n: 9007199254740993n },
  { n: Number.MAX_SAFE_INTEGER },
  { n: 1.5 },
  { n: -0 },
  { a: undefined, b: [undefined, () => 1], c: null },
  { d: new Date('2026-12-18T00:00:00Z') },
  { x: { toJSON: () => ({ big: 5n }) } },
  { s: 'a"b\n印表機' },
  { p: shared, q: shared, r: [shared, shared] },
  { s: Symbol('x'), k: 1 },
  [Symbol('x')],
  JSON.parse('{"__proto__":{"x":1}}'),
  'text',
  null,
  [],
  {},
];

describe('serialize', () => {
  it('writes bigint as written', () => {
    expect(serialize({ n: 9007199254740993n })).toBe('{"n":9007199254740993}');
  });

  it('refuses an unsafe integer and names BigInt and the position', () => {
    expect(() => serialize({ n: 2 ** 53 })).toThrow(FundaUsageError);
    expect(() => serialize({ n: 2 ** 53 })).toThrow(/BigInt/);
    expect(() => serialize({ n: 2 ** 53 })).toThrow(/\bn\b/);
    expect(() => serialize({ a: [1, { b: 9007199254740992 }] })).toThrow(/a\[1\]\.b/);
  });

  it('writes safe numbers like JSON.stringify', () => {
    expect(serialize({ n: Number.MAX_SAFE_INTEGER })).toBe('{"n":9007199254740991}');
    expect(serialize({ n: 1.5 })).toBe('{"n":1.5}');
    expect(serialize({ n: -0 })).toBe('{"n":0}');
  });

  it('refuses NaN and Infinity', () => {
    expect(() => serialize({ n: NaN })).toThrow(FundaUsageError);
    expect(() => serialize({ n: Infinity })).toThrow(FundaUsageError);
  });

  it('drops undefined and functions like JSON.stringify', () => {
    expect(serialize({ a: undefined, b: [undefined, () => 1], c: null })).toBe('{"b":[null,null],"c":null}');
  });

  it('applies toJSON and walks its result', () => {
    expect(serialize({ d: new Date('2026-12-18T00:00:00Z') })).toBe('{"d":"2026-12-18T00:00:00.000Z"}');
    expect(serialize({ x: { toJSON: () => ({ big: 5n }) } })).toBe('{"x":{"big":5}}');
  });

  it('escapes strings like JSON.stringify', () => {
    const value = { s: 'a"b\n印表機' };
    expect(serialize(value)).toBe(JSON.stringify(value));
  });

  it('refuses a circular reference', () => {
    expect(() => serialize(cyclic)).toThrow(FundaUsageError);
  });

  it('does not mistake a shared reference for a cycle', () => {
    const value = { p: shared, q: shared, r: [shared, shared] };
    expect(serialize(value)).toBe(JSON.stringify(value));
  });

  it('does not look at toJSON on primitives', () => {
    const proto = BigInt.prototype as { toJSON?: unknown };
    proto.toJSON = function (this: bigint) {
      return this.toString();
    };
    try {
      expect(serialize({ n: 5n })).toBe('{"n":5}');
    } finally {
      delete proto.toJSON;
    }
  });

  it('unboxes boxed primitives, a boxed BigInt included', () => {
    expect(serialize({ n: Object(5n) })).toBe('{"n":5}');
    expect(serialize({ n: Object(9007199254740993n) })).toBe('{"n":9007199254740993}');
    expect(serialize([new Number(1), new String('s'), new Boolean(false)])).toBe('[1,"s",false]');
    expect(toPlain(Object(5n))).toBe(5n);
  });

  it('drops symbols like JSON.stringify', () => {
    expect(serialize({ s: Symbol('x'), k: 1 })).toBe('{"k":1}');
    expect(serialize([Symbol('x')])).toBe('[null]');
  });

  it('refuses a top level with nothing to write', () => {
    for (const value of [undefined, () => 1, Symbol('x')]) {
      expect(() => serialize(value)).toThrow(FundaUsageError);
    }
  });

  it('writes a __proto__ key as an ordinary key', () => {
    expect(serialize(JSON.parse('{"__proto__":{"x":1}}'))).toBe('{"__proto__":{"x":1}}');
  });

  it('matches JSON.stringify where JSON.stringify is exact', () => {
    const fixed = [
      { a: { b: [1, 'two', true, null, { c: [] }], d: {} }, e: -1.25, f: '', g: [[], [[0]]] },
      { p: shared, q: [shared, { again: shared }] },
      [1, 'x', false, null, { k: 'v' }],
      'plain',
      0,
      true,
      null,
    ];
    for (const value of fixed) expect(serialize(value)).toBe(JSON.stringify(value));
  });
});

describe('toPlain', () => {
  it('applies a top-level toJSON and keeps bigint', () => {
    const plain = toPlain({
      a: 1,
      d: new Date(0),
      toJSON() {
        return { b: 2n, u: undefined };
      },
    });
    expect(plain).toEqual({ b: 2n });
    expect(Object.keys(plain as object)).toEqual(['b']);
  });

  it('follows JSON.stringify for dates, arrays and maps', () => {
    expect(toPlain(new Date(0))).toBe('1970-01-01T00:00:00.000Z');
    expect(toPlain([1])).toEqual([1]);
    expect(toPlain(new Map([['a', 1]]))).toEqual({});
  });

  it('refuses what serialize refuses', () => {
    for (const value of [{ n: 2 ** 53 }, { n: NaN }, cyclic]) {
      expect(() => toPlain(value)).toThrow(FundaUsageError);
    }
  });

  it('serializes to the same text as the original', () => {
    for (const value of samples) expect(serialize(toPlain(value))).toBe(serialize(value));
  });
});
