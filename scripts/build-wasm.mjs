import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  cpSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  copyFileSync,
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
const revision = process.argv.includes("--hybrid22")
  ? 22
  : process.argv.includes("--hybrid21")
    ? 21
    : 20;
const hybrid = revision !== 20 || process.argv.includes("--hybrid");
const name = hybrid
  ? revision === 20
    ? "hybrid"
    : "hybrid" + revision
  : "white-castle";
const trial = process.argv.indexOf("--eval10");
if (trial >= 0 && !process.argv[trial + 1])
  throw Error("--eval10 requires an output directory");
const dest = trial < 0 ? null : resolve(process.argv[trial + 1]);
const headers = [
  ...(revision >= 21 ? ["native/hybrid-replies.hpp"] : []),
  ...(revision >= 22
    ? [
        "native/hybrid-chance.hpp",
        "native/hybrid-guide.hpp",
        "native/hybrid-weights.hpp",
      ]
    : []),
];
const source = "native/white_castle.cpp",
  target = dest
    ? join(dest, name + ".wasm")
    : "src/game/wasm/" + name + ".wasm";
const header = "native/hybrid-search.hpp";
const flags = [
  ...(hybrid ? ["-DWC_HYBRID"] : []),
  ...(revision >= 21 ? ["-DWC_HYBRID_REV=" + revision] : []),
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
let unit = source;
if (dest) {
  if (!hybrid) throw Error("Choose a hybrid revision for evaluation");
  mkdirSync(dest, { recursive: true });
  if (existsSync(target))
    throw Error("Use a fresh directory for the frozen binary");
  const temp = mkdtempSync(join(tmpdir(), "castle-eval10-"));
  unit = join(temp, "white_castle.cpp");
  const code = readFileSync(resolve(root, source), "utf8");
  const needle = "const double totalBudget = difficulty == 2 ? 8000 : 5000;";
  if (code.split(needle).length !== 2) throw Error("Unexpected time control");
  writeFileSync(
    unit,
    code.replace(needle, "const double totalBudget = 10000;"),
  );
  for (const file of [header, ...headers])
    copyFileSync(resolve(root, file), join(temp, file.slice(7)));
}
const result = spawnSync(compiler, [unit, ...flags, "-o", target], {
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
  dest
    ? join(dest, name + "-build.json")
    : resolve(
        root,
        hybrid ? "native/" + name + "-build.json" : "native/wasm-build.json",
      ),
  JSON.stringify(
    {
      abi: 1,
      source,
      target: dest ? name + ".wasm" : target,
      sourceSha256: hash(unit),
      ...(dest ? { parentSourceSha256: hash(source), budgetMs: 10000 } : {}),
      ...(headers.length
        ? {
            headers: Object.fromEntries(
              headers.map((file) => [file, hash(file)]),
            ),
          }
        : {}),
      ...(hybrid ? { header, headerSha256: hash(header) } : {}),
      wasmSha256: hash(target),
      fixedWorkClockSafe: false,
      diceSearchControl:
        "shared real-clock deadline; no top-level scenario/node early cap",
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
