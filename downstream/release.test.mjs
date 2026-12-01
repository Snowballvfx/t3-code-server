import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { releaseVersion, sha256, verifyArtifacts, validateAdvance } from "./release.mjs";

NodeTest.test("admits stable official releases and keeps personal revisions ordered", () => {
  NodeAssert.equal(releaseVersion("v0.1.13", 2, 1), "0.1.13-roman.2.1");
  for (const tag of ["main", "v0.1.14-nightly.1", "v0.1.14;echo", "../v0.1.14"]) {
    NodeAssert.throws(() => releaseVersion(tag, 2, 1));
  }
  for (const revision of [0, -1, "1\nref=main", "NaN"])
    NodeAssert.throws(() => releaseVersion("v0.1.13", revision, 1));
});

NodeTest.test("publication rejects corrupted bytes and artifacts from another candidate", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "personal-release-test-"));
  try {
    const version = "0.1.13-roman.2.1";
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

NodeTest.test("upstream progression refuses a rollback or a moved admitted tag", () => {
  const previous = { tag: "v0.1.13", sha: "original" };
  NodeAssert.doesNotThrow(() => validateAdvance(previous, previous));
  NodeAssert.doesNotThrow(() => validateAdvance(previous, { tag: "v0.1.14", sha: "new" }));
  NodeAssert.throws(() => validateAdvance(previous, { tag: "v0.1.12", sha: "old" }), /backwards/);
  NodeAssert.throws(() => validateAdvance(previous, { tag: "v0.1.13", sha: "changed" }), /moved/);
});
