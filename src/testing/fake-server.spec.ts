import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VERSION } from '../version';
import { expectRequest } from './expect-request';
import { type FakeServer, type RecordedRequest, startFakeServer } from './fake-server';
import { TEST_ANON_KEY } from './keys';

describe('fake server', () => {
  let server: FakeServer;
  beforeEach(async () => {
    server = await startFakeServer();
  });
  afterEach(() => server.close());

  it('records method, path, headers and body', async () => {
    server.reply({ status: 200, json: {} });
    await fetch(server.url + '/docs/v1/t?x=1', { method: 'POST', headers: { ApiKey: 'k' }, body: '{"a":1}' });
    const [request] = server.requests;
    expect(request).toMatchObject({ method: 'POST', path: '/docs/v1/t?x=1', bodyText: '{"a":1}' });
    expect(request?.headers.apikey).toBe('k');
    for (const name of Object.keys(request?.headers ?? {})) expect(name).toBe(name.toLowerCase());
  });

  it('replies in the order queued', async () => {
    server.reply({ status: 201, json: { id: 't1' } });
    server.reply({ status: 429, headers: { 'retry-after': '7' }, json: { code: 'rate_limited' } });
    const first = await fetch(server.url);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ id: 't1' });
    const second = await fetch(server.url);
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBe('7');
    expect(await second.json()).toEqual({ code: 'rate_limited' });
  });

  it('replies with text and with no body', async () => {
    server.reply({ status: 200, text: '<html>login</html>', headers: { 'content-type': 'text/html' } }, { status: 204 });
    const html = await fetch(server.url);
    expect(html.headers.get('content-type')).toBe('text/html');
    expect(await html.text()).toBe('<html>login</html>');
    const empty = await fetch(server.url);
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe('');
  });

  it('fails loudly when nothing is queued', async () => {
    const res = await fetch(server.url);
    expect(res.status).toBe(500);
    expect(server.unexpected).toBe(1);
  });

  it('listens on 127.0.0.1 only', () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('hang never answers', async () => {
    server.reply({ hang: true });
    await expect(fetch(server.url, { signal: AbortSignal.timeout(50) })).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(server.requests).toHaveLength(1);

    server.reply({ hang: true });
    void fetch(server.url).catch(() => {});
    await expect.poll(() => server.requests.length).toBe(2);
    // Resolves although a connection is still hanging; if it did not, the test would time out.
    await server.close();
  });

  it('delayMs answers late', async () => {
    server.reply({ status: 200, json: { late: true }, delayMs: 80 });
    const started = Date.now();
    const res = await fetch(server.url);
    expect(Date.now() - started).toBeGreaterThanOrEqual(75);
    expect(await res.json()).toEqual({ late: true });
  });

  it('dropBody cuts the connection mid-body', async () => {
    server.reply({ status: 200, json: { a: 1 }, dropBody: true });
    const res = await fetch(server.url);
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow();
  });
});

describe('expectRequest', () => {
  const sdkHeaders = { apikey: TEST_ANON_KEY, 'x-client-info': `funda-js/${VERSION}` };
  const recorded = (headers: Record<string, string>): RecordedRequest => ({
    method: 'GET',
    path: '/docs/v1/tickets/t1',
    headers,
    bodyText: '',
  });

  it('expectRequest compares only the SDK headers', () => {
    const extra = { host: '127.0.0.1:1', accept: '*/*', 'user-agent': 'node' };
    expectRequest(recorded({ ...sdkHeaders, ...extra }), 'get');
    expect(() => expectRequest(recorded({ ...sdkHeaders, 'x-funda-member': 'm1' }), 'get')).toThrow();
    expect(() => expectRequest(recorded({ ...sdkHeaders, authorization: 'Bearer x' }), 'get')).toThrow();
    expect(() => expectRequest(recorded({ ...sdkHeaders, 'content-type': 'application/json' }), 'get')).toThrow();
    expect(() => expectRequest(recorded({ ...sdkHeaders, 'if-none-match': '*' }), 'get')).toThrow();
  });

  it('expectRequest replaces the placeholders', () => {
    expectRequest(recorded(sdkHeaders), 'get');
    expect(() => expectRequest(recorded({ ...sdkHeaders, apikey: 'another' }), 'get')).toThrow();
    expect(() => expectRequest(recorded({ ...sdkHeaders, 'x-client-info': 'funda-js/9.9.9' }), 'get')).toThrow();
  });

  it('expectRequest compares the body', () => {
    const post = (bodyText: string): RecordedRequest => ({
      method: 'POST',
      path: '/docs/v1/tickets',
      headers: { ...sdkHeaders, 'content-type': 'application/json' },
      bodyText,
    });
    expectRequest(post('{"status":"open","title":"printer jam"}'), 'add-one');
    expect(() => expectRequest(post('{"title":"other"}'), 'add-one')).toThrow();
    expect(() => expectRequest({ ...recorded(sdkHeaders), bodyText: '{}' }, 'get')).toThrow();
  });
});
