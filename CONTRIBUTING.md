# Contributing

Use Node 24.24+ and npm ci. Run npm run verify for type checks, unit tests and a clean tarball installation with CLI and declaration tests.

For repository lint and formatting run
`npm --prefix quality ci`, `npm --prefix quality run lint` and `npm --prefix quality run format:check`.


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
