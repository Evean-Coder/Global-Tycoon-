'use strict';
(function (root) {
  const ONBOARDING_VERSION = 'v3.1';
  const STORAGE_KEY = 'tycoon.onboarding.' + ONBOARDING_VERSION;

  const PROFILE_META = Object.freeze({
    classic_g: {
      profileId: 'classic_g',
      name: '经典模式 G',
      shortName: '经典 G',
      durationLabel: '不限时',
      winLabel: '最后存活者获胜',
      audience: '适合喜欢完整经营、长期资本博弈与跨轮分红节奏的玩家',
      bankPoolLabel: '分档 30% → 25% → 15% → 10%',
      rentalPoolLabel: '20%',
      exitLabel: '普通回购 90% · 清算 50%',
      buildLabel: '单层 60% · 远程 150/200/300/350%（冷却3圈）',
      rentStageLabel: '无全局倍率；沿用地区租金新闻',
      decisionLabel: '沿用经典回合节奏（主行动90秒 / 子流程60秒）',
      scheduleLabel: '无封盘时限；39/79/119 轮预告降档',
    },
    quick_qb: {
      profileId: 'quick_qb',
      name: '快速模式 30分钟 QB',
      shortName: '快速 QB',
      durationLabel: '30 分钟',
      winLabel: '提前仅剩一人或到时按净资产排名',
      audience: '适合半小时左右对局、兼顾经营决策与限时收官的玩家',
      bankPoolLabel: '固定 10%',
      rentalPoolLabel: '20%',
      exitLabel: '普通回购 90% · 清算 50%',
      buildLabel: '单层 60% · 远程 150/200/300/350%（冷却3圈）',
      rentStageLabel: '无全局倍率；沿用地区租金新闻',
      decisionLabel: '掷骰前45秒 · 购地/建房/拍卖20秒 · 股票/机遇60秒 · 自救无独立时限',
      scheduleLabel: '机遇 0/5/10 分 · 调整 15/22 分 · 28 分停新选 · 30 分封盘',
    },
    speed_s15: {
      profileId: 'speed_s15',
      name: '极速试玩 15分钟 S15',
      shortName: '极速试玩 S15',
      durationLabel: '15 分钟',
      winLabel: '提前仅剩一人或到时按净资产排名',
      audience: '仅受控白名单试验房可见，适合短时快节奏体验',
      bankPoolLabel: '固定 15%',
      rentalPoolLabel: '30%',
      exitLabel: '普通回购 95% · 清算 50%',
      buildLabel: '单层 45% · 远程 125/150/175/200%（冷却1圈）',
      rentStageLabel: '0/3/8/12 分租金 100%/110%/130%/150%（替代地区租金新闻）',
      decisionLabel: '掷骰前12秒 · 购地/机场/建房10秒 · 拍卖8秒 · 自救无独立时限',
      scheduleLabel: '机遇 0/3/6 分 · 调整 9/12 分 · 13 分停新选 · 14 分提醒 · 15 分封盘',
    },
  });

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatMoney(n) {
    return '￥' + Math.round(Number(n) || 0).toLocaleString('zh-CN');
  }

  function profileMeta(profileId) {
    return PROFILE_META[profileId] || null;
  }

  function modeDescription(profileId, legacyMode) {
    const m = profileMeta(profileId);
    if (m) {
      return `${m.name}（${m.durationLabel} · ${m.winLabel}）。${m.audience}。股息池：租金${m.rentalPoolLabel}＋银行${m.bankPoolLabel}；${m.exitLabel}；${m.rentStageLabel}。`;
    }
    if (legacyMode === 'quick') {
      return '旧版快速模式：从正式开局起计时30分钟；到时停止新操作，结清分红，按资产减抵押本金和利息后的净资产排名。';
    }
    return '旧版普通模式：保持原回合节奏，最后存活者获胜。';
  }

  function rulesRates(game) {
    const r = game?.rules;
    if (r?.stock) {
      const bankPct = Number.isSafeInteger(r.phase?.bankPct)
        ? r.phase.bankPct
        : Number.isSafeInteger(r.stock.bankPct)
          ? r.stock.bankPct
          : null;
      return {
        isV3: true,
        profileId: r.profileId,
        label: r.shortLabel || r.label || r.profileId,
        durationMs: r.durationMs,
        rentalPct: r.stock.rentalPct,
        bankPct,
        bankTiers: Array.isArray(r.bankTiers) ? r.bankTiers : null,
        exitPct: r.stock.exitPct,
        clearPct: r.stock.clearPct,
        basePct: r.stock.basePct,
        windowRounds: r.stock.windowRounds,
        buildStandardPct: r.building?.standardPct ?? 60,
        remotePct: Array.isArray(r.building?.remotePct) ? r.building.remotePct : [150, 200, 300, 350],
        floorPct: r.building?.floorPct ?? 150,
        cooldownLaps: r.building?.cooldownLaps ?? 3,
        mortgageRatePct: r.mortgage?.ratePct ?? 50,
        rentStages: Array.isArray(r.rentStages) ? r.rentStages : null,
        isS15: r.profileId === 'speed_s15',
        isQB: r.profileId === 'quick_qb',
        isG: r.profileId === 'classic_g',
        choiceCutoffMs: r.choiceCutoffMs ?? null,
        lastMinuteMs: r.lastMinuteMs ?? null,
        usesRegionRentNews: !Array.isArray(r.rentStages),
      };
    }
    const v2 = game?.stockInvestmentRevision === 'stock-investment-v2';
    return {
      isV3: false,
      profileId: null,
      label: game?.quickRevision === 'quick-mode-v1' ? '旧版快速模式' : '旧版普通模式',
      durationMs: game?.quickRevision === 'quick-mode-v1' ? 1800000 : null,
      rentalPct: 20,
      bankPct: v2 ? 40 : 0,
      bankTiers: null,
      exitPct: v2 ? 90 : 100,
      clearPct: 50,
      basePct: v2 ? 12 : 20,
      windowRounds: 3,
      buildStandardPct: 60,
      remotePct: [150, 200, 300, 350],
      floorPct: 150,
      cooldownLaps: 3,
      mortgageRatePct: 50,
      rentStages: null,
      isS15: false,
      isQB: false,
      isG: false,
      choiceCutoffMs: game?.quickRevision === 'quick-mode-v1' ? 1680000 : null,
      lastMinuteMs: null,
      usesRegionRentNews: true,
    };
  }

  function modeComparisonHTML(currentProfileId) {
    const rows = [
      ['时长与封盘', '不限时', '30 分钟（1,800秒）', '15 分钟（900秒）'],
      ['胜负条件', '最后存活者', '提前仅剩一人或封盘净资产', '提前仅剩一人或封盘净资产'],
      ['租金实分池', '20%（按10股分）', '20%（按10股分）', '30%（按10股分）'],
      ['银行股息池', '30%→25%→15%→10%（1/41/81/121轮）', '固定 10%', '固定 15%'],
      ['单股基价 / 退出', '12% · 普通90% / 清算50%', '12% · 普通90% / 清算50%', '10% · 普通95% / 清算50%'],
      ['单层建房 / 远程冷却', '60% · 150/200/300/350% · 3圈', '60% · 150/200/300/350% · 3圈', '45% · 125/150/175/200% · 1圈'],
      ['租金阶段与新闻', '地区租金新闻生效', '地区租金新闻生效', '0/3/8/12分 100/110/130/150%（替代地区租金新闻）'],
      ['机遇与路线调整', '初始3次，后每3圈调整', '0/5/10分；15/22分；28分停新选', '0/3/6分；9/12分；13分停新选；14分提醒'],
      ['个人决策窗口', '经典节奏（90/60秒）', '掷骰前45 · 买卖/建/拍20 · 股/机遇60', '掷骰前12 · 购地/机场/建10 · 拍8'],
      ['自救保护', '无独立倒计时', '无独立倒计时（总时钟继续）', '无独立倒计时（总时钟继续）'],
    ];
    const hl = (id) => (currentProfileId === id ? ' class="current-mode"' : '');
    return '<div class="mode-compare-wrap"><table class="mode-compare-table"><thead><tr>'
      + '<th>规则项</th>'
      + `<th${hl('classic_g')}>经典 G</th>`
      + `<th${hl('quick_qb')}>快速 QB（30分）</th>`
      + `<th${hl('speed_s15')}>极速试玩 S15（15分）</th>`
      + '</tr></thead><tbody>'
      + rows.map(([k, g, qb, s15]) => `<tr><th>${esc(k)}</th><td${hl('classic_g')}>${esc(g)}</td><td${hl('quick_qb')}>${esc(qb)}</td><td${hl('speed_s15')}>${esc(s15)}</td></tr>`).join('')
      + '</tbody></table></div>';
  }

  function routeScheduleText(game) {
    const rates = rulesRates(game);
    if (rates.isS15) return '初始机遇：0、3、6 分钟；后续调整：9、12 分钟；13 分钟停止后续选择，14 分钟提醒，15 分钟封盘。';
    if (game?.gameMode === 'quick' || rates.isQB) return '初始机遇：0、5、10 分钟；后续调整：15、22 分钟；28 分钟停止后续选择，30 分钟封盘。';
    return '初始三次机遇完成后，以本人真实起点结算为基准，每完成3圈可调整一次路线。';
  }

  function tierLabelForRound(roundIndex) {
    if (roundIndex >= 121) return '整合期';
    if (roundIndex >= 81) return '成熟期';
    if (roundIndex >= 41) return '发展期';
    return '繁荣期';
  }

  function firstRoundStatus(game, meId) {
    if (!game || game.phase === 'game_over') return null;
    if (game.firstRoundDone) return { done: true, waiting: [], meDone: true, text: '首圈已完成 · 市场已开放购地与机场' };
    const alive = (game.players || []).filter((p) => p.alive);
    const waiting = alive.filter((p) => !p.lapDone);
    const meP = alive.find((p) => p.id === meId);
    const meDone = Boolean(meP?.lapDone);
    const names = waiting.map((p) => p.name + (p.connected === false ? '（离线未淘汰，仍计入）' : ''));
    const text = meDone
      ? `你已过线，还需等待 ${waiting.length} 位存活玩家完成首圈：${names.join('、') || '等待状态同步'}。飞越起点不计圈。`
      : `首圈未开市 · 还差 ${waiting.length} 人过起点（${names.join('、') || '待完成'}）。完成前暂不能购买城市与机场。`;
    return { done: false, waiting, meDone, text };
  }

  function phaseBannerData(game, meId, curElapsedMs) {
    if (!game || game.phase === 'game_over') return null;
    const rates = rulesRates(game);
    const first = firstRoundStatus(game, meId);
    const parts = [];
    let warn = '';
    if (first && !first.done) {
      parts.push(first.text);
    } else if (first?.done) {
      parts.push('市场已开市');
    }
    if (rates.isG) {
      const roundIdx = Math.max(1, game.completeRounds || game.rounds || 1);
      const tier = game.rules?.phase?.label || tierLabelForRound(roundIdx);
      const bankPct = rates.bankPct ?? 30;
      parts.push(`经典 G · 完整轮第 ${roundIdx} 轮（个人圈独立计算）· ${tier} · 银行股息池 ${bankPct}%`);
      if (roundIdx === 39 || roundIdx === 79 || roundIdx === 119) {
        const nextPct = roundIdx === 39 ? 25 : roundIdx === 79 ? 15 : 10;
        const travelHint = roundIdx >= 79 ? '（同期远航开支档位也将调整）' : '';
        warn = `预告：第 ${roundIdx + 2} 轮起银行股息池降至 ${nextPct}%，已持股同档生效，不补发差额${travelHint}。`;
      } else if (game.rules?.phase?.nextChange?.atRound) {
        parts.push(`下档第 ${game.rules.phase.nextChange.atRound} 轮（${game.rules.phase.nextChange.bankPct}%）`);
      }
    } else if (rates.isQB) {
      parts.push(`快速 QB · 30 分钟封盘 · 固定银行池 ${rates.bankPct}% · 租金实分池 ${rates.rentalPct}%`);
      if (Number.isFinite(curElapsedMs) && curElapsedMs >= 1680000) warn = '已达第 28 分钟：不再开启新路线选择，请准备收官。';
    } else if (rates.isS15) {
      let mult = 100;
      let nextStage = null;
      const elapsed = Number.isFinite(curElapsedMs) ? curElapsedMs : 0;
      for (const [atMs, m] of rates.rentStages || []) {
        if (elapsed >= atMs) mult = m;
        else if (!nextStage) nextStage = { atMs, mult: m };
      }
      const nextText = nextStage ? ` · 下档 ${Math.round(nextStage.atMs / 60000)} 分升至 ${nextStage.mult}%` : ' · 已达最高档';
      parts.push(`极速试玩 S15 · 租金 ${mult}%${nextText} · 替代地区租金新闻`);
      parts.push(`股息池：租金 ${rates.rentalPct}%＋银行 ${rates.bankPct}% · 普通退出 ${rates.exitPct}%`);
      if (elapsed >= 840000) warn = '最后一分钟！15 分钟到时封盘，按扣债后净资产排名。';
      else if (elapsed >= 780000) warn = '已达第 13 分钟：不再开启新的机遇/路线选择。';
    } else if (game.quickRevision === 'quick-mode-v1') {
      parts.push('旧版快速模式 · 30 分钟封盘');
    } else {
      parts.push('旧版普通模式 · 最后存活者获胜');
    }
    return { text: parts.join(' ｜ '), warn, firstDone: first?.done ?? true, meDone: first?.meDone ?? true, profileId: rates.profileId, isS15: rates.isS15, isG: rates.isG, isQB: rates.isQB };
  }

  function rentStageKey(game, elapsedMs) {
    const stages = game?.rules?.rentStages;
    if (!Array.isArray(stages)) return null;
    let mult = 100;
    for (const [atMs, m] of stages) if (elapsedMs >= atMs) mult = m;
    return mult;
  }

  // ---------- Onboarding (skippable, replayable, never pauses or acts) ----------
  function defaultPrefs() {
    return { version: ONBOARDING_VERSION, skipped: false, seen: {}, completedLobby: false };
  }

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && raw.version === ONBOARDING_VERSION && typeof raw === 'object') {
        return {
          version: ONBOARDING_VERSION,
          skipped: Boolean(raw.skipped),
          seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {},
          completedLobby: Boolean(raw.completedLobby),
        };
      }
    } catch {
      return defaultPrefs();
    }
    return defaultPrefs();
  }

  let memoryPrefs = loadPrefs();
  let storageAvailable = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryPrefs));
  } catch {
    storageAvailable = false;
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryPrefs));
      storageAvailable = true;
    } catch {
      storageAvailable = false;
    }
  }

  const TOPICS = Object.freeze({
    lobby: {
      id: 'lobby',
      title: '新手引导 · 认识三种节奏',
      summary: '目标是在开局前看懂时长与胜负，付款前算清余额，结算后核对分红。教学可随时跳过，不会替你点击任何操作或暂停倒计时。',
      example: '本房间仅显示服务器授权的模式：经典 G（不限时，最后存活）、快速 QB（30分钟，净资产排名）；若出现“极速试玩 S15”，则是 15 分钟白名单试玩。',
    },
    first_roll_lock: {
      id: 'first_roll_lock',
      title: '首圈开市限制',
      summary: '全员存活玩家实际走过起点前，不能购买城市和机场。飞越起点不计圈；离线未淘汰玩家仍计入门槛。',
      example: '只有等最后一位存活玩家过线，市场才同时开放。先过线者不会提前买地，也不锁价。',
    },
    buy_city: {
      id: 'buy_city',
      title: '购买前先看余额',
      summary: '重点核对「操作后现金」和下一次可能支付的租金。取消城市购买会进入拍卖；也可以选择不买保留现金。',
      example: '示例（无新闻、无折扣）：现金 ￥153,000 购买 ￥20,000 的上海后，操作后现金剩余 ￥133,000。资金不足时可募集资金或放弃购买。',
    },
    build_house: {
      id: 'build_house',
      title: '建设成本与租金变化',
      summary: '先比较建房支出与升级前后租金增量，确认留足备用现金。主动远程施工会按阶梯收溢价，但有优惠时不会低于本模式底价。',
      example: '经典 G / QB 单层建房为地价 60%（上海 ￥12,000，租金 ￥6,000 → ￥12,000）；S15 单层为地价 45%（上海 ￥9,000）。',
    },
    airport_flight: {
      id: 'airport_flight',
      title: '机场增量开销',
      summary: '落到机场的通行费已经结算，现在只需决定是否支付新增机票钱。保留「不飞」选项，不计入未实现的航空分账。',
      example: '留下不飞新增支出 ￥0；选择飞行只按当前报价扣机票钱，飞抵目的机场不再重复收通行费。',
    },
    stock_holding: {
      id: 'stock_holding',
      title: '持股退出损失与分红',
      summary: '没人付租时立即卖给银行会产生退出价差；实际收益取决于租金实分、银行追加和持股成本上限。赠股退出价值为 ￥0。',
      example: '假设满额 S15 上海（活跃 100%，无其他修正，仅作算例不保证收益）：￥5,600 买入 1 股立即按 95% 卖出得 ￥5,320（亏 ￥280）；若末档收租一次获实分 ￥1,485＋银行追加 ￥742＝￥2,227 后再卖出，净赚 ￥1,947。G/QB 同条件退出 ￥7,344。',
    },
    self_rescue: {
      id: 'self_rescue',
      title: '自救：区分现金、估值与负债',
      summary: '先看当前资金缺口。抵押能拿到现金，但该城停租并产生利息；拆房或卖股会改变后续收益。自救没有独立自动清算倒计时。',
      example: '示例：一层上海标准价值 ￥32,000，抵押到手 ￥16,000，现金与负债同时增加，净资产不变；一轮后赎回需 ￥16,800。限时局中整局总时钟仍继续。',
    },
    game_over: {
      id: 'game_over',
      title: '终局与并列核对',
      summary: '限时局比较存活者扣债后净资产，同额并列共同获胜；提前只剩一人则正常提前胜出。可展开每人资产与抵押负债明细核回总额。',
      example: '结算快照已冻结，退出后重新打开或重连不会重复结算或重播本提示。',
    },
  });

  let activeTip = null;
  const dismissedKeys = new Set();

  function shouldAutoShow(topicId, dedupeKey) {
    if (!TOPICS[topicId]) return false;
    if (memoryPrefs.skipped) return false;
    if (memoryPrefs.seen[topicId]) return false;
    if (dedupeKey && dismissedKeys.has(dedupeKey)) return false;
    return true;
  }

  function showTip(topicId, options = {}) {
    const topic = TOPICS[topicId];
    if (!topic) return false;
    const force = Boolean(options.force);
    const dedupeKey = options.dedupeKey || topicId;
    if (!force && !shouldAutoShow(topicId, dedupeKey)) return false;
    if (!force && activeTip && activeTip.dedupeKey === dedupeKey) return true;
    activeTip = {
      topicId,
      dedupeKey,
      title: options.title || topic.title,
      summary: options.summary || topic.summary,
      example: options.example || topic.example,
      expanded: Boolean(options.expanded),
    };
    renderTipBar();
    // Reveal a newly opened lesson once. Broadcasts and resizes preserve reading position.
    const dock = document.getElementById('v3TipBar')?.parentElement;
    if (dock?.id === 'side') dock.scrollTop = 0;
    return true;
  }

  function dismissTip(markSeen = true) {
    if (!activeTip) return;
    dismissedKeys.add(activeTip.dedupeKey);
    if (markSeen) {
      memoryPrefs.seen[activeTip.topicId] = true;
      savePrefs();
    }
    activeTip = null;
    renderTipBar();
  }

  function skipAllTips() {
    memoryPrefs.skipped = true;
    memoryPrefs.completedLobby = true;
    savePrefs();
    activeTip = null;
    renderTipBar();
  }

  function resetTips() {
    memoryPrefs = defaultPrefs();
    dismissedKeys.clear();
    savePrefs();
    activeTip = null;
    renderTipBar();
  }

  function getPrefsSnapshot() {
    return {
      version: memoryPrefs.version,
      skipped: memoryPrefs.skipped,
      seen: { ...memoryPrefs.seen },
      completedLobby: memoryPrefs.completedLobby,
      storageAvailable,
    };
  }

  function ensureTipBar() {
    let bar = document.getElementById('v3TipBar');
    if (bar) return bar;
    bar = document.createElement('aside');
    bar.id = 'v3TipBar';
    bar.className = 'v3-tip-bar hidden';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '新手轻提示');
    return bar;
  }

  function mountTipBar(bar) {
    // Dock inside the topmost visible non-orientation dialog (between header and scrollable body)
    // so it NEVER covers buttons, footers, or the action bar on any viewport or zoom level.
    const overlays = [...document.querySelectorAll('.overlay:not(.hidden)')].filter((el) => el.id !== 'orientationGate' && el.id !== 'rulesModal');
    const topOverlay = overlays.sort((a, b) => Number(window.getComputedStyle(b).zIndex || 0) - Number(window.getComputedStyle(a).zIndex || 0))[0];
    const modal = topOverlay?.querySelector('.modal');
    if (modal) {
      const mh = modal.querySelector('.mh');
      if (mh && mh.nextSibling !== bar) {
        modal.insertBefore(bar, mh.nextSibling);
      } else if (!mh && bar.parentElement !== modal) {
        modal.prepend(bar);
      }
      bar.classList.add('in-modal');
      return;
    }
    bar.classList.remove('in-modal');
    const side = document.getElementById('side');
    if (side && document.body.classList.contains('compact-game') && !document.getElementById('view-game').classList.contains('hidden')) {
      if (bar.parentElement !== side) side.insertBefore(bar, document.getElementById('sidePlayer'));
      return;
    }
    const header = document.querySelector('header');
    if (header && header.nextSibling !== bar) {
      header.parentNode.insertBefore(bar, header.nextSibling);
    } else if (!header && bar.parentElement !== document.body) {
      document.body.prepend(bar);
    }
  }

  function syncTipMount() {
    const bar = document.getElementById('v3TipBar');
    if (!bar || !activeTip) return;
    mountTipBar(bar);
  }

  function renderTipBar() {
    const bar = ensureTipBar();
    if (!activeTip) {
      bar.classList.add('hidden');
      bar.replaceChildren();
      return;
    }
    mountTipBar(bar);
    const tip = activeTip;
    bar.classList.remove('hidden');
    bar.dataset.topicId = tip.topicId;
    bar.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'v3-tip-head';
    const title = document.createElement('strong');
    title.textContent = tip.title;
    const actions = document.createElement('div');
    actions.className = 'v3-tip-actions';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'textbtn';
    toggle.dataset.tipAction = 'toggle';
    toggle.setAttribute('aria-expanded', String(tip.expanded));
    toggle.textContent = tip.expanded ? '收起算例' : '查看算例';
    toggle.onclick = () => { if (activeTip) { activeTip.expanded = !activeTip.expanded; renderTipBar(); } };
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'textbtn';
    skip.dataset.tipAction = 'skip-all';
    skip.textContent = '跳过全部教学';
    skip.onclick = skipAllTips;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'secondary';
    close.dataset.tipAction = 'close';
    close.textContent = '知道了';
    close.onclick = () => dismissTip(true);
    actions.append(toggle, skip, close);
    head.append(title, actions);
    const body = document.createElement('p');
    body.className = 'v3-tip-text';
    body.textContent = tip.summary;
    bar.append(head, body);
    if (tip.expanded && tip.example) {
      const ex = document.createElement('p');
      ex.className = 'v3-tip-example';
      ex.textContent = tip.example;
      bar.append(ex);
    }
  }

  function buildLobbyIntroText(roomState) {
    const profiles = Array.isArray(roomState?.availableProfiles) ? roomState.availableProfiles : [];
    const allowed = profiles.length
      ? profiles.map((p) => p.label || p.profileId).join('、')
      : '普通模式、快速模式（30分钟）';
    return `本房间当前可选模式：${allowed}。未获权限的极速入口不会出现。切换模式会重置准备状态，开局后不可更换。`;
  }

  function renderGuideSectionHTML(roomState) {
    const prefs = getPrefsSnapshot();
    const stateLabel = prefs.skipped ? '已跳过（随时可恢复）' : `已阅读 ${Object.keys(prefs.seen).length}/${Object.keys(TOPICS).length} 项`;
    return `<section id="rules-anchor-onboarding" class="v3-guide-section">
      <h4>新手教学 · 可跳过 / 可重看</h4>
      <p class="hint">当前状态：${esc(stateLabel)}${prefs.storageAvailable ? '' : '（浏览器存储不可用，仅本次打开期间记住）'}。教学不会暂停倒计时，也不会替你做任何游戏操作。</p>
      <div class="v3-guide-buttons">
        ${Object.values(TOPICS).map((t) => `<button type="button" class="secondary" data-guide-topic="${esc(t.id)}">${esc(t.title)}</button>`).join('')}
        <button type="button" class="secondary" id="btnGuideReset">重置提示进度</button>
      </div>
      <p class="hint">${esc(buildLobbyIntroText(roomState))}</p>
    </section>`;
  }

  const api = {
    ONBOARDING_VERSION,
    PROFILE_META,
    profileMeta,
    modeDescription,
    rulesRates,
    modeComparisonHTML,
    routeScheduleText,
    tierLabelForRound,
    firstRoundStatus,
    phaseBannerData,
    rentStageKey,
    formatMoney,
    TOPICS,
    showTip,
    dismissTip,
    skipAllTips,
    resetTips,
    getPrefsSnapshot,
    buildLobbyIntroText,
    renderGuideSectionHTML,
    syncTipMount,
    hasActiveTip: () => Boolean(activeTip),
    getActiveTip: () => (activeTip ? { ...activeTip } : null),
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.V3Experience = api;
    root.TycoonOnboarding = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
