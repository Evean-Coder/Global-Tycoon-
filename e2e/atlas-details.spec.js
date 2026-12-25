'use strict';
/* global getComputedStyle, game */
const test=require('node:test'),assert=require('node:assert/strict'),{boot}=require('./helpers/browserHarness'),f=require('../test/helpers/gameplayFixtures');
let h;test.before(async()=>{h=await boot({mobile:true,beforeStart:async({pages})=>{for(const mode of ['quick','normal']){await pages[0].locator('input[name=gameModeCard][value='+mode+']').check();await pages[0].waitForFunction(m=>document.getElementById('roomMode').value===m&&!document.getElementById('roomMode').disabled,mode);}}});await h.choose();});test.after(async()=>{if(h)await h.close();});
test('三端强制决定沿原入口，纸色弹窗与回合摘要一致',{timeout:60000},async()=>{
 const p=h.pages[0];p.setDefaultTimeout(5000);
 const cases=[['buy','地产购买','购地决定'],['buy_airport','购买机场','机场购买'],['build_decide','建房 / 拆房','建设决定'],['flight','机场飞行','航班选择'],['jail_turn','监狱','监狱决定'],['frozen_turn','极地救援','极地救援'],['auction_bid','拍卖','城市拍卖'],['direct_sale_ask','直接出售','产权受让'],['self_rescue','自救','资金自救']];
 for(const [phase,title,label]of cases){
  const s=f.game(2);s.firstRoundDone=true;s.phase=phase;s.pending={playerId:'p0',awaiting:'p0',cityId:'内罗毕',airportId:'开罗国际机场',fromAirportId:'开罗国际机场',free:false,due:1000,sellerId:'p1'};
  if(phase==='build_decide'||phase==='self_rescue')f.own(s,'p0','内罗毕');if(phase==='direct_sale_ask')f.own(s,'p1','内罗毕');if(phase==='self_rescue')s.players[0].cash=-1000;if(phase==='jail_turn')s.players[0].jailed=true;if(phase==='frozen_turn')s.players[0].frozen=true;
  await h.fixture(s);await p.waitForSelector('#modal:not(.hidden)');assert.match(await p.locator('#modalTitle').textContent(),new RegExp(title.replaceAll('/','\\/')));assert.ok((await p.locator('#turnSummary').textContent()).includes(label));
  const before=JSON.stringify(h.room.state),deadline=h.room.actionClock.deadlineMs;
  for(const [width,height]of [[1440,900],[768,1024],[844,390]]){await p.setViewportSize({width,height});const cdp=await h.contexts[0].newCDPSession(p);await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});await cdp.detach();
   // The client schedules viewport layout on the next animation frame.
   await p.evaluate(()=>new Promise(resolve=>window.requestAnimationFrame(()=>window.requestAnimationFrame(()=>resolve()))));
   const colors=await p.locator('#modalBody > .card-tag + .kv b').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).color));
   if(phase==='buy')assert.equal(colors.length,1);
   for(const color of colors){
    const [r,g,b]=color.match(/\d+/g).map(Number).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
    // Conservative lower bound for the light end-to-end paper gradient.
    assert.ok((0.87+0.05)/(0.2126*r+0.7152*g+0.0722*b+0.05)>=4.5,phase+' '+color);
   }
   const info=await p.locator('#modal .modal').evaluate(el=>{const r=el.getBoundingClientRect(),style=getComputedStyle(el);return {width:r.width,x:r.x,bg:style.backgroundColor,font:style.fontFamily};});assert.ok(info.x>=0&&info.width<=width,JSON.stringify({phase,width,height,info}));const rgb=info.bg.match(/\d+/g).map(Number);assert.ok(rgb[0]>180&&rgb[0]>=rgb[2],info.bg);assert.equal(/Georgia|Times New Roman/.test(info.font),false);assert.ok(await p.locator('#modalBody button').count()>0);}
  assert.equal(JSON.stringify(h.room.state),before);assert.equal(h.room.actionClock.deadlineMs,deadline);
 }
 assert.deepEqual(h.errors,[]);
});

test('有限双人页面流程：买地、转让返回、股票成交、只读查看与结算',{timeout:30000},async()=>{
 const s=f.game(2);s.firstRoundDone=true;s.world.status='stopped';s.phase='waiting_roll';s.pending=null;s.diceBag=[1];await h.fixture(s);const p=h.pages[0];await p.click('#btnRoll');await p.waitForSelector('#modal:not(.hidden)');assert.match(await p.locator('#modalBody').textContent(),/操作后现金/);await p.getByRole('button',{name:/^确认购买 −￥[\d,]+$/}).click();await p.waitForFunction(()=>game.cities['内罗毕'].ownerId==='p0');
 const stock=globalThis.structuredClone(h.room.state);stock.turnIndex=0;stock.phase='stock';stock.pending={playerId:'p0',kind:'go_stock',after:'end'};require('../src/stocks').openStockWindow(stock,'p0');await h.fixture(stock);await p.locator('button[data-city="内罗毕"][data-kind="buy"][data-delta="1"]').click();await p.click('#btnStockTransfer');await p.getByRole('button',{name:'返回',exact:true}).click();await p.click('#btnStockConfirm');await p.waitForFunction(()=>game.players[0].stocks['内罗毕']===1);
 const state=JSON.stringify(h.room.state),deadline=h.room.actionClock.deadlineMs;for(const id of ['btnAssets','btnBank']){await p.click('#'+id);if(id==='btnAssets'){assert.equal(await p.locator('#modalBody').getByRole('button',{name:'股票转让',exact:true}).count(),0);assert.match(await p.locator('#modalBody').textContent(),/股票转让：仅经过起点/);}await p.getByRole('button',{name:'关闭',exact:true}).last().click();}await p.click('#btnRules');await p.click('#btnRulesClose');assert.equal(JSON.stringify(h.room.state),state);assert.equal(h.room.actionClock.deadlineMs,deadline);
 await p.evaluate(()=>document.getElementById('btnDisband').click());await p.waitForFunction(()=>game.phase==='game_over');assert.equal(h.room.gameRecord.endReason,'disband');assert.match(await p.locator('#modalTitle').textContent(),/对局结束/);assert.deepEqual(h.errors,[]);
});


test('卖股自救后当前缺口按实际现金减少，初始欠款与决定期限保持原值',async()=>{
 const s=f.game(2);f.own(s,'p0','内罗毕');s.phase='self_rescue';s.pending={playerId:'p0',kind:'self_rescue',due:10000,reason:'指定债务'};s.players[0].cash=-10000;s.players[0].stocks['内罗毕']=2;s.stocks['内罗毕'].holders.p0=2;
 await h.fixture(s);const p=h.pages[0],price=s.stocks['内罗毕'].price,deadline=h.room.actionClock.deadlineMs;
 const shortage=()=>p.locator('#modalBody .kv').filter({has:p.locator('span',{hasText:'当前资金缺口'})}).locator('b');
 assert.equal(await shortage().textContent(),'￥10,000');await p.locator('#modalBody button').filter({hasText:'卖出 2 股 +'}).click();
 await p.waitForFunction(()=>game.players[0].stocks['内罗毕']===0);
 assert.equal(h.room.state.players[0].cash,-10000+2*price);assert.equal(await shortage().textContent(),'￥'+(10000-2*price).toLocaleString('zh-CN'));assert.equal(h.room.state.pending.due,10000);assert.equal(h.room.actionClock.deadlineMs,deadline);
});

test('卖股自救可选择部分股数、预览缺口并拒绝越界输入',async()=>{
 const s=f.game(2);f.own(s,'p0','内罗毕');s.phase='self_rescue';s.pending={playerId:'p0',kind:'self_rescue',due:10000,reason:'指定债务'};s.players[0].cash=-10000;s.players[0].stocks['内罗毕']=4;s.stocks['内罗毕'].holders.p0=4;
 await h.fixture(s);const p=h.pages[0],card=p.locator('[data-rescue-city="内罗毕"]'),input=card.locator('input'),button=card.locator('button').last(),price=s.stocks['内罗毕'].price,deadline=h.room.actionClock.deadlineMs;
 await input.fill('0');assert.equal(await button.isDisabled(),true);await input.fill('5');assert.equal(await button.isDisabled(),true);await input.fill('1.5');assert.equal(await button.isDisabled(),true);
 await input.fill('1');assert.equal(await button.isDisabled(),false);assert.match(await card.textContent(),/剩余持股 3 股/);await button.click();await p.waitForFunction(()=>game.players[0].stocks['内罗毕']===3);
 assert.equal(h.room.state.players[0].cash,-10000+price);assert.equal(h.room.state.stocks['内罗毕'].holders.p0,3);assert.equal(h.room.actionClock.deadlineMs,deadline);assert.match(await p.locator('#modalBody').textContent(),new RegExp((10000-price).toLocaleString('zh-CN')));
});

test('建房资金不足可抵押其他城市后返回建房，待建房城市保留且时限不刷新',async()=>{
 const s=f.game(2);f.own(s,'p0','内罗毕','开普敦');s.players[0].cash=0;s.players[0].position=s.board.find(x=>x.cityId==='内罗毕').id;s.cities['内罗毕'].buildReady=true;s.phase='build_decide';s.pending={playerId:'p0',cityId:'内罗毕'};
 await h.fixture(s);const p=h.pages[0],deadline=h.room.actionClock.deadlineMs;assert.equal(await p.getByRole('button',{name:'暂无房屋可拆',exact:true}).isDisabled(),true);assert.equal((await p.locator('#modalBody').textContent()).includes('NaN'),false);assert.equal(await p.getByRole('button',{name:/建造 1 级/}).isDisabled(),true);
 await p.getByRole('button',{name:/^募集资金（差 ￥[\d,]+）$/}).click();assert.equal(await p.locator('#modalTitle').textContent(),'建房募集资金');assert.equal(await p.locator('#modalBody .bank-mortgage-row').count(),1);assert.match(await p.locator('#modalBody .bank-mortgage-row').textContent(),/开普敦/);
 await p.getByRole('button',{name:'返回建房',exact:true}).click();assert.equal(await p.locator('#modalTitle').textContent(),'建房 / 拆房');await p.getByRole('button',{name:/^募集资金（差 ￥[\d,]+）$/}).click();await p.getByRole('button',{name:'抵押',exact:true}).click();
 await p.waitForFunction(()=>game.cities['开普敦'].mortgaged);assert.equal(await p.locator('#modalTitle').textContent(),'建房募集资金');assert.match(await p.locator('#modalBody').textContent(),/资金已足够/);await p.getByRole('button',{name:'返回建房',exact:true}).click();assert.equal(h.room.state.cities['内罗毕'].mortgaged,false);assert.equal(h.room.actionClock.deadlineMs,deadline);assert.equal(await p.getByRole('button',{name:/建造 1 级/}).isDisabled(),false);
 await p.getByRole('button',{name:/建造 1 级/}).click();await p.waitForFunction(()=>game.cities['内罗毕'].houseLevel===1);
});

// Fixed viewport samples reset Chromium's retained emulated page scale after PC/tablet/phone switches. Actual 200% zoom is covered separately.
test.afterEach(async t=>{if(t.error&&h){const fs=require('node:fs'),path=require('node:path'),dir=process.env.E2E_EVIDENCE_ROOT||'docs/mobile-compact-board/debug';fs.mkdirSync(dir,{recursive:true});await h.pages[0].screenshot({path:path.join(dir,'atlas-'+t.name.slice(0,6)+'.png')});const boxes=await h.pages[0].evaluate(()=>Object.fromEntries(['board','boardScale','boardWrap','gameMain','actionBar','btnRoll','modal','modalBody'].map(id=>[id,{rect:document.getElementById(id).getBoundingClientRect().toJSON(),style:getComputedStyle(document.getElementById(id)).cssText}])));fs.writeFileSync(path.join(dir,'atlas-'+t.name.slice(0,6)+'.json'),JSON.stringify(boxes,null,2));}});
