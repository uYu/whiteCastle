import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const directory = resolve(process.argv[2]);
assert.ok(existsSync(resolve(directory, "selection.json")));
// A local audit fixture loads the saved game before mounting the unchanged
// production React UI. It avoids native file-chooser integration and is not
// part of the shipped application's entry point.
writeFileSync(
  resolve(directory, "capture.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 对照终局</title></head><body><div id="root"></div><script type="module">
const number = Number(new URL(location.href).searchParams.get('game'));
if (!Number.isInteger(number) || number < 1) throw Error('Missing game number');
const response = await fetch(new URL('replays/game-'+number+'.json', location.href));
if (!response.ok) throw Error('Replay unavailable');
const save = await response.json();
if (save.version !== 1 || save.rulesVersion !== 2) throw Error('Unexpected replay format');
localStorage.setItem('white-castle-save-v1', JSON.stringify(save));
await import('/src/main.tsx');
</script></body></html>`,
);
console.log(resolve(directory, "capture.html"));
