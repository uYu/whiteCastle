import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { core, newGame } from "../scripts/native-runtime.ts";
import { replay, parseSave } from "../src/game/storage.ts";
import { hybridFixture } from "./hybrid-fixture.ts";

const save = hybridFixture(2);
for (const rev of [21, 22] as const) {
  const id = `hybrid${rev}` as const;
  const binary = readFileSync(
    new URL(`../src/game/wasm/${id}.wasm`, import.meta.url),
  );
  test(
    id + " batches, grouped decisions, chance solves and cutoff windows",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "wc-revision-"));
      try {
        const exe = join(dir, "test");
        const sdk =
          process.platform === "darwin"
            ? [
                "-isystem",
                join(
                  execFileSync("xcrun", ["--show-sdk-path"], {
                    encoding: "utf8",
                  }).trim(),
                  "usr/include/c++/v1",
                ),
              ]
            : [];
        execFileSync(process.env.CXX || "c++", [
          "-std=c++20",
          "-O2",
          "-Wall",
          "-Wextra",
          "-Werror",
          ...sdk,
          "-DWC_HYBRID_REV=" + rev,
          "tests/hybrid-revisions.cpp",
          "-o",
          exe,
        ]);
        assert.match(
          execFileSync(exe, { encoding: "utf8" }),
          new RegExp("OK revision " + rev),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  test(
    id + " replay, hidden information, widening and shared time",
    async () => {
      const restored = parseSave(
        JSON.stringify({ ...save, config: { ...save.config, aiEngine: id } }),
      );
      assert.equal(replay(restored).config.aiEngine, id);
      const s = newGame(restored.config);
      let start = s;
      for (const a of save.actions) {
        if (start.phase === "turn") break;
        start = core.advance(start, a);
      }
      const hidden = structuredClone(start);
      for (const deck of hidden.decks) deck.reverse();
      hidden.rng ^= 12345;
      async function choose(input: typeof s) {
        let calls = 0;
        const engine = await instantiateCore(binary, () => ++calls * 0.005);
        const answer = engine.choose(input);
        const diag = answer.diagnostics!;
        assert.equal(diag.revision, rev);
        assert.equal(diag.comparedRoots, core.actions(input).length);
        assert.equal(diag.allowanceMs, 4400);
        assert.ok(
          diag.widenings! > 0 && diag.addedChains! > 0 && diag.extraChains! > 0,
        );
        assert.equal(diag.guidedNodes! > 0, rev === 22);
        const next = core.advance(input, answer.action);
        assert.deepEqual(next, engine.advance(input, answer.action));
        if (diag.planLength! > 1)
          assert.equal(engine.choose(next).diagnostics?.cacheHit, 1);
        return answer;
      }
      assert.deepEqual(await choose(start), await choose(hidden));
      assert.deepEqual(
        (await instantiateCore(binary)).scores(replay(restored)),
        core.scores(replay(save)),
      );
    },
  );
}

test("2.2 solves all single draws but never commits a post-reveal choice", async () => {
  const bytes = readFileSync(
    new URL("../src/game/wasm/hybrid22.wasm", import.meta.url),
  );
  let s = newGame({ ...save.config, aiEngine: "hybrid22" });
  for (const a of save.actions) {
    if (s.phase === "turn") break;
    s = core.advance(s, a);
  }
  s.round = 3;
  s.turn = 5;
  s.players[s.actor].seal = 0;
  const inspect = async (start: typeof s) => {
    let calls = 0;
    const engine = await instantiateCore(bytes, () => ++calls * 0.05);
    const first = engine.choose(start);
    const hidden = structuredClone(start);
    hidden.steps++;
    hidden.phase = "resolve";
    hidden.pending = [
      { kind: "resource", n: 1 },
      { kind: "refillRoom", room: 0 },
      { kind: "resource", n: 1 },
      { kind: "endTurn" },
    ];
    const d = engine.choose(hidden);
    assert.equal(d.diagnostics?.planLength, 1);
    assert.equal(d.diagnostics?.replanning, 1);
    assert.equal(d.diagnostics?.provenRoot, 1);
    assert.ok(d.diagnostics!.expectations! > 0);
    assert.ok(d.diagnostics!.drawBranches! >= hidden.decks[0].length);
    const observed = engine.advance(hidden, d.action);
    assert.equal(observed.decks[0].length, hidden.decks[0].length - 1);
    const next = engine.choose(observed);
    assert.equal(next.diagnostics?.cacheHit, 0);
    assert.equal(next.diagnostics?.replanning, 1);
    assert.ok(next.diagnostics!.remainingMs! < d.diagnostics!.remainingMs!);
    assert.equal(engine.advance(observed, next.action).phase, "over");
    assert.ok(first.elapsedMs + d.elapsedMs + next.elapsedMs <= 5002);
    return d;
  };
  const a = await inspect(s);
  for (const pile of s.decks) pile.reverse();
  s.rng ^= 21475;
  const b = await inspect(s);
  assert.deepEqual(b.action, a.action);
  assert.equal(b.diagnostics?.expectations, a.diagnostics?.expectations);
});
