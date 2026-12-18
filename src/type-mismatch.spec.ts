import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFunda } from './client';
import { expectRequest } from './testing/expect-request';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_SVC_KEY } from './testing/keys';
import { leaks } from './testing/leaks';

describe('checkTypes and the type mismatch warning', () => {
  let server: FakeServer;
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    server = await startFakeServer();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  const connect = (warnTypeMismatch?: boolean) =>
    createFunda(
      warnTypeMismatch === undefined
        ? { url: server.url, key: TEST_SVC_KEY }
        : { url: server.url, key: TEST_SVC_KEY, warnTypeMismatch },
    );
  const page = (type_mismatch?: unknown, next: string | null = null) => ({
    status: 200,
    json: type_mismatch === undefined ? { items: [], next } : { items: [], next, type_mismatch },
  });
  const sentBody = (index = 0) => JSON.parse(server.requests[index]!.bodyText) as Record<string, unknown>;

  it('checkTypes adds check_types', async () => {
    server.reply(page());
    await connect().collection('tickets').where('cost', '>', 3).checkTypes().list();
    expectRequest(server.requests[0]!, 'query-check-types', TEST_SVC_KEY);
  });

  it('nextPage drops check_types', async () => {
    server.reply(page(undefined, 'CUR1'), page());
    const first = await connect().collection('tickets').where('cost', '>', 3).checkTypes().list();
    await first.nextPage();
    expect(sentBody(1).after).toBe('CUR1');
    expect('check_types' in sentBody(1)).toBe(false);
  });

  it('check_types is not sent by default', async () => {
    server.reply(page(), page());
    const tickets = connect().collection('tickets');
    await tickets.where('cost', '>', 3).list();
    expect('check_types' in sentBody(0)).toBe(false);
    // count() never asks for it either, even on a query that has checkTypes().
    await tickets.where('cost', '>', 3).checkTypes().count().catch(() => {});
    expect('check_types' in sentBody(1)).toBe(false);
  });

  it('silent by default', async () => {
    const mismatch = [{ field: 'cost', expected: 'number', count: 3 }];
    server.reply(page(mismatch));
    const result = await connect().collection('tickets').where('cost', '>', 3).list();
    expect(warn).not.toHaveBeenCalled();
    expect(result.type_mismatch).toEqual(mismatch);
  });

  it('warns once per field when asked', async () => {
    const cost = { field: 'cost', expected: 'number', count: 3 };
    server.reply(page([cost]), page([cost]), page([cost, { field: 'due', expected: 'datetime', count: 1 }]));
    const tickets = connect(true).collection('tickets');
    for (let i = 0; i < 3; i += 1) await tickets.where('cost', '>', 3).list();
    expect(warn).toHaveBeenCalledTimes(2);
    const texts = warn.mock.calls.map((args) => args.map(String).join(' '));
    expect(texts[0]).toContain('tickets');
    expect(texts[0]).toContain('cost');
    expect(texts[1]).toContain('due');
    for (const text of texts) expect(leaks(text, TEST_SVC_KEY)).toBe(false);
  });

  it('the same field in another collection warns again', async () => {
    const cost = [{ field: 'cost', expected: 'number', count: 3 }];
    server.reply(page(cost), page(cost), page(cost));
    const funda = connect(true);
    await funda.collection('tickets').list();
    await funda.collection('orders').list();
    await funda.collection('tickets').query({ limit: 1 });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('nextPage and query() warn too, count() does not', async () => {
    const mismatch = (field: string) => [{ field, expected: 'number', count: 1 }];
    server.reply(page(undefined, 'CUR1'), page(mismatch('a')), page(mismatch('b')));
    const tickets = connect(true).collection('tickets');
    await (await tickets.list()).nextPage();
    await tickets.query({ limit: 1 });
    expect(warn).toHaveBeenCalledTimes(2);
    server.reply({ status: 200, json: { items: [], next: null, count: 1, type_mismatch: mismatch('c') } });
    await tickets.count();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('a field name from the server cannot forge a log line', async () => {
    const forged = 'cost\nfunda-js: something that looks like its own log line\u001b[2K';
    server.reply(page([{ field: forged, expected: 'number', count: 1 }, { field: 'x'.repeat(5000), expected: 'number' }]));
    await connect(true).collection('tickets').list();
    expect(warn).toHaveBeenCalledTimes(2);
    const [first, second] = warn.mock.calls.map((args) => args.map(String).join(' '));
    expect(first).not.toMatch(/[\n\r\u001b]/);
    expect(first).toContain('cost\\nfunda-js');
    expect(second!.length).toBeLessThan(600);
  });

  it('stops warning after 1000 distinct fields instead of growing without bound', async () => {
    const fields = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => ({ field: `f${from + i}`, expected: 'number', count: 1 }));
    server.reply(page(fields(0, 600)), page(fields(600, 1500)), page(fields(0, 1500)));
    const tickets = connect(true).collection('tickets');
    await tickets.list();
    expect(warn).toHaveBeenCalledTimes(600);
    await tickets.list();
    expect(warn).toHaveBeenCalledTimes(1000);
    await tickets.list();
    expect(warn).toHaveBeenCalledTimes(1000);
  });

  it('malformed type_mismatch is ignored', async () => {
    const tickets = connect(true).collection('tickets');
    for (const malformed of ['x', [{}], [null], { field: 'cost' }, [{ field: 7 }]]) {
      server.reply(page(malformed));
      await tickets.list();
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('every element shape is returned as sent', async () => {
    const mismatch = [
      { field: 'a', expected: 'number', count: 3, sample_ids: ['x', 'y'] },
      { field: 'b', expected: 'number', count: 100, capped: true },
      { field: 'c', expected: 'datetime', count: null, some: true, as_of: '2026-12-19T00:00:00.000Z' },
      { field: 'd', expected: 'number', checked: false },
    ];
    server.reply(page(mismatch));
    const result = await connect(true).collection('tickets').where('a', '>', 1).checkTypes().list();
    expect(result.type_mismatch).toEqual(mismatch);
    expect(JSON.stringify(result.type_mismatch)).toBe(JSON.stringify(mismatch));
    expect(warn).toHaveBeenCalledTimes(4);
  });
});
