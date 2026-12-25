import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFunda, type Funda } from './client';
import { startFakeServer, type FakeReply, type FakeServer } from './testing/fake-server';

const BUSY: FakeReply = { status: 409, json: { code: 'retry', message: 'busy' } };
const OK: FakeReply = { json: { id: 'a', version: 1 } };

describe('409 retry', () => {
  let server: FakeServer;
  let funda: Funda;
  let seen = 0;
  const sent = () => server.requests.slice(seen);

  beforeAll(async () => {
    server = await startFakeServer();
    funda = createFunda({ url: server.url, key: 'fk_anon_test' });
  });
  afterAll(() => server.close());
  beforeEach(() => {
    seen = server.requests.length;
  });

  it('is sent again, the same request, until it succeeds', async () => {
    server.reply(BUSY, BUSY, BUSY, OK);
    await expect(funda.collection('t').put('a', { n: 1 }, { ifAbsent: true })).resolves.toEqual(OK.json);
    expect(sent()).toHaveLength(4);
    for (const request of sent()) expect(request).toEqual(sent()[0]);
  });

  it('gives up after 3 retries with the last error as it is', async () => {
    server.reply(BUSY, BUSY, BUSY, { status: 409, json: { code: 'retry', message: 'last' } });
    await expect(funda.collection('t').add({})).rejects.toMatchObject({ code: 'retry', status: 409, message: 'last' });
    expect(sent()).toHaveLength(4);
  });

  it('covers a whole batch', async () => {
    const failed = { ok: false, failed: { index: 0, code: 'retry', message: '' } };
    server.reply({ status: 409, json: failed }, { json: { ok: true, results: [] } });
    await expect(funda.batch().add('t', {}).commit()).resolves.toEqual({ ok: true, results: [] });
    expect(sent()).toHaveLength(2);
  });

  it.each([
    [409, 'version_conflict'],
    [409, 'condition_failed'],
    [412, 'exists'],
    [503, 'unavailable'],
    [503, 'retry'],
  ])('does not send %i %s again', async (status, code) => {
    server.reply({ status, json: { code, message: '' } });
    await expect(funda.collection('t').remove('a')).rejects.toMatchObject({ status, code });
    expect(sent()).toHaveLength(1);
  });

  it('waits at least as long as Retry-After says', async () => {
    server.reply({ ...BUSY, headers: { 'retry-after': '1' } }, OK);
    const start = performance.now();
    await funda.collection('t').get('a');
    expect(performance.now() - start).toBeGreaterThanOrEqual(990);
    expect(sent()).toHaveLength(2);
  });

  it('does not wait out a long Retry-After: the error goes to the caller', async () => {
    server.reply({ ...BUSY, headers: { 'retry-after': '11' } });
    await expect(funda.collection('t').get('a')).rejects.toMatchObject({ code: 'retry', retryAfter: 11 });
    expect(sent()).toHaveLength(1);
  });

  it('spreads its own waits: 100 to 200 ms, then twice and four times that', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    server.reply(BUSY, BUSY, BUSY, OK);
    await funda.collection('t').get('a');
    const waits = timer.mock.calls.map((call) => call[1]).filter((ms) => [150, 300, 600].includes(ms as number));
    expect(waits).toEqual([150, 300, 600]);
    random.mockRestore();
    timer.mockRestore();
  });

  it('stops waiting when the signal aborts', async () => {
    const controller = new AbortController();
    server.reply({ ...BUSY, headers: { 'retry-after': '10' } });
    const call = funda.collection('t').get('a', { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent()).toHaveLength(1);
  });
});
