'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { createGameState, snapshot, resetDeck } = require('./src/state');
const logic = require('./src/gameLogic');
const { createRng } = require('./src/random');
const { buildGameRecord } = require('./src/record');
const privateReplay = require('./src/privateReplay');
const { normalizeAction, validateEnvelope } = require('./src/actionValidation');
const { createActionClock, QUICK_STOCK_SECONDS } = require('./src/actionClock');
const { createQuickClock } = require('./src/quickClock');
const quick = require('./src/quickMode');
const opportunities = require('./src/opportunities');
const routes = require('./src/opportunityRoutes');
const stocks = require('./src/stocks');
const stockInvestment=require('./src/stockInvestment'),stockOffers=require('./src/stockOffers');
const { assetSummary } = require('./src/assets');
const { safe } = require('./src/economy');
const botPolicy = require('./src/botPolicy');
const botScheduler = require('./src/botScheduler');
const disconnectPolicy=require('./src/disconnectPolicy');
const rulesSnapshot=require('./src/rulesSnapshot');
const ledgerAudit=require('./src/ledgerAudit');
const BOT_AUTH = Symbol('internal-bot');
function quickDurationMs(room) {
  return rulesSnapshot.getV3Rules(room?.state)?.durationMs ?? room?.state?.quick?.durationMs ?? 1800000;
}

const PORT = process.env.PORT || 3000;
// 2026-10-05有限对照及投资压力审查通过，仅新局启用；旧局不迁移。
const NEW_GAME_ECONOMY = { turnExperienceRevision:require('./src/turnExperience').REVISION, managementEconomyRevision:require('./src/managementEconomyRules').REVISION, stockInvestmentRevision:stockInvestment.REVISION, disconnectRevision:disconnectPolicy.REVISION, businessMissionRevision:require('./src/businessMissions').REVISION, worldRevision:require('./src/worldEvents').REVISION, economyRevision: 'travel-expense-v1', routeRevision: routes.REVISION, gameMode: 'normal', propertySupportRevision:require('./src/propertySupport').REVISION, activeManagementRevision:require('./src/activeManagement').REVISION };
const HOST_TRANSFER_MS = 10 * 60 * 1000;
const LOBBY_IDLE_MS = 10 * 60 * 1000; // 大厅（未开局）空房保留时限
const GAME_IDLE_MS = 30 * 60 * 1000; // 对局中/已结束房间无人保留时限
const SWEEP_INTERVAL_MS = 60 * 1000; // 房间清扫周期
const RECORDS_DIR = path.join(__dirname, 'records'); // 对局记录落盘目录

const app = express();
app.get('/healthz', (req, res) => res.send('ok')); // Render 健康检查
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server);

// 异常兜底：记录日志后保持进程存活，避免单个错误拖垮所有房间
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

const rooms = new Map(); // roomCode -> room

function genToken() {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

function issueToken(socket, rp) {
  rp.token = genToken();
  socket.emit('reconnectToken', { token: rp.token });
}

function genRoomCode() {
  let code;
  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));
  return code;
}

function makeRoom(hostSocket, name) {
  const code = genRoomCode();
  const room = {
    code,
    hostId: hostSocket.id,
    players: [{ socketId: hostSocket.id, id: 'p0', name, seat: 0, connected: true, token: null }],
    state: null,
    gameMode: 'normal',
    profileId: null,
    settingsRevision: 0,
    clockRevision: 0,
    timers: new Map(),
    hostTimer: null,
    awaiting: null, // {playerId, phase}
    lastEvents: [], // 最近一次动作的事件日志（仅用于前端展示）
    eventSeq: 0, // 事件全局序号（用于前端去重与排序）
    lastEventBase: 0,
    events: [], // 完整对局事件流水（用于生成对局数据记录）
    gameRecord: null, // 已生成的对局记录（防重复）
    actionClock: createActionClock(),
    successfulActions: new Map(),
    idleSince: null, // 最后一名在线玩家断开的时间；null 表示有人在线
  };
  issueToken(hostSocket, room.players[0]);
  rooms.set(code, room);
  hostSocket.join(`room:${code}`);
  return room;
}

function touchRoom(room) {
  room.idleSince = null; // 有玩家加入/重连时取消闲置计时
}

function shouldSweepRoom(room, now, cfg) {
  if (room.idleSince == null) return false; // 有人在线的房间永不清理
  const c = Object.assign({ lobbyIdleMs: LOBBY_IDLE_MS, gameIdleMs: GAME_IDLE_MS }, cfg);
  const idle = now - room.idleSince;
  return room.state ? idle >= c.gameIdleMs : idle >= c.lobbyIdleMs;
}

function persistRecord(record, dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, record.roomCode + '-' + record.startedAt + '.json'), JSON.stringify(record, null, 2));
  } catch (err) {
    console.error('[record] 落盘失败:', err);
  }
}

function sweepRooms(now = Date.now(), cfg) {
  const c = Object.assign({ lobbyIdleMs: LOBBY_IDLE_MS, gameIdleMs: GAME_IDLE_MS }, cfg);
  for (const [code, room] of rooms) {
    if (!shouldSweepRoom(room, now, c)) continue;
    if (room.state && !room.gameRecord) finalizeGame(room, 'idle_timeout');
    clearTimer(room, 'action');
    if (room.actionClock) room.actionClock.clear();
    stopQuickTimers(room);
    botScheduler.stop(room);
    if (room.hostTimer) {
      clearTimeout(room.hostTimer);
      room.hostTimer = null;
    }
    rooms.delete(code);
  }
}

function roomStatePayload(room) {
  return {
    roomCode: room.code,
    hostId: room.hostId,
    players: room.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, connected: p.connected, kind:p.kind||'human', isHost: p.socketId === room.hostId, readyRevision: p.readyRevision ?? 0 })),
    started: !!room.state,
    gameMode: room.gameMode || 'normal',
    profileId: room.profileId || null,
    settingsRevision: room.settingsRevision || 0,
    availableProfiles: rulesSnapshot.availableProfiles(process.env, room.code),
    rulesSummary: room.profileId ? rulesSnapshot.PROFILE_DEFS[room.profileId]?.label : null,
  };
}

function emitRoom(room) {
  const base = roomStatePayload(room);
  for (const rp of room.players) {
    const sock = io.sockets.sockets.get(rp.socketId);
    if (sock) sock.emit('roomState', { ...base, myPlayerId: rp.id });
  }
}

function emitGame(room, newDecision = false) {
  syncStockOffers(room);
  privateReplay.capture(room, room.replayMetadata);
  room.replayMetadata = undefined;
  if (!room.state) return;
  if (quick.enabled(room.state) && room.state.quick.status !== 'closed') {
    if (room.state.quickEndIntent === 'normal') {
      closeQuickGame(room, 'normal');
    } else if (room.quickClock?.read().elapsedMs >= quickDurationMs(room)) {
      closeQuickGame(room, 'time_limit');
    }
  }
  if (room.state.phase === 'game_over' && !room.gameRecord) finalizeGame(room, room.state.quickEndIntent === 'normal' ? 'normal' : 'normal');
  startTimer(room, newDecision);
  disconnectPolicy.sync(room,runAction,defaultAction);
  const thinking=botScheduler.sync(room,runBotDecision)||[];
  const experience=require('./src/turnExperience').update(room);
  const evs = (room.lastEvents || []).map((e, i) => {
    const pub = Object.assign({}, e, { id: (room.lastEventBase || 0) + i });
    delete pub.ledgerEntries;
    return pub;
  });
  const qtForView = routes.enabled(room.state)&&room.state.gameMode==='quick' ? routeTime(room) : null;
  // 事件全局可见：每个客户端收到完整事件记录
  for (const rp of room.players) {
    const sock = io.sockets.sockets.get(rp.socketId);
    if (!sock) continue;
    const base = snapshot(room.state, rp.id, room.actionClock.view(room.state.gameId), {experience, timeContext: qtForView});
    if(qtForView)base.quickTime=qtForView;
    for (const gp of base.players) gp.connected = room.players.find(p=>p.id===gp.id)?.connected !== false;
    for(const gp of base.players)gp.kind=room.players.find(p=>p.id===gp.id)?.kind||'human';
    sock.emit('gameState', Object.assign({}, base, { events: evs,botThinking:thinking,...(disconnectPolicy.enabled(room.state)?{connectionStatus:disconnectPolicy.view(room)}:{}) }));
  }
  if (room.state.phase === 'game_over') emitRoom(room);
}

function auditCandidate(beforeBalances, afterState, events, ctx = {}) {
  const entries = ledgerAudit.enrichLedgerEntries(events, {
    roomCode: afterState?.roomCode || ctx.roomCode || null,
    gameId: afterState?.gameId || ctx.gameId || null,
    actionId: ctx.actionId || null,
    source: ctx.source || null,
    ruleDigest: afterState?.rulesSnapshot?.digest || null,
    roundIndex: afterState?.roundFlow?.index ?? null,
    elapsedMs: Number.isFinite(ctx.elapsedMs) ? ctx.elapsedMs : (afterState?.quick?.elapsedMs ?? null),
  });
  return ledgerAudit.auditLedger(beforeBalances, ledgerAudit.captureBalances(afterState), entries);
}

function finalizeGame(room, endReason) {
  if (room.gameRecord) return room.gameRecord;
  if (quick.enabled(room.state) && room.state.quick.status !== 'closed') {
    return closeQuickGame(room, room.state.quickEndIntent === 'normal' ? 'normal' : endReason);
  }
  if (room.state.ruleVersion === 2 && !room.state.finalSettlementDone) {
    const beforeBalances = ledgerAudit.captureBalances(room.state);
    const candidate = globalThis.structuredClone(room.state), events = [];
    events.push(...routes.cancelRoutes(candidate, null, endReason === 'normal' ? 'normal_end' : 'room_closed').events);
    stocks.settleFinalEconomy(candidate, endReason, events);
    if (candidate.status !== 'over') {
      candidate.rank = candidate.players.slice().sort((a,b)=>totalAssets(candidate,b)-totalAssets(candidate,a)).map(p=>p.id);
      candidate.winner = candidate.rank[0] || null;
      candidate.status = 'over'; candidate.phase = 'game_over'; candidate.pending = null;
    }
    if (ledgerAudit.isAuditEnabled()) {
      const audit = auditCandidate(beforeBalances, candidate, events, { actionId: `finalize:${endReason}`, source: 'finalize' });
      if (!audit.ok) throw new Error('LEDGER_AUDIT_FAILED: ' + audit.firstError);
    }
    candidate.revision++; room.state = candidate;
    appendEvents(room, events);
  }
  room.gameRecord = buildGameRecord(room, quick.enabled(room.state) ? room.state.quick.reason : endReason);
  for (const rp of room.players) {
    const sock = io.sockets.sockets.get(rp.socketId);
    if (sock) sock.emit('gameRecord', room.gameRecord);
  }
  privateReplay.capture(room, {source:'finalize',endReason});
  // Private state transitions are written only to server storage. The socket
  // receives the public record above, without this journal.
  const journal=privateReplay.exportJournal(room);
  persistRecord(journal?{...room.gameRecord,privateReplay:journal}:room.gameRecord, RECORDS_DIR);
  return room.gameRecord;
}

function stopQuickTimers(room) {
  clearTimeout(room.stockOfferTimer);room.stockOfferTimer=null;
  disconnectPolicy.stop(room);
  room.quickClock?.stop();
  if (room.quickHeartbeat != null) (room.quickClockOptions?.clearTimeout || clearTimeout)(room.quickHeartbeat);
  room.quickHeartbeat = null;
}

function closeQuickGame(room, reason) {
  if (room.gameRecord) return room.gameRecord;
  if (!quick.enabled(room.state)) throw new Error('本局不适用快速封盘');
  if (room.state.quick.status !== 'closed') {
    const time = room.quickClock.read();
    const durationMs = quickDurationMs(room);
    const hasAcceptedNormal = room.state.quickEndIntent === 'normal'
      && Number.isFinite(room.state.quickEndAcceptedElapsedMs)
      && room.state.quickEndAcceptedElapsedMs >= 0
      && room.state.quickEndAcceptedElapsedMs < durationMs;
    let effectiveReason = reason;
    let effectiveElapsedMs = time.elapsedMs;
    if (hasAcceptedNormal) {
      effectiveReason = 'normal';
      effectiveElapsedMs = room.state.quickEndAcceptedElapsedMs;
    } else if (room.state.quickEndIntent === 'normal' && reason === 'time_limit' && room.state.players.filter(p => p.alive).length <= 1) {
      effectiveReason = 'normal';
    } else if (time.elapsedMs >= durationMs) {
      effectiveReason = 'time_limit';
    }
    const beforeBalances = ledgerAudit.captureBalances(room.state);
    const candidate = globalThis.structuredClone(room.state);
    const result = quick.finalize(candidate, {reason: effectiveReason, elapsedMs: effectiveElapsedMs, endedAt: candidate.quick.startedAt + Math.floor(effectiveElapsedMs)});
    assertEconomy(candidate); routes.assertRoutes(candidate);
    if (ledgerAudit.isAuditEnabled()) {
      const audit = auditCandidate(beforeBalances, candidate, result.events, { actionId: `quick_finalize:${effectiveReason}`, source: 'quick_finalize', elapsedMs: effectiveElapsedMs });
      if (!audit.ok) throw new Error('LEDGER_AUDIT_FAILED: ' + audit.firstError);
    }
    candidate.revision++; room.state = candidate; appendEvents(room, result.events);
  }
  stopQuickTimers(room); room.actionClock.clear();
  return finalizeGame(room, room.state.quick.reason);
}

function installQuickClock(room, clock) {
  room.quickClock = clock;
  room.quickTimeProvider = { read: () => clock.read(), close: () => closeQuickGame(room, 'time_limit') };
  const setTimer = room.quickClockOptions?.setTimeout || setTimeout;
  const gameId = room.state.gameId;
  function heartbeat() {
    room.quickHeartbeat = null;
    if (room.quickClock !== clock || room.state?.gameId !== gameId || room.state.quick.status === 'closed') return;
    try { advanceRouteTime(room); } catch (err) { console.error('[quick-clock]', err); }
    if (room.state.quick.status === 'closed') return;
    room.clockRevision = (room.clockRevision || 0) + 1;
    const v3r = rulesSnapshot.getV3Rules(room.state);
    const phase = v3r ? rulesSnapshot.phaseAt(v3r, room.state.roundFlow?.index || 1, clock.read().elapsedMs) : null;
    io.to(`room:${room.code}`).emit('quickTimeUpdate', {...clock.read(),quickRevision:quick.REVISION,clockRevision:room.clockRevision,...(phase?{phase}:{})});
    room.quickHeartbeat = setTimer(heartbeat, 5000);
    room.quickHeartbeat?.unref?.();
  }
  room.quickHeartbeat = setTimer(heartbeat, 5000);
  room.quickHeartbeat?.unref?.();
}

function clearTimer(room, key) {
  if (key === 'action' && room.actionClock) room.actionClock.cancel();
  const t = room.timers.get(key);
  if (t) clearTimeout(t);
  room.timers.delete(key);
}

function defaultAction(room, phase) {
  const cur = room.state ? room.state.players[room.state.turnIndex] : null;
  switch (phase) {
    case 'route_choose': return {type:'route_expire',opportunityId:room.state.routeFlow.activeChoice.opportunityId};
    case 'opportunity_choose': return {type:'opportunity_expire',stageId:room.state.opportunityStage.stageId};
    case 'waiting_roll': return { type: require('./src/managementRules').modern(room.state)?'management_timeout':'roll_dice' };
    case 'frozen_turn': return { type: 'respond_frozen', decision: cur && cur.cash >= 5000 ? 'pay' : 'pass' };
    case 'jail_turn': return { type: 'respond_jail', decision: cur && cur.cash >= 15000 ? 'pay' : 'roll' };
    case 'buy': return { type: 'buy', decision: 'pass' };
    case 'buy_airport': return { type: 'buy_airport', decision: 'pass' };
    case 'build_decide': return { type: 'respond_build', decision: 'pass' };
    case 'buy_fundraise': return { type: 'buy_fundraise', decision: 'cancel' };
    case 'flight': return { type: 'flight', target: null };
    case 'stock': return { type: 'stock_done' };
    case 'auction_bid': return { type: 'auction_respond', decision: 'pass' };
    case 'direct_sale_ask': return { type: 'direct_sale_respond', decision: 'pass' };
    case 'trade_confirm': return { type: 'stock_transfer', accept: false };
    case 'self_rescue': return null;
    default: return null;
  }
}

function startTimer(room, newDecision = false) {
  const clock = room.actionClock || (room.actionClock = createActionClock());
  if (!room.state || room.state.phase === 'game_over') {
    clock.clear();
    return;
  }
  let totalBudget = null;
  if (quick.enabled(room.state)) {
    const time = room.quickClock.read(); totalBudget = time.totalRemainingMs;
    if (room.quickStockBudget) {
      if (hasDisconnectedAlive(room) && room.quickStockBudget.pausedAtElapsed === undefined) room.quickStockBudget.pausedAtElapsed = time.elapsedMs;
      if (!hasDisconnectedAlive(room) && room.quickStockBudget.pausedAtElapsed !== undefined) {
        room.quickStockBudget.elapsedDeadline += time.elapsedMs - room.quickStockBudget.pausedAtElapsed;
        delete room.quickStockBudget.pausedAtElapsed;
      }
    }
    const window = room.state.stockWindow;
    if (room.state.phase === 'stock' && window) {
      if (room.quickStockBudget?.windowId !== window.windowId || room.quickStockBudget?.gameId !== room.state.gameId) room.quickStockBudget = {gameId:room.state.gameId,windowId:window.windowId,elapsedDeadline:time.elapsedMs+Math.min(QUICK_STOCK_SECONDS*1000,totalBudget)};
      totalBudget = Math.min(totalBudget,Math.max(0,room.quickStockBudget.elapsedDeadline-(room.quickStockBudget.pausedAtElapsed ?? time.elapsedMs)));
    }
  }
  const result = clock.sync(room.state, (decisionId, key) => {
    if (!room.state || room.state.phase === 'game_over') return;
    if (clock.decisionId !== decisionId || clock.key !== key || clock.paused) return;
    actionDeadline(room);
  }, newDecision, totalBudget);
  if (hasDisconnectedAlive(room)) clock.pause();
  else if(clock.paused)clock.resume(()=>actionDeadline(room));
  if (result.changed) {
    io.to(`room:${room.code}`).emit('timerStarted', timerPayload(room));
  }
}

function timerPayload(room) {
  const c=room.actionClock;
  return {gameId:room.state.gameId,decisionId:c.decisionId,phase:c.phase,seconds:c.remainingSeconds(),paused:c.paused,...(c.untimed?{untimed:true}:{})};
}
function fingerprint(value) {
  if (Array.isArray(value)) return '['+value.map(fingerprint).join(',')+']';
  if (value&&typeof value==='object') return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+fingerprint(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
function appendEvents(room, events) {
  room.lastEvents=events;room.lastEventBase=room.eventSeq;
  for(const e of events){room.events.push({...e,id:room.eventSeq,ts:Date.now()});room.eventSeq++;}
  require('./src/turnExperience').update(room);
}
function assertEconomy(state) {
  if(state.ruleVersion!==2)return;
  stockInvestment.assert(state);
  require('./src/commercialCompetition').assert(state);
  for(const p of state.players){safe(p.cash);for(const n of Object.values(p.opportunities.usage))if(!Number.isSafeInteger(n)||n<0)throw new Error('机遇额度无效');}
  for(const c of Object.values(state.cities)){
    if(!Number.isSafeInteger(c.houseLevel)||c.houseLevel<0||c.houseLevel>4)throw new Error('房屋等级无效');
    for(const n of c.buildCosts){safe(n);if(n<0)throw new Error('建房成本无效');}
  }
  for(const st of Object.values(state.stocks)){
    for(const k of ['price','operatingPrice','dividendFund','roundRent']){safe(st[k]);if(st[k]<0)throw new Error('股票金额无效');}
    let total=0;for(const n of Object.values(st.holders)){if(!Number.isSafeInteger(n)||n<0)throw new Error('持股无效');total+=n;}
    if(total>20)throw new Error('持股超过发行量');
  }
}

function hasDisconnectedAlive(room) { return disconnectPolicy.blocked(room); }
function actionDeadline(room){
 const id=disconnectPolicy.actors(room.state)[0],rp=room.players.find(p=>p.id===id);
 const offline=disconnectPolicy.enabled(room.state)&&rp&&!rp.connected;
 const act=offline?disconnectPolicy.defaultAction(room,id,defaultAction):defaultAction(room,room.state.phase);
 if(act){if(offline)rp.offlineDefaulting=true;runAction(room,null,act,'timeout',offline?id:null);}
}

// Q1 supplies read(room) and close(room). This adapter owns no total clock or ranking.
function routeTime(room) {
  if (!routes.enabled(room.state) || room.state.gameMode !== 'quick') return {mode:'normal',elapsedMs:null,totalRemainingMs:null,closed:false};
  const provider = room.quickTimeProvider;
  if (typeof provider?.read !== 'function' || typeof provider?.close !== 'function') throw new Error('快速模式核心尚未就绪');
  const t = provider.read(room);
  if (t?.mode !== 'quick' || !Number.isFinite(t.elapsedMs) || t.elapsedMs < 0 || !Number.isFinite(t.totalRemainingMs) || t.totalRemainingMs < 0 || typeof t.closed !== 'boolean') throw new Error('快速模式时间无效');
  return {...t};
}
function closeRouteDeadline(room, time) {
  if (time.mode !== 'quick' || (!time.closed && time.elapsedMs < quickDurationMs(room))) return false;
  room.quickTimeProvider.close(room);
  if (room.state.status !== 'over' || room.state.phase !== 'game_over') throw new Error('快速封盘未完成');
  const cleared = routes.cancelRoutes(room.state, null, 'total_deadline');
  if (cleared.changed) {room.state.revision++;appendEvents(room,cleared.events);}
  emitGame(room);
  return true;
}
function advanceRouteTime(room) {
  if (!room.state || !routes.enabled(room.state) || room.state.phase === 'game_over') return false;
  const time = routeTime(room);
  if (closeRouteDeadline(room,time)) return true;
  if (time.mode !== 'quick') return false;
  const candidate = globalThis.structuredClone(room.state);
  const due = routes.markQuickDue(candidate,time);
  const rng = room.rng || createRng();
  const initialOpened = !hasDisconnectedAlive(room) && logic.safeQuickInitial(candidate, rng);
  const opened = hasDisconnectedAlive(room) || initialOpened ? {changed:false} : routes.tryOpenRouteChoice(candidate,candidate.players[candidate.turnIndex].id,rng,time);
  const warnings = [];
  if (quick.enabled(candidate)) {
    const v3r = rulesSnapshot.getV3Rules(candidate);
    if (v3r?.profileId === 'speed_s15') {
      if (time.elapsedMs >= 840000 && !candidate.quick.warnings.includes(14)) {
        candidate.quick.warnings.push(14);
        warnings.push({type:'log',kind:'quick_warning',remainingMinutes:1,text:'最后一分钟！到时按净资产封盘排名'});
      }
      if (time.elapsedMs >= 780000 && !candidate.quick.warnings.includes(13)) {
        candidate.quick.warnings.push(13);
        warnings.push({type:'log',kind:'quick_warning',remainingMinutes:2,text:'不再开启新的经营路线选择'});
      }
      for (const [atMs, mult] of v3r.rentStages || []) {
        if (atMs > 0 && time.elapsedMs >= atMs) {
          const key = 'rent_' + mult;
          if (!candidate.quick.warnings.includes(key)) {
            candidate.quick.warnings.push(key);
            warnings.push({type:'log',kind:'rent_stage_change',rentMultiplierPct:mult,text:'租金倍率调整至 ×' + (mult / 100).toFixed(2)});
          }
        }
      }
    } else {
      for (const [minute, remaining] of [[25,5],[28,2]]) {
        if (time.elapsedMs >= minute*60000 && !candidate.quick.warnings.includes(minute)) {
          candidate.quick.warnings.push(minute);
          warnings.push({type:'log',kind:'quick_warning',remainingMinutes:remaining,text:'剩余'+remaining+'分钟，到时按净资产排名'});
        }
      }
    }
  }
  if (!due.changed && !opened.changed && !initialOpened && !warnings.length) return false;
  routes.assertRoutes(candidate);
  if (closeRouteDeadline(room,routeTime(room))) return true;
  candidate.revision++;room.state=candidate;appendEvents(room,[...due.events,...warnings]);emitGame(room);
  return true;
}

function runBotDecision(room,id){
  const qt=routes.enabled(room.state)&&room.state.gameMode==='quick'?routeTime(room):null;
  const view=snapshot(room.state,id,room.actionClock.view(room.state.gameId),{timeContext:qt});
  let memory=room.botMemory.get(id);
  if(memory?.gameId!==view.gameId)memory={gameId:view.gameId,saleAttempts:[]};
  if(memory.decisionId!==view.decision.decisionId){memory.decisionId=view.decision.decisionId;memory.steps=0;memory.failures=0;}
  let action;
  try {
    if (qt) view.quickTime=qt;
    action=memory.failures?botPolicy.fallback(view,memory):botPolicy.choose(view,memory);
  }
  catch(err){console.error('[bot-policy]',id,err);action=botPolicy.fallback(view,memory);}
  if(!action){memory.blockedKey=room.state.gameId+'|'+room.actionClock.decisionId+'|'+id+'|'+room.state.actorRevision[id]+(stockInvestment.enabled(room.state)?'|'+room.state.revision:'');room.botMemory.set(id,memory);return;}
  memory.steps++;room.botMemory.set(id,memory);
  const envelope={...action,gameId:view.gameId,actionId:'bot:'+id+':'+view.revision+':'+memory.steps,decisionId:view.decision.decisionId,actorRevision:view.self.actorRevision};
  const internalSocket={[BOT_AUTH]:id,handshake:{auth:{clientRouteRevision:routes.REVISION,clientQuickRevision:quick.REVISION,stockInvestmentProtocol:2,managementEconomyProtocol:1,turnExperienceProtocol:1,rulesProtocol:rulesSnapshot.PROTOCOL_VERSION}},emit(){}};
  const result=runAction(room,internalSocket,envelope);
  if(result.ok){
    memory.failures=0;
    if(action.type==='sell_city')memory.saleAttempts.push(action.cityId);
    if(action.type==='stock_trade'){
      if(memory.windowId!==action.windowId){memory.windowId=action.windowId;memory.soldCityIds=[];}
      for(const order of action.orders)if(order.side==='sell'&&!memory.soldCityIds.includes(order.cityId))memory.soldCityIds.push(order.cityId);
    }
  }
  else {memory.failures++;if(memory.failures>=2)memory.blockedKey=room.state.gameId+'|'+room.actionClock.decisionId+'|'+id+'|'+room.state.actorRevision[id]+(stockInvestment.enabled(room.state)?'|'+room.state.revision:'');console.error('[bot-action]',id,action.type,result.error);}
}

function runAction(room, socket, rawAction, source = 'player', offlineActorId = null) {
  if (!room.state) return { ok: false, code:'OVER',error: '对局已结束' };
  const trustedBot=socket?.[BOT_AUTH];
  const authenticated = source==='player' ? room.players.find(p=>p.connected&&(trustedBot?p.kind==='bot'&&p.id===trustedBot:p.kind!=='bot'&&p.socketId===socket?.id)) : null;
  if(source==='player'&&!authenticated)return {ok:false,code:'IDENTITY',error:'连接身份已失效'};
  const v2=room.state.ruleVersion===2;
  let cache, print;
  if(v2&&source==='player'){
    room.successfulActions ||= new Map();
    cache=room.successfulActions.get(authenticated.id);
    print=fingerprint(rawAction);
    const remembered=cache?.get(rawAction?.actionId);
    if(remembered){if(remembered.print!==print)return {ok:false,code:'ACTION_ID',error:'同一操作身份不能更改内容'};return {...remembered.receipt};}
    if(routes.enabled(room.state) && socket.handshake?.auth?.clientRouteRevision !== routes.REVISION)return {ok:false,code:'UPDATE',error:'页面版本过旧，请刷新后重新连接'};
    if(quick.enabled(room.state) && socket.handshake?.auth?.clientQuickRevision !== quick.REVISION)return {ok:false,code:'UPDATE',error:'页面版本过旧，请刷新后重新连接'};
    if(stockInvestment.enabled(room.state)&&socket.handshake?.auth?.stockInvestmentProtocol!==2)return {ok:false,code:'UPDATE',error:'股票规则已升级，请更新页面后重连'};
    if(require('./src/managementEconomyRules').enabled(room.state)&&socket.handshake?.auth?.managementEconomyProtocol!==1)return {ok:false,code:'UPDATE',error:'经营规则已升级，请更新页面后重连'};
    if(require('./src/turnExperience').enabled(room.state)&&socket.handshake?.auth?.turnExperienceProtocol!==1)return {ok:false,code:'UPDATE',error:'回合体验已升级，请更新页面后重连'};
  }
  let timeContext;
  try {
    timeContext=routeTime(room);
    if(closeRouteDeadline(room,timeContext))return {ok:false,code:'OVER',error:'总时限已到，对局已结算'};
    if(timeContext.mode==='quick')advanceRouteTime(room);
  } catch(err) { return {ok:false,code:'TIME',error:err.message}; }
  if(v2&&source==='player'){
    if(room.state.phase==='game_over')return {ok:false,code:'OVER',error:'对局已结束'};
    const envelope=validateEnvelope(room.state,rawAction,authenticated.id,room.actionClock);
    if(!envelope.ok)return {ok:false,code:'STALE',error:envelope.error};
    if(room.actionClock.expired()){
      actionDeadline(room);
      return {ok:false,code:'EXPIRED',error:'操作时限已到，请查看当前状态'};
    }
  }
  if(room.state.phase==='game_over')return {ok:false,code:'OVER',error:'对局已结束'};
  // 任一存活玩家离线时冻结对局动作与决策时钟。
  if (hasDisconnectedAlive(room)) {
    const error = disconnectPolicy.enabled(room.state)?(room.state.phase==='self_rescue'?'等待离线玩家重连自救':'全员离线，个人决定暂停'):'有玩家掉线，对局暂停，等待重连';
    if (socket) socket.emit('error', { message: error });
    return { ok: false,code:'PAUSED', error };
  }
  const stockTime={now:Date.now(),decisionDeadline:room.actionClock.remainingMilliseconds()===null?null:Date.now()+room.actionClock.remainingMilliseconds(),quickDeadline:timeContext.mode==='quick'?Date.now()+timeContext.totalRemainingMs:Infinity};
  const normalized = normalizeAction(room.state, rawAction, {actorId:authenticated?.id||offlineActorId,source,timeContext,stockTime});
  if (!normalized.ok) {
    if (socket) socket.emit('error', { message: normalized.error });
    if(source==='player'&&['active_competition_bid','active_order','active_promote','active_stock_buy','active_build','remote_build'].includes(rawAction.type))emitGame(room);
    return { ok: false, error: normalized.error };
  }
  const allowedId = normalized.actorId;
  const allowedRp = playerByGameId(room, allowedId);
  const allowedSocketId = allowedRp ? allowedRp.socketId : null;
  if (source === 'player' && (!socket || (trustedBot?trustedBot!==allowedId:socket.id !== allowedSocketId))) {
    const error = '还没轮到你行动';
    if (socket) socket.emit('error', { message: error });
    return { ok: false, error };
  }
  const rng = room.rng || createRng();
  const beforeBalances = v2 ? ledgerAudit.captureBalances(room.state) : null;
  let res;
  let candidate;
  let auditResult = null;
  try {
    candidate = globalThis.structuredClone(room.state);
    res = logic.apply(candidate, normalized.action, rng, {actorId:normalized.actorId,source,timeContext,stockTime});
    assertEconomy(candidate);
    routes.assertRoutes(candidate);
  } catch (err) {
    const error = err.message || '操作异常，请重试';
    if (socket) socket.emit('error', { message: error });
    return { ok: false, error };
  }
  if (!res || res.rejected) {
    const error = '当前状态下无法执行该操作';
    if (socket) socket.emit('error', { message: error });
    return { ok: false, error };
  }
  const beforeJson = JSON.stringify(room.state);
  const afterState = res.state || candidate;
  if (JSON.stringify(afterState) === beforeJson) {
    const error = '操作未产生变化';
    if (socket) socket.emit('error', { message: error });
    return { ok: false, error };
  }
  if (v2 && ledgerAudit.isAuditEnabled()) {
    const auditFn = typeof room.ledgerAuditHook === 'function'
      ? (b, s, ev, ctx) => room.ledgerAuditHook(b, s, ev, ctx, auditCandidate)
      : auditCandidate;
    auditResult = auditFn(beforeBalances, afterState, res.events || [], {
      actionId: rawAction?.actionId || `${source}:${normalized.action.type}`,
      source: trustedBot ? 'bot' : offlineActorId ? 'offline' : source,
      elapsedMs: timeContext?.mode === 'quick' ? timeContext.elapsedMs : null,
    });
    if (!auditResult.ok) {
      const error = '账务审计未通过，已隔离本次候选变更: ' + (auditResult.firstError || auditResult.errors[0]);
      if (socket) socket.emit('error', { message: error });
      return { ok: false, code: 'LEDGER_AUDIT_FAILED', error, audit: auditResult };
    }
  }
  try {
    if(afterState.status!=='over'&&closeRouteDeadline(room,routeTime(room)))return {ok:false,code:'OVER',error:'总时限已到，未提交的选择已取消'};
  } catch(err) { return {ok:false,code:'TIME',error:err.message}; }
  if(source==='player' && routes.enabled(room.state) && room.state.phase==='route_choose' && room.actionClock.expired()){
    runAction(room,null,defaultAction(room,'route_choose'),'timeout');
    return {ok:false,code:'EXPIRED',error:'选择时限已到，保留原经营路线'};
  }
  room.state = afterState;
  room.replayMetadata={action:normalized.action,actorId:normalized.actorId||null,source:trustedBot?'bot':offlineActorId?'offline':source,timeContext};
  if(v2){room.state.revision++;if(normalized.actorId)room.state.actorRevision[normalized.actorId]++;}
  appendEvents(room, [...(res.events||[]),...(offlineActorId?[{type:'log',kind:'offline_default',playerId:offlineActorId,text:room.players.find(p=>p.id===offlineActorId).name+' 离线，已执行保守默认操作'}]:[])]);
  emitGame(room, normalized.action.type === 'auction_respond' || normalized.action.type === 'direct_sale_respond');
  const receipt=v2?{ok:true,gameId:room.state.gameId,actionId:rawAction.actionId||null,revision:room.state.revision,actorRevision:room.state.actorRevision[normalized.actorId]??null,decisionId:room.actionClock.decisionId,...(res.routeResult?{routeResult:res.routeResult}:{})}:{ok:true};
  if(cache||v2&&source==='player'){
    if(!cache){cache=new Map();room.successfulActions.set(authenticated.id,cache);}
    cache.set(rawAction.actionId,{print,receipt});while(cache.size>128)cache.delete(cache.keys().next().value);
  }
  return receipt;
}

function playerByGameId(room, pid) {
  return room.players.find((p) => p.id === pid);
}

function syncSocketIds(room) {
  // 将对局玩家与房间成员按 id 对应，更新 socketId
  if (!room.state) return;
  for (const gp of room.state.players) {
    const rp = playerByGameId(room, gp.id);
    if (rp) gp.socketId = rp.socketId;
  }
}

function syncStockOffers(room){
 if(!stockInvestment.enabled(room.state))return;
 for(const p of room.state.players)p.connected=room.players.find(r=>r.id===p.id)?.connected!==false;
 const events=[];if(stockOffers.sweep(room.state,Date.now(),events)){room.state.revision++;appendEvents(room,events);}
 clearTimeout(room.stockOfferTimer);room.stockOfferTimer=null;
 const due=room.state.stockOffers.filter(o=>o.status==='pending').map(o=>o.expiresAt);
 if(due.length){room.stockOfferTimer=setTimeout(()=>{if(rooms.get(room.code)===room)emitGame(room);},Math.max(1,Math.min(...due)-Date.now()));room.stockOfferTimer.unref?.();}
}

function safeHandler(fn) {
  return (...args) => {
    try { fn(...args); } catch (err) { console.error('[socket] 回调异常:', err); }
  };
}

io.on('connection', (socket) => {
  socket.on('setRoomMode', safeHandler((data, cb) => {
    const room = [...rooms.values()].find(r => r.players.some(p => p.connected && p.socketId === socket.id));
    if (!room || room.hostId !== socket.id) return cb?.({ok:false,error:'只有房主能设置模式'});
    if (room.state && room.state.phase !== 'game_over') return cb?.({ok:false,error:'对局中不能修改模式'});
    if (data?.expectedSettingsRevision !== undefined && data.expectedSettingsRevision !== (room.settingsRevision || 0)) {
      return cb?.({ok:false,code:'STALE_SETTINGS',error:'房间设置已变更，请刷新后再试'});
    }
    if (data?.profileId !== undefined && data.profileId !== null) {
      if (!rulesSnapshot.isProfileEnabled(data.profileId, process.env, room.code)) {
        return cb?.({ok:false,code:'PROFILE_UNAVAILABLE',error:'该模式当前未对本房间开放'});
      }
      const def = rulesSnapshot.PROFILE_DEFS[data.profileId];
      if (!def) return cb?.({ok:false,code:'PROFILE_UNAVAILABLE',error:'模式档案无效'});
      if (data.gameMode && data.gameMode !== def.gameMode) {
        return cb?.({ok:false,error:'模式与规则档案不一致'});
      }
      if (room.profileId !== data.profileId || room.gameMode !== def.gameMode) {
        room.profileId = data.profileId;
        room.gameMode = def.gameMode;
        room.settingsRevision = (room.settingsRevision || 0) + 1;
        for (const p of room.players) if (p.kind !== 'bot' && p.socketId !== room.hostId) p.readyRevision = -1;
      }
      emitRoom(room);
      return cb?.({ok:true,gameMode:room.gameMode,profileId:room.profileId,settingsRevision:room.settingsRevision});
    }
    if (!['normal','quick'].includes(data?.gameMode)) return cb?.({ok:false,error:'模式无效'});
    if (room.gameMode !== data.gameMode || room.profileId !== null) {
      room.gameMode = data.gameMode;
      room.profileId = null;
      room.settingsRevision = (room.settingsRevision || 0) + 1;
      for (const p of room.players) if (p.kind !== 'bot' && p.socketId !== room.hostId) p.readyRevision = -1;
    }
    emitRoom(room); cb?.({ok:true,gameMode:room.gameMode,profileId:room.profileId,settingsRevision:room.settingsRevision});
  }));
  socket.on('setRoomReady', safeHandler((data, cb) => {
    const room = [...rooms.values()].find(r => r.players.some(p => p.connected && p.socketId === socket.id));
    if (!room) return cb?.({ok:false,error:'不在房间内'});
    if (room.state && room.state.phase !== 'game_over') return cb?.({ok:false,error:'对局已开始'});
    const player = room.players.find(p => p.socketId === socket.id);
    if (!player || player.kind === 'bot') return cb?.({ok:false,error:'席位无效'});
    if (data?.settingsRevision !== (room.settingsRevision || 0)) {
      return cb?.({ok:false,code:'STALE_SETTINGS',error:'房间模式已变更，请重新确认'});
    }
    player.readyRevision = data.ready ? (room.settingsRevision || 0) : -1;
    emitRoom(room);
    cb?.({ok:true,readyRevision:player.readyRevision,settingsRevision:room.settingsRevision || 0});
  }));
  socket.on('createRoom', safeHandler((data, cb) => {
    const name = String(data && data.name || '玩家').slice(0, 12);
    const existing = [...rooms.values()].find(r => r.players.some(p => p.socketId === socket.id));
    if (existing) {
      const player = existing.players.find(p => p.socketId === socket.id);
      if (existing.state || player.name !== name) return cb && cb({ ok: false, error: '你已在房间中，请先退出当前房间' });
      cb && cb({ ok: true, roomCode: existing.code });
      emitRoom(existing);
      return;
    }
    const room = makeRoom(socket, name);
    cb && cb({ ok: true, roomCode: room.code });
    emitRoom(room);
  }));

  for(const event of ['addBot','removeBot'])socket.on(event,safeHandler((data,cb)=>{
    const room=[...rooms.values()].find(r=>r.players.some(p=>p.kind!=='bot'&&p.socketId===socket.id));
    if(!room||room.hostId!==socket.id)return cb?.({ok:false,error:'仅房主可管理电脑玩家'});
    if(room.state&&room.state.phase!=='game_over')return cb?.({ok:false,error:'对局中不能增减电脑玩家'});
    if(event==='addBot'){
      if(room.players.length>=4)return cb?.({ok:false,error:'房间已满'});
      let index=1;while(room.players.some(p=>p.name==='电脑玩家'+index))index++;
      room.players.push({kind:'bot',id:'p'+room.players.length,name:'电脑玩家'+index,seat:room.players.length,connected:true,socketId:null,token:null});
    }else{
      const index=room.players.findIndex(p=>p.kind==='bot'&&p.id===data?.playerId);
      if(index<0)return cb?.({ok:false,error:'电脑座位已变化'});
      room.players.splice(index,1);
    }
    room.players.forEach((p,i)=>{p.id='p'+i;p.seat=i;});
    emitRoom(room);cb?.({ok:true});
  }));

  socket.on('joinRoom', safeHandler((data, cb) => {
    const code = String(data && data.roomCode || '').trim();
    const room = rooms.get(code);
    if (!room) return cb && cb({ ok: false, error: '房间不存在' });
    if (room.state) return cb && cb({ ok: false, error: '对局已开始' });
    if (room.players.length >= 4) return cb && cb({ ok: false, error: '房间已满' });
    const name = String(data.name || '玩家').slice(0, 12);
    if (room.players.some((x) => x.name === name)) return cb && cb({ ok: false, error: '该昵称已被使用，请换一个昵称' });
    const p = { socketId: socket.id, id: `p${room.players.length}`, name, seat: room.players.length, connected: true, token: null };
    issueToken(socket, p);
    room.players.push(p);
    touchRoom(room);
    socket.join(`room:${code}`);
    cb && cb({ ok: true, roomCode: code });
    emitRoom(room);
  }));

  socket.on('reconnect', safeHandler((data, cb) => {
    const code = String(data && data.roomCode || '').trim();
    const room = rooms.get(code);
    if (!room) return cb && cb({ ok: false, error: '房间不存在' });
    const rp = room.players.find((p) => p.kind!=='bot' && p.token && p.name === data.name && p.token === data.token);
    if (!rp) return cb && cb({ ok: false, error: '重连校验失败' });
    if(require('./src/turnExperience').enabled(room.state)&&socket.handshake?.auth?.turnExperienceProtocol!==1)return cb&&cb({ok:false,code:'UPDATE',error:'回合体验已升级，请更新页面后重连'});
    const oldSocketId = rp.socketId;
    // 令牌有效但旧连接仍标记在线（网络抖动自动重连、快速刷新竞态等）：
    // 先接管身份，再强制断开旧连接（顺序不可颠倒，否则旧连接的 disconnect 会误处理本玩家）
    const oldSock = rp.connected && oldSocketId !== socket.id ? io.sockets.sockets.get(oldSocketId) : null;
    rp.socketId = socket.id;
    rp.connected = true;
    rp.offlineDefaulting = false;
    rp.token = null;
    touchRoom(room);
    socket.join(`room:${code}`);
    if (oldSock) oldSock.disconnect(true);
    issueToken(socket, rp);
    if (room.hostId === oldSocketId) {
      room.hostId = socket.id;
      clearTimeout(room.hostTimer);
      room.hostTimer = null;
    }
    syncSocketIds(room);
    if(room.state && routes.enabled(room.state))advanceRouteTime(room);
    if (room.state && !hasDisconnectedAlive(room) && room.actionClock) {
      if (quick.enabled(room.state) && room.state.phase !== 'game_over') startTimer(room);
      if (room.actionClock.resume(() => {
        if (!room.state || room.state.phase === 'game_over') return;
        actionDeadline(room);
      })) {
        io.to(`room:${room.code}`).emit('timerStarted', timerPayload(room));
      }
    }
    cb && cb({ ok: true, roomCode: code });
    emitRoom(room);
    emitGame(room);
    if (room.gameRecord) socket.emit('gameRecord',room.gameRecord);
  }));

  socket.on('startGame', safeHandler((data, cb) => {
    const room = [...rooms.values()].find((r) => r.players.some((p) => p.socketId === socket.id));
    if (!room) return cb && cb({ ok: false, error: '不在房间内' });
    if (room.hostId !== socket.id) return cb && cb({ ok: false, error: '只有房主能开始' });
    if (room.players.length < 2) return cb && cb({ ok: false, error: '至少需要 2 名玩家' });
    if (room.state && room.state.phase !== 'game_over') return cb && cb({ ok: false, error: '对局已开始' });
    const mode = room.gameMode || 'normal';
    const profileId = room.profileId || null;
    if(data?.gameMode !== undefined && data.gameMode !== mode)return cb && cb({ok:false,error:'模式与房间配置不一致，请核对后开始'});
    if(data?.profileId !== undefined && data.profileId !== profileId)return cb && cb({ok:false,code:'STALE_SETTINGS',error:'规则档案与房间配置不一致，请核对后开始'});
    if(data?.settingsRevision !== undefined && data.settingsRevision !== (room.settingsRevision || 0))return cb && cb({ok:false,code:'STALE_SETTINGS',error:'房间设置已变更，请刷新后开始'});
    if(profileId){
      if(!rulesSnapshot.isProfileEnabled(profileId, process.env, room.code))return cb && cb({ok:false,code:'PROFILE_UNAVAILABLE',error:'该模式当前未开放'});
      if(room.players.filter(p=>p.kind!=='bot').some(p=>io.sockets.sockets.get(p.socketId)?.handshake.auth?.rulesProtocol!==rulesSnapshot.PROTOCOL_VERSION))return cb && cb({ok:false,code:'CLIENT_UPDATE_REQUIRED',error:'请所有玩家更新页面后再开始V3规则局'});
      const rev = room.settingsRevision || 0;
      if(room.players.filter(p=>p.kind!=='bot'&&p.socketId!==room.hostId).some(p=>p.readyRevision!==rev))return cb && cb({ok:false,code:'NOT_READY',error:'请等待其他玩家确认当前模式准备状态'});
    }
    if(room.players.filter(p=>p.kind!=='bot').some(p=>!p.connected || io.sockets.sockets.get(p.socketId)?.handshake.auth?.clientRouteRevision !== routes.REVISION))return cb && cb({ok:false,error:'请所有玩家刷新页面并连接后再开始'});
    if(mode==='quick' && room.players.filter(p=>p.kind!=='bot').some(p=>io.sockets.sockets.get(p.socketId)?.handshake.auth?.clientQuickRevision !== quick.REVISION))return cb && cb({ok:false,error:'快速模式需要所有玩家刷新页面后再开始'});
    if(room.players.filter(p=>p.kind!=='bot').some(p=>io.sockets.sockets.get(p.socketId)?.handshake.auth?.stockInvestmentProtocol!==2))return cb&&cb({ok:false,error:'股票规则已升级，请所有玩家更新页面后再开始'});
    if(room.players.filter(p=>p.kind!=='bot').some(p=>io.sockets.sockets.get(p.socketId)?.handshake.auth?.managementEconomyProtocol!==1))return cb&&cb({ok:false,error:'经营规则已升级，请所有玩家更新页面后再开始'});
    if(room.players.filter(p=>p.kind!=='bot').some(p=>io.sockets.sockets.get(p.socketId)?.handshake.auth?.turnExperienceProtocol!==1))return cb&&cb({ok:false,error:'回合体验已升级，请所有玩家更新页面后再开始'});
    const startedAt = Date.now();
    const candidate = createGameState(room.code, room.players.map(p=>p.name), 2, {...NEW_GAME_ECONOMY,gameMode:mode,...(profileId?{profileId}:{}),...(mode==='quick'?{quickRevision:quick.REVISION,startedAt}:{})});
    let clock = null;
    if (mode==='quick') {
      const v3r = rulesSnapshot.getV3Rules(candidate);
      const clockOpts = {...room.quickClockOptions,...(v3r?{durationMs:v3r.durationMs,nodes:rulesSnapshot.quickNodesFor(v3r)}:{}),onAdvance: time => {
        if (room.quickClock !== clock || room.state?.gameId !== time.gameId) return;
        try { advanceRouteTime(room); } catch(err) { console.error('[quick-clock]',err); }
      }};
      clock = createQuickClock(clockOpts);
      clock.start(candidate.gameId,startedAt);
    }
    candidate.startedAt = startedAt;
    try {
      resetDeck(candidate, room.rng || createRng());
      if (clock) routes.markQuickDue(candidate,clock.read());
      opportunities.beginOpportunityStage(candidate,1,{kind:'start'},room.rng||createRng());
    } catch (err) { clock?.stop(); return cb?.({ok:false,error:err.message}); }
    clearTimer(room, 'action');
    if (room.actionClock) room.actionClock.clear();
    stopQuickTimers(room);
    botScheduler.stop(room);room.botMemory=new Map();
    room.quickClock = null; room.quickTimeProvider = null;
    room.quickStockBudget = null;
    room.state = candidate;
    if (clock) installQuickClock(room,clock);
    room.players.forEach((p, i) => {
      room.state.players[i].socketId = p.socketId;
      room.state.players[i].kind = p.kind||'human';
    });
    room.experienceCache=null;room.events=[];room.lastEvents=[];room.eventSeq=0;room.lastEventBase=0;room.gameRecord=null;room.successfulActions=new Map();
    cb && cb({ ok: true });
    emitRoom(room);
    emitGame(room);
  }));

  socket.on('action', safeHandler((action, cb) => {
    const room = [...rooms.values()].find((r) => r.players.some((p) => p.socketId === socket.id));
    if (!room) return cb && cb({ ok: false, error: '不在房间内' });
    const result = runAction(room, socket, action);
    cb && cb(result);
  }));

  socket.on('disconnect', () => {
    for (const room of rooms.values()) {
      const rp = room.players.find((p) => p.socketId === socket.id);
      if (!rp) continue;
      rp.connected = false;
      if (room.state && hasDisconnectedAlive(room) && room.actionClock) {
        if (room.actionClock.pause()) {
          io.to(`room:${room.code}`).emit('timerStarted', timerPayload(room));
        }
      }
      // 全部玩家离线时开始记录闲置时间，供房间清扫器清理
      if (room.players.filter(p=>p.kind!=='bot').every((p) => !p.connected)) room.idleSince = room.idleSince || Date.now();
      // 房主掉线：大厅或对局已结束时立即转移；对局进行中按 spec 等 10 分钟
      if (room.hostId === socket.id && room.players.filter((p) => p.kind!=='bot'&&p.connected).length > 0) {
        clearTimeout(room.hostTimer);
        room.hostTimer = null;
        const immediate = !room.state || room.state.phase === 'game_over';
        if (immediate) {
          const next = room.players.find((p) => p.kind!=='bot'&&p.connected);
          if (next) room.hostId = next.socketId;
        } else {
          room.hostTimer = setTimeout(() => {
            const next = room.players.find((p) => p.kind!=='bot'&&p.connected);
            if (next) {
              room.hostId = next.socketId;
              emitRoom(room);
            }
          }, HOST_TRANSFER_MS);
        }
      }
      emitRoom(room);
      if (room.state) {
        // 对局暂停：广播等待提示（前端据 connected 显示）
        emitGame(room);
      }
      return;
    }
  });

  socket.on('disbandRoom', safeHandler((data, cb) => {
    const room = [...rooms.values()].find((r) => r.players.some((p) => p.socketId === socket.id));
    if (!room) return cb && cb({ ok: false });
    if (room.hostId !== socket.id && room.state) return cb && cb({ ok: false, error: '仅房主可解散' });
    if (room.state && room.state.phase !== 'game_over') {
      if (quick.enabled(room.state)) {
        closeQuickGame(room,'disband'); emitGame(room); return cb?.({ok:true});
      }
      if(room.state.ruleVersion===2) finalizeGame(room,'disband');
      // 按总资产排名结算
      const rank = room.state.players.slice().sort((a, b) => totalAssets(room.state, b) - totalAssets(room.state, a));
      room.state.rank = rank.map((p) => p.id);
      room.state.winner = room.state.rank[0] || null;
      room.state.status = 'over';
      room.state.phase = 'game_over';
      finalizeGame(room, 'disband');
      emitGame(room);
    }
    cb && cb({ ok: true });
  }));
});

function totalAssets(state, player) {
  if(state.ruleVersion===2)return assetSummary(state,player.id).total;
  let cash = player.cash;
  for (const cityId of player.cities) cash += logic.cityTotalValue(state.cities[cityId]);
  cash += (player.airports || []).length * 15000;
  for (const cityId of Object.keys(state.stocks)) cash += (state.stocks[cityId].holders[player.id] || 0) * state.stocks[cityId].price;
  return cash;
}

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('环球大亨运行于 http://localhost:' + PORT);
  });
  setInterval(() => sweepRooms(), SWEEP_INTERVAL_MS);
}

module.exports = { defaultAction, app, server, io, rooms, totalAssets, shouldSweepRoom, sweepRooms, runAction, startTimer, emitGame, finalizeGame, assertEconomy, advanceRouteTime, closeQuickGame, stopQuickTimers, auditCandidate, runBotDecision };
