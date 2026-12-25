'use strict';
/* global game, latestState, actionPending, stockDraft, TurnExperienceView */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {boot}=require('./helpers/browserHarness'),f=require('../test/helpers/managementEconomyFixtures'),{createGameState}=require('../src/state'),routes=require('../src/opportunityRoutes'),cc=require('../src/commercialCompetition'),inv=require('../src/stockInvestment');
const dir=process.env.E2E_EVIDENCE_ROOT?path.join(process.env.E2E_EVIDENCE_ROOT,'turn-experience'):path.join(__dirname,'../docs/turn-experience/evidence');let h,turn=700;const observations=[];
function fixture(empty=false){
 const s=createGameState('TE',['甲','乙'],2,{...f.options,turnExperienceRevision:'turn-experience-v1',routeRevision:routes.REVISION,gameMode:'normal'});s.turnId=++turn;s.firstRoundDone=true;s.diceBag=[1,1,1,1];s.players.forEach(p=>p.position=9);
 s.routeFlow.initialDueOrdinal=3;for(let i=1;i<=3;i++){s.opportunityStage={ordinal:i,resolved:true};routes.markInitialResolved(s,i);}s.world.status='running';s.world.roundsCompleted=2;
 if(!empty){f.own(s,'p0','内罗毕','上海');f.own(s,'p1','开罗');cc.publishAtRoundStart(s,1);}return s;
}
async function closeManagement(p){if(await p.locator('#managementModal').isVisible())await p.click('#btnCloseManagement');}
async function closeRead(p){if(await p.locator('#modal').isVisible())await p.locator('#modalBody button').filter({hasText:/^关闭(查看)?$/}).last().click();}
test.before(async()=>{fs.mkdirSync(dir,{recursive:true});h=await boot({mobile:true,viewport:{width:932,height:430}});await h.choose();for(const p of h.pages)p.setDefaultTimeout(5000);});
test.after(async()=>{fs.writeFileSync(path.join(dir,'measurements.json'),JSON.stringify(observations,null,2));if(h)await h.close();});

test('empty and cash-tight turns allow direct roll; a legal project can be closed without losing the choice',{timeout:20000},async()=>{
 const p=h.pages[0];await h.fixture(fixture(true));await p.waitForTimeout(80);assert.equal(await p.locator('#managementModal').isVisible(),false);assert.equal(await p.locator('#btnRoll').isEnabled(),true);await p.click('#btnRoll');await p.waitForFunction(()=>game.turnIndex===1&&!actionPending);assert.equal(h.room.state.players[0].position,10);
 const tight=fixture();tight.players[0].cash=1;await h.fixture(tight);await p.waitForTimeout(80);assert.equal(await p.locator('#managementModal').isVisible(),false);assert.equal(await p.locator('#btnRoll').isEnabled(),true);
 await h.fixture(fixture());await p.waitForSelector('#managementModal:not(.hidden)');assert.match(await p.textContent('#managementBody'),/也可直接掷骰/);await closeManagement(p);const skippedBefore=h.room.events.filter(e=>e.kind==='management_skipped'&&e.reason==='roll').length;assert.equal(h.room.state.players[0].activeManagement.skippedTurnId,null);assert.equal(await p.locator('#btnRoll').isEnabled(),true);await p.click('#btnRoll');await p.waitForFunction(()=>game.turnIndex===1&&!actionPending);assert.equal(h.room.events.filter(e=>e.kind==='management_skipped'&&e.reason==='roll').length,skippedBefore+1);assert.deepEqual(h.errors,[]);
});
test('reading defers one automatic reminder and reload does not repeat a seen turn',{timeout:20000},async()=>{
 const p=h.pages[0];await h.fixture(fixture());await p.waitForSelector('#managementModal:not(.hidden)');await closeManagement(p);await p.click('#btnAssets');await p.waitForSelector('.experience-assets');const next=fixture();await h.fixture(next);await p.waitForTimeout(80);assert.equal(await p.locator('#managementModal').isVisible(),false);await closeRead(p);await p.waitForSelector('#managementModal:not(.hidden)');await closeManagement(p);
 await p.reload({waitUntil:'networkidle'});await p.waitForFunction(()=>latestState?.turnId===game?.turnId&&game?.self?.turnExperience&&!actionPending);assert.equal(await p.locator('#managementModal').isVisible(),false);await p.click('#btnManagement');await p.waitForSelector('#managementModal:not(.hidden)');await closeManagement(p);assert.deepEqual(h.errors,[]);
});
test('real buy and sale retain cleared holdings history; recap survives another player reply without stealing reading',{timeout:35000},async()=>{
 const p=h.pages[0],other=h.pages[1],s=fixture();Object.assign(s.stocks['开罗'].units[0],{holderId:'p1',bankBasis:1000,paidCost:1000,acquiredSeq:1});s.stockAcquisitionSeq=1;inv.sync(s);await h.fixture(s);await p.waitForSelector('#managementModal:not(.hidden)');await closeManagement(p);await p.click('#btnStock');await p.locator('[aria-label="开罗买入增加"]').click();await p.locator('[data-stock-city="开罗"] summary').click();const before=await p.locator('#stockList').evaluate(el=>el.scrollTop);
 await p.click('#btnStockTransfer');await p.selectOption('#offerCity','开罗');await p.fill('#offerCash','200');await p.click('#offerSend');await p.waitForFunction(()=>!actionPending&&game.self.stockOffers.some(o=>o.status==='pending'));await p.click('#offerClose');
 await other.click('#btnStock');await other.click('#btnStockTransfer');await other.locator('#offerInbox button').filter({hasText:'接受报价'}).click();await p.waitForFunction(()=>game.stocks['开罗'].holders.p0===1);assert.equal(await p.evaluate(()=>stockDraft['开罗'].buy),1);assert.equal(await p.locator('[data-stock-city="开罗"] details').getAttribute('open'),'');assert.equal(Math.round(await p.locator('#stockList').evaluate(el=>el.scrollTop)),Math.round(before));await other.click('#offerClose');await other.click('#btnStockClose');
 // Finish the prepared market buy, then sell both shares through the real controls.
 await p.click('#btnStockConfirm');await p.waitForFunction(()=>game.stocks['开罗'].holders.p0===2&&!actionPending);await p.locator('[aria-label="开罗卖出增加"]').click();await p.locator('[aria-label="开罗卖出增加"]').click();await p.click('#btnStockConfirm');await p.waitForFunction(()=>!game.stocks['开罗'].holders.p0&&!actionPending);await p.click('#btnStockSkip');await p.click('#btnAssets');await p.locator('.holdings-tabs button').filter({hasText:'已清仓记录'}).click();assert.match(await p.textContent('.bank-holdings'),/开罗 · 0股/);assert.match(await p.textContent('.bank-holdings'),/含当前未卖出普通回购估值/);await closeRead(p);
 const q=h.room.state;const {createActionClock}=require('../src/actionClock');const {fakeClock}=f;q.phase='waiting_roll';q.pending=null;q.turnIndex=0;q.turnId++;turn=q.turnId;q.revision++;h.room.actionClock=createActionClock(fakeClock());h.api.emitGame(h.room);await p.waitForFunction(id=>game.turnId===id,q.turnId);await closeManagement(p);
 await p.click('#btnManagement');await p.locator('[data-management-type=active_order]').click();await p.locator('[data-city-id="内罗毕"] [data-management-confirm]').click();await p.waitForFunction(()=>game.self.activeManagement.usedThisTurn&&!actionPending);await p.click('#btnExperience');await p.waitForSelector('.experience-review');assert.match(await p.textContent('.experience-review'),/订单预付/);assert.match(await p.textContent('.experience-review'),/仅含经营与分红/);await p.locator('.experience-review summary').click();h.api.emitGame(h.room);await p.waitForTimeout(80);assert.equal(await p.locator('.experience-review details').getAttribute('open'),'');await p.locator('.experience-review .textbtn').click();await p.waitForSelector('#rules-anchor-management');await p.click('#btnRulesClose');assert.equal(await p.locator('.experience-review details').getAttribute('open'),'');await closeRead(p);assert.deepEqual(h.errors,[]);
});
test('six sizes keep original board and reach the costs, risks and recap controls',{timeout:60000},async()=>{
 const p=h.pages[0];await closeRead(p);
 for(const [width,height]of [[1440,900],[1024,768],[932,430],[844,390],[844,280],[568,320]]){
  await p.setViewportSize({width,height});await h.fixture(fixture());await p.waitForSelector('#managementModal:not(.hidden)');await p.locator('[data-management-type=active_build]').click();const row=p.locator('[data-city-id="内罗毕"]');assert.match(await row.textContent(),/操作后现金/);assert.match(await row.textContent(),/需其他玩家实际到访/);await row.locator('[data-management-confirm]').scrollIntoViewIfNeeded();
  const metrics=await p.evaluate(()=>{const body=document.getElementById('managementBody'),footer=document.getElementById('managementFooter'),b=body.querySelector('[data-management-confirm]');return {body:body.getBoundingClientRect().toJSON(),footer:footer.getBoundingClientRect().toJSON(),button:b.getBoundingClientRect().toJSON(),boardColumns:window.getComputedStyle(document.getElementById('board')).gridTemplateColumns.split(' ').length,squares:document.querySelectorAll('#board .sq').length};});assert.ok(metrics.body.height>40);assert.ok(metrics.body.right<=width+1);assert.ok(metrics.footer.bottom<=height+1);assert.ok(metrics.button.height>=32);assert.equal(metrics.squares,42);observations.push({width,height,...metrics});await p.screenshot({path:path.join(dir,'management-'+width+'x'+height+'.png')});await closeManagement(p);await p.click('#btnExperience');await p.waitForSelector('.experience-review');await p.locator('#experienceExpand').focus();await p.keyboard.press('Enter');assert.match(await p.textContent('#experienceExpand'),/只看最近6条/);await p.locator('.experience-review .primary').scrollIntoViewIfNeeded();await p.screenshot({path:path.join(dir,'review-'+width+'x'+height+'.png')});await closeRead(p);
 }
 assert.deepEqual(h.errors,[]);
});
test('invalid targets, explicit skip and unavailable reminder storage keep controls and feedback reliable',{timeout:20000},async()=>{
 const p=h.pages[0];await p.setViewportSize({width:932,height:430});await h.fixture(fixture());await p.waitForSelector('#managementModal:not(.hidden)');await p.locator('[data-management-type=active_build]').click();h.room.state.cities['内罗毕'].mortgaged=true;h.room.state.revision++;h.api.emitGame(h.room);await p.waitForFunction(()=>game.cities['内罗毕'].mortgaged);assert.equal(await p.locator('[data-city-id="内罗毕"] [data-management-confirm]').isEnabled(),false);assert.match(await p.locator('[data-city-id="内罗毕"]').textContent(),/非抵押/);await p.locator('[data-management-back]').click();await p.click('#btnAbandonManagement');await p.waitForFunction(()=>game.self.activeManagement.skippedThisTurn&&!actionPending);assert.equal(await p.locator('#btnRoll').isEnabled(),true);assert.equal(await p.locator('#btnManagement').isEnabled(),false);
 await p.evaluate(()=>{window.experienceStorageDescriptor=Object.getOwnPropertyDescriptor(window,'sessionStorage');Object.defineProperty(window,'sessionStorage',{configurable:true,get(){throw new Error('test storage unavailable');}});});await h.fixture(fixture());await p.waitForSelector('#managementModal:not(.hidden)');await closeManagement(p);h.api.emitGame(h.room);await p.waitForTimeout(80);assert.equal(await p.locator('#managementModal').isVisible(),false);await p.locator('#btnManagement').focus();await p.keyboard.press('Enter');await p.waitForSelector('#managementModal:not(.hidden)');await closeManagement(p);await p.evaluate(()=>Object.defineProperty(window,'sessionStorage',window.experienceStorageDescriptor));
 const bounded=await p.evaluate(()=>{const data={historyAvailable:true,incompleteReasons:[],recent:Array.from({length:30},(_,n)=>({id:String(n),kind:'order_started',targetId:'测试',cashOut:1000}))};return [false,true].map(expanded=>TurnExperienceView.review(data,String,expanded).querySelectorAll('li').length);});assert.deepEqual(bounded,[6,24]);assert.equal(await p.locator('#experienceLive').getAttribute('aria-live'),'polite');assert.equal(await p.locator('#experienceLive').getAttribute('aria-atomic'),'true');assert.deepEqual(h.errors,[]);
});

test('asset sections keep controls aligned and explanations accessible at short and wide sizes',async()=>{
 const p=h.pages[0];
 await h.fixture(fixture(true));
 await closeManagement(p);
 await p.click('#btnAssets');
 const assets=p.locator('.experience-assets');
 await assets.waitFor();
 for(const [width,height] of [[568,320],[844,390],[1366,768]]){
  await p.setViewportSize({width,height});
  const metrics=await assets.evaluate(el=>{
   const widths=Array.from(el.querySelectorAll('.holdings-tabs button'),b=>b.getBoundingClientRect().width);
   const controls=Array.from(el.querySelectorAll('button,summary')).filter(b=>b.clientWidth);
   return {widths,overflow:el.scrollWidth>el.clientWidth+1,clipped:controls.filter(b=>b.scrollWidth>b.clientWidth+1).map(b=>b.textContent),primary:el.querySelectorAll('.asset-actions .primary').length};
  });
  assert.equal(metrics.widths.length,2);
  assert.ok(Math.abs(metrics.widths[0]-metrics.widths[1])<=1);
  assert.ok(metrics.primary<=1);
  assert.equal(metrics.overflow,false);
  assert.deepEqual(metrics.clipped,[]);
 }
 for(const note of await assets.locator('.help-note').all()){
  await note.locator('summary').click();
  assert.ok(await note.locator('p').first().isVisible());
 }
 await closeRead(p);
});
