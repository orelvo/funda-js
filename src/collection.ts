import { FundaUsageError } from './errors';
import type { RequestFn } from './request';
import { toPlain } from './serialize';
import { collectionPath, docPath } from './url';

/** A document as the server returns it: the caller's content is in `data`. Field names are the server's. */
export interface FundaDoc<T> {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  mine: boolean;
  data: T;
  [key: string]: unknown;
}

export interface UpdateOps {
  set?: Record<string, unknown>;
  unset?: string[];
  inc?: Record<string, number | bigint>;
}

export interface CallOptions {
  signal?: AbortSignal;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The document as plain data (its toJSON already applied). Only the result is used from here on. */
function plainDocument(doc: unknown, where: string): Record<string, unknown> {
  const plain = toPlain(doc);
  if (!isPlainObject(plain)) throw new FundaUsageError(`${where} must be a plain object.`);
  return plain;
}

const UPDATE_KEYS = ['set', 'unset', 'inc'] as const;

/** A new object holding only set / unset / inc; the caller's object is never spread into a request body. */
function plainUpdateOps(ops: unknown): UpdateOps {
  const plain = toPlain(ops);
  if (!isPlainObject(plain)) throw new FundaUsageError('The update must be an object with set, unset or inc.');
  for (const key of Object.keys(plain)) {
    if (!(UPDATE_KEYS as readonly string[]).includes(key)) {
      throw new FundaUsageError(`An update takes only set, unset and inc; "${key}" is not one of them.`);
    }
  }
  const body: Record<string, unknown> = {};
  for (const key of UPDATE_KEYS) if (plain[key] !== undefined) body[key] = plain[key];
  return body as UpdateOps;
}

export class Collection<T = Record<string, unknown>> {
  constructor(
    private readonly request: RequestFn,
    readonly name: string,
  ) {}

  /** Throws FundaError `not_found` when there is no such document. */
  async get(id: string, options?: CallOptions): Promise<FundaDoc<T>> {
    const path = docPath(this.name, id);
    return (await this.request({ method: 'GET', path, signal: options?.signal })) as FundaDoc<T>;
  }

  /** Adds one document, or several in one transaction when given an array. */
  add(doc: T, options?: CallOptions): Promise<FundaDoc<T>>;
  add(docs: T[], options?: CallOptions): Promise<{ items: FundaDoc<T>[] }>;
  async add(doc: T | T[], options?: CallOptions): Promise<unknown> {
    const body = Array.isArray(doc)
      ? doc.map((item, index) => plainDocument(item, `Document ${index}`))
      : plainDocument(doc, 'The document');
    return this.request({ method: 'POST', path: collectionPath(this.name), body, signal: options?.signal });
  }

  /** Replaces the whole document, or creates it. */
  async put(id: string, doc: T, options?: CallOptions): Promise<FundaDoc<T>> {
    const path = docPath(this.name, id);
    const body = plainDocument(doc, 'The document');
    return (await this.request({ method: 'PUT', path, body, signal: options?.signal })) as FundaDoc<T>;
  }

  async update(id: string, ops: UpdateOps, options?: CallOptions): Promise<FundaDoc<T>> {
    const path = docPath(this.name, id);
    const body = plainUpdateOps(ops);
    return (await this.request({ method: 'PATCH', path, body, signal: options?.signal })) as FundaDoc<T>;
  }

  async remove(id: string, options?: CallOptions): Promise<void> {
    const path = docPath(this.name, id);
    await this.request({ method: 'DELETE', path, signal: options?.signal });
  }
}
