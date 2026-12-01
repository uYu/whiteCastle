import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const files = ["native/white_castle.cpp", "native/wasm-build.json", "scripts/build-policy-core.mjs",
  "scripts/policy-core.hpp", "scripts/value-neural-encoder.hpp", "scripts/policy-selfplay.ts",
  "scripts/run-policy-training.mjs", "scripts/policy-run-lifecycle.mjs", "scripts/train-policy.py",
  "scripts/value-batch-plan.mjs", "src/game/wasm/bridge.ts", "src/game/engine.ts",
  "src/game/data.ts", "src/game/yards.ts", "src/game/types.ts"];
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");

export function policyRuntimeManifest(repository) {
  return { version: 1, files: Object.fromEntries(files.map(file => [file, hash(resolve(repository, file))])) };
}

export function verifyPolicyRuntime(repository, root, manifest) {
  assert.equal(manifest.version, 1);
  assert.deepEqual(Object.keys(manifest.files).sort(), [...files].sort(), "Incomplete frozen policy runtime");
  for (const [file, expected] of Object.entries(manifest.files)) {
    const source = resolve(repository, file), snapshot = resolve(root, "runtime", file);
    assert.equal(hash(source), expected, `Policy training code changed: ${file}; start a new run directory`);
    mkdirSync(dirname(snapshot), { recursive: true });
    if (!existsSync(snapshot)) cpSync(source, snapshot);
    assert.equal(hash(snapshot), expected, `Frozen runtime snapshot changed: ${file}`);
  }
}

export async function drainPolicyWorkers(children, graceMs = 10000) {
  await Promise.all([...children].map(child => new Promise(done => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const force = setTimeout(() => child.kill("SIGKILL"), graceMs);
    child.once("exit", () => { clearTimeout(force); done(); });
  })));
}
