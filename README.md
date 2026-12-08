# T3 Code Server

An **unofficial organization server fork** of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
This project is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

The official desktop app keeps its official updater. The patched server runs separately,
using its own profile and native update channel, so a desktop update cannot replace the fixes.

## What this fork changes

- PR watches hold a thread through CI by default. The server applies this policy to tool calls,
  direct client commands, and restored watches, including when GitHub reads are rate-limited.
- Operators can explicitly enable merge holds with `allowPullRequestWatchUntilMerge` in
  environment preferences. Links, check state, approvals, and ownership remain intact.
- Native server update discovery and archive downloads use this repository's releases.
  Upstream checksum verification, migration preflight, launcher compatibility checks, and rollback
  remain in control of installation.

## Updates

[Server release](https://github.com/Snowballvfx/t3-code-server/actions/workflows/personal-server.yml)
checks for official stable releases every six hours. It merges the exact release commit into a
candidate containing our fixes, validates it, builds the Windows x64 server and matching web client,
smoke-tests the archive, and publishes only a successful candidate. Source conflicts or failed
checks leave the previous release in place. The fork retains its own release workflows while
merging upstream application code normally.

[Download releases](https://github.com/Snowballvfx/t3-code-server/releases/latest).
Each release includes the Windows x64 archive, `SHA256SUMS`, and `server-release.json` with its
exact source commit, upstream commit, and database migration bound. The bundled web client has its
own T3 Code Server (unofficial) name, wordmark, and icons. The first bootstrap includes upstream main as documented
in [maintenance and cutover notes](downstream/README.md); subsequent automatic syncs admit stable
release tags only.

To build a revision containing only our maintenance changes:

```sh
gh workflow run personal-server.yml --repo Snowballvfx/t3-code-server -f force=true
```

## Installation and existing data

For the standalone server, run it under its own data directory and pair the official desktop client
through its supported environment connection flow, keeping the official desktop profile separate.
The fork desktop installer (`T3-Code-<version>-x64.exe`), by contrast, replaces the desktop app in
place and uses the standard desktop profile (`%USERPROFILE%\.t3\userdata`), so back up that profile
while T3 Code is stopped before installing or upgrading. Existing data needs a coordinated cutover
with a coherent backup, verification of thread and project identities, and an intact rollback
profile. See the [cutover acceptance gates](downstream/README.md#first-cutover).

### Thread lineage backfill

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

Windows x64 stable server builds and desktop installers are the supported channels. Official
desktop, mobile, nightly, and other server platform releases remain outside this fork's distribution.

## Attribution

Derived from the MIT-licensed [T3 Code source](https://github.com/pingdotgg/t3code).
See [LICENSE](LICENSE) and the upstream [trademark policy](TRADEMARK.md).
Upstream documentation is available in [docs](docs) and the
[official project](https://github.com/pingdotgg/t3code).
