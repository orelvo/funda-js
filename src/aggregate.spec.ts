import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFunda } from './client';
import type { Collection } from './collection';
import { FundaError, FundaUsageError } from './errors';
import { buildAggregateBody, EMPTY_STATE, type AggregateParams } from './query';
import { expectRequest } from './testing/expect-request';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_SVC_KEY } from './testing/keys';
import { and, cond } from './tree';

const c1 = cond('a', '=', 1);
const p: AggregateParams = { measures: { n: 'count' } };
const GROUPS = { status: 200, json: { groups: [{ key: null, values: { n: 0 } }] } };

describe('aggregate', () => {
  let server: FakeServer;
  let tickets: Collection;
  beforeEach(async () => {
    server = await startFakeServer();
    tickets = createFunda({ url: server.url, key: TEST_SVC_KEY }).collection('tickets');
  });
  afterEach(() => server.close());

  const sentBody = (index = 0) => JSON.parse(server.requests[index]!.bodyText) as Record<string, unknown>;
  const rejection = async (promise: Promise<unknown>): Promise<unknown> =>
    promise.then(
      () => expect.unreachable(),
      (error: unknown) => error,
    );
  const refused = async (...calls: Array<() => Promise<unknown>>): Promise<FundaUsageError[]> => {
    const errors: FundaUsageError[] = [];
    for (const call of calls) {
      const error = await rejection(call());
      expect(error).toBeInstanceOf(FundaUsageError);
      errors.push(error as FundaUsageError);
    }
    expect(server.requests).toHaveLength(0);
    return errors;
  };

  it('the spec example', async () => {
    const reply = {
      groups: [
        { key: 'open', values: { n: 3, total: 120.5 } },
        { key: null, values: { n: 1, total: null } },
      ],
    };
    server.reply({ status: 200, json: reply });
    const result = await tickets
      .where('status', '=', 'open')
      .aggregate({ group_by: 'status', measures: { n: 'count', total: { sum: 'cost' } } });
    expectRequest(server.requests[0]!, 'aggregate', TEST_SVC_KEY);
    expect(result).toEqual(reply);
  });

  it('without conditions or grouping', async () => {
    server.reply(GROUPS);
    expect(await tickets.aggregate({ measures: { n: 'count' } })).toEqual(GROUPS.json);
    expect(server.requests[0]?.bodyText).toBe('{"measures":{"n":"count"}}');
  });

  it('group_by objects pass through', async () => {
    const reply = { groups: [{ key: '2026-12-01', values: { n: 4 } }] };
    server.reply({ status: 200, json: reply });
    const result = await tickets.aggregate({
      group_by: { field: 'created', bucket: 'month', tz: 'Asia/Taipei' },
      measures: { n: 'count' },
    });
    expectRequest(server.requests[0]!, 'aggregate-bucket', TEST_SVC_KEY);
    expect(result).toEqual(reply);
  });

  it('where in params', async () => {
    server.reply(GROUPS);
    await tickets.aggregate({ where: and(c1), measures: { n: 'count' } });
    expect(sentBody().where).toEqual({ logic: 'and', filters: [c1] });
    const error = await rejection(
      tickets.aggregate({ where: and({ field: 'a', operator: 'eqq', value: 1 }), measures: { n: 'count' } }),
    );
    expect(error).toBeInstanceOf(FundaUsageError);
    expect((error as FundaUsageError).issues?.[0]?.path).toMatch(/^where\./);
    expect(server.requests).toHaveLength(1);
  });

  it('two wheres are refused', async () => {
    await refused(() => tickets.where('a', '=', 1).aggregate({ where: and(c1), measures: { n: 'count' } }));
  });

  it('measures is required, 1 to 10', async () => {
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, 'count' as const]));
    await refused(
      () => tickets.aggregate({} as never),
      () => tickets.aggregate({ measures: {} }),
      () => tickets.aggregate({ measures: [] as never }),
      () => tickets.aggregate({ measures: 'count' as never }),
      () => tickets.aggregate({ measures: many(11) }),
    );
    server.reply(GROUPS);
    await tickets.aggregate({ measures: many(10) });
    expect(Object.keys(sentBody().measures as object)).toHaveLength(10);
  });

  it('measure names are checked', async () => {
    const errors = await refused(
      ...['1n', 'a-b', '', 'x'.repeat(64)].map((name) => () => tickets.aggregate({ measures: { [name]: 'count' } })),
    );
    expect(errors[0]?.message).toContain('1n');
    expect(errors[1]?.message).toContain('a-b');
    server.reply(GROUPS);
    await tickets.aggregate({ measures: { _n: 'count', ['x'.repeat(63)]: 'count' } });
    expect(server.requests).toHaveLength(1);
  });

  it('measure values are checked for shape only', async () => {
    await refused(
      ...[{ n: 'sum' }, { n: {} }, { n: { sum: 'a', avg: 'b' } }, { n: 1 }, { n: null }, { n: ['count'] }].map(
        (measures) => () => tickets.aggregate({ measures: measures as never }),
      ),
    );
    server.reply(GROUPS);
    await tickets.aggregate({ measures: { n: { median: 'cost' } } as never });
    expect(sentBody().measures).toEqual({ n: { median: 'cost' } });
  });

  it('only the four keys are sent', async () => {
    const extras = { sort: [], limit: 5, count: true, check_types: true, anything: 1 };
    const errors = await refused(
      ...Object.entries(extras).map(([key, value]) => () => tickets.aggregate({ measures: { n: 'count' }, [key]: value } as never)),
    );
    Object.keys(extras).forEach((key, index) => expect(errors[index]?.message).toContain(key));
  });

  it('mine is refused on a direct connection', async () => {
    await refused(() => tickets.aggregate({ mine: true, measures: { n: 'count' } }));
    expect(buildAggregateBody(EMPTY_STATE, { mine: true, measures: { n: 'count' } })).toEqual({
      mine: true,
      measures: { n: 'count' },
    });
    expect(buildAggregateBody({ ...EMPTY_STATE, mine: true }, p)).toEqual({ mine: true, measures: { n: 'count' } });
    expect('mine' in buildAggregateBody(EMPTY_STATE, { mine: false, measures: { n: 'count' } })).toBe(false);
  });

  it('orderBy, limit and checkTypes are refused', async () => {
    const errors = await refused(
      () => tickets.orderBy('a').aggregate(p),
      () => tickets.limit(5).aggregate(p),
      () => tickets.checkTypes().aggregate(p),
    );
    expect(errors[0]?.message).toContain('orderBy');
    expect(errors[1]?.message).toContain('limit');
    expect(errors[2]?.message).toContain('checkTypes');
  });

  it('the chained where is still checked locally', async () => {
    await refused(() => tickets.where('a', 'eqq', 1).aggregate({ measures: { n: 'count' } }));
  });

  it('params must be a plain object', async () => {
    await refused(
      () => tickets.aggregate([] as never),
      () => tickets.aggregate(null as never),
    );
  });

  it('the parameters are made plain before they are checked: toJSON cannot bring in other keys', async () => {
    class Params {
      measures = { n: 'count' };
      constructor(private readonly becomes: unknown) {}
      toJSON(): unknown {
        return this.becomes;
      }
    }
    await refused(
      () => tickets.aggregate(new Params({ measures: { n: 'count' }, limit: 5, sort: [] }) as never),
      () => tickets.aggregate(new Params({ measures: { n: 'count' }, mine: true }) as never),
      () => tickets.aggregate(new Params({ measures: {} }) as never),
      () => tickets.aggregate(new Params(undefined) as never),
      () => tickets.aggregate({ measures: { toJSON: () => ({ 'bad-name': 'count' }) } } as never),
      () => tickets.aggregate({ measures: { n: { toJSON: () => ({ sum: 'a', avg: 'b' }) } } } as never),
      () =>
        tickets.aggregate({
          where: { logic: 'and', filters: [{ field: 'a', operator: 'eq', value: 1, toJSON: () => undefined }] },
          measures: { n: 'count' },
        } as never),
    );

    let reads = 0;
    const once = {
      get measures() {
        reads += 1;
        return reads === 1 ? { n: 'count' } : { n: 'count', limit: 'count' };
      },
    };
    server.reply(GROUPS, GROUPS);
    await tickets.aggregate(once as never);
    expect(reads).toBe(1);
    expect(sentBody(0)).toEqual({ measures: { n: 'count' } });
    await tickets.aggregate(new Params({ group_by: 'status', measures: { total: { sum: 'cost' } } }) as never);
    expect(sentBody(1)).toEqual({ group_by: 'status', measures: { total: { sum: 'cost' } } });
  });

  it('a reply without groups is bad_response', async () => {
    server.reply({ status: 200, json: { whatever: true } }, { status: 200, json: { groups: 'x' } });
    for (let i = 0; i < 2; i += 1) {
      const error = await rejection(tickets.aggregate(p));
      expect(error).toBeInstanceOf(FundaError);
      expect((error as FundaError).code).toBe('bad_response');
    }
  });

  it('unknown reply keys are kept', async () => {
    server.reply({ status: 200, json: { groups: [], future: 1 } });
    expect((await tickets.aggregate(p)).future).toBe(1);
  });

  it('server errors surface', async () => {
    server.reply(
      { status: 422, json: { code: 'too_many_groups', message: '' } },
      { status: 403, json: { code: 'forbidden', message: '' } },
    );
    expect(await rejection(tickets.aggregate(p))).toMatchObject({ code: 'too_many_groups', status: 422 });
    expect(await rejection(tickets.aggregate(p))).toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('the signal passes through', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await rejection(tickets.aggregate(p, { signal: controller.signal }))).toMatchObject({ name: 'AbortError' });
    expect(server.requests).toHaveLength(0);
  });
});
