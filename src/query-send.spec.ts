import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
