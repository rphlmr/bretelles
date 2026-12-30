# Developing Bretelles

Use Node.js 26 LTS. CI and releases use the exact version in [`.node-version`](./.node-version).
From a checkout, install the dependencies and build the CLI.

```sh
npm ci
npm run build
```

To try your build in a sibling project, run `npm install --save-dev ../bretelles` there.
Run `npm run build` in this checkout after changing the SDK.

## Check a change

Run `node src/cli.ts rules` before editing. To read one guideline, pass its ID.

```sh
node src/cli.ts rules oxlint/bretelles/private-module-file
node src/cli.ts check src/cli.ts
```

Substitute the paths you changed. For automatic fixes, run `npx --no-install oxlint --fix <path>`
and review the diff. Run `npm run lint` for the full check.

## Change a convention

Edit `rule` and `guideline` together in [adapters.ts](./bretelles/adapters.ts),
[source.ts](./bretelles/source.ts) or [layout.ts](./bretelles/layout.ts).
[One plugin](./bretelles/index.ts) collects all three groups. [oxlint.config.ts](./oxlint.config.ts)
enables new rules as errors by default. Add a rule ID to `review` if a person needs to
check each finding. Cover an allowed case and
a violation in [the repository tests](./bretelles/tests/). Verify the instruction
with `node src/cli.ts rules <id>`.

These conventions belong to this checkout. [package.json](./package.json) defines the SDK
entry points available to consumers.

## Verify the package

| Command | Coverage |
| --- | --- |
| `npm test` | Unit tests, including the repository's own rules |
| `npm run test:integration` | One isolated consumer per adapter with the real native linter |
| `npm run test:oxlint`, `test:eslint`, `test:bun` | Unit and integration tests for one adapter |
| `npm run test:package` | Installed SDK, CLI, declarations and all adapter integrations |
| `npm run verify` | Typecheck, Bretelles with Oxlint, unit and package tests |

The integration suites share one private tarball. Each installs it into a separate temporary
project. The shared plugin suite also builds and packs a typed plugin in a separate
project, installs both packages in a consumer and checks the published guide examples.
Nothing is published. Bun integration runs automatically with Bun 1.5+ on `PATH` and
reports a skip when unavailable. Set `BRETELLES_TEST_BUN=1` to require it.

For repository lint and formatting run
`npm --prefix quality ci`, `npm --prefix quality run lint` and `npm --prefix quality run format:check`.
Use `npm --prefix quality run format` to apply Oxfmt. The Stylistic rule for blank lines
around control flow uses Oxlint's `--fix`.
The required GitHub check is `Verify on Node LTS`. Keep its name stable when updating Node.
See [PARSER.md](./PARSER.md) for what the scanner can prove.

## Releasing Bretelles

For user-facing changes, run `npm run changeset` and commit the generated note with
the change. Describe what a user can do and any migration they need to make.

The release workflow requires `rphlmr/bretelles` and `release.yml` to be registered
as a [trusted publisher](https://docs.npmjs.com/trusted-publishers/) for `bretelles` on npm.

1. Run `npm run version-packages` on a release branch. Review the changelog, version and lockfile.
2. Run `npm run verify` and submit the changes in a pull request.
3. After merge, run [Release](https://github.com/rphlmr/bretelles/actions/workflows/release.yml)
   on `main`. It checks the release, publishes to npm using trusted publishing and creates
   the GitHub release from the changelog.
