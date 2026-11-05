// Isolated learned-value experiment; production source and Wasm are never written.
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  realpathSync,
  existsSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const dir = resolve(process.argv[2] ?? "audits/rl-value-20261104");
const mode = process.argv[3] ?? "extract";
assert.ok(["extract", "candidate"].includes(mode));
mkdirSync(dir, { recursive: true });
const hash = (b) => createHash("sha256").update(b).digest("hex");
const snapshot = join(dir, "baseline-source.cpp");
if (!existsSync(snapshot)) {
  writeFileSync(snapshot, readFileSync("native/white_castle.cpp"));
  writeFileSync(
    join(dir, "before.wasm"),
    readFileSync("src/game/wasm/white-castle.wasm"),
  );
  writeFileSync(
    join(dir, "baseline-build.json"),
    readFileSync("native/wasm-build.json"),
  );
}
let source = readFileSync(snapshot, "utf8");
const baselineBuild = JSON.parse(
  readFileSync(join(dir, "baseline-build.json"), "utf8"),
);
assert.equal(hash(source), baselineBuild.sourceSha256);
assert.equal(
  hash(readFileSync(join(dir, "before.wasm"))),
  baselineBuild.wasmSha256,
);
const replace = (a, b) => {
  assert.ok(source.includes(a), a);
  source = source.replace(a, b);
};
replace(
  "double evaluate(const State &s, int index) {",
  "double baselineEvaluate(const State &s, int index) {",
);
const features = `
// Public, content-based features. No deck order, RNG, seed or temporary card IDs.
// Both stage bases vanish at the real terminal; true scoring stays authoritative.
std::array<double, 48> learnedFeatures(const State &s, int index) {
  const auto &p = s.players[index];
  std::array<double, 24> b{};
  auto sc = score(s, index);
  for (int i=0;i<7;i++) b[i]=sc[i]/10.0;
  for (int i=0;i<5;i++) b[7+i]=p.res[i]/7.0;
  b[12]=p.influence/20.0;
  for (const auto &c:p.court) b[13+c.floor]+=.2;
  b[17]=p.garden.size()/5.0; b[18]=p.warrior.size()/5.0;
  for (int id:p.lantern) b[19]+=effectValue(s,effects[id],p)/10.0;
  for (int id:p.garden) b[20]+=effectValue(s,effects[gardens[id].effect],p)/10.0;
  for (int id:p.warrior) b[21]+=yards[id].value/10.0;
  b[22]=((3-s.round)*3+3-p.turns)/9.0;
  b[23]=(s.actor==index ? 1.0 : 0.0);
  const double r=s.phase==Over ? 0.0 : std::clamp(b[22],0.0,1.0);
  std::array<double,48> f{};
  for (int i=0;i<24;i++) {f[i]=b[i]*r; f[i+24]=b[i]*r*r;}
  return f;
}
`;
let model = "double learnedCorrection(const State &, int) { return 0; }\n";
if (mode === "candidate") {
  const m = JSON.parse(readFileSync(join(dir, "model.json"), "utf8"));
  assert.equal(m.weights.length, 48);
  model = `double learnedCorrection(const State &s, int index) {\n  static constexpr std::array<double,48> weights={${m.weights.join(",")}};\n  auto f=learnedFeatures(s,index); double v=0;\n  for(int i=0;i<48;i++) v+=weights[i]*f[i];\n  return ${m.strength}*v;\n}\n`;
}
replace(
  "// Planning balances conversion potential",
  features +
    model +
    `double evaluate(const State &s, int index) {\n  return baselineEvaluate(s,index)+learnedCorrection(s,index);\n}\n// Planning balances conversion potential`,
);
replace("op > 3", "op > 4");
replace(
  "  } else if (op == 2) {",
  "  } else if (op == 4) {\n    put(48);\n    for(int i=0;i<2;i++) {\n      put(baselineEvaluate(s,i));\n      put(evaluate(s,i));\n      for(double f:learnedFeatures(s,i)) put(f);\n    }\n  } else if (op == 2) {",
);
const name = mode === "candidate" ? "candidate-source" : "extract-source";
writeFileSync(join(dir, name + ".cpp"), source);
const target = join(dir, mode === "candidate" ? "after.wasm" : "extract.wasm");
const manifest = JSON.parse(
  readFileSync(join(dir, "baseline-build.json"), "utf8"),
);
const compiler = process.env.EMXX ?? "em++";
const r = spawnSync(
  compiler,
  [join(dir, name + ".cpp"), ...manifest.flags, "-o", target],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      EM_CACHE:
        process.env.EM_CACHE ??
        join(realpathSync(tmpdir()), "whitecastle-emscripten-cache"),
    },
  },
);
assert.equal(r.status, 0);
writeFileSync(
  join(dir, mode === "candidate" ? "wasm-build.json" : "extract-build.json"),
  JSON.stringify(
    {
      ...manifest,
      source: join(dir, name + ".cpp"),
      target,
      sourceSha256: hash(source),
      wasmSha256: hash(readFileSync(target)),
      experiment:
        "offline fitted TD(lambda) residual value; unchanged search/budget/rules",
    },
    null,
    2,
  ) + "\n",
);
console.log(target);
