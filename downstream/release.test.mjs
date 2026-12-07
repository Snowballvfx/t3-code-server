import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import {
  releaseVersion,
  sha256,
  verifyArtifacts,
  validateAdvance,
  mergeUpstream,
  releaseIsPublished,
  shouldBuildRelease,
} from "./release.mjs";

NodeTest.test("a main-branch promotion without publication cannot suppress the next retry", () => {
  NodeAssert.equal(releaseIsPublished("v0.1.14", undefined), false);
  NodeAssert.equal(releaseIsPublished("v0.1.14", "v0.1.13-snowball.6.1"), false);
  NodeAssert.equal(releaseIsPublished("v0.1.14", "v0.1.14-snowball.7.1"), true);
});

NodeTest.test("fork pushes to main trigger a new build without looping after publish", () => {
  const base = {
    previousTag: "v0.1.14",
    latestTag: "v0.1.14",
    publishedTag: "v0.1.14-snowball.9.1",
    publishedCommitish: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    headSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    force: false,
  };
  // Already published at HEAD and upstream unchanged -> skip (prevents post-publish loop).
  NodeAssert.equal(shouldBuildRelease(base), false);
  // New fork commit pushed to main -> build a new revision.
  NodeAssert.equal(
    shouldBuildRelease({ ...base, headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }),
    true,
  );
  // New upstream release -> build.
  NodeAssert.equal(shouldBuildRelease({ ...base, latestTag: "v0.1.15" }), true);
  // Forced dispatch -> build.
  NodeAssert.equal(shouldBuildRelease({ ...base, force: true }), true);
});

NodeTest.test(
  "a real upstream merge preserves application fixes and the fork's release workflow",
  () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "server-merge-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    const commit = (message) => {
      git("add", ".");
      git("commit", "-m", message);
    };
    const write = (file, value) => NodeFS.writeFileSync(NodePath.join(root, file), value);
    try {
      git("init", "--initial-branch=upstream");
      git("config", "user.name", "Release test");
      git("config", "user.email", "test@example.invalid");
      NodeFS.mkdirSync(NodePath.join(root, ".github/workflows"), { recursive: true });
      write(".github/workflows/release.yml", "original");
      write("app.txt", "original");
      commit("base");
      git("switch", "-c", "personal");
      write(".github/workflows/release.yml", "personal pipeline");
      write("fix.txt", "local fix");
      commit("personal fix");
      git("switch", "upstream");
      write(".github/workflows/release.yml", "official pipeline changed");
      write(".github/workflows/new.yml", "official deployment");
      write("app.txt", "official update");
      commit("official release");
      const upstream = git("rev-parse", "HEAD");
      git("switch", "personal");
      // Hosted runners have no committer identity. Even --no-commit merges require one.
      const identitylessGit = (...args) => git("-c", "user.name=", "-c", "user.email=", ...args);
      mergeUpstream(upstream, identitylessGit);
      commit("merge release");
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(root, "app.txt"), "utf8"),
        "official update",
      );
      NodeAssert.equal(NodeFS.readFileSync(NodePath.join(root, "fix.txt"), "utf8"), "local fix");
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(root, ".github/workflows/release.yml"), "utf8"),
        "personal pipeline",
      );
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(root, ".github/workflows/new.yml")), false);
      git("merge-base", "--is-ancestor", upstream, "HEAD");
      // Both sides now change the same application line: the source conflict must escape.
      write("app.txt", "personal adjustment");
      commit("personal adjustment");
      git("switch", "upstream");
      write("app.txt", "upstream adjustment");
      commit("next official release");
      const next = git("rev-parse", "HEAD");
      git("switch", "personal");
      NodeAssert.throws(() => mergeUpstream(next, identitylessGit));
      NodeAssert.match(git("diff", "--name-only", "--diff-filter=U"), /app.txt/);
    } finally {
      NodeFS.rmSync(root, { recursive: true });
    }
  },
);

NodeTest.test("admits stable official releases and keeps personal revisions ordered", () => {
  NodeAssert.equal(releaseVersion("v0.1.13", 2, 1), "0.1.13-snowball.2.1");
  for (const tag of ["main", "v0.1.14-nightly.1", "v0.1.14;echo", "../v0.1.14"]) {
    NodeAssert.throws(() => releaseVersion(tag, 2, 1));
  }
  for (const revision of [0, -1, "1\nref=main", "NaN"])
    NodeAssert.throws(() => releaseVersion("v0.1.13", revision, 1));
});

NodeTest.test("publication rejects corrupted bytes and artifacts from another candidate", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "personal-release-test-"));
  try {
    const version = "0.1.13-snowball.2.1";
    const archive = `t3-${version}-win32-x64.zip`;
    NodeFS.writeFileSync(NodePath.join(directory, archive), "archive");
    NodeFS.writeFileSync(
      NodePath.join(directory, "server-release.json"),
      JSON.stringify({ version, source: "candidate" }),
    );
    NodeFS.writeFileSync(
      NodePath.join(directory, "SHA256SUMS"),
      `${sha256(Buffer.from("archive"))}  ${archive}\n`,
    );
    NodeAssert.equal(verifyArtifacts(directory, "candidate").version, version);
    NodeAssert.throws(() => verifyArtifacts(directory, "another-candidate"), /source/);
    NodeFS.writeFileSync(NodePath.join(directory, archive), "corrupt");
    NodeAssert.throws(() => verifyArtifacts(directory, "candidate"), /integrity/);
    NodeFS.writeFileSync(NodePath.join(directory, "SHA256SUMS"), "");
    NodeAssert.throws(() => verifyArtifacts(directory, "candidate"), /integrity/);
  } finally {
    NodeFS.rmSync(directory, { recursive: true });
  }
});

NodeTest.test(
  "publication verifies desktop installer, blockmap, and latest.yml when present",
  () => {
    const directory = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "personal-release-desktop-test-"),
    );
    try {
      const version = "0.1.14-snowball.36.1";
      const archive = `t3-${version}-win32-x64.zip`;
      const installer = `T3-Code-${version}-x64.exe`;
      const blockmap = `${installer}.blockmap`;
      NodeFS.writeFileSync(NodePath.join(directory, archive), "archive");
      NodeFS.writeFileSync(NodePath.join(directory, installer), "installer");
      NodeFS.writeFileSync(NodePath.join(directory, blockmap), "blockmap");
      NodeFS.writeFileSync(
        NodePath.join(directory, "latest.yml"),
        `version: ${version}\nfiles:\n  - url: ${installer}\npath: ${installer}\n`,
      );
      NodeFS.writeFileSync(
        NodePath.join(directory, "server-release.json"),
        JSON.stringify({
          version,
          source: "candidate",
          desktop: { installer, blockmap, manifest: "latest.yml" },
        }),
      );
      NodeFS.writeFileSync(
        NodePath.join(directory, "SHA256SUMS"),
        `${sha256(Buffer.from("archive"))}  ${archive}\n${sha256(Buffer.from("installer"))}  ${installer}\n`,
      );
      NodeAssert.equal(verifyArtifacts(directory, "candidate").version, version);

      // Mismatched version in latest.yml must be rejected.
      NodeFS.writeFileSync(
        NodePath.join(directory, "latest.yml"),
        `version: 0.1.14-snowball.99.1\npath: ${installer}\n`,
      );
      NodeAssert.throws(() => verifyArtifacts(directory, "candidate"), /updater feed/);

      // Restore valid feed, then corrupt installer bytes.
      NodeFS.writeFileSync(
        NodePath.join(directory, "latest.yml"),
        `version: ${version}\npath: ${installer}\n`,
      );
      NodeFS.writeFileSync(NodePath.join(directory, installer), "corrupt");
      NodeAssert.throws(() => verifyArtifacts(directory, "candidate"), /integrity/);

      // Restore valid installer, then remove blockmap.
      NodeFS.writeFileSync(NodePath.join(directory, installer), "installer");
      NodeFS.rmSync(NodePath.join(directory, blockmap));
      NodeAssert.throws(() => verifyArtifacts(directory, "candidate"), /blockmap/);
    } finally {
      NodeFS.rmSync(directory, { recursive: true });
    }
  },
);

NodeTest.test("upstream progression refuses a rollback or a moved admitted tag", () => {
  const previous = { tag: "v0.1.13", sha: "original" };
  NodeAssert.doesNotThrow(() => validateAdvance(previous, previous));
  NodeAssert.doesNotThrow(() => validateAdvance(previous, { tag: "v0.1.14", sha: "new" }));
  NodeAssert.throws(() => validateAdvance(previous, { tag: "v0.1.12", sha: "old" }), /backwards/);
  NodeAssert.throws(() => validateAdvance(previous, { tag: "v0.1.13", sha: "changed" }), /moved/);
});
