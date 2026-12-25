'use strict';
const opp=require('./opportunities');
const {modern,balanced}=require('./managementRules');
const {AIRPORTS}=require('./board');
const rs=require('./rulesSnapshot');
const {attachLedgerEntry}=require('./ledgerAudit');
function rulesOf(s){return s?rs.getV3Rules(s):null;}
function safe(value){if(!Number.isSafeInteger(value))throw new Error('金额超出有效范围');return value;}
function rounded(value,numerator,denominator=100){
 if(!Number.isSafeInteger(value)||value<0||!Number.isSafeInteger(numerator)||numerator<0||!Number.isSafeInteger(denominator)||denominator<=0)throw new Error('金额参数无效');
 const product=BigInt(value)*BigInt(numerator), divisor=BigInt(denominator);
 return safe(Number((product*2n+divisor)/(divisor*2n)));
}
function floorRatio(value,denominator){return safe(Number(BigInt(value)/BigInt(denominator)));}
function buildPct(s){const r=rulesOf(s);return r?r.building.standardPct:60;}
function buildFee(c,s){return rounded(c.price,buildPct(s));}
function cityTotalValue(c,s){return safe(c.price+buildFee(c,s)*c.houseLevel);}
function rentFor(c){return rounded(rounded(c.price,30+30*c.houseLevel),c.houseLevel>=4&&c.price>=15000?110:100);}
function mortgageValue(c,s){const r=rulesOf(s);return rounded(cityTotalValue(c,s),r?r.mortgage.ratePct:50);}
function costs(c,s){const out=(c.buildCosts||[]).slice();while(out.length<c.houseLevel)out.push(buildFee(c,s));return out;}
function refundFor(c,s){return rounded(costs(c,s).at(-1)||buildFee(c,s),60);}
function getPlayer(s,id){return s.players.find(p=>p.id===id);}
function version(s,p,kind,id){return [s.gameId,s.revision,p.id,kind,id].join(':');}
function denied(reason){return {ok:false,reason};}
function plan(s,p,kind,id,base,amount,effects=[],quotaChanges=[]){
 return {ok:true,kind,playerId:p.id,cityId:kind==='flight'?null:id,baseAmount:base,finalAmount:amount,effects,quotaChanges,quoteVersion:version(s,p,kind,id),cashDeltas:{[p.id]:-amount},fundDeltas:{},guards:{revision:s.revision}};
}
function discount(id,name,amount,requested){return {id,name,amount,requested};}
function quoteBuild(s,{playerId,cityId,mode='normal'}){
 if(balanced(s)&&mode==='remote')mode='active';
 const p=getPlayer(s,playerId),c=s.cities[cityId];
 if(!p||!p.alive||!c||c.ownerId!==p.id||c.mortgaged||c.houseLevel>=4)return denied('城市须为自有、非抵押且未满四级');
 if(mode==='remote'){
  if(s.phase!=='waiting_roll'||s.players[s.turnIndex].id!==p.id||!opp.has(p,'H1')||opp.used(p,'H1'))return denied('远程施工仅本人等待掷骰且本圈仍有次数时可用');
 }else if(mode!=='active'&&(p.position!==s.board.find(q=>q.cityId===cityId)?.id||c.buildReady===false))return denied('需再次到达自己的城市后建房');
 const rules=rulesOf(s),cooldownLaps=rules?rules.building.cooldownLaps:3;
 if(balanced(s)&&mode==='active'){
  const last=p.activeManagement.lastRemoteBuildLap,remaining=last===null?0:Math.max(0,last+cooldownLaps-p.opportunities.lapEpoch);
  if(remaining>0)return {...denied('远程建设还需经过起点 '+remaining+' 次'),remoteBuildLapsRemaining:remaining};
  if(p.activeManagement.lastRemoteBuildCityId===cityId)return denied('不能连续两次远程建设同一城市，请先成功建设另一城市；普通落点建设不受影响');
 }
 const world=require('./worldEvents').effectRules(s);
 const base=buildFee(c,s),targetLevel=c.houseLevel+1;
 const remoteTable=rules?rules.building.remotePct:[150,200,300,350];
 const floorPct=rules?rules.building.floorPct:150;
 const multiplier=balanced(s)&&mode==='active'?remoteTable[c.houseLevel]:mode==='active'?(modern(s)?115:145):100;
 const nominal=rounded(base,multiplier),floor=rounded(base,floorPct),limit=balanced(s)&&mode==='active'?Math.min(rounded(base,30),Math.max(0,nominal-floor)):rounded(base,mode==='active'&&!modern(s)?10:30),effects=[],quotaChanges=[];
 let reduction=0;
 function offer(id,name,requested){
  const amount=Math.max(0,Math.min(requested,limit-reduction));effects.push(discount(id,name,amount,requested));reduction+=amount;
  if(amount>0)quotaChanges.push({id,amount:1});
 }
 if(mode==='active'&&opp.has(p,'H1')&&!opp.used(p,'H1'))offer('H1','远程施工',rounded(base,modern(s)?15:10));
 if(s.world?.active?.type==='construction'&&!s.world.constructionUsedIds.includes(p.id))offer('construction','建设优惠',Math.min(world.buildCap,rounded(base,world.buildPercent)));
 if(opp.has(p,'H2')&&opp.used(p,'H2')<(modern(s)?2:1))offer('H2','标准化施工',Math.min(modern(s)?2000:1500,rounded(base,10)));
 const chain=Object.values(s.cities).filter(x=>x.ownerId===p.id&&!x.mortgaged&&x.group===c.group).length>=2;
 if(opp.has(p,'H3')&&(modern(s)||!opp.used(p,'H3'))&&chain)offer('H3','连锁经营',Math.min(modern(s)?2000:1500,rounded(base,10)));
 if(mode==='remote')quotaChanges.push({id:'H1',amount:1});
 const coupon=require('./businessMissions').couponOffer(s,p,'build',base),couponCut=coupon?Math.max(0,Math.min(coupon.amount,limit-reduction)):0;
 if(couponCut){reduction+=couponCut;effects.push(discount('mission_coupon','任务建房券',couponCut,coupon.amount));}
 const q=plan(s,p,'build',cityId,base,nominal-reduction,effects,quotaChanges);
 q.managementMode=mode;if(couponCut)q.missionCoupon={id:coupon.id,amount:couponCut};
 if(balanced(s)&&mode==='active')Object.assign(q,{targetLevel,nominalMultiplier:multiplier,nominalAmount:nominal,minimumAmount:floor,remoteBuildLapsRemaining:0});
 if(p.cash<q.finalAmount)return {...q,ok:false,reason:'现金不足以支付实际建房费用'};
 q.buildCostChanges={cityId,add:q.finalAmount};return q;
}
function quoteDemolition(s,{playerId,cityId}){
 const p=getPlayer(s,playerId),c=s.cities[cityId];
 if(!p||!c||c.ownerId!==p.id||c.mortgaged||c.houseLevel<1)return denied('该城市当前不能拆房');
 const amount=refundFor(c,s),q=plan(s,p,'demolish',cityId,amount,-amount);
 q.buildCostChanges={cityId,remove:true};return q;
}
function rentAmounts(s,{playerId,cityId,baseAmount,elapsedMs=null}){
 const p=getPlayer(s,playerId),c=s.cities[cityId];
 if(!p||!c||!c.ownerId)return denied('城市没有经营者');
 const rules=rulesOf(s),base=safe(baseAmount),active=s.world?.active,effects=[],quotaChanges=[];
 let income=base;
 if(rules&&rules.rentStages){
  const phase=rs.phaseAt(rules,s.roundFlow?.index||1,elapsedMs??s.quick?.elapsedMs??0);
  if(base&&phase.rentMultiplierPct!==100){
   const adjusted=rounded(base,phase.rentMultiplierPct);
   effects.push({id:'rent_stage',name:phase.label,amount:adjusted-base});
   income=adjusted;
  }
 }else if(base&&active?.region===c.continent&&(active.type==='boom'||active.type==='slowdown')){
  const world=require('./worldEvents').effectRules(s);
  const delta=Math.min(world.rentCap,rounded(base,world.rentPercent))*(active.type==='boom'?1:-1);income+=delta;effects.push({id:active.type,name:active.name,amount:delta});
 }
 const competition=require('./commercialCompetition').planRent(s,{cityId,tenantId:playerId,baseRent:base});
 if(competition){income=safe(income+competition.surcharge);effects.push({id:'commercial_competition',name:'客源优势',amount:competition.surcharge});}
 let amount=income;
 if(amount>0&&c.ownerId!==p.id&&opp.has(p,'H6')&&(s.stocks[cityId].holders[p.id]||0)>0){
  const cut=Math.min(modern(s)?2000:1000,Math.max(0,(modern(s)?4000:2000)-opp.used(p,'H6')),rounded(amount,modern(s)?25:10));
  if(cut){amount-=cut;effects.push(discount('H6','股东礼遇',cut,cut));quotaChanges.push({id:'H6',amount:cut});}
 }
 if(amount>0&&c.ownerId!==p.id&&opp.has(p,'H11')&&opp.used(p,'H11')<(modern(s)?2:1)){
  const cut=Math.min(modern(s)?3000:2000,rounded(amount,modern(s)?30:20));
  if(cut){amount-=cut;effects.push(discount('H11','风险准备金',cut,cut));quotaChanges.push({id:'H11',amount:1});}
 }
 const q=plan(s,p,'city_rent',cityId,base,amount,effects,quotaChanges);
 if(competition)q.competition=competition;
 if(require('./managementEconomyRules').enabled(s))q.guards.settlementSeq=s.settlementSeq||0;
 const rentalPct=rules?rules.stock.rentalPct:20;
 const fund=rounded(income,rentalPct);q.income=income;q.bankSupplement=income-amount;q.roundRent=income;
 if(rules){const ph=rs.phaseAt(rules,s.roundFlow?.index||1,elapsedMs??s.quick?.elapsedMs??0);q.rulePhase=ph.phaseId;q.ruleDigest=rules.digest;}
 if(require('./stockInvestment').enabled(s))require('./stockInvestment').rentPlan(s,q,elapsedMs);
 else{q.cashDeltas[c.ownerId]=(q.cashDeltas[c.ownerId]||0)+income-fund;q.fundDeltas[cityId]=fund;}
 return q;
}
function quoteRent(s,{playerId,cityId,elapsedMs=null}){
 const c=s.cities[cityId];
 if(!c)return denied('城市不存在');
 return rentAmounts(s,{playerId,cityId,baseAmount:c.mortgaged?0:rentFor(c),elapsedMs});
}
function quoteFlight(s,{playerId,target,fromAirportId,free=false}){
 const p=getPlayer(s,playerId),from=s.board.find(x=>x.airportId===fromAirportId),to=s.board.find(x=>x.airportId===target);
 if(!p||!from||!to||from===to)return denied('航班目标无效');
 const distance=Math.min(Math.abs(to.id-from.id),42-Math.abs(to.id-from.id)),base=free?0:distance*500;
 const world=require('./worldEvents').effectRules(s);
 const effects=[],quotaChanges=[];let reduction=0;
 if(base&&s.world?.active?.type==='aviation'){const cut=rounded(base,world.flightPercent);reduction+=cut;effects.push(discount('aviation','航空促销',cut,cut));}
 if(base&&opp.has(p,'H7')&&opp.used(p,'H7')<(modern(s)?2:1)){
  const cut=Math.min(modern(s)?3000:1500,rounded(base,modern(s)?40:20),rounded(base,world.flightCap)-reduction);
  if(cut){reduction+=cut;effects.push(discount('H7','飞行常客',cut,cut));quotaChanges.push({id:'H7',amount:1});}
 }
 const coupon=require('./businessMissions').couponOffer(s,p,'flight',base),cut=coupon?Math.max(0,Math.min(coupon.amount,rounded(base,world.flightCap)-reduction)):0;
 if(cut){reduction+=cut;effects.push(discount('mission_coupon','任务机票券',cut,coupon.amount));}
 const q=plan(s,p,'flight',target,base,base-reduction,effects,quotaChanges);q.target=target;if(cut)q.missionCoupon={id:coupon.id,amount:cut};return q;
}
function applySettlement(s,q,events){
 if(!q.ok||q.guards.revision!==s.revision)throw new Error(q.reason||'报价已失效，请重新确认');
 if(q.competition)require('./commercialCompetition').validateRent(s,q.competition);
 if(require('./managementEconomyRules').enabled(s)&&q.kind==='city_rent'&&q.guards.settlementSeq!==(s.settlementSeq||0))throw new Error('本次租金计划已失效或已结算');
 for(const [id,delta]of Object.entries(q.cashDeltas))safe(getPlayer(s,id).cash+delta);
 for(const [id,delta]of Object.entries(q.fundDeltas))safe(s.stocks[id].dividendFund+delta);
 for(const [id,delta]of Object.entries(q.cashDeltas))getPlayer(s,id).cash+=delta;
 for(const [id,delta]of Object.entries(q.fundDeltas))s.stocks[id].dividendFund+=delta;
 const p=getPlayer(s,q.playerId);
 for(const item of q.quotaChanges){if(item.id==='construction')s.world.constructionUsedIds.push(p.id);else opp.consume(p,item.id,item.amount);}
 if(q.buildCostChanges){
  const c=s.cities[q.buildCostChanges.cityId];c.buildCosts=costs(c,s);
  if(q.buildCostChanges.remove){c.buildCosts.pop();c.houseLevel--;}else{c.buildCosts.push(q.buildCostChanges.add);c.houseLevel++;}
 }
 if(q.roundRent!==undefined)s.stocks[q.cityId].roundRent+=q.roundRent;
 s.settlementSeq=(s.settlementSeq||0)+1;
 const settlementId=s.gameId+':money:'+s.settlementSeq;
 const ledgerEntries=[];
 function pushEntry(type,from,to,amount,assetId){
  if(!Number.isSafeInteger(amount)||amount<=0)return;
  const subSeq=ledgerEntries.length;
  ledgerEntries.push({roomCode:s.roomCode||null,gameId:s.gameId,actionId:null,settlementSeq:s.settlementSeq,subSeq,eventId:settlementId+':sub:'+subSeq,type,from,to,amount,assetId:assetId||null,ruleDigest:q.ruleDigest||s.rulesSnapshot?.digest||null,phase:q.rulePhase||s.phase,roundIndex:s.roundFlow?.index??null,elapsedMs:s.quick?.elapsedMs??null});
 }
 if(q.kind==='city_rent'){
  const ownerId=s.cities[q.cityId].ownerId;
  if(q.stockDividends){
   pushEntry('rent_retained',p.id,ownerId,q.ownerRentalIncome,q.cityId);
   pushEntry('rent_bank_supplement','bank',p.id,q.bankSupplement||0,q.cityId);
   for(const d of q.stockDividends){
    pushEntry('stock_rental_dividend',p.id,d.playerId,d.rental,q.cityId);
    pushEntry('stock_bank_bonus','bank',d.playerId,d.bank,q.cityId);
    pushEntry('stock_h4_bonus','bank',d.playerId,d.extra,q.cityId);
   }
  }else{
   pushEntry('rent_to_owner',p.id,ownerId,Math.max(0,q.income-(q.fundDeltas[q.cityId]||0)),q.cityId);
   pushEntry('rent_to_fund',p.id,'bank',q.fundDeltas[q.cityId]||0,q.cityId);
   pushEntry('rent_bank_supplement','bank',p.id,q.bankSupplement||0,q.cityId);
  }
 }else if(q.kind==='build'||q.kind==='flight'){
  pushEntry(q.kind,p.id,'bank',Math.max(0,q.finalAmount),q.cityId||q.target);
 }else if(q.kind==='demolish'){
  pushEntry('demolish','bank',p.id,Math.abs(q.finalAmount),q.cityId);
 }
 if(q.competition)require('./commercialCompetition').commitRent(s,q.competition,settlementId);
 const label={build:'建房',demolish:'拆房返还',city_rent:'城市租金',flight:'机票'};
 let text=p.name+' '+label[q.kind]+' '+Math.abs(q.finalAmount)+(q.effects.length?'（'+q.effects.map(e=>e.name+' '+e.amount).join('，')+'）':'');
 if(q.kind==='city_rent'){const owner=getPlayer(s,s.cities[q.cityId].ownerId);text=p.name+' 向 '+owner.name+' 支付 '+q.cityId+' 租金：标准 '+q.baseAmount+'，资讯后 '+q.income+'，实际支付 '+q.finalAmount+'，银行补足 '+q.bankSupplement+'，城主现金 '+(q.income-q.fundDeltas[q.cityId])+'，待分红 '+q.fundDeltas[q.cityId]+(q.effects.length?'（'+q.effects.map(e=>e.name+' '+e.amount).join('，')+'）':'');}
 if(q.stockDividends){text=p.name+' 支付 '+q.cityId+' 租金 '+q.finalAmount+'，经营收入 '+q.income+'，城主租金留存 '+q.ownerRentalIncome+'，股息即时到账';require('./stockInvestment').rentCommit(s,q,events,settlementId);}
 events.push({type:q.kind==='city_rent'?'rent':q.kind,kind:q.kind,settlementId,playerId:p.id,cityId:q.cityId,...(q.kind==='build'?{managementKind:q.managementMode==='active'||q.managementMode==='remote'?'remote_build':'normal_build',levelBefore:s.cities[q.cityId].houseLevel-1,levelAfter:s.cities[q.cityId].houseLevel}:{}),...(q.kind==='city_rent'?{ownerId:s.cities[q.cityId].ownerId}:{}),baseAmount:q.baseAmount,finalAmount:q.finalAmount,effects:q.effects,bankSupplement:q.bankSupplement||0,...(q.competition?{competition:{...q.competition}}:{}),cashDeltas:{...q.cashDeltas},fundDeltas:{...q.fundDeltas},ledgerEntries,text});
 require('./businessMissions').observe(s,p,q,events);
 if(q.kind==='city_rent')require('./activeManagement').rentCompleted(s,q,s.gameId+':money:'+s.settlementSeq,events);
 if(require('./stockInvestment').enabled(s))require('./stockInvestment').refreshAll(s);
}
function reward(s,p,amount,id,events,reason){
 if(!p.alive||!amount)return;
 p.cash=safe(p.cash+amount);s.settlementSeq=(s.settlementSeq||0)+1;
 const ev={type:'reward',kind:'opportunity_reward',settlementId:s.gameId+':reward:'+s.settlementSeq,playerId:p.id,opportunityId:id,amount,text:p.name+' '+reason+'，奖励 '+amount};
 attachLedgerEntry(s,ev,{type:'opportunity_reward',from:'bank',to:p.id,amount,assetId:id});
 events.push(ev);
}
function goRewards(s,p,events){
 const held=Object.entries(s.stocks).filter(([id,st])=>(st.holders[p.id]||0)>0&&s.cities[id].ownerId&&!s.cities[id].mortgaged).length;
 if(opp.has(p,'H5')&&held>=(modern(s)?2:3))reward(s,p,modern(s)?Math.min(4000,held*1000):2000,'H5',events,'分散投资');
 if(opp.has(p,'H9')){const pairs=Object.entries(AIRPORTS).filter(([id,a])=>s.airports[id].ownerId===p.id&&s.cities[a.adjacentCity].ownerId===p.id&&!s.cities[a.adjacentCity].mortgaged).length;reward(s,p,modern(s)?Math.min(5000,pairs*1500+Object.values(s.airports).filter(a=>a.ownerId===p.id).length*1000):Math.min(3000,pairs*1500),'H9',events,'航空联营');}
 if(opp.has(p,'H10')&&Object.values(s.cities).filter(c=>c.ownerId===p.id).length<=2)reward(s,p,modern(s)?3000:2000,'H10',events,'轻资产经营');
}
function airportReward(s,p,id,events){
 if(modern(s)){if(!opp.has(p,'H8')||opp.used(p,'H8:'+id))return;opp.consume(p,'H8:'+id);const first=!p.opportunities.visitedAirportIds.includes(id);if(first)p.opportunities.visitedAirportIds.push(id);reward(s,p,first?3000:1500,'H8',events,'环球旅人 · '+id);return;}
 if(opp.has(p,'H8')&&!p.opportunities.visitedAirportIds.includes(id)){p.opportunities.visitedAirportIds.push(id);reward(s,p,2000,'H8',events,'环球旅人 · '+id);}
}
module.exports={safe,rounded,floorRatio,cityTotalValue,rentFor,mortgageValue,buildFee,refundFor,version,quoteBuild,quoteRent,rentAmounts,quoteFlight,quoteDemolition,applySettlement,reward,goRewards,airportReward};
