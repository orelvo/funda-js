import { clip, FundaUsageError, refuseTooDeep } from './errors';

function at(path: string): string {
  return path === '' ? 'the top level' : clip(path);
}

function plain(value: unknown, path: string, ancestors: Set<object>, strict: boolean): unknown {
  // toJSON is only looked up on objects; a primitive (bigint included) is written as it is.
  if (typeof value === 'object' && value !== null) {
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') value = toJSON.call(value);
  }
  if (value instanceof Number || value instanceof String || value instanceof Boolean || value instanceof BigInt) {
    value = value.valueOf();
  }

  switch (typeof value) {
    case 'string':
    case 'boolean':
    case 'bigint':
      return value;
    case 'number':
      if (!strict) return value;
      if (!Number.isFinite(value)) {
        throw new FundaUsageError(`Cannot send ${value} at ${at(path)}: JSON has no such number.`);
      }
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        throw new FundaUsageError(
          `The integer at ${at(path)} is too large for a JavaScript number to hold exactly; pass it as a BigInt.`,
        );
      }
      return value;
    case 'object':
      break;
    default:
      return undefined; // undefined, function, symbol
  }
  if (value === null) return null;

  // Only the objects on the way down count: the same object in two branches is not a cycle.
  if (ancestors.has(value)) throw new FundaUsageError(`Circular reference at ${at(path)}.`);
  ancestors.add(value);
  let out: unknown;
  if (Array.isArray(value)) {
    out = value.map((item, index) => plain(item, `${path}[${index}]`, ancestors, strict) ?? null);
  } else {
    // No prototype: a "__proto__" key stays an ordinary key, and nothing on the result has a toJSON.
    const object: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value)) {
      const item = plain((value as Record<string, unknown>)[key], path === '' ? key : `${path}.${key}`, ancestors, strict);
      if (item !== undefined) object[key] = item;
    }
    out = object;
  }
  ancestors.delete(value);
  return out;
}

/**
 * The plain data tree JSON.stringify would write: toJSON applied, undefined / functions / symbols dropped.
 * Objects come back as new objects without a prototype; bigint is kept.
 * Unsafe integers, NaN, Infinity and circular references throw FundaUsageError.
 */
export function toPlain(value: unknown): unknown {
  return refuseTooDeep(() => plain(value, '', new Set(), true));
}

/**
 * toPlain, except that numbers are passed through unjudged. For a filter that the filter check looks at
 * next: that check reports an unsafe integer or a NaN with its position (`issues`), which a throw from
 * here could not. Whatever it lets through still meets the strict rule when the request is written.
 */
export function toPlainForCheck(value: unknown): unknown {
  return refuseTooDeep(() => plain(value, '', new Set(), false));
}

function write(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(write).join(',')}]`;
  const members = Object.keys(value).map((key) => `${JSON.stringify(key)}:${write((value as Record<string, unknown>)[key])}`);
  return `{${members.join(',')}}`;
}

/** JSON.stringify, except that a bigint is written out digit for digit. */
export function serialize(value: unknown): string {
  const tree = toPlain(value);
  if (tree === undefined) throw new FundaUsageError('There is nothing to send: the value is undefined, a function or a symbol.');
  return refuseTooDeep(() => write(tree));
}
