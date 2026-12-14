import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import {
  Codec,
  encodeAction,
  instantiateCore,
} from "../src/game/wasm/bridge.ts";
import {
  DEFAULT_CONFIG,
  newGame,
  advance,
  legalActions,
} from "./native-runtime.ts";
const hybrid = process.argv.includes("--hybrid");
const binary = hybrid ? "hybrid" : "white-castle";
const executable = hybrid ? "white-castle-hybrid" : "white-castle";
const core = await instantiateCore(
  readFileSync(new URL(`../src/game/wasm/${binary}.wasm`, import.meta.url)),
);
const storageTest = spawnSync(join(tmpdir(), executable + "-storage-test"), [], {
  encoding: "utf8",
});
if (storageTest.error) throw storageTest.error;
assert.equal(storageTest.status, 0, storageTest.stderr);
console.log(storageTest.stdout.trim());
const requests: string[] = [],
  expected: number[][] = [];
for (let seed = 800; seed < 804; seed++) {
  let s = newGame({ ...DEFAULT_CONFIG, seed });
  for (let i = 0; i < 20; i++) {
    const input = new Codec(s).encode();
    for (const op of [0, 2]) {
      requests.push([op, input.length, 1, ...input].join(" "));
      const result = core.run(s, op).reader.values;
      expected.push(Array.from(result));
    }
    const action = legalActions(s).filter((a) => a.type !== "trade")[0];
    const transition = [...input, ...encodeAction(action)];
    requests.push([1, transition.length, 1, ...transition].join(" "));
    expected.push(Array.from(core.run(s, 1, action).reader.values));
    s = advance(s, action);
  }
}
const result = spawnSync(join(tmpdir(), executable + "-native"), [], {
  input: requests.join("\n") + "\n",
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
const lines = result.stdout.trim().split("\n");
assert.equal(lines.length, expected.length);
lines.forEach((line, i) => {
  const [length, ...values] = line.split(" ").map(Number);
  assert.equal(length, values.length);
  assert.deepEqual(values, expected[i], `native / Wasm request ${i}`);
});
console.log(`Native executable / Wasm: ${lines.length} requests match exactly`);
