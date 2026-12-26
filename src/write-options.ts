import { assertFilter } from './check';
import type { CallOptions, UpdateOps } from './collection';
import { clip, FundaUsageError } from './errors';
import { toPlain } from './serialize';

export type FundaDataType = 'string' | 'numeric' | 'date' | 'boolean' | 'object' | 'array';

export interface FundaCondition {
  field: string;
  operator: string;
  value?: unknown;
  dataType?: FundaDataType;
  elementType?: Exclude<FundaDataType, 'array'>;
  filters?: FundaFilterGroup;
}

export interface FundaFilterGroup {
  logic: 'and' | 'or' | 'not' | 'nor';
  filters: Array<FundaCondition | FundaFilterGroup>;
}

export interface WriteOptions extends CallOptions {
  /** Write only if the stored document meets this condition. If it does not, nothing is written: 409 `condition_failed`. */
  if?: FundaCondition | FundaFilterGroup;
  /** Write only if the stored document is at this version. */
  ifVersion?: number | bigint;
}

export interface PutOptions extends WriteOptions {
  /** Create only; fails with 412 `exists` when the document is already there. Cannot be combined with the other two. */
  ifAbsent?: boolean;
}

/** The server reads these two top-level keys of a write body as control keys, so a document cannot have them. */
const RESERVED = ['if', 'if_version'];
const UPDATE_KEYS = ['set', 'unset', 'inc'] as const;
const OPTION_KEYS = ['signal', 'if', 'ifVersion', 'ifAbsent'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The condition as plain data, always a group. toJSON is applied here, once, and the checks run on the
 * result, which is what gets sent: a toJSON on the condition cannot empty it after it was checked.
 * The server refuses an empty group (400), so it is refused here too.
 */
export function toIfGroup(input: FundaCondition | FundaFilterGroup): FundaFilterGroup {
  const plain = toPlain(input);
  if (!isPlainObject(plain)) throw new FundaUsageError('if must be a condition or a group of conditions.');
  if (!('logic' in plain)) return { logic: 'and', filters: [plain as unknown as FundaCondition] };
  if (!Array.isArray(plain.filters) || plain.filters.length === 0) {
    throw new FundaUsageError('if cannot be an empty group: it would be a write without a condition.');
  }
  return plain as unknown as FundaFilterGroup;
}

/**
 * The document as plain data: toJSON already applied, no reserved top-level key.
 * Only the returned object is used afterwards, never `doc` itself: control keys are added to it
 * key by key, so a toJSON on the document cannot replace the body and drop them.
 */
export function plainDocument(doc: unknown, where: string): Record<string, unknown> {
  const plain = toPlain(doc);
  if (!isPlainObject(plain)) throw new FundaUsageError(`${where} must be a plain object.`);
  for (const key of RESERVED) {
    if (Object.hasOwn(plain, key)) {
      throw new FundaUsageError(`${where} cannot have a top-level "${key}" key: the server reads it as a write condition.`);
    }
  }
  return plain;
}

function checkPaths(kind: string, paths: string[]): void {
  for (const path of paths) {
    if (RESERVED.includes(path.split('.')[0]!)) {
      throw new FundaUsageError(`${kind} cannot touch "${clip(path)}": the top-level names if and if_version are reserved.`);
    }
  }
}

/** A new object holding only set / unset / inc; the caller's object is never spread into a request body. */
export function plainUpdateOps(ops: unknown): UpdateOps {
  const plain = toPlain(ops);
  if (!isPlainObject(plain)) throw new FundaUsageError('The update must be an object with set, unset or inc.');
  for (const key of Object.keys(plain)) {
    if (!(UPDATE_KEYS as readonly string[]).includes(key)) {
      throw new FundaUsageError(`An update takes only set, unset and inc; "${clip(key)}" is not one of them.`);
    }
  }
  // The shapes are checked first, so that every path in all three goes through the reserved-name check.
  for (const key of ['set', 'inc'] as const) {
    const paths = plain[key];
    if (paths === undefined) continue;
    if (!isPlainObject(paths)) throw new FundaUsageError(`${key} must be an object of path: value pairs.`);
    checkPaths(key, Object.keys(paths));
  }
  const { unset } = plain;
  if (unset !== undefined) {
    if (!Array.isArray(unset) || !unset.every((path) => typeof path === 'string')) {
      throw new FundaUsageError('unset must be an array of paths (strings).');
    }
    checkPaths('unset', unset);
  }

  const body: Record<string, unknown> = {};
  for (const key of UPDATE_KEYS) if (plain[key] !== undefined) body[key] = plain[key];
  return body as UpdateOps;
}

export interface Control {
  /** The control keys to add, one by one, at the top level of a write body. Empty when no condition was asked for. */
  body: { if?: FundaFilterGroup; if_version?: number | bigint };
  ifAbsent: boolean;
  signal: AbortSignal | undefined;
}

/**
 * Reads each option exactly once; callers use the result and never go back to `options`.
 * The condition is checked here under `ifPrefix`; a batch passes null and checks it on commit instead,
 * when it knows the position of the op.
 */
export function controlKeys(
  options: PutOptions | undefined,
  allowIfAbsent = false,
  ifPrefix: string | null = 'if',
): Control {
  const control: Control = { body: {}, ifAbsent: false, signal: undefined };
  if (options === undefined) return control;
  // A plain object only: an array or a Map has no option keys, and would pass as "no condition".
  const proto: unknown = typeof options === 'object' && options !== null ? Object.getPrototypeOf(options) : undefined;
  if (proto !== Object.prototype && proto !== null) throw new FundaUsageError('The options must be a plain object.');
  for (const key of Object.keys(options)) {
    // Refused rather than ignored: a misspelt ifVersion would otherwise become an unconditional write.
    if (!OPTION_KEYS.includes(key)) throw new FundaUsageError(`"${clip(key)}" is not a write option.`);
  }

  const condition = options.if;
  const ifVersion = options.ifVersion;
  const ifAbsent = options.ifAbsent;
  control.signal = options.signal;
  if (condition !== undefined) {
    control.body.if = toIfGroup(condition);
    if (ifPrefix !== null) assertFilter(control.body.if, ifPrefix);
  }
  if (ifVersion !== undefined) {
    const valid = typeof ifVersion === 'bigint' ? ifVersion > 0n : Number.isSafeInteger(ifVersion) && ifVersion > 0;
    if (!valid) throw new FundaUsageError('ifVersion must be a positive integer (a number or a BigInt).');
    control.body.if_version = ifVersion;
  }
  if (ifAbsent !== undefined) {
    if (!allowIfAbsent) throw new FundaUsageError('ifAbsent is only available on put.');
    if (typeof ifAbsent !== 'boolean') throw new FundaUsageError('ifAbsent must be true or false.');
    if (ifAbsent && Object.keys(control.body).length > 0) {
      throw new FundaUsageError('ifAbsent cannot be combined with if or ifVersion.');
    }
    control.ifAbsent = ifAbsent;
  }
  return control;
}
