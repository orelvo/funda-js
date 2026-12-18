import { assertFilter, assertSort } from './check';
import { FundaUsageError } from './errors';
import type { RequestFn } from './request';
import { checkTypeName, cond, type Comparison, type CondOptions } from './tree';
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
}

export const EMPTY_STATE: QueryState = { nodes: [], sort: [], mine: false, checkTypes: false };

/** The chained conditions as one group: none, the only tree as it is, or everything side by side under `and`. */
function mergeWhere(nodes: QueryState['nodes']): FundaFilterGroup | undefined {
  const [first] = nodes;
  if (first === undefined) return undefined;
  if (nodes.length === 1 && 'logic' in first) return first;
  return { logic: 'and', filters: [...nodes] };
}

/** Pure: state in, body out. Checks nothing. */
export function buildBody(state: QueryState): QueryBody {
  const body: QueryBody = {};
  const where = mergeWhere(state.nodes);
  if (where !== undefined) body.where = where;
  if (state.mine) body.mine = true;
  if (state.sort.length > 0) body.sort = [...state.sort];
  if (state.limit !== undefined) body.limit = state.limit;
  if (state.checkTypes) body.check_types = true;
  return body;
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
    let node: FundaCondition | FundaFilterGroup;
    if (typeof first === 'string') {
      node = cond(first, rest[0] as Comparison, rest[1], rest[2] as CondOptions | undefined);
    } else if (typeof first === 'object' && first !== null && !Array.isArray(first)) {
      node = first;
    } else {
      throw new FundaUsageError('where() takes a field, a comparison and a value, or one condition or group.');
    }
    return this.with({ nodes: [...this.state.nodes, node] });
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

  /** Only documents the signed-in member created. Not available on a direct connection. */
  mine(): Query<T> {
    // shortcut: this version only has direct connections, which have no member; the same-site
    // connection only has to change this check (state.mine and buildBody are already in place).
    throw new FundaUsageError('mine() needs a signed-in member, and a direct connection (url and key) has none.');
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
