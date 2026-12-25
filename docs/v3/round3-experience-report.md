# 环球大亨 V3.0 第三轮第二组验收报告（玩家体验与新手教学）

- **开发分支**：`feat/v3-experience`（独立工作区 `C:\Users\Yifan\Desktop\game-v3-experience`）
- **起点基线**：`feat/v3-phase1` 的 `14a6978`（包含 `0c0b123` 修复基线与第三轮分工文档）
- **批次编号**：`20261225-01`
- **临时产物与截图目录**：`tmp/v3-round3/experience/20261225-01/`
- **运行环境**：Windows `win32`，Node.js `v24.18.0`，npm `11.16.0`，Playwright Chromium（headless，非真机）
- **改动边界**：仅修改 `public/`、新增 `e2e/v3-experience-*.spec.js` 和本报告 `docs/v3/round3-experience-report.md`。未改动 `server.js`、`src/`、`package.json`、`test/` 或生产配置，未合入 `main`，未开放线上入口。

---

## 一、交付摘要（核心修复）

1. **修复 P0 级极速模式 S15 估值与股票规则硬编码**：
   - `public/client.js` 原先 `houseInvest` / `mortgageValue` / `demolitionRefund` 写死单层 `60%`，导致 S15 满级上海（￥20,000）错误按 ￥68,000 / 抵押 ￥34,000 显示，而非正式规格 ￥56,000 / 抵押 ￥28,000。已改为读取 `game.rules.building.standardPct` 与 `game.rules.mortgage.ratePct`（缺省回退旧版 `60%` / `50%`）。
   - `renderInvestmentMarket` / `appendInvestmentHoldings` 原先写死 `银行按90%回收`、`租金20%＋银行40%`、`买入即卖出约损失10%`。已改为动态读取 `game.rules`：G（`20% + 分档 30/25/15/10%`，`90%` 退出）、QB（`20% + 固定 10%`，`90%` 退出）、S15（`30% + 固定 15%`，`95%` 退出），清算统一标明 `50%`；赠股/零成本明确显示 `赠股/零退出，不显示收益率`；空仓仅显示短原因与下一步操作。
2. **修复实测发现的 P0 弹窗遮挡 Bug（`#v3TipBar` 遮挡按钮）**：
   - 首轮 E2E 运行发现固定底部浮层 `#v3TipBar` 拦截了 `#stockModal` 页脚 `#btnStockAssets` 点击事件。
   - **已修复**：将 `#v3TipBar` 改为**文档流停靠**——有非规则弹窗打开时自动挂载至该弹窗标题 `.mh` 与滚动正文之间；无弹窗时停靠在顶栏 `<header>` 下方，从根源避免遮挡任何按钮、页脚或操作栏，且阶段切换时自动清理过期提示。
3. **补全三模式动态规则与首圈进度（U1–U2）**：
   - 大厅 `#v3ProfileCards` 补充时长、胜负条件、适合人群、股息池与退出率，`#playerList` 补充每位真人玩家 `已准备` / `待准备` 徽章；未授权房间不显示 S15 且教学提示绝不提及 S15。
   - 新增 `#v3StatusBar` 实时显示首圈开市进度（明确“你已过线，还需等待 X 位存活玩家：…”并标注 `离线未淘汰，仍计入`）、经典 G 完整轮与 39/79/119 轮降档预告、QB/S15 阶段与 S15 13/14 分钟节点预警。
   - `buy`、`buy_airport`、`build_decide`、`flight`、`self_rescue` 分层展示地价/实付、当前现金、操作后现金、资金缺口、租金变化、已发生费用与取消后果；提交期间禁用弹窗决策按钮防双击，失败自动恢复。
   - `self_rescue` 缺口优先、明确列出预计可筹款与剩余缺口，文案调整为“自救无独立倒计时，不会因超时自动变卖或破产”（不含误导性 `0秒` / `25秒` 字样）。
   - `renderQuickGameOver` 明确展示 S15 `15分钟到时封盘`（绝不误报 30 分钟）、`提前胜出（最后存活者获胜）`、`并列第一（N位共同获胜）` 及可展开的抵押本金/利息明细。
   - `rulesModal` 新增三模式同页横向对照表（`.mode-compare-table`）及 `新手教学` 重看/重置入口。
4. **可跳过、可重看、零干扰的新手教学（U3）**：
   - 新增独立模块 `public/v3-experience.js`（偏好键 `tycoon.onboarding.v3.1`），涵盖大厅、首圈锁、购地、建房、机场、持股、自救、终局 8 个触发点。
   - 支持展开算例、单条关闭、跳过全部、从顶栏 `#btnGuide` / 规则速查重看及重置进度；不暂停计时、不阻挡操作、不代发任何交易；`localStorage` 不可用时优雅降级为内存态。
5. **排版、对比度、声音去重与缓存更新（U4）**：
   - 深青/暖白/金色主题下调深浅底文字色值（`--title/#173844`、`--muted/#4f4839`、`--off/#534d41`、`--gold-deep/#6f4e18`），替换浅底低对比度 `--gold2` 文字。
   - `public/game-audio.js` 新增 `playStageEvent(gameId, eventKey, track)` 按局去重，静音时零播放且暴露只读 `getStats()` 供测试断言；`public/client.js` 接入 S15 租金升档、最后一分钟与 G 降档预告一次性提示音。
   - `Escape` 仅关闭非强制帮助层（`rulesModal`、`compactInfoModal`、`#v3TipBar`），不会误关决策弹窗。
   - 更新 `public/index.html` 资源版本号至 `v3exp1` 与 `public/sw.js` 缓存名 `global-tycoon-v56-v3exp`。

---

## 二、固定参数迁移表（U2）

|位置|原硬编码内容|迁移后行为|
|---|---|---|
|`public/client.js` `houseInvest` / `mortgageValue` / `demolitionRefund`|`0.6` / `0.5` / `0.36`|读取 `v3Rates()`（`game.rules.building.standardPct` / `mortgage.ratePct`），G/QB 为 `60%`，S15 为 `45%`|
|`public/client.js` `openCityDetail`|`Math.round(c.price * 0.6)`|读取 `v3Rates().buildStandardPct`|
|`public/client.js` `renderManagement` 远程建房说明|`150% / 200% / 300% / 350%`、`150%`、`3次`|读取 `v3Rates().remotePct` / `floorPct` / `cooldownLaps`|
|`public/management-economy-view.js` 远程建房说明|`150%/200%/300%/350%`、`150%`、`3次`|读取 `game.rules.building.remotePct` / `floorPct` / `cooldownLaps`|
|`public/client.js` `renderInvestmentMarket`|`90%` 回收、`租金20%＋银行40%`|读取 `v3Rates().exitPct` / `clearPct` / `rentalPct` / `bankPct`（G 显示“分档池”）|
|`public/client.js` `appendInvestmentHoldings`|`约损失10%`|计算 `100 - rr.exitPct`（G/QB 为 `10%`，S15 为 `5%`）|
|`public/client.js` `renderNews`|未区分 S15 租金新闻替换|当 `!v3Rates().usesRegionRentNews` 时明确说明“极速试玩 S15 已由全局租金倍率阶段替代地区租金新闻；当前不叠加地区涨跌”|
|`public/client.js` `appendSelectedOpportunities` / `organizeRules`|固定 `第15、22分钟` / `第28分钟` / `第30分钟`|统一使用 `V3Experience.routeScheduleText(game)`，S15 显示 `0/3/6、9/12、13停新选、14提醒、15封盘`|
|`public/client.js` `organizeRules` `ManagementEconomyView`|固定 `20%` / `40%`、`150%/200%/300%/350%`、`3次`|读取 `v3Rates()` 动态填充|
|`public/client.js` `updateQuickTime`|硬编码 `快速模式` / `30:00` 提示|按 `profileId` 动态显示 `极速试玩 S15` / `快速模式 QB` 与租金倍率|

---

## 三、向第一组提出的缺失字段清单

Frontend 绝不自行重算正式交易金额或猜测未公开账户，目前缺失字段已做安全降级，请第一组在后续迭代补齐：

1. **`roomState.availableProfiles` 摘要字段缺失**：目前仅含 `{ profileId, label, shortLabel, gameMode, durationMs, revision, trial }`，缺少 `winCondition`、`stock`、`bankTiers`、`rentStages`、`decisionMs`、`audience`。当前前端在 `public/v3-experience.js` 用已知档案静态字典补齐展示（未知档案回退通用描述）。
2. **`self.stockInvestment.cities[id]` 缺少逐股清算回购额 (`clearExitByShares`) 与 `zeroBasisShares` / `hasGiftShares`**：目前前端通过 `held > 0 && bankExitByShares[held] === 0` 识别赠股/零退出并隐藏虚假百分比；部分赠股与部分足额股混持时的精确提示需第一组下发 `zeroBasisShares` 与 `clearExitByShares`。
3. **`publicRules()` 缺少 `opportunityMs`、`routeMs`、`bankTierLabels`、`decisionMs`、`useRegionRentNews`**：前端目前按 `Array.isArray(rules.rentStages)` 识别 S15 替代地区租金新闻，建议由服务端直接下发布尔值与时间节点数组，避免两处维护。
4. **`gameState` 快照建议随附 `quickTime`**：重连首帧无需等待下一条 `quickTimeUpdate` 即可无闪烁展示准确剩余时间与阶段。
5. **`quickResult` 建议补充 `lastEventSeq` / `ruleDigest` / `tieShare`**：便于封盘结果页核对权威账本序号与并列胜利份额。
6. **`self.quotes.build[id]` 建议补充 `rentBefore` / `rentAfter`**：与远程建房报价对齐，常规落点建房页当前仅对已知标准租金公式做展示参考，若存在特殊修正仍以服务端结算为准。

---

## 四、U1–U5 逐项验收结果

> **测试类型说明**：区分 **真实双页房间**（真实 `server.js` + 两个独立 Playwright BrowserContext）、**受控客户端快照注入**（真实客户端页面 + 通过 `gameState` 监听器注入真实 `createGameState` + `snapshot` 生成的状态）与 **模拟设备**（无真机 / 无真人）。

|编号|模式及测试方式|初态与关键操作|独立预期|实测结果|证据与命令|结论|
|---|---|---|---|---|---|---|
|U1-大厅|G/QB/S15，真实双页房间（桌面1366×768 + 横屏844×390）|空名单隐藏 S15；G 准备→取消准备→再准备；切 QB 重置准备；授权当前房号后出现 3 卡片；切 S15 再重置准备；开真实 S15 局|QB/S15 明确区分；未授权不露 S15；切模式重置准备；S15 不显示 `30:00`|全部断言通过（2.48s）|`e2e/v3-experience-modes.spec.js`；截图 `01–05`|通过|
|U1-购地/建房|S15，受控快照注入|￥153,000 买上海 ￥20,000；查看教学算例|显示 ￥133,000、资金缺口 ￥0、取消后果“进入拍卖”；展开教学不改金额|通过|`e2e/v3-experience-onboarding-ui.spec.js`；截图 `11`|通过|
|U1-股票/分红/赠股|S15 & QB，受控快照注入|满额上海 1 股（S15 ￥5,600 / QB ￥8,160）；东京赠股 1 股（成本 0）；资产页查明细|S15 退出 ￥5,320、QB 退出 ￥7,344、清算 50%、赠股零退出无假百分比；租金 ￥1,485 / 银行 ￥742 / 机遇分列|通过（修前误显示硬编码 90%/40%）|`e2e/v3-experience-onboarding-ui.spec.js`；截图 `12–13`|通过|
|U1-自救|S15，受控快照注入|现金 -￥12,000，持满级上海|缺口优先 ￥12,000、抵押 +￥28,000（非 ￥34,000）、无 `0秒`/`25秒` 字样、无独立倒计时|通过（修前 S15 抵押算错且文案含 25秒）|`e2e/v3-experience-onboarding-ui.spec.js`；截图 `14`|通过|
|U1-终局|S15，受控快照注入|到时封盘双人并列（￥176,600，抵押本金 ￥28,000、利息 ￥1,400）；提前胜出 `normal`|不误报 30 分钟；展示两位并列与抵押本息；提前胜出正常显示|通过|`e2e/v3-experience-onboarding-ui.spec.js`；截图 `15`|通过|
|U1-首圈与新闻|S15，真实房间 + 受控快照注入|甲已过线、乙离线未淘汰未过线；亚洲旺季新闻|不误报开市，指出乙离线仍计入；明确全球租金倍率替代地区租金新闻|通过|`e2e/v3-experience-onboarding-ui.spec.js`；截图 `10`|通过|
|U2-规则对照|三模式同页，真实双页房间|大厅点开 `#btnRules` 核对 `.mode-compare-table`，按 `Escape` 关闭|三模式并列对比无冲突文案；`Escape` 关闭不退房|通过|`e2e/v3-experience-modes.spec.js`；截图 `03`|通过|
|U3-新手教学|Chromium 模拟|大厅提示、购地算例展开、股票示例、跳过全部持久化、从 `#btnGuide` 重开与重置、`localStorage` 抛异常降级|可跳过、可重看、无延时无代操作、存储禁用不崩|通过|`e2e/v3-experience-onboarding-ui.spec.js`|通过|
|U4-对比度|Chromium 实测计算样式|测量上海地块 `.nm` 与 `#v3StatusBar` WCAG 对比度|均 ≥ 4.5:1|上海 `10.14:1` (`rgb(23,56,68)` on `rgb(205,237,250)`)；状态条 `10.95:1` (`rgb(74,48,8)` on `rgb(255,241,214)`)|`e2e/v3-experience-onboarding-ui.spec.js`|通过|
|U4-视口与放大|Chromium 模拟设备|`1366×768`、`667×375`、`844×390`、200% 放大模拟 `683×384`、竖屏 `390×844` 旋回 `844×390`|标题与正文不重叠、正文可滚至最后一条|通过（**仅 Chromium 模拟，非真机**）|截图 `16–20`|部分通过（真机待验）|
|U4-静音与去重|Chromium 模拟|打开 `#soundPanel` 点 `#muteAll`；重复调用 `playStageEvent`|静音后新增播放数为 0，重复事件记录为 `duplicate` 抑制|通过|`e2e/v3-experience-onboarding-ui.spec.js`|通过|
|U4-减少动效|Chromium `reducedMotion: 'reduce'`|全程运行受控快照检查|保留文字反馈，禁用非必要动画|通过|`e2e/v3-experience-onboarding-ui.spec.js`|通过|
|U5-重连|真实双页 S15 房间|房客重载页面并接受重连确认|恢复至 S15 对局且时钟标签仍为 `极速试玩 S15`|通过|`e2e/v3-experience-modes.spec.js`；截图 `05`|通过|
|U5-真实三模式全对局操作链|G/QB/S15|完整真实动作走完开市→购地→建房→收租→结束|端到端真实房间全链路|本轮真实双页仅验证到大厅切换与 S15 开局+重连，购地/股息/终局由受控快照验证|见上|部分通过|
|WebKit 与旧全量套件|WebKit / `test:e2e` / `test:phone` / `test:phone:webkit`|跨浏览器回归|无回归|未在本组执行（由第三组统一注册后在候选合并分支执行）|—|未运行|
|真机与真人试玩 V07|iOS/Android 真机、12 人试玩|真实缩放/旋转/安全区/理解度|达成 V07 门禁|需外部真实设备与真人参与者|—|外部待验|

---

## 五、教学状态表（U3）

|触发点|主题 ID|偏好持久化键|是否自动阻塞/延时|可跳过/可重看|
|---|---|---|---|---|
|首次进大厅/准备页|`lobby`|`tycoon.onboarding.v3.1`|否|是|
|首圈过线等待|`first_roll_lock`|`tycoon.onboarding.v3.1`|否|是|
|首次购地|`buy_city`|`tycoon.onboarding.v3.1`|否|是|
|首次建房|`build_house`|`tycoon.onboarding.v3.1`|否|是|
|首次机场飞行|`airport_flight`|`tycoon.onboarding.v3.1`|否|是|
|首次持股/开市|`stock_holding`|`tycoon.onboarding.v3.1`|否|是|
|首次自救|`self_rescue`|`tycoon.onboarding.v3.1`|否|是|
|首次封盘|`game_over`|`tycoon.onboarding.v3.1`|否|是|

---

## 六、交第三组注册的新增测试文件清单

请第三组在 `package.json`（或测试 CI）统一注册以下两份独立命名的用例（本组未改 `package.json`）：

- `e2e/v3-experience-modes.spec.js`
- `e2e/v3-experience-onboarding-ui.spec.js`

复现命令：

```powershell
npx eslint public/client.js public/v3-experience.js public/management-economy-view.js e2e/v3-experience-modes.spec.js e2e/v3-experience-onboarding-ui.spec.js
node --test --test-force-exit --test-concurrency=1 e2e/v3-experience-modes.spec.js e2e/v3-experience-onboarding-ui.spec.js
```

实测结果：ESLint **0 错误 0 警告**；两份 Playwright 测试 **2/2 通过**（耗时 `6376ms`，退出码 `0`）。

---

## 七、截图证据清单（`tmp/v3-round3/experience/20261225-01/`）

- `01-lobby-unauth-tip-1366x768.png`（未授权房隐藏 S15，大厅教学不含 S15）
- `02-lobby-three-modes-1366x768.png`、`02-lobby-guest-s15-844x390.png`（三模式卡片与准备状态）
- `03-rules-comparison-1366x768.png`（规则速查弹窗）
- `04-s15-game-host-1366x768.png`、`04-s15-game-guest-844x390.png`（真实 S15 开局与状态条）
- `05-s15-guest-reconnected-844x390.png`（房客重载重连后恢复 S15）
- `10-s15-first-round-lock-1366x768.png`（首圈锁与离线未淘汰标注 + 新闻替代说明）
- `11-buy-shanghai-cash-impact-1366x768.png`（￥153,000 买 ￥20,000 上海后 ￥133,000 + 教学停靠无遮挡）
- `12-s15-stock-5320-gift-1366x768.png`（S15 普通回购 95% / 清算 50% / 赠股零退出）
- `13-s15-assets-dividend-split-1366x768.png`（租金分红 / 银行追加 / 机遇奖励分列）
- `14-s15-self-rescue-1366x768.png`（缺口优先、S15 抵押 +￥28,000、无独立倒计时）
- `15-s15-tie-gameover-1366x768.png`（S15 15分钟封盘、并列第一、抵押本息）
- `16-phone-667x375.png`、`17-phone-844x390.png`、`18-zoom200-683x384.png`、`19-portrait-390x844.png`、`20-rotated-844x390.png`（多视口与旋回）

---

## 八、修改与新增文件

- **修改**：`public/index.html`、`public/sw.js`、`public/game-audio.js`、`public/client.js`、`public/management-economy-view.js`、`public/style.css`
- **新增**：`public/v3-experience.js`、`e2e/v3-experience-modes.spec.js`、`e2e/v3-experience-onboarding-ui.spec.js`、`docs/v3/round3-experience-report.md`

---

## 九、提交与推送状态

- 仅提交本组改动至独立开发分支 `feat/v3-experience`，不合入 `main`，不改生产配置，不开放线上入口；不做快进合并。具体提交号与推送状态在完成提交后随最终回复报告。
