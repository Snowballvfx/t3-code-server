import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";

// Applied only in the isolated build checkout. Keeping upstream files intact in git reduces
// merge conflicts while every distributed client gets its own name and artwork.
const requireFromScripts = NodeModule.createRequire(
  new URL("../scripts/package.json", import.meta.url),
);
const sharp = requireFromScripts("sharp");
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2459b8"/><path d="M16 14h32v8H24v6h24v22H16v-8h24v-6H16z" fill="white"/></svg>',
);

for (const entry of NodeFS.readdirSync("apps/web/src", { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(tsx?|json)$/.test(entry.name)) continue;
  const file = NodePath.join(entry.parentPath, entry.name);
  const source = NodeFS.readFileSync(file, "utf8");
  if (source.includes("T3 Code"))
    NodeFS.writeFileSync(file, source.replaceAll("T3 Code", "T3 Code Server (unofficial)"));
}
for (const file of ["apps/web/index.html", "apps/web/public/manifest.webmanifest"]) {
  NodeFS.writeFileSync(
    file,
    NodeFS.readFileSync(file, "utf8").replaceAll("T3 Code", "T3 Code Server (unofficial)"),
  );
}
NodeFS.writeFileSync(
  "apps/web/src/components/T3Wordmark.tsx",
  `import type { SVGProps } from "react";
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return <svg {...props} viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-label="T3 Code Server (unofficial)"><path d="M16 14h32v8H24v6h24v22H16v-8h24v-6H16z" fill="currentColor" /></svg>;
}
`,
);

const png = new Map();
for (const size of [16, 32, 180, 192, 512])
  png.set(size, await sharp(svg).resize(size, size).png().toBuffer());
// ICO embeds one PNG image, supported by modern Windows and browsers.
const image = png.get(32);
const header = Buffer.alloc(22);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header[6] = 32;
header[7] = 32;
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(image.length, 14);
header.writeUInt32LE(22, 18);
const ico = Buffer.concat([header, image]);
const targets = [
  ["favicon.ico", ico],
  ["favicon-16x16.png", png.get(16)],
  ["favicon-32x32.png", image],
  ["apple-touch-icon.png", png.get(180)],
  ["icon-192x192.png", png.get(192)],
  ["icon-512x512.png", png.get(512)],
];
for (const [name, bytes] of targets) NodeFS.writeFileSync(`apps/web/public/${name}`, bytes);
for (const [directory, prefix] of [
  ["prod", "t3-black-web"],
  ["dev", "blueprint-web"],
  ["nightly", "nightly-web"],
]) {
  for (const [name, bytes] of targets) {
    const suffix = name === "apple-touch-icon.png" ? "apple-touch-180.png" : name;
    NodeFS.writeFileSync(`assets/${directory}/${prefix}-${suffix}`, bytes);
  }
}

// Default standalone server builds to an isolated data directory and port so users can run
// the executable with no arguments alongside the official T3 Code Desktop app.
const osJankPath = "apps/server/src/os-jank.ts";
if (NodeFS.existsSync(osJankPath)) {
  const osJank = NodeFS.readFileSync(osJankPath, "utf8");
  const nextOsJank = osJank.replace(
    'return join(yield* HostProcess.HomeDirectory, ".t3");',
    'return join(yield* HostProcess.HomeDirectory, ".t3-server");',
  );
  if (nextOsJank === osJank) {
    throw new Error(`Expected default baseDir pattern in ${osJankPath}`);
  }
  NodeFS.writeFileSync(osJankPath, nextOsJank);
}

const configPath = "apps/server/src/config.ts";
if (NodeFS.existsSync(configPath)) {
  const config = NodeFS.readFileSync(configPath, "utf8");
  const nextConfig = config.replace(
    "export const DEFAULT_PORT = 3773;",
    "export const DEFAULT_PORT = 3774;",
  );
  if (nextConfig === config) {
    throw new Error(`Expected DEFAULT_PORT pattern in ${configPath}`);
  }
  NodeFS.writeFileSync(configPath, nextConfig);
}

console.log(
  "Applied T3 Code Server (unofficial) branding and defaults to the isolated build checkout.",
);
