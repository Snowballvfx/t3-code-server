# Roman Code Server

An **unofficial personal server fork** of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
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

[Personal server release](https://github.com/romanmolotkovsky-pixielabs/roman-code-server/actions/workflows/personal-server.yml)
checks for official stable releases every six hours. It merges the exact release commit into a
candidate containing our fixes, validates it, builds the Windows x64 server and matching web client,
smoke-tests the archive, and publishes only a successful candidate. Source conflicts or failed
checks leave the previous release in place. The fork retains its own release workflows while
merging upstream application code normally.

[Download releases](https://github.com/romanmolotkovsky-pixielabs/roman-code-server/releases/latest).
Each release includes the Windows x64 archive, `SHA256SUMS`, and `server-release.json` with its
exact source commit, upstream commit, and database migration bound. The bundled web client has its
own Roman Code name, wordmark, and icons. The first bootstrap includes upstream main as documented
in [maintenance and cutover notes](downstream/README.md); subsequent automatic syncs admit stable
release tags only.

To build a revision containing only our maintenance changes:

```sh
gh workflow run personal-server.yml --repo romanmolotkovsky-pixielabs/roman-code-server -f force=true
```

## Installation and existing data

Run the native server under its own data directory and pair the official desktop client through
its supported environment connection flow. Keep the official desktop profile separate. Existing
data needs a coordinated cutover with a coherent backup, verification of thread and project
identities, and an intact rollback profile. See the [cutover acceptance gates](downstream/README.md#first-cutover).

Windows x64 stable server builds are the initial supported channel. Official desktop, mobile,
nightly, and other server platform releases remain outside this fork's distribution.

## Attribution

Derived from the MIT-licensed [T3 Code source](https://github.com/pingdotgg/t3code).
See [LICENSE](LICENSE) and the upstream [trademark policy](TRADEMARK.md).
Upstream documentation is available in [docs](docs) and the
[official project](https://github.com/pingdotgg/t3code).
