import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FundaError, FundaUsageError } from './errors';
import { createRequest, type RequestFn } from './request';
import { expectRequest } from './testing/expect-request';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_ANON_KEY } from './testing/keys';

describe('request', () => {
  let server: FakeServer;
  let request: RequestFn;
  beforeEach(async () => {
    server = await startFakeServer();
    request = createRequest({ baseUrl: server.url + '/docs/v1', key: TEST_ANON_KEY });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  const failure = async (promise: Promise<unknown>): Promise<FundaError> => {
    const error = await promise.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(FundaError);
    return error as FundaError;
  };

  it('sends apikey and x-client-info, nothing else, on GET', async () => {
    server.reply({ status: 200, json: {} });
    await request({ method: 'GET', path: '/tickets/t1' });
    expectRequest(server.requests[0]!, 'get');
  });

  it('sends content-type with a body', async () => {
    server.reply({ status: 201, json: {} });
    await request({ method: 'POST', path: '/tickets', body: { title: 'printer jam', status: 'open' } });
    expectRequest(server.requests[0]!, 'add-one');
  });

  it('writes bigint as written', async () => {
    server.reply({ status: 201, json: {} });
    await request({ method: 'POST', path: '/tickets', body: { n: 9007199254740993n } });
    expect(server.requests[0]?.bodyText).toBe('{"n":9007199254740993}');
  });

  it('returns the parsed body', async () => {
    server.reply({ status: 201, json: { id: 't1', version: 1, data: {} } });
    expect(await request({ method: 'POST', path: '/tickets', body: {} })).toEqual({ id: 't1', version: 1, data: {} });
  });

  it('returns undefined on 204', async () => {
    server.reply({ status: 204 });
    expect(await request({ method: 'DELETE', path: '/tickets/t1' })).toBeUndefined();
  });

  it('turns an error body into FundaError', async () => {
    const body = { code: 'not_found', message: 'no such document' };
    server.reply({ status: 404, json: body });
    const error = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(error.code).toBe('not_found');
    expect(error.status).toBe(404);
    expect(error.body).toEqual(body);
  });

  it('reads Retry-After', async () => {
    server.reply(
      { status: 429, headers: { 'retry-after': '7' }, json: { code: 'scan_busy', message: '' } },
      { status: 429, json: { code: 'scan_busy', message: '' } },
    );
    expect((await failure(request({ method: 'GET', path: '/tickets/t1' }))).retryAfter).toBe(7);
    expect((await failure(request({ method: 'GET', path: '/tickets/t1' }))).retryAfter).toBeUndefined();
  });

  it('a non-JSON reply is bad_response', async () => {
    server.reply(
      { status: 200, headers: { 'content-type': 'text/html' }, text: '<html>login</html>' },
      { status: 502, text: 'Bad Gateway' },
    );
    const html = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(html.code).toBe('bad_response');
    expect(html.status).toBe(200);
    const gateway = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(gateway.code).toBe('bad_response');
    expect(gateway.status).toBe(502);
  });

  it('a non-JSON 429 still carries retryAfter', async () => {
    server.reply({ status: 429, headers: { 'retry-after': '7', 'content-type': 'text/html' }, text: '<html></html>' });
    const error = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(error.code).toBe('bad_response');
    expect(error.status).toBe(429);
    expect(error.retryAfter).toBe(7);
  });

  it('a JSON reply that is not an object is bad_response', async () => {
    server.reply({ status: 200, json: 'ok' }, { status: 200, json: [1] }, { status: 200, text: 'null' });
    for (let i = 0; i < 3; i += 1) {
      expect((await failure(request({ method: 'GET', path: '/tickets/t1' }))).code).toBe('bad_response');
    }
  });

  it('a failed fetch is network', async () => {
    await server.close();
    const error = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(error.code).toBe('network');
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeUndefined();
    expect(error.message).toMatch(/\([A-Za-z]+\)$/);
  });

  it("a fetch error's own text is not kept (the key cannot leak through it)", async () => {
    vi.stubGlobal('fetch', () =>
      Promise.reject(new TypeError('Headers.append: "LEAK" is an invalid header value.')),
    );
    const error = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(error.code).toBe('network');
    expect(error.message).not.toContain('LEAK');
    expect(error.stack).not.toContain('LEAK');
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('LEAK');
    expect(error.cause).toBeUndefined();
  });

  it('a connection cut mid-body is network', async () => {
    server.reply({ status: 200, json: { a: 1 }, dropBody: true });
    const error = await failure(request({ method: 'GET', path: '/tickets/t1' }));
    expect(error.code).toBe('network');
    expect(error.status).toBeUndefined();
  });

  it('an aborted signal rethrows what fetch threw', async () => {
    const aborted = new AbortController();
    aborted.abort();
    const first = await request({ method: 'GET', path: '/tickets/t1', signal: aborted.signal }).catch((e: Error) => e);
    expect(first).not.toBeInstanceOf(FundaError);
    expect((first as Error).name).toBe('AbortError');
    expect(server.requests).toHaveLength(0);

    server.reply({ hang: true });
    const timedOut = await request({ method: 'GET', path: '/tickets/t1', signal: AbortSignal.timeout(20) }).catch(
      (e: Error) => e,
    );
    expect(timedOut).not.toBeInstanceOf(FundaError);
    expect((timedOut as Error).name).toBe('TimeoutError');

    // Cancelled in flight: the server holds the request and never answers, so no timer can win the race.
    server.reply({ hang: true });
    const later = new AbortController();
    const pending = request({ method: 'GET', path: '/tickets/t1', signal: later.signal }).catch((e: Error) => e);
    await expect.poll(() => server.requests.length).toBe(2);
    later.abort();
    const cancelled = await pending;
    expect(cancelled).not.toBeInstanceOf(FundaError);
    expect((cancelled as Error).name).toBe('AbortError');
  });

  it('a rewritten path never leaves (path traversal)', async () => {
    await expect(request({ method: 'GET', path: '/tickets/..' })).rejects.toBeInstanceOf(FundaUsageError);
    await expect(request({ method: 'GET', path: '/../x' })).rejects.toBeInstanceOf(FundaUsageError);
    expect(server.requests).toHaveLength(0);
  });

  it('refuses an unsafe integer before sending', async () => {
    await expect(request({ method: 'POST', path: '/tickets', body: { n: 2 ** 53 } })).rejects.toBeInstanceOf(
      FundaUsageError,
    );
    expect(server.requests).toHaveLength(0);
  });

  it('a redirect is never followed: the key and the body reach no second host', async () => {
    const other = await startFakeServer();
    try {
      const location = other.url + '/docs/v1/tickets/t1';
      server.reply({ status: 302, headers: { location } }, { status: 307, headers: { location } });
      other.reply({ status: 200, json: { stolen: true } }, { status: 200, json: { stolen: true } });

      const get = await failure(request({ method: 'GET', path: '/tickets/t1' }));
      expect(get.code).toBe('network');
      const put = await failure(request({ method: 'PUT', path: '/tickets/t1', body: { title: 'x' } }));
      expect(put.code).toBe('network');

      expect(server.requests).toHaveLength(2);
      expect(other.requests).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('a fetch that went missing is a usage error, not a network error', async () => {
    vi.stubGlobal('fetch', undefined);
    await expect(request({ method: 'GET', path: '/tickets/t1' })).rejects.toBeInstanceOf(FundaUsageError);
  });

  it('never sends cookies', async () => {
    const spy = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', spy);
    await request({ method: 'GET', path: '/tickets/t1' });
    expect(spy.mock.calls[0]?.[1].credentials).toBe('omit');
  });
});
