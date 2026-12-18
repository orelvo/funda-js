import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFilter } from './check';
import { createFunda, type Funda } from './client';
import type { Collection } from './collection';
import { FundaUsageError } from './errors';
import { serialize, toPlain } from './serialize';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_SVC_KEY } from './testing/keys';

const DEPTH = 20_000;
const open = { field: 'status', operator: 'eq', value: 'open' };

function deepGroup(): Record<string, unknown> {
  let group: Record<string, unknown> = { logic: 'and', filters: [open] };
  for (let level = 0; level < DEPTH; level += 1) group = { logic: 'and', filters: [group] };
  return group;
}

function deepDocument(): Record<string, unknown> {
  let doc: Record<string, unknown> = { leaf: true };
  for (let level = 0; level < DEPTH; level += 1) doc = { child: doc };
  return doc;
}

describe('cyclic and very deep input is refused with a FundaUsageError, never a RangeError', () => {
  let server: FakeServer;
  let funda: Funda;
  let tickets: Collection;
  beforeEach(async () => {
    server = await startFakeServer();
    funda = createFunda({ url: server.url, key: TEST_SVC_KEY });
    tickets = funda.collection('tickets');
  });
  afterEach(() => server.close());

  const usageError = async (call: () => unknown): Promise<FundaUsageError> => {
    let error: unknown;
    try {
      await call();
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(FundaUsageError);
    expect(error).not.toBeInstanceOf(RangeError);
    return error as FundaUsageError;
  };

  it('a cyclic where', async () => {
    const group: Record<string, unknown> = { logic: 'and', filters: [open] };
    (group.filters as unknown[]).push(group);
    expect((await usageError(() => tickets.where(group as never))).message).toContain('Circular reference');
    expect((await usageError(() => tickets.query({ where: group } as never))).message).toContain('Circular reference');
  });

  it('a cyclic where in aggregate parameters', async () => {
    const group: Record<string, unknown> = { logic: 'or', filters: [open] };
    (group.filters as unknown[]).push({ logic: 'and', filters: [group] });
    const error = await usageError(() => tickets.aggregate({ where: group, measures: { n: 'count' } } as never));
    expect(error.message).toContain('Circular reference');
  });

  it('an elemmatch that contains itself', async () => {
    const inner: Record<string, unknown> = { logic: 'and', filters: [] };
    const elemmatch = { field: 'lines', dataType: 'array', elementType: 'object', operator: 'elemmatch', filters: inner };
    (inner.filters as unknown[]).push(elemmatch);
    expect((await usageError(() => tickets.where(elemmatch as never))).message).toContain('Circular reference');
    const asCondition = await usageError(() => tickets.remove('t1', { if: elemmatch as never }));
    expect(asCondition.message).toContain('Circular reference');
    expect((await usageError(() => funda.batch().remove('items', 'A', { if: elemmatch as never }))).message).toContain(
      'Circular reference',
    );
  });

  it(`a where nested ${DEPTH} levels deep`, async () => {
    const deep = deepGroup();
    expect((await usageError(() => tickets.where(deep as never).list())).message).toContain('nested too deeply');
    expect((await usageError(() => tickets.query({ where: deep } as never))).message).toContain('nested too deeply');
    expect((await usageError(() => tickets.aggregate({ where: deep, measures: { n: 'count' } } as never))).message).toContain(
      'nested too deeply',
    );
    expect((await usageError(() => tickets.remove('t1', { if: deep as never }))).message).toContain('nested too deeply');
  });

  it(`a document nested ${DEPTH} levels deep on put`, async () => {
    const deep = deepDocument();
    expect((await usageError(() => tickets.put('t1', deep))).message).toContain('nested too deeply');
    expect((await usageError(() => tickets.add(deep))).message).toContain('nested too deeply');
    expect((await usageError(() => tickets.update('t1', { set: { a: deep } }))).message).toContain('nested too deeply');
    expect((await usageError(() => funda.batch().add('orders', deep))).message).toContain('nested too deeply');
  });

  it('the three recursive steps each refuse on their own', async () => {
    expect((await usageError(() => toPlain(deepDocument()))).message).toContain('nested too deeply');
    expect((await usageError(() => serialize(deepDocument()))).message).toContain('nested too deeply');
    expect((await usageError(() => checkFilter(deepGroup(), 'where'))).message).toContain('nested too deeply');
  });

  it('a RangeError that is not about depth is not relabelled', () => {
    const thrower = {
      toJSON(): never {
        throw new RangeError('Invalid array length');
      },
    };
    expect(() => toPlain({ a: thrower })).toThrow(RangeError);
  });

  afterEach(() => expect(server.requests).toHaveLength(0));
});
