import { assertFilter } from './check';
import type { CallOptions, UpdateOps } from './collection';
import { badResponse, clip, fromResponseBody, FundaUsageError } from './errors';
import type { RequestFn } from './request';
import { checkCollection, checkId } from './url';
import { controlKeys, plainDocument, plainUpdateOps, type Control, type WriteOptions } from './write-options';

/** One entry of `results`, in the order of the ops. A delete only has `id`; `data` holds only what the server filled in. */
export interface BatchOpResult {
  id: string;
  version?: number;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BatchResult {
  ok: true;
  results: BatchOpResult[];
  [key: string]: unknown;
}

/** Inside a batch there is no `signal` (it goes to `commit()`) and no `ifAbsent` (that is a header). */
export type BatchWriteOptions = Omit<WriteOptions, 'signal'>;

const OPTION_KEYS = ['if', 'ifVersion'];

/**
 * Several writes in one transaction: all of them happen or none does.
 * The methods add to this one object; after `commit()` it cannot be used again.
 */
export class Batch {
  /**
   * Every op is assembled here key by key from values this class has checked and made plain.
   * Nothing the caller passes is ever spread or assigned into an op, so caller data cannot
   * set or replace `op`, `collection`, `id`, `if` or `if_version`.
   */
  private readonly ops: Array<Record<string, unknown>> = [];
  private used = false;

  constructor(private readonly request: RequestFn) {}

  private open(collection: string, id?: string): void {
    if (this.used) throw new FundaUsageError('This batch was already committed; start a new one with batch().');
    // The names go into the body, not into a URL, but the server still routes on them: same checks.
    checkCollection(collection);
    if (id !== undefined) checkId(id);
  }

  private static control(options: BatchWriteOptions | undefined): Control['body'] {
    if (typeof options === 'object' && options !== null) {
      for (const key of Object.keys(options)) {
        if (key === 'ifAbsent') {
          throw new FundaUsageError('ifAbsent cannot be used in a batch (it is a request header); use collection.put().');
        }
        if (!OPTION_KEYS.includes(key)) {
          throw new FundaUsageError(`"${clip(key)}" is not a batch write option; only if and ifVersion are.`);
        }
      }
    }
    // The condition is made plain and shape-checked now; its filter check waits for commit(), which knows the index.
    return controlKeys(options, false, null).body;
  }

  private push(op: Record<string, unknown>, control: Control['body']): this {
    if (control.if !== undefined) op.if = control.if;
    if (control.if_version !== undefined) op.if_version = control.if_version;
    this.ops.push(op);
    return this;
  }

  add(collection: string, doc: Record<string, unknown>): this {
    this.open(collection);
    if (Array.isArray(doc)) throw new FundaUsageError('add() in a batch takes one document; call it once per document.');
    return this.push({ op: 'insert', collection, data: plainDocument(doc, 'The document') }, {});
  }

  put(collection: string, id: string, doc: Record<string, unknown>, options?: BatchWriteOptions): this {
    this.open(collection, id);
    const data = plainDocument(doc, 'The document');
    return this.push({ op: 'put', collection, id, data }, Batch.control(options));
  }

  update(collection: string, id: string, ops: UpdateOps, options?: BatchWriteOptions): this {
    this.open(collection, id);
    const { set, unset, inc } = plainUpdateOps(ops);
    const op: Record<string, unknown> = { op: 'patch', collection, id };
    if (set !== undefined) op.set = set;
    if (unset !== undefined) op.unset = unset;
    if (inc !== undefined) op.inc = inc;
    return this.push(op, Batch.control(options));
  }

  remove(collection: string, id: string, options?: BatchWriteOptions): this {
    this.open(collection, id);
    return this.push({ op: 'delete', collection, id }, Batch.control(options));
  }

  /** Sends the batch. Throws FundaError with the failed op's `code`, `status` and `failedIndex` when one fails. */
  async commit(options?: CallOptions): Promise<BatchResult> {
    if (this.used) throw new FundaUsageError('This batch was already committed; start a new one with batch().');
    // An empty batch is not used up: writes can still be added to it.
    if (this.ops.length === 0) throw new FundaUsageError('The batch is empty; add at least one write before commit().');
    // Marked before anything else can fail: a second commit could otherwise insert everything twice.
    this.used = true;
    this.ops.forEach((op, index) => {
      if (op.if !== undefined) assertFilter(op.if, `ops[${index}].if`);
    });

    const reply = await this.request({ method: 'POST', path: '/batch', body: { ops: this.ops }, signal: options?.signal });
    if (typeof reply !== 'object' || reply === null) throw badResponse(200);
    const body = reply as Record<string, unknown>;
    // The server never answers a failed batch with a 2xx; if it ever did, it must not pass for a success.
    if (body.ok === false || body.failed !== undefined) throw fromResponseBody(200, body, null);
    if (!Array.isArray(body.results)) throw badResponse(200);
    return body as BatchResult;
  }
}
