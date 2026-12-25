# 环球大亨 V3.0 第三轮第一组（核心逻辑与经济安全）交付报告

- **工作分支**：`fix/v3-core`（独立 git worktree：`tmp/v3-round3/core/worktree`）
- **起点基线**：`feat/v3-phase1` 的 `14a6978`（包含 `0c0b123` 与第三轮任务书）
- **批次编号**：`20261225-01`
- **临时证据目录**：`tmp/v3-round3/core/20261225-01/`
- **运行环境**：Windows `win32`，Node.js `v24.18.0`，npm `11.16.0`（CI 目标 Node 20 待外部 CI 复核）
- **交付边界**：仅修改 `server.js`、`src/` 相关模块、对应 `test/` 与本报告；未改 `public/`、`package.json`、`main` 或任何生产配置；未开放线上入口；主工作区既有未提交文件完整保留。

---

## 一、给第二组的脱敏公开字段与旧版回退说明

> **隐私保证**：`gameState` 广播（`server.js:emitGame`）与公共 `gameRecord`（`src/record.js:buildGameRecord`）均已剥离内部 `ledgerEntries`。`group2-public-sample.json` 已实测 `s15HasLedger=false`、`legHasLedger=false`。

|字段路径|S15 / V3 新局示例|旧版（无 `rulesSnapshot`）缺省语义|说明|
|---|---|---|---|
|`rules`|`{ schemaVersion: 1, profileId: "speed_s15", durationMs: 900000, winCondition: "last_or_net_assets", stock: { basePct: 10, rentalPct: 30, bankPct: 15, exitPct: 95, clearPct: 50, windowRounds: 2 }, building: { standardPct: 45, remotePct: [125,150,175,200], floorPct: 125, cooldownLaps: 1 }, mortgage: { ratePct: 50, interestPct: 5, stockFactorPct: 80 }, rentStages: [[0,100],[180000,110],[480000,130],[720000,150]], choiceCutoffMs: 780000, lastMinuteMs: 840000, phase: { phaseId: "rent_stage_3", label: "租金 ×1.50", bankPct: 15, rentMultiplierPct: 150, closed: false, lastMinute: false, nextChange: null } }`|`undefined`（缺省）|前端判断 `rules` 存在时按快照动态展示时长、倍率、阶段与冷却圈数；缺省时回退原有 30 分钟快速/经典文案|
|`newsCatalog.boom` / `.slowdown`|S15：`description = "本局由全局租金阶段替代，地区租金资讯不叠加。"`|`world-news-v2` 原文（如 +30% / −30%）|保留抽卡顺序与 `type/name`，避免 S15 显示虚假地区租金加成|
|`self.quotes.rent[cityId]`|`{ baseAmount: 33000, finalAmount: 49500, income: 49500, effects: [{ id: "rent_stage", name: "租金 ×1.50", amount: 16500 }], rulePhase: "rent_stage_3", ruleDigest: "393e3efe77bb9b11", bankDividendPoolPct: 15, stockDividendFacts: { rentalPerShare: 1485, bankPerShare: 742 } }`|不含 `rulePhase`、`ruleDigest`、`bankDividendPoolPct`|由权威 `elapsedMs` 计算，与真实扣款同源|
|`self.activeManagement.quotes[*].preview`|`{ baseRent: 33000, surcharge: 3000, increments: [hit1, hit2], assumption }`|无 V3 时按 `elapsedMs = null` 计算|本轮修复后沿 `gameView → activeManagement.view → competitionPreview` 传入权威 `elapsedMs`|
|`self.activeManagement.remoteBuildLapsRemaining`|S15 按 `cooldownLaps = 1` 计算|G / QB / 旧版按 `3` 计算|本轮修复了 `activeManagement.js` 硬编码 `3` 的问题|
|`decision`|`{ gameId, decisionId, phase, secondsRemaining, paused?, untimed? }`|旧版常规 90/60s，旧快速 45/20/60s，`self_rescue` 为 `untimed: true`|S15 掷骰 12s、购地/机场/建房 10s、竞价 8s、自救无个人时限|
|`quickResult`|`{ reason, elapsedMs, endedAt, ranking, winnerIds, cancelled, clearedCityIds }`|旧快速同结构；常规局无此字段|并列第一时 `winnerIds` 含所有第一名且 `winner === null`|
|`gameRecord.endReason`|`normal` / `time_limit` / `disband` / `idle_timeout`|同旧版|提前唯一存活跨过总截止后仍为 `normal`|
|错误码|`LEDGER_AUDIT_FAILED` / `OVER` / `EXPIRED` / `STALE` / `ACTION_ID` / `PROFILE_UNAVAILABLE` / `STALE_SETTINGS` / `NOT_READY` / `CLIENT_UPDATE_REQUIRED`|旧版无 `LEDGER_AUDIT_FAILED` 与 `PROFILE_UNAVAILABLE`|脱敏错误提示，不暴露内部账户流水细节|

脱敏完整 JSON 样例：`tmp/v3-round3/core/20261225-01/group2-public-sample.json`。

---

## 二、总览与逐项结果表

|任务编号|模式及版本|初态、输入与时刻|独立预期|修前结果|修后结果|证据与命令|结论及责任组|
|---|---|---|---|---|---|---|---|
|C1a|QB / S15，`fix/v3-core`|2 人 `waiting_roll`，`T−1` 正式 `surrender`，`quickEndIntent='normal'` 产生后推进时钟至 `T+5`|`normal`，唯一存活者胜，份额 1，`elapsedMs ≤ T−1`|失败：`time_limit !== normal`（`c1-before.txt` 退出码 `1`）|通过：QB 与 S15 均为 `normal`，`winnerIds=['p1']`|`test/v3-repair-r04-timeouts.test.js`；`c1-before.txt` / `c1-after.txt`|通过，一组|
|C1b|QB / S15，`fix/v3-core`|2 人 `self_rescue` 负现金，`T−1` 正式 `rescue_done` 触发破产，产生意图后跳至 `T+5`|`normal`，破产仅执行 1 次|失败：`time_limit !== normal`（`c1-before.txt`）|通过：首轮还额外由实时账务审计捕获负现金免除缺非现金条目，分离 `debt_waiver` 后双模式全过|`test/v3-repair-r04-timeouts.test.js`；`c1-after.txt`|通过，一组|
|C1c|QB / S15，`fix/v3-core`|`T` 与 `T+1` 首次提交 `surrender` 或 `buy`|拒绝 `OVER`，`time_limit`，资产不变|通过|通过（双模式 × 4 组合全过）|`test/v3-repair-r04-timeouts.test.js`|通过，一组|
|C1d|QB / S15，`fix/v3-core`|3 人局 1 人投降余 2 人，同额净资产至 `T`|不误判提前胜出，`time_limit`，并列双赢家 `winner=null`|通过|通过|`test/v3-repair-r04-timeouts.test.js`|通过，一组|
|C1e|QB / S15，`fix/v3-core`|`T` 总截止与个人超时同刻交换顺序|全局优先，零新消费，终局完全一致|通过|通过|`test/v3-repair-r04-timeouts.test.js`|通过，一组|
|C1f|QB / S15，`fix/v3-core`|封盘后重投原动作、触发计时器回调|原因/赢家不变，收据幂等，历史只写 1 次|通过|通过|`test/v3-repair-r04-timeouts.test.js`|通过，一组|
|C2 审计闭环|S15 / QB / V2，`fix/v3-core`|开发/测试环境默认开启，覆盖 `runAction`、`closeQuickGame`、`finalizeGame`|逐笔分录核对前后余额与银行净流，不泄露至广播/公共记录|修前仅 `economy.js` 4 类产出分录，`server.js` 未接审计，`record.js` 未剥离 `ledgerEntries`|通过：全量 `src/*.js` 与 `gameLogic.js` 现金路径已接分录；S15 抵押 `28,000`/利息 `1,400` 同步修复；开关不影响 RNG；全流程与广播/公共记录脱敏均通过|`test/v3-round3-c2-ledger.test.js`；`c2-c3-c4.txt`|通过，一组|
|C2 故障注入|S15，`fix/v3-core`|真实 `runAction` 产出分录副本分别：漏 1 条、同额错人（总额守恒）、重复 1 条、金额 +1|正式审计入口全部拦截返回 `LEDGER_AUDIT_FAILED`，零状态提交、零收据、零历史增长|未接入 `runAction`|通过：4 类全部拦截并报 `firstError` + `eventId`|`test/v3-round3-c2-ledger.test.js`|通过，一组|
|C3 预览与同源|S15 / G / QB，`fix/v3-core`|`0/180000/480000/720000ms` 商业竞争双轨模拟（含 H4 临界、地区旺季资讯）|与两份真实克隆收租 1 次/2 次逐元一致；不耗真实 H4 或 RNG；S15 资讯无虚假加成|修前 `gameView → activeManagement → competitionPreview` 未传 `elapsedMs`|通过：4 个时间点 × 2 次 × 4 科目逐元一致；G 40/41、80/81、120/121 与 QB 990 全过|`test/v3-round3-c3-preview-ai.test.js`|通过，一组|
|C3 机器人与默认动作|S15，`fix/v3-core`|正式 `runBotDecision` 互换隐藏牌序；对比 `defaultAction(..., 'timeout')`|隐藏牌序不影响决策；1 股 5,600/退出 5,320/无息损 280/末档一次净赚 1,947；来源区分 `bot` vs `timeout`；AI 抵押估值为 28,000|修前 `botEvaluation.js` 多处未传 S15 `45%` 成本（误估 34,000）|通过|`test/v3-round3-c3-preview-ai.test.js`|通过，一组|
|C4 窗口/隔离/兼容|S15 / QB / 旧版，`fix/v3-core`|S15 12s/10s/8s ±1ms、QB 45s、跨房 `gameId`、关开关续跑原房、无 `rulesSnapshot` 旧局、`schemaVersion: 99`|全部精确放行/拒绝；未知版本不改字节|未做整套第三轮专项验证|通过|`test/v3-round3-c4-concurrency.test.js`|通过，一组|
|全量回归与 Lint|全仓库，`fix/v3-core`|100 个单测文件 / 670 项用例 + 21 个改动/新增文件 ESLint|全过|—|ESLint **0 错误**；全量单测 **668/670** 并行通过（`integration.test.js:157` 单跑 **7/7 通过**）；唯一持续失败 `rules-catalog.test.js` 经核实为 Windows CRLF 换行差异（`sameNoCRLF: true`）|`full-unit-after.txt`、`eslint-changed.txt`|部分通过（CRLF 环境差异），一组|
|浏览器 / 真机 / Node 20 CI|—|Playwright / WebKit / 真机 / CI|A11 / V07 / CI 复核|—|未在本组执行（不属于组一代码边界）|—|未运行 / 外部待验|

---

## 三、本轮关键缺陷根因与修复明细

1. **C1 提前胜出跨界误记 `time_limit`（P0）**：
   - `src/gameLogic.js` `finishGame` 仅写 `state.quickEndIntent = 'normal'`，未记录受理时刻；`server.js` `emitGame` 先按当前时钟判截止调用 `closeQuickGame(room, 'time_limit')`，且 `closeQuickGame` 无条件用 `time.elapsedMs >= durationMs` 覆盖 `reason`。
   - **修复**：`finishGame` 记录 `quickEndAcceptedElapsedMs = tc.elapsedMs`；`emitGame`、`finalizeGame`、`closeQuickGame` 与 `quickMode.finalize` 在存在合法 `< durationMs` 的 `quickEndIntent === 'normal'` 时始终保留 `normal` 与受理时刻，不被后续跨界回调、定时任务或清理覆写。
   - **修前失败轨迹摘要（`c1-before.txt`）**：
     `read(899999, null, running)` → `clock_jumped_after_intent(900005, normal)` → `read(900005, normal, running)` → `read(900005, normal, closed)`，最终 `reason: 'time_limit' !== 'normal'`（QB 与 S15 的 C1a、C1b 共 4 项失败）。
2. **S15 抵押 / 赎回 / 利息 / 拍卖估值漏洞（P0，顺带发现并修复）**：
   - `src/gameLogic.js` 14 处 `cityTotalValue` / `mortgageValue` 调用未传入 `state`，导致 S15 满级上海抵押误发 `34,000`（应为 `28,000`）、利息误计 `1,700`（应为 `1,400`），与 `mortgageRedemption.js` 存在 `6,000` 套利空间。
   - `src/botEvaluation.js` 多处 `buildFee` / `mortgageValue` 同样未读 `view.rules.building.standardPct`（误按 60%）。
   - **修复**：统一使用 `state` / `view.rules` 感知的包装函数计算。
3. **C2 实时账务审计闭环与非现金债务免除分离（P0）**：
   - `src/ledgerAudit.js` 新增 `isAuditEnabled`、`captureBalances`、`makeLedgerEntry`、`attachLedgerEntry`、`enrichLedgerEntries`（浅拷贝不污染对外事件），将 `errors[0]` 作为 `firstError` 显式输出，并支持按 `byCategory`、`byAsset` 统计。
   - 补齐 `economy.js:reward`、`gameLogic.js`（过起点、机会卡、机场费、救济、破产/投降余款、拍卖成交/流拍、买地、买机场、扶持购、冰冻/入狱罚金、抵押、赎回本息拆分、直接出售、`rescueSellStock`）、`stockInvestment.js`、`stockOffers.js`（含 2% 费用）、`stocks.js`、`activeManagement.js`、`activeInvestment.js`、`operatingOrders.js`、`commercialCompetition.js`、`travelExpense.js` 全部 V2/V3 真实分录，并使用全局自增 `ledgerSeq` 确保同动作多笔分录 `eventId` 唯一。
   - **关键发现**：C1b 真实破产运行时，实时审计捕获 `-5000 → 0` 余额变化缺分录。按规格“免除债务不能记成现金发放”，将负现金清零显式标记为 `type: 'debt_waiver', isCash: false`，单独计入 `debtWaived`，不计入 `bankOutflow` / `bankInflow`。
   - `server.js` 在 `runAction`、`closeQuickGame`、`finalizeGame` 提交前执行审计；失败时返回 `LEDGER_AUDIT_FAILED`，完整隔离候选状态、收据与历史。`src/record.js:buildGameRecord` 补充剥离 `ledgerEntries`。
4. **C3 预览时间传递与 S15 资讯文案（P1）**：
   - `src/gameView.js` → `src/activeManagement.js:view` → `src/competitionPreview.js:previewOwnerCashflow` 贯通权威 `elapsedMs`。
   - `src/activeManagement.js` 的 `remoteBuildLapsRemaining` 改为读取 `rulesSnapshot.building.cooldownLaps`。
   - `src/gameplayCatalog.js:catalogForWorld` 在 `useRegionRentNews === false`（S15）时将 `boom`/`slowdown` 描述替换为“本局由全局租金阶段替代，地区租金资讯不叠加。”

---

## 四、可复跑命令

```powershell
# C1 提前胜出跨界 + 边界 + 幂等
node --test --test-force-exit test/v3-repair-r04-timeouts.test.js

# C2 实时审计 + 4 类真实入口故障注入 + 全流程 + 债务免除
# C3 商业竞争预览双轨 + G/QB/S15 档位 + runBotDecision 与超时来源
# C4 个人时限窗口 + 跨房隔离 + 开关回退 + 旧局与未知版本
node --test --test-force-exit test/v3-round3-c2-ledger.test.js test/v3-round3-c3-preview-ai.test.js test/v3-round3-c4-concurrency.test.js

# 已有 V3 回归与关键对照
node --test --test-force-exit test/v3-repair-r01-clock.test.js test/v3-repair-r02-lobby.test.js test/v3-repair-r03-ledger.test.js test/v3-clocks-and-rooms.test.js test/v3-economy-ledger.test.js test/v3-bot-evaluation.test.js test/balance-server-parity.test.js test/bot-server.test.js test/quick-server.test.js

# 改动与新增文件 ESLint（21 文件，0 错误）
npx eslint server.js src/ledgerAudit.js src/economy.js src/gameLogic.js src/gameView.js src/activeManagement.js src/activeInvestment.js src/commercialCompetition.js src/operatingOrders.js src/stockInvestment.js src/stockOffers.js src/stocks.js src/travelExpense.js src/quickMode.js src/gameplayCatalog.js src/record.js src/botEvaluation.js test/v3-repair-r04-timeouts.test.js test/v3-round3-c2-ledger.test.js test/v3-round3-c3-preview-ai.test.js test/v3-round3-c4-concurrency.test.js
```

---

## 五、剩余风险与交接说明

1. **`test/rules-catalog.test.js`（外部/环境差异）**：Windows 检出 `public/rules-catalog.js` 为 CRLF（`3535` 字节），生成器输出 LF（`3387` 字节），去 `\r\n` 后完全一致（`sameNoCRLF: true`）。属第二组/仓库行尾配置范围，本组未改动该文件。
2. **`test/integration.test.js:157`**：在 100 文件并发跑时偶发 1 次 `timeout waiting connect`，单独重跑 7/7 通过。
3. **未在本组运行 / 外部待验**：Node 20 CI、Playwright 全套（`test:e2e` / `test:phone` / `test:phone:webkit`）、第二组前端 UI 验证、真人试玩 V07、生产部署与开关开放均待第三组及后续决策执行。
4. **后续合并建议**：请第三组在独立验收分支以 **非快进合并（`git merge --no-ff`）** 合入本组 `fix/v3-core` 提交；严禁合入 `main` 或开启线上新房。
