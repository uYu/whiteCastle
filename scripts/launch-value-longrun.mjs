import assert from "node:assert/strict";
import { readFileSync, writeFileSync, openSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawn } from "node:child_process";
const root = resolve(process.argv[2]),
  config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
const loggerOnly = process.argv.includes("--logger-only");
const start = (exe, args, file, env = {}) => {
  const fd = openSync(join(root, file), "a");
  const p = spawn(exe, args, {
    cwd: root,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, ...env },
  });
  p.unref();
  return p.pid;
};
let pid;
if (!loggerOnly) {
  if (existsSync(join(root, "controller.lock"))) {
    const previous = JSON.parse(
      readFileSync(join(root, "controller.lock"), "utf8"),
    );
    let live = true;
    try {
      process.kill(previous.pid, 0);
    } catch (e) {
      if (e.code === "ESRCH") live = false;
      else throw e;
    }
    assert.ok(!live, "Already running");
  }
  pid = start(
    config.node,
    [join(root, "runtime/scripts/value-longrun-controller.mjs"), root],
    "run.log",
    config.env ?? {},
  );
  const caffeinatePid = start(
    "/usr/bin/caffeinate",
    ["-is", "-w", String(pid)],
    "caffeinate.log",
  );
  writeFileSync(
    join(root, "launcher.json"),
    JSON.stringify(
      {
        pid,
        caffeinatePid,
        startedAt: new Date().toISOString(),
        preventIdleSleep: true,
        preventSystemSleepOnAC: true,
      },
      null,
      2,
    ) + "\n",
  );
}
if (process.argv.includes("--with-swanlab") || loggerOnly) {
  const loggerPid = start(
    config.python,
    [join(root, "runtime/scripts/value-swanlab.py"), root],
    "swanlab.log",
  );
  writeFileSync(
    join(root, "logger-pid.json"),
    JSON.stringify({ pid: loggerPid }) + "\n",
  );
}
console.log(JSON.stringify({ started: !loggerOnly, root, pid }));
