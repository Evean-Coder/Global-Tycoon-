# 《环球大亨》V3.0 第三轮独立质量验收报告（第三组）

- **验收分支**：`test/v3-quality`
- **独立工作区**：`tmp/v3-round3/quality/worktree`
- **基线提交**：`14a6978184d784e39d7302e40a659fe4faa9c04e`（`feat/v3-phase1`，含修复提交 `0c0b123`）
- **第一组成果（`fix/v3-core`）**：**待集成**（当前指向基线 `14a6978`，尚未有新提交）
- **第二组成果（`feat/v3-experience`）**：**待集成**（当前指向基线 `14a6978`，尚未有新提交）
- **候选版本状态**：**基线独立验收完成；待第一、二组提交后在独立验收分支做非快进合并与最终复验**
- **批次号**：`20261225-01`
- **临时产物目录**：`tmp/v3-round3/quality/20261225-01/`
- **运行环境**：Windows `win32`，Node.js `v24.18.0`，npm `11.16.0`（CI 目标为 Node 20，本机未安装 Node 20）
- **红线核验**：本组**未修改**任何游戏业务逻辑（`server.js`、`src/`、`public/`），**未修改** `main` 或生产配置，**未开启**任何线上开关或发布动作，保留了全员首圈限制、经济参数、G、30 分钟 QB 与受控 15 分钟 S15。

---

## 一、Q1　测试入口注册、发现数量与命令退出码

### 1.1 E2E 入口注册与 CI 核查

- **修改**：将 `e2e/v3-lobby-modes.spec.js` 加入 `package.json` 的 `scripts["test:e2e"]` 显式清单。
- **发现数量核对**：
  - `e2e/*.spec.js` 总文件数：**51**
  - `test:e2e` 注册数：**40**（原为 39，新增 `e2e/v3-lobby-modes.spec.js`）
  - 其余未纳入默认 `test:e2e` 的 11 个历史/专项文件：`e2e/action-feedback.spec.js`、`e2e/active-management.spec.js`、`e2e/atlas.spec.js`、`e2e/audio.spec.js`、`e2e/contextual-rules.spec.js`、`e2e/mobile-start.spec.js`、`e2e/opportunity-routes.spec.js`、`e2e/property-support.spec.js`、`e2e/quick-mode.spec.js`、`e2e/usability-flow.spec.js`、`e2e/usability-stocks.spec.js`（未盲目加入以保持既有覆盖范围和时长）。
- **`.github/workflows/ci.yml` 核查**：
  - `ci.yml` 使用 `shell: bash`（GitHub Actions 默认 `-eo pipefail`，`tee` 不会吞掉退出码）。
  - 当前 CI 执行：`npm run lint`、`npm test`、`npm run test:e2e`（现已包含 `e2e/v3-lobby-modes.spec.js`）、`npm run test:phone:webkit`。
  - **缺口提示**：`npm run test:phone`（含 Chromium 手机布局矩阵）未在 `ci.yml` 中显式调用。
- **已跟踪产物副作用**：运行全量单测与手机布局检查会重写部分已跟踪文件（`artifacts/ai-strategy/*.json`、`docs/active-management/evidence/fixed-returns.json`、`docs/management-redesign/evidence/fixed-returns.json`、`docs/world-events-augments/scenario-evidence.json`、`docs/phone-aspect-adaptation/evidence/verified/**`）。本组提交时**未暂存**这些副作用文件。

### 1.2 命令执行结果与原始退出码

| 命令 | 发现/用例数 | 通过 / 失败 / 跳过 | 退出码 | 证据日志 | 说明 |
| --- | --- | --- | ---: | --- | --- |
| `node --test --test-force-exit test/rules-snapshot.test.js test/v3-*.test.js`（显式 8 文件） | 26 | 26 / 0 / 0 | `0` | `tmp/v3-round3/quality/20261225-01/v3-targeted-unit.txt` | 基线既有 V3 单测全过 |
| `node --test --test-force-exit test/v3-quality-clock-boundary.test.js` | 2 | 0 / 2 / 0 | `1` | 控制台直出（见第二节） | **复现 0c0b123 封盘跨界故障**（QB/S15） |
| `node --test --test-force-exit test/v3-quality-matrix.test.js` | 2 | 2 / 0 / 0 | `0` | `tmp/v3-round3/quality/20261225-01/v3-quality-matrix.txt` | A07 双轨增量预览 + A12 旧局/未知版本/摘要篡改 |
| `node --test --test-force-exit e2e/v3-lobby-modes.spec.js` | 1 | 1 / 0 / 0 | `0` | `tmp/v3-round3/quality/20261225-01/e2e-v3-lobby.txt` | Chromium 双页（1366×768 + 844×390）大厅与 QB 开局 |
| `npm run lint` | 全量 lint 目标 | 0 error | `0` | `tmp/v3-round3/quality/20261225-01/npm-lint-final.txt` | 含本组新增两份测试文件 |
| `npm test`（原目录参数 `test`） | 1（入口报错） | 0 / 1 / 0 | `1` | `tmp/v3-round3/quality/20261225-01/npm-test-dir.txt` | Node `v24.18.0` 不支持裸目录参数（`MODULE_NOT_FOUND`） |
| 显式清单全量 `test/*.test.js`（98 文件） | 649 | 646 / 3 / 0 | `1` | `tmp/v3-round3/quality/20261225-01/full-unit-explicit.txt` | 失败 3 项：Q-A08 封盘跨界 2 项 + `rules-catalog.test.js` CRLF 1 项 |
| `npm run test:phone:webkit` | 10（32 视口布局） | 10 / 0 / 0 | `0` | `tmp/v3-round3/quality/20261225-01/test-phone-webkit.txt` | WebKit 手机横屏矩阵全过（83.4s） |
| `npm run test:phone` | 20（Chromium 10 + WebKit 10） | 20 / 0 / 0 | `0` | `tmp/v3-round3/quality/20261225-01/test-phone.txt` | Chromium 10/10（70.5s）+ WebKit 10/10（76.6s），各 32 视口布局通过 |
| `npm run test:e2e`（全量 40 文件） | 40 文件 | 未运行 | — | — | 待一、二组提交集成后在候选版本统一全跑 |

> **Node 20 说明**：CI 使用 Node 20；本机为 Node `v24.18.0`。`npm test` 失败为已知目录参数兼容性差异，非业务失败。`test/rules-catalog.test.js` 失败经核对为 Windows Git 检出 CRLF 换行差异（`fCRLF=true, cCRLF=false, eqNoCR=true`，内容完全一致）。

---

## 二、Q2　独立复现故障与缺陷清单

| 缺陷编号 | 严重度 | 责任组 | 影响模式/规格 | 问题与根因 | 最小复现步骤与证据 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **DEF-Q3-01** | **阻断（P0）** | 第一组（`fix/v3-core`） | `quick_qb`、`speed_s15` / **A08** | **T−1 接受、T+5 写结果时结束原因被错误覆盖为 `time_limit`**：当玩家在截止前 1ms（`1799999` / `899999`）合法提交动作并使局面进入 `game_over`（仅余一人）时，若时钟在 `emitGame` / `closeQuickGame` 读取前推进到截止后 5ms（`1800005` / `900005`），`server.js:162` 会调用 `closeQuickGame(room, 'time_limit')`，且 `server.js:229` 无条件执行 `if (time.elapsedMs >= quickDurationMs(room)) reason = 'time_limit'`，覆盖正常结束意图。 | `node --test --test-force-exit test/v3-quality-clock-boundary.test.js`（退出码 `1`，2/2 稳定复现） | **失败（待一组修复后同输入重跑）** |
| **DEF-Q3-02** | 低（环境） | 第三组/CI | Windows 开发机 | `npm test` 在 Node 24 下因裸目录参数 `test` 报 `MODULE_NOT_FOUND`。 | `npm test`（见 `npm-test-dir.txt`，退出码 `1`） | 已记录（CI Node 20 待核） |
| **DEF-Q3-03** | 低（环境） | 第一组/测试 | Windows 检出 | `test/rules-catalog.test.js` 对 `public/rules-catalog.js` 做严格字符串比较，Windows `autocrlf` 检出 CRLF 导致 `false !== true`，去掉 `\r` 后内容完全一致。 | `node --test test/rules-catalog.test.js`（`fCRLF=true, cCRLF=false, eqNoCR=true`） | 已记录 |
| **DEF-Q3-04** | 低（工程） | 第三组/CI | 测试治理 | 多项单测和手机布局测试会直接修改已跟踪的 `artifacts/` 和 `docs/*/evidence/` 文件。 | 本轮 `git status --short` 实测（未提交） | 已记录 |
| **DEF-Q3-05** | 中（待集成） | 第二组（`feat/v3-experience`） | **A11** | V07 静态审计已记录多项前端可用性缺口/风险（如股票步进按钮高度 26px < 44px、部分正文 14px < 16px、教学浮层与阶段/最后一分钟反馈完整覆盖待补）。 | 见 `docs/balance-ab/V07-20261225-v3-01/ui-audit-findings.json` | **待集成复验** |

### DEF-Q3-01 四处关键时刻与原因实测轨迹（`14a6978`）

```json
{"profileId":"quick_qb","durationMs":1800000,"acceptElapsedMs":1799999,"normalIntentElapsedMs":1800005,"normalIntentPhase":"game_over","normalIntentQuickStatus":"running","actionOk":true,"closeElapsedMs":1800005,"closeReason":"time_limit","recordEndReason":"time_limit","recordWinnerIds":["p1"]}
{"profileId":"speed_s15","durationMs":900000,"acceptElapsedMs":899999,"normalIntentElapsedMs":900005,"normalIntentPhase":"game_over","normalIntentQuickStatus":"running","actionOk":true,"closeElapsedMs":900005,"closeReason":"time_limit","recordEndReason":"time_limit","recordWinnerIds":["p1"]}
```

- **独立预期**：`closeReason === 'normal'` 且 `recordEndReason === 'normal'`，`recordWinnerIds === ['p1']`。
- **实测结果**：两者均被错误写为 `'time_limit'`。
- **修复建议（交第一组）**：在 `runAction` 产生 `afterState.phase === 'game_over'` 时记录不可变正常结束意图（及接受时刻 `elapsedMs`），`emitGame` 与 `closeQuickGame` 优先保留该意图，不被后续跨界时钟覆盖。

---

## 三、A01–A12 分模式验收矩阵（基线 `14a6978`）

统一状态：`通过` / `失败` / `部分通过` / `未运行` / `外部待验`。

| 编号 | 经典 G | 快速 QB | 极速 S15 | 主要证据与说明 | 责任组 |
| --- | --- | --- | --- | --- | --- |
| A01 房间/开关/准备 | 通过 | 通过 | 通过 | `test/v3-repair-r02-lobby.test.js`、`test/v3-clocks-and-rooms.test.js`、`e2e/v3-lobby-modes.spec.js`（空名单默认拒绝 S15；切模式重置准备；双页开局） | 一/二组 |
| A02 全员首圈与购城限制 | 通过 | 通过 | 通过 | 646/649 单测回归含首圈相关用例通过，未改首圈规则 | 一组 |
| A03 G 四档/QB 固定/S15 隔离 | 通过 | 通过 | 通过 | `test/v3-economy-ledger.test.js`、`test/v3-repair-r01-clock.test.js` | 一组 |
| A04 真实分录与守恒 | 通过 | 通过 | 通过 | `test/v3-repair-r03-ledger.test.js`（真实 `applySettlement` 产出 `ledgerEntries`；S15 满售 +39,104/−40,592/+8,908/银行−7,420；四类篡改均报警） | 一组 |
| A05 退出价与成本上限 | 通过 | 通过 | 通过 | `test/v3-economy-ledger.test.js`（7,344 / 5,320；清算 4,080 / 2,800；逐股取整） | 一组 |
| A06 建设费用与冷却 | 通过 | 通过 | 通过 | `test/v3-economy-ledger.test.js`（S15 本地 9,000 / 远程 11,250–18,000 / 冷却 1 圈） | 一组 |
| A07 权威时钟与双轨预览 | 通过 | 通过 | 通过 | `test/v3-repair-r01-clock.test.js`（11 边界）+ `test/v3-quality-matrix.test.js`（`Q-A07` 竞争增量不随 S15 阶段倍率虚涨） | 一组 |
| **A08 总截止与封盘竞态** | 不适用 | **失败** | **失败** | **`DEF-Q3-01`：`T−1` 接受动作致唯一存活后 `T+5` 写结果被误标为 `time_limit`** | **一组** |
| A09 短决策与自救 26s | 通过 | 通过 | 通过 | `test/v3-repair-r04-timeouts.test.js`（9999/10000ms、重复收据、自救无个人限时） | 一组 |
| A10 AI 公开视图与估值 | 通过 | 通过 | 通过 | `test/v3-bot-evaluation.test.js`（2/2 通过） | 一组 |
| A11 设备与交互完整套 | 部分通过 | 部分通过 | 部分通过 | 已完成 `e2e/v3-lobby-modes.spec.js`（Chromium 双页桌面+横屏）与 WebKit 手机布局 10/10；全量 `test:e2e`、200% 放大、静音/减少动效及第二组教学改动**待集成复验** | 二组 |
| A12 旧局兼容与回退 | 通过 | 通过 | 通过 | `test/v3-quality-matrix.test.js`（`Q-A12`：旧无快照局解析为 `legacy`；未知 `schemaVersion` 与篡改摘要拒写且原对象不变；开关仅影响新房） | 一组 |

---

## 四、Q5　V04 与 V07 证据审计

### 4.1 V04 主比较与批次可比性

- **原规格要求**（`docs/v3/verification-prompts.md`）：3 配置（QB、S2、修正后 S15）× 2 阵容 × 3 时钟（`normal / slow / long_tail`）× **30 新种子 = 540 局**；另首圈等待敏感性 **180 局**（不得混计）。
- **已有批次**：`docs/balance-ab/V04-20261225-02`（`manifest.json` 记载提交 `48dce8d`、Node `v24.18.0`、种子 `87000000-87008019`）：
  - 实际完成每格 **20** 种子 × 3 配置 × 2 阵容 × 3 时钟 = **360 局**（回放 36/36 一致，账本错误 0，未知/空赢家 0）。
  - **差异结论**：无明确授权将 540 缩减为 360，亦无兼容补批。按原目标主比较**每格缺 10 个种子、共缺 180 局**；首圈等待敏感性 **180 局**未执行；双层建房隔离子试验 **120 局**未执行（首版无双层入口）。
  - **长尾超时观察**：`S15_CAND | long_tail` 40 局共 **859** 次超时（`S2 | long_tail` 864 次），`buyAndBuildSeats` 为 **13/160**（慢速 `44/160`、常规 `149/160`）。提醒：同局 4 人共享随机环境，不能作为独立玩家样本。
  - **批次可比性**：`V04-20261225-02` 基于隔离模拟器 `48dce8d`，不得与不同规则/模型批次直接混合。

### 4.2 V07 真人验证与准备材料

- **当前状态**：**外部待验（证据不足）**。
- **参与统计**：当前无经同意的匿名真实参与者记录（不自行联系或招募，也不以 AI 或浏览器模拟替代真人）。
- **已核实可复用准备材料**（`docs/balance-ab/V07-20261225-v3-01/`）：
  - 主持脚本（12 人平衡设计：6 先练习 + 6 直接进局，QB/S15 顺序平衡）：`docs/balance-ab/V07-20261225-v3-01/moderator-script.md`
  - 五道陌生数字理解题（开市锁、交易后余额、机场增量、股票退出价、抵押净资产；建议门槛 ≥10/12 独立答对 ≥4 题）：已含在主持脚本内
  - 匿名空白记录表：`docs/balance-ab/V07-20261225-v3-01/blank-record-template.csv`
  - 静态界面审计清单：`docs/balance-ab/V07-20261225-v3-01/ui-audit-findings.json`

---

## 五、Q6　分模式开放建议（仅出具建议，不执行发布）

| 模式 | 当前技术验收 | 受控试玩建议 | 全面开放建议 | 阻断项 / 前置条件 |
| --- | --- | --- | --- | --- |
| 经典 G | 基线单测/核心通过（待集成复验） | 待第一、二组成果集成后重评 | **暂缓** | 需完成一、二组非快进合并后的候选版本全量 `test:e2e` 与 CI Node 20 复验 |
| 快速 QB | **未通过（阻断）** | **阻断** | **阻断** | **`DEF-Q3-01`（A08 T−1 接受 / T+5 写结果误标 `time_limit`）**必须修复并同输入重跑 |
| 极速试玩 S15 | **未通过（阻断）** | **阻断** | **不具备** | **`DEF-Q3-01`** 必须修复；此外 V04 缺 180 局补批、V07 真人试玩未完成、仅限白名单隔离试验 |

---

## 六、提交与推送状态

- **拟提交分支**：`test/v3-quality`（基于 `14a6978`，**不合入 `main`**，不改生产配置，不开放线上开关）
- **本组改动范围**：仅包含 `package.json`、`test/v3-quality-clock-boundary.test.js`、`test/v3-quality-matrix.test.js`、`docs/v3/round3-quality-report.md`。
- **工作区保护**：主工作区未提交文件与本次测试副作用文件均保留且未纳入提交。
