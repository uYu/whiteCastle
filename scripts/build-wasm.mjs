import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  cpSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const compiler = process.env.EMXX || "em++";
const cache =
  process.env.EM_CACHE ||
  join(realpathSync(tmpdir()), "whitecastle-emscripten-cache");
if (!existsSync(cache) && existsSync("/tmp/ra-emscripten-cache"))
  cpSync("/tmp/ra-emscripten-cache", cache, { recursive: true });
const source = "native/white_castle.cpp",
  target = "src/game/wasm/white-castle.wasm";
const flags = [
  "-std=c++20",
  "-O3",
  "-Wall",
  "-Wextra",
  "-Wpedantic",
  "-Werror",
  "-fno-exceptions",
  "-fno-rtti",
  "--no-entry",
  "-sSTANDALONE_WASM=1",
  "-sFILESYSTEM=0",
  "-sMALLOC=emmalloc",
  "-sINITIAL_MEMORY=33554432",
  "-sALLOW_MEMORY_GROWTH=1",
  "-sSTACK_SIZE=1048576",
  '-sEXPORTED_FUNCTIONS=["_abi_version","_input_ptr","_output_ptr","_run"]',
];
const env = { ...process.env, EM_CACHE: cache };
const result = spawnSync(compiler, [source, ...flags, "-o", target], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
const hash = (path) =>
  createHash("sha256")
    .update(readFileSync(resolve(root, path)))
    .digest("hex");
const version = spawnSync(compiler, ["--version"], { env, encoding: "utf8" });
if (version.error || version.status !== 0) throw Error("无法读取编译器版本");
writeFileSync(
  resolve(root, "native/wasm-build.json"),
  JSON.stringify(
    {
      abi: 1,
      source,
      target,
      sourceSha256: hash(source),
      wasmSha256: hash(target),
      fixedWorkClockSafe: false,
      diceSearchControl: "shared real-clock deadline; no top-level scenario/node early cap",
      compiler: version.stdout.split("\n")[0],
      flags,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `Built ${target} (${readFileSync(resolve(root, target)).length} bytes)`,
);
