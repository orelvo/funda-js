# CLAUDE.md

`@orelvo/funda-js`: the JavaScript client for Funda. One package, no monorepo.

- This repository is public. Never commit keys, internal host names or stage URLs, including in tests, fixtures and commit messages.
- `pnpm check` runs typecheck, tests and build. CI runs the same on `ubuntu-latest`; do not add self-hosted runners.
- Tests are `src/**/*.spec.ts` (Vitest), next to the code they cover. CI needs no secrets; tests against a real Funda server live in the Funda repository.
- Never run `changeset version` or `changeset publish` locally. Add a changeset with `pnpm changeset:add`; GitHub Actions does the rest.
- The package is open for publishing (no `"private"` in `package.json`). Merging the "Version Packages" pull request sends it to the `npm-publish` environment, where a person approves the release; never merge that pull request or approve it yourself.
