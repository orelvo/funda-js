import { describe, expect, it } from 'vitest';
import { FundaUsageError } from './errors';
import { and, checkTypeName, cond, nor, not, or } from './tree';

describe('cond', () => {
  it('maps the comparison signs and writes no dataType', () => {
    expect(cond('status', '=', 'open')).toEqual({ field: 'status', operator: 'eq', value: 'open' });
    expect('dataType' in cond('status', '=', 'open')).toBe(false);
    const signs = { '!=': 'neq', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' };
    for (const [sign, operator] of Object.entries(signs)) expect(cond('a', sign, 1).operator).toBe(operator);
  });

  it('in becomes terms', () => {
    expect(cond('status', 'in', ['open', 'doing'])).toEqual({
      field: 'status',
      operator: 'terms',
      value: ['open', 'doing'],
    });
  });

  it('other operator names are kept', () => {
    expect(cond('title', 'contains', '印表機')).toEqual({ field: 'title', operator: 'contains', value: '印表機' });
    expect(cond('n', 'range', [1, 5])).toEqual({ field: 'n', operator: 'range', value: [1, 5] });
    expect(cond('t', 'icontains', 'x')).toEqual({ field: 't', operator: 'icontains', value: 'x' });
  });

  it('has is an array eq with the element type taken from the value', () => {
    expect(cond('tags', 'has', 'urgent')).toEqual({
      field: 'tags',
      dataType: 'array',
      elementType: 'string',
      operator: 'eq',
      value: 'urgent',
    });
    expect(cond('nums', 'has', 3).elementType).toBe('numeric');
    expect(cond('ids', 'has', 3n).elementType).toBe('numeric');
    expect(cond('flags', 'has', true).elementType).toBe('boolean');
    expect(cond('dates', 'has', '2026-12-18', { elementType: 'date' })).toMatchObject({
      elementType: 'date',
      value: '2026-12-18',
    });
  });

  it('has needs a scalar', () => {
    expect(() => cond('tags', 'has', { a: 1 })).toThrow(FundaUsageError);
    expect(() => cond('tags', 'has', ['a'])).toThrow(FundaUsageError);
    expect(() => cond('tags', 'has')).toThrow(FundaUsageError);
  });

  it('the five operators without a value take two arguments', () => {
    for (const operator of ['exists', 'isnull', 'isnotnull', 'isempty', 'isnotempty']) {
      const built = cond('note', operator);
      expect(built).toEqual({ field: 'note', operator });
      expect('value' in built).toBe(false);
    }
  });

  it('every other operator needs a value', () => {
    expect(() => cond('status', '=')).toThrow(FundaUsageError);
    expect(() => cond('status', 'contains', undefined)).toThrow(FundaUsageError);
  });

  it('type is written as dataType', () => {
    expect(cond('due', '<=', '2026-12-31', { type: 'date' })).toEqual({
      field: 'due',
      dataType: 'date',
      operator: 'lte',
      value: '2026-12-31',
    });
  });

  it('refuses the field-spec type names and says what to write', () => {
    expect(() => cond('n', '=', 1, { type: 'number' as never })).toThrow(/numeric/);
    expect(() => cond('n', '=', 1, { type: 'datetime' as never })).toThrow(/\bdate\b/);
    expect(() => cond('n', '=', 1, { type: 'int' as never })).toThrow(
      /string.*numeric.*date.*boolean.*object.*array/,
    );
    expect(() => cond('n', '=', 1, { type: 'number' as never })).toThrow(FundaUsageError);
    expect(() => cond('t', 'has', 'a', { elementType: 'text' as never })).toThrow(FundaUsageError);
    expect(() => checkTypeName('numeric')).not.toThrow();
    expect(() => checkTypeName(undefined)).toThrow(FundaUsageError);
  });

  it('a Date becomes fixed-width UTC text, still without dataType', () => {
    const built = cond('at', '>=', new Date('2026-12-18T08:00:00+08:00'));
    expect(built).toEqual({ field: 'at', operator: 'gte', value: '2026-12-18T00:00:00.000Z' });
    expect(cond('at', 'range', [new Date(0), new Date(1000)]).value).toEqual([
      '1970-01-01T00:00:00.000Z',
      '1970-01-01T00:00:01.000Z',
    ]);
    expect(() => cond('at', '=', new Date('nope'))).toThrow(FundaUsageError);
  });

  it('the field must be a non-empty string', () => {
    expect(() => cond('', '=', 1)).toThrow(FundaUsageError);
    expect(() => cond(1 as never, '=', 1)).toThrow(FundaUsageError);
  });
});

describe('and, or, not, nor', () => {
  const c1 = cond('a', '=', 1);
  const c2 = cond('b', '=', 2);
  const c3 = cond('c', '=', 3);

  it('build groups', () => {
    expect(or(c1, c2)).toEqual({ logic: 'or', filters: [c1, c2] });
    expect(and(c1)).toEqual({ logic: 'and', filters: [c1] });
    expect(not(c1, c2)).toEqual({ logic: 'not', filters: [c1, c2] });
    expect(nor(c1)).toEqual({ logic: 'nor', filters: [c1] });
    expect(and(c1, or(c2, c3))).toEqual({ logic: 'and', filters: [c1, { logic: 'or', filters: [c2, c3] }] });
  });

  it('an empty group is legal in a query', () => {
    expect(and()).toEqual({ logic: 'and', filters: [] });
  });
});
