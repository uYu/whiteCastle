import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame, DEFAULT_CONFIG } from "../src/game/engine.ts";
import type { Task } from "../src/game/types.ts";
import { uniformDecision } from "../scripts/uct-uniform.ts";

test("free rewards survive mixed groups; actual costs, caps and influence remain optional", () => {
  const dir = mkdtempSync(join(tmpdir(), "whitecastle-free-rewards-"));
  try {
    const flags = ["-std=c++20", "-O1", "-Wall", "-Wextra", "-Wpedantic", "-Werror"];
    if (process.platform === "darwin") {
      const sdk = spawnSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" });
      assert.equal(sdk.status, 0, sdk.stderr);
      flags.push("-isystem", join(sdk.stdout.trim(), "usr/include/c++/v1"));
    }
    const binary = join(dir, "check");
    const build = spawnSync(process.env.CXX ?? "c++", [...flags,
      "tests/search-free-rewards.cpp", "-o", binary], { encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(binary, [], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    console.log(run.stdout.trim());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const rewardSafeRoot = process.env.WC_REWARD_SAFE_ROOT;
test("MCTS tree expansion, proposals and rollouts share the C++ reward filter", {skip: !rewardSafeRoot}, async () => {
  for (const name of ["atomic", "legacy", "macro", "stochastic"]) {
    const path = join(rewardSafeRoot!, name);
    assert.ok(existsSync(join(path, "manifest.json")), name);
    const source = readFileSync(join(path, "reward-safe.cpp"), "utf8");
    const begin = source.indexOf("vector<Action> searchActions(");
    const afterHelper = source.indexOf("\n}\n", begin) + 3;
    const abi = source.indexOf("int count(int limit = 2048)");
    assert.ok(begin > 0 && afterHelper > begin && abi > afterHelper);
    assert.ok(!/\blegal\(/.test(source.slice(afterHelper, abi)), name + " has unfiltered search actions");
    assert.ok(source.slice(abi).includes("auto actions = legal(s);"), "Human ABI remains unfiltered");
    const bytes = readFileSync(join(path, "after.wasm"));
    const fixture = (task: Task) => {
      const s = newGame({...DEFAULT_CONFIG, seed: 9185});
      s.phase = "resolve"; s.round = 3; s.turn = 5; s.actor = 0;
      s.order = [1, 0]; s.draftOrder = [];
      s.players.forEach((p, i) => {
        p.food=p.iron=p.pearl=p.coin=p.seal=p.point=p.influence=0;
        p.courtiers=[];p.gardeners=[];p.warriors=[];p.lanterns=[];p.turns=i===0?2:3;
      });
      s.pending = [task, {kind:"endTurn"}]; return s;
    };
    const core = await instantiateCore(bytes);
    let s = fixture({kind:"resource",n:3});
    s.players[0].food=7;s.players[0].iron=6;s.players[0].pearl=7;
    assert.equal(core.actions(s).length, 4);
    const choose = uniformDecision(core,s,50);
    assert.deepEqual(choose.action,{type:"resource",resource:"iron"},name);
    s=core.advance(s,choose.action);
    assert.deepEqual(uniformDecision(core,s,50).action,{type:"stop"},name);
    s=core.advance(s,{type:"stop"});assert.equal(s.phase,"over");assert.equal(s.turn,6);
    const freeCore=await instantiateCore(bytes);
    let free=fixture({kind:"group",effects:[{kind:"gain",resource:"point",n:1},{kind:"gain",resource:"coin",n:1}]});
    const freeDecision=uniformDecision(freeCore,free,50);
    assert.equal(freeDecision.action.type,"choose",name);
    assert.ok(freeDecision.roots.every(r=>r.action.type!=="stop"),name);
    free=freeCore.advance(free,freeDecision.action);
    assert.equal(free.phase,"over");assert.equal(free.players[0].point,1);assert.equal(free.players[0].coin,1);
    const choiceCore=await instantiateCore(bytes);
    const capped=fixture({kind:"choice",effects:[{kind:"gain",resource:"food",n:1},{kind:"gain",resource:"iron",n:1}]});
    capped.players[0].food=7;capped.players[0].iron=6;
    assert.deepEqual(uniformDecision(choiceCore,capped,50).action,{type:"choose",index:1},name);
    const mixedCore=await instantiateCore(bytes);
    let mixed=fixture({kind:"group",effects:[{kind:"gain",resource:"point",n:2},
      {kind:"pay",resource:"seal",n:1,effect:{kind:"gain",resource:"point",n:3}}]});
    for(let step=0;mixed.phase!=="over";step++) {
      assert.ok(step<6);mixed=mixedCore.advance(mixed,uniformDecision(mixedCore,mixed,50).action);
    }
    assert.equal(mixed.players[0].point,2,name);assert.equal(mixed.players[0].seal,0,name);
    for(const task of [
      {kind:"influence",n:1},
      {kind:"overflow",n:2},
      {kind:"pay",resource:"seal",n:1,effect:{kind:"gain",resource:"point",n:3}},
    ] as Task[]){
      const optional=fixture(task);optional.players[0].seal=1;optional.players[0].influence=5;
      const optionalCore=await instantiateCore(bytes);
      const choice=uniformDecision(optionalCore,optional,50);
      assert.ok(choice.roots.some(r=>r.action.type==="stop"),name+" must retain optional cost/bird/overflow skip");
    }
  }
});

test("production Wasm collects free rewards while humans retain legal skip", async () => {
  const bytes = readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url));
  for (const difficulty of ["easy", "normal", "hard"] as const) {
    const core = await instantiateCore(bytes);
    let s = newGame({ ...DEFAULT_CONFIG, difficulty });
    s.phase = "resolve"; s.round = 3; s.turn = 5; s.actor = 1;
    s.draftOrder = []; s.order = [0, 1];
    s.players[1].food = 0; s.players[1].iron = 5; s.players[1].pearl = 3;
    s.players[1].coin = 9; s.players[1].seal = 0;
    const gain = (resource: "iron" | "pearl", n: number): Task => ({ kind: "gain", resource, n });
    s.pending = [{ kind: "group", effects: [gain("iron", 1), gain("pearl", 1)] }, { kind: "endTurn" }];
    assert.ok(core.actions(s).some(a => a.type === "stop"));
    const choice = core.choose(s);
    assert.equal(choice.action.type, "choose");
    assert.deepEqual(core.choose(s).action, choice.action); // Repeated cached request obeys pruning.
    s = core.advance(s, choice.action);
    assert.equal(s.phase, "over");
    assert.equal(s.players[1].iron, 6); assert.equal(s.players[1].pearl, 4);
  }
});
