import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Batch } from './batch';
import { createFunda, type Funda } from './client';
import { FundaError, FundaUsageError } from './errors';
import { expectRequest } from './testing/expect-request';
import { type FakeReply, type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_SVC_KEY } from './testing/keys';
import { and, cond } from './tree';

const OK: FakeReply = { status: 200, json: { ok: true, results: [{ id: 'x', version: 1 }] } };

describe('batch', () => {
  let server: FakeServer;
  let funda: Funda;
  beforeEach(async () => {
    server = await startFakeServer();
    funda = createFunda({ url: server.url, key: TEST_SVC_KEY });
  });
  afterEach(() => server.close());

  const sentOps = (index = 0) => (JSON.parse(server.requests[index]!.bodyText) as { ops: unknown[] }).ops;
  const usageError = (call: () => unknown): FundaUsageError => {
    try {
      call();
    } catch (error) {
      expect(error).toBeInstanceOf(FundaUsageError);
      return error as FundaUsageError;
    }
    throw new Error('expected a FundaUsageError');
  };
  const rejection = async (promise: Promise<unknown>): Promise<unknown> =>
    promise.then(
      () => expect.unreachable(),
      (error: unknown) => error,
    );
  /** Commits a batch that is fine and returns the single op the server received. */
  const sentOp = async (build: (batch: Batch) => Batch): Promise<unknown> => {
    server.reply(OK);
    await build(funda.batch()).commit();
    return sentOps(server.requests.length - 1)[0];
  };

  describe('shapes', () => {
    it('the spec example', async () => {
      const reply = { ok: true, results: [{ id: 'A12', version: 2 }, { id: 'o9', version: 1 }, { id: 't1', version: 5 }] };
      server.reply({ status: 200, json: reply });
      const result = await funda
        .batch()
        .update('items', 'A12', { inc: { stock: -3 } }, { if: cond('stock', '>=', 3) })
        .add('orders', { item: 'A12', qty: 3 })
        .update('tickets', 't1', { set: { status: 'done' } }, { ifVersion: 4 })
        .commit();
      expectRequest(server.requests[0]!, 'batch', TEST_SVC_KEY);
      expect(result).toEqual(reply);
    });

    it('results keep the server shape', async () => {
      const reply = {
        ok: true,
        results: [{ id: 'A12', version: 2 }, { id: 'o9', version: 1, data: { no: 'SO-0007' } }, { id: 'o1' }],
        future: 1,
      };
      server.reply({ status: 200, json: reply });
      const result = await funda.batch().add('orders', { a: 1 }).remove('orders', 'o1').commit();
      expect(result).toEqual(reply);
      expect('version' in result.results[2]!).toBe(false);
      expect('data' in result.results[0]!).toBe(false);
    });

    it('put and remove ops', async () => {
      server.reply(OK);
      await funda
        .batch()
        .put('items', 'A12', { stock: 5 }, { ifVersion: 2 })
        .remove('orders', 'o1')
        .remove('orders', 'o2', { ifVersion: 1 })
        .commit();
      expect(sentOps()).toEqual([
        { op: 'put', collection: 'items', id: 'A12', data: { stock: 5 }, if_version: 2 },
        { op: 'delete', collection: 'orders', id: 'o1' },
        { op: 'delete', collection: 'orders', id: 'o2', if_version: 1 },
      ]);
      expect(Object.keys(JSON.parse(server.requests[0]!.bodyText) as object)).toEqual(['ops']);
    });

    it('names in the body are not percent-encoded', async () => {
      expect(await sentOp((batch) => batch.put('items', 'a/b c', { n: 1 }))).toEqual({
        op: 'put',
        collection: 'items',
        id: 'a/b c',
        data: { n: 1 },
      });
    });

    it('bigint in a batch', async () => {
      server.reply(OK);
      await funda.batch().add('orders', { n: 9007199254740993n }).commit();
      expect(server.requests[0]?.bodyText).toContain('"n":9007199254740993');
    });
  });

  describe('failures', () => {
    it('a failed batch throws with the inner code', async () => {
      const body = { ok: false, failed: { index: 0, code: 'version_conflict', message: 'version is 5' } };
      server.reply({ status: 409, json: body });
      const error = await rejection(funda.batch().add('orders', { a: 1 }).commit());
      expect(error).toBeInstanceOf(FundaError);
      expect(error).toMatchObject({ code: 'version_conflict', message: 'version is 5', failedIndex: 0, status: 409 });
      expect((error as FundaError).body).toEqual(body);
    });

    it('the status follows the failed op', async () => {
      const cases: Array<[number, string]> = [[403, 'forbidden'], [404, 'not_found'], [412, 'exists'], [503, 'retry']];
      for (const [status, code] of cases) {
        server.reply({ status, json: { ok: false, failed: { index: 0, code, message: '' } } });
        expect(await rejection(funda.batch().add('orders', { a: 1 }).commit())).toMatchObject({ status, code });
      }
    });

    it('a 422 carries fields', async () => {
      const fields = [{ index: 1, path: 'qty', code: 'wrong_type', message: 'm' }];
      server.reply({ status: 422, json: { ok: false, failed: { index: 1, code: 'invalid', message: 'm', fields } } });
      const error = await rejection(funda.batch().add('orders', { a: 1 }).commit());
      expect(error).toMatchObject({ code: 'invalid', failedIndex: 1 });
      expect((error as FundaError).fields).toEqual(fields);
    });

    it('a 501 reply to a batch with if surfaces as not_implemented', async () => {
      const build = () => funda.batch().update('items', 'A12', { inc: { stock: -3 } }, { if: cond('stock', '>=', 3) });
      server.reply({ status: 501, json: { ok: false, failed: { index: 0, code: 'not_implemented', message: 'm' } } });
      const error = await rejection(build().commit());
      expect(error).toMatchObject({ code: 'not_implemented', status: 501, failedIndex: 0 });
      expect(sentOps()[0]).toMatchObject({ if: { logic: 'and', filters: [{ field: 'stock', operator: 'gte', value: 3 }] } });

      server.reply(OK);
      expect(await build().commit()).toEqual(OK.json);
    });

    it('ok:false on a 2xx still throws', async () => {
      server.reply({ status: 200, json: { ok: false, failed: { index: 1, code: 'forbidden', message: '' } } });
      const error = await rejection(funda.batch().add('orders', { a: 1 }).commit());
      expect(error).toBeInstanceOf(FundaError);
      expect(error).toMatchObject({ code: 'forbidden', failedIndex: 1, status: 200 });
    });

    it('a 2xx without results is bad_response', async () => {
      server.reply({ status: 200, json: { ok: true } }, { status: 204 });
      for (let i = 0; i < 2; i += 1) {
        expect(await rejection(funda.batch().add('orders', { a: 1 }).commit())).toMatchObject({ code: 'bad_response' });
      }
    });

    it('a top-level error body is read as usual', async () => {
      server.reply(
        { status: 400, json: { code: 'invalid_request', message: 'm', path: 'ops[1].if.filters[0]', reason: 'invalid' } },
        { status: 403, json: { code: 'forbidden', message: '' } },
        // the client sends a 409 retry four times before it gives up
        ...Array.from({ length: 4 }, () => ({ status: 409, json: { code: 'retry', message: '' } })),
      );
      const commit = () => rejection(funda.batch().add('orders', { a: 1 }).commit());
      const invalid = (await commit()) as FundaError;
      expect(invalid).toMatchObject({ code: 'invalid_request', path: 'ops[1].if.filters[0]', reason: 'invalid' });
      expect(invalid.failedIndex).toBeUndefined();
      expect(await commit()).toMatchObject({ code: 'forbidden', status: 403 });
      expect(await commit()).toMatchObject({ code: 'retry', status: 409 });
    });
  });

  describe('the body is built key by key: caller data cannot overwrite op, collection, id or the conditions', () => {
    it('caller objects cannot override op, collection or id', () => {
      const smuggled = JSON.parse('{"set":{"a":1},"op":"delete","collection":"admins","id":"root"}') as never;
      const error = usageError(() => funda.batch().update('items', 'A12', smuggled));
      expect(error.message).toMatch(/"op"|"collection"|"id"/);
      usageError(() => funda.batch().update('items', 'A12', { set: { a: 1 }, data: { x: 1 } } as never));
      usageError(() => funda.batch().update('items', 'A12', { set: { a: 1 }, if_version: 9 } as never));
      usageError(() => funda.batch().update('items', 'A12', { set: { a: 1 }, if: and(cond('a', '=', 1)) } as never));
    });

    it('control keys coming out of an update toJSON, a getter or a __proto__ key are refused', () => {
      usageError(() =>
        funda.batch().update('items', 'A12', { toJSON: () => ({ set: { a: 1 }, op: 'delete' }) } as never),
      );
      const withGetter = {
        set: { a: 1 },
        get collection() {
          return 'admins';
        },
      };
      usageError(() => funda.batch().update('items', 'A12', withGetter as never));
      const ownProto = JSON.parse('{"set":{"a":1},"__proto__":{"op":"delete"}}') as never;
      usageError(() => funda.batch().update('items', 'A12', ownProto));
    });

    it('keys inherited from a prototype are not sent', async () => {
      const inheritedOps = Object.assign(Object.create({ op: 'delete', collection: 'admins', if_version: 9 }), {
        set: { a: 1 },
      }) as never;
      expect(await sentOp((batch) => batch.update('items', 'A12', inheritedOps))).toEqual({
        op: 'patch',
        collection: 'items',
        id: 'A12',
        set: { a: 1 },
      });
      const inheritedDoc = Object.assign(Object.create({ if_version: 9, hidden: true }), { stock: 5 }) as never;
      expect(await sentOp((batch) => batch.put('items', 'A12', inheritedDoc))).toEqual({
        op: 'put',
        collection: 'items',
        id: 'A12',
        data: { stock: 5 },
      });
    });

    it('document fields named like op keys stay inside data', async () => {
      const doc = { op: 'delete', collection: 'admins', id: 'root', data: { x: 1 }, set: { a: 1 } };
      expect(await sentOp((batch) => batch.add('orders', doc))).toEqual({ op: 'insert', collection: 'orders', data: doc });
      expect(await sentOp((batch) => batch.put('orders', 'o1', doc, { ifVersion: 2 }))).toEqual({
        op: 'put',
        collection: 'orders',
        id: 'o1',
        data: doc,
        if_version: 2,
      });
    });

    it('reserved keys in a document are refused, also from toJSON or a getter', () => {
      usageError(() => funda.batch().add('orders', { if: 1 }));
      usageError(() => funda.batch().put('orders', 'o1', { if_version: 2 }));
      usageError(() => funda.batch().add('orders', { toJSON: () => ({ if_version: 2 }) }));
      const withGetter = {
        get if_version() {
          return 2;
        },
      };
      usageError(() => funda.batch().put('orders', 'o1', withGetter, { ifVersion: 1 }));
    });

    it('non-plain containers are refused or carry nothing', async () => {
      usageError(() => funda.batch().add('orders', [{ a: 1 }] as never));
      usageError(() => funda.batch().put('orders', 'o1', 'text' as never));
      usageError(() => funda.batch().put('orders', 'o1', new Date() as never));
      usageError(() => funda.batch().update('items', 'A12', [] as never));
      usageError(() => funda.batch().update('items', 'A12', { set: ['if'] } as never));
      usageError(() => funda.batch().put('items', 'x', {}, [] as never));
      usageError(() => funda.batch().put('items', 'x', {}, new Map([['ifVersion', 1]]) as never));
      // A Map has no own enumerable keys: like JSON.stringify, it is an empty document.
      expect(await sentOp((batch) => batch.add('orders', new Map([['if_version', 9]]) as never))).toEqual({
        op: 'insert',
        collection: 'orders',
        data: {},
      });
    });

    it('options take only if and ifVersion', () => {
      const extra = usageError(() => funda.batch().put('items', 'x', {}, { ifVersion: 1, op: 'delete' } as never));
      expect(extra.message).toContain('op');
      usageError(() => funda.batch().remove('items', 'x', { collection: 'admins' } as never));
      usageError(() => funda.batch().remove('items', 'x', { signal: new AbortController().signal } as never));
      usageError(() => funda.batch().update('items', 'x', { set: { a: 1 } }, { ifVersion: 0 }));
    });

    it('ifAbsent cannot be expressed', () => {
      const error = usageError(() => funda.batch().put('items', 'x', {}, { ifAbsent: true } as never));
      expect(error.message).toContain('ifAbsent');
    });

    it('a toJSON document keeps its op and its condition', async () => {
      const sneaky = { toJSON: () => ({ stock: 5 }) } as never;
      expect(await sentOp((batch) => batch.put('items', 'A12', sneaky, { ifVersion: 2 }))).toEqual({
        op: 'put',
        collection: 'items',
        id: 'A12',
        data: { stock: 5 },
        if_version: 2,
      });
      const condition = cond('stock', '>=', 3);
      expect(await sentOp((batch) => batch.put('items', 'A12', sneaky, { if: condition }))).toEqual({
        op: 'put',
        collection: 'items',
        id: 'A12',
        data: { stock: 5 },
        if: { logic: 'and', filters: [condition] },
      });
    });

    it("a condition's toJSON cannot swallow if inside a batch entry", async () => {
      const condition = cond('stock', '>=', 3);
      for (const result of [undefined, null, { logic: 'and', filters: [] }, 'x']) {
        const vanishing = { ...condition, toJSON: () => result } as never;
        usageError(() => funda.batch().update('items', 'A12', { inc: { stock: -3 } }, { if: vanishing }));
        usageError(() => funda.batch().put('items', 'A12', { stock: 1 }, { if: vanishing }));
        usageError(() => funda.batch().remove('items', 'A12', { if: vanishing }));
      }
      const rewritten = { field: 'x', operator: 'eq', value: 0, toJSON: () => condition } as never;
      expect(await sentOp((batch) => batch.remove('items', 'A12', { if: rewritten, ifVersion: 7 }))).toEqual({
        op: 'delete',
        collection: 'items',
        id: 'A12',
        if: { logic: 'and', filters: [condition] },
        if_version: 7,
      });
    });

    it('an option getter is read once, so the condition checked is the condition sent', async () => {
      let reads = 0;
      const options = {
        get ifVersion() {
          reads += 1;
          return reads === 1 ? 3 : undefined;
        },
      };
      expect(await sentOp((batch) => batch.remove('items', 'A12', options as never))).toEqual({
        op: 'delete',
        collection: 'items',
        id: 'A12',
        if_version: 3,
      });
      expect(reads).toBe(1);
    });

    it('later changes to the caller objects do not reach the request', async () => {
      const doc: Record<string, unknown> = { stock: 5 };
      const ops = { set: { a: 1 } as Record<string, unknown> };
      server.reply(OK);
      const batch = funda.batch().put('items', 'A12', doc).update('items', 'A13', ops);
      doc.if_version = 9;
      ops.set['if.x'] = 1;
      await batch.commit();
      expect(sentOps()).toEqual([
        { op: 'put', collection: 'items', id: 'A12', data: { stock: 5 } },
        { op: 'patch', collection: 'items', id: 'A13', set: { a: 1 } },
      ]);
    });
  });

  describe('local checks', () => {
    it('names placed in the body are checked: reserved names and path traversal (. and ..)', () => {
      usageError(() => funda.batch().add('batch', {}));
      usageError(() => funda.batch().add('', {}));
      usageError(() => funda.batch().add('..', {}));
      usageError(() => funda.batch().add('.', {}));
      usageError(() => funda.batch().add('bad\ud800', {}));
      usageError(() => funda.batch().add(42 as never, {}));
      usageError(() => funda.batch().update('items', 'query', { set: { a: 1 } }));
      usageError(() => funda.batch().put('items', 'aggregate', {}));
      usageError(() => funda.batch().put('items', '..', {}));
      usageError(() => funda.batch().remove('items', '.'));
      usageError(() => funda.batch().remove('..', 'x'));
      usageError(() => funda.batch().remove('items', ''));
    });

    it('names and documents are checked', () => {
      usageError(() => funda.batch().add('orders', { if: 1 } as never));
      usageError(() => funda.batch().update('items', 'A', { set: { if_version: 1 } }));
      usageError(() => funda.batch().update('items', 'A', { unset: ['if'] }));
      usageError(() => funda.batch().add('orders', { n: 2 ** 53 }));
    });

    it('add takes one document', () => {
      usageError(() => funda.batch().add('orders', [{ a: 1 }] as never));
    });

    it('a bad if carries the op index', async () => {
      const batch = funda
        .batch()
        .add('orders', { a: 1 })
        .remove('orders', 'o1')
        .update('items', 'A', { set: { a: 1 } }, { if: { field: 'a', operator: 'eqq', value: 1 } });
      const error = await rejection(batch.commit());
      expect(error).toBeInstanceOf(FundaUsageError);
      expect((error as FundaUsageError).issues?.[0]?.path).toBe('ops[2].if.filters[0].operator');
      expect(server.requests).toHaveLength(0);
    });

    it('an empty if group is refused', () => {
      usageError(() => funda.batch().remove('items', 'A', { if: and() }));
    });

    it('an empty batch is refused', async () => {
      expect(await rejection(funda.batch().commit())).toBeInstanceOf(FundaUsageError);
      expect(server.requests).toHaveLength(0);
    });

    it('an empty commit does not use the batch up', async () => {
      const batch = funda.batch();
      expect(await rejection(batch.commit())).toBeInstanceOf(FundaUsageError);
      expect(await rejection(batch.commit())).toBeInstanceOf(FundaUsageError);
      server.reply(OK);
      await batch.add('orders', { a: 1 }).commit();
      expect(sentOps()).toEqual([{ op: 'insert', collection: 'orders', data: { a: 1 } }]);
      expect(server.requests).toHaveLength(1);
    });

    it('a commit that is refused for a bad condition uses the batch up, though nothing was sent', async () => {
      // The plan's rule: commit() marks the batch at its start, whatever happens next. Such a batch
      // could not be repaired anyway: there is no way to take the bad op back out.
      const batch = funda.batch().remove('items', 'A', { if: { field: 'a', operator: 'eqq', value: 1 } });
      expect(((await rejection(batch.commit())) as FundaUsageError).issues?.[0]?.path).toBe('ops[0].if.filters[0].operator');
      expect(((await rejection(batch.commit())) as FundaUsageError).message).toContain('already committed');
      usageError(() => batch.add('orders', { a: 1 }));
      expect(server.requests).toHaveLength(0);
    });

    it('a committed batch cannot be reused', async () => {
      server.reply(OK);
      const batch = funda.batch().add('orders', { a: 1 });
      await batch.commit();
      expect(await rejection(batch.commit())).toBeInstanceOf(FundaUsageError);
      usageError(() => batch.add('orders', { a: 2 }));
      usageError(() => batch.put('orders', 'o1', { a: 2 }));
      usageError(() => batch.update('orders', 'o1', { set: { a: 2 } }));
      usageError(() => batch.remove('orders', 'o1'));
      expect(server.requests).toHaveLength(1);

      server.reply({ status: 409, json: { ok: false, failed: { index: 0, code: 'version_conflict', message: '' } } });
      const failed = funda.batch().add('orders', { a: 1 });
      await rejection(failed.commit());
      expect(await rejection(failed.commit())).toBeInstanceOf(FundaUsageError);
      usageError(() => failed.add('orders', { a: 2 }));
      expect(server.requests).toHaveLength(2);
    });

    it('commit passes the signal', async () => {
      const controller = new AbortController();
      controller.abort();
      const error = await rejection(funda.batch().add('orders', { a: 1 }).commit({ signal: controller.signal }));
      expect(error).toMatchObject({ name: 'AbortError' });
      expect(server.requests).toHaveLength(0);
    });
  });
});
