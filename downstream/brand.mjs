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
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2459b8"/><path d="M18 49V15h17c18 0 19 23 3 25l12 9H37L26 39v10zm8-18h9c7 0 7-8 0-8h-9z" fill="white"/></svg>',
);

for (const entry of NodeFS.readdirSync("apps/web/src", { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(tsx?|json)$/.test(entry.name)) continue;
  const file = NodePath.join(entry.parentPath, entry.name);
  const source = NodeFS.readFileSync(file, "utf8");
  if (source.includes("T3 Code"))
    NodeFS.writeFileSync(file, source.replaceAll("T3 Code", "Roman Code"));
}
for (const file of ["apps/web/index.html", "apps/web/public/manifest.webmanifest"]) {
  NodeFS.writeFileSync(
    file,
    NodeFS.readFileSync(file, "utf8").replaceAll("T3 Code", "Roman Code (unofficial)"),
  );
}
NodeFS.writeFileSync(
  "apps/web/src/components/T3Wordmark.tsx",
  `import type { SVGProps } from "react";
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return <svg {...props} viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-label="Roman Code (unofficial)"><path d="M18 49V15h17c18 0 19 23 3 25l12 9H37L26 39v10zm8-18h9c7 0 7-8 0-8h-9z" fill="currentColor" /></svg>;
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
console.log("Applied Roman Code branding to the isolated build checkout.");
