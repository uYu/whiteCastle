import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { initialize } from "./game/runtime.ts";
import "./style.css";
import "./original-art.css";
import "./tabletop.css";
import "./castle-theme.css";

const container = document.getElementById("root")!;
function showFailure(error: unknown) {
  console.error(error);
  const box = document.createElement("div");
  box.className = "engine-loading";
  box.setAttribute("role", "alert");
  const title = document.createElement("h2");
  title.textContent = "游戏加载失败";
  const text = document.createElement("p");
  text.textContent = typeof WebAssembly === "undefined"
    ? "当前浏览器不支持 WebAssembly，请用系统浏览器打开。"
    : "请重试，或复制链接到系统浏览器打开。";
  const retry = document.createElement("button");
  retry.className = "primary";
  retry.textContent = "重新加载";
  retry.onclick = () => location.reload();
  box.append(title, text, retry);
  container.replaceChildren(box);
}

document.getElementById("boot-status")!.textContent = "正在加载游戏核心…";
void initialize()
  .then(() =>
    ReactDOM.createRoot(container, { onUncaughtError: showFailure }).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    ),
  )
  .catch(showFailure);
