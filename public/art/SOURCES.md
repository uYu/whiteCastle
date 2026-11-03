# 原版组件美术来源

按用户指定的下列参考页面，为本地姬路城实现使用原版组件美术：

- https://www.ludex.dev/the-white-castle/teach/
- https://www.ludex.dev/the-white-castle/cards/

《The White Castle》版权 © Devir；插画 Joan Guardiet；图形设计 Meeple Foundry。

Ludex 组件页说明：基础版及 Matcha 的卡牌 / 版图照片来自该页链接的公开 Tabletop Simulator mod，图标来自 Devir 规则书。本项目只使用基础版相关组件，不包含扩展规则。

`manifest.json` 逐项保留 组件图片的原始链接、标签和本地路径。`original/icons.webp` 为同一页面引用的原版图标合集，来源 https://www.ludex.dev/icon-sprites/the-white-castle.webp 。原版插画及组件图不属于本项目原创，也不因收录于本项目而改变版权归属。

`original/` 图像原样保存。棋子与骰子交互层、框选提示、中文说明、卡牌放大和缩放控件为本项目实现。

原版牌背来自同一公开组件包（Steam Workshop 3635207715）的 CustomDeck.BackURL，共六种：起始资源的粮食 / 铁 / 珍珠母、起始行动的影响力、执事的钱币、外交官的家族分。PNG 仅无损转为 WebP，像素内容不重绘；横放方向由界面的 SVG 变换完成。每张图的 URL 记录在 manifest.json。
