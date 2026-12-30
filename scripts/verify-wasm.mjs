import "./speed10.mjs";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
for (const [file, command] of [
  ["wasm-build.json", "build:wasm"],
  ["hybrid-build.json", "build:hybrid"],
  ["hybrid21-build.json", "build:hybrid21"],
  ["hybrid22-build.json", "build:hybrid22"],
]) {
  const manifest = JSON.parse(
    readFileSync(new URL("../native/" + file, import.meta.url), "utf8"),
  );
  for (const [file, expected] of Object.entries(manifest.headers ?? {})) {
    const bytes = readFileSync(new URL("../" + file, import.meta.url));
    if (createHash("sha256").update(bytes).digest("hex") !== expected)
      throw Error(`${file} 已变更，请运行 npm run ${command}`);
  }
  for (const field of [
    "source",
    "target",
    ...(manifest.header ? ["header"] : []),
  ]) {
    const path = manifest[field];
    const expected =
      manifest[field === "target" ? "wasmSha256" : field + "Sha256"];
    const bytes = readFileSync(new URL("../" + path, import.meta.url));
    if (createHash("sha256").update(bytes).digest("hex") !== expected)
      throw Error(`${path} 已变更，请运行 npm run ${command}`);
  }
}
console.log(
  "C++ / Wasm ABI 1 · baseline, speed10 and hybrid sources and binaries verified",
);
