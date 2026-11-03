import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const manifest = JSON.parse(
  readFileSync(new URL("../native/wasm-build.json", import.meta.url), "utf8"),
);
for (const [path, expected] of [
  [manifest.source, manifest.sourceSha256],
  [manifest.target, manifest.wasmSha256],
]) {
  const bytes = readFileSync(new URL("../" + path, import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw Error(`${path} 已变更，请运行 npm run build:wasm`);
}
console.log("C++ / Wasm ABI 1 · source and binary verified");
