'use strict';

const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;
const PROTOCOL_VERSION = 1;

const PROFILE_DEFS = Object.freeze({
  classic_g: Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    profileId: 'classic_g',
    label: '经典模式 G',
    shortLabel: '经典 G',
    gameMode: 'normal',
    revision: 'v3-classic-1',
    durationMs: null,
    winCondition: 'last_survivor',
    stock: Object.freeze({
      basePct: 12,
      rentalPct: 20,
      bankPct: null,
      exitPct: 90,
      clearPct: 50,
      windowRounds: 3,
      ownerCap: 2,
      otherCap: 4,
      totalShares: 10,
      transferFeePct: 2,
    }),
    bankTiers: Object.freeze([
      Object.freeze([1, 30]),
      Object.freeze([41, 25]),
      Object.freeze([81, 15]),
      Object.freeze([121, 10]),
    ]),
    bankTierLabels: Object.freeze({
      1: '繁荣期',
      41: '发展期',
      81: '成熟期',
      121: '整合期',
    }),
    building: Object.freeze({
      standardPct: 60,
      remotePct: Object.freeze([150, 200, 300, 350]),
      floorPct: 150,
      cooldownLaps: 3,
      maxLevel: 4,
      maxBuildPerLanding: 1,
    }),
    mortgage: Object.freeze({
      ratePct: 50,
      interestPct: 5,
      stockFactorPct: 80,
    }),
    rentStages: null,
    useRegionRentNews: true,
    opportunityMs: null,
    routeMs: null,
    choiceCutoffMs: null,
    lastMinuteMs: null,
    decisionMs: null,
  }),
  quick_qb: Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    profileId: 'quick_qb',
    label: '快速模式 30分钟 QB',
    shortLabel: '快速 QB',
    gameMode: 'quick',
    revision: 'v3-quick-1',
    durationMs: 1800000,
    winCondition: 'last_or_net_assets',
    stock: Object.freeze({
      basePct: 12,
      rentalPct: 20,
      bankPct: 10,
      exitPct: 90,
      clearPct: 50,
      windowRounds: 3,
      ownerCap: 2,
      otherCap: 4,
      totalShares: 10,
      transferFeePct: 2,
    }),
    bankTiers: null,
    bankTierLabels: null,
    building: Object.freeze({
      standardPct: 60,
      remotePct: Object.freeze([150, 200, 300, 350]),
      floorPct: 150,
      cooldownLaps: 3,
      maxLevel: 4,
      maxBuildPerLanding: 1,
    }),
    mortgage: Object.freeze({
      ratePct: 50,
      interestPct: 5,
      stockFactorPct: 80,
    }),
    rentStages: null,
    useRegionRentNews: true,
    opportunityMs: Object.freeze([0, 300000, 600000]),
    routeMs: Object.freeze([900000, 1320000]),
    choiceCutoffMs: 1680000,
    lastMinuteMs: 1500000,
    decisionMs: Object.freeze({
      waiting_roll: 45000,
      frozen_turn: 45000,
      jail_turn: 45000,
      buy: 20000,
      buy_airport: 20000,
      build_decide: 20000,
      auction_bid: 20000,
      stock: 60000,
      route_choose: 60000,
      opportunity_choose: 60000,
      self_rescue: null,
      default: 20000,
    }),
  }),
  speed_s15: Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    profileId: 'speed_s15',
    label: '极速试玩 15分钟 S15',
    shortLabel: '极速试玩 S15',
    gameMode: 'quick',
    revision: 'v3-speed-1',
    durationMs: 900000,
    winCondition: 'last_or_net_assets',
    stock: Object.freeze({
      basePct: 10,
      rentalPct: 30,
      bankPct: 15,
      exitPct: 95,
      clearPct: 50,
      windowRounds: 2,
      ownerCap: 2,
      otherCap: 4,
      totalShares: 10,
      transferFeePct: 2,
    }),
    bankTiers: null,
    bankTierLabels: null,
    building: Object.freeze({
      standardPct: 45,
      remotePct: Object.freeze([125, 150, 175, 200]),
      floorPct: 125,
      cooldownLaps: 1,
      maxLevel: 4,
      maxBuildPerLanding: 1,
    }),
    mortgage: Object.freeze({
      ratePct: 50,
      interestPct: 5,
      stockFactorPct: 80,
    }),
    rentStages: Object.freeze([
      Object.freeze([0, 100]),
      Object.freeze([180000, 110]),
      Object.freeze([480000, 130]),
      Object.freeze([720000, 150]),
    ]),
    useRegionRentNews: false,
    opportunityMs: Object.freeze([0, 180000, 360000]),
    routeMs: Object.freeze([540000, 720000]),
    choiceCutoffMs: 780000,
    lastMinuteMs: 840000,
    decisionMs: Object.freeze({
      waiting_roll: 12000,
      frozen_turn: 12000,
      jail_turn: 12000,
      buy: 10000,
      buy_airport: 10000,
      build_decide: 10000,
      auction_bid: 8000,
      stock: 60000,
      route_choose: 60000,
      opportunity_choose: 60000,
      self_rescue: null,
      default: 20000,
    }),
  }),
});

const PROFILE_IDS = Object.freeze(Object.keys(PROFILE_DEFS));

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const key of Object.keys(obj)) deepFreeze(obj[key]);
  }
  return obj;
}

function computeDigest(snapshot) {
  const payload = { ...snapshot };
  delete payload.digest;
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

function validateRules(rules) {
  if (!rules || typeof rules !== 'object') throw new Error('UNKNOWN_SCHEMA_VERSION: 规则快照为空');
  if (rules.schemaVersion !== SCHEMA_VERSION) throw new Error('UNKNOWN_SCHEMA_VERSION: 不支持的规则版本 ' + rules.schemaVersion);
  if (!PROFILE_DEFS[rules.profileId]) throw new Error('UNKNOWN_SCHEMA_VERSION: 未知规则档案 ' + rules.profileId);
  if (typeof rules.revision !== 'string' || !rules.revision) throw new Error('UNKNOWN_SCHEMA_VERSION: 规则修订号无效');
  if (!['normal', 'quick'].includes(rules.gameMode)) throw new Error('UNKNOWN_SCHEMA_VERSION: 对局模式无效');
  const hasTiers = Array.isArray(rules.bankTiers);
  const hasFixed = Number.isSafeInteger(rules.stock?.bankPct);
  if (hasTiers === hasFixed) throw new Error('UNKNOWN_SCHEMA_VERSION: 固定补贴与分档补贴必须互斥');
  if (rules.gameMode === 'quick') {
    if (!Number.isSafeInteger(rules.durationMs) || rules.durationMs <= 0) throw new Error('UNKNOWN_SCHEMA_VERSION: 限时局时长无效');
  } else if (rules.durationMs !== null) {
    throw new Error('UNKNOWN_SCHEMA_VERSION: 经典局不能设置总时长');
  }
  const s = rules.stock;
  for (const k of ['basePct', 'rentalPct', 'exitPct', 'clearPct', 'windowRounds']) {
    if (!Number.isSafeInteger(s?.[k]) || s[k] <= 0) throw new Error('UNKNOWN_SCHEMA_VERSION: 股票参数无效 ' + k);
  }
  const b = rules.building;
  if (!Number.isSafeInteger(b?.standardPct) || b.standardPct <= 0 || !Array.isArray(b.remotePct) || b.remotePct.length !== 4) {
    throw new Error('UNKNOWN_SCHEMA_VERSION: 建设参数无效');
  }
  if (!Number.isSafeInteger(b.floorPct) || b.floorPct <= 0 || !Number.isSafeInteger(b.cooldownLaps) || b.cooldownLaps < 0) {
    throw new Error('UNKNOWN_SCHEMA_VERSION: 远程建设参数无效');
  }
  if (hasTiers) {
    let prev = 0;
    for (const entry of rules.bankTiers) {
      if (!Array.isArray(entry) || entry.length !== 2 || !Number.isSafeInteger(entry[0]) || entry[0] <= prev || !Number.isSafeInteger(entry[1]) || entry[1] < 0) {
        throw new Error('UNKNOWN_SCHEMA_VERSION: 银行分档顺序无效');
      }
      prev = entry[0];
    }
  }
  if (rules.rentStages !== null) {
    if (!Array.isArray(rules.rentStages) || !rules.rentStages.length) throw new Error('UNKNOWN_SCHEMA_VERSION: 租金阶段无效');
    let prev = -1;
    for (const entry of rules.rentStages) {
      if (!Array.isArray(entry) || entry.length !== 2 || !Number.isSafeInteger(entry[0]) || entry[0] <= prev || !Number.isSafeInteger(entry[1]) || entry[1] <= 0) {
        throw new Error('UNKNOWN_SCHEMA_VERSION: 租金阶段顺序无效');
      }
      prev = entry[0];
    }
  }
  if (rules.digest && rules.digest !== computeDigest(rules)) {
    throw new Error('UNKNOWN_SCHEMA_VERSION: 规则快照摘要校验失败');
  }
  return true;
}

function createRules(profileId, revisionOverride) {
  const def = PROFILE_DEFS[profileId];
  if (!def) throw new Error('PROFILE_UNAVAILABLE: 未知模式档案 ' + profileId);
  const copy = deepClone(def);
  if (revisionOverride !== undefined) copy.revision = revisionOverride;
  copy.digest = computeDigest(copy);
  validateRules(copy);
  return copy;
}

function resolveRules(state) {
  if (!state || typeof state !== 'object') return { kind: 'legacy', rules: null };
  if (state.rulesSnapshot === undefined || state.rulesSnapshot === null) {
    return { kind: 'legacy', rules: null };
  }
  validateRules(state.rulesSnapshot);
  return { kind: 'v3', rules: state.rulesSnapshot };
}

function getV3Rules(state) {
  const resolved = resolveRules(state);
  return resolved.kind === 'v3' ? resolved.rules : null;
}

function isV3(state) {
  return getV3Rules(state) !== null;
}

function phaseAt(rules, roundIndex = 1, elapsedMs = 0) {
  if (!rules) {
    return { phaseId: 'legacy', label: '原版规则', bankPct: 2.5, rentMultiplierPct: 100, closed: false, lastMinute: false, nextChange: null };
  }
  validateRules(rules);
  if (rules.durationMs !== null) {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) throw new Error('时钟参数无效');
    if (elapsedMs >= rules.durationMs) {
      const lastRent = rules.rentStages ? rules.rentStages[rules.rentStages.length - 1][1] : 100;
      return { phaseId: 'closed', label: '已封盘', bankPct: rules.stock.bankPct, rentMultiplierPct: lastRent, closed: true, lastMinute: true, nextChange: null };
    }
    let rentMultiplierPct = 100;
    let rentStageIndex = 0;
    let nextRent = null;
    if (rules.rentStages) {
      for (let i = 0; i < rules.rentStages.length; i++) {
        if (elapsedMs >= rules.rentStages[i][0]) {
          rentMultiplierPct = rules.rentStages[i][1];
          rentStageIndex = i;
        } else if (!nextRent) {
          nextRent = { atMs: rules.rentStages[i][0], rentMultiplierPct: rules.rentStages[i][1] };
        }
      }
    }
    const lastMinute = rules.lastMinuteMs !== null && elapsedMs >= rules.lastMinuteMs;
    return {
      phaseId: rules.rentStages ? 'rent_stage_' + rentStageIndex : 'quick_fixed',
      label: rules.rentStages ? ('租金 ×' + (rentMultiplierPct / 100).toFixed(2)) : '固定股息池 ' + rules.stock.bankPct + '%',
      bankPct: rules.stock.bankPct,
      rentMultiplierPct,
      closed: false,
      lastMinute,
      nextChange: nextRent,
    };
  }
  if (!Number.isSafeInteger(roundIndex) || roundIndex < 1) throw new Error('轮次参数无效');
  let tierStart = rules.bankTiers[0][0];
  let bankPct = rules.bankTiers[0][1];
  let nextTier = null;
  for (let i = 0; i < rules.bankTiers.length; i++) {
    const [start, pct] = rules.bankTiers[i];
    if (roundIndex >= start) {
      tierStart = start;
      bankPct = pct;
    } else if (!nextTier) {
      nextTier = { atRound: start, bankPct: pct, label: rules.bankTierLabels?.[start] || ('第' + start + '轮') };
    }
  }
  return {
    phaseId: 'tier_' + tierStart,
    label: rules.bankTierLabels?.[tierStart] || ('第' + tierStart + '轮'),
    bankPct,
    rentMultiplierPct: 100,
    closed: false,
    lastMinute: false,
    nextChange: nextTier,
    warnSoon: Boolean(nextTier && nextTier.atRound - roundIndex === 1),
  };
}

function priceContext(state, capturedElapsedMs = null) {
  const rules = getV3Rules(state);
  if (!rules) return deepFreeze({ kind: 'legacy', rules: null, roundIndex: state?.roundFlow?.index || 1, elapsedMs: capturedElapsedMs, phase: phaseAt(null) });
  const roundIndex = state.roundFlow?.index || 1;
  const elapsedMs = rules.durationMs !== null ? (capturedElapsedMs ?? state.quick?.elapsedMs ?? 0) : null;
  const phase = phaseAt(rules, roundIndex, elapsedMs ?? 0);
  return deepFreeze({
    kind: 'v3',
    rules,
    profileId: rules.profileId,
    revision: rules.revision,
    digest: rules.digest,
    roundIndex,
    elapsedMs,
    phase,
  });
}

function quickNodesFor(rules) {
  if (!rules || rules.durationMs === null) return [300000, 600000, 900000, 1320000, 1500000, 1680000, 1800000];
  const set = new Set();
  for (const ms of rules.opportunityMs || []) if (ms > 0 && ms < rules.durationMs) set.add(ms);
  for (const ms of rules.routeMs || []) if (ms > 0 && ms < rules.durationMs) set.add(ms);
  for (const [ms] of rules.rentStages || []) if (ms > 0 && ms < rules.durationMs) set.add(ms);
  if (rules.choiceCutoffMs > 0 && rules.choiceCutoffMs < rules.durationMs) set.add(rules.choiceCutoffMs);
  if (rules.lastMinuteMs > 0 && rules.lastMinuteMs < rules.durationMs) set.add(rules.lastMinuteMs);
  set.add(rules.durationMs);
  return [...set].sort((a, b) => a - b);
}

function decisionTimeoutMs(rules, phase) {
  if (phase === 'self_rescue') return null;
  if (!rules || !rules.decisionMs) return null;
  if (Object.prototype.hasOwnProperty.call(rules.decisionMs, phase)) return rules.decisionMs[phase];
  return rules.decisionMs.default ?? 20000;
}

function publicRules(state, capturedElapsedMs = null) {
  const rules = getV3Rules(state);
  if (!rules) return null;
  const elapsedMs = rules.durationMs !== null ? (capturedElapsedMs ?? state.quick?.elapsedMs ?? 0) : 0;
  const phase = phaseAt(rules, state.roundFlow?.index || 1, elapsedMs);
  return {
    schemaVersion: rules.schemaVersion,
    profileId: rules.profileId,
    label: rules.label,
    shortLabel: rules.shortLabel,
    gameMode: rules.gameMode,
    revision: rules.revision,
    digest: rules.digest,
    durationMs: rules.durationMs,
    winCondition: rules.winCondition,
    stock: { ...rules.stock },
    building: { ...rules.building, remotePct: rules.building.remotePct.slice() },
    mortgage: { ...rules.mortgage },
    bankTiers: rules.bankTiers ? rules.bankTiers.map(t => t.slice()) : null,
    rentStages: rules.rentStages ? rules.rentStages.map(t => t.slice()) : null,
    choiceCutoffMs: rules.choiceCutoffMs,
    lastMinuteMs: rules.lastMinuteMs,
    phase,
  };
}

function parseBoolEnv(val) {
  return ['1', 'true', 'yes', 'on'].includes(String(val || '').trim().toLowerCase());
}

function isProfileEnabled(profileId, env = process.env, roomCode = null) {
  if (!PROFILE_DEFS[profileId]) return false;
  if (profileId === 'classic_g') return parseBoolEnv(env.V3_CLASSIC_G_ENABLED);
  if (profileId === 'quick_qb') return parseBoolEnv(env.V3_QUICK_QB_ENABLED);
  if (profileId === 'speed_s15') {
    if (!parseBoolEnv(env.V3_SPEED_S15_ENABLED)) return false;
    const allowlist = String(env.V3_SPEED_S15_ROOMS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (allowlist.length === 0 || !roomCode) return false;
    return allowlist.includes(String(roomCode).trim());
  }
  return false;
}

function availableProfiles(env = process.env, roomCode = null) {
  return PROFILE_IDS.filter(id => isProfileEnabled(id, env, roomCode)).map(id => {
    const def = PROFILE_DEFS[id];
    return {
      profileId: id,
      label: def.label,
      shortLabel: def.shortLabel,
      gameMode: def.gameMode,
      durationMs: def.durationMs,
      revision: def.revision,
      trial: id === 'speed_s15',
    };
  });
}

module.exports = {
  SCHEMA_VERSION,
  PROTOCOL_VERSION,
  PROFILE_IDS,
  PROFILE_DEFS,
  createRules,
  validateRules,
  resolveRules,
  getV3Rules,
  isV3,
  phaseAt,
  priceContext,
  quickNodesFor,
  decisionTimeoutMs,
  publicRules,
  isProfileEnabled,
  availableProfiles,
};
