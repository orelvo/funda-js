// The local filter check. It catches what is certainly wrong before anything is sent; the server stays
// the judge of the rest (limits, declared field types, operator and type combinations).
import {
  JSONB_ARRAY_OPERATORS_BY_ELEMENT,
  JSONB_OBJECT_OPERATORS,
  JSONB_OPERATORS_BY_TYPE,
  validateJsonbFilter,
} from '@orelvo/jsonb-query';
import { clip, FundaUsageError, refuseTooDeep, type FundaIssue } from './errors';

/** Every operator name that exists for some type. `elemmatch` is in none of the three exported tables. */
const KNOWN_OPERATORS = new Set<string>([
  ...Object.values(JSONB_OPERATORS_BY_TYPE).flatMap((names) => [...names]),
  ...Object.values(JSONB_ARRAY_OPERATORS_BY_ELEMENT).flatMap((names) => [...names]),
  ...JSONB_OBJECT_OPERATORS,
  'elemmatch',
]);
const TYPE_NAMES = ['string', 'numeric', 'date', 'boolean', 'object', 'array'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Step 1: operator names. A name that exists nowhere is a typo; one that is not a string is malformed. */
function walkGroup(group: unknown, path: string, issues: FundaIssue[]): void {
  if (!isObject(group) || !Array.isArray(group.filters)) return; // the validator reports the shape
  group.filters.forEach((node: unknown, index: number) => {
    const at = `${path}${path === '' ? '' : '.'}filters[${index}]`;
    if (!isObject(node)) return;
    if ('logic' in node) return walkGroup(node, at, issues);
    const { operator } = node;
    if (typeof operator !== 'string') {
      issues.push({ kind: 'invalid', path: `${at}.operator`, message: 'operator must be a string' });
    } else if (!KNOWN_OPERATORS.has(operator)) {
      issues.push({ kind: 'unsupported', path: `${at}.operator`, message: 'there is no such operator' });
    } else if (operator === 'elemmatch') {
      walkGroup(node.filters, `${at}.filters`, issues);
    }
  });
}

/** Issues with `path` written the way the server writes it: `<prefix>.filters[1].operator`. */
export function checkFilter(group: unknown, prefix: string): FundaIssue[] {
  return refuseTooDeep(() => findIssues(group, prefix));
}

function findIssues(group: unknown, prefix: string): FundaIssue[] {
  const issues: FundaIssue[] = [];
  walkGroup(group, '', issues);

  // Step 2: the shared validator, with no limits. Its "this type has no such operator" findings are
  // dropped: the type may come from a field declaration only the server knows.
  const result = validateJsonbFilter(group, { dataTypeOptional: true, rejectUnknownKeys: true });
  if (!result.ok) {
    // A Set, not a search through the list: a filter can be wrong in a hundred thousand places.
    const seen = new Set(issues.map((issue) => issue.kind + '\u0000' + issue.path));
    for (const { kind, path, message } of result.issues) {
      if (kind === 'unsupported' && path.endsWith('.operator')) continue;
      if (seen.has(kind + '\u0000' + path)) continue;
      seen.add(kind + '\u0000' + path);
      // The validator quotes unknown keys in its message and its path; those are the caller's text.
      issues.push({ kind, path: clip(path), message: clip(message) });
    }
  }
  for (const issue of issues) issue.path = issue.path === '' ? prefix : `${prefix}.${issue.path}`;
  return issues;
}

/** Checks the values of field, direction, dataType and nulls. Other keys and the count are left to the server. */
export function checkSort(sort: unknown): FundaIssue[] {
  if (!Array.isArray(sort)) return [{ kind: 'invalid', path: 'sort', message: 'sort must be an array' }];
  const issues: FundaIssue[] = [];
  sort.forEach((item: unknown, index: number) => {
    const at = `sort[${index}]`;
    if (!isObject(item)) return void issues.push({ kind: 'invalid', path: at, message: 'a sort entry must be an object' });
    const { field, direction, dataType, nulls } = item;
    if (typeof field !== 'string' || field === '') {
      issues.push({ kind: 'invalid', path: `${at}.field`, message: 'field must be a non-empty string' });
    }
    if (direction !== undefined && direction !== 'asc' && direction !== 'desc') {
      issues.push({ kind: 'invalid', path: `${at}.direction`, message: 'direction must be asc or desc' });
    }
    if (dataType !== undefined && !TYPE_NAMES.includes(dataType as string)) {
      issues.push({ kind: 'unsupported', path: `${at}.dataType`, message: `dataType must be one of ${TYPE_NAMES.join(', ')}` });
    }
    if (nulls !== undefined && nulls !== 'first' && nulls !== 'last') {
      issues.push({ kind: 'invalid', path: `${at}.nulls`, message: 'nulls must be first or last' });
    }
  });
  return issues;
}

/** How many issues an error carries at most; the message says how many more there were. */
export const ISSUE_CAP = 100;

function assertNone(what: string, issues: FundaIssue[]): void {
  const first = issues[0];
  if (!first) return;
  const more = issues.length > ISSUE_CAP ? ` (${ISSUE_CAP} issues are listed; there are ${issues.length - ISSUE_CAP} more)` : '';
  throw new FundaUsageError(
    `The ${what} is not valid: ${first.path}: ${first.message}${more}. Nothing was sent.`,
    issues.slice(0, ISSUE_CAP),
  );
}

export function assertFilter(group: unknown, prefix: string): void {
  assertNone('filter', checkFilter(group, prefix));
}

export function assertSort(sort: unknown): void {
  assertNone('sort', checkSort(sort));
}
