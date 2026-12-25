'use strict';

const { rollDice, shuffle } = require('./random');
const economy = require('./economy');
const stocks = require('./stocks');
const opportunities = require('./opportunities');
const roundFlow = require('./roundFlow');
const worldEvents = require('./worldEvents');
const { assetSummary } = require('./assets');
const travelExpense = require('./travelExpense');
const routes = require('./opportunityRoutes');
const support = require('./propertySupport');
const { attachLedgerEntry } = require('./ledgerAudit');
const routeTimes = new WeakMap();
function safeRouteChoice(state, rng) {
  if (routes.enabled(state)) routes.tryOpenRouteChoice(state, currentPlayer(state).id, rng, routeTimes.get(state));
}
function emergencyReward(state, p, sourceId, events) {
  const intent = opportunities.emergencyIntent(state, p, sourceId);
  if (!intent) return;
  economy.reward(state, p, intent.amount, intent.catalogId, events, '应急资金');
  opportunities.recordEmergency(p, intent);
}

function modern(state) { return state.ruleVersion === 2; }
function quickEnabled(state) { return modern(state) && state.gameMode === 'quick' && state.quickRevision === 'quick-mode-v1' && !!state.quick; }

const JAILS = [11, 21, 32];
const GO = 0;
const GO_BONUS = 10000;
const START_CASH = 150000;
const JAIL_FINE = 15000;
const FREEZE_FINE = 5000;
const AIRPORT_PRICE = 15000;
const MORTGAGE_INTEREST = 0.05;
const BANKRUPT_RELIEF = 15000; // 破产时发放的救济金总额（分给资产未达最高的存活玩家）
const LAP_CAP_NORMAL = 4; // 每圈限购城市数（普通玩家）
const LATE_JAIL_ROUND = 80; // 第 80 轮后 21 号监狱满 3 回合开始收出狱费
const LATE_JAIL_FEE_RATIO = 0.3; // 出狱费比例

// ---------- helpers ----------

function log(events, text, type = 'log') {
  events.push({ type, text });
}
function logMoney(state, events, text, type, specs) {
  const ev = { type, text };
  if (modern(state)) {
    const list = Array.isArray(specs) ? specs : [specs];
    for (const spec of list) if (spec) attachLedgerEntry(state, ev, spec);
  }
  events.push(ev);
}
function cityValueForState(city, state) {
  return state && modern(state) ? economy.cityTotalValue(city, state) : cityTotalValue(city);
}
function mortgageValueForState(city, state) {
  return state && modern(state) ? economy.mortgageValue(city, state) : mortgageValue(city);
}

function cityLabel(state, cityId) {
  const c = state.cities[cityId];
  return c && c.country ? c.country + '·' + cityId : cityId;
}

function currentPlayer(state) {
  return state.players[state.turnIndex];
}

function alivePlayers(state) {
  return state.players.filter((p) => p.alive);
}

function otherAlivePlayers(state, excludeId) {
  return state.players.filter((p) => p.alive && p.id !== excludeId);
}

function houseInvest(city) {
  return city.price * 0.6 * city.houseLevel;
}

function cityTotalValue(city) {
  return city.price + houseInvest(city);
}

function rentFor(city) {
  let rent = city.price * (0.3 + 0.3 * city.houseLevel);
  if (city.houseLevel >= 4 && city.price >= 15000) rent *= 1.1; // 高价城满级租金 +10%
  return Math.round(rent);
}

function totalAssetsOf(state, p) {
  if (modern(state)) return assetSummary(state, p.id).total;
  let v = p.cash;
  for (const id of p.cities) v += cityTotalValue(state.cities[id]);
  v += (p.airports || []).length * AIRPORT_PRICE;
  for (const cid of Object.keys(p.stocks || {})) v += (p.stocks[cid] || 0) * state.stocks[cid].price;
  return v;
}

// 圈结算：所有存活玩家都经过一次起点后，完成第一轮检测并重置 lapDone
function maybeCompleteLapCycle(state, events) {
  const alive = state.players.filter((p) => p.alive);
  if (alive.length < 2) return;
  if (!alive.every((p) => p.lapDone)) return;
  if (!state.firstRoundDone) {
    state.firstRoundDone = true;
    log(events, `第一轮结束：所有玩家均已从起点出发回到起点一次，开放购买房产与机场`, 'rule');
  }
  for (const p of alive) p.lapDone = false;
}

function refundFor(city) {
  return Math.round(city.price * 0.36);
}

function mortgageValue(city) {
  return Math.round(cityTotalValue(city) * 0.5);
}

function nearestPrevJail(pos) {
  let best = JAILS[0];
  let bestD = 42;
  for (const j of JAILS) {
    const d = (pos - j + 42) % 42;
    if (d > 0 && d < bestD) {
      best = j;
      bestD = d;
    }
  }
  return best;
}

// 监狱关押时长：21 号监狱 3 回合；11/32 号监狱 1 回合
function jailLimitFor(pos) {
  return pos === 21 ? 3 : 1;
}

function playerById(state, id) {
  return state.players.find((p) => p.id === id);
}

function stockPriceCap(city) {
  return Math.round((city.price / 10) * 2 * 2); // 初始股价的 2 倍
}

function bumpStock(state, cityId, delta) {
  if (modern(state)) return;
  const st = state.stocks[cityId];
  const city = state.cities[cityId];
  const cap = stockPriceCap(city);
  let next = Math.round(st.price * (1 + delta));
  if (delta > 0) next = Math.min(next, cap);
  if (next < 0) next = 0;
  st.price = next;
}

function sharesOf(state, playerId, cityId) {
  return state.stocks[cityId].holders[playerId] || 0;
}

// ---------- 回合推进 ----------

function finishGame(state, events) {
  require('./commercialCompetition').cancelAll(state,'对局结束',events);
  if (quickEnabled(state)) {
    state.quickEndIntent = 'normal';
    const tc = routeTimes.get(state);
    if (tc?.mode === 'quick' && Number.isFinite(tc.elapsedMs) && !Number.isFinite(state.quickEndAcceptedElapsedMs)) {
      state.quickEndAcceptedElapsedMs = tc.elapsedMs;
    }
    state.status = 'over'; state.phase = 'game_over'; state.pending = null;
    return;
  }
  events.push(...routes.cancelRoutes(state, null, 'normal_end').events);
  const alive = alivePlayers(state);
  if (modern(state)) stocks.settleFinalEconomy(state, 'last_survivor', events);
  state.winner = alive[0]?.id || null;
  state.status = 'over'; state.phase = 'game_over'; state.pending = null;
  state.rank = [...alive.map(p => p.id), ...state.rank.filter(id => id !== state.winner).reverse()];
  if (alive[0]) log(events, `${alive[0].name} 成为最终赢家！`, 'win');
}

function completeRoundBoundary(state, events, rng) {
  if(state.status!=='playing')return false;
  if (!modern(state) || !roundFlow.isComplete(state)) return false;
  const roundId = state.roundFlow.index;
  if (state.roundFlow.boundaryId === roundId) return false;
  state.roundFlow.boundaryId = roundId;
  require('./commercialCompetition').expireAtBoundary(state,roundId,events);
  require('./commercialCompetition').commitClose(state,require('./commercialCompetition').planClose(state,roundId,rng),events);
  stocks.updateOperatingQuotes(state, roundId, events);
  const wasWaiting = state.world.status === 'waiting';
  worldEvents.advanceWorld(state, rng, events);
  state.world.constructionUsedIds = [];
  let stage = 0;
  if (!(routes.enabled(state) && state.gameMode === 'quick')) {
    if (wasWaiting && state.world.status === 'running') stage = 2;
    else if (state.world.roundsCompleted >= 6 && (state.opportunityStage?.ordinal || 0) < 3) stage = 3;
  }
  roundFlow.startRound(state);
  require('./commercialCompetition').publishAtRoundStart(state,state.roundFlow.index,events);
  if (stage) {
    opportunities.beginOpportunityStage(state, stage, { kind: 'prepare_turn' }, rng);
    return true;
  }
  return false;
}

function resolveChoices(state, events, rng, cause) {
  const stage = state.opportunityStage;
  if (stage && !stage.resolved && alivePlayers(state).length <= 1) { finishGame(state, events); return; }
  const continuation = opportunities.resolveOpportunityStage(state, stage?.stageId, cause, events);
  if (!continuation) return;
  for (const id of stage.participantIds) {
    const p = playerById(state, id);
    const chosen = p.opportunities.selectedIds.at(-1);
    if (chosen === 'H12') {
      if (routes.enabled(state)) emergencyReward(state, p, stage.stageId, events);
      else economy.reward(state, p, require('./managementRules').emergencyAmount(p), chosen, events, '应急资金');
    }
  }
  routes.markInitialResolved(state, stage.ordinal);
  if (continuation.kind === 'waiting_roll') {
    state.phase = 'waiting_roll'; state.pending = null;
    safeQuickInitial(state, rng); safeRouteChoice(state, rng);
  } else if (continuation.kind === 'prepare_turn' || continuation.kind === 'start') prepareTurn(state, events, rng);
}

function safeQuickInitial(state, rng) {
  if (!quickEnabled(state) || state.status === 'over' || state.phase !== 'waiting_roll' || state.pending || state.routeFlow.activeChoice || state.routeFlow.rollStartedTurnId === state.turnId || (state.opportunityStage && !state.opportunityStage.resolved)) return false;
  if (state.routeFlow.initialDueOrdinal <= state.routeFlow.initialCompletedOrdinal) return false;
  opportunities.beginOpportunityStage(state, state.routeFlow.initialCompletedOrdinal + 1, {kind:'waiting_roll'}, rng);
  return true;
}

function chargeEndExpense(state, events, continuation) {
  const p = currentPlayer(state);
  const receipt = travelExpense.settle(state, p.id, events);
  if (receipt && p.cash < 0) {
    startSelfRescue(state, p, -p.cash, events, '远航开支', {amount:receipt.amount});
    state.pending.resume = { kind: 'travel_expense', continuation };
    return true;
  }
  return false;
}

function advanceTurn(state, events, rng) {
  if (chargeEndExpense(state, events, 'normal_end')) return;
  support.finish(state,currentPlayer(state));
  if (modern(state)) {
    roundFlow.completeTurn(state, currentPlayer(state).id, state.turnId);
    stocks.closeStockWindow(state);
  }
  if (state.turnIndex === 0) state.rounds++;
  for (const p of state.players) {
    if (!p.alive) continue;
    p.transferDone = false; // 每回合重置：股票转让每回合至多一笔
  }
  const alive = alivePlayers(state);
  if (alive.length <= 1) {
    finishGame(state, events);
    return;
  }
  do {
    state.turnIndex = (state.turnIndex + 1) % state.players.length;
  } while (!state.players[state.turnIndex].alive);
  // 一轮（所有存活玩家各行动一次）完成时：清算抵押利息一次
  if (state.turnIndex === 0) {
    for (const pp of state.players) {
      if (!pp.alive) continue;
      for (const cityId of pp.cities) {
        const cc = state.cities[cityId];
        if (cc.mortgaged) {
          cc.mortgageInterest = (cc.mortgageInterest || 0) + Math.round(mortgageValueForState(cc, state) * MORTGAGE_INTEREST);
        }
      }
    }
  }
  if (modern(state)) state.turnId++;
  if (completeRoundBoundary(state, events, rng)) return;
  prepareTurn(state, events, rng);
}

function completeSkippedJail(state, events, rng) {
  if (chargeEndExpense(state, events, 'skipped_jail')) return false;
  if (modern(state)) roundFlow.completeTurn(state, currentPlayer(state).id, state.turnId);
  do {
    state.turnIndex = (state.turnIndex + 1) % state.players.length;
  } while (!state.players[state.turnIndex].alive);
  if (modern(state)) state.turnId++;
  return !completeRoundBoundary(state, events, rng);
}

function prepareTurn(state, events, rng) {
  if (routes.enabled(state) && state.gameMode === 'quick' && state.routeFlow.initialDueOrdinal > state.routeFlow.initialCompletedOrdinal) {
    opportunities.beginOpportunityStage(state, state.routeFlow.initialCompletedOrdinal + 1, {kind:'prepare_turn'}, rng);
    return;
  }
  let p = currentPlayer(state);
  require('./operatingOrders').settleAtTurnStart(state,p,events);
  // 11/32 号监狱：关押 1 回合——该玩家的下一回合直接跳过（不做任何行动）；
  // 循环处理连续多名待跳过的玩家（如多人先后入 1 回合监狱）
  let skipGuard = 0;
  while (p.jailed && jailLimitFor(p.position) === 1 && p.jailTurns < 1 && skipGuard++ < state.players.length) {
    p.jailTurns = 1;
    log(events, `${p.name} 被关押 1 回合，本回合跳过`, 'jail');
    if (!completeSkippedJail(state, events, rng)) return;
    p = currentPlayer(state);
    require('./operatingOrders').settleAtTurnStart(state,p,events);
  }
  log(events, `轮到 ${p.name}`);
  if (p.frozen) {
    state.phase = 'frozen_turn';
    state.pending = { playerId: p.id, kind: 'frozen' };
  } else if (p.jailed) {
    if (jailLimitFor(p.position) === 1) {
      // 11/32 号监狱：关押 1 回合到期，自动释放（无需缴费）
      p.jailed = false;
      p.jailTurns = 0;
      log(events, `${p.name} 关押期满，自动释放`, 'jail');
      state.phase = 'waiting_roll';
      state.pending = null;
    } else if (p.jailTurns >= 3) {
      // 21 号监狱：关满 3 回合后自动释放；第 80 轮后需缴纳 30% 出狱费
      p.jailed = false;
      p.jailTurns = 0;
      if (state.rounds > LATE_JAIL_ROUND) {
        const fee = Math.round(JAIL_FINE * LATE_JAIL_FEE_RATIO);
        p.cash -= fee;
        logMoney(state, events, `${p.name} 关押满 3 回合，缴纳 30% 出狱费 ${fee} 出狱（80 轮后）`, 'jail', { type: 'jail_fine', from: p.id, to: 'bank', amount: fee, assetId: 'jail' });
        if (p.cash < 0) startSelfRescue(state, p, -p.cash, events, `出狱费`, {amount:fee});
        else { state.phase = 'waiting_roll'; state.pending = null; }
      } else {
        log(events, `${p.name} 关押满 3 回合，自动释放`, 'jail');
        state.phase = 'waiting_roll';
        state.pending = null;
      }
    } else {
      state.phase = 'jail_turn';
      state.pending = { playerId: p.id, kind: 'jail' };
    }
  } else {
    state.phase = 'waiting_roll';
    state.pending = null; // 新回合开始必须清空上一阶段残留
  }
  safeRouteChoice(state, rng);
}

// ---------- 起点结算 ----------

function settleGo(state, player, events) {
  player.cash += GO_BONUS;
  player.lapBuys = 0; // 回到起点重置本圈购买次数
  player.lapDone = true; // 本圈已过起点
  maybeCompleteLapCycle(state, events);
  logMoney(state, events, `${player.name} 跨过/停在起点，获得 ${GO_BONUS}`, 'log', { type: 'go_bonus', from: 'bank', to: player.id, amount: GO_BONUS, assetId: 'GO' });
  if (modern(state)) {
    opportunities.refresh(player);
    routes.markLapProgress(state, player.id);
    for (const id of player.cities) stocks.settleCityDividend(state, id, 'go', state.gameId + ':go:' + state.turnId + ':' + id, events);
    require('./activeInvestment').expireAtGo(state,player);
    economy.goRewards(state, player, events);
    require('./businessMissions').onGo(state,player,events);
    return;
  }
  // 名下城市股息
  for (const cityId of player.cities) {
    const c = state.cities[cityId];
    if (c.mortgaged) continue;
    const total = Math.round(cityTotalValue(c) * 0.1);
    const holders = Object.entries(state.stocks[cityId].holders).filter(([, n]) => n > 0);
    let distributed = 0;
    for (const [pid, n] of holders) {
      const amt = Math.round((total * n) / 20); // 每城 20 股
      if (amt > 0) {
        playerById(state, pid).cash += amt;
        distributed += amt;
        log(events, `${playerById(state, pid).name} 获得 ${cityLabel(state, cityId)} 股息 ${amt}`, 'dividend');
      }
    }
    const remainder = total - distributed;
    if (remainder > 0) log(events, `${cityLabel(state, cityId)} 股息零头/无主部分 ${remainder} 归银行`, 'dividend');
  }
}

function openStockWindow(state, player, events, after) {
  if (modern(state)) stocks.openStockWindow(state, player.id);
  state.phase = 'stock';
  state.pending = { playerId: player.id, kind: 'go_stock', after };
  log(events, `${player.name} 可在起点进行一次股票交易`, 'stock');
}

// ---------- 落点结算 ----------

function resolveLanding(state, sqId, events, rng) {
  const p = currentPlayer(state);
  const sq = state.board[sqId];
  switch (sq.type) {
    case 'city':
      return resolveCity(state, p, sq, events, rng);
    case 'chance':
      return resolveChance(state, p, events, rng);
    case 'airport':
      return resolveAirport(state, p, sq, events, rng);
    case 'pole':
      p.frozen = true;
      log(events, `${p.name} 落到${sq.name === '北极' ? '北极' : '南极'}，被冰冻一回合`, 'frozen');
      endTurn(state, events, rng);
      return;
    case 'jail':
      p.jailed = true;
      p.jailTurns = 0;
      log(events, `${p.name} 被关押在 ${sq.id} 号监狱（${jailLimitFor(sq.id)} 回合）`, 'jail');
      // 入狱当回合直接结束回合（11/21/32 号一致），关押回合自下一回合起算
      endTurn(state, events, rng);
      return;
    case 'rest':
    case 'start':
    default:
      endTurn(state, events, rng);
      return;
  }
}

function resolveCity(state, player, sq, events, rng) {
  const city = state.cities[sq.cityId];
  if (!city.ownerId) {
    if (!state.firstRoundDone) {
      // 第一轮（每个玩家从起点出发回到起点一次）不能购买房产
      log(events, `${player.name} 第一轮不能购买房产，${cityLabel(state, sq.cityId)} 保持无主`, 'buy');
      endTurn(state, events, rng);
      return;
    }
    state.phase = 'buy';
    support.offer(state,player,city);
    state.pending = { playerId: player.id, cityId: sq.cityId, context: null };
    log(events, `${player.name} 经过无主的 ${cityLabel(state, sq.cityId)}（${city.price}），可选择购买`, 'buy');
    return;
  }
  if (city.ownerId === player.id) {
    if (city.mortgaged) {
      log(events, `${player.name} 经过自己的城市 ${cityLabel(state, sq.cityId)}（抵押中，不能建/拆房）`);
      endTurn(state, events, rng);
      return;
    }
    city.buildReady = true;
    const cost = Math.round(city.price * 0.6);
    const canBuild = modern(state) ? economy.quoteBuild(state, {playerId:player.id, cityId:sq.cityId}).ok : city.houseLevel < 4 && player.cash >= cost;
    const canDemolish = city.houseLevel > 0;
    if (!canBuild && !canDemolish) {
      log(events, `${player.name} 经过自己的城市 ${cityLabel(state, sq.cityId)}`);
      endTurn(state, events, rng);
      return;
    }
    city.buildReady = true; // 到达自己的城市，恢复建房资格
    state.phase = 'build_decide';
    state.pending = { playerId: player.id, cityId: sq.cityId, kind: 'build' };
    log(events, `${player.name} 经过自己的城市 ${cityLabel(state, sq.cityId)}，可选择建房或拆房`, 'house');
    return;
  }
  if (city.mortgaged) {
    log(events, `${cityLabel(state, sq.cityId)} 处于抵押状态，不收租`);
    endTurn(state, events, rng);
    return;
  }
  if (modern(state)) {
    const tc = routeTimes.get(state);
    const elapsedMs = tc?.mode === 'quick' && Number.isFinite(tc.elapsedMs) ? tc.elapsedMs : null;
    const q = economy.quoteRent(state, {playerId:player.id, cityId:sq.cityId, elapsedMs});
    economy.applySettlement(state, q, events);
    stocks.refreshPrice(state, sq.cityId, '待分红增加');
    if (player.cash < 0) startSelfRescue(state, player, -player.cash, events, '支付租金', {cityId:sq.cityId,recipientId:city.ownerId,amount:q.finalAmount});
    else endTurn(state, events, rng);
    return;
  }
  const rent = rentFor(city);
  const owner = playerById(state, city.ownerId);
  const owned = sharesOf(state, player.id, sq.cityId);
  const ratio = owned / 20; // 每城 20 股
  let dr = 0;
  if (ratio >= 0.6) dr = 0.5;
  else if (ratio >= 0.4) dr = 0.3;
  else if (ratio >= 0.2) dr = 0.1;
  const discount = Math.round(rent * dr); // 减免上限 50%
  const pay = rent - discount;
  player.cash -= pay;
  owner.cash += rent; // 银行补足抵扣部分
  log(events, `${player.name} 向 ${owner.name} 支付 ${cityLabel(state, sq.cityId)} 租金 ${rent}（持股抵扣 ${discount}）`, 'rent');
  if (player.cash < 0) {
    startSelfRescue(state, player, -player.cash, events, `支付租金`, {cityId:sq.cityId,recipientId:owner.id,amount:pay});
  } else {
    endTurn(state, events, rng);
  }
}

function resolveChance(state, player, events, rng) {
  if (!state.chanceDeck.length) state.chanceDeck = require('./board').buildChanceDeck();
  const card = state.chanceDeck.shift();
  state.chanceDeck.push(card);
  state.chanceDeck = shuffle(state.chanceDeck, rng);
  let guard = 0;
  while (state.chanceDeck.length > 1 && state.chanceDeck[0].name === card.name && guard++ < 20) {
    state.chanceDeck = shuffle(state.chanceDeck, rng);
  }
  const amtText = card.type === 'reward' ? `（+${card.amount}）` : card.type === 'fine' ? `（-${card.amount}）` : '';
  log(events, `${player.name} 抽到机会卡「${card.name}」${amtText}`, 'chance');
  if (card.type === 'reward') {
    player.cash += card.amount;
    logMoney(state, events, `${player.name} 获得 ${card.amount}`, 'log', { type: 'chance_reward', from: 'bank', to: player.id, amount: card.amount, assetId: card.name });
    endTurn(state, events, rng);
  } else if (card.type === 'fine') {
    player.cash -= card.amount;
    logMoney(state, events, `${player.name} 支付罚款 ${card.amount}`, 'log', { type: 'chance_fine', from: player.id, to: 'bank', amount: card.amount, assetId: card.name });
    if (player.cash < 0) startSelfRescue(state, player, -player.cash, events, `机会卡罚款`, {amount:card.amount,cardName:card.name});
    else endTurn(state, events, rng);
  } else if (card.type === 'move') {
    if (modern(state)) state.movement = {source:'chance', playerId:player.id};
    let target;
    if (card.toStart) {
      target = GO;
      player.position = GO;
      settleGo(state, player, events);
      openStockWindow(state, player, events, 'end');
      return;
    }
    target = (player.position + card.delta + 42) % 42;
    const crossed = card.delta > 0 && target < player.position;
    player.position = target;
    if (crossed || card.delta < 0 && player.position > target) {
      // 后退也可能跨过起点：后退从 1→40 会跨过 0
      if (crossed || (card.delta < 0 && target > player.position - card.delta)) {
        settleGo(state, player, events);
        openStockWindow(state, player, events, 'land');
        return;
      }
    }
    finishLanding(state, player, events, rng);
  } else if (card.type === 'jail') {
    player.jailed = true;
    player.jailTurns = 0;
    player.position = nearestPrevJail(player.position);
    log(events, `${player.name} 直接入狱（${player.position} 号，${jailLimitFor(player.position)} 回合）`, 'jail');
    if (jailLimitFor(player.position) === 1) {
      endTurn(state, events, rng);
    } else {
      state.phase = 'jail_turn';
      state.pending = { playerId: player.id, kind: 'jail' };
    }
  }
}

function finishLanding(state, player, events, rng) {
  const sq = state.board[player.position];
  if (sq.type === 'chance') {
    log(events, `${player.name} 停在机会卡格（位移后不抽卡）`);
    endTurn(state, events, rng);
    return;
  }
  resolveLanding(state, player.position, events, rng);
}

function resolveAirport(state, player, sq, events, rng) {
  if (modern(state) && state.movement?.source === 'dice' && state.movement.playerId === player.id && state.movement.target === sq.id && !state.movement.rewardProcessed) {
    economy.airportReward(state, player, sq.airportId, events);
    state.movement.rewardProcessed = true;
  }
  const airport = state.airports[sq.airportId];
  if (!airport.ownerId) {
    if (!state.firstRoundDone) {
      // 第一轮（每个玩家从起点出发回到起点一次）不能购买机场
      log(events, `${player.name} 第一轮不能购买机场，「${sq.airportId}」保持无主`, 'buy_airport');
      endTurn(state, events, rng);
      return;
    }
    state.phase = 'buy_airport';
    state.pending = { playerId: player.id, airportId: sq.airportId, context: null };
    log(events, `${player.name} 经过无主机场「${sq.airportId}」，可选择购买（${AIRPORT_PRICE}）`, 'buy_airport');
    return;
  }
  if (airport.ownerId === player.id) {
    state.phase = 'flight';
    state.pending = { playerId: player.id, kind: 'flight', fromAirportId: sq.airportId, free: true, airportFeePaid: {playerId:player.id,airportId:sq.airportId,ownerId:player.id,amount:0}, context: null };
    log(events, `${player.name} 停在自己的机场，可免费飞行`, 'airport');
    return;
  }
  const owner = playerById(state, airport.ownerId);
  const fee = 3000 * owner.airports.length;
  player.cash -= fee;
  owner.cash += fee;
  logMoney(state, events, `${player.name} 向 ${owner.name} 支付机场费 ${fee}`, 'airport', { type: 'airport_fee', from: player.id, to: owner.id, amount: fee, assetId: sq.airportId });
  if (player.cash < 0) {
    startSelfRescue(state, player, -player.cash, events, `机场费`, {airportId:sq.airportId,recipientId:owner.id,amount:fee});
    return;
  }
  state.phase = 'flight';
  state.pending = { playerId: player.id, kind: 'flight', fromAirportId: sq.airportId, free: false, airportFeePaid: {playerId:player.id,airportId:sq.airportId,ownerId:owner.id,amount:fee}, context: null };
  log(events, `${player.name} 可选择支付机票费飞行`, 'airport');
}

// ---------- 自救 ----------

function startSelfRescue(state, player, due, events, reason, payment = null) {
  state.phase = 'self_rescue';
  state.pending = { playerId: player.id, kind: 'self_rescue', due, reason, ...(payment?{payment}:{}) };
  log(events, `${player.name} 资金不足（欠 ${due}，${reason}），可抵押/出售/拆房自救`, 'rescue');
}

function finishSelfRescue(state, events, rng) {
  const pend = state.pending;
  const p = playerById(state, pend.playerId);
  if (p.cash >= 0) {
    log(events, `${p.name} 完成自救，正常结算`);
    // 付款完成先发放有效促销奖励，再推进可能使活动到期的完整轮。
    require('./activeManagement').resolveReceipts(state,events);
    state.pending = null;
    if (pend.resume?.kind === 'travel_expense') {
      if (pend.resume.continuation === 'skipped_jail') {
        if (completeSkippedJail(state, events, rng)) prepareTurn(state, events, rng);
      } else advanceTurn(state, events, rng);
    }
    else if (pend.resume) resolveLanding(state, p.position, events, rng);
    else endTurn(state, events, rng);
  } else {
    bankrupt(state, p, events, rng);
  }
}

// ---------- 破产 ----------

function bankrupt(state, player, events, rng) {
  require('./businessMissions').clear(state,player);
  player.alive = false;
  if (!state.rank.includes(player.id)) state.rank.push(player.id);
  log(events, `${player.name} 破产出局`, 'bankrupt');
  // 救济金：仅破产时发放，总额 15000，分给资产未达到最高的存活玩家（当时资产最高者不发放）
  const survivors = state.players.filter((o) => o.alive && o.id !== player.id);
  if (survivors.length > 1) {
    const withAssets = survivors.map((o) => ({ p: o, v: totalAssetsOf(state, o) }));
    const maxV = Math.max(...withAssets.map((a) => a.v));
    const eligible = withAssets.filter((a) => a.v < maxV);
    if (eligible.length) {
      const per = Math.floor(BANKRUPT_RELIEF / eligible.length);
      let distributed = 0;
      const reliefSpecs = [];
      for (const a of eligible) { a.p.cash += per; distributed += per; reliefSpecs.push({ type: 'bankrupt_relief', from: 'bank', to: a.p.id, amount: per, assetId: player.id }); }
      const remainder = BANKRUPT_RELIEF - distributed;
      logMoney(state, events, `${player.name} 破产，救济金 ${BANKRUPT_RELIEF} 分给落后玩家${remainder > 0 ? `（零头 ${remainder} 归银行）` : ''}`, 'bankrupt', reliefSpecs);
    }
  }
  // 未赎回抵押城市归银行
  const toAuction = [];
  for (const cityId of player.cities) {
    const c = state.cities[cityId];
    if (c.mortgaged) {
      if (modern(state)) stocks.clearCityToBank(state, {cityId}, events);
      c.ownerId = null;
      c.mortgaged = false;
      c.houseLevel = 0;
      c.mortgageInterest = 0;
      log(events, `抵押城市 ${cityLabel(state, cityId)} 归银行（债务豁免）`);
    } else {
      toAuction.push(cityId);
      if (modern(state)) state.stocks[cityId].clearing = true;
    }
  }
  for (const airportId of player.airports) {state.airports[airportId].ownerId = null;if(require('./managementEconomyRules').enabled(state))state.airports[airportId].ownershipEpoch++;}
  player.airports = [];
  for (const cityId of Object.keys(player.stocks)) {
    state.stocks[cityId].holders[player.id] = 0;
  }
  player.stocks = {};
  require('./activeInvestment').expireAtGo(state,player);
  const surrenderedCash = player.cash > 0 ? player.cash : 0;
  const waivedDebt = player.cash < 0 ? -player.cash : 0;
  const clearSpecs = [];
  if (surrenderedCash > 0) clearSpecs.push({ type: 'bankrupt_cash_clear', from: player.id, to: 'bank', amount: surrenderedCash, assetId: player.id });
  if (waivedDebt > 0) clearSpecs.push({ type: 'debt_waiver', isCash: false, from: 'debt_waiver', to: player.id, amount: waivedDebt, assetId: player.id });
  logMoney(state, events, `${player.name} 的机场归还银行、股票作废、剩余现金归银行${waivedDebt > 0 ? `（免除负现金债务 ${waivedDebt}，非现金发放）` : ''}`, 'log', clearSpecs);
  player.cash = 0;
  player.cities = [];
  player.mortgageInterest = 0;
  // 其余城市进入拍卖（按格编号从小到大）
  if (quickEnabled(state) && survivors.length <= 1) {
    finishGame(state, events);
    return;
  }
  if (toAuction.length) {
    toAuction.sort((a, b) => state.board.findIndex((s) => s.cityId === a) - state.board.findIndex((s) => s.cityId === b));
    startAuction(state, toAuction[0], null, events, rng, { queue: toAuction.slice(1), bankrupted: true });
    return;
  }
  afterBankrupt(state, events, rng);
}

function surrenderLiquidation(state, player, events, rng) {
  require('./businessMissions').clear(state,player);
  player.alive = false;
  if (!state.rank.includes(player.id)) state.rank.push(player.id);
  log(events, `${player.name} 认输，资产直接归银行`, 'bankrupt');
  for (const cityId of player.cities) {
    const c = state.cities[cityId];
    if (modern(state)) stocks.clearCityToBank(state, {cityId}, events);
    c.ownerId = null;
    c.mortgaged = false;
    c.houseLevel = 0;
    c.mortgageInterest = 0;
    log(events, `城市 ${cityLabel(state, cityId)} 归银行（房屋拆除）`);
  }
  player.cities = [];
  for (const airportId of player.airports) {state.airports[airportId].ownerId = null;if(require('./managementEconomyRules').enabled(state))state.airports[airportId].ownershipEpoch++;}
  player.airports = [];
  for (const cityId of Object.keys(player.stocks)) state.stocks[cityId].holders[player.id] = 0;
  require('./activeInvestment').expireAtGo(state,player);
  const surrenderCash = player.cash > 0 ? player.cash : 0;
  const surrenderWaived = player.cash < 0 ? -player.cash : 0;
  if (surrenderCash > 0 || surrenderWaived > 0) {
    const specs = [];
    if (surrenderCash > 0) specs.push({ type: 'surrender_cash_clear', from: player.id, to: 'bank', amount: surrenderCash, assetId: player.id });
    if (surrenderWaived > 0) specs.push({ type: 'debt_waiver', isCash: false, from: 'debt_waiver', to: player.id, amount: surrenderWaived, assetId: player.id });
    logMoney(state, events, `${player.name} 认输，剩余现金 ${surrenderCash} 归银行${surrenderWaived > 0 ? `（免除负现金债务 ${surrenderWaived}，非现金发放）` : ''}`, 'log', specs);
  }
  player.stocks = {};
  player.cash = 0;
  player.mortgageInterest = 0;
  afterBankrupt(state, events, rng);
}

function afterBankrupt(state, events, rng) {
  const alive = alivePlayers(state);
  if (alive.length <= 1) {
    finishGame(state, events);
    return;
  }
  // 若当前回合玩家破产，推进回合
  if (!state.players[state.turnIndex].alive) {
    advanceTurn(state, events, rng);
  } else {
    state.phase = 'waiting_roll';
    state.pending = null;
  }
}

// ---------- 拍卖 ----------

function startAuction(state, cityId, sellerId, events, rng, extra) {
  const participants = otherAlivePlayers(state, sellerId == null ? null : sellerId).map((p) => p.id);
  // 破产场景卖家为 null → 所有其他玩家参与
  if (sellerId == null) {
    const all = state.players.filter((p) => p.alive);
    const sellerIdx = state.pending && state.pending.playerId ? state.pending.playerId : null;
    const rest = all.filter((p) => p.id !== sellerIdx).map((p) => p.id);
    // 破产场景：全部其他玩家
    state.pending = { type: 'auction', cityId, sellerId: null, order: rest, index: 0, currentBid: 0, currentBidder: null, roundBidMade: false, ...extra, isBankruptcyAuction: !!(extra && extra.bankrupted) };
  } else {
    state.pending = { type: 'auction', cityId, sellerId, order: participants, index: 0, currentBid: 0, currentBidder: null, roundBidMade: false, ...extra };
  }
  // 掷骰定出价顺序（点数高者先）
  const rolls = {};
  for (const pid of state.pending.order) rolls[pid] = rollDice(state, rng);
  state.pending.order.sort((a, b) => rolls[b] - rolls[a]);
  state.phase = 'auction';
  log(events, `${cityLabel(state, cityId)} 进入拍卖，起拍价 ${Math.round(cityValueForState(state.cities[cityId], state) * 0.75)}`, 'auction');
  advanceAuction(state, events, rng);
}

function advanceAuction(state, events, rng) {
  const pend = state.pending;
  if (!pend) return;
  const city = state.cities[pend.cityId];
  const startPrice = Math.round(cityValueForState(city, state) * 0.75);
  if (pend.index >= pend.order.length) {
    // 一轮结束
    if (pend.roundBidMade) {
      pend.index = 0;
      pend.roundBidMade = false;
      state.phase = 'auction_bid';
      pend.awaiting = pend.order[0];
      log(events, `${pend.currentBidder} 当前最高出价 ${pend.currentBid}`);
      return;
    }
    // 无人出价 → 流拍
    auctionFail(state, events, rng);
    return;
  }
  const bidderId = pend.order[pend.index];
  state.phase = 'auction_bid';
  state.pending.awaiting = bidderId;
  const min = pend.currentBid ? pend.currentBid + 1000 : startPrice;
  log(events, `等待 ${playerById(state, bidderId).name} 出价（至少 ${min}）`, 'auction');
}

function auctionFail(state, events, rng) {
  const pend = state.pending;
  const city = state.cities[pend.cityId];
  const seller = pend.sellerId ? playerById(state, pend.sellerId) : null;
  if (modern(state)) stocks.clearCityToBank(state, {cityId:pend.cityId}, events);
  if (pend.isBankruptcyAuction || (!seller && !pend.context)) {
    city.ownerId = null;
    city.houseLevel = 0;
    log(events, `${cityLabel(state, pend.cityId)} 流拍，归银行`, 'auction');
  } else if (seller && pend.context && pend.context.type === 'self_rescue') {
    city.ownerId = null;
    city.houseLevel = 0;
    const pay = Math.round(cityValueForState(city, state) * 0.5);
    seller.cash += pay;
    logMoney(state, events, `${cityLabel(state, pend.cityId)} 流拍，银行向 ${seller.name} 支付 ${pay}`, 'auction', { type: 'auction_fail_buyout', from: 'bank', to: seller.id, amount: pay, assetId: pend.cityId });
  } else if (seller) {
    city.ownerId = null;
    city.houseLevel = 0;
    const pay = Math.round(cityValueForState(city, state) * 0.5);
    seller.cash += pay;
    logMoney(state, events, `${cityLabel(state, pend.cityId)} 流拍，银行向卖家支付 ${pay}`, 'auction', { type: 'auction_fail_buyout', from: 'bank', to: seller.id, amount: pay, assetId: pend.cityId });
  } else {
    city.ownerId = null;
    log(events, `${cityLabel(state, pend.cityId)} 流拍，保持无主`, 'auction');
  }
  finishAuction(state, events, null, rng);
}

function auctionWin(state, events, rng) {
  const pend = state.pending;
  const city = state.cities[pend.cityId];
  const winner = playerById(state, pend.currentBidder);
  if (modern(state) && (!winner?.alive || winner.cash < pend.currentBid || winner.lapBuys >= LAP_CAP_NORMAL)) throw new Error('成交条件已失效');
  if (modern(state)) stocks.transferCity(state, {cityId:pend.cityId, newOwnerId:winner.id}, events);
  winner.cash -= pend.currentBid;
  if (winner.cash < 0) {
    // 出价以当前现金为准，理论不会发生
    startSelfRescue(state, winner, -winner.cash, events, `拍卖付款`, {cityId:pend.cityId,amount:pend.currentBid});
    return;
  }
  city.ownerId = winner.id;
  if (!winner.cities.includes(pend.cityId)) winner.cities.push(pend.cityId);
  city.buildReady = false; // 获得后需再次到达才能建房
  bumpStock(state, pend.cityId, 0.1);
  winner.lapBuys = (winner.lapBuys || 0) + 1; // 拍卖所得计入每圈 4 座上限制
  const auctionTo = pend.sellerId || 'bank';
  if (pend.sellerId) playerById(state, pend.sellerId).cash += pend.currentBid;
  logMoney(state, events, `${winner.name} 以 ${pend.currentBid} 获得 ${cityLabel(state, pend.cityId)}（含房产，本圈第 ${winner.lapBuys} 座）`, 'auction', { type: 'auction_win', from: winner.id, to: auctionTo, amount: pend.currentBid, assetId: pend.cityId });
  // 出价归属
  finishAuction(state, events, winner, rng);
}

function finishAuction(state, events, winner, rng) {
  const pend = state.pending;
  const ctx = pend.context;
  if (pend.queue && pend.queue.length) {
    const next = pend.queue.shift();
    startAuction(state, next, null, events, rng, { queue: pend.queue, bankrupted: true });
    return;
  }
  if (ctx && ctx.type === 'self_rescue') {
    state.phase = 'self_rescue';
    state.pending = { playerId: ctx.playerId, kind: 'self_rescue', due: ctx.due, reason: ctx.reason, resume: ctx.resume, ...(ctx.payment?{payment:ctx.payment}:{}) };
    if (playerById(state, ctx.playerId).cash >= 0) finishSelfRescue(state, events, rng);
    return;
  }
  if (pend.isBankruptcyAuction) {
    afterBankrupt(state, events, rng);
    return;
  }
  // 拍卖/交易结束：本回合行动结束，不再额外行动
  endTurn(state, events, rng);
}

// ---------- 直接出售 ----------

function startDirectSale(state, cityId, sellerId, events, rng, context) {
  const city = state.cities[cityId];
  const rofr = context && context.type === 'rent' ? city.ownerId : null;
  let buyers = otherAlivePlayers(state, sellerId).map((p) => p.id);
  if (rofr && buyers.includes(rofr)) buyers = [rofr, ...buyers.filter((id) => id !== rofr)];
  state.pending = { type: 'direct_sale', cityId, sellerId, buyers, buyerIndex: 0, context };
  state.phase = 'direct_sale';
  log(events, `${cityLabel(state, cityId)} 开始直接出售（总价值 ${cityValueForState(city, state)}，卖家得 80%）`, 'sale');
  advanceDirectSale(state, events, rng);
}

function advanceDirectSale(state, events, rng) {
  const pend = state.pending;
  if (pend.buyerIndex >= pend.buyers.length) {
    log(events, `直接出售无人购买，失败`, 'sale');
    const ctx = pend.context;
    if (ctx && ctx.type === 'self_rescue') {
      state.phase = 'self_rescue';
      state.pending = { playerId: ctx.playerId, kind: 'self_rescue', due: ctx.due, reason: ctx.reason, resume: ctx.resume, ...(ctx.payment?{payment:ctx.payment}:{}) };
      if (playerById(state, ctx.playerId).cash >= 0) finishSelfRescue(state, events, rng);
      return;
    }
    endTurn(state, events, rng);
    return;
  }
  const bidderId = pend.buyers[pend.buyerIndex];
  state.phase = 'direct_sale_ask';
  state.pending.awaiting = bidderId;
  log(events, `等待 ${playerById(state, bidderId).name} 决定是否购买 ${cityLabel(state, pend.cityId)}（${cityValueForState(state.cities[pend.cityId], state)}）`, 'sale');
}

// ---------- 动作分发 ----------

function applyCore(state, action, rng, context = {}) {
  const events = [];
  const p = currentPlayer(state);
  if(require('./stockInvestment').enabled(state)&&action.type.startsWith('stock_offer_')){require('./stockOffers').apply(state,context.actorId,action,context.stockTime,events);return {state,events};}
  if (state.phase === 'opportunity_choose' && !['opportunity_choose','opportunity_reroll','opportunity_expire'].includes(action.type)) return {state,events,rejected:true};
  if (state.phase === 'route_choose' && !['route_confirm','route_skip','route_expire'].includes(action.type)) return {state,events,rejected:true};
  if (['route_confirm','route_skip','route_expire'].includes(action.type) && (state.phase !== 'route_choose' || !routes.enabled(state))) return {state,events,rejected:true};
  let routeResult;
  switch (action.type) {
    case 'support_buy': {
      const batch=support.budgetEnabled(state),q=batch?support.quoteSelection(state,p.id,action.cityIds??(typeof action.cityId==='string'?[action.cityId]:undefined)):support.quote(state,p.id,action.cityId);
      if(!q.ok||q.quoteVersion!==action.quoteVersion)return {state,events,rejected:true};
      const ids=batch?q.cityIds:[action.cityId];
      p.cash-=q.finalAmount;
      for(const cityId of ids){
        stocks.transferCity(state,{cityId,newOwnerId:p.id},events);
        state.cities[cityId].buildReady=false;
        log(events,p.name+' 使用置业扶持，原价购买 '+cityLabel(state,cityId),'buy');
      }
      logMoney(state,events,p.name+' 置业扶持付款 '+q.finalAmount,'buy',{type:'support_buy',from:p.id,to:'bank',amount:q.finalAmount,assetId:ids.join(',')});
      p.lapBuys+=ids.length;p.propertySupport.used=true;
      break;
    }
    case 'route_confirm':
    case 'route_skip':
    case 'route_expire': {
      const resolved = routes.resolveRouteChoice(state, action, context);
      events.push(...resolved.events); routeResult = resolved.result;
      if (resolved.rewardIntent) emergencyReward(state, p, resolved.rewardIntent.sourceId, events);
      break;
    }
    case 'opportunity_choose': {
      const actor = playerById(state, context.actorId);
      if (!modern(state) || state.phase !== 'opportunity_choose' || !actor?.alive) return {state,events,rejected:true};
      opportunities.submit(state, actor.id, action);
      resolveChoices(state, events, rng, 'all');
      break;
    }
    case 'opportunity_reroll': {
      const actor = playerById(state, context.actorId);
      if (!modern(state) || state.phase !== 'opportunity_choose' || !actor?.alive) return {state,events,rejected:true};
      opportunities.reroll(state, actor, action, rng);
      break;
    }
    case 'opportunity_expire':
      if (!modern(state) || state.phase !== 'opportunity_choose' || context.source !== 'timeout' || action.stageId !== state.opportunityStage?.stageId) return {state,events,rejected:true};
      resolveChoices(state, events, rng, 'timeout');
      break;
    case 'remote_build':
      if (!modern(state)) return {state,events,rejected:true};
      if(require('./activeManagement').enabled(state)){require('./activeManagement').apply(state,p,action,events);break;}
      economy.applySettlement(state, economy.quoteBuild(state, {playerId:p.id,cityId:action.cityId,mode:'remote'}), events);
      break;
    case 'mission_manage':
      require('./businessMissions').apply(state,p.id,action,events);break;
    case 'active_skip':
      require('./activeManagement').skip(state,p,events);break;
    case 'active_promote':
    case 'active_order':
    case 'active_competition_bid':
    case 'active_stock_buy':
    case 'active_build':
      require('./activeManagement').apply(state,p,action,events);
      break;
    case 'management_timeout': {
      if(context.source!=='timeout'||!require('./managementRules').modern(state)||state.phase!=='waiting_roll')return {state,events,rejected:true};
      const active=require('./activeManagement');
      if(require('./managementRules').optional(state)){
        if(active.view(state,p.id)?.available)active.skip(state,p,events,'timeout');
        log(events,p.name+' 经营决定超时，未处理时默认放弃并自动掷骰');
      }else{
        const a=active.timeoutAction(state,p.id);if(a)active.apply(state,p,a,events);
        log(events,p.name+' 经营决定超时，'+(a?'已按最低支出完成经营并掷骰':'无可执行经营，自动掷骰'));
      }
      rollAction(state,p,events,rng);break;
    }
    case 'roll_dice':
      if (state.phase !== 'waiting_roll'||require('./activeManagement').required(state,p.id)) return { state, events, rejected: true };
      if(require('./turnExperience').enabled(state)&&require('./activeManagement').view(state,p.id)?.available)require('./activeManagement').skip(state,p,events,'roll');
      rollAction(state, p, events, rng);
      break;
    case 'respond_frozen':
      if (state.phase !== 'frozen_turn') return { state, events, rejected: true };
      if (action.decision === 'pay' && p.cash >= FREEZE_FINE) {
        p.cash -= FREEZE_FINE;
        p.frozen = false;
        logMoney(state, events, `${p.name} 支付 ${FREEZE_FINE} 解除冰冻`, 'log', { type: 'freeze_fine', from: p.id, to: 'bank', amount: FREEZE_FINE, assetId: 'pole' });
        state.phase = 'waiting_roll';
        if (routes.enabled(state)) state.pending = null;
      } else {
        if (action.decision === 'pay') log(events, `${p.name} 资金不足，无法支付救援费`);
        p.frozen = false;
        log(events, `${p.name} 放弃救援，跳过本回合`);
        endTurn(state, events, rng);
      }
      break;
    case 'respond_build':
      if (state.phase !== 'build_decide') return { state, events, rejected: true };
      respondBuild(state, p, action, events, rng);
      break;
    case 'buy_fundraise':
      if (!['buy', 'buy_airport', 'buy_fundraise'].includes(state.phase)) return { state, events, rejected: true };
      buyFundraise(state, p, action, events, rng);
      break;
    case 'respond_jail':
      if (state.phase !== 'jail_turn') return { state, events, rejected: true };
      jailAction(state, p, action, events, rng);
      break;
    case 'stock_done':
      if (state.phase !== 'stock') return { state, events, rejected: true };
      stockDone(state, events, rng);
      break;
    case 'buy':
      if (state.phase !== 'buy') return { state, events, rejected: true };
      buyAction(state, p, action, events, rng);
      break;
    case 'buy_airport':
      if (state.phase !== 'buy_airport') return { state, events, rejected: true };
      buyAirportAction(state, p, action, events, rng);
      break;
    case 'flight':
      if (state.phase !== 'flight') return { state, events, rejected: true };
      flightAction(state, p, action, events, rng);
      break;
    case 'build_house':
      buildHouse(state, p, action.cityId, events);
      break;
    case 'demolish_house':
      demolishHouse(state, p, action.cityId, events, rng);
      break;
    case 'mortgage':
      // 抵押可随时进行（竞拍中不可临时抵押凑钱、交易确认与游戏结束除外）
      if (['game_over', 'auction_bid', 'direct_sale_ask', 'trade_confirm'].includes(state.phase)) return { state, events, rejected: true };
      mortgage(state, p, action.cityId, events, rng);
      break;
    case 'redeem':
      if (state.phase !== 'waiting_roll') return { state, events, rejected: true };
      if(!redeem(state, p, action.cityId, events, action.quoteVersion))return {state,events,rejected:true};
      break;
    case 'sell_city':
      if (!['waiting_roll', 'stock', 'self_rescue'].includes(state.phase)) return { state, events, rejected: true };
      sellCity(state, p, action, events, rng);
      break;
    case 'direct_sale_respond':
      if (state.phase !== 'direct_sale_ask') return { state, events, rejected: true };
      directSaleRespond(state, action, events, rng);
      break;
    case 'auction_respond':
      if (state.phase !== 'auction_bid') return { state, events, rejected: true };
      auctionRespond(state, action, events, rng);
      break;
    case 'rescue_mortgage':
      if (state.phase !== 'self_rescue' && state.phase !== 'buy_fundraise') return { state, events, rejected: true };
      rescueMortgage(state, p, action.cityId, events, rng);
      break;
    case 'rescue_demolish':
      if (state.phase !== 'self_rescue' && state.phase !== 'buy_fundraise') return { state, events, rejected: true };
      rescueDemolish(state, p, action.cityId, events, rng);
      break;
    case 'rescue_sell_stock':
      if (state.phase !== 'self_rescue' && !require('./buildFundraising').eligible(state,p) && !require('./purchaseFundraising').eligible(state,p)) return { state, events, rejected: true };
      if(state.phase==='build_decide'||state.phase==='buy_fundraise'){
        const st=state.stocks[action.cityId];
        if(!st||!Number.isSafeInteger(action.shares)||action.shares<1||action.shares>(st.holders[p.id]||0)||!Number.isSafeInteger(st.price)||st.price<=0||!state.cities[action.cityId]?.ownerId||st.clearing||(modern(state)&&action.quoteVersion!==st.quoteVersion))return {state,events,rejected:true};
      }
      rescueSellStock(state, p, action, events, rng);
      break;
    case 'rescue_done':
      if (state.phase !== 'self_rescue') return { state, events, rejected: true };
      finishSelfRescue(state, events, rng);
      break;
    case 'stock_trade':
      if(require('./stockInvestment').enabled(state)){require('./stockInvestment').applyTrade(state,require('./stockInvestment').planTrade(state,p.id,action.stockContext,action.orders),events);if(state.phase==='stock')state.pending.traded=true;break;}
      if (state.phase !== 'stock') return { state, events, rejected: true };
      if (modern(state)) {
        stocks.applyStockTrade(state, stocks.planStockTrade(state, p.id, action.windowId, action.orders), events);
        state.pending.traded = true;
      } else stockTrade(state, p, action.orders, events);
      break;
    case 'stock_transfer':
      if (state.phase !== 'stock' && state.phase !== 'trade_confirm') return { state, events, rejected: true };
      stockTransfer(state, p, action, events);
      break;
    case 'surrender':
      if (!p.alive) return { state, events, rejected: true };
      surrenderLiquidation(state, p, events, rng);
      break;
    case 'end_phase':
      // 供前端跳过（如机会卡/事件展示后）
      break;
    default:
      return { state, events, rejected: true };
  }
  return { state, events, ...(routeResult ? {routeResult} : {}) };
}

function apply(state, action, rng, context = {}) {
  routeTimes.set(state, context.timeContext);
  try {
    const result = applyCore(state, action, rng, context);
    if(!result.rejected){require('./operatingOrders').clean(state,result.events);require('./commercialCompetition').clean(state,result.events);require('./activeManagement').clean(state,result.events);require('./activeManagement').resolveReceipts(state,result.events);}
    if (!result.rejected && routes.enabled(state)) {
      for (const p of state.players.filter(p => !p.alive)) result.events.push(...routes.cancelRoutes(state, p.id, action.type === 'surrender' ? 'surrender' : 'eliminated').events);
      safeRouteChoice(state, rng);
      routes.assertRoutes(state);
    }
    if(!result.rejected&&require('./stockInvestment').enabled(state)){for(const p of state.players.filter(p=>!p.alive))require('./stockInvestment').drop(state,p.id);require('./stockInvestment').refreshAll(state);require('./stockOffers').sweep(state,context.stockTime?.now??Date.now(),result.events);}
    return result;
  } finally { routeTimes.delete(state); }
}

// ---------- 动作实现 ----------

function rollAction(state, p, events, rng) {
  support.beginRoll(state,p);
  if (routes.enabled(state)) state.routeFlow.rollStartedTurnId = state.turnId;
  const roll = rollDice(state, rng);
  state.dice = roll;
  log(events, `${p.name} 掷出 ${roll}`);
  const steps = roll;
  const oldPos = p.position;
  p.position = (p.position + steps) % 42;
  if (modern(state)) state.movement = {source:'dice',playerId:p.id,target:p.position,rewardProcessed:false};
  const crossedGo = oldPos + steps >= 42;
  if (crossedGo) settleGo(state, p, events);
  if (crossedGo || p.position === GO) {
    if (crossedGo) {
      openStockWindow(state, p, events, 'land');
    } else {
      p.lapBuys = 0; // 停在起点同样重置本圈购买次数
      p.lapDone = true;
      maybeCompleteLapCycle(state, events);
      openStockWindow(state, p, events, 'end');
    }
  } else {
    resolveLanding(state, p.position, events, rng);
  }
}

function jailAction(state, p, action, events, rng) {
  if (action.decision === 'pay') {
    p.cash -= JAIL_FINE;
    p.jailed = false;
    p.jailTurns = 0;
    logMoney(state, events, `${p.name} 支付 ${JAIL_FINE} 出狱`, 'log', { type: 'jail_fine', from: p.id, to: 'bank', amount: JAIL_FINE, assetId: 'jail' });
    if (p.cash < 0) startSelfRescue(state, p, -p.cash, events, `出狱罚金`, {amount:JAIL_FINE});
    else { state.phase = 'waiting_roll'; if (routes.enabled(state)) state.pending = null; }
    return;
  }
  if (action.decision === 'pass') {
    // 放弃本次出狱判定：跳过本回合
    p.jailTurns += 1;
    log(events, `${p.name} 放弃出狱判定（第 ${p.jailTurns} 回合）`);
    endTurn(state, events, rng);
    return;
  }
  // 掷骰出狱：掷出 1 或 10 出狱并移动
  if (routes.enabled(state)) state.routeFlow.rollStartedTurnId = state.turnId;
  const roll = rollDice(state, rng);
  state.dice = roll;
  if (roll === 1 || roll === 10) {
    p.jailed = false;
    p.jailTurns = 0;
    const steps = roll;
    const oldPos = p.position;
    p.position = (p.position + steps) % 42;
    if (modern(state)) state.movement = {source:'dice',playerId:p.id,target:p.position,rewardProcessed:false};
    log(events, `${p.name} 掷出 ${roll}（1 或 10）出狱并移动`);
    if (oldPos + steps >= 42) {
      settleGo(state, p, events);
      openStockWindow(state, p, events, 'land');
      return;
    }
    if (p.position === GO) {
      p.lapBuys = 0; // 停在起点重置本圈购买次数
      p.lapDone = true;
      maybeCompleteLapCycle(state, events);
      openStockWindow(state, p, events, 'end');
      return;
    }
    resolveLanding(state, p.position, events, rng);
    return;
  }
  p.jailTurns += 1;
  log(events, `${p.name} 掷出 ${roll}，未出狱（第 ${p.jailTurns} 回合）`);
  endTurn(state, events, rng);
}

function stockDone(state, events, rng) {
  if (modern(state)) stocks.closeStockWindow(state);
  const pend = state.pending;
  state.pending = null;
  const p = playerById(state, pend.playerId);
  if (!pend.traded) log(events, `${p.name} 未进行股票交易`, 'stock');
  if (pend.after === 'end') {
    endTurn(state, events, rng);
  } else {
    resolveLanding(state, p.position, events, rng);
  }
}

function buyAction(state, p, action, events, rng) {
  const pend = state.pending;
  const city = state.cities[pend.cityId];
  if (action.decision === 'buy') {
    if (p.lapBuys >= LAP_CAP_NORMAL) {
      log(events, `${p.name} 本圈（起点到起点）已达购买上限（${LAP_CAP_NORMAL} 座房产，机场不限；购买、拍卖与直接出售所得均计入）`, 'buy');
      return;
    }
    if (p.cash < city.price) {
      log(events, `${p.name} 资金不足，需先募集资金或取消购买`, 'buy');
      buyFundraise(state, p, { decision: 'start' }, events, rng);
      return;
    }
    p.cash -= city.price;
    if (modern(state)) stocks.transferCity(state, {cityId:pend.cityId,newOwnerId:p.id}, events);
    city.ownerId = p.id;
    if (!p.cities.includes(pend.cityId)) p.cities.push(pend.cityId);
    p.lapBuys = (p.lapBuys || 0) + 1;
    city.buildReady = false; // 购买后需再次到达才能建房
    bumpStock(state, pend.cityId, 0.1);
    enforceOwnerStockCap(state, p, pend.cityId, events);
    logMoney(state, events, `${p.name} 购买 ${cityLabel(state, pend.cityId)}（${city.price}，本圈第 ${p.lapBuys} 座）`, 'buy', { type: 'buy_city', from: p.id, to: 'bank', amount: city.price, assetId: pend.cityId });
    if (p.cash < 0) startSelfRescue(state, p, -p.cash, events, `购买`, {cityId:pend.cityId,amount:city.price});
    else endTurn(state, events, rng);
  } else {
    log(events, `${p.name} 放弃购买 ${cityLabel(state, pend.cityId)}，进入拍卖`, 'auction');
    support.refuse(state,p);
    startAuction(state, pend.cityId, null, events, rng, { context: null });
  }
}

function buyAirportAction(state, p, action, events, rng) {
  const pend = state.pending;
  if (action.decision === 'buy') {
    if (p.cash < AIRPORT_PRICE) {
      log(events, `${p.name} 资金不足，需先募集资金或取消购买`, 'airport');
      buyFundraise(state, p, { decision: 'start' }, events, rng);
      return;
    }
    p.cash -= AIRPORT_PRICE;
    state.airports[pend.airportId].ownerId = p.id;
    if(require('./managementEconomyRules').enabled(state))state.airports[pend.airportId].ownershipEpoch++;
    p.airports.push(pend.airportId);
    logMoney(state, events, `${p.name} 购买机场「${pend.airportId}」（${AIRPORT_PRICE}）`, 'airport', { type: 'buy_airport', from: p.id, to: 'bank', amount: AIRPORT_PRICE, assetId: pend.airportId });
    if (p.cash < 0) startSelfRescue(state, p, -p.cash, events, `购买机场`, {airportId:pend.airportId,amount:AIRPORT_PRICE});
    else endTurn(state, events, rng);
  } else {
    log(events, `${p.name} 放弃购买机场「${pend.airportId}」`);
    endTurn(state, events, rng);
  }
}

function flightAction(state, p, action, events, rng) {
  const pend = state.pending;
  if (!action.target) {
    log(events, `${p.name} 选择不飞行`);
    endTurn(state, events, rng);
    return;
  }
  const from = state.board.find((s) => s.type === 'airport' && s.airportId === pend.fromAirportId);
  if(support.enabled(state)&&p.propertySupport.turn?.id===state.turnId)p.propertySupport.turn.normal=false;
  const to = state.board.find((s) => s.type === 'airport' && s.airportId === action.target);
  const dist = Math.min(Math.abs(to.id - from.id), 42 - Math.abs(to.id - from.id));
  if (!pend.free) {
    if (modern(state)) {
      const flightQuote=economy.quoteFlight(state, {playerId:p.id,target:action.target,fromAirportId:pend.fromAirportId,free:false});
      economy.applySettlement(state, flightQuote, events);
      if (p.cash < 0) { startSelfRescue(state, p, -p.cash, events, '机票费', {airportId:action.target,amount:flightQuote.finalAmount}); return; }
    } else {
    const ticket = dist * 500;
    p.cash -= ticket;
    log(events, `${p.name} 支付机票费 ${ticket} 飞往「${action.target}」`, 'airport');
    if (p.cash < 0) {
      startSelfRescue(state, p, -p.cash, events, `机票费`, {airportId:action.target,amount:ticket});
      return;
    }
    }
  } else {
    log(events, `${p.name} 免费飞往「${action.target}」`, 'airport');
  }
  p.position = to.id;
  if(require('./managementRules').modern(state))economy.airportReward(state,p,action.target,events);
  const airport = state.airports[action.target];
  if (!airport.ownerId) {
    log(events, `${p.name} 飞抵无主机场「${action.target}」（飞行不触发购买）`, 'airport');
    endTurn(state, events, rng);
    return;
  }
  endTurn(state, events, rng);
}

// ---------- 建房/拆房决策（经过自己城市） ----------

function respondBuild(state, p, action, events, rng) {
  const pend = state.pending;
  const city = state.cities[pend.cityId];
  if (modern(state)) {
    if (action.decision === 'build') economy.applySettlement(state, economy.quoteBuild(state, {playerId:p.id,cityId:pend.cityId}), events);
    else if (action.decision === 'demolish') economy.applySettlement(state, economy.quoteDemolition(state, {playerId:p.id,cityId:pend.cityId}), events);
    else log(events, `${p.name} 不建不拆`);
    endTurn(state, events, rng); return;
  }
  if (!city || city.ownerId !== p.id) {
    endTurn(state, events, rng);
    return;
  }
  if (action.decision === 'build') {
    const cost = Math.round(city.price * 0.6);
    if (!city.mortgaged && city.houseLevel < 4 && p.cash >= cost) {
      p.cash -= cost;
      city.houseLevel += 1;
      bumpStock(state, pend.cityId, 0.1);
      log(events, `${p.name} 在 ${cityLabel(state, pend.cityId)} 建造第 ${city.houseLevel} 级房（${cost}）`, 'house');
    } else {
      log(events, `${p.name} 建房条件不满足，放弃建房`);
    }
  } else if (action.decision === 'demolish') {
    if (!city.mortgaged && city.houseLevel > 0) {
      const refund = refundFor(city);
      p.cash += refund;
      city.houseLevel -= 1;
      log(events, `${p.name} 拆除 ${cityLabel(state, pend.cityId)} 一级房，返还 ${refund}`, 'house');
    } else {
      log(events, `${p.name} 拆房条件不满足，放弃拆房`);
    }
  } else {
    log(events, `${p.name} 经过 ${cityLabel(state, pend.cityId)}，不建不拆`);
  }
  endTurn(state, events, rng);
}

// ---------- 购买募资（资金不足时先凑钱再买） ----------

function buyFundraise(state, p, action, events, rng) {
  const pend = state.pending;
  if (action.decision === 'start') {
    // 从 buy / buy_airport 进入募资阶段，保存购买目标
    let target = null;
    if (state.phase === 'buy') target = { kind: 'city', cityId: pend.cityId };
    else if (state.phase === 'buy_airport') target = { kind: 'airport', airportId: pend.airportId };
    else if (state.phase === 'buy_fundraise') target = pend.target;
    if (!target) return;
    state.phase = 'buy_fundraise';
    state.pending = { playerId: p.id, kind: 'buy_fundraise', target };
    log(events, `${p.name} 资金不足，开始募集资金（可卖股/抵押/拆房）`, 'rescue');
    return;
  }
  if (state.phase !== 'buy_fundraise') return;
  const target = pend.target;
  const price = target.kind === 'city' ? state.cities[target.cityId].price : AIRPORT_PRICE;
  if (action.decision === 'confirm') {
    if (p.cash < price) {
      log(events, `${p.name} 资金仍不足（${p.cash}/${price}），无法完成购买`, 'rescue');
      return;
    }
    if (target.kind === 'city') {
      const city = state.cities[target.cityId];
      if (city.ownerId) { endTurn(state, events, rng); return; }
      if (p.lapBuys >= LAP_CAP_NORMAL) {
        log(events, `${p.name} 本圈（起点到起点）已达购买上限（${LAP_CAP_NORMAL} 座房产，机场不限；购买、拍卖与直接出售所得均计入）`, 'buy');
        endTurn(state, events, rng);
        return;
      }
      p.cash -= city.price;
      if (modern(state)) stocks.transferCity(state, {cityId:target.cityId,newOwnerId:p.id}, events);
      city.ownerId = p.id;
      if (!p.cities.includes(target.cityId)) p.cities.push(target.cityId);
      p.lapBuys = (p.lapBuys || 0) + 1;
      city.buildReady = false; // 购买后需再次到达才能建房
      bumpStock(state, target.cityId, 0.1);
      enforceOwnerStockCap(state, p, target.cityId, events);
      logMoney(state, events, `${p.name} 募资完成，购买 ${cityLabel(state, target.cityId)}（${city.price}，本圈第 ${p.lapBuys} 座）`, 'buy', { type: 'buy_city', from: p.id, to: 'bank', amount: city.price, assetId: target.cityId });
    } else {
      const airport = state.airports[target.airportId];
      if (airport.ownerId) { endTurn(state, events, rng); return; }
      p.cash -= AIRPORT_PRICE;
      airport.ownerId = p.id;
      if(require('./managementEconomyRules').enabled(state))airport.ownershipEpoch++;
      p.airports.push(target.airportId);
      logMoney(state, events, `${p.name} 募资完成，购买机场「${target.airportId}」（${AIRPORT_PRICE}）`, 'airport', { type: 'buy_airport', from: p.id, to: 'bank', amount: AIRPORT_PRICE, assetId: target.airportId });
    }
    endTurn(state, events, rng);
    return;
  }
  // 取消购买：城市按放弃处理进入拍卖；机场保持无主直接结束
  if (target.kind === 'city') {
    log(events, `${p.name} 取消购买 ${cityLabel(state, target.cityId)}，进入拍卖`, 'auction');
    startAuction(state, target.cityId, null, events, rng, { context: null });
  } else {
    log(events, `${p.name} 取消购买机场「${target.airportId}」`);
    endTurn(state, events, rng);
  }
}

function buildHouse(state, p, cityId, events) {
  if (state.phase !== 'waiting_roll') return;
  if (modern(state)) { economy.applySettlement(state, economy.quoteBuild(state, {playerId:p.id,cityId}), events); return; }
  const city = state.cities[cityId];
  if (city.ownerId !== p.id || city.mortgaged || city.houseLevel >= 4 || p.position !== state.board.find((s) => s.cityId === cityId).id || city.buildReady === false) {
    log(events, `${p.name} 无法建造：需再次到达 ${cityLabel(state, cityId)} 后才能建房`, 'house');
    return;
  }
  const cost = Math.round(city.price * 0.6);
  if (p.cash < cost) return;
  p.cash -= cost;
  city.houseLevel += 1;
  bumpStock(state, cityId, 0.1);
  log(events, `${p.name} 在 ${cityLabel(state, cityId)} 建造第 ${city.houseLevel} 级房（${cost}）`, 'house');
}

function demolishHouse(state, p, cityId, events, rng) {
  const city = state.cities[cityId];
  if (city.ownerId !== p.id || city.mortgaged || city.houseLevel <= 0) return;
  if (state.phase === 'self_rescue') {
    // 自救场景可随时拆
  } else if (state.phase !== 'waiting_roll' || p.position !== state.board.find((s) => s.cityId === cityId).id) {
    return;
  }
  if (modern(state)) economy.applySettlement(state, economy.quoteDemolition(state, {playerId:p.id,cityId}), events);
  else {
    const refund = refundFor(city); p.cash += refund; city.houseLevel -= 1;
    log(events, `${p.name} 拆除 ${cityLabel(state, cityId)} 一级房，返还 ${refund}`, 'house');
  }
  if (state.phase === 'self_rescue' && p.cash >= 0) finishSelfRescue(state, events, rng);
}

function mortgage(state, p, cityId, events, rng) {
  if (state.phase === 'self_rescue') {
    rescueMortgage(state, p, cityId, events, rng);
    return;
  }
  // 抵押可随时进行（排除项由 apply 处理）
  const city = state.cities[cityId];
  if (city.ownerId !== p.id || city.mortgaged) return;
  const val = mortgageValueForState(city, state);
  p.cash += val;
  city.mortgaged = true;
  logMoney(state, events, `${p.name} 抵押 ${cityLabel(state, cityId)}，获得 ${val}`, 'mortgage', { type: 'mortgage', from: 'bank', to: p.id, amount: val, assetId: cityId });
}

function redeem(state, p, cityId, events, quoteVersion) {
  const q=require('./mortgageRedemption').quote(state,p.id,cityId);
  if(!q.ok||(quoteVersion!==undefined&&quoteVersion!==q.quoteVersion))return false;
  const city = state.cities[cityId];
  const cost = q.total;
  p.cash -= cost;
  city.mortgageInterest = 0;
  city.mortgaged = false;
  logMoney(state, events, `${p.name} 赎回 ${cityLabel(state, cityId)}（${cost}）`, 'mortgage', [
    { type: 'redeem_principal', from: p.id, to: 'bank', amount: q.principal, assetId: cityId },
    ...(q.interest > 0 ? [{ type: 'redeem_interest', from: p.id, to: 'bank', amount: q.interest, assetId: cityId }] : []),
  ]);
  return true;
}

function rescueMortgage(state, p, cityId, events, rng) {
  const city = state.cities[cityId];
  if (city.ownerId !== p.id || city.mortgaged) {
    log(events, `${p.name} 无法抵押 ${cityLabel(state, cityId)}：非本人或已抵押`, 'rescue');
    return;
  }
  const val = mortgageValueForState(city, state);
  p.cash += val;
  city.mortgaged = true;
  logMoney(state, events, `${p.name} 抵押 ${cityLabel(state, cityId)} 自救，获得 ${val}`, 'rescue', { type: 'mortgage', from: 'bank', to: p.id, amount: val, assetId: cityId });
  if (state.phase === 'self_rescue' && p.cash >= 0) finishSelfRescue(state, events, rng);
}

function rescueDemolish(state, p, cityId, events, rng) {
  const city = state.cities[cityId];
  if (city.ownerId !== p.id || city.mortgaged || city.houseLevel <= 0) return;
  if (modern(state)) economy.applySettlement(state, economy.quoteDemolition(state, {playerId:p.id,cityId}), events);
  else {
    const refund = refundFor(city); p.cash += refund; city.houseLevel -= 1;
    log(events, `${p.name} 拆房自救 ${cityLabel(state, cityId)}，返还 ${refund}`, 'rescue');
  }
  if (state.phase === 'self_rescue' && p.cash >= 0) finishSelfRescue(state, events, rng);
}

function rescueSellStock(state, p, action, events, rng) {
  const st = state.stocks[action.cityId];
  if (!st) return;
  const held = st.holders[p.id] || 0;
  if (held <= 0) return;
  const shares = action.shares ? Math.min(action.shares, held) : held;
  if(require('./stockInvestment').enabled(state)){require('./stockInvestment').bankSell(state,p.id,action.cityId,shares,events);if(state.phase==='self_rescue'&&p.cash>=0)finishSelfRescue(state,events,rng);return;}
  p.cash += shares * st.price;
  require('./activeInvestment').reduce(state,p.id,action.cityId,shares);
  st.holders[p.id] = held - shares;
  p.stocks[action.cityId] = Math.max(0, (p.stocks[action.cityId] || 0) - shares);
  logMoney(state, events, `${p.name} 卖出 ${cityLabel(state, action.cityId)} 股份 ×${shares} ${state.phase==='build_decide'?'建房筹资':state.phase==='buy_fundraise'?'购买筹资':'自救'}（+${shares * st.price}）`, 'rescue', { type: 'stock_bank_exit', from: 'bank', to: p.id, amount: shares * st.price, assetId: action.cityId });
  if (state.phase === 'self_rescue' && p.cash >= 0) finishSelfRescue(state, events, rng);
}

function sellCity(state, p, action, events, rng) {
  const city = state.cities[action.cityId];
  if (city.ownerId !== p.id || city.mortgaged) return;
  const isRescue = !!(action.context && action.context.type === 'self_rescue');
  if (!isRescue && p.position !== 0) return;
  if (action.mode === 'direct') {
    startDirectSale(state, action.cityId, p.id, events, rng, action.context || null);
  } else {
    startAuction(state, action.cityId, p.id, events, rng, { context: action.context || null });
  }
}

function directSaleRespond(state, action, events, rng) {
  const pend = state.pending;
  const bidder = playerById(state, pend.awaiting);
  const city = state.cities[pend.cityId];
  if (action.decision === 'buy') {
    const total = cityValueForState(city, state);
    if (bidder.lapBuys >= LAP_CAP_NORMAL) {
      log(events, `${bidder.name} 本圈已达 ${LAP_CAP_NORMAL} 座房产上限，无法购买`, 'sale');
    } else if (bidder.cash < total) {
      log(events, `${bidder.name} 现金不足，无法购买`);
    } else {
      bidder.cash -= total;
      const seller = playerById(state, pend.sellerId);
      const sellerPay = Math.round(total * 0.8);
      seller.cash += sellerPay;
      if (modern(state)) stocks.transferCity(state, {cityId:pend.cityId,newOwnerId:bidder.id}, events);
      city.ownerId = bidder.id;
      if (!bidder.cities.includes(pend.cityId)) bidder.cities.push(pend.cityId);
      city.buildReady = false; // 获得后需再次到达才能建房
      bidder.lapBuys = (bidder.lapBuys || 0) + 1; // 直接出售所得计入每圈 4 座上限制
      if (seller.cities) seller.cities = seller.cities.filter((id) => id !== pend.cityId);
      bumpStock(state, pend.cityId, 0.1);
      logMoney(state, events, `${bidder.name} 以 ${total} 购买 ${cityLabel(state, pend.cityId)}（卖家得 80%，本圈第 ${bidder.lapBuys} 座）`, 'sale', [
        { type: 'direct_sale', from: bidder.id, to: seller.id, amount: sellerPay, assetId: pend.cityId },
        ...(total - sellerPay > 0 ? [{ type: 'direct_sale_fee', from: bidder.id, to: 'bank', amount: total - sellerPay, assetId: pend.cityId }] : []),
      ]);
      const ctx = pend.context;
      if (ctx && ctx.type === 'self_rescue') {
        state.phase = 'self_rescue';
        state.pending = { playerId: ctx.playerId, kind: 'self_rescue', due: ctx.due, reason: ctx.reason, resume: ctx.resume };
        if (playerById(state, ctx.playerId).cash >= 0) finishSelfRescue(state, events, rng);
        return;
      }
      endTurn(state, events, rng);
      return;
    }
  } else {
    log(events, `${bidder.name} 放弃购买`);
  }
  pend.buyerIndex += 1;
  advanceDirectSale(state, events, rng);
}

function auctionRespond(state, action, events, rng) {
  const pend = state.pending;
  const bidder = playerById(state, pend.awaiting);
  const city = state.cities[pend.cityId];
  const startPrice = Math.round(cityValueForState(city, state) * 0.75);
  const min = pend.currentBid ? pend.currentBid + 1000 : startPrice;
  if (action.decision === 'end') {
    if (bidder.lapBuys >= LAP_CAP_NORMAL) {
      log(events, `${bidder.name} 本圈已达 ${LAP_CAP_NORMAL} 座房产上限，不能通过拍卖继续获得`, 'auction');
      pend.index += 1;
      advanceAuction(state, events, rng);
      return;
    }
    if (!pend.currentBid || bidder.id !== pend.currentBidder) {
      log(events, `${bidder.name} 不是当前最高出价者，无法结束拍卖`, 'auction');
      pend.index += 1;
      advanceAuction(state, events, rng);
      return;
    }
    log(events, `${bidder.name} 以当前最高价 ${pend.currentBid} 结束拍卖`, 'auction');
    auctionWin(state, events, rng);
    return;
  }
  if (action.decision === 'bid') {
    if (bidder.lapBuys >= LAP_CAP_NORMAL) {
      // 已达每圈 4 座上限制：不能出价
      log(events, `${bidder.name} 本圈已达 ${LAP_CAP_NORMAL} 座房产上限，不能参与拍卖`, 'auction');
      pend.index += 1;
      advanceAuction(state, events, rng);
      return;
    }
    const amount = action.amount;
    if (pend.currentBid > 0 && bidder.id === pend.currentBidder) {
      // 最高出价者不能给自己加价，防止无限循环；视为放弃本次机会
      log(events, `${bidder.name} 已是最高出价者，不能再加价`, 'auction');
      pend.index += 1;
      advanceAuction(state, events, rng);
      return;
    }
    if (amount < min || amount > bidder.cash) {
      log(events, `${bidder.name} 出价无效（需 ≥${min} 且不超过现金）`);
      pend.index += 1;
      advanceAuction(state, events, rng);
      return;
    }
    pend.currentBid = amount;
    pend.currentBidder = bidder.id;
    pend.roundBidMade = true;
    log(events, `${bidder.name} 出价 ${amount}`);
  } else {
    log(events, `${bidder.name} 放弃竞价`);
  }
  pend.index += 1;
  // 唯一参与者出价后立即成交（其余参与玩家为空，视为全部放弃）
  if (pend.order.length <= 1 && pend.currentBidder != null) {
    auctionWin(state, events, rng);
    return;
  }
  if (pend.index >= pend.order.length && !pend.roundBidMade && pend.currentBidder == null) {
    auctionFail(state, events, rng);
    return;
  }
  if (pend.index >= pend.order.length && !pend.roundBidMade && pend.currentBidder != null) {
    auctionWin(state, events, rng);
    return;
  }
  advanceAuction(state, events, rng);
}

// ---------- 股票 ----------

function stockTrade(state, p, orders, events) {
  if (!orders || !orders.length) return;
  const seen = new Set();
  const marketDeltas = new Map();
  const sellByCity = new Map();
  for (const o of orders) {
    if (!o || !state.cities[o.cityId] || !state.stocks[o.cityId] || !['buy', 'sell'].includes(o.side) || !Number.isSafeInteger(o.shares) || o.shares <= 0) {
      log(events, `${p.name} 股票交易未生效：订单格式无效`, 'stock');
      return;
    }
    const key = `${o.side}:${o.cityId}`;
    if (seen.has(key)) {
      log(events, `${p.name} 股票交易未生效：同城同方向订单重复`, 'stock');
      return;
    }
    seen.add(key);
    const city = state.cities[o.cityId];
    if (city.mortgaged) {
      log(events, `${p.name} 股票交易未生效：${cityLabel(state, o.cityId)} 股票当前不可交易`, 'stock');
      return;
    }
    const held = state.stocks[o.cityId].holders[p.id] || 0;
    if (o.side === 'sell' && o.shares > held) {
      log(events, `${p.name} 股票交易未生效：卖出数量超过持股`, 'stock');
      return;
    }
    if (o.side === 'sell') sellByCity.set(o.cityId, o.shares);
    marketDeltas.set(o.cityId, (marketDeltas.get(o.cityId) || 0) + (o.side === 'buy' ? o.shares : -o.shares));
    if (o.side === 'buy') {
      if (o.shares > 2) {
        log(events, `${p.name} 股票交易未生效：买入数量超过限制`, 'stock');
        return;
      }
    }
  }
  for (const [cityId, delta] of marketDeltas) {
    const total = Object.values(state.stocks[cityId].holders).reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
    if (total + delta > 20) {
      log(events, `${p.name} 股票交易未生效：市场没有足够股票`, 'stock');
      return;
    }
  }
  for (const o of orders.filter((x) => x.side === 'buy')) {
    const city = state.cities[o.cityId];
    const held = state.stocks[o.cityId].holders[p.id] || 0;
    if (city.ownerId === p.id && held - (sellByCity.get(o.cityId) || 0) + o.shares > 4) {
      log(events, `${p.name} 股票交易未生效：${cityLabel(state, o.cityId)} 城市所有者最多持有 4 股`, 'stock');
      return;
    }
  }
  const validBuys = [];
  for (const o of orders.filter((x) => x.side === 'buy')) {
    const city = state.cities[o.cityId];
    if (city.mortgaged) {
      log(events, `${p.name} 跳过无效买入：${cityLabel(state, o.cityId)} 抵押期间股票冻结`, 'stock');
      continue;
    }
    if (o.shares > 2) {
      log(events, `${p.name} 跳过无效买入：${cityLabel(state, o.cityId)} 单城最多 2 股`, 'stock');
      continue;
    }
    if (city.ownerId === p.id && sharesOf(state, p.id, o.cityId) - (sellByCity.get(o.cityId) || 0) + o.shares > 4) {
      log(events, `${p.name} 跳过无效买入：${cityLabel(state, o.cityId)} 城市所有者最多持有 4 股（20%）`, 'stock');
      continue;
    }
    validBuys.push(o);
  }
  if (validBuys.length > 3 || validBuys.reduce((s, o) => s + o.shares, 0) > 6) {
    log(events, `${p.name} 股票交易未生效：买入最多 3 城、合计 6 股`, 'stock');
    return;
  }
  const validSells = orders.filter((x) => x.side !== 'buy').filter((x) => !state.cities[x.cityId].mortgaged);
  for (const o of orders.filter((x) => x.side !== 'buy')) {
    if (state.cities[o.cityId].mortgaged) log(events, `${p.name} 跳过无效卖出：${cityLabel(state, o.cityId)} 抵押期间股票冻结`, 'stock');
  }
  const execute = validBuys.concat(validSells);
  let cost = 0, proceeds = 0;
  for (const o of execute) {
    const st = state.stocks[o.cityId];
    const shares = Math.abs(o.shares);
    if (o.side === 'buy') cost += shares * st.price;
    else proceeds += Math.min(shares, st.holders[p.id] || 0) * st.price;
  }
  if (cost > p.cash + proceeds) {
    log(events, `${p.name} 股票交易未生效：现金不足`, 'stock');
    return;
  }
  for (const o of execute) {
    const st = state.stocks[o.cityId];
    const shares = Math.abs(o.shares);
    if (o.side === 'buy') {
      p.cash -= shares * st.price;
      st.holders[p.id] = (st.holders[p.id] || 0) + shares;
      p.stocks[o.cityId] = (p.stocks[o.cityId] || 0) + shares;
      log(events, `${p.name} 购买 ${cityLabel(state, o.cityId)} 股份 ×${shares}（${shares * st.price}）`, 'stock');
      const city = state.cities[o.cityId];
      if (city && city.ownerId && city.ownerId !== p.id) {
        const owner = playerById(state, city.ownerId);
        const rev = Math.round(shares * st.price * 0.5);
        owner.cash += rev;
        log(events, `${owner.name} 获得股票出售收益 ${rev}（购股金额一半）`, 'stock');
      }
    } else {
      const held = st.holders[p.id] || 0;
      const sell = Math.min(shares, held);
      p.cash += sell * st.price;
      st.holders[p.id] = held - sell;
      p.stocks[o.cityId] = Math.max(0, (p.stocks[o.cityId] || 0) - sell);
      log(events, `${p.name} 出售 ${cityLabel(state, o.cityId)} 股份 ×${sell}（${sell * st.price}）`, 'stock');
    }
  }
  if (state.pending) state.pending.traded = true;
}

function stockTransfer(state, p, action, events) {
  if (!action) return;
  if (modern(state)) {
    if (state.phase === 'trade_confirm') {
      const pend = state.pending;
      if (action.accept) stocks.applyTransfer(state, stocks.planTransfer(state, pend.fromId, pend.targetId, pend.items, pend.cash), events);
      else log(events, '股票转让被拒绝');
      state.pending = pend.fromStock; state.phase = 'stock';
      return;
    }
    if (!state.stockWindow || p.transferDone || action.windowId !== state.stockWindow.windowId) throw new Error('当前股票窗口不能发起转让');
    stocks.planTransfer(state, p.id, action.targetId, action.items, action.cash);
    state.pending = {type:'trade_confirm',fromId:p.id,targetId:action.targetId,items:action.items.map(i=>({...i})),cash:action.cash,fromStock:state.pending};
    state.phase = 'trade_confirm';
    log(events, `${p.name} 发起股票转让，等待确认`, 'stock'); return;
  }
  if (state.pending && state.pending.type === 'trade_confirm') {
    // 对方确认
    const pend = state.pending;
    const target = playerById(state, pend.targetId);
    const from = playerById(state, pend.fromId);
    if (!target || !target.alive || !from || !from.alive) return;
    if (action.accept) {
      const checked = [];
      for (const item of pend.items) {
        const st = state.stocks[item.cityId];
        const city = state.cities[item.cityId];
        const take = item.shares;
        if (!st || !city || take !== 1 || (st.holders[pend.fromId] || 0) < take) {
          log(events, `${target.name} 无法接受转让：发起方持股不足`, 'stock');
          state.pending = pend.fromStock || null;
          state.phase = pend.fromStock ? 'stock' : 'waiting_roll';
          return;
        }
        const targetHeld = st.holders[target.id] || 0;
        if (city.ownerId === target.id && targetHeld + take > 4) {
          log(events, `${target.name} 无法接受转让：城市所有者最多持有 4 股`, 'stock');
          state.pending = pend.fromStock || null;
          state.phase = pend.fromStock ? 'stock' : 'waiting_roll';
          return;
        }
        checked.push({ st, cityId: item.cityId, take });
      }
      if (!Number.isSafeInteger(pend.cash) || pend.cash < 0 || target.cash < pend.cash) {
        log(events, `${target.name} 现金不足，无法接受转让`, 'stock');
        state.pending = pend.fromStock || null;
        state.phase = pend.fromStock ? 'stock' : 'waiting_roll';
        return;
      }
      for (const item of checked) {
        item.st.holders[pend.fromId] = (item.st.holders[pend.fromId] || 0) - item.take;
        from.stocks[item.cityId] = Math.max(0, (from.stocks[item.cityId] || 0) - item.take);
        item.st.holders[target.id] = (item.st.holders[target.id] || 0) + item.take;
        target.stocks[item.cityId] = (target.stocks[item.cityId] || 0) + item.take;
      }
      if (pend.cash > 0) {
        target.cash -= pend.cash;
        from.cash += pend.cash;
      }
      from.transferDone = true;
      log(events, `股票转让完成`, 'stock');
    } else {
      log(events, `股票转让被拒绝`);
    }
    state.pending = pend.fromStock || null;
    state.phase = pend.fromStock ? 'stock' : 'waiting_roll';
    return;
  }
  // 发起转让
  const target = playerById(state, action.targetId);
  if (!target || !target.alive || target.id === p.id || !Array.isArray(action.items)) return;
  if (p.transferDone) return; // 每回合至多一笔
  if (action.items.length < 1 || action.items.length > 3 || !Number.isSafeInteger(action.cash) || action.cash < 0) return;
  const seen = new Set();
  for (const it of action.items) {
    if (!state.stocks[it.cityId] || it.shares !== 1 || seen.has(it.cityId) || (state.stocks[it.cityId].holders[p.id] || 0) < 1) return;
    seen.add(it.cityId);
  }
  const fromStock = state.pending && state.pending.kind === 'go_stock' ? state.pending : null;
  state.pending = { type: 'trade_confirm', fromId: p.id, targetId: target.id, items: action.items.map((item) => ({ cityId: item.cityId, shares: item.shares })), cash: action.cash, fromStock };
  state.phase = 'trade_confirm';
  log(events, `${p.name} 发起股票转让，等待 ${target.name} 确认`, 'stock');
}

function enforceOwnerStockCap(state, p, cityId, events) {
  if (modern(state)) { stocks.enforceOwnerStockCap(state, p, cityId, events); return; }
  const st = state.stocks[cityId];
  const held = st.holders[p.id] || 0;
  if (held > 4) {
    const extra = held - 4;
    p.cash += extra * st.price;
    st.holders[p.id] = 4;
    p.stocks[cityId] = 4;
    log(events, `${p.name} 超持 ${cityLabel(state, cityId)} 股份（上限 4 股），强制卖出 ${extra} 股`, 'stock');
  }
}

// ---------- 回合结束 ----------

function endTurn(state, events, rng) {
  advanceTurn(state, events, rng);
}

module.exports = {
  apply,
  advanceTurn,
  endTurn,
  currentPlayer,
  cityTotalValue,
  rentFor,
  refundFor,
  mortgageValue,
  nearestPrevJail,
  START_CASH,
  JAIL_FINE,
  FREEZE_FINE,
  AIRPORT_PRICE,
  prepareTurn,
  safeQuickInitial,
  completeRoundBoundary,
  resolveChoices,
};
