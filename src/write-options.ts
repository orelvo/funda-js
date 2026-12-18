import type { CallOptions, UpdateOps } from './collection';
import { FundaUsageError } from './errors';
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
  /** Write only if the stored document meets this condition. Needs server support (501 `not_implemented` until then). */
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

/** The server wants a group; an empty one is refused there (400), so it is refused here too. */
export function toIfGroup(input: FundaCondition | FundaFilterGroup): FundaFilterGroup {
  if (!isPlainObject(input)) throw new FundaUsageError('if must be a condition or a group of conditions.');
  if (!('logic' in input)) return { logic: 'and', filters: [input as FundaCondition] };
  if (!Array.isArray(input.filters) || input.filters.length === 0) {
    throw new FundaUsageError('if cannot be an empty group: it would be a write without a condition.');
  }
  return input as FundaFilterGroup;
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

function checkPaths(kind: string, paths: unknown): void {
  for (const path of Array.isArray(paths) ? paths : []) {
    if (typeof path === 'string' && RESERVED.includes(path.split('.')[0]!)) {
      throw new FundaUsageError(`${kind} cannot touch "${path}": the top-level names if and if_version are reserved.`);
    }
  }
}

/** A new object holding only set / unset / inc; the caller's object is never spread into a request body. */
export function plainUpdateOps(ops: unknown): UpdateOps {
  const plain = toPlain(ops);
  if (!isPlainObject(plain)) throw new FundaUsageError('The update must be an object with set, unset or inc.');
  for (const key of Object.keys(plain)) {
    if (!(UPDATE_KEYS as readonly string[]).includes(key)) {
      throw new FundaUsageError(`An update takes only set, unset and inc; "${key}" is not one of them.`);
    }
  }
  if (isPlainObject(plain.set)) checkPaths('set', Object.keys(plain.set));
  if (isPlainObject(plain.inc)) checkPaths('inc', Object.keys(plain.inc));
  checkPaths('unset', plain.unset);

  const body: Record<string, unknown> = {};
  for (const key of UPDATE_KEYS) if (plain[key] !== undefined) body[key] = plain[key];
  return body as UpdateOps;
}

/** The control keys to add, one by one, at the top level of a write body. Empty when no condition was asked for. */
export function controlKeys(
  options: PutOptions | undefined,
  allowIfAbsent = false,
): { if?: FundaFilterGroup; if_version?: number | bigint } {
  const keys: { if?: FundaFilterGroup; if_version?: number | bigint } = {};
  if (options === undefined) return keys;
  if (typeof options !== 'object' || options === null) throw new FundaUsageError('The options must be an object.');
  for (const key of Object.keys(options)) {
    // Refused rather than ignored: a misspelt ifVersion would otherwise become an unconditional write.
    if (!OPTION_KEYS.includes(key)) throw new FundaUsageError(`"${key}" is not a write option.`);
  }

  const { ifVersion, ifAbsent } = options;
  if (options.if !== undefined) keys.if = toIfGroup(options.if);
  if (ifVersion !== undefined) {
    const valid = typeof ifVersion === 'bigint' ? ifVersion > 0n : Number.isSafeInteger(ifVersion) && ifVersion > 0;
    if (!valid) throw new FundaUsageError('ifVersion must be a positive integer (a number or a BigInt).');
    keys.if_version = ifVersion;
  }
  if (ifAbsent !== undefined) {
    if (!allowIfAbsent) throw new FundaUsageError('ifAbsent is only available on put.');
    if (typeof ifAbsent !== 'boolean') throw new FundaUsageError('ifAbsent must be true or false.');
    if (ifAbsent && Object.keys(keys).length > 0) {
      throw new FundaUsageError('ifAbsent cannot be combined with if or ifVersion.');
    }
  }
  return keys;
}
