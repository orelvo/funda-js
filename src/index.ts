export type { Batch, BatchOpResult, BatchResult, BatchWriteOptions } from './batch';
export { createFunda } from './client';
export type { Funda, FundaOptions } from './client';
export type { CallOptions, Collection, FundaDoc, UpdateOps } from './collection';
export { FundaError, FundaUsageError } from './errors';
export type { FundaFieldError, FundaIssue } from './errors';
export type {
  AggregateParams,
  AggregateResult,
  FundaPage,
  FundaSort,
  FundaTypeMismatch,
  Query,
  QueryBody,
} from './query';
export { and, cond, nor, not, or } from './tree';
export type { Comparison, CondOptions } from './tree';
export { VERSION } from './version';
export type { FundaCondition, FundaDataType, FundaFilterGroup, PutOptions, WriteOptions } from './write-options';
