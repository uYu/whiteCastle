import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { policyRuntimeManifest, verifyPolicyRuntime, drainPolicyWorkers } from "../scripts/policy-run-lifecycle.mjs";

test("runtime snapshots reject changed compiled policy inputs before another generation", () => {
  const root = mkdtempSync(resolve(tmpdir(), "wc-policy-runtime-"));
  try {
    const repository = resolve(import.meta.dirname, "..");
    const manifest = policyRuntimeManifest(repository);
    verifyPolicyRuntime(repository, root, manifest);
    const snapshot = resolve(root, "runtime/scripts/policy-core.hpp");
    assert.ok(readFileSync(snapshot, "utf8").includes("runPolicy"));
    writeFileSync(snapshot, "changed policy inputs");
    assert.throws(() => verifyPolicyRuntime(repository, root, manifest), /Frozen runtime snapshot changed/);
    const changed = structuredClone(manifest);
    changed.files["scripts/policy-core.hpp"] = "0".repeat(64);
    assert.throws(() => verifyPolicyRuntime(repository, root, changed), /Policy training code changed/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a terminating worker finishes its boundary checkpoint before its controller can release the lock", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "wc-policy-drain-"));
  const marker = resolve(root, "checkpoint-complete");
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {writeFileSync} from 'node:fs';
    process.on('SIGTERM',()=>setTimeout(()=>{writeFileSync(process.argv[1],'boundary');process.exit(0)},40));
    process.stdout.write('ready');
    setInterval(()=>{},1000);
  `, marker]);
  try {
    await new Promise<void>((done, fail) => { child.stdout.once("data", () => done()); child.once("error", fail); });
    child.kill("SIGTERM");
    await drainPolicyWorkers(new Set([child]), 3000);
    assert.ok(existsSync(marker));
    assert.equal(child.exitCode, 0);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); rmSync(root, { recursive: true, force: true }); }
});
