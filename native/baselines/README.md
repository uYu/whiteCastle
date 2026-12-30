# 固定评测基线

当前评测采用联动选牌和动态复评。版本、两份引擎的 SHA-256 和编译配置见 [current.json](current.json)。本目录独立于网页游戏的默认 AI。

选牌及起始奖励使用 `draft.wasm`，从首个骰子行动起使用 `die.wasm`，包括之后的支付、领取与轮末决策。每个座位各用独立实例，连锁选择复用同一实例。标准档每次完整骰子行动共享 5 秒，选牌及起始奖励共享另一个 5 秒预算。

## 复测

在项目根目录运行以下命令。输出目录需使用新名称。

```sh
node scripts/build-current-baseline-match.mjs outputs/baseline-rematch
node --experimental-strip-types scripts/run-resource-search-ab.mjs outputs/baseline-rematch --long-match 10 100
```

构建脚本直接从 Git 提交 `5647a6f` 读取老基线源码和 Wasm，逐项核验源码和可执行文件指纹。选牌引擎在同一份骰子引擎源码上通过 `scripts/compose-opening-pick.mjs` 加入 `scripts/linked-opening-pick.hpp`，只改变选牌阶段。两个引擎分别使用 `compile.json` 内的编译参数。

首次新老基线对测使用种子 7125301 至 7125350。再次运行时会在本机对战协议中查重，按 50 个新开局交换座位。打开输出目录中的 `live.html` 可查看双方各九动的投影分曲线。每 10 局核验一次，完赛后 `index.html` 提供逐局七项计分，`opening-pairs.csv` 记录换座后的选牌差异与胜负。对局和回放保存在忽略提交的 `outputs/` 下。
