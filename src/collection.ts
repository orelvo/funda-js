import {
  Query,
  sendRawQuery,
  type AggregateParams,
  type AggregateResult,
  type FundaPage,
  type QueryBody,
  type QueryContext,
} from './query';
import type { RequestFn } from './request';
import type { Comparison, CondOptions } from './tree';
import { collectionPath, docPath } from './url';
import {
  controlKeys,
  plainDocument,
  plainUpdateOps,
  type FundaCondition,
  type FundaDataType,
  type FundaFilterGroup,
  type PutOptions,
  type WriteOptions,
} from './write-options';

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

export class Collection<T = Record<string, unknown>> {
  constructor(
    private readonly request: RequestFn,
    readonly name: string,
    private readonly onPage?: QueryContext['onPage'],
  ) {}

  private get context(): QueryContext {
    return { request: this.request, name: this.name, onPage: this.onPage };
  }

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
  async put(id: string, doc: T, options?: PutOptions): Promise<FundaDoc<T>> {
    const path = docPath(this.name, id);
    // The order matters: plain data first, then the control keys on top of it, one by one.
    const body: Record<string, unknown> = plainDocument(doc, 'The document');
    const { body: control, ifAbsent, signal } = controlKeys(options, true);
    if (control.if !== undefined) body.if = control.if;
    if (control.if_version !== undefined) body.if_version = control.if_version;
    const headers = ifAbsent ? ({ 'if-none-match': '*' } as const) : undefined;
    return (await this.request({ method: 'PUT', path, body, headers, signal })) as FundaDoc<T>;
  }

  async update(id: string, ops: UpdateOps, options?: WriteOptions): Promise<FundaDoc<T>> {
    const path = docPath(this.name, id);
    const body = plainUpdateOps(ops) as Record<string, unknown>;
    const { body: control, signal } = controlKeys(options);
    if (control.if !== undefined) body.if = control.if;
    if (control.if_version !== undefined) body.if_version = control.if_version;
    return (await this.request({ method: 'PATCH', path, body, signal })) as FundaDoc<T>;
  }

  /** A query on this collection with nothing set; the chained methods below start from it. */
  private start(): Query<T> {
    return new Query<T>(this.context);
  }

  /** Starts a query. See {@link Query.where}. */
  where(field: string, comparison: Comparison, value?: unknown, options?: CondOptions): Query<T>;
  where(tree: FundaCondition | FundaFilterGroup): Query<T>;
  where(...args: unknown[]): Query<T> {
    return (this.start().where as (...given: unknown[]) => Query<T>).apply(this.start(), args);
  }

  whereDay(field: string, day: string, timeZone: string): Query<T> {
    return this.start().whereDay(field, day, timeZone);
  }

  orderBy(
    field: string,
    direction?: 'asc' | 'desc',
    options?: { type?: FundaDataType; nulls?: 'first' | 'last' },
  ): Query<T> {
    return this.start().orderBy(field, direction, options);
  }

  limit(n: number): Query<T> {
    return this.start().limit(n);
  }

  mine(): Query<T> {
    return this.start().mine();
  }

  checkTypes(): Query<T> {
    return this.start().checkTypes();
  }

  list(options?: CallOptions & { count?: boolean }): Promise<FundaPage<T>> {
    return this.start().list(options);
  }

  count(options?: CallOptions): Promise<{ count: number; capped: boolean }> {
    return this.start().count(options);
  }

  /** Sends a query body written by hand (`{ where, sort, limit, ... }`, the server's key names). */
  query(body: QueryBody, options?: CallOptions): Promise<FundaPage<T>> {
    return sendRawQuery<T>(this.context, body, options);
  }

  aggregate(params: AggregateParams, options?: CallOptions): Promise<AggregateResult> {
    return this.start().aggregate(params, options);
  }

  /** Sends a body only when a condition was asked for. */
  async remove(id: string, options?: WriteOptions): Promise<void> {
    const path = docPath(this.name, id);
    const { body: control, signal } = controlKeys(options);
    const body = Object.keys(control).length > 0 ? control : undefined;
    await this.request({ method: 'DELETE', path, body, signal });
  }
}
