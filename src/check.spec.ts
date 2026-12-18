import { describe, expect, it } from 'vitest';
import { assertFilter, assertSort, checkFilter, checkSort } from './check';
import { FundaUsageError } from './errors';
import { and, or } from './tree';

const c = { field: 'a', operator: 'eq', value: 1 };
const bad = { field: 'a', operator: 'eqq', value: 1 };
const summary = (issues: Array<{ kind: string; path: string }>) => issues.map(({ kind, path }) => `${kind} ${path}`);
const where = (group: unknown) => summary(checkFilter(group, 'where'));

describe('checkFilter', () => {
  it('a misspelt operator is refused', () => {
    expect(where(and({ field: 'status', operator: 'eqq', value: 'x' }))).toEqual(['unsupported where.filters[0].operator']);
  });

  it('a missing or non-string operator is invalid', () => {
    expect(where(and({ field: 'a', value: 1 } as never))).toEqual(['invalid where.filters[0].operator']);
    expect(where(and({ field: 'a', operator: 42, value: 1 } as never))).toEqual(['invalid where.filters[0].operator']);
  });

  it('an operator that exists but not for this type is let through', () => {
    expect(where(and({ field: 'done', operator: 'gt', value: true }))).toEqual([]);
  });

  it('an unknown dataType is refused', () => {
    expect(where(and({ field: 'cost', dataType: 'number' as never, operator: 'eq', value: 1 }))).toEqual([
      'unsupported where.filters[0].dataType',
    ]);
  });

  it('an unknown elementType is refused', () => {
    const condition = { field: 'tags', dataType: 'array', elementType: 'text', operator: 'eq', value: 'a' };
    expect(where(and(condition as never))).toEqual(['unsupported where.filters[0].elementType']);
  });

  it('mongo style is refused', () => {
    expect(where({ $or: [] })).toEqual(['invalid where.$or', 'invalid where.logic', 'invalid where.filters']);
  });

  it('editor nodes are refused', () => {
    const editor = { logic: 'and', filters: [{ id: 'n1', kind: 'condition', field: 'a', operator: 'eq', value: 1 }] };
    expect(where(editor)).toEqual(['invalid where.filters[0].id', 'invalid where.filters[0].kind']);
  });

  it('a null value is refused', () => {
    expect(where(and({ field: 'a', operator: 'eq', value: null }))).toEqual(['invalid where.filters[0].value']);
  });

  it('a wrong value type is refused', () => {
    expect(where(and({ field: 'a', dataType: 'numeric', operator: 'eq', value: '30' }))).toEqual([
      'type_mismatch where.filters[0].value',
    ]);
  });

  it('nested groups carry the full path', () => {
    expect(where(and(c, or(c, { field: 'x', operator: 'nope', value: 1 })))).toEqual([
      'unsupported where.filters[1].filters[1].operator',
    ]);
  });

  const elemmatch = (operator: string) =>
    and({
      field: 'lines',
      dataType: 'array',
      elementType: 'object',
      operator: 'elemmatch',
      filters: and({ field: 'sku', operator, value: 1 }),
    });

  it('elemmatch bodies are walked', () => {
    expect(where(elemmatch('nope'))).toEqual(['unsupported where.filters[0].filters.filters[0].operator']);
  });

  it('elemmatch is a known operator', () => {
    expect(where(elemmatch('eq'))).toEqual([]);
  });

  it('every known operator name passes the name check', () => {
    const names = [
      ...['eq', 'neq', 'terms', 'gt', 'gte', 'lt', 'lte', 'range', 'contains', 'startswith', 'endswith'],
      ...['ieq', 'ineq', 'icontains', 'istartswith', 'iendswith', 'containsall', 'isempty', 'isnotempty'],
      ...['elemmatch', 'haskey', 'hasanykey', 'hasallkeys', 'isnull', 'isnotnull', 'exists'],
    ];
    for (const operator of names) {
      const nameIssues = where(and({ field: 'f', operator, value: 'x' })).filter((issue) =>
        issue.endsWith('.operator'),
      );
      expect(nameIssues, operator).toEqual([]);
    }
    // Well-formed uses of the less common ones pass outright.
    expect(where(and({ field: 'n', operator: 'exists' }))).toEqual([]);
    expect(where(and({ field: 'n', operator: 'isnull' }))).toEqual([]);
    expect(where(and({ field: 'o', dataType: 'object', operator: 'haskey', value: 'k' }))).toEqual([]);
    expect(
      where(and({ field: 't', dataType: 'array', elementType: 'string', operator: 'containsall', value: ['a'] })),
    ).toEqual([]);
    expect(where(and({ field: 't', operator: 'ieq', value: 'a' }, { field: 't', operator: 'ineq', value: 'a' }))).toEqual([]);
  });

  it('no limits are enforced', () => {
    let deep = and(c);
    for (let level = 0; level < 5; level += 1) deep = and(deep);
    expect(where(deep)).toEqual([]);
    expect(where(and({ field: 'a', operator: 'terms', value: Array.from({ length: 500 }, (_, i) => i) }))).toEqual([]);
    expect(where(and({ field: 'a', operator: 'eq', value: 'x'.repeat(2000) }))).toEqual([]);
  });

  it('bigint and Date values pass', () => {
    expect(where(and({ field: 'n', operator: 'eq', value: 5n }))).toEqual([]);
    expect(where(and({ field: 'at', operator: 'gte', value: new Date(0) }))).toEqual([]);
  });

  it('an empty group is fine in a query', () => {
    expect(where(and())).toEqual([]);
  });

  it('something that is not a group is refused', () => {
    expect(where(42)).toEqual(['invalid where']);
    expect(where(null)).toEqual(['invalid where']);
  });

  it('the if prefix', () => {
    expect(summary(checkFilter(and(bad), 'if'))).toEqual(['unsupported if.filters[0].operator']);
    expect(summary(checkFilter(and(bad), 'ops[2].if'))).toEqual(['unsupported ops[2].if.filters[0].operator']);
  });

  it('assertFilter throws FundaUsageError with issues', () => {
    expect(() => assertFilter(and(c), 'where')).not.toThrow();
    try {
      assertFilter(and(bad), 'where');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FundaUsageError);
      expect((error as FundaUsageError).issues?.length).toBeGreaterThanOrEqual(1);
      expect((error as FundaUsageError).message).toContain('where.filters[0].operator');
    }
  });
});

describe('checkSort', () => {
  const sort = (value: unknown) => summary(checkSort(value));

  it('checkSort', () => {
    for (const ok of [
      [{ field: 'due', direction: 'asc' }],
      [{ field: 'due', direction: 'desc', dataType: 'date' }],
      [{ field: 'due' }],
      [{ field: 'due', nulls: 'first' }],
      [{ field: 'due', nulls: 'last' }],
    ]) {
      expect(sort(ok)).toEqual([]);
    }
  });

  it('checkSort refuses', () => {
    expect(sort([{ field: '', direction: 'asc' }]).map((issue) => issue.split(' ')[1])).toEqual(['sort[0].field']);
    expect(sort([{ field: 'a', direction: 'up' }]).map((issue) => issue.split(' ')[1])).toEqual(['sort[0].direction']);
    expect(sort([{ field: 'a', direction: 'asc', dataType: 'datetime' }])).toEqual(['unsupported sort[0].dataType']);
    expect(sort([{ field: 'a', nulls: 'top' }]).map((issue) => issue.split(' ')[1])).toEqual(['sort[0].nulls']);
    expect(sort([{ field: 'a', nulls: true }]).map((issue) => issue.split(' ')[1])).toEqual(['sort[0].nulls']);
    expect(sort({}).map((issue) => issue.split(' ')[1])).toEqual(['sort']);
    expect(sort([null]).map((issue) => issue.split(' ')[1])).toEqual(['sort[0]']);
    expect(sort([{ field: 'a' }, { field: 'b', direction: 'sideways' }]).map((issue) => issue.split(' ')[1])).toEqual([
      'sort[1].direction',
    ]);
  });

  it('checkSort does not count and lets unknown keys through', () => {
    expect(sort([{ field: 'a' }, { field: 'b' }, { field: 'c' }])).toEqual([]);
    expect(sort([{ field: 'a', future: 1 }])).toEqual([]);
  });

  it('assertSort throws FundaUsageError with issues', () => {
    expect(() => assertSort([{ field: 'a' }])).not.toThrow();
    expect(() => assertSort([{ field: 'a', direction: 'up' }])).toThrow(FundaUsageError);
  });
});
