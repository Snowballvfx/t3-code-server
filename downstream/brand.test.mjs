import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeTest from "node:test";

NodeTest.test("build overlay replaces names, wordmark and every shipped web icon", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "server-brand-"));
  try {
    for (const dir of [
      "apps/server/src",
      "apps/web/src/components",
      "apps/web/public",
      "assets/prod",
      "assets/dev",
      "assets/nightly",
    ])
      NodeFS.mkdirSync(NodePath.join(root, dir), { recursive: true });
    for (const file of [
      "apps/web/index.html",
      "apps/web/public/manifest.webmanifest",
      "apps/web/src/copy.ts",
    ])
      NodeFS.writeFileSync(NodePath.join(root, file), "T3 Code");
    NodeFS.writeFileSync(
      NodePath.join(root, "apps/server/src/os-jank.ts"),
      'return join(yield* HostProcess.HomeDirectory, ".t3");\n',
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "apps/server/src/config.ts"),
      "export const DEFAULT_PORT = 3773;\n",
    );
    NodeChildProcess.execFileSync(
      process.execPath,
      [NodeURL.fileURLToPath(new URL("./brand.mjs", import.meta.url))],
      { cwd: root },
    );
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(root, "apps/web/src/copy.ts"), "utf8"),
      "T3 Code Server (unofficial)",
    );
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(root, "apps/web/index.html"), "utf8"),
      /unofficial/,
    );
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(root, "apps/web/src/components/T3Wordmark.tsx"), "utf8"),
      /T3 Code Server \(unofficial\)/,
    );
    for (const dir of ["apps/web/public", "assets/prod", "assets/dev", "assets/nightly"])
      NodeAssert.equal(
        NodeFS.readdirSync(NodePath.join(root, dir)).filter((name) => /\.(ico|png)$/.test(name))
          .length,
        6,
      );
    const ico = NodeFS.readFileSync(NodePath.join(root, "apps/web/public/favicon.ico"));
    NodeAssert.equal(ico.readUInt16LE(2), 1);
    NodeAssert.equal(ico.readUInt32LE(14), ico.length - 22);
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(root, "apps/server/src/os-jank.ts"), "utf8"),
      /\.t3-server/,
    );
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(root, "apps/server/src/config.ts"), "utf8"),
      /DEFAULT_PORT = 3774/,
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true });
  }
});
