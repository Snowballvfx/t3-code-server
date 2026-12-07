import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export function releaseVersion(tag, revision, attempt) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag))
    throw new Error("Only official stable release tags are admitted");
  if (![revision, attempt].every((n) => /^[1-9]\d*$/.test(String(n))))
    throw new Error("Invalid release revision");
  return `${tag.slice(1)}-snowball.${revision}.${attempt}`;
}

const run = (command, args, cwd = process.cwd()) =>
  NodeChildProcess.execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const git = (...args) => run("git", args);
const config = JSON.parse(NodeFS.readFileSync(new URL("./config.json", import.meta.url), "utf8"));

export function mergeUpstream(sha, runGit = git) {
  try {
    runGit(
      "-c",
      "user.name=Personal release builder",
      "-c",
      "user.email=release@users.noreply.github.com",
      "merge",
      "--no-ff",
      "--no-commit",
      sha,
    );
  } catch (error) {
    const conflicts = runGit("diff", "--name-only", "--diff-filter=U");
    if (!conflicts || conflicts.split("\n").some((file) => !file.startsWith(".github/workflows/")))
      throw error;
  }
  // Release workflows belong to this fork. Do not import upstream's deployment jobs or
  // require an enduring credential with permission to rewrite workflows. Source conflicts
  // above still fail; only this explicitly owned automation directory is retained.
  runGit("restore", "--source=HEAD", "--staged", "--worktree", "--", ".github/workflows");
}

export function sha256(bytes) {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

export function validateAdvance(previous, next) {
  if (!previous) return;
  const numbers = (tag) => tag.slice(1).split(".").map(Number);
  const before = numbers(previous.tag);
  const after = numbers(next.tag);
  const changed = after.findIndex((value, index) => value !== before[index]);
  if (changed >= 0 && after[changed] < before[changed])
    throw new Error("Upstream release moved backwards");
  if (previous.tag === next.tag && previous.sha !== next.sha)
    throw new Error("An admitted upstream tag moved");
}

export function releaseIsPublished(upstreamTag, publishedTag) {
  return typeof publishedTag === "string" && publishedTag.startsWith(`${upstreamTag}-snowball.`);
}

export function shouldBuildRelease({
  previousTag,
  latestTag,
  publishedTag,
  publishedCommitish,
  headSha,
  force,
}) {
  if (force) return true;
  if (previousTag !== latestTag) return true;
  if (!releaseIsPublished(latestTag, publishedTag)) return true;
  // Build a new fork revision whenever main has moved past the last published release commit,
  // while skipping no-op runs right after publish() promotes the candidate commit to main.
  return publishedCommitish !== headSha;
}

function parseSha256Sums(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) throw new Error("Archive integrity check failed");
  const entries = new Map();
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([^/\\\r\n]+)$/.exec(line);
    if (!match || entries.has(match[2])) throw new Error("Archive integrity check failed");
    entries.set(match[2], match[1]);
  }
  return entries;
}

function validateDesktopUpdateFeed(directory, version, installerName) {
  const feedPath = NodePath.join(directory, "latest.yml");
  const blockmapPath = NodePath.join(directory, `${installerName}.blockmap`);
  if (!NodeFS.existsSync(feedPath) || !NodeFS.existsSync(blockmapPath)) {
    throw new Error("Desktop updater feed or blockmap is missing");
  }
  const feed = NodeFS.readFileSync(feedPath, "utf8");
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedInstaller = installerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (
    !new RegExp(`^version:\\s*['"]?${escapedVersion}['"]?\\s*$`, "m").test(feed) ||
    !new RegExp(`\\b${escapedInstaller}\\b`).test(feed)
  ) {
    throw new Error("Desktop updater feed does not match the staged installer");
  }
}

export function verifyArtifacts(directory, expectedSource) {
  const metadata = JSON.parse(
    NodeFS.readFileSync(NodePath.join(directory, "server-release.json"), "utf8"),
  );
  if (!/^\d+\.\d+\.\d+-snowball\.\d+\.\d+$/.test(metadata.version ?? ""))
    throw new Error("Invalid personal artifact version");
  const expectedArchive = `t3-${metadata.version}-win32-x64.zip`;
  const expectedInstaller = `T3-Code-${metadata.version}-x64.exe`;
  const sums = parseSha256Sums(NodeFS.readFileSync(NodePath.join(directory, "SHA256SUMS"), "utf8"));
  if (!sums.has(expectedArchive)) throw new Error("Archive integrity check failed");
  for (const [name, expectedHash] of sums) {
    const filePath = NodePath.join(directory, name);
    if (!NodeFS.existsSync(filePath) || sha256(NodeFS.readFileSync(filePath)) !== expectedHash) {
      throw new Error("Archive integrity check failed");
    }
  }
  if (
    metadata.desktop ||
    sums.has(expectedInstaller) ||
    NodeFS.existsSync(NodePath.join(directory, "latest.yml"))
  ) {
    if (!sums.has(expectedInstaller)) throw new Error("Desktop installer integrity check failed");
    validateDesktopUpdateFeed(directory, metadata.version, expectedInstaller);
  }
  if (metadata.source !== expectedSource)
    throw new Error("Artifact source does not match the candidate");
  return metadata;
}

function prepare() {
  if (git("status", "--porcelain"))
    throw new Error("Release preparation requires a clean checkout");
  const latest = JSON.parse(run("gh", ["api", `repos/${config.upstream}/releases/latest`]));
  const published = JSON.parse(
    run("gh", ["api", `repos/${config.repository}/releases?per_page=100`]),
  ).find((release) => !release.draft && !release.prerelease);
  const checkBase = published?.target_commitish ?? config.bootstrapQualityBase;
  if (!/^[a-f0-9]{40}$/.test(checkBase))
    throw new Error("Quality baseline must be an exact source SHA");
  const version = releaseVersion(
    latest.tag_name,
    process.env.GITHUB_RUN_NUMBER,
    process.env.GITHUB_RUN_ATTEMPT,
  );
  let previous;
  try {
    previous = JSON.parse(NodeFS.readFileSync("downstream/upstream.json", "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  git(
    "fetch",
    "--no-tags",
    `https://github.com/${config.upstream}.git`,
    `refs/tags/${latest.tag_name}`,
  );
  const upstreamSha = git("rev-parse", "FETCH_HEAD^{commit}");
  const headSha = git("rev-parse", "HEAD");
  validateAdvance(previous, { tag: latest.tag_name, sha: upstreamSha });
  if (
    !shouldBuildRelease({
      previousTag: previous?.tag,
      latestTag: latest.tag_name,
      publishedTag: published?.tag_name,
      publishedCommitish: published?.target_commitish,
      headSha,
      force: process.env.FORCE_BUILD === "true",
    })
  ) {
    NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, "build=false\n");
    return;
  }
  const branch = `personal-builds/${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
  git("switch", "-c", branch);
  // Git merges both source histories; conflicting application fixes require repair.
  mergeUpstream(upstreamSha);
  NodeFS.writeFileSync(
    "downstream/upstream.json",
    `${JSON.stringify({ tag: latest.tag_name, sha: upstreamSha }, null, 2)}\n`,
  );
  git("add", "downstream/upstream.json");
  git(
    "-c",
    "user.name=Personal release builder",
    "-c",
    "user.email=release@users.noreply.github.com",
    "commit",
    "--allow-empty",
    "-m",
    `Prepare ${version} from ${latest.tag_name}`,
  );
  git("push", "origin", `HEAD:refs/heads/${branch}`);
  NodeFS.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `build=true\nref=${git("rev-parse", "HEAD")}\nbranch=${branch}\nversion=${version}\ncheckBase=${checkBase}\n`,
  );
}

function manifest(directory) {
  const version = process.env.APP_VERSION;
  if (!/^\d+\.\d+\.\d+-snowball\.\d+\.\d+$/.test(version ?? ""))
    throw new Error("Invalid personal version");
  const entries = NodeFS.readdirSync(directory);
  const archives = entries.filter((name) => /^t3-.*-win32-x64\.zip$/.test(name));
  if (archives.length !== 1 || !archives[0].startsWith(`t3-${version}-`))
    throw new Error("Expected exactly the pinned Windows x64 archive");
  const expectedInstaller = `T3-Code-${version}-x64.exe`;
  const installers = entries.filter((name) => /^T3-Code-.*-x64\.exe$/.test(name));
  if (installers.length !== 1 || installers[0] !== expectedInstaller)
    throw new Error("Expected exactly the pinned Windows x64 desktop installer");
  validateDesktopUpdateFeed(directory, version, expectedInstaller);
  const checksumTargets = [...archives, ...installers];
  const provenance = JSON.parse(NodeFS.readFileSync("downstream/upstream.json", "utf8"));
  const migrations = NodeFS.readFileSync("apps/server/src/persistence/Migrations.ts", "utf8");
  const ids = [...migrations.matchAll(/\[\s*(\d+)\s*,/g)].map((m) => Number(m[1]));
  if (!ids.length) throw new Error("Cannot establish the database migration compatibility bound");
  NodeFS.writeFileSync(
    NodePath.join(directory, "SHA256SUMS"),
    checksumTargets
      .map((name) => `${sha256(NodeFS.readFileSync(NodePath.join(directory, name)))}  ${name}\n`)
      .join(""),
  );
  NodeFS.writeFileSync(
    NodePath.join(directory, "server-release.json"),
    `${JSON.stringify(
      {
        version,
        t3code: { databaseMigration: Math.max(...ids) },
        desktop: {
          installer: expectedInstaller,
          blockmap: `${expectedInstaller}.blockmap`,
          manifest: "latest.yml",
        },
        upstream: provenance,
        source: git("rev-parse", "HEAD"),
        repository: config.repository,
      },
      null,
      2,
    )}\n`,
  );
}

function publish(directory) {
  const metadata = verifyArtifacts(directory, git("rev-parse", "HEAD"));
  const tag = `v${metadata.version}`;
  // Creation is immutable: an existing tag/release makes this fail rather than overwriting it.
  run("gh", [
    "release",
    "create",
    tag,
    ...NodeFS.readdirSync(directory).map((name) => NodePath.join(directory, name)),
    "--repo",
    config.repository,
    "--target",
    metadata.source,
    "--draft",
    "--title",
    `T3 Code Server ${metadata.version}`,
    "--notes",
    `Unofficial fork build derived from ${config.upstream} ${metadata.upstream.tag} (${metadata.upstream.sha}). Source ${metadata.source}. Includes Windows x64 standalone server archive and Windows x64 desktop installer with auto-update feed (latest.yml) pointing to ${config.repository}.`,
  ]);
  git("fetch", "origin", "main");
  // A concurrent maintenance change refuses promotion; the public feed stays on the previous release.
  git("merge-base", "--is-ancestor", "FETCH_HEAD", metadata.source);
  git("push", "origin", `${metadata.source}:refs/heads/main`);
  run("gh", [
    "release",
    "edit",
    tag,
    "--repo",
    config.repository,
    "--draft=false",
    "--prerelease=false",
    "--latest",
  ]);
}

if (
  process.argv[1] &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href
) {
  const [command, directory = "release-cli"] = process.argv.slice(2);
  if (command === "prepare") prepare();
  else if (command === "manifest") manifest(directory);
  else if (command === "publish") publish(directory);
  else throw new Error("Expected prepare, manifest or publish");
}
