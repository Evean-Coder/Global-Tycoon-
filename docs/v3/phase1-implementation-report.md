# 环球大亨 V3.0 第一阶段实施报告（W0–W7）

- 开发分支：`feat/v3-phase1`（基于 `main` @ `8f8a0764f52709a9153f442ab8c9f82785db7c92`）
- 批次编号：`20261225-01`
- 运行环境：Windows `win32`，Node.js `v24.18.0`，npm `11.16.0`（CI 目标 Node 20）
- 保护范围：工作区原有未提交的 `artifacts/`、`docs/*/evidence/`、`scripts/balance-vNext/`、`tmp/` 历史文件全部保留，未修改、未提交。

## 一、里程碑汇总（D1–D4）

|里程碑|对应工作包|状态|关键交付|
|---|---|---|---|
|D1|W0–W2|完成（技术验证通过）|基线冻结、`src/rulesSnapshot.js` 不可变规则快照、默认关闭开关、`src/ledgerAudit.js` 独立账本守恒审计、统一经济与股份计算|
|D2|W2、W4、W5|完成（单元测试通过，浏览器 E2E 未运行）|经典 G 分档（30%/25%/15%/10%）与快速 QB 固定 10% 结算、AI 动态读取公开规则估值、客户端 `rulesProtocol: 1` 协商|
|D3|W1–W5|完成（单元测试通过，外部试玩未完成）|S15 独立 900 秒时钟、机遇/路线/租金阶段（100/110/130/150%）、单层 45% 与远程 125/150/175/200%、95% 退出、12/10/8 秒个人窗口与无时限自救|
|D4|W5–W7|部分完成|回归 636/636 通过、目标 ESLint 0 错误、回退开关默认关闭；真机/Playwright 浏览器截图与 V04/V07 外部试玩待补充|

## 二、改动文件清单

- 新增：`src/rulesSnapshot.js`、`src/ledgerAudit.js`
- 新增测试：`test/rules-snapshot.test.js`、`test/v3-economy-ledger.test.js`、`test/v3-clocks-and-rooms.test.js`、`test/v3-bot-evaluation.test.js`
- 修改：`src/state.js`、`src/economy.js`、`src/stockInvestment.js`、`src/stockOffers.js`、`src/assets.js`、`src/mortgageRedemption.js`、`src/gameView.js`、`src/quickClock.js`、`src/actionClock.js`、`src/opportunityRoutes.js`、`src/quickMode.js`、`src/botEvaluation.js`、`server.js`、`public/client.js`
- 报告：`docs/v3/phase1-implementation-report.md`

## 三、默认关闭的新规则开关

所有新模式默认关闭，不会改变现有玩家入口或进行中旧房：

- `V3_CLASSIC_G_ENABLED=1`：允许新建经典 G 新规则房
- `V3_QUICK_QB_ENABLED=1`：允许新建 30 分钟快速 QB 新规则房
- `V3_SPEED_S15_ENABLED=1`：允许新建 15 分钟极速试玩 S15 房
- `V3_SPEED_S15_ROOMS=CODE1,CODE2`：可选 S15 试验房白名单

## 四、A01–A12 验收矩阵

|编号|状态|证据 / 说明|
|---|---|---|
|A01|通过|`test/v3-clocks-and-rooms.test.js` 验证默认关闭、非房主拒绝、切模式清准备、`rulesProtocol` 门禁及 G/QB/S15 同服三房互不影响|
|A02|通过（回归）|既有首圈测试与 `server.js` 首圈锁未改动，636/636 全量单测通过|
|A03|通过|`test/v3-economy-ledger.test.js` 验证上海 G 40/41、80/81、120/121 轮与 QB 全程固定 10%|
|A04|通过|`test/v3-economy-ledger.test.js` 验证 S15 末档满售守恒（余 5 元不发），漏记/错人/重复/+1 元均触发 `auditLedger` 失败|
|A05|通过|`test/v3-economy-ledger.test.js` 验证 G/QB 退出 7,344、S15 退出 5,320、`stockOffers` 95%、逐股成本上限 0/101/101|
|A06|通过|`test/v3-economy-ledger.test.js` 验证 S15 本地建房 9,000，远程 11,250/13,500/15,750/18,000，冷却 1 圈|
|A07|通过|`test/v3-clocks-and-rooms.test.js` 验证 180000/480000/720000 ms 前后 1ms 与当刻租金切换及 3/6/9/12/13 分钟节点|
|A08|通过|`test/v3-clocks-and-rooms.test.js` 验证 S15 15 分钟封盘、并列赢家 `winnerIds` 及重复封盘幂等|
|A09|通过|`test/v3-clocks-and-rooms.test.js` 验证 S15 12/10/8s、自救超过 26s 仍无个人自动清算，QB 维持 45/20s|
|A10|通过|`test/v3-bot-evaluation.test.js` 验证 S15 `worldRent` 跟随阶段倍率并忽略地区新闻、95% 退出估值、G 跨轮档位反应|
|A11|未运行|本轮未运行 Playwright 浏览器套（`test:e2e` / `test:phone` / `test:phone:webkit`），未采集真机横屏截图与静音/键盘回归证据|
|A12|部分通过|旧局无 `rulesSnapshot` 兼容已通过全部 636/636 既有与新增单测及篡改摘要拒绝测试；跨进程重启与浏览器回放未运行|

## 五、复现命令与结果

1. 目标 ESLint（全部 19 个改动/新增文件）：退出码 `0`，0 错误。
   - 注：全仓库 `npm run lint` 报告 8 个错误均位于未跟踪的他方目录 `scripts/balance-vNext/`，本轮未改动。
2. 单元测试：`test/*.test.js` 共发现 93 个测试文件，**636/636 通过，0 失败**（退出码 `0`，详见 `tmp/v3-dev/20261225-01/full-unit-tests.txt`）。
   - 注：Node 24 下 `npm test` 的目录参数 `node --test test` 会触发 `MODULE_NOT_FOUND`，CI 使用 Node 20 不受影响。
3. 未运行：`npm run test:e2e`、`npm run test:phone`、`npm run test:phone:webkit`。

## 六、分模式完成度与开放条件

|模式|完成度|待核实 / 阻塞|开放条件|
|---|---|---|---|
|经典 G|技术实现与单测通过|补跑 A11 浏览器套|保持 `V3_CLASSIC_G_ENABLED` 默认关闭；通过浏览器验证后可申请开放|
|快速 QB|技术实现与单测通过|补跑 A11 浏览器套|保持 `V3_QUICK_QB_ENABLED` 默认关闭；通过浏览器验证后可申请开放|
|极速试玩 S15|技术实现与单测通过|V02-B/V04 原始批次待核实（工作区缺失）、V07 真人试玩未完成、A11 未运行|仅可申请受控白名单试玩；开放给全部新房前必须完成 V04 与 V07|

## 七、回退步骤

1. 将 `V3_CLASSIC_G_ENABLED`、`V3_QUICK_QB_ENABLED`、`V3_SPEED_S15_ENABLED` 设为关闭（或移除环境变量）。
2. 新建房立即回到原版规则，不产生新的 V3 快照房间。
3. 已开局房间继续按其不可变 `rulesSnapshot` 完成结算，不热改进行中房间。
4. 如需代码回退，在隔离分支执行 `git revert` 对应提交；不使用强制重置。
