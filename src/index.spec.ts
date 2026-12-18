import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type {
  CallOptions,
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
  expect(Object.keys(api).sort()).toEqual(['FundaError', 'FundaUsageError', 'VERSION', 'createFunda']);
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
  expect([tickets.name, dataType, write, put, ops, issue, field, typeof read]).toHaveLength(8);
});
