# @orelvo/funda-js

JavaScript client for Funda's document API (`/docs/v1`). Runs in browsers that support ES2023 and in Node 22 or later. No runtime dependencies.

**Status: direct connections can read and write documents.** Queries and batches land in the next pull request. Nothing is published to npm yet.

## Usage

```js
import { createFunda } from '@orelvo/funda-js';

const funda = createFunda({ url: 'https://funda.example', key: '<anon key>' });
const tickets = funda.collection('tickets');

const added = await tickets.add({ title: 'printer jam', status: 'open' });
const ticket = await tickets.get(added.id);
// ticket = { id, version, created_at, updated_at, mine, data: { title, status } }

await tickets.update(ticket.id, { set: { status: 'done' } }, { ifVersion: ticket.version });
await tickets.put('fixed-id', { title: 'first' }, { ifAbsent: true });
await tickets.remove(ticket.id);
```

- Writes send the bare document; what comes back has your content under `.data`.
- In a browser only an anon key (`fk_anon_...`) is accepted. The key is sent in the `apikey` header and nowhere else.
- Conditional writes: `put`, `update` and `remove` take `{ if, ifVersion }`, and `put` also takes `{ ifAbsent: true }`. The `if` condition needs server support (until the server has it, the call fails with a `FundaError` whose `code` is `not_implemented`); the version condition (`ifVersion`) and `ifAbsent` work today.
- A document cannot have a top-level `if` or `if_version` key.
- Integers beyond 2^53 must be passed as `BigInt`; an unsafe integer is refused before anything is sent.
- Server errors throw `FundaError` (`code`, `status`, `body`, ...); calls refused locally throw `FundaUsageError`. `createFunda()` and `funda.collection()` throw it synchronously; the collection methods are `async`, so there it arrives as a rejected promise. Nothing is retried, and there is no built-in timeout: pass `{ signal }`.

## Development

```bash
pnpm install
pnpm check   # typecheck, test, build, check the bundles
```

## Releases

- Add a changeset with `pnpm changeset:add`. Never run `changeset version` or `changeset publish` locally.
- GitHub Actions opens a "Version Packages" pull request. Merging it packs the package and waits for approval on the `npm-publish` environment before publishing.
- The package stays `"private": true` until its first release is ready. Removing that flag is what opens it for publishing.

## Licence

ISC
