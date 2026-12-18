# @orelvo/funda-js

JavaScript client for Funda. Runs in browsers that support ES2023 and in Node 18 or later.

**Status: skeleton.** The repository, CI and release flow are in place; the client itself has not landed yet, and nothing is published to npm.

## Development

```bash
pnpm install
pnpm check   # typecheck, test, build
```

## Releases

- Add a changeset with `pnpm changeset:add`. Never run `changeset version` or `changeset publish` locally.
- GitHub Actions opens a "Version Packages" pull request. Merging it packs the package and waits for approval on the `npm-publish` environment before publishing.
- The package stays `"private": true` until its first release is ready. Removing that flag is what opens it for publishing.

## Licence

ISC
