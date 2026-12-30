import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { core, DEFAULT_CONFIG, newGame } from "../scripts/native-runtime.ts";
import { engineInfo, searchRequest } from "../src/game/search-engines.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";

test("advanced defaults to the match pair without changing the other engines", () => {
  const s = newGame(DEFAULT_CONFIG);
  assert.equal(searchRequest(s).engine, "baseline");
  s.config = { ...DEFAULT_CONFIG, difficulty: "hard", aiEngine: "baseline" };
  assert.equal(searchRequest(s).engine, "speed10Draft");
  assert.match(engineInfo(s.config).name, /10 秒/);
  s.config.aiEngine = "hybrid22";
  assert.equal(searchRequest(s).engine, "hybrid22");
  s.config.difficulty = "easy";
  assert.equal(searchRequest(s).engine, "baseline");
});

test("advanced uses 5s for draft then 10s shared by the entire first die", async () => {
  async function load(name: string) {
    let clock = 0;
    return instantiateCore(
      readFileSync(
        new URL("../src/game/wasm/" + name + ".wasm", import.meta.url),
      ),
      () => (clock += 0.1),
    );
  }
  const engines = {
    speed10Draft: await load("speed10-draft"),
    speed10: await load("speed10"),
  };
  let s = newGame({
    ...DEFAULT_CONFIG,
    difficulty: "hard",
    seed: 9123101,
    dieSetup: "random-v1",
    confirmRewardsAfterStep: 0,
  });
  let firstDie = false;
  let searched = 0;
  while (s.turn === 0) {
    assert.ok(s.steps < 60);
    if (s.phase === "turn") firstDie = true;
    const { engine, game } = searchRequest(s);
    assert.equal(engine, firstDie ? "speed10" : "speed10Draft");
    assert.equal(game.config.difficulty, "normal");
    assert.equal(s.config.difficulty, "hard");
    if (!firstDie && s.actor === 0) {
      s = core.advance(s, core.actions(s)[0]);
      continue;
    }
    assert.ok(engine === "speed10" || engine === "speed10Draft");
    const result = engines[engine].choose(game);
    if (s.phase === "draft")
      assert.equal(result.diagnostics?.remainingMs, 5000);
    if (firstDie) {
      if (!searched) assert.equal(result.diagnostics?.remainingMs, 10000);
      else
        assert.ok(
          result.diagnostics!.cacheHit ||
            result.diagnostics!.remainingMs! <= 10001 - searched,
        );
      searched += result.elapsedMs;
    }
    s = core.advance(s, result.action);
  }
  assert.ok(searched > 0 && searched < 10010);
});
