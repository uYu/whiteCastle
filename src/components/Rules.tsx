import { Glyph } from "./Art.tsx";
export function Rules() {
  return (
    <div className="rules-content">
      <p className="eyebrow">HOW TO PLAY · 基础版 / 双人</p>
      <h2>九次落骰，一城家名。</h2>
      <p>
        你是姬路城下的家族领袖。派遣园丁照料庭园、武士驻守演武场、家臣逐层晋升，在三大轮结束时获得最多家族分。
      </p>
      <div className="rule-steps">
        <section>
          <b>一</b>
          <div>
            <h3>从桥两端取一枚骰子</h3>
            <p>
              全局共三大轮，每大轮有三小轮，每小轮双方按顺序各落骰一次。中间骰子不能拿，拿左端骰子会触发你的全部灯笼奖励。最后一枚骰子保留其所在一侧。
            </p>
          </div>
        </section>
        <section>
          <b>二</b>
          <div>
            <h3>放骰，结算钱币差额</h3>
            <p>
              骰点高于格位，获得差值钱币；低于格位则支付差值。先付钱，再领灯笼奖励。双人局所有格位都不能叠骰，御菊井不限数量且恒为
              1。个人领地每色各一格，基准为 6。
            </p>
          </div>
        </section>
        <section>
          <b>三</b>
          <div>
            <h3>完成格位行动与连锁效果</h3>
            <p>
              城内必须有同色骰标，执行相邻卡牌行。执事层深色行动需支付 1
              印章，外交官层免费。城外两个位置的基准均为
              5，各选一个家族行动。所有效果均可跳过。
            </p>
          </div>
        </section>
      </div>
      <div className="rule-clans">
        {[
          [
            "gardener",
            "园丁",
            "支付卡面粮食，放到没有本家园丁的庭园，并可执行卡面效果。前两大轮结束时，桥上仍有骰子的庭园再次触发，不再付粮。",
          ],
          [
            "courtier",
            "家臣",
            "一次行动可各执行一次：付 2 钱币进入城门；付 2 / 5 珍珠母让一位家臣上升 1 / 2 层，顺序自由。停在一、二层时取得该房间卡牌、旧行动卡加入灯笼区，并选一个浅色奖励。",
          ],
          [
            "warrior",
            "武士",
            "支付 1 / 3 / 5 铁进入演武场，执行对应效果。放置后不能移动。城中家臣越多，武士的终局得分越高。",
          ],
        ].map(([kind, name, text]) => (
          <section key={kind}>
            <Glyph kind={kind} size={28} />
            <h3>{name}</h3>
            <p>{text}</p>
          </section>
        ))}
      </div>
      <h3>岁时与资源</h3>
      <p>
        粮食、铁、珍珠母上限各 7，印章上限 5，钱币不限。可随时将 1 印章兑换 1
        钱币，或 2 印章兑换 1 自选资源。影响力跨入 6 / 11 / 15 格时，须支付 1 /
        2 / 3 印章，否则在关卡前停下。影响力高者下一大轮先手，同格后来者在上。
      </p>
      <h3>终局计分</h3>
      <table>
        <tbody>
          <tr>
            <th>家族分</th>
            <td>游戏中已获得的分数</td>
          </tr>
          <tr>
            <th>家臣</th>
            <td>城门 / 一层 / 二层 / 三层：每位 1 / 3 / 6 / 10 分</td>
          </tr>
          <tr>
            <th>武士</th>
            <td>演武场倍率之和 × 城内家臣数（不计城门）</td>
          </tr>
          <tr>
            <th>园丁</th>
            <td>所在庭园卡的终局分之和</td>
          </tr>
          <tr>
            <th>剩余资源</th>
            <td>每种 3–6 个得 1 分，7 个得 2 分</td>
          </tr>
          <tr>
            <th>钱币与印章</th>
            <td>合计每 5 个得 1 分，向下取整</td>
          </tr>
          <tr>
            <th>影响力</th>
            <td>春 / 夏 / 秋：0 / 3 / 6 分；冬季各格：10–15 分</td>
          </tr>
        </tbody>
      </table>
      <p>
        第三大轮结束只调整先后顺序，不触发庭园。总分相同时，先手顺序靠前者胜。
      </p>
      <p className="source-note">
        非官方中文练习实现。游戏设计：Sheila Santos、Israel Cendrero /
        Devir。界面交互为本项目实现；版图、卡面与图标采用该资料页引用的原版组件图，插画
        Joan Guardiet / Devir。卡牌数据参照{" "}
        <a
          href="https://www.ludex.dev/the-white-castle/cards/"
          target="_blank"
          rel="noreferrer"
        >
          Ludex 卡牌资料
        </a>
        ；规则核对{" "}
        <a
          href="https://www.brdgmz.nl/wp-content/uploads/Spelregels-Het-Witte-Kasteel-van-Himeji-English.pdf"
          target="_blank"
          rel="noreferrer"
        >
          Devir 英文规则书
        </a>
        。本版使用基础规则及资料页收录的基础卡面，不含抹茶与贸易扩展。
      </p>
    </div>
  );
}
