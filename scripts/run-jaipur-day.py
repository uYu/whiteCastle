"""Train a frozen White Castle outcome-Q runtime for 24 active hours."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
from datetime import datetime, timezone
import fcntl
import hashlib
import html
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path("outputs/jaipur-outcome-v2")
SEED_BASE = 920000000
LABELS = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]
BATCH = 40
HORIZON = 24 * 3600
WORKERS = 4
NODE = shutil.which("node")


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def read(path):
    return json.loads(path.read_bytes())


def save(path, value):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def freeze(run):
    runtime = run / "runtime"
    if runtime.exists():
        for name, expected in read(runtime / "manifest.json").items():
            if digest(runtime / name) != expected:
                raise ValueError("Modified frozen runtime: " + name)
        return
    with tempfile.TemporaryDirectory(dir=run) as tmp:
        staging = Path(tmp) / "runtime"
        wanted = [ROOT / "package.json", ROOT / "native/white_castle.cpp", ROOT / "native/wasm-build.json",
                  ROOT / SOURCE / "model.json", ROOT / SOURCE / "core.wasm",
                  ROOT / "outputs/value-opening-retrain-20261115-v2/dataset-manifest.json"]
        reference = ROOT / "outputs/jaipur-outcome-match-5s"
        wanted.extend([reference / "protocol.json", reference / "match-report.json", *reference.glob("openings/*.json")])
        wanted.extend((ROOT / "src/game").rglob("*"))
        wanted.extend((ROOT / "scripts").glob("*jaipur*"))
        wanted.extend(ROOT / "scripts" / name for name in ["douzero-core.hpp", "douzero-worker.ts",
                     "value-neural-encoder.hpp", "uct-uniform.ts", "uct-value-offline.ts",
                     "native-runtime.ts", "fixed-opening.ts"])
        manifest = {}
        for path in sorted(set(wanted)):
            if not path.is_file():
                continue
            rel = path.relative_to(ROOT)
            dest = staging / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, dest)
            manifest[str(rel)] = digest(dest)
        for name in ("jaipur-day-actor.ts", "jaipur_day_learner.py", "jaipur-day-eval.mjs"):
            if "scripts/" + name not in manifest:
                raise FileNotFoundError(name)
        save(staging / "manifest.json", manifest)
        staging.rename(runtime)


def invoke(command, runtime, retries=2, timeout=300):
    for attempt in range(1, retries + 1):
        try:
            subprocess.run(list(map(str, command)), cwd=runtime, check=True, timeout=timeout)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if attempt == retries:
                raise
            time.sleep(2)


def detail(run, first, last):
    games = [read(run / f"games/{i:08}/scores.json") for i in range(first, last + 1)]
    rivals = [g for g in games if g["opponent"] == "default"]
    if len(rivals) != 10 or sum(g["modelSeat"] for g in rivals) != 5:
        raise ValueError("Incomplete balanced batch")
    if not all(g["cppReplayVerified"] and list(map(sum, g["scores"])) == g["totals"] for g in games):
        raise ValueError("Invalid scores or replay")
    prefix = run / f"batches/{games[0]['generation']:06}"
    temp = prefix.with_suffix(".csv.tmp")
    with temp.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["局", "种子", "对手", "座次", "控制方", *LABELS, "总分", "胜", "回放"])
        for g in games:
            for seat in (0, 1):
                who = "默认 AI" if g["opponent"] == "default" and seat != g["modelSeat"] else "当前模型"
                writer.writerow([g["game"], g["seed"], g["opponent"], seat, who, *g["scores"][seat],
                                 g["totals"][seat], int(seat == g["winner"]), f"../games/{g['game']:08}/replay.json"])
    temp.replace(prefix.with_suffix(".csv"))
    return {"generation": games[0]["generation"], "firstGame": first, "lastGame": last,
            "selfGames": BATCH-len(rivals), "defaultGames": len(rivals),
            "defaultWins": sum(g["modelSeat"] == g["winner"] for g in rivals),
            "defaultMeanMargin": sum(g["totals"][g["modelSeat"]]-g["totals"][1-g["modelSeat"]] for g in rivals)/len(rivals),
            "samples": sum(g["samples"] for g in games), "replayed": len(games)}


def report(run, state):
    phase_names = {"starting":"初始化", "building":"编译当前模型", "sampling":"采集对局", "updating":"更新权重",
                   "evaluation":"固定开局换边评测", "complete":"已完成", "failed":"运行中断"}
    rows = []
    for n in range(state["generation"], 0, -1):
        batch = read(run / f"batches/{n:06}.json")
        rows.append(f'<tr><td>{n}</td><td>{batch["firstGame"]}–{batch["lastGame"]}</td><td>{batch["defaultWins"]}/10</td>'
                    f'<td>{batch["defaultMeanMargin"]:+.1f}</td><td><a href="batches/{n:06}.csv">双方七项得分</a></td>'
                    f'<td><a href="checkpoints/{n:06}/checkpoint.json">训练指标</a></td></tr>')
    links = []
    for name in ("06h", "12h", "18h", "final"):
        path = run / "evaluations" / name
        if (path / "report.html").exists():
            links.append(f'<a href="evaluations/{name}/report.html">{name} 十局逐项得分与回放</a>')
    page = f"""<!doctype html><html lang="zh"><meta charset="utf-8"><meta http-equiv="refresh" content="60">
<title>白城 · 胜负价值模型日训</title><style>body{{font:16px system-ui;max-width:900px;margin:44px auto;padding:0 16px;color:#25342d}}td,th{{padding:7px 14px;text-align:left;border-bottom:1px solid #ddd}}a{{color:#246753}}table{{border-collapse:collapse}}</style>
<h1>白城 · 胜负价值模型日训</h1><p>{phase_names.get(state["phase"],html.escape(state["phase"]))} · 已完成 {state["games"]} 局 · 已更新 {state["generation"]} 代 · 有效训练 {state["activeSeconds"]/3600:.2f} / 24 小时。</p>
<p>每代当前模型自弈 30 局，对默认 AI 10 局，双方每次完整骰子行动共用 2 秒。表中胜场和分差取该代采样时对默认 AI 的 10 局，含探索。</p>
<p><a href="state.json">实时状态</a> · <a href="protocol.json">训练配置</a> · <a href="games/">逐局回放及计分</a> · <a href="checkpoints/">模型存档</a></p>
<p>{' · '.join(links)}</p><table><tr><th>代</th><th>训练局</th><th>对默认胜场</th><th>平均分差</th><th>计分</th><th>模型</th></tr>{''.join(rows)}</table></html>"""
    temp = run / "index.html.tmp"
    temp.write_text(page)
    temp.replace(run / "index.html")


def train(run):
    runtime = ROOT
    state_file = run / "state.json"
    state = read(state_file) if state_file.exists() else {
        "startedAt": now(), "phase": "starting", "activeSeconds": 0, "generation": 0,
        "games": 0, "evaluations": {}, "samples": 0}
    if state["phase"] == "complete":
        return
    last_clock = time.monotonic()
    counting = False

    def publish(phase, active=True, render=True, **updates):
        nonlocal last_clock, counting
        tick = time.monotonic()
        if counting:
            state["activeSeconds"] += tick-last_clock
        last_clock, counting = tick, active
        state.update(updates, phase=phase, updatedAt=now(), pid=os.getpid())
        state.pop("error", None)
        if "error" in updates:
            state["error"] = updates["error"]
        save(state_file, state)
        if render:
            report(run, state)

    def checkpoint(n):
        return run / f"checkpoints/{n:06}"

    def evaluate(label):
        dest = run / "evaluations" / label
        publish("evaluation", active=False, evaluating=label)
        invoke([NODE, "--experimental-strip-types", "scripts/jaipur-day-eval.mjs",
                "--out", dest, "--model", checkpoint(state["generation"]) / "model.json",
                "--suite", "final" if label == "final" else "monitor", "--workers", WORKERS], runtime, timeout=3600)
        stats = read(dest / "match-report.json")
        if stats["games"] != 10 or stats["cppReplayed"] != 10 or stats["modelSha256"] != digest(checkpoint(state["generation"]) / "model.json"):
            raise ValueError("Unverified ten-game evaluation")
        state["evaluations"][label] = {"generation":state["generation"], "modelWins":stats["modelWins"],
                                     "defaultWins":stats["defaultWins"], "meanMargin":stats["meanMargin"]}
        publish("evaluation", active=False, evaluating=None)

    script = [sys.executable, "scripts/jaipur_day_learner.py"]
    try:
        (run / "batches").mkdir(exist_ok=True)
        publish("starting", active=False)
        baseline = run / "baseline-2s.wasm"
        if not baseline.exists() or not Path(str(baseline)+".json").exists():
            invoke([NODE, "scripts/build-jaipur-day-baseline.mjs", baseline], runtime)
        invoke([*script, "init", run, "--model", runtime / SOURCE / "model.json"], runtime)
        while True:
            for hour in (6, 12, 18):
                label = f"{hour:02}h"
                if state["activeSeconds"] >= hour * 3600 and label not in state["evaluations"]:
                    evaluate(label)
            if state["activeSeconds"] >= HORIZON and state["games"] == state["generation"] * BATCH:
                if "final" not in state["evaluations"]:
                    evaluate("final")
                publish("complete", active=False, completedAt=now())
                return
            gen = state["generation"] + 1
            first = (gen-1)*BATCH + 1
            last = gen*BATCH
            parent = checkpoint(gen-1)
            model, core = parent / "model.json", parent / "core.wasm"
            publish("building", collectingGeneration=gen)
            if not (core.exists() and (parent / "core-build.json").exists()):
                invoke([NODE, "scripts/build-jaipur-match.mjs", core, model], runtime)
            existing = {i for i in range(first, last+1) if (run / f"games/{i:08}/scores.json").exists()}
            publish("sampling", games=first-1+len(existing))

            def play(i):
                rival = i % 4 == 0
                seat = (i//4-1) % 2 if rival else i % 2
                invoke([NODE, "--experimental-strip-types", "scripts/jaipur-day-actor.ts", "--out", run,
                        "--model", model, "--core", core, "--generation", gen, "--index", i,
                        "--seed", SEED_BASE+i, "--opponent", "default" if rival else "self",
                        "--model-seat", seat, "--epsilon", "0.10"], runtime)

            with ThreadPoolExecutor(WORKERS) as pool:
                futures = {pool.submit(play, i): i for i in range(first, last+1)}
                for future in as_completed(futures):
                    future.result()
                    existing.add(futures[future])
                    publish("sampling", render=len(existing)%5==0, games=first-1+len(existing))
            publish("updating")
            invoke([*script, "update", run, "--generation", gen, "--first-game", first, "--last-game", last], runtime, timeout=1800)
            summary = detail(run, first, last)
            save(run / f"batches/{gen:06}.json", {**summary, "activeSeconds": state["activeSeconds"]+time.monotonic()-last_clock,
                                                    "modelSha256":digest(checkpoint(gen) / "model.json")})
            publish("updating", generation=gen, samples=state["samples"]+summary["samples"])
    except Exception as exc:
        publish("failed", active=False, error=str(exc))
        traceback.print_exc()
        raise


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=("start", "work"))
    ap.add_argument("run", type=Path)
    args = ap.parse_args()
    run = args.run.resolve()
    run.mkdir(parents=True, exist_ok=True)
    if args.action == "start":
        freeze(run)
        protocol = {"activeHours": 24, "gamesPerGeneration": BATCH, "workers": WORKERS, "selfPlay": 30,
                    "default": 10, "explorationEpsilon": .1, "trainingDieMs": 2000, "evalDieMs": 5000,
                    "trainingSeedBase": SEED_BASE, "monitorHours":[6,12,18], "monitorSeeds":list(range(2026112201,2026112206)),
                    "finalSeeds":list(range(2026112301,2026112306)), "initialSha256":digest(run / "runtime" / SOURCE / "model.json"),
                    "duration":"24 hours collecting, compiling and updating; finish the active batch, evaluate separately.",
                    "trainingSetup":"Production easy for both seats' draft and round settlement; normal default for baseline dice.",
                    "reporting":"defaultWins in each batch counts the model wins against the default AI."}
        if not (run / "protocol.json").exists():
            save(run / "protocol.json",protocol)
        elif protocol != read(run / "protocol.json"):
            raise ValueError("Different training protocol")
        os.execv(sys.executable, [sys.executable, "-u", str(run / "runtime/scripts/run-jaipur-day.py"), "work", str(run)])
    with (run / "controller.lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        train(run)


if __name__ == "__main__":
    main()
