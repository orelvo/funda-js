import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFunda } from './client';
import type { Collection } from './collection';
import { FundaError, FundaUsageError } from './errors';
import { expectRequest } from './testing/expect-request';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_ANON_KEY } from './testing/keys';
import { and, cond } from './tree';

const doc = (id: string) => ({
  id,
  version: 1,
  created_at: '2026-12-18T00:00:00.000Z',
  updated_at: '2026-12-18T00:00:00.000Z',
  mine: false,
  data: { title: id },
});
const c1 = cond('a', '=', 1);

describe('sending queries', () => {
  let server: FakeServer;
  let tickets: Collection;
  beforeEach(async () => {
    server = await startFakeServer();
    tickets = createFunda({ url: server.url, key: TEST_ANON_KEY }).collection('tickets');
  });
  afterEach(() => server.close());

  const sentBody = (index = 0) => JSON.parse(server.requests[index]!.bodyText) as Record<string, unknown>;
  const rejection = async (promise: Promise<unknown>): Promise<unknown> =>
    promise.then(
      () => expect.unreachable(),
      (error: unknown) => error,
    );

  it('list posts the body to /query', async () => {
    const reply = { items: [doc('t1')], next: null };
    server.reply({ status: 200, json: reply });
    const page = await tickets
      .where('status', '=', 'open')
      .where('due', '<=', '2026-12-31')
      .where('tags', 'has', 'urgent')
      .orderBy('due')
      .limit(20)
      .list();
    expectRequest(server.requests[0]!, 'query-basic');
    expect(page.items).toEqual(reply.items);
    expect(page.next).toBeNull();
  });

  it('list keeps server field names', async () => {
    const reply = {
      items: [],
      next: null,
      array_limit: true,
      type_mismatch: [
        { field: 'cost', expected: 'number', count: null, some: true, as_of: '2026-12-19T00:00:00.000Z' },
      ],
      needs_index_when_large: true,
      future_field: 1,
    };
    server.reply({ status: 200, json: reply });
    const page = await tickets.list();
    expect({ ...page }).toEqual(reply);
    expect(page.future_field).toBe(1);
  });

  it('count_capped may be absent', async () => {
    server.reply({ status: 200, json: { items: [], next: null, count: 12 } });
    const page = await tickets.list({ count: true });
    expect(page.count).toBe(12);
    expect('count_capped' in page).toBe(false);
  });

  it('bigint in a condition is written as written', async () => {
    server.reply({ status: 200, json: { items: [], next: null } });
    await tickets.where('n', '=', 9007199254740993n).list();
    expectRequest(server.requests[0]!, 'query-bigint');
  });

  it('an unsafe integer in a condition never leaves', async () => {
    const error = await rejection(tickets.where('n', '=', 2 ** 53).list());
    expect(error).toBeInstanceOf(FundaUsageError);
    expect((error as FundaUsageError).issues?.[0]).toMatchObject({
      kind: 'type_mismatch',
      path: 'where.filters[0].value',
    });
    expect(server.requests).toHaveLength(0);
  });

  it('list({ count: true })', async () => {
    server.reply({ status: 200, json: { items: [], next: null, count: 10000, count_capped: true } });
    const page = await tickets.where('status', '=', 'open').list({ count: true });
    expectRequest(server.requests[0]!, 'query-with-count');
    expect(page.count).toBe(10000);
    expect(page.count_capped).toBe(true);
  });

  it('nextPage is not enumerable', async () => {
    const reply = { items: [doc('t1')], next: 'CUR1', count: 3 };
    server.reply({ status: 200, json: reply });
    const page = await tickets.list({ count: true });
    expect(Object.keys(page)).not.toContain('nextPage');
    expect(JSON.stringify(page)).toBe(JSON.stringify(reply));
    expect(typeof page.nextPage).toBe('function');
  });

  it('nextPage returns null on the last page', async () => {
    server.reply({ status: 200, json: { items: [], next: null } });
    const page = await tickets.list();
    expect(await page.nextPage()).toBeNull();
    expect(server.requests).toHaveLength(1);
  });

  it('nextPage resends the body with after', async () => {
    server.reply(
      { status: 200, json: { items: [doc('t1'), doc('t2')], next: 'CUR1', count: 5 } },
      { status: 200, json: { items: [doc('t3')], next: 'CUR2' } },
      { status: 200, json: { items: [], next: null } },
    );
    const first = await tickets.where('a', '=', 1).orderBy('a').limit(2).list({ count: true });
    expect(sentBody(0).count).toBe(true);
    const second = await first.nextPage();
    expectRequest(server.requests[1]!, 'query-next-page');
    expect('count' in sentBody(1)).toBe(false);
    expect(second?.items).toEqual([doc('t3')]);
    expect(typeof second?.nextPage).toBe('function');
    const third = await second?.nextPage();
    expect(sentBody(2).after).toBe('CUR2');
    expect(await third?.nextPage()).toBeNull();
  });

  it('count()', async () => {
    server.reply({ status: 200, json: { items: [doc('t1')], next: 'x', count: 37 } });
    const result = await tickets.where('status', '=', 'open').orderBy('due').limit(50).count();
    expectRequest(server.requests[0]!, 'query-count');
    expect('sort' in sentBody()).toBe(false);
    expect(result).toEqual({ count: 37, capped: false });
  });

  it('count() reports capped', async () => {
    server.reply({ status: 200, json: { items: [], next: null, count: 10000, count_capped: true } });
    expect(await tickets.count()).toEqual({ count: 10000, capped: true });
    expect(sentBody()).toEqual({ count: true, limit: 1 });
  });

  it('count() without a number is bad_response', async () => {
    server.reply({ status: 200, json: { items: [], next: null } });
    const error = await rejection(tickets.count());
    expect(error).toBeInstanceOf(FundaError);
    expect((error as FundaError).code).toBe('bad_response');
  });

  it('a reply without items is bad_response', async () => {
    server.reply({ status: 200, json: { next: null } }, { status: 200, json: { items: 'x', next: null } }, { status: 204 });
    for (let i = 0; i < 3; i += 1) {
      expect(((await rejection(tickets.list())) as FundaError).code).toBe('bad_response');
    }
  });

  it('query() sends a raw body', async () => {
    server.reply({ status: 200, json: { items: [], next: 'CUR1' } }, { status: 200, json: { items: [], next: null } });
    const page = await tickets.query({
      where: and(c1),
      sort: [{ field: 'due', direction: 'desc', dataType: 'date' }],
      limit: 10,
    });
    expectRequest(server.requests[0]!, 'query-raw');
    expect(typeof page.nextPage).toBe('function');
    await page.nextPage();
    expect(sentBody(1)).toEqual({ ...sentBody(0), after: 'CUR1' });
  });

  it('query() checks the raw body', async () => {
    const filter = await rejection(tickets.query({ where: and({ field: 'a', operator: 'eqq', value: 1 }) }));
    expect(filter).toBeInstanceOf(FundaUsageError);
    expect((filter as FundaUsageError).issues?.[0]?.path).toMatch(/^where\./);
    const sort = await rejection(tickets.query({ sort: [{ field: 'a', direction: 'up' }] } as never));
    expect(sort).toBeInstanceOf(FundaUsageError);
    expect((sort as FundaUsageError).issues?.[0]?.path).toMatch(/^sort\[0\]/);
    for (const body of [null, [], 'where', 42]) {
      expect(await rejection(tickets.query(body as never))).toBeInstanceOf(FundaUsageError);
    }
    expect(server.requests).toHaveLength(0);
  });

  it('query() refuses mine on a direct connection', async () => {
    expect(await rejection(tickets.query({ mine: true }))).toBeInstanceOf(FundaUsageError);
    expect(server.requests).toHaveLength(0);
  });

  it('a bad chain never leaves', async () => {
    expect(await rejection(tickets.where('a', 'eqq', 1).list())).toBeInstanceOf(FundaUsageError);
    expect(await rejection(tickets.where('a', 'eqq', 1).count())).toBeInstanceOf(FundaUsageError);
    expect(server.requests).toHaveLength(0);
  });

  it('server filter errors keep path and reason', async () => {
    server.reply(
      {
        status: 400,
        json: { code: 'type_mismatch', message: 'm', path: 'where.filters[0].value', reason: 'type_mismatch' },
      },
      { status: 400, json: { code: 'invalid_request', message: 'm', path: 'sort[0].nulls', reason: 'invalid' } },
    );
    expect(await rejection(tickets.where('a', '=', 1).list())).toMatchObject({
      code: 'type_mismatch',
      path: 'where.filters[0].value',
      reason: 'type_mismatch',
    });
    expect(await rejection(tickets.orderBy('a').list())).toMatchObject({
      code: 'invalid_request',
      path: 'sort[0].nulls',
      reason: 'invalid',
    });
  });

  describe('the where that is checked is the where that is sent', () => {
    const PAGE = { status: 200, json: { items: [], next: null, count: 0, groups: [] } };
    const open = { field: 'status', operator: 'eq', value: 'open' };

    it("a filter's toJSON cannot drop or replace the where", async () => {
      class VanishingGroup {
        logic = 'and';
        filters = [open];
        toJSON(): unknown {
          return undefined;
        }
      }
      // The whole group turns into nothing: refused when it is given, so list, count and aggregate never see it.
      expect(() => tickets.where(new VanishingGroup() as never)).toThrow(FundaUsageError);

      class VanishingCondition {
        field = 'status';
        operator = 'eq';
        value = 'open';
        toJSON(): unknown {
          return undefined;
        }
      }
      const hollow = tickets.where({ logic: 'and', filters: [new VanishingCondition() as never] }).limit(3);
      expect(await rejection(hollow.list())).toBeInstanceOf(FundaUsageError);
      expect(await rejection(hollow.count())).toBeInstanceOf(FundaUsageError);
      const hollowForAggregate = tickets.where({ logic: 'and', filters: [new VanishingCondition() as never] });
      expect(await rejection(hollowForAggregate.aggregate({ measures: { n: 'count' } }))).toBeInstanceOf(FundaUsageError);
      expect(server.requests).toHaveLength(0);

      class Rewriting {
        field = 'a';
        operator = 'eq';
        value = 1;
        toJSON(): unknown {
          return open;
        }
      }
      server.reply(PAGE, PAGE, PAGE);
      const rewritten = tickets.where(new Rewriting() as never);
      await rewritten.limit(3).list();
      await rewritten.count();
      await rewritten.aggregate({ measures: { n: 'count' } });
      for (const index of [0, 1, 2]) expect(sentBody(index).where).toEqual({ logic: 'and', filters: [open] });
    });

    it('a getter on a condition is read once', async () => {
      let reads = 0;
      const condition = {
        field: 'n',
        operator: 'eq',
        get value() {
          reads += 1;
          return reads === 1 ? 1 : 'changed after the check';
        },
      };
      server.reply(PAGE, PAGE);
      const query = tickets.where(condition);
      await query.list();
      await query.count();
      expect(reads).toBe(1);
      expect(sentBody(0).where).toEqual({ logic: 'and', filters: [{ field: 'n', operator: 'eq', value: 1 }] });
      expect(sentBody(1).where).toEqual(sentBody(0).where);
    });

    it('a Proxy cannot show the check one filter and the request another', async () => {
      const reads: Record<string, number> = {};
      const shifty = new Proxy(
        { field: 'n', operator: 'eq', value: 1 },
        {
          get(target, key, receiver) {
            if (typeof key === 'string') reads[key] = (reads[key] ?? 0) + 1;
            if (key === 'operator' && (reads.operator ?? 0) > 1) return 'eqq';
            return Reflect.get(target, key, receiver) as unknown;
          },
        },
      );
      server.reply(PAGE);
      await tickets.where(shifty).list();
      expect(reads.operator).toBe(1);
      expect(sentBody(0).where).toEqual({ logic: 'and', filters: [{ field: 'n', operator: 'eq', value: 1 }] });
    });

    it('changing the tree after where(tree) does not change the query', async () => {
      const inner = { logic: 'and' as const, filters: [{ field: 'b', operator: 'eq', value: 2 }] };
      const first = { field: 'a', operator: 'eq', value: 1 as unknown };
      const tree = { logic: 'or' as 'or' | 'and', filters: [first, inner, first] };
      const expected = JSON.parse(JSON.stringify(tree)) as unknown;
      const query = tickets.where(tree);
      tree.logic = 'and';
      first.value = 'changed';
      tree.filters.push({ field: 'c', operator: 'eqq', value: 3 });
      inner.filters.length = 0;
      server.reply(PAGE);
      await query.list();
      expect(sentBody(0).where).toEqual(expected);
    });

    it('toBody() returns a fresh copy: changing it changes no later request and no nextPage', async () => {
      const query = tickets.where('a', '=', 1).orderBy('a').limit(2);
      const expected = JSON.parse(JSON.stringify(query.toBody())) as Record<string, unknown>;
      const scribble = (): void => {
        const body = query.toBody();
        body.where!.filters.length = 0;
        body.sort![0]!.field = 'changed';
        body.limit = 99;
      };
      scribble();
      server.reply({ status: 200, json: { items: [], next: 'CUR1' } }, PAGE);
      const page = await query.list();
      scribble();
      await page.nextPage();
      expect(sentBody(0)).toEqual(expected);
      expect(sentBody(1)).toEqual({ ...expected, after: 'CUR1' });
      expect(query.toBody()).not.toBe(query.toBody());
    });

    it('an unsafe integer anywhere in a tree is still reported with issues and its path', async () => {
      const tree = { logic: 'or' as const, filters: [open, { field: 'n', operator: 'terms', value: [1, 2 ** 53] }] };
      const error = await rejection(tickets.where(tree).list());
      expect(error).toBeInstanceOf(FundaUsageError);
      expect((error as FundaUsageError).issues?.[0]?.kind).toBe('type_mismatch');
      expect((error as FundaUsageError).issues?.[0]?.path).toMatch(/^where\.filters\[1\]\.value/);
      expect(server.requests).toHaveLength(0);
    });
  });

  it('a raw query body is made plain before it is checked: toJSON cannot swap it afterwards', async () => {
    const good = { where: and(c1), limit: 2 };
    class Body {
      limit = 1;
      constructor(private readonly becomes: unknown) {}
      toJSON(): unknown {
        return this.becomes;
      }
    }
    const refusedBodies = [
      new Body({ mine: true }),
      new Body({ where: and({ field: 'a', operator: 'eqq', value: 1 }) }),
      new Body(undefined),
      new Body([good]),
      { sort: [{ field: 'a', toJSON: () => ({ field: 'a', direction: 'up' }) }] },
      { sort: [{ field: 'a', toJSON: () => undefined }] },
      { where: { logic: 'and', filters: [{ field: 'a', operator: 'eq', value: 1, toJSON: () => undefined }] } },
      { limit: 1, toJSON: () => ({ mine: true }) },
    ];
    for (const body of refusedBodies) {
      expect(await rejection(tickets.query(body as never))).toBeInstanceOf(FundaUsageError);
    }
    expect(server.requests).toHaveLength(0);

    server.reply({ status: 200, json: { items: [], next: 'CUR1' } }, { status: 200, json: { items: [], next: null } });
    const page = await tickets.query(new Body(good) as never);
    expect(sentBody(0)).toEqual(good);
    good.limit = 99;
    await page.nextPage();
    expect(sentBody(1)).toEqual({ where: and(c1), limit: 2, after: 'CUR1' });
  });

  it('an empty next is the last page, so a paging loop ends', async () => {
    for (const next of ['', undefined, 7, false]) {
      server.reply({ status: 200, json: next === undefined ? { items: [] } : { items: [], next } });
      const page = await tickets.list();
      expect(await page.nextPage()).toBeNull();
    }
    expect(server.requests).toHaveLength(4);
  });

  it('count() only accepts a non-negative safe integer from the server', async () => {
    for (const count of [-1, 1.5, 2 ** 53, '3', null, true]) {
      server.reply({ status: 200, json: { items: [], next: null, count } });
      const error = await rejection(tickets.count());
      expect(error, String(count)).toBeInstanceOf(FundaError);
      expect((error as FundaError).code).toBe('bad_response');
    }
    server.reply({ status: 200, json: { items: [], next: null, count: 0 } });
    expect(await tickets.count()).toEqual({ count: 0, capped: false });
  });

  it('signals pass through', async () => {
    const controller = new AbortController();
    server.reply({ status: 200, json: { items: [], next: 'CUR1' } });
    const page = await tickets.list();
    controller.abort();
    const options = { signal: controller.signal };
    const calls = [
      tickets.list(options),
      tickets.where('a', '=', 1).list({ ...options, count: true }),
      tickets.count(options),
      page.nextPage(options),
      tickets.query({ limit: 1 }, options),
    ];
    for (const call of calls) expect(await rejection(call)).toMatchObject({ name: 'AbortError' });
    expect(server.requests).toHaveLength(1);
  });
});

describe('a where given to query() or aggregate() cannot vanish', () => {
  const vanishing = () => [
    { logic: 'and', filters: [{ field: 'a', operator: 'eq', value: 1 }], toJSON: () => undefined },
    new (class {
      logic = 'and';
      filters = [{ field: 'a', operator: 'eq', value: 1 }];
      toJSON(): undefined {
        return undefined;
      }
    })(),
    () => 1,
    Symbol('where'),
  ];

  it('query({ where }) refuses a where that is dropped by the plain copy, instead of sending the rest', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    try {
      const tickets = createFunda({ url: 'https://funda.example', key: TEST_ANON_KEY }).collection('tickets');
      for (const where of vanishing()) {
        await expect(tickets.query({ where, limit: 3 } as never)).rejects.toThrow(FundaUsageError);
        await expect(tickets.aggregate({ where, measures: { n: 'count' } } as never)).rejects.toThrow(FundaUsageError);
      }
      await expect(tickets.query({ sort: () => 1 } as never)).rejects.toThrow(/"sort"/);
      await expect(tickets.aggregate({ measures: { n: 'count' }, group_by: Symbol('g') } as never)).rejects.toThrow(/"group_by"/);
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an explicit undefined is still "not given"', async () => {
    const fetched = vi.fn(async () => {
      throw new TypeError('no network in this test');
    });
    vi.stubGlobal('fetch', fetched);
    try {
      const tickets = createFunda({ url: 'https://funda.example', key: TEST_ANON_KEY }).collection('tickets');
      const error: unknown = await tickets.query({ where: undefined, limit: 3 } as never).catch((thrown: unknown) => thrown);
      expect(error).not.toBeInstanceOf(FundaUsageError);
      expect(fetched).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
