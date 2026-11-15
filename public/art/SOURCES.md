# 原版组件美术来源

按用户指定的下列参考页面，为本地姬路城实现使用原版组件美术：

- https://www.ludex.dev/the-white-castle/teach/
- https://www.ludex.dev/the-white-castle/cards/

《The White Castle》版权 © Devir；插画 Joan Guardiet；图形设计 Meeple Foundry。

Ludex 组件页说明：基础版及 Matcha 的卡牌 / 版图照片来自该页链接的公开 Tabletop Simulator mod，图标来自 Devir 规则书。本项目只使用基础版相关组件，不包含扩展规则。

`manifest.json` 逐项保留 组件图片的原始链接、标签和本地路径。`original/icons.webp` 为同一页面引用的原版图标合集，来源 https://www.ludex.dev/icon-sprites/the-white-castle.webp 。原版插画及组件图不属于本项目原创，也不因收录于本项目而改变版权归属。

`original/` 图像原样保存。棋子与骰子交互层、框选提示、中文说明、卡牌放大和缩放控件为本项目实现。

原版牌背来自同一公开组件包（Steam Workshop 3635207715）的 CustomDeck.BackURL，共六种：起始资源的粮食 / 铁 / 珍珠母、起始行动的影响力、执事的钱币、外交官的家族分。PNG 仅无损转为 WebP，像素内容不重绘；横放方向由界面的 SVG 变换完成。每张图的 URL 记录在 manifest.json。

起始诏令的三张原版牌面（钱币、大名印章、家族分）来自同一组件包的单张 CustomDeck.FaceURL，原始 JPEG 无损转为 WebP。沿用灯笼区横放方式，不再显示中文文字占位牌。

基础版骰标正反面配对另核对公开模组 [The White Castle（3056172019）](https://steamcommunity.com/sharedfiles/filedetails/?id=3056172019) 的原始扫描组件，而不使用上述中文改版中被改成绿色的骰标。15 块基础版板块为三种颜色各五块，背面分别是粮食、铁、珍珠母、钱币、自选资源。Promo 的印章／影响力／家族分与 Matcha 的茶筅替换板块不加入基础版池。逐块 GUID、正反面原图 URL 和来源文件哈希保存在 `tests/fixtures/base-die-tiles.json`。
