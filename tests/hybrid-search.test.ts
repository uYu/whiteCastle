import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  Codec,
  encodeAction,
  instantiateCore,
} from "../src/game/wasm/bridge.ts";
import { core, newGame, DEFAULT_CONFIG } from "../scripts/native-runtime.ts";
import { replay, parseSave } from "../src/game/storage.ts";
import type { Game } from "../src/game/types.ts";
import { hybridFixture } from "./hybrid-fixture.ts";

const bytes = readFileSync(
  new URL("../src/game/wasm/hybrid.wasm", import.meta.url),
);
const save = hybridFixture(1);
function opening(): Game {
  let s = newGame({ ...save.config, aiEngine: "hybrid" });
  for (const a of save.actions) {
    if (s.phase === "turn") return s;
    s = core.advance(s, a);
  }
  throw Error("missing first die");
}

test("hybrid alpha-beta agrees with exhaustive play and rejects interrupted proofs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "castle-hybrid-"));
  try {
    const exe = join(dir, "verify");
    const flags = [
      "-std=c++20",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Wpedantic",
      "-Werror",
    ];
    if (process.platform === "darwin") {
      const sdk = execFileSync("xcrun", ["--show-sdk-path"], {
        encoding: "utf8",
      });
      const headers = join(sdk.trim(), "usr/include/c++/v1");
      if (existsSync(headers)) flags.push("-isystem", headers);
    }
    execFileSync(process.env.CXX || "c++", [
      ...flags,
      "tests/hybrid-search.cpp",
      "-o",
      exe,
    ]);
    // Start the real final die search, then follow the fixture until
    // re-planning proves a root. Check its cached line against native brute force.
    const fixtures: string[] = [];
    for (const seed of [1, 2]) {
      const saved = hybridFixture(seed);
      let state = newGame(saved.config);
      let calls = 0;
      const engine = await instantiateCore(bytes, () => ++calls * 0.005);
      for (const action of saved.actions) {
        if (state.round === 3 && state.turn === 5) {
          const choice = engine.choose(state);
          if (choice.diagnostics?.provenRoot) {
            const data = new Codec(state).encode();
            const path = [choice.action];
            let end = core.advance(state, choice.action);
            while (path.length < choice.diagnostics.planLength!) {
              const next = engine.choose(end);
              assert.equal(next.diagnostics?.cacheHit, 1);
              path.push(next.action);
              end = core.advance(end, next.action);
            }
            assert.equal(end.phase, "over");
            fixtures.push(
              [
                seed,
                data.length,
                ...data,
                path.length,
                ...path.flatMap(encodeAction),
              ].join(" "),
            );
            break;
          }
        }
        state = core.advance(state, action);
      }
    }
    const result = execFileSync(exe, {
      input: fixtures.join("\n") + "\n",
      encoding: "utf8",
    });
    console.log(result.trim());
    assert.match(result, /comparisons 30/);
    assert.equal(fixtures.length, 2);
    assert.equal(result.match(/Verified root/g)?.length, fixtures.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("public tree covers all roots and is invariant to the hidden deal at equal work", async () => {
  const visible = opening();
  const hidden = structuredClone(visible);
  hidden.rng ^= 0x73ba21;
  for (const deck of hidden.decks) deck.reverse();
  async function choose(s: Game) {
    let calls = 0;
    const engine = await instantiateCore(bytes, () => ++calls * 0.005);
    const result = engine.choose(s);
    const d = result.diagnostics!;
    assert.equal(d.algorithm, 4);
    assert.equal(d.comparedRoots, core.actions(s).length);
    assert.ok(d.worlds > 1 && d.maxDepth! > 2 && d.linkedBranches! > 0);
    assert.equal(d.provenRoot, 0);
    assert.equal(d.allowanceMs, 4400);
    const next = engine.advance(s, result.action);
    assert.deepEqual(next, core.advance(s, result.action));
    if (d.planLength! > 1) {
      const linked = engine.choose(next);
      assert.equal(linked.diagnostics?.cacheHit, 1);
      assert.equal(linked.nodes, 0);
    }
    return result;
  }
  assert.deepEqual(await choose(hidden), await choose(visible));
});

test("a fresh reveal ends the public plan, with only the original budget left", async () => {
  const s = opening();
  s.round = 3;
  s.turn = 5;
  s.phase = "resolve";
  s.pending = [
    { kind: "resource", n: 1 },
    { kind: "refillRoom", room: 0 },
    { kind: "resource", n: 1 },
    { kind: "endTurn" },
  ];
  s.players[s.actor].seal = 0;
  // Start the same macro with a Turn request, then change its public state.
  const before = structuredClone(s);
  before.phase = "turn";
  before.pending = [];
  let calls = 0;
  const engine = await instantiateCore(bytes, () => ++calls * 0.05);
  engine.choose(before);
  s.steps++;
  const first = engine.choose(s);
  assert.equal(first.diagnostics?.planLength, 1);
  assert.equal(first.diagnostics?.provenRoot, 0);
  assert.ok(first.diagnostics!.uncertainProofs! > 0);
  const after = engine.advance(s, first.action);
  assert.equal(after.decks[0].length, s.decks[0].length - 1);
  const next = engine.choose(after);
  assert.equal(next.diagnostics?.cacheHit, 0);
  assert.equal(next.diagnostics?.replanning, 1);
  assert.ok(next.diagnostics!.remainingMs! < first.diagnostics!.remainingMs!);
  assert.equal(next.diagnostics?.provenRoot, 1);
  assert.equal(next.diagnostics?.reason, 6);
  assert.equal(engine.advance(after, next.action).phase, "over");
});

test("new and historical saves retain their engine settings and C++ replay scores", async () => {
  const old = replay(parseSave(JSON.stringify(save)));
  assert.equal(old.config.aiEngine, undefined);
  const next = { ...save, config: { ...save.config, aiEngine: "hybrid" } };
  const restored = replay(parseSave(JSON.stringify(next)));
  assert.equal(restored.config.aiEngine, "hybrid");
  const engine = await instantiateCore(bytes);
  assert.deepEqual(engine.scores(restored), core.scores(old));
  assert.throws(() => newGame({ ...DEFAULT_CONFIG, aiEngine: "bad" } as never));
});
