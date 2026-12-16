# Rehearsing and distributing Harness Kit

Use the [Release workflow](../.github/workflows/release.yml) for the CLI and desktop release. Version tags start publication. Run a rehearsal on a reviewed branch first.

## Rehearse

Use the intended version and the branch containing the changes.

```sh
gh workflow run release.yml --ref <branch> --field version=0.20.0
```

Manual runs check manifests, dependencies, builds, the packed CLI, Homebrew installs, desktop launches, all nine download files, SHA256SUMS and stamped recipes. Check the assembly job and its release-bundle artifact. The npm staging, registry verification and distribution jobs must all be skipped. A rehearsal can sign when credentials are available. Tagged builds require signing. Run `node --test scripts/release-npm.test.mjs` locally after installing workspace dependencies to exercise the registry gates offline.

## Approved release only

1. Review the changelog and commit nonempty notes at `docs/releases/v<version>.md`. Freeze a green commit. A release tag on that commit starts the same checks as the rehearsal. Coordinate the release window with an npm maintainer.
2. After assembly passes, the workflow stages the tested archive with provenance. A maintainer checks the package, version and source and approves it on npm with 2FA. Approval makes the package public.
3. The workflow waits about 30 minutes for the exact version and SHA-512 integrity on `latest` for stable releases or `next` for prereleases. It downloads and tests the published package in a clean directory. GitHub assets, Homebrew and the Kit production docs follow only after that check passes. Prereleases create a GitHub prerelease and leave the stable tap and production docs alone.
4. Confirm the GitHub notes and checksums. For stable releases, check both tap recipes and the separate production docs run. Verify a clean install from each channel.

## Recovery

If approval times out, inspect the existing stage and registry before rerunning the failed verification job on the same commit. Avoid creating another stage. An already published, identical package can pass the check. A different digest blocks distribution. Investigate the mismatch and use a new version for changed bytes. The artifacts expire after one day.

If a later channel fails after GitHub publication, inspect its state and repair that channel separately. Do not recreate the release, move its tag or assume the published npm version was rolled back.
