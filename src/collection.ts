import type { RequestFn } from './request';

export class Collection<T = Record<string, unknown>> {
  constructor(
    readonly request: RequestFn,
    readonly name: string,
  ) {}
}
