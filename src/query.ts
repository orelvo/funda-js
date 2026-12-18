import { dayRange } from '@orelvo/data-transform';
import { assertFilter, assertSort } from './check';
import type { CallOptions, FundaDoc } from './collection';
import { badResponse, clip, FundaUsageError } from './errors';
import type { RequestFn } from './request';
import { toPlainForCheck } from './serialize';
import { checkTypeName, cond, type Comparison, type CondOptions } from './tree';
import { collectionPath } from './url';
import type { FundaCondition, FundaDataType, FundaFilterGroup } from './write-options';

export interface FundaSort {
  field: string;
  direction?: 'asc' | 'desc';
  dataType?: FundaDataType;
  nulls?: 'first' | 'last';
}

export interface QueryState {
  readonly nodes: ReadonlyArray<FundaCondition | FundaFilterGroup>;
  readonly sort: ReadonlyArray<FundaSort>;
  readonly limit?: number;
  readonly mine: boolean;
  readonly checkTypes: boolean;
}

/** The body of `POST /docs/v1/{collection}/query`. Key names are the server's. */
export interface QueryBody {
  where?: FundaFilterGroup;
  mine?: true;
  sort?: FundaSort[];
  limit?: number;
  after?: string;
  count?: true;
  check_types?: true;
}

/** What a query needs from the collection it was started on. */
export interface QueryContext {
  readonly request: RequestFn;
  /** The collection name, already checked. */
  readonly name: string;
  /** Called with every page that comes back (the opt-in type mismatch warning). */
  readonly onPage?: (collection: string, page: Record<string, unknown>) => void;
}

/** One entry of the server's `type_mismatch`; the keys are the server's and are returned as sent. */
export interface FundaTypeMismatch {
  field: string;
  expected: string;
  count?: number | null;
  some?: true;
  capped?: true;
  checked?: false;
  as_of?: string;
  sample_ids?: string[];
  [key: string]: unknown;
}

/** A page of a query: the server's reply as sent, plus `nextPage()`, which is not enumerable. */
export interface FundaPage<T> {
  items: FundaDoc<T>[];
  next: string | null;
  count?: number;
  /** Only present, and `true`, when the count stopped at 10,000. */
  count_capped?: true;
  array_limit?: true;
  type_mismatch?: FundaTypeMismatch[];
  needs_index_when_large?: boolean;
  [key: string]: unknown;
  /** The next page, or `null` after the last one. Sends the same query without `count` and `check_types`. */
  nextPage(options?: CallOptions): Promise<FundaPage<T> | null>;
}

/** The body of `POST /docs/v1/{collection}/aggregate`. Key names are the server's. */
export interface AggregateParams {
  where?: FundaFilterGroup;
  mine?: boolean;
  /** A field path, or a date field cut into day, week or month buckets in a time zone. Leave out for one total. */
  group_by?: string | { field: string; bucket: 'day' | 'week' | 'month'; tz?: string };
  /** 1 to 10 named measures: `'count'`, or one of sum / avg / min / max over a numeric field. */
  measures: Record<string, 'count' | { sum: string } | { avg: string } | { min: string } | { max: string }>;
}

export interface AggregateResult {
  /** Ordered by `key`; the group without a value has `key: null` and comes last. */
  groups: Array<{ key: string | number | boolean | null; values: Record<string, number | null> }>;
  [key: string]: unknown;
}

const AGGREGATE_KEYS = ['where', 'mine', 'group_by', 'measures'];
const MEASURE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Only the three things worth catching locally: how many, how they are named, and the shape of each. */
function checkMeasures(measures: unknown): void {
  const names = isObject(measures) ? Object.keys(measures) : [];
  if (names.length < 1 || names.length > 10) {
    throw new FundaUsageError('measures must be an object with 1 to 10 named measures.');
  }
  for (const name of names) {
    if (!MEASURE_NAME.test(name)) {
      throw new FundaUsageError(`"${clip(name)}" cannot be a measure name: use letters, digits and _, not starting with a digit, at most 63.`);
    }
    const value = (measures as Record<string, unknown>)[name];
    if (value !== 'count' && !(isObject(value) && Object.keys(value).length === 1)) {
      throw new FundaUsageError(`The measure "${clip(name)}" must be 'count' or an object with one key, such as { sum: 'field' }.`);
    }
  }
}

/** @internal Pure: assembles the body key by key from the query state and the parameters. Checks nothing. */
export function buildAggregateBody(state: QueryState, params: AggregateParams): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const where = mergeWhere(state.nodes) ?? params.where;
  if (where !== undefined) body.where = where;
  if (state.mine || params.mine === true) body.mine = true;
  if (params.group_by !== undefined) body.group_by = params.group_by;
  body.measures = params.measures;
  return body;
}

const MINE_NEEDS_MEMBER = 'needs a signed-in member, and a direct connection (url and key) has none.';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Sends one query body (already checked) and hangs `nextPage` on the reply. */
async function send<T>(context: QueryContext, body: QueryBody, signal: AbortSignal | undefined): Promise<FundaPage<T>> {
  const path = collectionPath(context.name) + '/query';
  const reply = await context.request({ method: 'POST', path, body, signal });
  if (!isObject(reply) || !Array.isArray(reply.items)) throw badResponse(200);

  context.onPage?.(context.name, reply);

  const next = reply.next;
  const nextPage = async (options?: CallOptions): Promise<FundaPage<T> | null> => {
    // An empty cursor is no cursor: sending it would fetch the first page again, for ever.
    if (typeof next !== 'string' || next === '') return null;
    // The same query, minus what the server only does for a first page, plus the cursor.
    const following: Record<string, unknown> = {};
    for (const key of Object.keys(body)) {
      if (key !== 'count' && key !== 'check_types' && key !== 'after') following[key] = (body as Record<string, unknown>)[key];
    }
    following.after = next;
    return send<T>(context, following as QueryBody, options?.signal);
  };
  // Not enumerable: JSON.stringify(page) and Object.keys(page) still show the server's reply only.
  Object.defineProperty(reply, 'nextPage', { value: nextPage, enumerable: false });
  return reply as unknown as FundaPage<T>;
}

/** `collection.query(body)`: a body written by hand. Made plain, checked like a chained query, then sent. */
/**
 * Makes the caller's object plain, and refuses when a key it gave does not survive: a value that is a
 * function, a symbol, or an object whose toJSON returns undefined is dropped by the conversion, and a
 * dropped `where` would quietly turn a filtered request into an unfiltered one.
 */
function plainKeepingKeys(raw: unknown, what: string): unknown {
  // With a toJSON of its own the object is replaced as a whole; its keys are then those of the plain copy.
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || typeof (raw as { toJSON?: unknown }).toJSON === 'function') {
    return toPlainForCheck(raw);
  }
  // Each key is read once, here; the copy is what gets converted, checked and sent.
  const given: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    Object.defineProperty(given, key, { value: (raw as Record<string, unknown>)[key], enumerable: true, writable: true, configurable: true });
  }
  const plain = toPlainForCheck(given);
  if (!isObject(plain)) return plain;
  for (const key of Object.keys(given)) {
    if (given[key] !== undefined && !Object.hasOwn(plain, key)) {
      throw new FundaUsageError(`${what}: "${clip(key)}" is not plain data once its toJSON is applied, so it cannot be sent.`);
    }
  }
  return plain;
}

export async function sendRawQuery<T>(context: QueryContext, raw: QueryBody, options?: CallOptions): Promise<FundaPage<T>> {
  const signal = options?.signal;
  // Plain first: every check below, and the request, see this one copy (a toJSON cannot swap the body afterwards).
  const body = plainKeepingKeys(raw, 'query()');
  if (!isObject(body)) throw new FundaUsageError('query() takes the query body as an object.');
  if (body.mine !== undefined && body.mine !== false) throw new FundaUsageError(`mine ${MINE_NEEDS_MEMBER}`);
  return send<T>(context, checked(body as QueryBody), signal);
}

export const EMPTY_STATE: QueryState = { nodes: [], sort: [], mine: false, checkTypes: false };

/** The chained conditions as one group: none, the only tree as it is, or everything side by side under `and`. */
function mergeWhere(nodes: QueryState['nodes']): FundaFilterGroup | undefined {
  const [first] = nodes;
  if (first === undefined) return undefined;
  if (nodes.length === 1 && 'logic' in first) return first;
  return { logic: 'and', filters: [...nodes] };
}

/** Pure: state in, body out. Checks nothing. A fresh copy every time, so no caller can reach into the state. */
export function buildBody(state: QueryState): QueryBody {
  const body: QueryBody = {};
  const where = mergeWhere(state.nodes);
  if (where !== undefined) body.where = where;
  if (state.mine) body.mine = true;
  if (state.sort.length > 0) body.sort = [...state.sort];
  if (state.limit !== undefined) body.limit = state.limit;
  if (state.checkTypes) body.check_types = true;
  return toPlainForCheck(body) as QueryBody;
}

/** An immutable query: every chained call returns a new one and leaves this one as it was. */
export class Query<T = Record<string, unknown>> {
  constructor(
    protected readonly context: QueryContext,
    protected readonly state: QueryState = EMPTY_STATE,
  ) {}

  private with(change: Partial<QueryState>): Query<T> {
    return new Query<T>(this.context, { ...this.state, ...change });
  }

  /** Adds a condition; several calls are joined with "and". A whole tree can be given instead. */
  where(field: string, comparison: Comparison, value?: unknown, options?: CondOptions): Query<T>;
  where(tree: FundaCondition | FundaFilterGroup): Query<T>;
  where(first: string | FundaCondition | FundaFilterGroup, ...rest: unknown[]): Query<T> {
    if (typeof first !== 'string' && (typeof first !== 'object' || first === null || Array.isArray(first))) {
      throw new FundaUsageError('where() takes a field, a comparison and a value, or one condition or group.');
    }
    const given = typeof first === 'string' ? cond(first, rest[0] as Comparison, rest[1], rest[2] as CondOptions | undefined) : first;
    // Kept as plain data from here on: toJSON, getters and proxies are read now, once, and what is
    // checked before sending is this copy, which is also what is sent. Later changes to the caller's tree do not reach it.
    const node = toPlainForCheck(given);
    if (!isObject(node)) throw new FundaUsageError('The condition given to where() is not an object once its toJSON is applied.');
    return this.with({ nodes: [...this.state.nodes, node as unknown as FundaCondition | FundaFilterGroup] });
  }

  /**
   * One calendar day in a time zone, for a `datetime` field: from that day's start (inclusive) to the
   * next day's start (exclusive), both as UTC moments. A `date` field is compared with the date string instead.
   */
  whereDay(field: string, day: string, timeZone: string): Query<T> {
    // Checked here, not left to dayRange: with an undefined time zone it would quietly use the machine's.
    if (typeof day !== 'string' || day === '' || typeof timeZone !== 'string' || timeZone === '') {
      throw new FundaUsageError('whereDay() takes a day as YYYY-MM-DD and an IANA time zone name.');
    }
    let range: { start: string; end: string };
    try {
      range = dayRange(day, timeZone);
    } catch {
      throw new FundaUsageError('whereDay() needs an existing day as YYYY-MM-DD and a known IANA time zone name.');
    }
    return this.where(field, '>=', range.start).where(field, '<', range.end);
  }

  /** `type` is needed when the field is not declared: a sort has no value to tell the type from. */
  orderBy(
    field: string,
    direction: 'asc' | 'desc' = 'asc',
    options?: { type?: FundaDataType; nulls?: 'first' | 'last' },
  ): Query<T> {
    if (typeof field !== 'string' || field === '') throw new FundaUsageError('The field to order by must be a non-empty string.');
    if (direction !== 'asc' && direction !== 'desc') throw new FundaUsageError('The direction must be asc or desc.');
    const entry: FundaSort = { field, direction };
    const type = options?.type;
    const nulls = options?.nulls;
    if (type !== undefined) {
      checkTypeName(type);
      entry.dataType = type;
    }
    if (nulls !== undefined) {
      if (nulls !== 'first' && nulls !== 'last') throw new FundaUsageError('nulls must be first or last.');
      entry.nulls = nulls;
    }
    return this.with({ sort: [...this.state.sort, entry] });
  }

  /** At least 1. The upper bound is the server's. */
  limit(n: number): Query<T> {
    if (!Number.isSafeInteger(n) || n < 1) throw new FundaUsageError('limit must be an integer of at least 1.');
    return this.with({ limit: n });
  }

  /**
   * Asks the server to count, right now, the stored values whose type does not fit this query's
   * conditions; the reply's `type_mismatch` then has current numbers. First page only.
   */
  checkTypes(): Query<T> {
    return this.with({ checkTypes: true });
  }

  /** Only documents the signed-in member created. Not available on a direct connection. */
  mine(): Query<T> {
    // shortcut: this version only has direct connections, which have no member; the same-site
    // connection only has to change this check (state.mine and buildBody are already in place).
    throw new FundaUsageError(`mine() ${MINE_NEEDS_MEMBER}`);
  }

  /** Runs the query. With `{ count: true }` the page also has `count` (and `count_capped` at 10,000). */
  async list(options?: CallOptions & { count?: boolean }): Promise<FundaPage<T>> {
    const body = this.toCheckedBody();
    const signal = options?.signal;
    if (options?.count) body.count = true;
    return send<T>(this.context, body, signal);
  }

  /**
   * How many documents match, up to 10,000 (`capped` is true from there on).
   * The server has no count-only request, so this fetches one document and drops it.
   */
  async count(options?: CallOptions): Promise<{ count: number; capped: boolean }> {
    // Only the filter matters for a count; a sort could even be refused for a field without a declared type.
    const { where, mine } = this.toCheckedBody();
    const body: QueryBody = {};
    if (where !== undefined) body.where = where;
    if (mine) body.mine = true;
    body.count = true;
    body.limit = 1;
    // A count is not a page of results: no type mismatch warning for it.
    const quiet = { request: this.context.request, name: this.context.name };
    const page = await send<T>(quiet, body, options?.signal);
    if (!Number.isSafeInteger(page.count) || (page.count as number) < 0) throw badResponse(200);
    return { count: page.count as number, capped: page.count_capped === true };
  }

  /**
   * Groups and totals on the server. Uses this query's conditions (or `params.where`, not both).
   * Not for a query with `orderBy()`, `limit()` or `checkTypes()`: the server refuses those keys here.
   */
  async aggregate(params: AggregateParams, options?: CallOptions): Promise<AggregateResult> {
    const { state } = this;
    const unusable = state.sort.length > 0 ? 'orderBy()' : state.limit !== undefined ? 'limit()' : state.checkTypes ? 'checkTypes()' : '';
    if (unusable !== '') throw new FundaUsageError(`aggregate() cannot be used on a query with ${unusable}.`);
    const signal = options?.signal;
    // Plain first: the checks below, and the request, all see this one copy of the parameters.
    const plain = plainKeepingKeys(params, 'aggregate()');
    if (!isObject(plain)) throw new FundaUsageError('aggregate() takes { measures, group_by?, where?, mine? }.');
    for (const key of Object.keys(plain)) {
      // Refused rather than dropped: the server answers 400 for other keys, and dropping one silently is worse.
      if (!AGGREGATE_KEYS.includes(key)) throw new FundaUsageError(`aggregate() does not take "${clip(key)}"; only ${AGGREGATE_KEYS.join(', ')}.`);
    }
    const { where, mine, group_by, measures } = plain as unknown as AggregateParams;
    if (mine !== undefined && mine !== false) throw new FundaUsageError(`mine ${MINE_NEEDS_MEMBER}`);
    if (where !== undefined && state.nodes.length > 0) {
      throw new FundaUsageError('aggregate() got a where both from the query and from its parameters; give one.');
    }
    checkMeasures(measures);

    const body = buildAggregateBody(state, { where, mine, group_by, measures });
    if (body.where !== undefined) assertFilter(body.where, 'where');
    const path = collectionPath(this.context.name) + '/aggregate';
    const reply = await this.context.request({ method: 'POST', path, body, signal });
    if (!isObject(reply) || !Array.isArray(reply.groups)) throw badResponse(200);
    return reply as AggregateResult;
  }

  /** @internal */
  toBody(): QueryBody {
    return buildBody(this.state);
  }

  /** @internal The body, after the local filter and sort checks. */
  toCheckedBody(): QueryBody {
    return checked(this.toBody());
  }
}

/** Throws FundaUsageError with `issues` when the filter or the sort is certainly wrong. */
export function checked(body: QueryBody): QueryBody {
  if (body.where !== undefined) assertFilter(body.where, 'where');
  if (body.sort !== undefined) assertSort(body.sort);
  return body;
}
