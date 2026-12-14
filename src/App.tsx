import { SEARCH_ENGINES } from "./game/search-engines.ts";
import {
  completedDiceReview,
  confirmDiceReview,
  undoDiceReview,
  currentRoundStart,
  trackOperation,
  undoOperation,
} from "./game/turn-review.ts";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { DiceBridges, TurnSteps } from "./components/TabletopConsole.tsx";
import { TabletopInteraction } from "./components/TabletopInteraction.tsx";
import {
  ResourceMotion,
  ResourceReceipt,
  resourceFlights,
} from "./components/ResourceMotion.tsx";
import type {
  ResourceFlight,
  ResourceReceiptData,
} from "./components/ResourceMotion.tsx";
import type { ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Download,
  History,
  Play,
  RotateCcw,
  Settings2,
  Upload,
  X,
  Check,
  Flag,
  HelpCircle,
} from "lucide-react";
import type {
  Action,
  Card,
  Color,
  Config,
  Game,
  Option,
  Save,
} from "./game/types.ts";
import {
  DEFAULT_CONFIG,
  advance,
  legalOptions,
  newGame,
  prompt,
  ranking,
  rewardInteraction,
  score,
  total,
} from "./game/runtime.ts";
import {
  DAIMYO,
  STARTING,
  DIPLOMATS,
  GARDENS,
  LABEL,
  STEWARDS,
  describe,
} from "./game/data.ts";
import {
  SAVE_KEY,
  RULES_VERSION,
  LEGACY_SAVE_MESSAGE,
  append,
  downloadSave,
  parseSave,
  replay,
} from "./game/storage.ts";
import { reviewCardRows } from "./game/action-review.ts";
import { GameLogLine } from "./components/GameLogLine.tsx";
import { ActionOption } from "./components/ActionOption.tsx";
import { Crest, EffectLine, Glyph } from "./components/Art.tsx";
import {
  OriginalBoard,
  OriginalDomain,
  OriginalCard,
} from "./components/OriginalBoard.tsx";
import type { Inspection } from "./components/OriginalBoard.tsx";
import { art, gardenArt, startingArt } from "./game/art.ts";
import { Rules } from "./components/Rules.tsx";
import { StartingDraft } from "./components/StartingDraft.tsx";
function actionAnchor(action: Action) {
  return action.type === "place"
    ? action.space
    : action.type === "garden"
      ? `garden-${action.index}`
      : action.type === "warrior"
        ? `yard-${action.yard}`
        : action.type === "climb"
          ? action.room
          : action.type === "gate"
            ? "gate"
            : null;
}
function initial() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) {
      const previous = JSON.parse(raw);
      if (
        previous?.version === 1 &&
        previous.rulesVersion !== RULES_VERSION &&
        previous.config &&
        Array.isArray(previous.actions)
      ) {
        return {
          save: null,
          game: null,
          error: LEGACY_SAVE_MESSAGE,
          legacySave: previous as Save,
        };
      }
      const save = parseSave(raw);
      const game = replay(save);
      if (save.config.confirmRewardsAfterStep === undefined) {
        save.config.confirmRewardsAfterStep = game.steps;
        game.config.confirmRewardsAfterStep = game.steps;
      }
      return { save, game, error: "", legacySave: null };
    }
  } catch {
    return {
      save: null,
      game: null,
      error: "本地存档无法读取。你可以导入备份，或开启新对局。",
      legacySave: null,
    };
  }
  return { save: null, game: null, error: "", legacySave: null };
}
const DIFFICULTY = {
  easy: "入门 · 见习家老",
  normal: "标准 · 城下谋士",
  hard: "进阶 · 老练家老",
};
function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? "wide" : ""}`}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-header">
        <span>{title}</span>
        <button className="icon-button" aria-label="关闭" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}
function CardFace({
  card,
  colors,
  compact = false,
  onInspect,
}: {
  card: Card;
  colors?: Color[];
  compact?: boolean;
  onInspect?: (i: Inspection) => void;
}) {
  return (
    <div className="catalog-original-face">
      <OriginalCard
        card={card}
        colors={colors}
        compact={compact}
        onInspect={onInspect}
      />
      <span className="catalog-original-name">{card.name}</span>
    </div>
  );
}
function ResourceBar({
  game,
  index,
  summary = false,
}: {
  game: Game;
  index: number;
  summary?: boolean;
}) {
  const p = game.players[index];
  return (
    <div
      className={`resources ${summary ? "summary-resources" : ""}`}
      aria-label={summary ? `${p.name}当前资源` : undefined}
    >
      {(["food", "iron", "pearl", "coin", "seal"] as const).map((r) => (
        <span
          key={r}
          className={`resource r-${r}`}
          data-resource-anchor={`${index}-${r}`}
          data-resource-motion-target={summary ? `${index}-${r}` : undefined}
          title={`${LABEL[r]}${r === "coin" ? "" : r === "seal" ? "，上限 5" : "，上限 7"}`}
        >
          <Glyph kind={r} size={19} />
          <b className="resource-count" key={p[r]}>
            {p[r]}
          </b>
          <small>
            {r === "coin" ? "钱币" : r === "seal" ? "印章" : LABEL[r]}
          </small>
        </span>
      ))}
    </div>
  );
}
function App() {
  const [loaded] = useState(initial),
    [save, setSave] = useState<Save | null>(loaded.save),
    [game, setGame] = useState<Game | null>(loaded.game),
    [notice, setNotice] = useState(loaded.error),
    [modal, setModal] = useState<
      "rules" | "new" | "cards" | "score" | "inspect" | "log" | null
    >(null),
    [selected, setSelected] = useState<{
      color: Color;
      side: "left" | "right";
    } | null>(null),
    [pause, setPause] = useState(false),
    [speed, setSpeed] = useState(1),
    [busy, setBusy] = useState(false),
    [aiReview, setAIReview] = useState<{
      before: Game;
      option: Option;
      log: string[];
    } | null>(null),
    [lastOperation, setLastOperation] = useState<{
      game: Game;
      save: Save;
    } | null>(null),
    [currentOperation, setCurrentOperation] = useState<{
      game: Game;
      save: Save;
    } | null>(null),
    [actionHost, setActionHost] = useState<HTMLDivElement | null>(null),
    [interactionReset, setInteractionReset] = useState(0),
    [aiReport, setAIReport] = useState(""),
    [config, setConfig] = useState<Config>({
      ...DEFAULT_CONFIG,
      confirmRewardsAfterStep: 0,
    }),
    [viewPlayer, setViewPlayer] = useState(0),
    [historyIndex, setHistoryIndex] = useState<number | null>(null),
    [cardFilter, setCardFilter] = useState("all"),
    [inspection, setInspection] = useState<Inspection | null>(null),
    [flights, setFlights] = useState<ResourceFlight[]>([]),
    [receipt, setReceipt] = useState<ResourceReceiptData | null>(null);
  const fileInput = useRef<HTMLInputElement>(null),
    worker = useRef<Worker | null>(null),
    requestId = useRef(0),
    coreError = useRef(false);
  const shown = useMemo(
    () =>
      historyIndex !== null && save?.rulesVersion === RULES_VERSION
        ? replay(save, historyIndex)
        : game,
    [game, save, historyIndex],
  );
  const reward = useMemo(
    () => (shown ? rewardInteraction(shown) : null),
    [shown],
  );
  const options = useMemo(
    () =>
      shown
        ? legalOptions(shown).filter(
            (option) =>
              option.action.type !== "stop" || reward?.canSkip !== false,
          )
        : [],
    [shown, reward],
  );
  const roundStart = useMemo(
    () =>
      save && game && historyIndex === null
        ? currentRoundStart(save, game)
        : null,
    [save, game, historyIndex],
  );
  const pendingConfirmation = save?.pendingConfirmation;
  const playable =
    !!shown &&
    save?.rulesVersion === RULES_VERSION &&
    historyIndex === null &&
    !pause &&
    !aiReview &&
    !pendingConfirmation &&
    !receipt &&
    !reward?.automatic &&
    shown.players[shown.actor].human &&
    shown.phase !== "over";
  const active = shown?.players[shown.actor];
  const currentUndoReason =
    historyIndex !== null
      ? "回放中不能撤回，请先返回对局。"
      : selected ||
          currentOperation ||
          pendingConfirmation ||
          roundStart !== null ||
          save?.undoStart !== undefined
        ? ""
        : game?.phase === "turn" && game.players[game.actor].human && !aiReview
          ? "还没有开始本次骰子行动，请先选择并放置骰子。"
          : "当前没有可撤回的本次行动。";
  const lastUndoReason =
    historyIndex !== null
      ? "回放中不能撤回，请先返回对局。"
      : lastOperation || save?.undoStart !== undefined
        ? ""
        : "当前没有可撤回的上一步操作。已确认的行动不能撤回。";
  function act(action: Action) {
    if (
      !game ||
      !save ||
      save.rulesVersion !== RULES_VERSION ||
      receipt ||
      save.pendingConfirmation
    )
      return;
    try {
      const next = advance(game, action);
      const operation = trackOperation(save, game, action);
      const confirmation = completedDiceReview(operation, game, next, action);
      const roundAction = action.type === "next" || roundStart !== null;
      const rewardPolicy = rewardInteraction(game);
      const automatic =
        JSON.stringify(rewardPolicy.automatic) === JSON.stringify(action);
      const motion = resourceFlights(game, next, action);
      const rewards = motion.filter((flight) => flight.amount > 0);
      if (action.type === "next") setCurrentOperation({ game, save });
      if (game.players[game.actor].human) {
        setLastOperation({ game, save });
        if (action.type === "place") setCurrentOperation({ game, save });
        if (
          !roundAction &&
          (next.actor !== game.actor ||
            next.turn !== game.turn ||
            next.phase === "over")
        )
          setCurrentOperation(null);
      } else if (
        action.type !== "next" &&
        !automatic &&
        !(rewardPolicy.canSkip === false && rewards.length)
      ) {
        setViewPlayer(game.actor);
        const option = legalOptions(game).find(
          (o) => JSON.stringify(o.action) === JSON.stringify(action),
        );
        setAIReview({
          before: game,
          option: option ?? { action, label: "AI 行动" },
          log: next.log.slice(game.log.length),
        });
      }
      if (motion.length)
        setFlights((previous) => [...previous, ...motion].slice(-24));
      if (rewards.length)
        setReceipt({ id: next.steps, rewards, before: game, action });
      setGame(next);
      setSave({
        ...append(operation, action),
        ...(confirmation ? { pendingConfirmation: confirmation } : {}),
      });
      setSelected(null);
      setNotice("");
    } catch (e) {
      setNotice(String(e));
    }
  }
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    if (
      !game ||
      !reward?.automatic ||
      !game.players[game.actor].human ||
      historyIndex !== null ||
      pause ||
      modal ||
      aiReview ||
      pendingConfirmation ||
      receipt
    )
      return;
    const timer = setTimeout(
      () => actRef.current(reward.automatic!),
      350 / speed,
    );
    return () => clearTimeout(timer);
  }, [
    game,
    reward,
    historyIndex,
    pause,
    modal,
    aiReview,
    pendingConfirmation,
    speed,
    receipt,
  ]);
  useEffect(() => {
    if (!save) return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(save));
    } catch {
      setNotice("浏览器未能保存进度，请导出存档备份。");
    }
  }, [save]);
  useEffect(() => {
    let w: Worker;
    try {
      w = new Worker(new URL("./game/ai.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.current = w;
    } catch {
      worker.current = null;
    }
    return () => {
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);
  useEffect(() => {
    const id = ++requestId.current;
    setBusy(false);
    if (
      !game ||
      save?.rulesVersion !== RULES_VERSION ||
      historyIndex !== null ||
      aiReview ||
      pendingConfirmation ||
      receipt ||
      pause ||
      modal ||
      game.phase === "over" ||
      game.phase === "round" ||
      game.players[game.actor].human
    )
      return;
    setBusy(true);
    let cancelled = false;
    const timeout = setTimeout(
      () => {
        const w = worker.current;
        const fallback = () => {
          if (!cancelled) {
            coreError.current = true;
            setBusy(false);
            setPause(true);
            setNotice(
              "C++ AI 计算失败，对局已暂停。请刷新页面重载核心，存档已保留。",
            );
          }
        };
        if (!w) {
          fallback();
          return;
        }
        w.onmessage = (
          event: MessageEvent<{
            id: number;
            action?: Action;
            error?: string;
            nodes?: number;
            elapsedMs?: number;
            backend?: string;
          }>,
        ) => {
          if (cancelled || event.data.id !== requestId.current) return;
          setBusy(false);
          if (event.data.action) {
            setAIReport(
              event.data.nodes === 0
                ? "执行本次骰子行动计划"
                : `${event.data.nodes ?? 0} 节点 · ${Math.round(event.data.elapsedMs ?? 0)} ms`,
            );
            actRef.current(event.data.action);
          } else fallback();
        };
        w.onerror = fallback;
        w.postMessage({ id, game });
      },
      (game.phase === "turn" ? 550 : 260) / speed,
    );
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [
    game,
    pause,
    modal,
    speed,
    historyIndex,
    aiReview,
    pendingConfirmation,
    receipt,
  ]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 7000);
    return () => clearTimeout(t);
  }, [notice]);
  function start() {
    const legacy =
      save && save.rulesVersion !== RULES_VERSION
        ? save
        : !save
          ? loaded.legacySave
          : null;
    if (legacy) {
      try {
        localStorage.setItem(
          `${SAVE_KEY}-before-card-fix-${Date.now()}`,
          JSON.stringify(legacy),
        );
      } catch {
        setNotice("无法备份旧对局，请先导出旧存档后再开局。");
        return;
      }
    }
    const gameConfig: Config = {
      ...config,
      seed: crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff,
      yardSetup: "random",
      dieSetup: "random-v1",
    };
    const state = newGame(gameConfig);
    setAIReview(null);
    setLastOperation(null);
    setCurrentOperation(null);
    setReceipt(null);
    setFlights([]);
    setGame(state);
    setSave({
      version: 1,
      rulesVersion: RULES_VERSION,
      config: gameConfig,
      actions: [],
    });
    setModal(null);
    setSelected(null);
    setPause(false);
    setHistoryIndex(null);
    setViewPlayer(0);
  }
  function undo(current = false) {
    const reason = current ? currentUndoReason : lastUndoReason;
    if (reason) {
      setNotice(reason);
      return;
    }
    if (current && pendingConfirmation) {
      undoTurn();
      return;
    }
    if (save?.undoStart !== undefined) {
      ++requestId.current;
      const restored = undoOperation(save, current);
      setGame(replay(restored));
      setSave(restored);
      setAIReview(null);
      setBusy(false);
      setLastOperation(null);
      setCurrentOperation(null);
      setSelected(null);
      setFlights([]);
      setReceipt(null);
      setInteractionReset((n) => n + 1);
      setNotice(
        current
          ? "已撤回本次完整行动，包括印章兑换。"
          : "已撤回上一步；确认行动结束前仍可继续撤回。",
      );
      return;
    }
    if (current && selected) {
      setSelected(null);
      setInteractionReset((n) => n + 1);
      return;
    }
    const snapshot = current
      ? (currentOperation ??
        (roundStart !== null && save
          ? {
              game: replay(save, roundStart),
              save: { ...save, actions: save.actions.slice(0, roundStart) },
            }
          : null))
      : lastOperation;
    if (!snapshot || historyIndex !== null) return;
    ++requestId.current;
    setAIReview(null);
    setBusy(false);
    setSave(snapshot.save);
    setGame(snapshot.game);
    setLastOperation(null);
    setCurrentOperation(null);
    setSelected(null);
    setFlights([]);
    setReceipt(null);
    setInteractionReset((n) => n + 1);
    setNotice(
      current
        ? roundStart !== null
          ? "已撤回整段轮末庭园行动及连锁奖励。"
          : "已撤回当前骰子行动。"
        : "已撤回最后一个操作。",
    );
  }
  function confirmTurn() {
    if (!save?.pendingConfirmation) return;
    setSave(confirmDiceReview(save));
    setLastOperation(null);
    setCurrentOperation(null);
  }
  function undoTurn() {
    if (!save?.pendingConfirmation) return;
    ++requestId.current;
    const isRound = save.pendingConfirmation.kind === "round";
    const restored = undoDiceReview(save);
    setGame(replay(restored));
    setSave(restored);
    setAIReview(null);
    setBusy(false);
    setLastOperation(null);
    setCurrentOperation(null);
    setSelected(null);
    setViewPlayer(0);
    setFlights([]);
    setReceipt(null);
    setInteractionReset((n) => n + 1);
    setNotice(
      isRound
        ? "已撤回整段轮末庭园行动及连锁奖励。"
        : "已撤回本次骰子行动，可以重新选择骰子。",
    );
  }
  async function importFile(file: File) {
    try {
      const next = parseSave(await file.text());
      setAIReview(null);
      setLastOperation(null);
      setCurrentOperation(null);
      setReceipt(null);
      setFlights([]);
      const restored = replay(next);
      if (next.config.confirmRewardsAfterStep === undefined) {
        next.config.confirmRewardsAfterStep = restored.steps;
        restored.config.confirmRewardsAfterStep = restored.steps;
      }
      setGame(restored);
      setSave(next);
      setHistoryIndex(null);
      setPause(false);
      setSelected(null);
      setNotice("存档已恢复。");
    } catch (e) {
      setNotice("导入失败：" + String(e));
    }
    if (fileInput.current) fileInput.current.value = "";
  }
  function inspect(item: Inspection) {
    setInspection(item);
    setModal("inspect");
  }
  const actions = options.filter((o) => o.action.type !== "trade");
  const actionStep = aiReview
    ? aiReview.option.action.type === "place"
      ? 2
      : 3
    : shown?.phase === "resolve" || pendingConfirmation
      ? 3
      : shown?.phase === "turn"
        ? selected
          ? 2
          : 1
        : 0;
  const selectDie = (selection: { color: Color; side: "left" | "right" }) =>
    setSelected((previous) =>
      previous?.color === selection.color && previous.side === selection.side
        ? null
        : selection,
    );
  const header = (
    <header className="site-header">
      <a
        className="brand"
        href="#"
        onClick={(e) => {
          e.preventDefault();
          if (game) setModal("new");
        }}
      >
        <img src="./castle.svg" alt="" />
        <span>
          <strong>{shown ? "白鹭城下" : "姬路城"}</strong>
          <small>THE WHITE CASTLE</small>
        </span>
        <img className="brand-heron" src="./heron.svg" alt="" />
      </a>
      {shown && (
        <div className="header-round">
          <span>第</span>
          <strong>{shown.round}</strong>
          <span>轮 / 三轮</span>
          <i>落骰 {shown.turn} / 6</i>
        </div>
      )}
      <nav aria-label="游戏菜单">
        <button aria-label="规则手册" onClick={() => setModal("rules")}>
          <BookOpen size={16} />
          <span>规则手册</span>
        </button>
        <button aria-label="卡牌图鉴" onClick={() => setModal("cards")}>
          <span className="card-icon">▤</span>
          <span>卡牌图鉴</span>
        </button>
        {game && (
          <>
            <button
              aria-label="对局手记"
              title="对局手记"
              onClick={() => setModal("log")}
            >
              <History size={18} />
            </button>
            <button
              aria-label="导出存档"
              title="导出存档"
              onClick={() => save && downloadSave(save)}
            >
              <Download size={17} />
            </button>
            <button
              aria-label="导入存档"
              title="导入存档"
              onClick={() => fileInput.current?.click()}
            >
              <Upload size={17} />
            </button>
          </>
        )}
        <button
          className="nav-new"
          aria-label="对局设置"
          onClick={() => setModal("new")}
        >
          <Settings2 size={16} />
          <span>{game ? "设置" : "对局设置"}</span>
        </button>
      </nav>
    </header>
  );
  const setup = (
    <div className="setup">
      <p className="eyebrow">A CLAN'S LEGACY · 家名之始</p>
      <h2>入城之前</h2>
      <p>你执青岚，电脑执赤松。两位家主，各有九次落骰的机会。</p>
      <label>
        电脑对手
        <select
          value={config.difficulty}
          onChange={(e) =>
            setConfig({
              ...config,
              difficulty: e.target.value as Config["difficulty"],
            })
          }
        >
          {Object.entries(DIFFICULTY).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="field-note">
        {config.difficulty === "easy"
          ? "入门使用快速估值。标准与进阶可选择搜索引擎。"
          : SEARCH_ENGINES[config.aiEngine ?? "baseline"].note}
        {config.difficulty !== "easy" &&
          `每次落骰及连锁选择共用 ${config.difficulty === "hard" ? 8 : 5} 秒。`}
      </p>
      <div className="form-row">
        {config.difficulty !== "easy" && (
          <label>
            搜索引擎
            <select
              value={config.aiEngine ?? "baseline"}
              onChange={(e) =>
                setConfig({ ...config, aiEngine: e.target.value as Config["aiEngine"] })
              }
            >
              {Object.entries(SEARCH_ENGINES).map(([id, engine]) => (
                <option key={id} value={id}>
                  {engine.name}{id !== "baseline" && "（实验）"}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          首轮先手
          <select
            value={config.humanFirst ? "human" : "ai"}
            onChange={(e) =>
              setConfig({ ...config, humanFirst: e.target.value === "human" })
            }
          >
            <option value="human">青岚家 · 你</option>
            <option value="ai">赤松家 · AI</option>
          </select>
        </label>
      </div>
      <button className="primary start-button" onClick={start}>
        开启对局 <ArrowRight size={18} />
      </button>
      <p className="field-note centered">基础规则 · 双人对局 · 本地自动存档</p>
      {game && (
        <p className="field-note centered">
          开启新对局会替换当前自动存档。可先关闭此窗口并导出旧存档。
        </p>
      )}
    </div>
  );
  return (
    <TabletopInteraction
      game={shown}
      options={options}
      actionHost={actionHost}
      resetToken={interactionReset}
      enabled={playable && !modal}
      diceSelected={!!selected}
      onAction={act}
    >
      <ResourceMotion
        flights={flights}
        onFinish={(id) =>
          setFlights((previous) =>
            previous.filter((flight) => flight.id !== id),
          )
        }
      />
      {header}
      {save && save.rulesVersion !== RULES_VERSION && (
        <div className="rules-correction-notice" role="alert">
          <strong>起始卡规则已修正，旧对局需重新开局。</strong>
          <span>旧存档会保留；刷新后可导出备份。</span>
          <button onClick={() => window.location.reload()}>刷新并查看</button>
        </div>
      )}
      <input
        type="file"
        accept=".json,application/json"
        ref={fileInput}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importFile(file);
        }}
      />
      {notice && (
        <div role="status" className="toast">
          {notice}
          <button onClick={() => setNotice("")} aria-label="关闭提示">
            <X size={14} />
          </button>
        </div>
      )}
      {!shown ? (
        <main className="lobby">
          <div className="lobby-copy">
            <p className="eyebrow">HIMEJI, JAPAN · 1761</p>
            <div className="lobby-title">
              <h1>
                九次落骰
                <br />
                一城家名<span>。</span>
              </h1>
              <span className="vertical-text">白鹭翩然，家业长青</span>
            </div>
            <p className="lobby-description">
              庭园、武士与家臣。于方寸之间运筹，
              <br />
              在白鹭之城书写你的家族传奇。
            </p>
            {loaded.legacySave && (
              <div className="legacy-save-notice">
                <p>{LEGACY_SAVE_MESSAGE}</p>
                <button
                  className="text-button"
                  onClick={() => downloadSave(loaded.legacySave!)}
                >
                  <Download size={15} /> 导出旧版原始存档
                </button>
                <small>开始新对局前会另存一份本地备份。</small>
              </div>
            )}
            <button
              className="primary hero-button"
              onClick={() => setModal("new")}
            >
              进入姬路城 <ArrowRight size={19} />
            </button>
            <button
              className="text-button"
              onClick={() => fileInput.current?.click()}
            >
              <Upload size={15} /> 导入已有对局
            </button>
            <div className="lobby-meta">
              <span>
                壱 <b>人机对战</b>
              </span>
              <span>
                弐 <b>三轮博弈</b>
              </span>
              <span>
                参 <b>九次行动</b>
              </span>
            </div>
          </div>
          <div className="lobby-art">
            <div className="original-lobby-scene">
              <img
                className="lobby-board-art"
                src={art("board-main")}
                alt="姬路城原版版图"
              />
              <img
                className="lobby-card-front"
                src={art("steward-5")}
                alt="执事卡"
              />
              <img
                className="lobby-card-back"
                src={art("diplomat-3")}
                alt="外交官卡"
              />
              <span className="lobby-art-stamp">白鷺城</span>
            </div>
            <div className="art-caption">
              <span>播磨国 · 姬路</span>
              <span>THE CASTLE OF THE WHITE HERON</span>
            </div>
          </div>
        </main>
      ) : (
        <main className="game-shell">
          {historyIndex !== null && save && (
            <div className="replay-bar">
              <History size={16} />
              <b>对局回放</b>
              <button
                disabled={historyIndex === 0}
                onClick={() => setHistoryIndex(Math.max(0, historyIndex - 1))}
              >
                <ArrowLeft size={15} />
              </button>
              <input
                aria-label="回放进度"
                type="range"
                min="0"
                max={save.actions.length}
                value={historyIndex}
                onChange={(e) => setHistoryIndex(Number(e.target.value))}
              />
              <span>
                {historyIndex} / {save.actions.length}
              </span>
              <button
                disabled={historyIndex === save.actions.length}
                onClick={() =>
                  setHistoryIndex(
                    Math.min(save.actions.length, historyIndex + 1),
                  )
                }
              >
                <ArrowRight size={15} />
              </button>
              <button onClick={() => setHistoryIndex(null)}>返回对局</button>
            </div>
          )}
          {pendingConfirmation &&
            !receipt &&
            historyIndex === null &&
            actionHost &&
            createPortal(
              <aside
                className="tabletop-action-guide turn-confirmation"
                aria-label="确认本次行动"
              >
                <div className="action-guide-heading" aria-live="polite">
                  <span className="action-guide-step">你的行动已完成</span>
                  <strong>
                    {pendingConfirmation.kind === "round"
                      ? "确认轮末庭园行动"
                      : "确认本次骰子行动"}
                  </strong>
                  <p>
                    {pendingConfirmation.kind === "round"
                      ? "轮末庭园及连锁奖励已全部结算。确认后进入下一轮，也可以整段撤回重新选择。"
                      : "本次行动及连锁奖励已全部结算。确认后继续对局，也可以撤回本次行动重新选择。"}
                  </p>
                </div>
                <div className="action-guide-choices turn-confirmation-buttons">
                  <button className="primary" onClick={confirmTurn}>
                    确认行动 <Check size={16} />
                  </button>
                  <button onClick={undoTurn}>
                    <RotateCcw size={16} /> 撤回本次行动
                  </button>
                </div>
              </aside>,
              actionHost,
            )}
          {reward?.automatic &&
            !receipt &&
            shown.players[shown.actor].human &&
            !pendingConfirmation &&
            !aiReview &&
            !pause &&
            historyIndex === null &&
            actionHost &&
            createPortal(
              <aside
                className="tabletop-action-guide"
                aria-label="自动领取收益"
                aria-live="polite"
              >
                <div className="action-guide-heading">
                  <strong>正在领取收益…</strong>
                  <p>资源自动到账。</p>
                </div>
              </aside>,
              actionHost,
            )}
          {receipt &&
            historyIndex === null &&
            actionHost &&
            createPortal(
              <ResourceReceipt
                key={receipt.id}
                receipt={receipt}
                players={shown.players.map((player) => player.name)}
                duration={Math.max(
                  1200,
                  1800 / speed,
                  ...receipt.rewards.map((reward) => 1100 + reward.delay),
                )}
                onFinish={(id) =>
                  setReceipt((current) => (current?.id === id ? null : current))
                }
              />,
              actionHost,
            )}
          {aiReview &&
            !receipt &&
            historyIndex === null &&
            actionHost &&
            createPortal(
              <aside
                className="tabletop-action-guide ai-action-review"
                aria-label="AI 行动展示"
              >
                <div className="action-guide-heading" aria-live="polite">
                  <span className="action-guide-step">赤松家 · 刚刚执行</span>
                  <strong>
                    {aiReview.option.action.type === "place"
                      ? "取骰并放置"
                      : "行动结果"}
                  </strong>
                  {aiReview.option.detail &&
                    ![
                      "place",
                      "choose",
                      "pay",
                      "gate",
                      "climb",
                      "domain",
                      "castle",
                    ].includes(aiReview.option.action.type) && (
                      <p>{aiReview.option.detail}</p>
                    )}
                </div>
                <div className="action-guide-choices">
                  <ActionOption
                    game={aiReview.before}
                    option={aiReview.option}
                  />
                </div>
                {aiReview.option.action.type !== "place" &&
                  !!aiReview.log.length && (
                    <ul>
                      {aiReview.log.map((line, i) => (
                        <li key={i}>
                          <GameLogLine text={line} />
                        </li>
                      ))}
                    </ul>
                  )}
                <div className="action-guide-footer">
                  <span>版图已更新，点击后继续</span>
                  {(actionAnchor(aiReview.option.action) ||
                    reviewCardRows(
                      aiReview.before,
                      aiReview.option.action,
                    )) && (
                    <button
                      onClick={() => {
                        document
                          .querySelector(`[data-ai-review="true"]`)
                          ?.scrollIntoView({
                            block: "center",
                            behavior: "smooth",
                          });
                      }}
                    >
                      定位 AI 行动 ↑
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setAIReview(null);
                      setViewPlayer(shown.actor);
                    }}
                    disabled={pause}
                  >
                    {shown.phase === "over"
                      ? "查看终局"
                      : shown.players[shown.actor].human
                        ? "看清了，开始我的操作"
                        : "看清了，继续 AI 下一步"}{" "}
                    →
                  </button>
                </div>
              </aside>,
              actionHost,
            )}
          <div className="play-layout">
            <div className="table-column">
              <div className="players-summary">
                {shown.players.map((p, i) => (
                  <div
                    key={i}
                    className={`player-summary p${i} ${shown.actor === i && shown.phase !== "over" ? "is-turn" : ""}`}
                  >
                    <div className="player-summary-heading">
                      <Crest size={37} red={i === 1} />
                      <div>
                        <b>
                          {p.name}
                          <span>{p.human ? "你" : "AI"}</span>
                        </b>
                        <small>
                          {p.turns}/3 骰 · 影响 {p.influence}
                        </small>
                      </div>
                      <button
                        title={
                          p.human ? "查看你的计分明细" : "查看 AI 的计分明细"
                        }
                        aria-label={`${p.human ? "你的" : "AI 的"}计分明细：${total(shown, i)} 分`}
                        onClick={() => setModal("score")}
                        className="point-total"
                      >
                        {total(shown, i)}
                        <small>预计分</small>
                      </button>
                    </div>
                    <ResourceBar game={shown} index={i} summary />
                  </div>
                ))}
              </div>

              <OriginalBoard
                game={shown}
                reviewAction={
                  historyIndex === null
                    ? (receipt?.action ?? aiReview?.option.action)
                    : undefined
                }
                reviewBefore={
                  historyIndex === null
                    ? (receipt?.before ?? aiReview?.before)
                    : undefined
                }
                selected={selected}
                playable={playable}
                onSelect={selectDie}
                onAction={act}
                onInspect={inspect}
              />
              <div className="domain-pair">
                {shown.players.map((p, i) => (
                  <section
                    className={`domain-panel original-domain-panel domain-clan-${i} ${viewPlayer === i ? "is-viewed" : ""}`}
                    key={i}
                    aria-label={`${p.name}个人领地`}
                  >
                    <div className="domain-header">
                      <button
                        className="domain-clan-heading"
                        onClick={() => setViewPlayer(i)}
                      >
                        <Crest size={23} red={i === 1} />
                        <b>
                          {p.name}
                          <span className="domain-owner-badge">
                            {p.human ? "你" : "AI"}
                          </span>
                        </b>
                        <small>{p.human ? "你的领地" : "AI 领地"}</small>
                      </button>
                      <button
                        className="inspect-domain-button"
                        onClick={() =>
                          inspect({
                            title: "原版个人领地",
                            image: art("domain-board"),
                            description:
                              "从左到右派出族人，逐步揭开每行资源收益。放置同色骰子后获得可见收益，再执行右侧行动卡对应行。",
                          })
                        }
                      >
                        放大 ↗
                      </button>
                    </div>
                    <OriginalDomain
                      game={shown}
                      player={i}
                      reviewBefore={
                        historyIndex === null
                          ? (receipt?.before ?? aiReview?.before)
                          : undefined
                      }
                      reviewAction={
                        historyIndex === null
                          ? (receipt?.action ?? aiReview?.option.action)
                          : undefined
                      }
                      selected={selected}
                      playable={playable}
                      onAction={act}
                      onInspect={inspect}
                    />
                  </section>
                ))}
              </div>
            </div>
            <aside className="game-sidebar">
              <section className={`decision-panel ${busy ? "thinking" : ""}`}>
                <div className="decision-label">
                  <span className={`status-dot ${busy ? "pulse" : ""}`} />
                  {historyIndex !== null
                    ? "回放中"
                    : receipt
                      ? "资源到账"
                      : aiReview
                        ? "赤松家 · 行动回顾"
                        : pendingConfirmation
                          ? "等待你确认"
                          : pause
                            ? "对局已暂停"
                            : shown.phase === "over"
                              ? "终局"
                              : shown.phase === "round"
                                ? "轮末结算"
                                : active?.human
                                  ? `你的回合 · ${actionStep === 1 ? "拿取骰子" : actionStep === 2 ? "放置骰子" : "执行行动"}`
                                  : "赤松家 · 行动中"}
                  <span>
                    {shown.phase === "over"
                      ? "終"
                      : `0${Math.min(9, (shown.round - 1) * 3 + (active?.turns ?? 0) + 1)}`}{" "}
                    / 09
                  </span>
                </div>
                {["turn", "resolve"].includes(shown.phase) && (
                  <TurnSteps step={actionStep} />
                )}
                <div className="action-panel-host" ref={setActionHost} />
                {shown.phase === "turn" &&
                  !receipt &&
                  !pendingConfirmation &&
                  !aiReview && (
                    <DiceBridges
                      game={shown}
                      options={options}
                      selected={selected}
                      enabled={playable && !modal}
                      onSelect={selectDie}
                    />
                  )}
                {!pendingConfirmation &&
                  !receipt &&
                  !aiReview &&
                  (historyIndex !== null ||
                    pause ||
                    ["draft", "round", "over"].includes(shown.phase)) && (
                    <h2>{pause ? "稍作歇息" : prompt(shown)}</h2>
                  )}
                {busy && (
                  <div className="thinking-row">
                    <span />
                    <span />
                    <span />
                    <small>赤松家正在运筹…</small>
                  </div>
                )}
                {!pendingConfirmation &&
                  !receipt &&
                  !aiReview &&
                  (shown.phase === "over" ? (
                    <div className="over-summary">
                      <Flag size={30} />
                      <h3>
                        {shown.players[ranking(shown)[0]].human
                          ? "你赢了！"
                          : "AI 获胜，再谋一局。"}
                      </h3>
                      <p>
                        <span className="score-owner-label">你</span>{" "}
                        {total(shown, 0)} :{" "}
                        <span className="score-owner-label">AI</span>{" "}
                        {total(shown, 1)}
                      </p>
                      <button
                        className="primary"
                        onClick={() => setModal("score")}
                      >
                        查看最终计分 <ChevronRight size={15} />
                      </button>
                      <button
                        className="text-button"
                        onClick={() => setModal("new")}
                      >
                        再开一局
                      </button>
                    </div>
                  ) : shown.phase === "round" ? (
                    <>
                      <div className="round-note">
                        先手已更新。仅桥上仍有骰子的庭园触发；新放置的园丁不会在本阶段再次触发。
                      </div>
                      <button
                        className="primary"
                        disabled={
                          historyIndex !== null ||
                          !!aiReview ||
                          !!pendingConfirmation ||
                          pause
                        }
                        onClick={() => act({ type: "next" })}
                      >
                        结算庭园 <ArrowRight size={16} />
                      </button>
                    </>
                  ) : pause ? (
                    <button className="primary" onClick={() => setPause(false)}>
                      继续对局 <Play size={15} />
                    </button>
                  ) : shown.phase === "draft" ? (
                    <StartingDraft
                      game={shown}
                      options={actions}
                      enabled={playable}
                      onAction={act}
                      onInspect={inspect}
                    />
                  ) : null)}
              </section>
              <section className="control-panel">
                <h2>
                  <Play size={17} />
                  对局控制
                  <small>
                    {historyIndex !== null
                      ? "正在回放"
                      : pause
                        ? "已暂停"
                        : "本地自动存档"}
                  </small>
                </h2>
                <nav className="game-tools" aria-label="对局工具">
                  <button
                    className="icon-button"
                    title="撤回本次完整行动（含轮末庭园连锁）"
                    aria-label="撤回当前操作"
                    onClick={() => undo(true)}
                    aria-disabled={!!currentUndoReason}
                  >
                    <RotateCcw size={16} />
                    <span>撤回本次</span>
                  </button>
                  <button
                    className="icon-button"
                    title="撤回上一步（确认行动前可连续撤回）"
                    aria-label="撤回最后一个操作"
                    onClick={() => undo()}
                    aria-disabled={!!lastUndoReason}
                  >
                    <ArrowLeft size={16} />
                    <span>撤回一步</span>
                  </button>
                  <button
                    className={`icon-button ${historyIndex !== null ? "active" : ""}`}
                    title="回放"
                    aria-label="回放"
                    onClick={() => {
                      setReceipt(null);
                      setFlights([]);
                      setHistoryIndex(historyIndex === null ? 0 : null);
                      setSelected(null);
                    }}
                  >
                    <History size={17} />
                    <span>回放</span>
                  </button>
                </nav>{" "}
                <div className="sidebar-bottom">
                  <span>
                    AI：{DIFFICULTY[shown.config.difficulty].split(" · ")[0]}
                    {shown.config.aiEngine && shown.config.aiEngine !== "baseline" &&
                      shown.config.difficulty !== "easy" &&
                      " · " + SEARCH_ENGINES[shown.config.aiEngine].name}
                  </span>
                  <label>
                    播放速度{" "}
                    <select
                      aria-label="AI 动画速度"
                      value={speed}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                    >
                      <option value={0.5}>0.5×</option>
                      <option value={1}>1×</option>
                      <option value={2}>2×</option>
                      <option value={4}>4×</option>
                    </select>
                  </label>
                </div>
              </section>
              <section className="exchange-panel">
                <div className="section-mini-title">
                  <span>印章兑换</span>
                  <small>随时可用</small>
                </div>
                <div>
                  {(["coin", "food", "iron", "pearl"] as const).map((r) => (
                    <button
                      key={r}
                      disabled={
                        !playable ||
                        !options.some(
                          (o) =>
                            o.action.type === "trade" &&
                            o.action.resource === r,
                        )
                      }
                      aria-label={`兑换${LABEL[r]}`}
                      onClick={() => act({ type: "trade", resource: r })}
                    >
                      <span>
                        {r === "coin" ? 1 : 2}
                        <Glyph kind="seal" size={12} />
                      </span>
                      <ArrowRight size={10} />
                      <Glyph kind={r} size={18} />
                    </button>
                  ))}
                </div>
              </section>
              <div className="core-backend">
                <span className="saved-dot" /> C++ / WebAssembly{" "}
                <small>{aiReport}</small>
              </div>
            </aside>
          </div>
          <footer className="game-footer">
            <span>姬路城 · THE WHITE CASTLE</span>
            <span>
              {shown.phase === "over" && (
                <>
                  本局种子 {shown.config.seed} <i>·</i>{" "}
                </>
              )}
              进度仅保存在此浏览器
            </span>
            <button onClick={() => setModal("rules")}>
              <HelpCircle size={13} /> 游戏帮助
            </button>
          </footer>
        </main>
      )}
      {!shown && (
        <footer className="lobby-footer">
          <span>
            THE WHITE CASTLE <i>—</i> 非官方中文桌游实现
          </span>
          <span>无需账号 · 无需联网 · 自动保存</span>
        </footer>
      )}
      {modal === "new" && (
        <Modal title="新对局" onClose={() => setModal(null)}>
          {setup}
        </Modal>
      )}
      {modal === "rules" && (
        <Modal title="游戏规则" onClose={() => setModal(null)} wide>
          <Rules />
        </Modal>
      )}
      {modal === "score" && shown && (
        <Modal
          title={shown.phase === "over" ? "最终计分" : "预计终局计分"}
          onClose={() => setModal(null)}
          wide
        >
          <div className="score-dialog">
            <p className="eyebrow">CLAN PRESTIGE · 家族声望</p>
            <h2>
              {shown.phase === "over"
                ? `${shown.players[ranking(shown)[0]].human ? "你赢了" : "AI 获胜"} · ${shown.players[ranking(shown)[0]].name}`
                : "你的当前计分"}
            </h2>
            {shown.phase !== "over" && (
              <p>按当前局面计算，尚未结束。武士得分会随城内家臣增加而变化。</p>
            )}
            <div className="score-player-totals">
              {shown.players.map((player, index) => (
                <div
                  key={index}
                  className={player.human ? "score-human" : "score-ai"}
                >
                  <span>{player.human ? "你的总分" : "AI 总分"}</span>
                  <strong>{total(shown, index)}</strong>
                  <small>{player.name}</small>
                </div>
              ))}
            </div>
            <table aria-label="双方逐项计分明细">
              <thead>
                <tr>
                  <th scope="col">得分来源</th>
                  {shown.players.map((p, i) => (
                    <th
                      key={i}
                      scope="col"
                      className={p.human ? "score-human" : "score-ai"}
                    >
                      <strong>{p.human ? "你" : "AI"}</strong>
                      <small>{p.name}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.keys(score(shown, 0)).map((k) => (
                  <tr key={k}>
                    <th scope="row">{k}</th>
                    {shown.players.map((player, index) => (
                      <td
                        key={index}
                        className={player.human ? "score-human" : "score-ai"}
                      >
                        {score(shown, index)[k]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">合计</th>
                  {shown.players.map((player, index) => (
                    <td
                      key={index}
                      className={player.human ? "score-human" : "score-ai"}
                    >
                      {total(shown, index)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
            <p className="field-note">
              同分时按第三轮结束后的先手顺序决定胜者。
            </p>
            {shown.phase === "over" && (
              <p className="final-seed">本局种子：{shown.config.seed}</p>
            )}
          </div>
        </Modal>
      )}
      {modal === "inspect" && inspection && (
        <Modal title={inspection.title} onClose={() => setModal(null)} wide>
          <div
            className={`art-inspection ${inspection.image.includes("board-") ? "board-inspection" : ""}`}
          >
            <img src={inspection.image} alt={inspection.title} />
            <div>
              <p className="eyebrow">ORIGINAL COMPONENT · 原版组件</p>
              <h2>{inspection.title}</h2>
              {inspection.description && <p>{inspection.description}</p>}
              {inspection.effects?.map((effect, i) => (
                <div className="inspected-effect" key={i}>
                  <b>{i + 1}</b>
                  <span>{describe(effect)}</span>
                </div>
              ))}
              <p className="art-credit">
                The White Castle © Devir · Joan Guardiet
                <br />
                图像来自用户指定的 Ludex 组件资料。
              </p>
            </div>
          </div>
        </Modal>
      )}
      {modal === "log" && shown && (
        <Modal title="对局手记" onClose={() => setModal(null)}>
          <section className="log-panel full-game-log">
            <ol>
              {[...shown.log].reverse().map((line, index) => (
                <li key={shown.log.length - index}>
                  <span className="log-index">{shown.log.length - index}</span>
                  <p>
                    <GameLogLine text={line} />
                  </p>
                </li>
              ))}
            </ol>
          </section>
        </Modal>
      )}
      {modal === "cards" && (
        <Modal title="卡牌图鉴" onClose={() => setModal(null)} wide>
          <p className="eyebrow">CARDS & COMPONENTS</p>
          <h2>城中万象</h2>
          <p className="catalog-note">
            ◆ 卡在双人局移除。执事翻入灯笼区后每次给 1 钱币，外交官给 1
            分。外交官上行动在领地中覆盖珊瑚、墨黑两行。
          </p>
          <div className="catalog-filters">
            {[
              ["all", "全部"],
              ["current", "当前对局"],
              ["steward", "执事"],
              ["diplomat", "外交官"],
              ["garden", "庭园"],
              ["daimyo", "大名"],
              ["starting", "起始"],
            ].map(([v, l]) => (
              <button
                key={v}
                className={cardFilter === v ? "active" : ""}
                onClick={() => setCardFilter(v)}
              >
                {l}
              </button>
            ))}
          </div>
          <div className="catalog-grid">
            {(cardFilter === "current" && shown
              ? [
                  ...shown.rooms.map((r) => r.card),
                  ...shown.players.map((p) => p.card),
                ]
              : ["garden", "daimyo", "starting"].includes(cardFilter)
                ? []
                : cardFilter === "steward"
                  ? STEWARDS
                  : cardFilter === "diplomat"
                    ? DIPLOMATS
                    : [...STEWARDS, ...DIPLOMATS]
            ).map((c, i) => (
              <div key={c.id + "-" + i}>
                <span className="catalog-tag">
                  {c.removed ? "◆ 双人移除" : "可用于双人局"}
                </span>
                <CardFace card={c} onInspect={inspect} />
              </div>
            ))}
            {(cardFilter === "all" ||
              cardFilter === "garden" ||
              cardFilter === "current") &&
              (cardFilter === "current" && shown ? shown.gardens : GARDENS).map(
                (g) => (
                  <div className="catalog-garden illustrated" key={g.id}>
                    <button
                      className="catalog-face-art"
                      onClick={() =>
                        inspect({
                          title: g.name,
                          image: gardenArt(g.id),
                          effects: [g.effect],
                          description: `${g.cost} 粮食 · 终局 ${g.points} 分`,
                        })
                      }
                    >
                      <img src={gardenArt(g.id)} alt={g.name} loading="lazy" />
                    </button>
                    <small>
                      {g.type === "stone" ? "枯山水庭园" : "植栽庭园"}
                    </small>
                    <h3>{g.name}</h3>
                    <p>
                      {g.cost} 粮食 · 终局 {g.points} 分
                    </p>
                    <EffectLine effect={g.effect} />
                  </div>
                ),
              )}
            {(cardFilter === "all" ||
              cardFilter === "daimyo" ||
              cardFilter === "current") &&
              (cardFilter === "current" && shown
                ? [shown.daimyo.id - 1]
                : DAIMYO.map((_, i) => i)
              ).map((i) => (
                <div className="catalog-daimyo" key={`daimyo-${i}`}>
                  <button
                    onClick={() =>
                      inspect({
                        title: `大名 ${i + 1}`,
                        image: art(`daimyo-${i + 1}`),
                        effects: DAIMYO[i],
                      })
                    }
                  >
                    <img
                      src={art(`daimyo-${i + 1}`)}
                      alt={`大名 ${i + 1}`}
                      loading="lazy"
                    />
                  </button>
                  <h3>大名 {i + 1}</h3>
                  {DAIMYO[i].map((e, j) => (
                    <p key={j}>
                      <EffectLine effect={e} />
                    </p>
                  ))}
                </div>
              ))}
            {(cardFilter === "all" || cardFilter === "starting") &&
              STARTING.map((start) => (
                <div className="catalog-garden illustrated" key={start.id}>
                  <button
                    className="catalog-face-art"
                    onClick={() =>
                      inspect({
                        title: start.name,
                        image: startingArt(start.id),
                        effects: [start.gain, start.lantern],
                        description: `开局领取正面的全部资源、钱币和印章：${describe(start.gain)}。左上角的小横幅提示牌背奖励；翻面后每次灯笼获得 ${describe(start.lantern)}。${start.decree ? `另将诏令加入灯笼区，每次额外获得 1 ${LABEL[start.decree]}。` : ""}`,
                      })
                    }
                  >
                    <img
                      src={startingArt(start.id)}
                      alt={start.name}
                      loading="lazy"
                    />
                  </button>
                  <h3>{start.name}</h3>
                  <p>起始：{describe(start.gain)}</p>
                  <p>灯笼：{describe(start.lantern)}</p>
                </div>
              ))}
          </div>
          <p className="source-note">
            原版卡面、版图与图标参照{" "}
            <a
              href="https://www.ludex.dev/the-white-castle/cards/"
              target="_blank"
              rel="noreferrer"
            >
              Ludex 卡牌与组件资料
            </a>
            。名称为本项目的中文展示名；原版插画与组件美术版权归 Devir，插画
            Joan Guardiet。
          </p>
        </Modal>
      )}
    </TabletopInteraction>
  );
}
export default App;
