# @orelvo/funda-js

JavaScript client for Funda's document API. No runtime dependencies.

- **Server:** requires a Funda server with the document door (`/docs/v1`).
- **Runtime:** Node 22 or later (22.13 to develop this package). The code is built for ES2023.
- **This version only has direct connections:** `createFunda({ url, key })`. Calling `createFunda()` without arguments (the same-site connection from a Publica page), and the `root` and `preferMember` options, are not available in this version and throw.

## What works today

- **On a server (Node) with a service key: yes.** Everything in this README is for that, unless it says otherwise.
- **Directly from a browser: no.** The Funda server is missing two things: it does not send the cross-origin (CORS) headers a browser asks for, and it gives anon keys, the only kind a browser may hold, no permission on documents. Until it has both, every request from a page fails with the code `network`.

> **Never put a service key in a browser, a page, or public code.** It can read and change every document its project environment holds, and nothing limits it to one user. Keep it on your server, in an environment variable or a secret store, and out of version control. If one gets out, revoke it in Funda.

## Quick start (Node, service key)

You need the address of the Funda data host, a service key of your project, and a declared collection named `tickets` (no fields need to be declared). A project administrator declares collections through Funda's admin API; there is no page for it yet. Without it every call fails with `collection_not_declared` (404).

```bash
npm install @orelvo/funda-js
```

Put the address and the key in a file named `.env`, and keep that file out of version control:

```bash
FUNDA_URL=https://funda.example
FUNDA_SERVICE_KEY=<service key>
```

Save this as `tickets.mjs`:

```js
import { createFunda } from '@orelvo/funda-js';

const funda = createFunda({ url: process.env.FUNDA_URL, key: process.env.FUNDA_SERVICE_KEY });
const tickets = funda.collection('tickets');
// TypeScript: funda.collection<Ticket>('tickets') types `data` as Ticket.

const added = await tickets.add({ title: 'printer jam', status: 'open', due: '2026-12-20', tags: ['urgent'] });
const ticket = await tickets.get(added.id);
// ticket = { id, version, created_at, updated_at, mine, data: { title, status, due, tags } }
console.log(ticket.version, ticket.data.title); // 1 printer jam

const page = await tickets
  .where('status', '=', 'open')
  .where('due', '<=', '2026-12-31')
  .where('tags', 'has', 'urgent')
  .orderBy('due', 'asc', { type: 'date' }) // the type is needed because `due` is not declared
  .limit(20)
  .list();
console.log(page.items.map((item) => item.data.title)); // [ 'printer jam' ]
const more = await page.nextPage(); // null after the last page

const doing = await tickets.put(ticket.id, { title: 'printer jam', status: 'doing' }); // replaces the whole document
await tickets.update(ticket.id, { set: { status: 'done' }, inc: { reopened: 1 } }, { ifVersion: doing.version });
await tickets.remove(ticket.id);
```

Run it:

```bash
node --env-file=.env tickets.mjs
```

The examples below go on from this one: they use its `funda` and `tickets`.

### What goes in and what comes out

- A write sends the bare document. What comes back wraps it: your content is under `.data`, next to the fields Funda manages (`id`, `version`, `created_at`, `updated_at`, `mine`). The client neither flattens this nor adds a layer of its own, so it is `ticket.data.title`, never `ticket.data.data`.
- Field names in replies are the server's (`created_at`, `count_capped`, `type_mismatch`, ...). Fields this version does not know are kept as they are.
- `get` throws a `FundaError` with code `not_found`; it never returns `null`. `remove` resolves to `undefined`. `add` with an array adds several documents in one transaction and resolves to `{ items: [...] }`.

### Keys

- The key is sent in the `apikey` header and nowhere else: never in a URL, an error or the console.
- A service key belongs on a server only (see the warning above). The server also refuses one that arrives with a browser's `Origin` header.
- In a browser only an anon key (`fk_anon_...`) is accepted; any other key is refused before anything is sent. "In a browser" means there is a `document` or a `WorkerGlobalScope`, so test environments such as jsdom and happy-dom, and some edge runtimes, count as browsers and refuse a service key too.
- An anon key can do nothing yet, in Node either: the server answers every request with a 404 `collection_not_declared`, and a batch with a 403. Its specification keeps anon keys narrow even once they have permissions: one document per `add` (no arrays), no `put`, `update` or `remove`, no batch, no `aggregate`, and at most 10 conditions in a query.

### Conditional writes

`put`, `update` and `remove` take `{ if, ifVersion }`; `put` also takes `{ ifAbsent: true }`.

```js
import { cond } from '@orelvo/funda-js';

const toner = await tickets.add({ title: 'toner', status: 'open', stock: 5 });
await tickets.update(toner.id, { set: { status: 'done' } }, { ifVersion: toner.version });  // 409 version_conflict if it changed since
await tickets.put('fixed-id', { title: 'first' }, { ifAbsent: true });                       // 412 exists if it is already there
await tickets.update(toner.id, { inc: { stock: -3 } }, { if: cond('stock', '>=', 3) });      // 409 condition_failed if fewer than 3 are left
```

- A condition that does not hold throws a `FundaError` and nothing is written: `version_conflict` (409) for `ifVersion`, `condition_failed` (409) for `if`, `exists` (412) for `ifAbsent`.
- `ifAbsent` cannot be combined with `if` or `ifVersion`. An option the client does not know (a misspelt `ifVerson`, say) is refused instead of being ignored.
- A document cannot have a top-level `if` or `if_version` key (the server reads them as the write condition), and `update` cannot set, unset or increment a path that starts with either name. Deeper down they are fine.

### Large integers

- To write an integer beyond 2^53, pass a `BigInt`; it is written into the request digit for digit. A plain number that large is refused before anything is sent, because JavaScript no longer holds it exactly.
- Reading is different: an integer beyond 2^53 in a reply has already lost precision (`JSON.parse` cannot hold it), in documents and in `aggregate` values alike, and the client cannot repair that. For long ids and the like, store them as strings.

## Queries

| Call | Sent as |
|---|---|
| `where(f, '=' / '!=' / '>' / '>=' / '<' / '<=', v)` | `eq`, `neq`, `gt`, `gte`, `lt`, `lte` |
| `where(f, 'in', [..])` | `terms` |
| `where(f, 'has', v)` (an array field contains the value) | an array `eq`; the element type is taken from the value |
| `where(f, 'contains', 'text')` and every other operator name | the name as given |
| `where(f, 'exists')` (also `isnull`, `isnotnull`, `isempty`, `isnotempty`) | no value needed |
| `where(tree)` | the tree as given; build one with `cond`, `and`, `or`, `not`, `nor` |

- Every chained call returns a new query; the one it was called on does not change.
- Several `where` calls are joined with "and". Mixing `where(tree)` with other `where` calls wraps everything in one more `and`, which uses up one level of the server's nesting limit.
- A `Date` value is sent as fixed-width UTC text. No `dataType` is written unless you pass `{ type }` (`has` is the exception: it always says it is an array). For a date string in an array, say so: `where('days', 'has', '2026-12-18', { elementType: 'date' })`.
- `tickets.query({ where, sort, limit })` sends a body you wrote yourself, with the server's key names.
- **Passing the local check does not mean the server will accept the query.** The client refuses what is certainly wrong (a misspelt operator, a type name that does not exist, a malformed tree) and reports where, in `error.issues`. Limits and anything that depends on how a field is declared are the server's call. Example: a field declared as `datetime` compared with a bare date (`'2026-12-24'`) passes locally and gets a 400 from the server.

### Sorting

- `orderBy(field, 'asc' | 'desc', { type, nulls })`. A sort has no value to tell the type from, so a field that is not declared needs `{ type }`.
- `type` takes the six filter names only: `string`, `numeric`, `date`, `boolean`, `object`, `array`. It is `numeric`, not `number`, and `date`, not `datetime`; the field-spec names are refused with a message that says which to use. The same goes for `where`'s `{ type }`. Sorting only makes sense for the four scalar types; the server refuses `object` and `array`.
- `{ nulls: 'first' | 'last' }` says where documents without a value go. By default they sort as the largest value.

### Counting

- `await query.count()` resolves to `{ count, capped }`. `await query.list({ count: true })` puts the same numbers on the page under the server's names: `page.count` and `page.count_capped`. Same signal, two names.
- The server counts up to 10,000. Beyond that `capped` is `true` (and `page.count_capped` appears, only then): show "10,000+", not "10000".
- The server has no count-only request, so `count()` fetches one document and drops it. It ignores `orderBy()` and `limit()`, and `checkTypes()` has no effect on it.

### Days and dates

- `whereDay(field, '2026-12-18', 'Asia/Taipei')` matches one calendar day in a time zone: from that day's start (inclusive) to the next day's start (exclusive). Use it for a `datetime` field only.
- For a `date` field compare the date strings directly: `where('due', '<=', '2026-12-31')`.

### Type mismatches

- A reply may carry `type_mismatch`: fields where some stored values do not have the type the query compares with, and are therefore never matched. The entries are returned as the server sent them.
- `checkTypes()` asks the server to count them right now, for the first page.
- `createFunda({ url, key, warnTypeMismatch: true })` prints one console warning per collection and field. It is off by default, and it is the only thing this package ever writes to the console.

### `mine()`

`mine()` (only the documents the signed-in member created) needs a member. A direct connection has none, so `mine()` and `mine: true` throw in this version.

## Batches

```js
// needs two more declared collections, items and orders
const item = await funda.collection('items').put('A12', { stock: 10 });
const result = await funda
  .batch()
  .update('items', 'A12', { inc: { stock: -3 } }, { ifVersion: item.version })
  .add('orders', { item: 'A12', qty: 3 })
  .commit();
// result = { ok: true, results: [{ id: 'A12', version: item.version + 1 }, { id: '<new id>', version: 1 }] }
```

- All of the writes happen, or none does. `add`, `put`, `update` and `remove` take the collection name first; `put`, `update` and `remove` take `{ if, ifVersion }` (no `ifAbsent` in a batch, and `add` takes one document).
- A batch can call `commit()` once. After that, whether it succeeded or failed, every method on it throws; start a new one with `funda.batch()`.
- When one write fails, `commit()` throws a `FundaError` with that write's `code` and `message`, its position in `failedIndex`, and its `fields` on a 422. The HTTP `status` is the one that write would have had on its own (403, 404, 409, 412, 422, ...), so it is not always 409.

## Grouping and totals

```js
const totals = await tickets
  .where('status', '=', 'open')
  .aggregate({ group_by: 'assignee', measures: { n: 'count', total: { sum: 'cost' } } });
// for example: totals = { groups: [{ key: 'amy', values: { n: 3, total: 120.5 } }, { key: null, values: { n: 1, total: null } }] }
```

- `aggregate({ where?, mine?, group_by?, measures })` uses the server's parameter names and returns its reply, `{ groups: [{ key, values }] }`, as sent.
- `measures` holds 1 to 10 measures you name yourself: `'count'`, or `{ sum | avg | min | max: 'field' }`. These four take number fields; the server refuses one declared as another type.
- `group_by` is a field path, or `{ field, bucket: 'day' | 'week' | 'month', tz }` for a date field (the `key` is then the first day of the bucket). Leave it out for one total.
- Give the conditions either with `where()` on the query or as `where` in the parameters, not both. A query with `orderBy()`, `limit()` or `checkTypes()` cannot be aggregated.

## Errors

Errors from the server throw `FundaError`:

| Field | Content |
|---|---|
| `code` | the server's error code, as sent; unknown codes are kept |
| `status` | the HTTP status; `undefined` when there was no reply |
| `message` | the server's message (may be empty) |
| `path`, `reason` | for a refused filter: where it is wrong (`where.filters[1]...`) and why |
| `fields` | on a 422, the server's `fields[]` as sent: `{ index?, path, code, message }` each |
| `failedIndex` | in a failed batch, which write failed |
| `retryAfter` | seconds from the `Retry-After` header; may be `undefined`, so have a default wait of your own |
| `body` | the server's error body, as sent |

- Two codes are made locally. `network`: the request got no reply. `bad_response`: there was a reply, but not the JSON this API sends. For both, on a direct connection, first check that the data host is reachable from outside: a host that is not open answers with a redirect to a sign-in page, which in a browser looks like a CORS failure. A redirect is never followed.
- Calls refused locally throw `FundaUsageError`, and nothing is sent. Where a message or an `issues[].path` repeats text you passed (an unknown key, an option name), a run of 16 or more characters is cut to its first 12 and `…`, so a key pasted in the wrong place is not printed back whole. `createFunda()`, `funda.collection()`, the chained query methods (`where`, `orderBy`, `limit`, ...) and the batch methods throw it synchronously; everything that returns a promise rejects with it. For a refused filter it carries `issues`, with paths written the way the server writes `path`.
- The codes you are most likely to handle:

| `code` | `status` | Meaning |
|---|---|---|
| `not_found` | 404 | no such document |
| `version_conflict` | 409 | the document is no longer at your `ifVersion`; read it again and decide |
| `condition_failed` | 409 | your `if` condition does not hold |
| `exists` | 412 | `ifAbsent`, and the document is there |
| `retry` | 409 | too much contention; **nothing was written**, so the same request can be sent again |

### Retries

- On a 409 `retry` the client sends the same request again by itself, up to 3 times (4 attempts in all). This holds for every request, a whole batch included.
- Before each retry it waits a random 100–200 ms, then 200–400 ms, then 400–800 ms. When the reply has a readable `Retry-After`, it waits that many seconds (plus up to 100 ms) instead; if that is more than 10 seconds it does not wait, and you get the error with its `retryAfter`.
- After the last attempt the `FundaError` is thrown as the server sent it. Your `signal` covers the waits too.
- Nothing else is retried: not `version_conflict` (the same request would fail again), not another status or code, and not `network`, after which the write may or may not have happened.
- There is no built-in timeout. Every method that sends a request takes `{ signal }` as its last argument: pass `AbortSignal.timeout(5000)` for a timeout (it rejects with a `TimeoutError`) or your own `AbortController` (an `AbortError`). Those two are thrown as they are, not wrapped in `FundaError`.

## Without a build step (not usable yet)

**Do not use this yet.** The file loads in a page, but every request it sends fails, because the Funda server does not accept browsers (see [What works today](#what-works-today)). What follows only describes how the file is loaded.

```html
<script
  src="https://<CDN>/@orelvo/funda-js@<exact version>/dist/funda.global.js"
  integrity="sha384-<hash from the release notes of that version>"
  crossorigin="anonymous"
></script>
<script>
  const funda = Funda.createFunda({ url: 'https://funda.example', key: '<anon key>' }); // an anon key, never a service key
</script>
```

- Pin the exact version and copy the `integrity` value from the release notes of that version (it is also in `dist/integrity.json` inside the package). `<CDN>` stands for whichever CDN serves npm packages for you.
- `dist/funda.global.js` is for a classic `<script>` tag only. It defines the global `Funda` and has no exports, so it cannot be imported as a module.

## Files in `dist/`

- `index.js` / `index.cjs`: the package entry points, for `import` and `require`.
- `funda.mjs`: the whole client as one ES module file.
- `funda.global.js`: the whole client for a `<script>` tag (see above).
- `integrity.json`: the sha384 of the two single files.

## Development

```bash
pnpm install
pnpm check   # typecheck, test, build, check the bundles
```

## Releases

- Add a changeset with `pnpm changeset:add`. Never run `changeset version` or `changeset publish` locally.
- GitHub Actions opens a "Version Packages" pull request. Merging it packs the package and waits for approval on the `npm-publish` environment before publishing.

## Licence

ISC
