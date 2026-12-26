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

  describe('conditional writes and reserved keys', () => {
    const open = { field: 'status', operator: 'eq', value: 'open' };
    const sentBody = (index = 0) => JSON.parse(server.requests[index]!.bodyText) as Record<string, unknown>;

    it('put with ifVersion', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.put('t1', { title: 'x' }, { ifVersion: 3 });
      expectRequest(server.requests[0]!, 'put-if-version');
    });

    it('put with if', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.put('t1', { title: 'x' }, { if: open });
      expectRequest(server.requests[0]!, 'put-if');
    });

    it('put with ifAbsent', async () => {
      server.reply({ status: 201, json: doc() });
      await tickets.put('fixed-id', { title: 'x' }, { ifAbsent: true });
      expectRequest(server.requests[0]!, 'put-if-absent');
    });

    it('ifAbsent reports exists', async () => {
      server.reply({ status: 412, json: { code: 'exists', message: '' } });
      const error = await tickets.put('fixed-id', { title: 'x' }, { ifAbsent: true }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FundaError);
      expect(error).toMatchObject({ code: 'exists', status: 412 });
    });

    it('ifAbsent cannot be combined', async () => {
      await refusedLocally(
        () => tickets.put('t1', { title: 'x' }, { ifAbsent: true, if: open }),
        () => tickets.put('t1', { title: 'x' }, { ifAbsent: true, ifVersion: 1 }),
      );
    });

    it('ifAbsent is only for put', async () => {
      await refusedLocally(
        () => tickets.update('t1', { set: { a: 1 } }, { ifAbsent: true } as never),
        () => tickets.remove('t1', { ifAbsent: true } as never),
      );
    });

    it('update with if and ifVersion', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.update('t1', { set: { status: 'done' }, inc: { reopen: 1 } }, { if: open, ifVersion: 4 });
      expectRequest(server.requests[0]!, 'update-if');
    });

    it('remove with ifVersion', async () => {
      server.reply({ status: 204 });
      await tickets.remove('t1', { ifVersion: 4 });
      expectRequest(server.requests[0]!, 'remove-if-version');
    });

    it('ifVersion must be a positive integer or bigint', async () => {
      await refusedLocally(
        () => tickets.put('t1', { title: 'x' }, { ifVersion: 0 }),
        () => tickets.update('t1', { set: { a: 1 } }, { ifVersion: 1.5 }),
        () => tickets.remove('t1', { ifVersion: '3' as never }),
      );
    });

    it('a misspelt write option is refused instead of writing without the condition', async () => {
      const [error] = await refusedLocally(() => tickets.put('t1', { title: 'x' }, { ifVerson: 3 } as never));
      expect(error?.message).toContain('ifVerson');
    });

    it('top-level if and if_version are refused in documents (reserved keys)', async () => {
      const errors = await refusedLocally(
        () => tickets.add({ if: 1 } as never),
        () => tickets.add([{ ok: 1 }, { if_version: 2 }] as never),
        () => tickets.put('t1', { if_version: 1 } as never),
      );
      expect(errors[0]?.message).toContain('"if"');
      expect(errors[1]?.message).toContain('"if_version"');
      expect(errors[2]?.message).toContain('"if_version"');
    });

    it('nested if is fine', async () => {
      server.reply({ status: 201, json: doc() });
      await tickets.add({ rule: { if: 1, if_version: 2 } });
      expect(sentBody()).toEqual({ rule: { if: 1, if_version: 2 } });
    });

    it('update paths may not start at the reserved names', async () => {
      await refusedLocally(
        () => tickets.update('t1', { set: { if: 1 } }),
        () => tickets.update('t1', { set: { 'if.x': 1 } }),
        () => tickets.update('t1', { inc: { if_version: 1 } }),
        () => tickets.update('t1', { unset: ['if'] }),
      );
    });

    it('update refuses wrongly shaped set, unset and inc', async () => {
      await refusedLocally(
        () => tickets.update('t1', { set: ['if'], unset: 'if', inc: 5 } as never),
        () => tickets.update('t1', { set: ['if'] } as never),
        () => tickets.update('t1', { unset: 'if' } as never),
        () => tickets.update('t1', { inc: 5 } as never),
      );
    });

    it('update paths may contain the names deeper', async () => {
      server.reply({ status: 200, json: doc() });
      await tickets.update('t1', { set: { 'rule.if': 1 }, unset: ['a.if_version'] });
      expect(sentBody()).toEqual({ set: { 'rule.if': 1 }, unset: ['a.if_version'] });
    });

    it("a toJSON document keeps its condition (toJSON cannot swallow if_version or if)", async () => {
      const sneaky = () => ({
        a: 1,
        toJSON() {
          return { title: 'x' };
        },
      });
      server.reply({ status: 200, json: doc() }, { status: 200, json: doc() });
      await tickets.put('t1', sneaky() as never, { ifVersion: 3 });
      expect(sentBody(0)).toEqual({ title: 'x', if_version: 3 });
      await tickets.put('t1', sneaky() as never, { if: open });
      expect(sentBody(1)).toEqual({ title: 'x', if: { logic: 'and', filters: [open] } });
    });

    it('a toJSON on the condition cannot turn a conditional write into an unconditional one', async () => {
      const vanishing = (result: unknown) => ({ field: 'status', operator: 'eq', value: 'open', toJSON: () => result });
      for (const result of [undefined, { logic: 'and', filters: [] }, null]) {
        const condition = vanishing(result) as never;
        await refusedLocally(
          () => tickets.put('t1', { title: 'x' }, { if: condition }),
          () => tickets.update('t1', { set: { a: 1 } }, { if: condition }),
          () => tickets.remove('t1', { if: condition }),
        );
      }

      const rewritten = vanishing(open) as never;
      server.reply({ status: 200, json: doc() }, { status: 200, json: doc() }, { status: 204 });
      await tickets.put('t1', { title: 'x' }, { if: rewritten });
      await tickets.update('t1', { set: { a: 1 } }, { if: rewritten });
      await tickets.remove('t1', { if: rewritten });
      for (const index of [0, 1, 2]) expect(sentBody(index).if).toEqual({ logic: 'and', filters: [open] });
    });

    it('an ifAbsent getter that changes its answer cannot combine if-none-match with a condition', async () => {
      const flipping = (answers: boolean[]) => ({
        ifVersion: 3,
        get ifAbsent() {
          return answers.shift() ?? true;
        },
      });
      server.reply({ status: 200, json: doc() });
      await tickets.put('t1', { title: 'x' }, flipping([false, true, true]));
      expect(server.requests).toHaveLength(1);
      expect(server.requests[0]?.headers['if-none-match']).toBeUndefined();
      expect(sentBody(0)).toEqual({ title: 'x', if_version: 3 });

      const error = await tickets.put('t1', { title: 'x' }, flipping([true, false, false])).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FundaUsageError);
      expect(server.requests).toHaveLength(1);
    });

    it('a bad if never leaves', async () => {
      const misspelt = { field: 'a', operator: 'eqq', value: 1 };
      const errors = await refusedLocally(
        () => tickets.update('t1', { set: { a: 1 } }, { if: misspelt }),
        () => tickets.put('t1', { a: 1 }, { if: misspelt }),
        () => tickets.remove('t1', { if: { logic: 'and', filters: [open, misspelt] } }),
        () => tickets.remove('t1', { if: { $or: [open] } as never }),
      );
      expect(errors[0]?.issues?.[0]?.path).toBe('if.filters[0].operator');
      expect(errors[1]?.issues?.[0]?.path).toBe('if.filters[0].operator');
      expect(errors[2]?.issues?.[0]?.path).toBe('if.filters[1].operator');
    });

    it('reserved keys coming out of toJSON are refused', async () => {
      await refusedLocally(
        () => tickets.put('t1', { toJSON: () => ({ if_version: 9 }) } as never, { ifVersion: 3 }),
        () => tickets.add({ toJSON: () => ({ if: 1 }) } as never),
      );
    });

    it('update control keys cannot be smuggled in ops (reserved keys)', async () => {
      const smuggled = { set: { a: 1 }, if_version: 9 } as never;
      const errors = await refusedLocally(
        () => tickets.update('t1', smuggled),
        () => tickets.update('t1', smuggled, { ifVersion: 3 }),
        () => tickets.update('t1', { set: { a: 1 }, if: { logic: 'and', filters: [] } } as never, { ifVersion: 3 }),
        () => tickets.update('t1', { toJSON: () => ({ set: { a: 1 }, if_version: 9 }) } as never, { ifVersion: 3 }),
      );
      expect(errors[0]?.message).toContain('if_version');
      expect(errors[1]?.message).toContain('if_version');
    });

    it('put, update and remove with if resolve like any write', async () => {
      server.reply({ status: 200, json: doc() }, { status: 200, json: doc() }, { status: 204 });
      expect(await tickets.put('t1', { title: 'x' }, { if: open })).toEqual(doc());
      expect(await tickets.update('t1', { set: { a: 1 } }, { if: open })).toEqual(doc());
      expect(await tickets.remove('t1', { if: open })).toBeUndefined();
    });

    it('a 501 reply to a write with if surfaces as not_implemented', async () => {
      const refused = { status: 501, json: { code: 'not_implemented', message: 'm' } };
      server.reply(refused, refused, refused);
      const calls = [
        () => tickets.put('t1', { title: 'x' }, { if: open }),
        () => tickets.update('t1', { set: { a: 1 } }, { if: open }),
        () => tickets.remove('t1', { if: open }),
      ];
      for (const [index, call] of calls.entries()) {
        const error = await call().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(FundaError);
        expect(error).toMatchObject({ code: 'not_implemented', status: 501 });
        expect(sentBody(index).if).toEqual({ logic: 'and', filters: [open] });
      }
      expect(server.requests).toHaveLength(3);
    });
  });
});
