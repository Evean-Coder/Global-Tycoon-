# 环球大亨 V3.0 第一阶段集成修复与验收报告

- **开发分支**：`feat/v3-phase1`
- **审核基线**：`6ced0af`（开始前 `HEAD` 为 `2b9bf22`，含修复任务书与分支说明两笔文档提交）
- **批次编号**：`20261225-01`
- **运行环境**：Windows `win32`，Node.js `v24.18.0`，npm `11.16.0`（CI 目标 Node 20）
- **临时产物目录**：`tmp/v3-repair/20261225-01/`
- **工作区保护**：原有未提交的 `artifacts/`、`docs/*/evidence/`、`scripts/balance-vNext/`、`tmp/` 历史文件全部保留，未修改、未提交。
- **隔离原则**：所有测试仅在隔离进程内按需开启开关，默认全部关闭，未开启线上新房或改动生产配置。

---

## 一、零基础说明：本轮修复解决了哪些玩家会遇到的问题？

1. **极速模式“到点不涨租”且界面报价与实际扣款脱节（R01）**：
   - 玩家在 15 分钟极速房（S15）玩到第 3、8、12 分钟时，满级上海租金应当涨到 36,300 / 42,900 / 49,500，但之前落格收租时没有把房间权威时钟传给算价函数，会误收 33,000；预览快照也没用权威时钟。
   - **已修复**：统一将服务端 `timeContext.elapsedMs` 从 `runAction` 传入落格 `quoteRent`、`gameView.snapshot`、`rulesSnapshot.publicRules`、`competitionPreview` 与机器人视图，并在提前唯一存活时保护 `normal` 结束原因不被后续跨界覆盖。
2. **极速试玩开关在名单为空时误放开 + 大厅缺准备按钮与模式卡片（R02）**：
   - 之前如果开了 `V3_SPEED_S15_ENABLED=1` 但忘了填 `V3_SPEED_S15_ROOMS`，所有房间都能建极速试玩；而且页面上没有 V3 规则卡片和“确认准备”按钮，真实双人页面甚至因为 `roomState` 未返回 `myPlayerId` 导致房客看不到准备按钮。
   - **已修复**：空名单改为默认拒绝；大厅接入 `availableProfiles` 动态卡片、`btnReady` 准备/取消准备、`readyStatus` 等待名单、`expectedSettingsRevision` 与 `myPlayerId`。
3. **账务审计过去靠测试手写流水，无法证明真实业务会记账（R03）**：
   - **已修复**：在 `src/economy.js` 的 `applySettlement` 实际扣款/入账处直接生成结构化 `ledgerEntries`（含 `gameId`、`settlementSeq`、`subSeq`、`eventId`、`type`、`from`、`to`、`amount`、`assetId`、`ruleDigest`、`phase`），广播给客户端前剥离内部 `ledgerEntries` 保护隐私，并在 `src/ledgerAudit.js` 错误信息中补充游戏/动作/事件上下文。
4. **超时、重复收据、自救与提前结束（R04）**：
   - 用真实 `runAction` 与可控时钟验证购地 9,999ms 成功、10,000ms 返回 `EXPIRED` 且不扣款；重复 `actionId` 返回同一收据不重复扣款、篡改同 `actionId` 内容报 `ACTION_ID`；自救过 26 秒无个人倒计时直至总截止封盘；提前唯一存活后跨界仍保留 `normal` 结束原因。
5. **规则弹窗动态化（R06）与真实双页浏览器验收（R07）**：
   - 动态按 `rules.durationMs` / `rules.profileId` 显示 15 分钟极速试玩规则与封盘原因，保留旧局 30 分钟快速模式文案。
   - 在 Chromium 桌面（1366×768）与手机横屏（844×390）完成双页创建、加入、空名单隐藏 S15、`classic_g` → 确认准备 → 切 `quick_qb` 准备自动重置 → 再次准备 → 开局，并保存 4 张截图。

---

## 二、R01–R09 修复与验收总表

|编号|期望|修前结果|修后实测|复现命令 / 用例|证据路径|退出码|状态|
|---|---|---|---|---|---|---|---|
|R01 / A03、A07|S15 满级上海 0/3/8/12 分实收 33,000/36,300/42,900/49,500，15 分封盘；G/QB 不倍增|180000ms 预览与落格未接权威时钟（`33000 !== 36300`）|全部 11 个毫秒边界 + 900000/900001 封盘 + G/QB 对照通过|`node --test --test-force-exit test/v3-repair-r01-clock.test.js`|`tmp/v3-repair/20261225-01/r01-before.txt`、`r01-after.txt`|修前 `1` / 修后 `0`|通过|
|R02 / A01、A02|空名单默认拒绝；大厅动态渲染、切模式清准备、双页开局|空名单返回 `true`；客户端无准备按钮且无 `myPlayerId`|4 种开关组合全过；Chromium 双页实测切换重置准备并开局|`node --test --test-force-exit test/v3-repair-r02-lobby.test.js test/v3-clocks-and-rooms.test.js`|`tmp/v3-repair/20261225-01/r02-before.txt`、`r02-after.txt`|修前 `1` / 修后 `0`|通过|
|R03 / A04–A06|真实 `applySettlement` 产出分录，独立 `auditLedger` 检出漏记/错人/重复/+1 元|`ledgerEntries` 为空（`0` 条），QB 银行流出差额 `1,980`|S15 满售 (+39,104/−40,592/+8,908/银行−7,420)、QB 部分售 (银行−1,980)、抵押 0 流及四类篡改全部检出|`node --test --test-force-exit test/v3-repair-r03-ledger.test.js test/v3-economy-ledger.test.js`|`tmp/v3-repair/20261225-01/r03-before.txt`、`r03-after.txt`|修前 `1` / 修后 `0`|通过|
|R04 / A07–A09|真实 `runAction` 边界、重复收据、自救 >26s、提前胜出不覆盖原因|早期夹具使用旧动作名与未重同步时钟失败；修复 `server.js` 提前胜出防覆盖|4/4 通过：9999ms 成功/10000ms 过期、重复收据幂等、自救无个人限时、提前胜出保留 `normal`|`node --test --test-force-exit test/v3-repair-r04-timeouts.test.js`|`tmp/v3-repair/20261225-01/r04-after.txt`|`0`|通过|
|R05 / A10|AI `worldRent` 跟随权威时钟且忽略地区新闻，95% 退出，G 跨轮反应|既有 2 项通过|2/2 通过；`runBotDecision` 已同步传入权威 `timeContext`|`node --test --test-force-exit test/v3-bot-evaluation.test.js`|`tmp/v3-repair/20261225-01/r05-after.txt`|`0`|通过|
|R06 / A05、A11|动态模式规则与封盘原因，保留旧局文案；可跳过教学|规则弹窗与结算页固定写死 `30分钟`|已动态按 `rules.durationMs` / `rules.profileId` 渲染；**可跳过教学浮层与静音/减少动效全套检查未在本轮新增**|`public/client.js`、`public/index.html` 变更 + E2E 实测|`tmp/v3-repair/20261225-01/r07-v3-e2e.txt`|`0`|部分通过|
|R07 / A11|桌面、手机横屏与 WebKit 真实浏览器验证|未运行|新增 `e2e/v3-lobby-modes.spec.js` Chromium 双页（1366×768 + 844×390）1/1 通过并存 4 张截图；**未跑全量 `test:e2e` / `test:phone` / `test:phone:webkit`（浏览器模拟，无真机）**|`node --test --test-force-exit e2e/v3-lobby-modes.spec.js`|`tmp/v3-repair/20261225-01/r07-*.png`、`r07-v3-e2e.txt`|`0`|部分通过|
|R08 / A12|全量单测、目标 lint、兼容与回退|Node 24 下目录参数失败|显式文件清单 **97 个文件 / 647 项单测全过（0 失败，0 跳过）**；14 个改动/新增文件 ESLint **0 错误**|见下节复现命令|`tmp/v3-repair/20261225-01/r08-full-unit.txt`、`eslint-changed.txt`|`0`|部分通过（未跑全量 E2E/CI Node 20）|
|R09 / V02-B、V03、V04、V07|核对已有补验与真人材料|原实施报告误称本地缺失|已核实 `docs/balance-ab/` 下均存在：`v02b-20261225-02`（PASS，18 对中 15 对分叉）、`V03-20261225-02`（200 局，20/20 回放，0 账错）、`V04-20261225-02`（360 局，36/36 回放，0 账错，长尾 S15 859 次超时）、`V07-20261225-v3-01`（含主持脚本与空白 CSV，**真人试玩证据不足**）|目录核查 + 只读审阅|`docs/balance-ab/v02b-20261225-02/` 等|`0`|外部待验（V07 缺真人）|

---

## 三、A01–A12 逐项状态汇总

- **A01**：通过（`test/v3-clocks-and-rooms.test.js`、`test/v3-repair-r02-lobby.test.js`、`e2e/v3-lobby-modes.spec.js`）
- **A02**：通过（647/647 回归通过，未改首圈限制）
- **A03**：通过（`test/v3-economy-ledger.test.js`、`test/v3-repair-r01-clock.test.js`）
- **A04**：通过（`test/v3-repair-r03-ledger.test.js` 真实业务分录 + 4 类篡改检出）
- **A05**：通过（`test/v3-economy-ledger.test.js` 7,344 / 5,320 及逐股上限）
- **A06**：通过（`test/v3-economy-ledger.test.js` S15 本地 9,000 / 远程 11,250–18,000 / 冷却 1 圈）
- **A07**：通过（`test/v3-repair-r01-clock.test.js` 真实房间动作 11 个毫秒边界 + 封盘）
- **A08**：通过（`test/v3-clocks-and-rooms.test.js`、`test/v3-repair-r04-timeouts.test.js`）
- **A09**：通过（`test/v3-clocks-and-rooms.test.js`、`test/v3-repair-r04-timeouts.test.js`）
- **A10**：通过（`test/v3-bot-evaluation.test.js`）
- **A11**：部分通过（已完成 Chromium 双页桌面+横屏大厅与开局；未跑全量 Playwright 套件、WebKit、静音/减少动效与真机）
- **A12**：部分通过（旧局无 `rulesSnapshot` 兼容已由 647/647 全量单测覆盖；未跑跨进程重启回放演练）

---

## 四、修改与新增文件

- **修改**：`server.js`、`src/rulesSnapshot.js`、`src/ledgerAudit.js`、`src/economy.js`、`src/gameLogic.js`、`src/gameView.js`、`src/competitionPreview.js`、`public/index.html`、`public/client.js`、`test/v3-clocks-and-rooms.test.js`
- **新增测试**：`test/v3-repair-r01-clock.test.js`、`test/v3-repair-r02-lobby.test.js`、`test/v3-repair-r03-ledger.test.js`、`test/v3-repair-r04-timeouts.test.js`、`e2e/v3-lobby-modes.spec.js`
- **新增报告**：`docs/v3/phase1-repair-report.md`

---

## 五、分模式判定（技术验收 / 受控试玩 / 开放资格）

> **重要**：本报告为技术修复交付，不构成线上开放授权。三个新模式环境变量默认全部关闭。

|模式|技术验收|受控试玩|全面开放资格|剩余风险 / 前置条件|
|---|---|---|---|---|
|经典 G|单测与核心集成通过|具备条件（需补跑全量浏览器套）|暂缓|需补跑 `test:e2e` / `test:phone` / `test:phone:webkit` 及 CI Node 20 验证|
|快速 QB|单测、核心集成与 Chromium 双页开局通过|具备条件|暂缓|需补跑全量浏览器套与 WebKit 验证|
|极速试玩 S15|单测、权威时钟、真实分录、白名单默认拒绝全部通过|仅限明确配置 `V3_SPEED_S15_ROOMS` 的隔离试验房|**不具备**|V07 真人试玩与实机验证待完成；V04 长尾 40 局 859 次超时需结合真人反馈评估|

---

## 六、提交、推送与部署状态

- **提交与推送**：按项目 `AGENTS.md` 自动推送约定，仅暂存并提交本轮改动文件至 `feat/v3-phase1` 分支并推送到 `origin/feat/v3-phase1`；不操作 `main` 分支、不改动线上配置、不开启线上新房。
- **线上部署**：本轮未合并至 `main`，Render 生产部署未变动。
