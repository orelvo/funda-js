import { describe, expect, it } from 'vitest';
import { assertFilter, checkFilter, ISSUE_CAP } from './check';
import { FundaUsageError } from './errors';

const COUNT = 100_000;
const group = (filters: unknown[]) => ({ logic: 'and', filters });
const manyBadValues = group([{ field: 'a', operator: 'terms', value: Array.from({ length: COUNT }, () => null) }]);
const manyBadOperators = group(Array.from({ length: COUNT }, () => ({ field: 'a', operator: 'eqq', value: 1 })));

describe('checking a very large bad filter', () => {
  it('finds every issue once, in time that grows with the filter and not with its square', () => {
    const started = Date.now();
    expect(checkFilter(manyBadValues, 'where')).toHaveLength(COUNT);
    const operators = checkFilter(manyBadOperators, 'where');
    expect(operators).toHaveLength(COUNT);
    expect(new Set(operators.map((issue) => issue.path)).size).toBe(COUNT);
    // Coarse on purpose: the quadratic version needed far more than ten times this.
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('keeps a fixed number of issues on the error and says how many more there were', () => {
    for (const filter of [manyBadValues, manyBadOperators]) {
      try {
        assertFilter(filter, 'where');
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(FundaUsageError);
        expect((error as FundaUsageError).issues).toHaveLength(ISSUE_CAP);
        expect((error as FundaUsageError).message).toContain(`${COUNT - ISSUE_CAP} more`);
      }
    }
  });

  it('a short list of issues is kept whole and the message does not mention more', () => {
    try {
      assertFilter(group([{ field: 'a', operator: 'eqq', value: 1 }]), 'where');
      expect.unreachable();
    } catch (error) {
      expect((error as FundaUsageError).issues).toHaveLength(1);
      expect((error as FundaUsageError).message).not.toContain('more');
    }
  });
});
