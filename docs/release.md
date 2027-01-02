# Rehearsing and distributing Harness Kit

Use the [Release workflow](../.github/workflows/release.yml) for the CLI and desktop release. Version tags start publication. Run a rehearsal on a reviewed branch first.

## Rehearse

Use the intended version and the branch containing the changes.

```sh
gh workflow run release.yml --ref <branch> --field version=0.20.0
```

Manual runs check manifests, dependencies, builds, the packed CLI, Homebrew installs, desktop launches, all nine download files, SHA256SUMS and stamped recipes. Check the assembly job and its release-bundle artifact. The npm staging, registry verification and distribution jobs must all be skipped. A rehearsal can sign when credentials are available. Tagged builds require signing. Run `node --test scripts/release-npm.test.mjs` locally after installing workspace dependencies to exercise the registry gates offline.

## Approved release only

1. Move the Unreleased entries in `CHANGELOG.md` into a `## <version> — <date>` section. Commit nonempty notes at `docs/releases/v<version>.md`. Set the `cli-version` default in `action.yml` to the same version. Update the Action example in `README.md` and `website/content/docs/getting-started/quick-start.mdx` to it too. Remove the "next desktop release" notes from `website/content/docs`, since the docs go live with the release. Freeze a green commit. A release tag on that commit starts the same checks as the rehearsal. Coordinate the release window with an npm maintainer.
2. After assembly passes, the workflow stages the tested archive with provenance. A maintainer checks the package, version and source and approves it on npm with 2FA. Approval makes the package public.
3. The workflow waits about 30 minutes for the exact version and SHA-512 integrity on `latest` for stable releases or `next` for prereleases. It downloads and tests the published package in a clean directory. GitHub assets, Homebrew and the Kit production docs follow only after that check passes. Prereleases create a GitHub prerelease and leave the stable tap and production docs alone.
4. Confirm the GitHub notes and checksums. For stable releases, check both tap recipes and the separate production docs run. Verify a clean install from each channel.

## When GitHub has no Apple silicon runner

A job ends as cancelled with "The job was not acquired by Runner of type hosted even after multiple attempts". Rerun the failed jobs first. If it keeps happening, run the two `darwin-arm64` builds on a maintainer's Apple silicon Mac. Signing, npm provenance and the workflow's checks stay the same. The tag must contain the `MACOS_ARM64_RUNNER` override (v0.21.1 and later). Intel Mac builds cannot move to that Mac.

The `desktop-macos-rust` job in [Validate](../.github/workflows/validate.yml) has no override and can fail the same way. Rerun it when runners return, or run its checks on your Mac before you freeze the commit.

### Risks

The builds run as your user, with the release signing secrets, and their dependencies' build scripts can read your files. GitHub [advises against self-hosted runners on public repositories](https://docs.github.com/en/actions/reference/security/secure-use), so keep this one registered only for the release.

- Check that fork workflow approval is set to all outside contributors.
- Approve no fork runs until the runner is removed. An approved pull request can change `runs-on` and run on your Mac. A custom label does not prevent this.
- [Nightly](../.github/workflows/nightly.yml) reads the same variable and gets the same secrets. A nightly that starts while the variable is set builds `main` on your Mac.

### Set up

Your Mac needs Xcode (for `codesign`, `notarytool` and `stapler`), `npm` and `rustup`.

1. Save the output of `security list-keychains -d user` and `rustup default`. The builds change both. They set your default Rust toolchain to stable and may update it.
2. If `~/setup-pnpm` exists, move it aside. The workflow replaces it.
3. Register a [self-hosted runner](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners) outside any repository, with its own label. Check the download against the SHA-256 in the [runner's release notes](https://github.com/actions/runner/releases).
4. In the runner's `.env`, point `CARGO_HOME`, `npm_config_store_dir` and `npm_config_cache` at folders inside the runner's folder. Otherwise the workflow's cache steps can delete from your Cargo folder, including `credentials.toml`, or upload your pnpm store.
5. Start `run.sh` under `caffeinate -i` with a clean environment (`env -i`), so jobs do not inherit your shell's tokens. Set `HOME`, `USER` and a `PATH` that includes `npm`, `rustup` and the system folders. Keep the Mac plugged in with the lid open.
6. Set the repository variable `MACOS_ARM64_RUNNER` to the label, then push the tag or start the run.

If the tag is already pushed, set the variable and rerun the failed jobs. This has not been tested. If the job still waits for a GitHub runner, release a new patch version. Do not move the tag.

### Clean up

1. Delete the variable. If it outlives the runner, later `darwin-arm64` jobs wait for a runner that is gone and fail.
2. Let any running job finish, stop `run.sh`, and remove the runner with `config.sh remove`.
3. Delete the runner's folder and the new `~/setup-pnpm`. A killed runner can leave the signing key and an unlocked keychain in `_work/_temp`, so delete it promptly.
4. Restore the keychain list with `security list-keychains -d user -s <saved paths>`, and your Rust default with `rustup default <saved name>`.

## Recovery

If approval times out, inspect the existing stage and registry before rerunning the failed verification job on the same commit. Avoid creating another stage. An already published, identical package can pass the check. A different digest blocks distribution. Investigate the mismatch and use a new version for changed bytes. The artifacts expire after one day.

If a later channel fails after GitHub publication, inspect its state and repair that channel separately. Do not recreate the release, move its tag or assume the published npm version was rolled back.
