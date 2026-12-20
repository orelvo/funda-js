import { describe, expect, it } from 'vitest';
import { createFunda } from './client';
import { FundaUsageError } from './errors';
import { buildBody } from './query';
import { TEST_SVC_KEY } from './testing/keys';
import { cond, or } from './tree';

const tickets = createFunda({ url: 'https://funda.example', key: TEST_SVC_KEY }).collection('tickets');
const c1 = cond('a', '=', 1);
const c2 = cond('b', '=', 2);

describe('query building', () => {
  it('no conditions', () => {
    expect(tickets.limit(5).toBody()).toEqual({ limit: 5 });
    expect('where' in tickets.limit(5).toBody()).toBe(false);
  });

  it('the design example', () => {
    const body = tickets
      .where('status', '=', 'open')
      .where('due', '<=', '2026-12-31')
      .where('tags', 'has', 'urgent')
      .orderBy('due')
      .limit(20)
      .toBody();
    expect(body).toEqual({
      where: {
        logic: 'and',
        filters: [
          { field: 'status', operator: 'eq', value: 'open' },
          { field: 'due', operator: 'lte', value: '2026-12-31' },
          { field: 'tags', dataType: 'array', elementType: 'string', operator: 'eq', value: 'urgent' },
        ],
      },
      sort: [{ field: 'due', direction: 'asc' }],
      limit: 20,
    });
  });

  it('one condition is still a group', () => {
    expect(tickets.where('a', '=', 1).toBody()).toEqual({ where: { logic: 'and', filters: [c1] } });
  });

  it('a tree alone is sent as given', () => {
    expect(tickets.where(or(c1, c2)).toBody()).toEqual({ where: { logic: 'or', filters: [c1, c2] } });
  });

  it('a tree plus a condition costs one level', () => {
    const tree = { logic: 'or', filters: [c1, c2] };
    expect(tickets.where(or(c1, c2)).where('a', '=', 1).toBody()).toEqual({
      where: { logic: 'and', filters: [tree, c1] },
    });
    expect(tickets.where('a', '=', 1).where(or(c1, c2)).toBody()).toEqual({
      where: { logic: 'and', filters: [c1, tree] },
    });
  });

  it('where accepts a single condition object', () => {
    expect(tickets.where(cond('a', '=', 1)).toBody()).toEqual(tickets.where('a', '=', 1).toBody());
  });

  it('two-argument operators', () => {
    expect(tickets.where('note', 'exists').toBody().where?.filters).toEqual([{ field: 'note', operator: 'exists' }]);
  });

  it('type and elementType options', () => {
    expect(tickets.where('due', '<=', '2026-12-31', { type: 'date' }).toBody().where?.filters).toEqual([
      { field: 'due', dataType: 'date', operator: 'lte', value: '2026-12-31' },
    ]);
    expect(tickets.where('days', 'has', '2026-12-18', { elementType: 'date' }).toBody().where?.filters).toEqual([
      { field: 'days', dataType: 'array', elementType: 'date', operator: 'eq', value: '2026-12-18' },
    ]);
  });

  it('chains do not change the original', () => {
    const a = tickets.where('a', '=', 1);
    const b = a.where('b', '=', 2);
    const c = a.limit(3);
    const d = a.orderBy('a');
    expect(a.toBody()).toEqual({ where: { logic: 'and', filters: [c1] } });
    expect(b.toBody()).toEqual({ where: { logic: 'and', filters: [c1, c2] } });
    expect(c.toBody()).toEqual({ where: { logic: 'and', filters: [c1] }, limit: 3 });
    expect(d.toBody().sort).toHaveLength(1);
    expect(tickets.limit(1).toBody()).toEqual({ limit: 1 });
  });

  it('orderBy', () => {
    expect(tickets.orderBy('due').toBody().sort).toEqual([{ field: 'due', direction: 'asc' }]);
    expect(tickets.orderBy('due', 'desc').toBody().sort).toEqual([{ field: 'due', direction: 'desc' }]);
    expect(tickets.orderBy('due', 'asc', { type: 'date' }).toBody().sort).toEqual([
      { field: 'due', direction: 'asc', dataType: 'date' },
    ]);
  });

  it('two orderBy calls append', () => {
    expect(tickets.orderBy('a').orderBy('b', 'desc').toBody().sort).toEqual([
      { field: 'a', direction: 'asc' },
      { field: 'b', direction: 'desc' },
    ]);
  });

  it('orderBy refuses the field-spec names', () => {
    expect(() => tickets.orderBy('n', 'asc', { type: 'number' as never })).toThrow(/numeric/);
    expect(() => tickets.orderBy('n', 'asc', { type: 'datetime' as never })).toThrow(/\bdate\b/);
    expect(() => tickets.orderBy('n', 'asc', { type: 'number' as never })).toThrow(FundaUsageError);
  });

  it('orderBy refuses a bad direction', () => {
    expect(() => tickets.orderBy('a', 'up' as never)).toThrow(FundaUsageError);
    expect(() => tickets.orderBy('')).toThrow(FundaUsageError);
  });

  it('orderBy takes nulls', () => {
    expect(tickets.orderBy('due', 'asc', { nulls: 'first' }).toBody().sort).toEqual([
      { field: 'due', direction: 'asc', nulls: 'first' },
    ]);
    expect(tickets.orderBy('due', 'desc', { type: 'date', nulls: 'last' }).toBody().sort).toEqual([
      { field: 'due', direction: 'desc', dataType: 'date', nulls: 'last' },
    ]);
    expect('nulls' in tickets.orderBy('due').toBody().sort![0]!).toBe(false);
  });

  it('orderBy refuses other nulls values', () => {
    for (const nulls of ['top', true, 'FIRST']) {
      expect(() => tickets.orderBy('a', 'asc', { nulls: nulls as never })).toThrow(/first.*last/);
      expect(() => tickets.orderBy('a', 'asc', { nulls: nulls as never })).toThrow(FundaUsageError);
    }
  });

  it('limit', () => {
    for (const n of [0, 1.5, '3', -1, NaN]) expect(() => tickets.limit(n as never)).toThrow(FundaUsageError);
    expect(tickets.limit(500).toBody()).toEqual({ limit: 500 });
  });

  it('mine is refused on a direct connection', () => {
    expect(() => tickets.mine()).toThrow(FundaUsageError);
    expect(() => tickets.mine()).toThrow(/direct connection/);
    expect(() => tickets.where('a', '=', 1).mine()).toThrow(FundaUsageError);
  });

  it('mine goes at the top level', () => {
    expect(buildBody({ nodes: [c1], mine: true, sort: [], checkTypes: false })).toEqual({
      where: { logic: 'and', filters: [c1] },
      mine: true,
    });
  });

  it('a misspelt operator is caught when the body is built for sending', () => {
    try {
      tickets.where('a', 'eqq', 1).toCheckedBody();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FundaUsageError);
      expect((error as FundaUsageError).issues?.[0]?.path).toBe('where.filters[0].operator');
    }
    expect(tickets.where('a', '=', 1).orderBy('a').toCheckedBody()).toEqual(
      tickets.where('a', '=', 1).orderBy('a').toBody(),
    );
  });

  it('a bad where argument is refused at once', () => {
    expect(() => tickets.where('a', '=')).toThrow(FundaUsageError);
    expect(() => tickets.where(42 as never)).toThrow(FundaUsageError);
    expect(() => tickets.where([c1] as never)).toThrow(FundaUsageError);
    expect(() => tickets.where(null as never)).toThrow(FundaUsageError);
  });
});

describe('date values against the local check (jsonb-query 0.5.0, default date mode)', () => {
  it('lets a datetime with an offset through, as the server takes it', () => {
    expect(() => tickets.where('at', '<=', '2026-12-31T16:00:00+08:00', { type: 'date' }).toCheckedBody()).not.toThrow();
    expect(() => tickets.where('at', '>=', '2026-12-31', { type: 'date' }).toCheckedBody()).not.toThrow();
    expect(() => tickets.where('at', '<', '2026-12-31T16:00:00.123456789Z', { type: 'date' }).toCheckedBody()).not.toThrow();
  });

  it('refuses a date that does not exist or a time with no zone, which the server refuses too', () => {
    for (const value of ['2026-02-30', '2026-12-31T24:00:00Z', '2026-12-31T16:00:00', '2026-12-31 16:00:00+08:00']) {
      expect(() => tickets.where('at', '<=', value, { type: 'date' }).toCheckedBody(), value).toThrow(FundaUsageError);
    }
  });
});
