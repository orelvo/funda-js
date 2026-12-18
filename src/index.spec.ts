import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type {
  AggregateParams,
  AggregateResult,
  Batch,
  BatchOpResult,
  BatchResult,
  CallOptions,
  Comparison,
  CondOptions,
  FundaPage,
  FundaSort,
  FundaTypeMismatch,
  Query,
  QueryBody,
  Collection,
  Funda,
  FundaCondition,
  FundaDataType,
  FundaDoc,
  FundaFieldError,
  FundaFilterGroup,
  FundaIssue,
  FundaOptions,
  PutOptions,
  UpdateOps,
  WriteOptions,
} from './index';
import * as api from './index';

it('exports exactly the public names', () => {
  expect(Object.keys(api).sort()).toEqual([
    ...['FundaError', 'FundaUsageError', 'VERSION', 'and', 'cond', 'createFunda', 'nor', 'not', 'or'],
  ]);
});

it('VERSION is the version in package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  expect(api.VERSION).toBe(pkg.version);
});

it('exports the public types', () => {
  // Compiles only if every type is exported; `pnpm typecheck` is the real assertion.
  type Ticket = { title: string };
  const options: FundaOptions = { url: 'https://funda.example', key: 'fk_anon_test_x' };
  const funda: Funda = api.createFunda(options);
  const tickets: Collection<Ticket> = funda.collection<Ticket>('tickets');
  const condition: FundaCondition = { field: 'status', operator: 'eq', value: 'open' };
  const group: FundaFilterGroup = { logic: 'and', filters: [condition] };
  const dataType: FundaDataType = 'numeric';
  const call: CallOptions = {};
  const write: WriteOptions = { ...call, if: group, ifVersion: 1 };
  const put: PutOptions = { ifAbsent: true };
  const ops: UpdateOps = { set: { title: 'x' } };
  const issue: FundaIssue = { path: 'if.filters[0].operator', kind: 'unsupported', message: 'm' };
  const field: FundaFieldError = { path: 'title', code: 'wrong_type', message: 'm' };
  const read = (doc: FundaDoc<Ticket>): string => doc.data.title;
  const comparison: Comparison = '>=';
  const condOptions: CondOptions = { type: 'date' };
  const sort: FundaSort = { field: 'due', direction: 'asc', nulls: 'last' };
  const body: QueryBody = { where: group, sort: [sort], limit: 1 };
  const query: Query<Ticket> = tickets.where('due', comparison, '2026-12-31', condOptions);
  const mismatch: FundaTypeMismatch = { field: 'cost', expected: 'number', count: 3 };
  const firstTitle = (page: FundaPage<Ticket>): string | undefined => page.items[0]?.data.title;
  const params: AggregateParams = { group_by: 'status', measures: { n: 'count' } };
  const total = (result: AggregateResult): number | null | undefined => result.groups[0]?.values.n;
  const batch: Batch = funda.batch();
  const opResult: BatchOpResult = { id: 't1', version: 2 };
  const batchResult: BatchResult = { ok: true, results: [opResult] };
  expect([tickets.name, dataType, write, put, ops, issue, field, typeof read]).toHaveLength(8);
  expect([body, query, mismatch, typeof firstTitle, params, typeof total, batch, batchResult]).toHaveLength(8);
  expect(api.and(api.cond('a', '=', 1), api.or(), api.not(), api.nor()).filters).toHaveLength(4);
});
