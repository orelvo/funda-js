// The key may appear in the apikey header and nowhere else. Same rule as Funda's own keyleaktest:
// no output may contain any 16 consecutive characters of the key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFunda, type Funda } from './client';
import type { Collection } from './collection';
import { FundaError, FundaUsageError } from './errors';
import { type FakeReply, type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_SVC_KEY } from './testing/keys';
import { leaks } from './testing/leaks';

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

/** Everything an error can carry text in. */
function errorTexts(error: unknown, seen = new Set<unknown>()): string[] {
  if (typeof error !== 'object' || error === null || seen.has(error)) return [String(error)];
  seen.add(error);
  const { message, stack, cause, body } = error as { message?: unknown; stack?: unknown; cause?: unknown; body?: unknown };
  return [
    String(message),
    String(error),
    String(stack),
    JSON.stringify(body) ?? '',
    JSON.stringify(error, Object.getOwnPropertyNames(error)) ?? '',
    ...(cause === undefined ? [] : errorTexts(cause, seen)),
  ];
}

function scanError(error: unknown, key: string): void {
  for (const text of errorTexts(error)) expect(leaks(text, key), `leaked in: ${text.slice(0, 80)}`).toBe(false);
}

/** Runs the call and returns what it threw or rejected with. */
async function thrownBy(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

describe('the key never leaks', () => {
  let server: FakeServer;
  let funda: Funda;
  let tickets: Collection;
  let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

  beforeEach(async () => {
    consoleSpies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    server = await startFakeServer();
    funda = createFunda({ url: server.url, key: TEST_SVC_KEY });
    tickets = funda.collection('tickets');
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    // Holds for every test in this file: without warnTypeMismatch the client writes nothing to the console.
    for (const spy of consoleSpies) {
      for (const args of spy.mock.calls) for (const arg of args) expect(leaks(String(arg), TEST_SVC_KEY)).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    }
    vi.restoreAllMocks();
  });

  const everyCall = (): Array<() => Promise<unknown>> => [
    () => tickets.get('t1'),
    () => tickets.add({ title: 'x' }),
    () => tickets.put('t1', { title: 'x' }),
    () => tickets.put('t1', { title: 'x' }, { ifVersion: 3 }),
    () => tickets.put('t1', { title: 'x' }, { if: { field: 'status', operator: 'eq', value: 'open' } }),
    () => tickets.put('t1', { title: 'x' }, { ifAbsent: true }),
    () => tickets.update('t1', { set: { a: 1 } }, { ifVersion: 3 }),
    () => tickets.remove('t1', { ifVersion: 3 }),
    () => tickets.where('status', '=', 'open').orderBy('due').limit(5).list(),
    () => tickets.where('status', '=', 'open').list({ count: true }),
    () => tickets.where('status', '=', 'open').count(),
    () => tickets.query({ where: { logic: 'and', filters: [{ field: 'a', operator: 'eq', value: 1 }] }, limit: 1 }),
    () => tickets.where('status', '=', 'open').aggregate({ group_by: 'assignee', measures: { n: 'count' } }),
    () =>
      funda
        .batch()
        .add('orders', { item: 'A12' })
        .put('items', 'A12', { stock: 5 }, { ifVersion: 2 })
        .update('items', 'A13', { inc: { stock: -1 } }, { if: { field: 'stock', operator: 'gte', value: 1 } })
        .remove('orders', 'o1')
        .commit(),
  ];
  /** A reply every call above accepts as a success. */
  const OK = { status: 200, json: { items: [], next: null, count: 0, groups: [], ok: true, results: [] } };

  it('the scanner finds a 16-character window', () => {
    expect(leaks('prefix ' + TEST_SVC_KEY.slice(20, 36) + ' suffix', TEST_SVC_KEY)).toBe(true);
    expect(leaks('prefix ' + TEST_SVC_KEY.slice(20, 35) + ' suffix', TEST_SVC_KEY)).toBe(false);
    scanError(new Error('nothing to see'), TEST_SVC_KEY);
    expect(() => scanError(new Error('x', { cause: new Error(TEST_SVC_KEY) }), TEST_SVC_KEY)).toThrow();
    expect(() => scanError(Object.assign(new Error('x'), { body: { k: TEST_SVC_KEY } }), TEST_SVC_KEY)).toThrow();
    expect(() => scanError(Object.assign(new Error('x'), { extra: TEST_SVC_KEY }), TEST_SVC_KEY)).toThrow();
  });

  it('usage errors do not carry the key', async () => {
    vi.stubGlobal('document', {});
    const inBrowser = await thrownBy(() => createFunda({ url: server.url, key: TEST_SVC_KEY }));
    vi.unstubAllGlobals();
    expect(inBrowser).toBeInstanceOf(FundaUsageError);
    scanError(inBrowser, TEST_SVC_KEY);

    const calls = [
      () => tickets.get('query'),
      () => tickets.get('..'),
      () => tickets.add({ if: 1 } as never),
      () => tickets.put('t1', { n: 2 ** 53 }),
      () => tickets.put('t1', { title: 'x' }, { ifVersion: 0 }),
    ];
    for (const call of calls) {
      const error = await thrownBy(call);
      expect(error).toBeInstanceOf(FundaUsageError);
      scanError(error, TEST_SVC_KEY);
    }
    expect(server.requests).toHaveLength(0);
  });

  it('malformed keys do not leak', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const half = TEST_SVC_KEY.length / 2;
    const malformed = [
      TEST_SVC_KEY + '\n' + 'x',
      TEST_SVC_KEY.slice(0, half) + '\u0000' + TEST_SVC_KEY.slice(half),
      TEST_SVC_KEY.slice(0, half) + ' ' + TEST_SVC_KEY.slice(half),
      TEST_SVC_KEY.slice(0, half) + '鑰' + TEST_SVC_KEY.slice(half),
    ];
    for (const key of malformed) {
      const error = await thrownBy(() => createFunda({ url: server.url, key }));
      expect(error).toBeInstanceOf(FundaUsageError);
      scanError(error, TEST_SVC_KEY);
      scanError(error, key);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a fetch error that quotes the key does not leak', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.reject(
        Object.assign(new TypeError('bad header value "' + TEST_SVC_KEY + '"'), { cause: new Error(TEST_SVC_KEY) }),
      ),
    );
    for (const call of everyCall()) {
      const error = await thrownBy(call);
      expect(error).toBeInstanceOf(FundaError);
      expect((error as FundaError).code).toBe('network');
      expect((error as FundaError).cause).toBeUndefined();
      scanError(error, TEST_SVC_KEY);
    }
  });

  it('server and transport errors do not carry the key', async () => {
    const aborted = new AbortController();
    aborted.abort();
    const cases: Array<{ reply?: Parameters<FakeServer['reply']>[0]; signal?: AbortSignal; code?: string }> = [
      { reply: { status: 404, json: { code: 'not_found', message: 'no such document' } }, code: 'not_found' },
      { reply: { status: 429, headers: { 'retry-after': '7' }, json: { code: 'scan_busy', message: '' } }, code: 'scan_busy' },
      {
        reply: {
          status: 422,
          json: { code: 'invalid', message: 'm', fields: [{ path: 'title', code: 'wrong_type', message: 'm' }] },
        },
        code: 'invalid',
      },
      { reply: { status: 501, json: { code: 'not_implemented', message: 'm' } }, code: 'not_implemented' },
      { reply: { status: 200, headers: { 'content-type': 'text/html' }, text: '<html>login</html>' }, code: 'bad_response' },
      { reply: { status: 500, text: 'Internal Server Error' }, code: 'bad_response' },
      { reply: { status: 200, json: { a: 1 }, dropBody: true }, code: 'network' },
      { reply: { hang: true }, signal: AbortSignal.timeout(20) },
      { signal: aborted.signal },
    ];
    for (const { reply, signal, code } of cases) {
      if (reply) server.reply(reply);
      const error = await thrownBy(() => tickets.put('t1', { title: 'x' }, { ifVersion: 3, signal }));
      if (code === undefined) expect(error).not.toBeInstanceOf(FundaError);
      else expect((error as FundaError).code).toBe(code);
      scanError(error, TEST_SVC_KEY);
    }

    await server.close();
    const unreachable = await thrownBy(() => tickets.get('t1'));
    expect((unreachable as FundaError).code).toBe('network');
    scanError(unreachable, TEST_SVC_KEY);
  });

  it('the key is only ever in the apikey header', async () => {
    const calls = everyCall();
    for (const call of calls) {
      server.reply(OK);
      await call();
    }
    expect(server.requests).toHaveLength(calls.length);
    for (const request of server.requests) {
      expect(request.headers.apikey).toBe(TEST_SVC_KEY);
      expect(leaks(request.path, TEST_SVC_KEY)).toBe(false);
      expect(leaks(request.bodyText, TEST_SVC_KEY)).toBe(false);
      for (const [name, value] of Object.entries(request.headers)) {
        if (name !== 'apikey') expect(leaks(value, TEST_SVC_KEY), `header ${name}`).toBe(false);
      }
    }
  });

  it('a redirect does not carry the key to a second host', async () => {
    const other = await startFakeServer();
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        for (const call of everyCall()) {
          server.reply({ status, headers: { location: other.url + '/docs/v1/tickets/t1' } });
          other.reply({ status: 200, json: {} });
          const error = await thrownBy(call);
          expect((error as FundaError).code).toBe('network');
          scanError(error, TEST_SVC_KEY);
        }
      }
      expect(other.requests).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('nextPage keeps the key to the apikey header, also when it fails or is redirected', async () => {
    const firstPage = async () => {
      server.reply({ status: 200, json: { items: [], next: 'CUR1' } });
      return tickets.where('status', '=', 'open').list();
    };
    const first = await firstPage();
    server.reply({ status: 200, json: { items: [], next: null } });
    await first.nextPage();
    expect(server.requests).toHaveLength(2);
    for (const request of server.requests) {
      expect(request.headers.apikey).toBe(TEST_SVC_KEY);
      expect(leaks(request.path + request.bodyText, TEST_SVC_KEY)).toBe(false);
    }

    const other = await startFakeServer();
    try {
      const failures: FakeReply[] = [
        { status: 400, json: { code: 'invalid_request', message: 'm', path: 'where.filters[0]', reason: 'invalid' } },
        { status: 200, headers: { 'content-type': 'text/html' }, text: '<html>login</html>' },
        { status: 307, headers: { location: other.url + '/docs/v1/tickets/query' } },
      ];
      for (const failure of failures) {
        const page = await firstPage();
        server.reply(failure);
        other.reply(OK);
        const error = await thrownBy(() => page.nextPage());
        expect(error).toBeInstanceOf(FundaError);
        scanError(error, TEST_SVC_KEY);
      }
      expect(other.requests).toHaveLength(0);
    } finally {
      await other.close();
    }

    const page = await firstPage();
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('bad header value "' + TEST_SVC_KEY + '"')));
    const error = await thrownBy(() => page.nextPage());
    expect((error as FundaError).code).toBe('network');
    scanError(error, TEST_SVC_KEY);
  });

  it('batch failures do not carry the key', async () => {
    const replies: FakeReply[] = [
      { status: 409, json: { ok: false, failed: { index: 0, code: 'version_conflict', message: 'version is 5' } } },
      {
        status: 422,
        json: {
          ok: false,
          failed: { index: 1, code: 'invalid', message: 'm', fields: [{ index: 1, path: 'qty', code: 'wrong_type', message: 'm' }] },
        },
      },
      { status: 200, json: { ok: false, failed: { index: 0, code: 'forbidden', message: '' } } },
      { status: 200, json: { ok: true } },
      { status: 403, json: { code: 'forbidden', message: '' } },
    ];
    for (const reply of replies) {
      server.reply(reply);
      const error = await thrownBy(() => funda.batch().add('orders', { a: 1 }).put('items', 'A12', { b: 2 }).commit());
      expect(error).toBeInstanceOf(FundaError);
      scanError(error, TEST_SVC_KEY);
    }
    const local = [
      () => funda.batch().add('..', {}),
      () => funda.batch().add('orders', { if_version: 1 }),
      () => funda.batch().update('items', 'A', { set: { a: 1 }, op: 'delete' } as never),
      () => funda.batch().remove('items', 'A', { if: { field: 'a', operator: 'eqq', value: 1 } }).commit(),
      () => funda.batch().commit(),
    ];
    for (const call of local) {
      const error = await thrownBy(call);
      expect(error).toBeInstanceOf(FundaUsageError);
      scanError(error, TEST_SVC_KEY);
    }
    expect(server.requests).toHaveLength(replies.length);
  });

  it('a key pasted where a name belongs is not echoed back whole by a local error', async () => {
    // Local messages name the offending option, key or operator. If that "name" is a key that was
    // pasted into the wrong place, only its first characters are shown, never 16 in a row.
    const KEY = TEST_SVC_KEY;
    const open = { field: 'status', operator: 'eq', value: 'open' };
    const positions: Record<string, () => unknown> = {
      'write option name': () => tickets.put('t1', { a: 1 }, { [KEY]: 1 } as never),
      'update key': () => tickets.update('t1', { set: { a: 1 }, [KEY]: 1 } as never),
      'update path under a reserved name': () => tickets.update('t1', { set: { [`if.${KEY}`]: 1 } }),
      'unset path under a reserved name': () => tickets.update('t1', { unset: [`if_version.${KEY}`] }),
      'batch option name': () => funda.batch().remove('items', 'A', { [KEY]: 1 } as never),
      'batch update key': () => funda.batch().update('items', 'A', { set: { a: 1 }, [KEY]: 1 } as never),
      'aggregate parameter name': () => tickets.aggregate({ measures: { n: 'count' }, [KEY]: 1 } as never),
      'measure name': () => tickets.aggregate({ measures: { [`1${KEY}`]: 'count' } }),
      'measure name with a bad value': () => tickets.aggregate({ measures: { [`m${KEY}`.slice(0, 60)]: 5 } } as never),
      'comparison name': () => tickets.where('a', KEY),
      'unknown key in a condition': () => tickets.where({ ...open, [KEY]: 1 } as never).list(),
      'unknown key in a group': () => tickets.query({ where: { logic: 'and', filters: [open], [KEY]: 1 } } as never),
      'unknown key in a write condition': () => tickets.remove('t1', { if: { ...open, [KEY]: 1 } as never }),
      'unknown key in a batch condition': () => funda.batch().remove('items', 'A', { if: { ...open, [KEY]: 1 } as never }).commit(),
      'operator name': () => tickets.where('a', KEY, 1).list(),
      'type name': () => tickets.where('a', '=', 1, { type: KEY as never }),
      'dataType in a tree': () => tickets.where({ ...open, dataType: KEY } as never).list(),
      'logic name': () => tickets.where({ logic: KEY, filters: [open] } as never).list(),
      'sort direction': () => tickets.query({ sort: [{ field: 'a', direction: KEY }] } as never),
      'document field holding an unsafe integer': () => tickets.put('t1', { [KEY]: 2 ** 53 }),
      'document field holding a cycle': () => {
        const doc: Record<string, unknown> = {};
        doc[KEY] = doc;
        return tickets.add(doc);
      },
      'field name of a condition': () => tickets.where(KEY, '='),
    };
    for (const [position, call] of Object.entries(positions)) {
      const error = await thrownBy(call);
      expect(error, position).toBeInstanceOf(FundaUsageError);
      for (const text of errorTexts(error)) expect(leaks(text, KEY), `${position}: ${text.slice(0, 120)}`).toBe(false);
    }
    expect(server.requests).toHaveLength(0);

    // What is shown instead: the first characters and an ellipsis, enough to recognise a typo.
    const shown = (await thrownBy(positions['write option name']!)) as FundaUsageError;
    expect(shown.message).toContain(KEY.slice(0, 12) + '…');
    const short = (await thrownBy(() => tickets.put('t1', { a: 1 }, { ifVerson: 3 } as never))) as FundaUsageError;
    expect(short.message).toContain('"ifVerson"');
  });

  it('nothing is written to the console', async () => {
    for (const call of everyCall()) {
      server.reply(OK);
      await call();
    }
    for (const call of everyCall()) {
      server.reply({ status: 409, json: { code: 'version_conflict', message: 'version is 5' } });
      await thrownBy(call);
    }
    server.reply({ status: 200, text: 'not json' });
    await thrownBy(() => tickets.get('t1'));
    await thrownBy(() => tickets.get('query'));
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
