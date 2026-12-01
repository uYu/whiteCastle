import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("C++ proposes a distinct realized-score path while preserving each root's ordinary plan", () => {
  const dir = mkdtempSync(join(tmpdir(), "whitecastle-score-candidates-"));
  try {
    const flags = ["-std=c++20", "-O1", "-Wall", "-Wextra", "-Wpedantic", "-Werror"];
    if (process.platform === "darwin") {
      const sdk = execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }).trim();
      flags.push("-isystem", join(sdk, "usr/include/c++/v1"));
    }
    const source = fileURLToPath(new URL("./realized-score-candidates.cpp", import.meta.url));
    const binary = join(dir, "check");
    execFileSync(process.env.CXX ?? "c++", [...flags, source, "-o", binary], { timeout: 60000 });
    execFileSync(binary, [], { timeout: 10000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
