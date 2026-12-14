import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const compiler = process.env.CXX || "c++";
const storageTest = process.argv.includes("--test-storage");
const hybrid = process.argv.includes("--hybrid");
const source = storageTest
  ? "tests/search-storage.cpp"
  : "native/white_castle.cpp";
const target = join(
  tmpdir(),
  `white-castle${hybrid ? "-hybrid" : ""}-${storageTest ? "storage-test" : "native"}`,
);
const flags = [
  ...(hybrid ? ["-DWC_HYBRID"] : []),
  "-std=c++20",
  "-O3",
  "-Wall",
  "-Wextra",
  "-Wpedantic",
  "-Werror",
];
if (process.platform === "darwin") {
  const r = spawnSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" });
  const sdk = r.stdout.trim();
  const headers = join(sdk, "usr/include/c++/v1");
  if (existsSync(headers)) flags.push("-isystem", headers);
}
mkdirSync(tmpdir(), { recursive: true });
const r = spawnSync(compiler, [...flags, source, "-o", target], {
  stdio: "inherit",
});
if (r.error) throw r.error;
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`Built ${target}`);
