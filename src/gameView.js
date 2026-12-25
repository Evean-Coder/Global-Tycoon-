'use strict';
const econ=require('./economy');
const {assetSummary,netAssetSummary}=require('./assets');
const quick=require('./quickMode');
const {catalogFor}=require('./gameplayCatalog');
const routes=require('./opportunityRoutes');
const rs=require('./rulesSnapshot');
function snapshot(s,viewerId,clockView,context){
 const out={};
 const elapsedMs=context?.timeContext?.mode==='quick'&&Number.isFinite(context.timeContext.elapsedMs)?context.timeContext.elapsedMs:null;
 const pubRules=rs.publicRules(s,elapsedMs);
 if(pubRules)out.rules=pubRules;
 if(require('./turnExperience').enabled(s))out.turnExperienceRevision=s.turnExperienceRevision;
 if(require('./managementEconomyRules').enabled(s)){out.managementEconomyRevision=s.managementEconomyRevision;out.competition=require('./commercialCompetition').publicView(s);}
 if(require('./stockInvestment').enabled(s))out.stockInvestmentRevision=s.stockInvestmentRevision;
 for(const k of ['disconnectRevision','businessMissionRevision','worldRevision'])if(s[k])out[k]=s[k];
 out.newsCatalog=require('./gameplayCatalog').catalogForWorld(s);
 if(require('./activeManagement').enabled(s)){out.activeManagementRevision=s.activeManagementRevision;out.promotions=s.promotions.map(a=>({playerId:a.playerId,cityId:a.cityId,reward:a.reward,remainingRewards:a.remainingRewards,expiresAfterCompleteRound:a.expiresAfterCompleteRound}));}
 if(require('./propertySupport').enabled(s))out.propertySupportRevision=s.propertySupportRevision;
 for(const k of ['roomCode','gameId','ruleVersion','revision','status','board','cities','airports','stocks','firstRoundDone','turnIndex','turnId','phase','dice','rounds','rank','winner','startedAt'])out[k]=s[k];
 out.players=s.players.map(p=>{
  const x={};for(const k of ['id','name','seat','color','cash','position','alive','jailed','jailTurns','frozen','cities','airports','stocks','lapBuys','lapDone','connected','socketId'])x[k]=p[k];
  x.opportunities={selectedIds:p.opportunities.selectedIds.slice()};
  if(s.ruleVersion===2)x.netAssetSummary=netAssetSummary(s,p.id);
  x.assetSummary=assetSummary(s,p.id);return x;
 });
 out.cities=Object.fromEntries(Object.entries(s.cities).map(([id,c])=>[id,{...c,standardRent:c.mortgaged?0:econ.rentFor(c)}]));
 out.stocks=Object.fromEntries(Object.entries(s.stocks).map(([id,st])=>[id,{price:st.price,holders:{...st.holders},operatingPrice:st.operatingPrice,dividendFund:st.dividendFund,rentHistory:st.rentHistory.slice(),lastDividendPerShare:st.lastDividendPerShare,priceChange:st.priceChange,listingEpoch:st.listingEpoch,quoteVersion:st.quoteVersion,clearing:st.clearing}]));
 if(require('./stockInvestment').enabled(s))for(const [id,st]of Object.entries(s.stocks))Object.assign(out.stocks[id],{totalShares:10,ownerCap:2,externalCap:4,lastDividend:{...st.lastDividend},rentHistoryV2:st.rentHistoryV2.map(r=>({...r}))});
 out.world={status:s.world.status,active:s.world.active?{...s.world.active}:null,preview:s.world.preview?{...s.world.preview}:null,roundsCompleted:s.world.roundsCompleted};
 out.completeRounds=s.roundFlow.index;
 out.travelExpense=require('./travelExpense').stage(s);
 if(out.travelExpense.enabled)out.economyRevision=s.economyRevision;
 out.pending=null;
 if(s.pending){
  const p={};for(const k of ['type','kind','playerId','cityId','airportId','fromAirportId','free','target','due','reason','awaiting','sellerId','targetId','fromId','items','cash','currentBid','currentBidder','minBid','index','buyerIndex','buyers','bankrupted','isBankruptcyAuction'])if(s.pending[k]!==undefined)p[k]=s.pending[k];
  out.pending=p;
  if(s.pending.payment)p.payment={...s.pending.payment};
 }
 if(s.opportunityStage&&!s.opportunityStage.resolved){
  const stage=s.opportunityStage;
  out.opportunityStage={stageId:stage.stageId,ordinal:stage.ordinal,participantIds:stage.participantIds,completed:Object.fromEntries(stage.participantIds.map(id=>[id,!!stage.participants[id].submitted]))};
 }
 out.decision=clockView||null;out.opportunityCatalog=catalogFor(s);
 if(quick.enabled(s)){
  out.quickRevision=s.quickRevision;
  if(s.quick.status==='closed')out.quickResult=globalThis.structuredClone(s.quick.result);
 }
 if(routes.enabled(s)){
  out.routeRevision=s.routeRevision;out.gameMode=s.gameMode;
  const flow=s.routeFlow,c=flow.activeChoice;
  out.routeProgress={initialCompletedOrdinal:flow.initialCompletedOrdinal,laterClosed:flow.laterClosed,activeChoice:c?{playerId:c.playerId,opportunityId:c.opportunityId}:null,
   players:Object.fromEntries(s.players.map(p=>{const r=flow.players[p.id];return [p.id,{pendingCount:r.pending.length,lapsSinceInitial:r.baselineLapEpoch===null?null:p.opportunities.lapEpoch-r.baselineLapEpoch,lastResult:r.lastResult?{...r.lastResult}:null}];}))};
 }
 const player=s.players.find(p=>p.id===viewerId);
 if(player){
  out.self={playerId:player.id,actorRevision:s.actorRevision[player.id],opportunities:globalThis.structuredClone(player.opportunities),quotes:{build:{},demolish:{},rent:{},flight:{},redeem:{}},stockWindow:null};
  if(require('./managementEconomyRules').enabled(s))out.self.competition=require('./commercialCompetition').selfView(s,player.id);
  if(require('./stockInvestment').enabled(s)){out.self.stockInvestment=require('./stockInvestment').viewFor(s,player.id);out.self.stockOffers=require('./stockOffers').view(s,player.id);}
  if(require('./stockInvestment').enabled(s)){out.self.stockOwnershipPreviews={};const exitPct=require('./stockInvestment').exitRatePct(s,'ordinary');for(const id of Object.keys(s.stocks)){const extra=(s.stocks[id].holders[player.id]||0)-2;if(extra>0)out.self.stockOwnershipPreviews[id]={shares:extra,bankProceeds:require('./stockInvestment').exit(s,player.id,id,extra),reason:'取得本城后城主最多2股，超额按来源上限'+exitPct+'%强制回收'};}}
  if(require('./businessMissions').enabled(s))out.self.businessMission=require('./businessMissions').view(s,player.id);
  if(require('./propertySupport').enabled(s))out.self.propertySupport=require('./propertySupport').view(s,player.id);
  if(require('./activeManagement').enabled(s))out.self.activeManagement=require('./activeManagement').view(s,player.id,elapsedMs);
  if(require('./turnExperience').enabled(s))out.self.turnExperience=require('./turnExperience').view(s,player.id,context?.experience,out.self.activeManagement);
  if(routes.enabled(s)){
   const r=s.routeFlow.players[player.id];
   out.self.route={baselineLapEpoch:r.baselineLapEpoch,lastThreshold:r.lastThreshold,pending:r.pending.map(c=>({...c})),lastResult:r.lastResult?{...r.lastResult}:null,lapsSinceInitial:r.baselineLapEpoch===null?null:player.opportunities.lapEpoch-r.baselineLapEpoch};
   if(s.routeFlow.activeChoice?.playerId===player.id)out.self.routeChoice=globalThis.structuredClone(s.routeFlow.activeChoice);
  }
  for(const [id,c]of Object.entries(s.cities)){
   if(c.ownerId===player.id&&c.mortgaged)out.self.quotes.redeem[id]=require('./mortgageRedemption').quote(s,player.id,id);
   out.self.quotes.rent[id]=econ.quoteRent(s,{playerId:player.id,cityId:id,elapsedMs});
   if(c.ownerId===player.id){
    out.self.quotes.build[id]=econ.quoteBuild(s,{playerId:player.id,cityId:id});
    out.self.quotes.demolish[id]=econ.quoteDemolition(s,{playerId:player.id,cityId:id});
   }
  }
  out.self.quotes.remote={};
  for(const id of player.cities)out.self.quotes.remote[id]=require('./activeManagement').enabled(s)?require('./activeManagement').quote(s,player.id,'remote_build',id):econ.quoteBuild(s,{playerId:player.id,cityId:id,mode:'remote'});
  if(s.phase==='flight'&&s.pending?.playerId===player.id)for(const id of Object.keys(s.airports))if(id!==s.pending.fromAirportId)out.self.quotes.flight[id]=econ.quoteFlight(s,{playerId:player.id,target:id,fromAirportId:s.pending.fromAirportId,free:s.pending.free});
  if(s.phase==='flight'&&s.pending?.playerId===player.id)out.self.flightInfo={fromAirportId:s.pending.fromAirportId,fromOwnerId:s.airports[s.pending.fromAirportId]?.ownerId||null,free:!!s.pending.free,airportFeePaid:s.pending.airportFeePaid?{...s.pending.airportFeePaid}:null,travelExpense:out.travelExpense};
  if(s.stockWindow?.playerId===player.id)out.self.stockWindow=globalThis.structuredClone(s.stockWindow);
  if(s.opportunityStage&&!s.opportunityStage.resolved&&s.opportunityStage.participants[player.id]){
   const entry=s.opportunityStage.participants[player.id];
   out.self.choice={stageId:s.opportunityStage.stageId,...globalThis.structuredClone(entry),rerollsLeft:player.opportunities.rerollsLeft};
  }
 }
 return JSON.parse(JSON.stringify(out));
}
module.exports={snapshot};
