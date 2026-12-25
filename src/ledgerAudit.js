'use strict';

// Independent cash and bank conservation audit for V3.0 phase 1 (W2 / A04).
// Verifies every entry independently without inferring bank flow from player totals.

function auditLedger(beforeBalances, afterBalances, entries) {
  const errors = [];
  if (!Array.isArray(entries)) return { ok: false, errors: ['账本分录必须是数组'] };

  const expectedDelta = new Map();
  const seenEventIds = new Set();
  const bankOutflow = { total: 0 };
  const bankInflow = { total: 0 };

  for (const id of new Set([...Object.keys(beforeBalances || {}), ...Object.keys(afterBalances || {})])) {
    expectedDelta.set(id, 0);
  }

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object') { errors.push(`分录[${i}]无效`); continue; }
    const ctx = [e.gameId ? `game=${e.gameId}` : '', e.actionId ? `action=${e.actionId}` : '', e.eventId ? `event=${e.eventId}` : ''].filter(Boolean).join(' ');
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
    if (e.from === 'bank') bankOutflow.total += e.amount;
    else expectedDelta.set(e.from, (expectedDelta.get(e.from) || 0) - e.amount);

    if (e.to === 'bank') bankInflow.total += e.amount;
    else expectedDelta.set(e.to, (expectedDelta.get(e.to) || 0) + e.amount);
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
  if (playerNetSum + bankNet !== 0) {
    errors.push(`系统资金不守恒: 玩家净变化 ${playerNetSum} + 银行净变化 ${bankNet} = ${playerNetSum + bankNet}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    playerNetSum,
    bankNet,
    bankInflow: bankInflow.total,
    bankOutflow: bankOutflow.total,
  };
}

module.exports = { auditLedger };
