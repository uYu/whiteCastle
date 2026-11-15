import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { initialize } from "./game/runtime.ts";
import "./style.css";
import "./original-art.css";
import "./tabletop.css";
import "./castle-theme.css";
const container = document.getElementById("root")!;
container.innerHTML =
  '<div class="engine-loading"><img src="./castle.svg" alt=""/><h2>白鹭将至</h2><p>正在加载 C++ / WebAssembly 游戏核心…</p></div>';
void initialize()
  .then(() =>
    ReactDOM.createRoot(container).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    ),
  )
  .catch((error) => {
    container.innerHTML = "";
    const box = document.createElement("div");
    box.className = "engine-loading";
    const title = document.createElement("h2");
    title.textContent = "游戏核心加载失败";
    const text = document.createElement("p");
    text.textContent = String(error);
    const retry = document.createElement("button");
    retry.className = "primary";
    retry.textContent = "重新加载";
    retry.onclick = () => location.reload();
    box.append(title, text, retry);
    container.append(box);
  });
