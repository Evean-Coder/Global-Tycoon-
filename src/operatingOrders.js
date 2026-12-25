'use strict';
const econ=require('./economy'),{balanced}=require('./managementRules');
const {attachLedgerEntry}=require('./ledgerAudit');
function validTarget(s,order){
 const p=s.players.find(p=>p.id===order.playerId);
 if(!p?.alive||s.phase==='game_over'||s.status==='over')return false;
 if(order.targetKind==='airport')return s.airports[order.targetId]?.ownerId===p.id&&(!order.scheduleRevision||s.airports[order.targetId].ownershipEpoch===order.ownershipEpoch);
 const c=s.cities[order.targetId];return c?.ownerId===p.id&&!c.mortgaged&&s.stocks[order.targetId]?.listingEpoch===order.listingEpoch&&(!order.scheduleRevision||c.ownershipEpoch===order.ownershipEpoch);
}
function cancel(order,reason,events=[]){
 if(order.paymentsRemaining<=0)return;
 order.paymentsRemaining=0;order.cancelledReason=reason;
 events.push({type:'management',kind:'order_cancelled',playerId:order.playerId,targetId:order.targetId,orderId:order.orderId,orderCreatedTurnId:order.createdTurnId,unpaidPrincipal:order.principalOutstanding,reason,text:order.targetId+' 经营订单取消未领取收入'});
}
function clean(s,events=[]){
 if(!balanced(s))return;
 for(const order of s.operatingOrders)if(order.paymentsRemaining>0&&!validTarget(s,order))cancel(order,'产权、抵押、出局或封盘导致订单失效',events);
}
function quote(s,p,targetKind,targetId){
 if(!balanced(s)||!['city','airport'].includes(targetKind))return {ok:false,reason:'经营订单目标无效'};
 const target=targetKind==='city'?s.cities[targetId]:s.airports[targetId],epoch=p.opportunities.lapEpoch;
 if(!target||target.ownerId!==p.id||targetKind==='city'&&target.mortgaged)return {ok:false,reason:'订单需要自有非抵押城市或自有机场'};
 if(p.activeManagement.lastOrderLap===epoch)return {ok:false,reason:'本圈已启动经营订单，下次起点结算后恢复'};
 if(s.operatingOrders.some(o=>o.playerId===p.id&&o.paymentsRemaining>0))return {ok:false,reason:'已有订单进行中，完成或取消后才能再启动'};
 const price=targetKind==='city'?target.price:15000,upfront=Math.min(econ.rounded(price,10),1000),paymentEach=Math.min(econ.rounded(price,12),1500);
 if(require('./managementEconomyRules').enabled(s)){
  const advance=Math.max(1000,Math.min(2000,econ.rounded(price,10))),first=econ.rounded(advance,25);
  return {ok:p.cash>=advance,...(p.cash<advance?{reason:'现金不足以支付订单预付款'}:{}),baseAmount:price,finalAmount:advance,baseProfit:advance,scheduledPayments:[first,advance*2-first],scheduleRevision:require('./managementEconomyRules').REVISION,paymentsRemaining:2,targetKind,targetId,listingEpoch:targetKind==='city'?s.stocks[targetId].listingEpoch:null,ownershipEpoch:target.ownershipEpoch};
 }
 return {ok:p.cash>=upfront,...(p.cash<upfront?{reason:'现金不足以支付订单预付款'}:{}),baseAmount:price,finalAmount:upfront,paymentEach,paymentsRemaining:2,targetKind,targetId,listingEpoch:targetKind==='city'?s.stocks[targetId].listingEpoch:null};
}
function start(s,p,q,events){
 p.cash=econ.safe(p.cash-q.finalAmount);p.activeManagement.lastOrderLap=p.opportunities.lapEpoch;
 const order={orderId:s.gameId+':order:'+s.turnId+':'+p.id,playerId:p.id,targetKind:q.targetKind,targetId:q.targetId,listingEpoch:q.listingEpoch,createdTurnId:s.turnId,upfront:q.finalAmount,paymentEach:q.paymentEach,paymentsRemaining:2,lastPaidTurnId:null,startedLapEpoch:p.opportunities.lapEpoch,cancelledReason:null};
 if(q.scheduleRevision)Object.assign(order,{scheduleRevision:q.scheduleRevision,baseProfit:q.baseProfit,scheduledPayments:q.scheduledPayments.slice(),nextPaymentIndex:0,principalOutstanding:q.finalAmount,profitPaid:0,ownershipEpoch:q.ownershipEpoch});
 s.operatingOrders=s.operatingOrders.filter(o=>o.playerId!==p.id);s.operatingOrders.push(order);
 const ev={type:'management',kind:'order_started',playerId:p.id,targetId:q.targetId,orderId:order.orderId,turnId:s.turnId,amount:q.finalAmount,text:p.name+' 启动 '+q.targetId+' 经营订单，预付 '+q.finalAmount};
 attachLedgerEntry(s,ev,{type:'order_upfront',from:p.id,to:'bank',amount:q.finalAmount,assetId:q.targetId});
 events.push(ev);
}
function settleAtTurnStart(s,p,events){
 if(!balanced(s))return;clean(s,events);
 const order=s.operatingOrders.find(o=>o.playerId===p.id&&o.paymentsRemaining>0);
 if(!order||s.turnId<=order.createdTurnId||order.lastPaidTurnId===s.turnId)return;
 const payment=order.scheduleRevision?order.scheduledPayments[order.nextPaymentIndex]:order.paymentEach,principal=order.scheduleRevision&&order.nextPaymentIndex===1?order.upfront:0,profit=order.scheduleRevision?payment-principal:null;
 p.cash=econ.safe(p.cash+payment);order.paymentsRemaining--;order.lastPaidTurnId=s.turnId;
 if(order.scheduleRevision){order.nextPaymentIndex++;order.principalOutstanding-=principal;order.profitPaid+=profit;}
 const world=require('./worldEvents').effectRules(s),bonus=s.world?.active?.type==='stable'?Math.min(world.orderCap,econ.rounded(payment,world.orderPercent)):0;
 if(bonus){p.cash=econ.safe(p.cash+bonus);const bev={type:'news',kind:'world_order_reward',settlementId:order.orderId+':news:'+s.turnId,playerId:p.id,amount:bonus,text:p.name+' 订单扶持奖励 '+bonus};attachLedgerEntry(s,bev,{type:'world_order_reward',from:'bank',to:p.id,amount:bonus,assetId:order.targetId});events.push(bev);}
 const ev={type:'management',kind:'order_payment',orderId:order.orderId,turnId:s.turnId,settlementId:order.orderId+':'+s.turnId,playerId:p.id,targetId:order.targetId,amount:payment,...(order.scheduleRevision?{principal,profit,newsBonus:bonus}:{}),text:p.name+' 收到 '+order.targetId+' 订单款 '+payment+(order.scheduleRevision?'（本金 '+principal+'，利润 '+profit+'）':'')+'，剩余 '+order.paymentsRemaining+' 次'};
 attachLedgerEntry(s,ev,{type:'order_payment',from:'bank',to:p.id,amount:payment,assetId:order.targetId});
 events.push(ev);
}
module.exports={quote,start,clean,cancel,settleAtTurnStart};
