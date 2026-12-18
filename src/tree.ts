import { toDateTimeText } from '@orelvo/data-transform';
import { clip, FundaUsageError } from './errors';
import type { FundaCondition, FundaDataType, FundaFilterGroup } from './write-options';

/** The signs and short names `where()` and `cond()` take; any other string is sent as the operator name. */
export type Comparison = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'in' | 'has' | (string & {});

export interface CondOptions {
  /** Written as `dataType`. Only the six filter names: `numeric` (not `number`), `date` (not `datetime`). */
  type?: FundaDataType;
  /** For `has`, when the element type cannot be told from the value (a date string). */
  elementType?: Exclude<FundaDataType, 'array'>;
}

const TYPE_NAMES = ['string', 'numeric', 'date', 'boolean', 'object', 'array'];
/** The field-spec names people reach for, and the filter name to write instead. */
const FIELD_SPEC_NAMES: Record<string, string> = { number: 'numeric', datetime: 'date' };
const SIGNS: Record<string, string> = { '=': 'eq', '!=': 'neq', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte', in: 'terms' };
const NO_VALUE = ['exists', 'isnull', 'isnotnull', 'isempty', 'isnotempty'];

export function checkTypeName(name: unknown): asserts name is FundaDataType {
  if (typeof name === 'string' && TYPE_NAMES.includes(name)) return;
  const instead = typeof name === 'string' && Object.hasOwn(FIELD_SPEC_NAMES, name) ? FIELD_SPEC_NAMES[name] : undefined;
  throw new FundaUsageError(
    instead
      ? `"${String(name)}" is a field-spec type name; in a filter or a sort write "${instead}".`
      : `The type must be one of ${TYPE_NAMES.join(', ')}.`,
  );
}

function dateText(value: unknown): unknown {
  if (!(value instanceof Date)) return value;
  try {
    return toDateTimeText(value);
  } catch {
    throw new FundaUsageError('The Date in the condition is not a valid moment between the years 0001 and 9999.');
  }
}

/** One condition of a filter tree. Does not check the operator name; that happens before sending. */
export function cond(field: string, comparison: Comparison, value?: unknown, options?: CondOptions): FundaCondition {
  if (typeof field !== 'string' || field === '') throw new FundaUsageError('The field must be a non-empty string.');
  const type = options?.type;
  const givenElementType = options?.elementType;
  if (type !== undefined) checkTypeName(type);
  if (givenElementType !== undefined) checkTypeName(givenElementType);

  if (comparison === 'has') {
    value = dateText(value);
    const inferred = { string: 'string', number: 'numeric', bigint: 'numeric', boolean: 'boolean' }[typeof value as string];
    if (inferred === undefined) throw new FundaUsageError('has takes one scalar value (a string, a number or a boolean).');
    const elementType = givenElementType ?? (inferred as Exclude<FundaDataType, 'array'>);
    // Always written out: without it an undeclared field is compared as a scalar and quietly matches nothing.
    return { field, dataType: 'array', elementType, operator: 'eq', value };
  }

  const operator = Object.hasOwn(SIGNS, comparison) ? SIGNS[comparison]! : comparison;
  // Key order follows the server's examples: field, types, operator, value.
  const built = { field } as FundaCondition;
  if (type !== undefined) built.dataType = type;
  if (givenElementType !== undefined) built.elementType = givenElementType;
  built.operator = operator;
  if (NO_VALUE.includes(operator)) return built;
  if (value === undefined) throw new FundaUsageError(`The "${clip(String(comparison))}" comparison needs a value.`);
  built.value = Array.isArray(value) ? value.map(dateText) : dateText(value);
  return built;
}

type Node = FundaCondition | FundaFilterGroup;
const group = (logic: FundaFilterGroup['logic'], filters: Node[]): FundaFilterGroup => ({ logic, filters });

/** All of them hold. */
export const and = (...nodes: Node[]): FundaFilterGroup => group('and', nodes);
/** At least one holds. */
export const or = (...nodes: Node[]): FundaFilterGroup => group('or', nodes);
/** Not all of them hold. */
export const not = (...nodes: Node[]): FundaFilterGroup => group('not', nodes);
/** None of them holds. */
export const nor = (...nodes: Node[]): FundaFilterGroup => group('nor', nodes);
