# T3 Code Server

An unofficial organization fork of pingdotgg/t3code. Releases publish both the standalone Windows
x64 server archive (`t3-<version>-win32-x64.zip`) and the Windows x64 Electron desktop installer
(`T3-Code-<version>-x64.exe`, `.blockmap`, and `latest.yml`) with its desktop update feed pointed
at this repository (`Snowballvfx/t3-code-server`). Standalone server installs still default to a
separate data directory (`.t3-server`) and port (`3774`) so they can run alongside a desktop app.

The app enforces CI-only watch completion by default. `allowPullRequestWatchUntilMerge` can be
enabled in server preferences for an operator who wants the original merge-hold behavior.
The command boundary covers tools and direct client commands. Each sweep also caps restored
merge watches before reading GitHub, so a paused quota cannot preserve a stale CI hold.
This preserves links, checks, approval state and watch identity without settling the thread.

## Release maintenance

`personal-server.yml` checks official stable releases every six hours when the repository variable
`PERSONAL_AUTOSYNC` is `enabled`. It merges the exact official release commit into a candidate branch
containing our fixes. It never resets to upstream or selects ours/theirs to hide merge conflicts.
The fork owns `.github/workflows`: that directory is deliberately retained during each merge,
so upstream deployment workflows cannot replace this release pipeline. Application-source
conflicts still stop the merge. This uses only the short-lived repository Actions token.
Unresolved conflicts, failed regression tests, packaging/smoke failures or concurrent changes to
main stop publication. The previous published release remains available.

The candidate runs lifecycle and native-update regressions on Linux, then builds and smoke-tests
the self-contained Windows x64 server archive. The archive, SHA256SUMS and server-release.json
are bound to the candidate commit and upstream commit. A draft is uploaded first; publication
occurs only after a non-forced main-branch promotion. A failed draft is not the latest release.
Fork versions use `<upstream>-snowball.<workflow run number>.<attempt>`. Source package versions
remain upstream's versions; APP_VERSION stamps the compiled runtime without recurring version
merge conflicts. Each release is immutable. Nightly, preview and non-Windows server builds are
outside this initial channel.

Manual workflow dispatch with `force=true` creates a personal revision when only our fixes changed.
The server's native update discovery and downloads point at this fork. Existing checksum validation,
launcher protocol checks, staged migration preflight and rollback remain in control of installation.
Never republish an official binary under a personal version or point this feed at official binaries:
that would remove the local behavior fix.

## First cutover

First prove a packaged release against disposable state. Keep automatic synchronization disabled
until that passes. `PERSONAL_PUBLISH=enabled` is also required to publish a release; before that,
the workflow produces a tested Actions artifact only. The build applies its own T3 Code Server (unofficial) name,
wordmark and icons in an isolated checkout without creating recurring branding merge conflicts.
The bootstrap source includes upstream main at `3763606d` as well as stable `v0.1.13`; subsequent
automatic syncs admit stable release tags only. Every artifact records the full resulting source SHA.
Migrating the existing environment requires a coherent SQLite backup with its
WAL, secrets and attachment references while its owner is stopped. Never copy a live database with
ordinary file copy, run two servers against the same directory, or overwrite the existing profile.
For the standalone server, keep the official desktop profile and the fork server profile separate,
pair through the supported connection flow, verify the existing thread/project identities and
provider credentials, and retain the original profile for rollback. A desktop update can then
replace only official desktop files; it cannot replace the separate fork server runtime or feed
configuration. The fork desktop installer (`T3-Code-<version>-x64.exe`), by contrast, replaces the
desktop app in place and uses the standard desktop profile (`%USERPROFILE%\.t3\userdata`), so back
up that profile while T3 Code is stopped before installing or upgrading.

New desktop and server versions must pass a client/server compatibility smoke test before cutover.
A successful server build alone does not prove pairing, browser tools, provider sessions or an
upgrade from a previous personal release. These are installation acceptance gates, not waived by CI.

## Thread lineage backfill

To preview historical thread-lineage recovery in PowerShell (dry run):

```powershell
$d = "$env:USERPROFILE\.t3\userdata"
node apps/server/scripts/backfill-thread-lineage.mjs --database "$d\statev2.sqlite" --environment (Get-Content "$d\environment-id" -Raw).Trim()
```

To apply the backfill, quit T3 Code, back up `$d`, and pass `--apply --offline`:

```powershell
$d = "$env:USERPROFILE\.t3\userdata"
node apps/server/scripts/backfill-thread-lineage.mjs --database "$d\statev2.sqlite" --environment (Get-Content "$d\environment-id" -Raw).Trim() --apply --offline
```
