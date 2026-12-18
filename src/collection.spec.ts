import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFunda, type Funda } from './client';
import type { Collection } from './collection';
import { FundaError, FundaUsageError } from './errors';
import { expectRequest } from './testing/expect-request';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_ANON_KEY } from './testing/keys';

const doc = (data: unknown = {}) => ({
  id: 't1',
  version: 3,
  created_at: '2026-12-18T00:00:00.000Z',
  updated_at: '2026-12-18T00:00:00.000Z',
  mine: false,
  data,
});

describe('collection', () => {
  let server: FakeServer;
  let funda: Funda;
  let tickets: Collection;
  beforeEach(async () => {
    server = await startFakeServer();
    funda = createFunda({ url: server.url, key: TEST_ANON_KEY });
    tickets = funda.collection('tickets');
  });
  afterEach(() => server.close());

  /** Every call must be refused locally: a FundaUsageError each, and nothing on the wire. */
  const refusedLocally = async (...calls: Array<() => Promise<unknown>>): Promise<FundaUsageError[]> => {
    const errors: FundaUsageError[] = [];
    for (const call of calls) {
      const error = await (async () => call())().then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(FundaUsageError);
      errors.push(error as FundaUsageError);
    }
    expect(server.requests).toHaveLength(0);
    return errors;
  };

  describe('reads and unconditional writes', () => {
    it('get', async () => {
      const body = doc({ title: 'x' });
      server.reply({ status: 200, json: body });
      const got = await tickets.get('t1');
      expectRequest(server.requests[0]!, 'get');
      expect(got).toEqual(body);
      expect(got.data).toEqual({ title: 'x' });
    });

    it('get throws not_found', async () => {
      server.reply({ status: 404, json: { code: 'not_found', message: '' } });
      const error = await tickets.get('t1').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FundaError);
      expect((error as FundaError).code).toBe('not_found');
    });

    it('add one', async () => {
      const body = doc({ title: 'printer jam', status: 'open' });
      server.reply({ status: 201, json: body });
      expect(await tickets.add({ title: 'printer jam', status: 'open' })).toEqual(body);
      expectRequest(server.requests[0]!, 'add-one');
    });

    it('add many', async () => {
      const body = { items: [doc({ a: 1 }), doc({ a: 2 })] };
      server.reply({ status: 201, json: body });
      const added = await tickets.add([{ a: 1 }, { a: 2 }]);
      expect(added).toEqual(body);
      expect(added.items).toHaveLength(2);
      expectRequest(server.requests[0]!, 'add-many');
    });

    it('put', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.put('t1', { title: 'x', status: 'doing' });
      expectRequest(server.requests[0]!, 'put');
    });

    it('update', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.update('t1', {
        set: { status: 'done', 'meta.closed_by': 'amy' },
        unset: ['draft'],
        inc: { reopen: 1 },
      });
      expectRequest(server.requests[0]!, 'update');
      expect(server.requests[0]?.bodyText).toBe(
        '{"set":{"status":"done","meta.closed_by":"amy"},"unset":["draft"],"inc":{"reopen":1}}',
      );
    });

    it('remove', async () => {
      server.reply({ status: 204 });
      expect(await tickets.remove('t1')).toBeUndefined();
      expectRequest(server.requests[0]!, 'remove');
    });

    it('ids are encoded', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.get('a/b c');
      expectRequest(server.requests[0]!, 'id-encoded');
    });

    it('reserved ids and path traversal (. and ..) never leave', async () => {
      await refusedLocally(
        () => tickets.get('query'),
        () => tickets.put('aggregate', {}),
        () => tickets.remove(''),
        () => tickets.get('..'),
        () => tickets.remove('.'),
        () => tickets.update('..', { set: { a: 1 } }),
        () => tickets.put('..', {}),
        async () => funda.collection('..'),
        async () => funda.collection('.'),
      );
    });

    it('documents must be plain objects', async () => {
      await refusedLocally(
        () => tickets.put('t1', [1] as never),
        () => tickets.add('x' as never),
        () => tickets.add([1] as never),
        () => tickets.put('t1', new Date() as never),
        () => tickets.put('t1', { toJSON: () => [1] } as never),
      );
    });

    it("a document's toJSON is applied once", async () => {
      server.reply({ status: 200, json: doc() });
      const withToJSON = {
        a: 1,
        toJSON() {
          return { b: 2 };
        },
      };
      await tickets.put('t1', withToJSON as never);
      expect(server.requests[0]?.bodyText).toBe('{"b":2}');
    });

    it('update takes only set, unset and inc', async () => {
      const [extraKey] = await refusedLocally(
        () => tickets.update('t1', { set: { a: 1 }, op: 'delete' } as never),
        () => tickets.update('t1', [] as never),
      );
      expect(extraKey?.message).toContain('op');
    });

    it('every method passes the signal', async () => {
      const controller = new AbortController();
      controller.abort();
      const options = { signal: controller.signal };
      const calls = [
        tickets.get('t1', options),
        tickets.add({ a: 1 }, options),
        tickets.add([{ a: 1 }], options),
        tickets.put('t1', { a: 1 }, options),
        tickets.update('t1', { set: { a: 1 } }, options),
        tickets.remove('t1', options),
      ];
      for (const call of calls) await expect(call).rejects.toMatchObject({ name: 'AbortError' });
      expect(server.requests).toHaveLength(0);
    });

    it('unknown response fields are kept', async () => {
      server.reply({ status: 200, json: { ...doc(), future_field: 1 } });
      expect((await tickets.get('t1')).future_field).toBe(1);
    });
  });
});
