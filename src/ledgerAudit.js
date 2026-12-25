'use strict';

// Independent cash and bank conservation audit for V3.0 phase 1 (W2 / A04 / C2).
// Verifies every entry independently without inferring bank flow from player totals.

function isAuditEnabled(env = process.env) {
  const flag = String(env?.V3_LEDGER_AUDIT ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off' || flag === 'no') return false;
  if (flag === '1' || flag === 'true' || flag === 'on' || flag === 'yes') return true;
  return String(env?.NODE_ENV ?? '').trim().toLowerCase() !== 'production';
}

function captureBalances(state) {
  const out = {};
  for (const p of state?.players || []) out[p.id] = p.cash;
  return out;
}

function nextSeq(state) {
  state.ledgerSeq = (state.ledgerSeq || 0) + 1;
  return state.ledgerSeq;
}

function makeLedgerEntry(state, {
  type,
  from,
  to,
  amount,
  assetId = null,
  settlementId = null,
  settlementSeq = null,
  subSeq = null,
  actionId = null,
  ruleDigest = null,
  phase = null,
  roundIndex = null,
  elapsedMs = null,
  isCash = true,
}) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  if (typeof from !== 'string' || !from || typeof to !== 'string' || !to) return null;
  const seq = Number.isSafeInteger(settlementSeq) ? settlementSeq : (state.settlementSeq || 0);
  const sSeq = Number.isSafeInteger(subSeq) ? subSeq : nextSeq(state);
  const sid = settlementId || `${state.gameId || state.roomCode}:money:${seq}`;
  return {
    roomCode: state.roomCode || null,
    gameId: state.gameId || null,
    actionId: actionId || null,
    settlementSeq: seq,
    subSeq: sSeq,
    eventId: `${sid}:sub:${sSeq}`,
    ruleDigest: ruleDigest ?? state.rulesSnapshot?.digest ?? null,
    phase: phase ?? state.phase ?? null,
    roundIndex: roundIndex ?? state.roundFlow?.index ?? null,
    elapsedMs: Number.isFinite(elapsedMs) ? elapsedMs : (state.quick?.elapsedMs ?? null),
    ...(isCash === false ? { isCash: false } : {}),
    type,
    from,
    to,
    assetId: assetId || null,
    amount,
  };
}

function attachLedgerEntry(state, event, spec) {
  const entry = makeLedgerEntry(state, {
    ...spec,
    settlementId: spec.settlementId || event.settlementId || null,
    subSeq: null,
  });
  if (!entry) return null;
  event.ledgerEntries ||= [];
  event.ledgerEntries.push(entry);
  return entry;
}

function pushLedgerEvent(state, events, event, specs) {
  const list = Array.isArray(specs) ? specs : [specs];
  for (const spec of list) if (spec) attachLedgerEntry(state, event, spec);
  events.push(event);
  return event;
}

function enrichLedgerEntries(events, ctx = {}) {
  const out = [];
  for (const e of events || []) {
    if (!Array.isArray(e?.ledgerEntries)) continue;
    for (const raw of e.ledgerEntries) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = { ...raw };
      if (ctx.roomCode && !entry.roomCode) entry.roomCode = ctx.roomCode;
      if (ctx.gameId && !entry.gameId) entry.gameId = ctx.gameId;
      if (ctx.actionId && !entry.actionId) entry.actionId = ctx.actionId;
      if (ctx.source && !entry.source) entry.source = ctx.source;
      if (ctx.ruleDigest && !entry.ruleDigest) entry.ruleDigest = ctx.ruleDigest;
      if (Number.isSafeInteger(ctx.roundIndex) && !Number.isSafeInteger(entry.roundIndex)) entry.roundIndex = ctx.roundIndex;
      if (Number.isFinite(ctx.elapsedMs) && !Number.isFinite(entry.elapsedMs)) entry.elapsedMs = ctx.elapsedMs;
      out.push(entry);
    }
  }
  return out;
}

function auditLedger(beforeBalances, afterBalances, entries) {
  const errors = [];
  if (!Array.isArray(entries)) {
    return { ok: false, errors: ['账本分录必须是数组'], firstError: '账本分录必须是数组', entryCount: 0, byCategory: {}, byAsset: {} };
  }

  const expectedDelta = new Map();
  const seenEventIds = new Set();
  const byCategory = {};
  const byAsset = {};
  const bankOutflow = { total: 0 };
  const bankInflow = { total: 0 };
  const debtWaived = { total: 0 };

  for (const id of new Set([...Object.keys(beforeBalances || {}), ...Object.keys(afterBalances || {})])) {
    expectedDelta.set(id, 0);
  }

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object') { errors.push(`分录[${i}]无效`); continue; }
    const ctx = [
      e.gameId ? `game=${e.gameId}` : '',
      e.actionId ? `action=${e.actionId}` : '',
      e.eventId ? `event=${e.eventId}` : '',
      e.type ? `type=${e.type}` : '',
      e.assetId ? `asset=${e.assetId}` : '',
    ].filter(Boolean).join(' ');
    if (e.eventId) {
      if (seenEventIds.has(e.eventId)) errors.push(`重复分录 ${ctx || 'eventId=' + e.eventId}`);
      seenEventIds.add(e.eventId);
    }
    if (!Number.isSafeInteger(e.amount) || e.amount < 0) {
      errors.push(`分录[${i}]${ctx ? ' ' + ctx : ''} 金额必须是非负整数: ${e.amount}`);
      continue;
    }
    if (typeof e.from !== 'string' || !e.from || typeof e.to !== 'string' || !e.to) {
      errors.push(`分录[${i}]${ctx ? ' ' + ctx : ''} 缺少付款方或收款方`);
      continue;
    }
    if (e.isCash === false && e.type === 'debt_waiver') {
      debtWaived.total += e.amount;
      expectedDelta.set(e.to, (expectedDelta.get(e.to) || 0) + e.amount);
    } else {
      if (e.from === 'bank') bankOutflow.total += e.amount;
      else expectedDelta.set(e.from, (expectedDelta.get(e.from) || 0) - e.amount);

      if (e.to === 'bank') bankInflow.total += e.amount;
      else expectedDelta.set(e.to, (expectedDelta.get(e.to) || 0) + e.amount);
    }

    const cat = e.type || 'unknown';
    byCategory[cat] ||= { count: 0, amount: 0 };
    byCategory[cat].count += 1;
    byCategory[cat].amount += e.amount;

    const asset = e.assetId || 'cash';
    byAsset[asset] ||= { count: 0, amount: 0 };
    byAsset[asset].count += 1;
    byAsset[asset].amount += e.amount;
  }

  let playerNetSum = 0;
  for (const [id, exp] of expectedDelta.entries()) {
    const before = beforeBalances?.[id];
    const after = afterBalances?.[id];
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after)) {
      errors.push(`玩家 ${id} 缺少有效前后余额`);
      continue;
    }
    const actual = after - before;
    playerNetSum += actual;
    if (actual !== exp) {
      errors.push(`玩家 ${id} 余额不平: 实际变化 ${actual}，分录预期 ${exp}，差额 ${actual - exp}`);
    }
  }

  const bankNet = bankInflow.total - bankOutflow.total;
  if (playerNetSum + bankNet - debtWaived.total !== 0) {
    errors.push(`系统资金不守恒: 玩家净变化 ${playerNetSum} + 银行净变化 ${bankNet} - 债务免除 ${debtWaived.total} = ${playerNetSum + bankNet - debtWaived.total}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    firstError: errors[0] || null,
    playerNetSum,
    bankNet,
    bankInflow: bankInflow.total,
    bankOutflow: bankOutflow.total,
    debtWaived: debtWaived.total,
    entryCount: entries.length,
    byCategory,
    byAsset,
  };
}

module.exports = {
  isAuditEnabled,
  captureBalances,
  makeLedgerEntry,
  attachLedgerEntry,
  pushLedgerEvent,
  enrichLedgerEntries,
  auditLedger,
};
