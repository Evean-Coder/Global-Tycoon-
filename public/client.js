'use strict';
/* global ContextualRules, BoardLayout, BoardPresentation, MobileOrientation, PhoneLayout, StockInvestmentView, ManagementEconomyView, TurnExperienceView, V3Experience */

/* exported afterReceipt, emitAct, downloadRecord, openReplay, replayPrev, replayNext, replayPlay, replayClose, clickTransferEntry, submitTransfer, returnFromTransfer, resumeStockView, startSelectedGame, returnToRoom, openBank */

// PWA：注册 service worker（缓存静态资源，离线可用）
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// 移动端：底部操作栏高度变化时动态调整页面底部留白，避免遮挡事件记录等内容
function fitActionBarPadding() {
  const ab = document.getElementById('actionBar');
  const gm = document.getElementById('gameMain');
  if (!ab || !gm) return;
  gm.style.paddingBottom = '8px';
  const board = document.getElementById('board');
  if (board?.getClientRects().length) {
    const occupied = board.getBoundingClientRect().top + window.scrollY + ab.offsetHeight + 36;
    document.documentElement.style.setProperty('--board-available', Math.max(0, window.innerHeight - occupied) + 'px');
  }
}
window.addEventListener('load', fitActionBarPadding);
window.addEventListener('resize', fitActionBarPadding);

const socket = io({ auth: {clientRouteRevision:'opportunity-routes-v1',clientQuickRevision:'quick-mode-v1',stockInvestmentProtocol:2,managementEconomyProtocol:1,turnExperienceProtocol:1,rulesProtocol:1}, transports: ['websocket', 'polling'], tryAllTransports: true });
let me = { name: '', roomCode: null };
let game = null;
let offlineReceivedAt=0;
window.setInterval(()=>{if(game?.connectionStatus?.waits?.length)updateWaitBanner();},1000);
let awaitingPlayerId = null;
let stockDraft = {};
const transferDraft = {};
let stockContext = null;
let stockViewMode=null,stockViewingGameId=null,stockMarketScroll=null;
let stockGeneration = 0;
let activeRequest = null;
let disconnectedNames = [];
let roomHostId = null;
let pendingToken = null;
let clientLog = [];
let lastEventId = -1;
let lastGameJson = '';
let lastPos = {};
let animBusy = false;
let animQueued = null;
let diceAnimating = false;
let receiptPending = false;
let stockAutoShown = false;
let timerIv = null;
let lastRecord = null;
let latestState = null;
let actionPending = false;
let choiceRenderKey = '';
let newsGameId=null;
let routeDraft = null;
let requestSequence = 0;
let lobbyRequest = null;
let lastRoomState = null;
let restoringSession = false;
let lobbyFeedback = '';
let transferReturn = null;
let toastTimer = null;
let moveTimer = null, diceFinishTimer = null;
let animationGeneration = 0, quickTimerIv = null, quickTimeAnchor = null;
let bankContext = null, bankDraft = {}, bankRequest = null, stockRenderKey = null, stockScroll = null, boardLayoutMode = null, modalReadContext=null;
let compactMapZoom=false;
let phoneLayout=null,phoneUnzoomedSize=null,phoneOrientationKey=null,phoneFeedbackPaused=false,phoneFeedbackCount=0,phoneFeedbackAt=0;
function layoutMode() { return BoardLayout.mode(window.innerWidth,window.innerHeight,orientationController.isPhone()); }
function compactBoard(){return layoutMode()==='compact-landscape';}
function syncPhoneLayout(){
 if(typeof PhoneLayout==='undefined')return null;
 const phone=orientationController.isPhone(),orientation=window.screen.orientation?.type||String(window.innerWidth>window.innerHeight);
 if(orientation!==phoneOrientationKey){phoneOrientationKey=orientation;phoneUnzoomedSize=null;}
 let probe=$('phoneSafeProbe');
 if(!probe){
  probe=document.createElement('span');probe.id='phoneSafeProbe';probe.setAttribute('aria-hidden','true');document.body.append(probe);
  // Insets can change without a layout viewport resize (browser chrome or a
  // cutout update). Observe the padding box, not its always-zero content box.
  if('ResizeObserver' in window)new window.ResizeObserver(requestPieceLayout).observe(probe,{box:'border-box'});
 }
 const css=window.getComputedStyle(probe),visual=window.visualViewport;
 const sample={phone,physicalLandscape:orientationController.isLandscape(),layoutWidth:document.documentElement.clientWidth||window.innerWidth,layoutHeight:document.documentElement.clientHeight||window.innerHeight,
  visibleWidth:visual?.width,visibleHeight:visual?.height,offsetLeft:visual?.offsetLeft,offsetTop:visual?.offsetTop,scale:visual?.scale,
  safeTop:parseFloat(css.paddingTop),safeRight:parseFloat(css.paddingRight),safeBottom:parseFloat(css.paddingBottom),userZoom:compactMapZoom,previousUnzoomedSize:phoneUnzoomedSize};
 phoneLayout=PhoneLayout.compute(sample);
 if(phoneFeedbackPaused&&phoneLayout.active&&!compactMapZoom)Object.assign(phoneLayout,{mapMode:'scroll',reasonCode:'layout_feedback',minBoardWidth:Math.max(483,phoneLayout.minBoardWidth),minBoardHeight:Math.max(180,phoneLayout.minBoardHeight)});
 if(!phoneLayout.magnified)phoneUnzoomedSize={width:phoneLayout.width,height:phoneLayout.height};
 document.body.classList.toggle('phone-screen',phone);
 const properties={'frame-width':phoneLayout.frameWidth,'frame-height':phoneLayout.frameHeight,'safe-top':phoneLayout.safeTop,'safe-right':phoneLayout.safeRight,'safe-bottom':phoneLayout.safeBottom,
  'header-height':phoneLayout.headerHeight,'footer-height':phoneLayout.footerHeight,'side-width':phoneLayout.sideWidth,'board-height':phoneLayout.boardHeight,'map-min-width':phoneLayout.minBoardWidth,'map-min-height':phoneLayout.minBoardHeight,
  'label-font':phoneLayout.labelFont,'number-font':phoneLayout.numberFont,'number-width':phoneLayout.numberWidth,'glyph-size':phoneLayout.glyphSize,
  'modal-left':phoneLayout.modalRect.left,'modal-top':phoneLayout.modalRect.top,'modal-width':phoneLayout.modalRect.width,'modal-height':phoneLayout.modalRect.height};
 for(const [key,value]of Object.entries(properties)){const name='--phone-'+key,text=value+'px';if(document.body.style.getPropertyValue(name)!==text)document.body.style.setProperty(name,text);}
 const columns=String(phoneLayout.availableWidth>=720?3:phoneLayout.availableWidth>=520?2:1);
 if(document.body.style.getPropertyValue('--phone-card-columns')!==columns)document.body.style.setProperty('--phone-card-columns',columns);
 for(const [key,value]of Object.entries({phoneDensity:phoneLayout.density,phoneTile:phoneLayout.tileLayout,phoneMap:phoneLayout.mapMode,phoneActions:phoneLayout.footerHeight===44?'1':'2',phoneSidebar:phoneLayout.sideWidth<96?'narrow':'normal'}))if(document.body.dataset[key]!==value)document.body.dataset[key]=value;
 if($('phoneFitStatus')&&$('phoneFitStatus').textContent!==PhoneLayout.reason(phoneLayout.reasonCode))$('phoneFitStatus').textContent=PhoneLayout.reason(phoneLayout.reasonCode);
 return phoneLayout;
}
function phoneDiagnostic(){return phoneLayout?{revision:'phone-fit-v1',...PhoneLayout.diagnostic(phoneLayout),features:{visualViewport:!!window.visualViewport,fullscreen:typeof document.documentElement.requestFullscreen==='function'}}:null;}
async function copyPhoneDiagnostic(){
 const data=phoneDiagnostic();if(!data)return;const text=JSON.stringify(data,null,2);$('phoneDiagnosticText').textContent=text;
 try{if(!navigator.clipboard)throw new Error('clipboard unavailable');await navigator.clipboard.writeText(text);toast('屏幕适配信息已复制');}
 catch{$('phoneDiagnostic').open=true;toast('可长按选取下方适配信息');}
}
async function requestPhoneFullscreen(){
 if(typeof document.documentElement.requestFullscreen!=='function'){toast('此浏览器不支持全屏，可收起工具栏或放大地图查看');return;}
 const button=$('btnPhoneFullscreen');button.disabled=true;let timer;
 try{await Promise.race([document.documentElement.requestFullscreen(),new Promise((_,reject)=>{timer=window.setTimeout(()=>reject(new Error('fullscreen timeout')),2000);})]);}
 catch{toast('未能进入全屏，仍可继续当前对局');}
 finally{window.clearTimeout(timer);button.disabled=false;requestPieceLayout();}
}
function placeBoardSurfaces(){
  if(!game)return;
  const anchors=BoardLayout.geometry(layoutMode()).anchors,scale=$('boardScale').getBoundingClientRect(),first=$('board').children[anchors[0]]?.getBoundingClientRect(),lastTop=$('board').children[anchors[1]]?.getBoundingClientRect(),lastBottom=$('board').children[anchors[2]]?.getBoundingClientRect();
  if(!first||!lastTop||!lastBottom)return;
  const landscape=layoutMode()!=='perimeter',inset=landscape?2:0;
  const left=first.right-scale.left+inset,top=first.bottom-scale.top+inset,width=lastTop.left-scale.left-left-inset,height=lastBottom.top-scale.top-top-inset;
  if(width<=0||height<=0)return;
  Object.assign($('boardMap').style,{left:left+'px',top:top+'px',right:'auto',bottom:'auto',width:width+'px',height:height+'px'});
  Object.assign($('atlasPanels').style,{left:(left+width*.07)+'px',top:(top+height*.14)+'px',width:(width*.86)+'px',height:(height*.72)+'px'});
}
function syncResponsiveLayout() {
  const fit=syncPhoneLayout();
  const compact=compactBoard(),landscape=layoutMode()!=='perimeter';
  document.body.classList.toggle('landscape-game',landscape);
  document.body.classList.toggle('compact-game',compact);
  if(compact){
    if($('compactStatus').parentElement!==document.querySelector('header'))document.querySelector('header').append($('compactStatus'));for(const id of ['turnInfo','managementStatus','waitBanner'])if($(id).parentElement!==$('compactTurn'))$('compactTurn').append($(id));for(const id of ['timer','quickClockBar'])if($(id).parentElement!==$('compactStatus'))$('compactStatus').append($(id));
    if($('compactInfoModal').classList.contains('hidden'))restoreCompactPanels();
  }else{
    $('view-game').insertBefore($('mapScrollHint'),$('gameMain'));$('view-game').insertBefore($('quickClockBar'),$('mapScrollHint'));$('view-game').insertBefore($('compactStatus'),$('quickClockBar'));
    $('actionBar').insertBefore($('turnInfo'),$('actionBar').querySelector('.spacer'));$('actionBar').insertBefore($('managementStatus'),$('dice'));$('actionBar').append($('timer'));$('view-game').insertBefore($('waitBanner'),$('view-game').firstElementChild);
    restoreCompactPanels();hideOverlay('compactInfoModal');
  }
  document.body.classList.toggle('compact-map-zoom',compact&&(fit?fit.mapMode==='zoom':compactMapZoom));
  document.body.classList.toggle('compact-map-scroll',compact&&(fit?fit.mapMode==='scroll':$('boardWrap').clientHeight<177||$('boardWrap').clientWidth<405));
  if(typeof V3Experience!=='undefined')V3Experience.syncTipMount();
  $('actionBar').insertBefore($('btnManagement'),$('btnAssets'));
  $('actionBar').insertBefore($('btnBank'),$('btnEndTurn'));
  $('boardScale').insertBefore($('boardMap'),$('pieces'));
  if(landscape){$('side').prepend($('mapScrollHint'));}
  else {$('view-game').insertBefore($('mapScrollHint'),$('gameMain'));for(const property of ['left','right','top','bottom','width','height','max-height'])$('boardMap').style.removeProperty(property);}
  $('mapScrollHint').textContent=compact&&fit?PhoneLayout.reason(fit.reasonCode):compact?'完整42格 · 点击地块查看详情':'棋盘可独立滑动 · 点地块看详情';
  syncCompactControls();
  placeBoardSurfaces();
  orientationController.sync();
}

function syncCompactControls(){
 const interactive=compactBoard()&&phoneLayout?.headerHeight!==24;
 $('turnInfo').tabIndex=interactive?0:-1;$('turnInfo').setAttribute('role',interactive?'button':'status');
 $('btnZoomMap').textContent=compactMapZoom?'恢复默认视图':'放大地图';
}
function restoreCompactPanels(){
 if($('newsBar').parentElement!==$('atlasPanels'))$('atlasPanels').prepend($('newsBar'));
 if($('side').parentElement!==$('gameMain'))$('gameMain').append($('side'));
}
function openCompactInfo(target){if(!compactBoard())return;for(const id of ['newsBar','side'])$('compactInfoBody').append($(id));showOverlay('compactInfoModal');if(target)window.requestAnimationFrame(()=>$(target)?.scrollIntoView({block:'start'}));}

function stopVisualAnimations() {
  clearBoardEffects();
  animationGeneration++;
  clearInterval(moveTimer);clearTimeout(diceFinishTimer);
  moveTimer=null;diceFinishTimer=null;
  animBusy=false;diceAnimating=false;animQueued=null;
  $('dice').classList.remove('rolling');
}
function quickGame(state=game) { return state?.quickRevision === 'quick-mode-v1'; }
function updateQuickTime(time) {
  if (!quickGame(latestState) || time?.gameId !== latestState.gameId) {
    if (!quickGame(latestState)) {clearInterval(quickTimerIv);quickTimerIv=null;quickTimeAnchor=null;$('quickClockBar').classList.add('hidden');}
    return;
  }
  if (!Number.isFinite(time.elapsedMs) || time.elapsedMs<0) return;
  const same=quickTimeAnchor?.gameId===time.gameId;
  if(same && time.elapsedMs<quickTimeAnchor.acceptedElapsed) return;
  if(same && time.elapsedMs===quickTimeAnchor.acceptedElapsed && !time.closed) return;
  const point=window.performance.now(),oldElapsed=same?quickTimeAnchor.elapsedMs+(quickTimeAnchor.closed?0:point-quickTimeAnchor.receivedAt):0;
  const durationMs=time.durationMs??latestState?.rules?.durationMs??1800000;
  quickTimeAnchor={gameId:time.gameId,durationMs,elapsedMs:time.closed?time.elapsedMs:Math.max(oldElapsed,time.elapsedMs),acceptedElapsed:time.elapsedMs,receivedAt:point,closed:time.closed,phase:time.phase||latestState?.rules?.phase||null};
  clearInterval(quickTimerIv);quickTimerIv=null;$('quickClockBar').classList.remove('hidden');
  const render=()=>{
    const a=quickTimeAnchor,curElapsed=a.elapsedMs+(a.closed?0:window.performance.now()-a.receivedAt),remain=Math.max(0,Math.ceil((a.durationMs-curElapsed)/1000));
    $('quickTimer').textContent=a.closed?'已结束':String(Math.floor(remain/60)).padStart(2,'0')+':'+String(remain%60).padStart(2,'0');
    const isS15=latestState?.rules?.profileId==='speed_s15';
    const stage=latestState?.rules?.rentStages;
    let multText='';
    if(isS15&&Array.isArray(stage)){
      let mult=100;
      for(const [atMs,m] of stage)if(curElapsed>=atMs)mult=m;
      multText=' · 租金 '+mult+'%';
      if(!a.closed && typeof V3Experience!=='undefined'){
        const stageKey='s15_rent_'+mult;
        if(a.lastStageKey!==stageKey){
          const initial=a.lastStageKey===undefined;
          a.lastStageKey=stageKey;
          if(!initial && mult>100)window.TycoonSound?.playStageEvent(a.gameId,stageKey,'turn');
        }
        if(remain<=60 && !a.lastMinutePlayed){
          a.lastMinutePlayed=true;
          window.TycoonSound?.playStageEvent(a.gameId,'last_minute','turn');
        }
      }
    }
    const modeLabel=isS15?'极速试玩 S15':(latestState?.rules?.profileId==='quick_qb'?'快速模式 QB':'快速模式');
    const leadEl=$('quickClockBar').querySelector('span');
    if(leadEl && leadEl.firstChild && leadEl.firstChild.nodeType===3)leadEl.firstChild.nodeValue=modeLabel+' · 整局剩余 ';
    $('quickEndHint').textContent=a.closed?'结果已按实际净资产结算':remain===0?'等待服务器结算…':(isS15&&remain<=60?'最后一分钟！到时封盘结算':remain<=120?'即将封盘：剩余不足2分钟':remain<=300?'即将封盘：剩余不足5分钟':'到时封盘，按净资产排名')+multText;
    updateV3StatusBar(curElapsed);
  };
  render();if(!time.closed)quickTimerIv=setInterval(render,250);
}
function netSummaryHTML(a) {
  return kv('现金（可支付余额）',fmt(a.cash))+kv('城市标准价值',fmt(a.propertyValue))+kv('机场价值',fmt(a.airportValue))+kv('持股报价价值',fmt(a.stockValue))+kv('待结经营收益',fmt(a.retainedPending))+kv('原资产总值',fmt(a.grossAssets))+kv('抵押本金（负债）',fmt(a.mortgagePrincipal))+kv('抵押利息（负债）',fmt(a.mortgageInterest))+kv('净资产',fmt(a.netAssets),'g');
}

const $ = (id) => document.getElementById(id);
let pendingLandscapeStart=null;
const orientationController=MobileOrientation.create({active:()=>document.body.classList.contains('game-active')||!!pendingLandscapeStart||lobbyRequest?.event==='startGame',key:()=>latestState?.gameId||pendingLandscapeStart?.roomCode||'entry',onLandscape:()=>{
  const intent=pendingLandscapeStart;pendingLandscapeStart=null;
  if(intent&&me.roomCode===intent.roomCode&&roomHostId===socket.id&&(!lastRoomState?.started||latestState?.phase==='game_over'))sendLobbyRequest('startGame',{gameMode:lastRoomState?.gameMode||'normal'});
  syncManagement();
}});
$('btnManagement').onclick=()=>openActiveManagement();
$('btnManagementRules').onclick=()=>{document.body.classList.add('management-help');openRulesTopic('property','management');};
$('btnLocate').onclick=()=>{const position=playerById(me.gameId)?.position;document.querySelector('#board [data-square-id="'+position+'"]')?.scrollIntoView({block:'center',inline:'nearest'});};
let pieceResizeFrame = 0;
function requestPieceLayout(source) {
  // ResizeObserver feedback has a bounded budget; a real viewport event or a
  // player view action starts a fresh attempt. Keep a readable map if it loops.
  if(Array.isArray(source)){
    if(phoneFeedbackPaused)return;
    const now=window.performance.now();if(now-phoneFeedbackAt>100)phoneFeedbackCount=0;phoneFeedbackAt=now;
    if(++phoneFeedbackCount>24)phoneFeedbackPaused=true;
  }else{phoneFeedbackCount=0;phoneFeedbackPaused=false;}
  if (pieceResizeFrame) return;
  pieceResizeFrame = window.requestAnimationFrame(() => {
    pieceResizeFrame = 0;
    if(!game||!document.body.classList.contains('game-active')){syncPhoneLayout();return;}
    syncResponsiveLayout();
    if(boardLayoutMode!==layoutMode())renderBoard();
    placeBoardSurfaces();
    renderPieces();
  });
}
let boardGeometryObserver=null;
if ('ResizeObserver' in window){boardGeometryObserver=new window.ResizeObserver(requestPieceLayout);boardGeometryObserver.observe($('board'));}
document.fonts?.ready.then(requestPieceLayout);
if ('ResizeObserver' in window) {
  const chromeLayout = new window.ResizeObserver(fitActionBarPadding);
  for (const id of ['newsBar', 'waitBanner', 'quickClockBar', 'actionBar']) chromeLayout.observe($(id));
}
for(const event of ['resize','orientationchange','load'])window.addEventListener(event,requestPieceLayout);
for(const event of ['resize','scroll'])window.visualViewport?.addEventListener(event,requestPieceLayout);
document.addEventListener('fullscreenchange',requestPieceLayout);

function show(id) {
  ['view-lobby', 'view-room', 'view-game'].forEach((v) => $(v).classList.toggle('hidden', v !== id));
  document.body.classList.toggle('game-active', id === 'view-game');
  if(id!=='view-game')for(const name of ['compact-game','landscape-game','compact-map-zoom','compact-map-scroll'])document.body.classList.remove(name);
  syncPhoneLayout();
  fitActionBarPadding();
  orientationController.sync();
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

const fmt = (n) => '￥' + Math.round(n).toLocaleString('zh-CN');
const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function stockKey(state) {
  if (!state || state.phase === 'game_over') return null;
  if (StockInvestmentView.enabled(state)) {const c=state.self?.stockInvestment?.context;return c?JSON.stringify([state.gameId,state.self.playerId,c.kind,c.id]):null;}
  if (state.ruleVersion === 2) {
    const w = state.self?.stockWindow;
    return w && w.playerId === state.self.playerId ? JSON.stringify([state.gameId,state.self.playerId,w.windowId]) : null;
  }
  if (!['stock','trade_confirm'].includes(state.phase)) return null;
  const playerId = state.phase === 'trade_confirm' ? state.pending?.fromId : state.pending?.playerId;
  if (playerId !== me.gameId) return null;
  const base = JSON.stringify([state.roomCode,state.startedAt,playerId]);
  return stockContext?.legacyBase === base ? stockContext.key : base+':'+(stockGeneration+1);
}
function syncStockContext(state) {
  const key = stockKey(state);
  if (key === stockContext?.key) return;
  if (activeRequest?.context && activeRequest.context.generation === stockContext?.generation) {
    activeRequest = null; actionPending = false; document.body.classList.remove('action-pending');
  }
  stockGeneration++;
  transferReturn = null;
  stockDraft = {}; for (const id of Object.keys(transferDraft)) delete transferDraft[id];
  stockAutoShown = false;
  stockContext = key ? {key,generation:stockGeneration,legacyBase:state.ruleVersion===2?null:JSON.stringify([state.roomCode,state.startedAt,me.gameId]),status:'editing',error:'',pendingRequest:null,receipt:null} : null;
}
function captureStockContext() {
  return stockContext ? {key:stockContext.key,generation:stockContext.generation} : null;
}
function isCurrentStockContext(context) {
  return !!context && context.key === stockContext?.key && context.generation === stockContext.generation && context.key === stockKey(latestState || game);
}
function stockReady() {
  if(StockInvestmentView.enabled(game))return !!stockContext&&!!game.self.stockInvestment.context&&isMyTurn()&&!animBusy&&!diceAnimating&&stockKey(game)===stockContext.key&&game.revision===latestState?.revision;
  return !!stockContext && game?.phase === 'stock' && isMyTurn() && !animBusy && !diceAnimating &&
    stockKey(game) === stockContext.key && (game.ruleVersion !== 2 || (game.revision === latestState?.revision && latestState.phase === 'stock'));
}
function refreshStockDraftQuotes() {
  if (!stockReady()) return;
  for (const [id,d] of Object.entries(stockDraft)) {
    const st=game.stocks[id]; if (st) d.basis={price:st.price,quoteVersion:st.quoteVersion,listingEpoch:st.listingEpoch,...(StockInvestmentView.enabled(game)?{exit:StockInvestmentView.exit(game,id,d.sell||0)}:{})};
  }
  stockContext.status='editing';stockContext.error='报价已更新，请核对金额后确认交易。';renderStock();
}

function saveReconnect(data) {
  try { localStorage.setItem('gt_reconnect', JSON.stringify(data)); }
  catch { toast('浏览器未允许保存重连身份；刷新后可能需要重新加入。'); }
}
function loadReconnect() { try { return JSON.parse(localStorage.getItem('gt_reconnect') || 'null'); } catch { return null; } }
function clearReconnect() { try { localStorage.removeItem('gt_reconnect'); } catch { /* 受限存储不阻断退出。 */ } }

function updateWaitBanner() {
  $('btnMissions')?.classList.toggle('hidden',!game?.self?.businessMission);
  const banner = $('waitBanner');
  if (!banner) return;
  const status=game?.connectionStatus;
  if(status&&game.phase!=='game_over'){
    const names=status.offlineIds.map(id=>playerById(id)?.name||id);
    const waits=status.waits.map(w=>(playerById(w.playerId)?.name||w.playerId)+' 最多等待'+Math.max(0,w.secondsRemaining-Math.floor((window.performance.now()-offlineReceivedAt)/1000))+'秒');
    banner.textContent=status.paused?(status.reason==='self_rescue'?'等待离线玩家重连自救；不会自动破产':'全员离线暂停；快速模式总时限继续'):(names.join('、')+' 离线；'+(waits.length?waits.join('，')+'后保守托管':'在线玩家继续，离线回合保守托管'));
    banner.classList.toggle('hidden',!names.length);syncCompactNotice();return;
  }
  const aliveOffline = disconnectedNames.filter((n) => {
    const gp = game ? game.players.find((p) => p.name === n) : null;
    return !gp || gp.alive; // 已破产玩家掉线不提示暂停
  });
  if (aliveOffline.length && game && game.phase !== 'game_over') {
    banner.textContent = '⏸ ' + aliveOffline.join('、') + (quickGame() ? ' 掉线，个人决定暂停；整局时间继续，等待重连…' : ' 掉线，对局暂停，等待重连…');
    banner.classList.remove('hidden');
  } else banner.classList.add('hidden');
  syncCompactNotice();
}
function syncCompactNotice(){const banner=$('waitBanner'),notice=$('compactInfoNotice');notice.textContent=banner.textContent;notice.classList.toggle('hidden',banner.classList.contains('hidden'));banner.title=banner.textContent;}

// ---------- 数值口径（与服务端一致，仅展示） ----------
function v3Rates(state=game) { return typeof V3Experience!=='undefined'?V3Experience.rulesRates(state):{buildStandardPct:60,mortgageRatePct:50,exitPct:90,clearPct:50,rentalPct:20,bankPct:40,basePct:12,windowRounds:3,remotePct:[150,200,300,350],floorPct:150,cooldownLaps:3,usesRegionRentNews:true}; }
function houseInvest(city) { return Math.round(city.price * (v3Rates().buildStandardPct/100) * (city.houseLevel || 0)); }
function cityTotalValue(city) { return city.price + houseInvest(city); }
function mortgageValue(city) { return Math.round(cityTotalValue(city) * (v3Rates().mortgageRatePct/100)); }
function rentFor(city) { let r = Math.round(city.price * (0.3 + 0.3 * (city.houseLevel || 0))); if ((city.houseLevel || 0) >= 4 && city.price >= 15000) r = Math.round(r * 1.1); return r; }
function demolitionRefund(cityId) {const q=game?.self?.quotes.demolish[cityId];return q?.ok?-q.finalAmount:Math.round(game.cities[cityId].price*(v3Rates().buildStandardPct/100)*0.6);}
function updateV3StatusBar(elapsedOverride=null) {
  const bar=$('v3StatusBar');
  if(!bar||typeof V3Experience==='undefined')return;
  if(!game||game.phase==='game_over'){bar.classList.add('hidden');return;}
  const curElapsed=elapsedOverride??(quickTimeAnchor&&quickTimeAnchor.gameId===game.gameId?quickTimeAnchor.elapsedMs+(quickTimeAnchor.closed?0:window.performance.now()-quickTimeAnchor.receivedAt):null);
  const info=V3Experience.phaseBannerData(game,me.gameId,curElapsed);
  if(!info){bar.classList.add('hidden');return;}
  bar.classList.remove('hidden');
  bar.classList.toggle('is-locked',!info.firstDone);
  bar.classList.toggle('is-warning',Boolean(info.warn));
  bar.textContent=info.warn?info.warn+' ｜ '+info.text:info.text;
  if(info.isG && game.rules?.phase?.warnSoon && game.completeRounds){
    window.TycoonSound?.playStageEvent(game.gameId,'g_warn_'+game.completeRounds,'turn');
  }
}
function syncOnboardingHint(state){
  if(typeof V3Experience==='undefined'||!state)return;
  const currentTip=V3Experience.getActiveTip();
  if(currentTip?.topicId==='lobby'&&!currentTip.dedupeKey.startsWith('manual|'))V3Experience.dismissTip(false);
  if(!state.rules?.profileId)return;
  if(state.phase==='game_over'){
    V3Experience.showTip('game_over',{dedupeKey:state.gameId+'|game_over'});
    return;
  }
  const active=V3Experience.getActiveTip();
  const phaseTopics={waiting_roll:'first_roll_lock',buy:'buy_city',build_decide:'build_house',flight:'airport_flight',stock:'stock_holding',self_rescue:'self_rescue'};
  const expected=phaseTopics[state.phase];
  if(active && !active.dedupeKey.startsWith('manual|') && active.topicId!==expected && active.topicId!=='lobby'){
    V3Experience.dismissTip(false);
  }
  if(!isMyTurn() && state.phase!=='self_rescue')return;
  if(state.phase==='waiting_roll' && state.firstRoundDone===false){
    const first=V3Experience.firstRoundStatus(state,me.gameId);
    if(first?.meDone){
      V3Experience.showTip('first_roll_lock',{dedupeKey:state.gameId+'|first_roll_lock|me_done',summary:first.text});
    }
    return;
  }
  const map={buy:'buy_city',build_decide:'build_house',flight:'airport_flight',stock:'stock_holding',self_rescue:'self_rescue'};
  const topic=map[state.phase];
  if(topic){
    V3Experience.showTip(topic,{dedupeKey:state.gameId+'|'+topic+'|'+(state.decision?.decisionId??'')});
  }
}
function totalAssetsFor(p) {
  if (!p) return 0;
  if (game?.ruleVersion === 2 && p.assetSummary) return p.assetSummary.total;
  let t = p.cash;
  for (const id of p.cities) t += cityTotalValue(game.cities[id]);
  t += (p.airports || []).length * 15000;
  for (const cid of Object.keys(game.stocks)) t += (game.stocks[cid].holders[p.id] || 0) * game.stocks[cid].price;
  return t;
}
function playerById(id) { return game ? game.players.find((p) => p.id === id) : null; }
function isMyTurn() { return !['opportunity_choose','route_choose'].includes(game?.phase) && !game?.decision?.paused && awaitingPlayerId === me.gameId; }
function hostName() {
  const h = game && game.players.find((p) => p.socketId === roomHostId);
  return h ? h.name : '';
}

// ---------- 棋盘 ----------
function gridPos(id) { return BoardLayout.position(id,layoutMode()); }
function typeClass(sq) {
  if (sq.type === 'city') return 'g-' + (game.cities[sq.cityId] ? game.cities[sq.cityId].group : '');
  if (sq.type === 'start') return 't-start';
  if (sq.type === 'airport') return 't-airport';
  if (sq.type === 'chance') return 't-chance';
  if (sq.type === 'jail') return 't-jail';
  if (sq.type === 'pole') return 't-pole';
  return 't-rest';
}
function sqLabel(sq) {
  if (sq.type === 'city') {
    const c = game.cities[sq.cityId];
    return (c.country ? c.country + '·' : '') + sq.cityId;
  }
  if (sq.type === 'airport') return sq.airportId;
  return sq.name || { chance: '机会卡', pole: sq.name, jail: '监狱', rest: '休闲', start: '起点' }[sq.type] || '';
}
function renderBoard() {
  boardLayoutMode=layoutMode();
  const board = $('board');
  const oldTiles=new Map([...board.children].map(tile=>[tile.dataset.squareId,tile]));
  for (const sq of game.board) {
    const [r, c] = gridPos(sq.id);
    const div = document.createElement('button');
    div.type = 'button';
    div.className = 'sq ' + typeClass(sq);
    div.dataset.squareId = String(sq.id);
    div.style.gridRow = r;
    div.style.gridColumn = c;
    div.dataset.current=String(playerById(me.gameId)?.position===sq.id);
    let owner = '', sub = '';
    if (sq.type === 'city') {
      const city = game.cities[sq.cityId];
      owner = city.ownerId ? (playerById(city.ownerId)?.name || '') : '';
      if (city.houseLevel > 0) sub += '<span class="lvl">房' + city.houseLevel + '</span>';
      if (city.mortgaged) sub += '<span class="mg">抵</span>';
      div.onclick = () => openCityDetail(sq.cityId); // 无主城市也可查看地价/初始租金
    }
    if (sq.type === 'airport') {
      const a = game.airports[sq.airportId];
      owner = a.ownerId ? (playerById(a.ownerId)?.name || '') : '';
    }
    if (sq.type !== 'city') div.onclick = () => openSquareDetail(sq.id);
    const presentation=BoardPresentation.tile(sq,game);
    if(compactBoard()){div.dataset.owner=String(presentation.ownerId||'');if(presentation.ownerColor){div.style.setProperty('--owner-color',presentation.ownerColor);div.style.setProperty('--owner-tint',presentation.ownerColor+'18');}div.dataset.shortName=presentation.shortLabel;}
    const glyph = { start: '↗', city: '◆', chance: '?', airport: '✈', rest: '☀', jail: '▥', pole: '✦' }[sq.type] || '•';
    div.setAttribute('aria-label', sq.id + ' 号地块：' + sqLabel(sq) + (owner ? '，持有者 ' + owner : ''));
    div.innerHTML = '<span class="num">' + sq.id + '</span><span class="glyph" aria-hidden="true">' + glyph + '</span><span class="nm">' + sqLabel(sq) + '</span>'
      + (sq.type==='city'?'<span class="sq-amount" aria-label="地价 '+game.cities[sq.cityId].price+'">¥'+(game.cities[sq.cityId].price/1000).toFixed(1)+'k</span>':'')
      + (sub ? '<span class="subrow">' + sub + '</span>' : '')
      + (owner ? '<span class="own">' + escapeHTML(owner) + '</span>' : '');
    if(compactBoard()){div.innerHTML='<span class="num">'+sq.id+'</span><span class="glyph">'+presentation.glyph+'</span><span class="nm">'+escapeHTML(presentation.shortLabel)+'</span>';div.setAttribute('aria-label',sq.id+'号 '+presentation.kindLabel+'：'+presentation.fullLabel+'，持有者 '+presentation.ownerName);}
    const floors=sq.type==='city'&&game.cities[sq.cityId].houseLevel;
    if(floors){
      div.setAttribute('aria-label',div.getAttribute('aria-label')+'，房屋'+floors+'级');
      if(compactBoard())div.querySelector('.glyph').innerHTML=buildingArt(floors);
      else {
        div.classList.add('developed');
        div.title=div.getAttribute('aria-label');
        div.querySelector('.nm').textContent=presentation.shortLabel;
        div.querySelector('.lvl').insertAdjacentHTML('afterbegin',buildingArt(floors));
      }
    }
    const prior=oldTiles.get(String(sq.id));
    if(prior){patchDisplayNode(prior,div);oldTiles.delete(String(sq.id));}
    else board.appendChild(div);
  }
  for(const tile of oldTiles.values())tile.remove();
  if(boardGeometryObserver)for(const index of BoardLayout.geometry(layoutMode()).anchors)if(board.children[index])boardGeometryObserver.observe(board.children[index]);
}

// ---------- 掷骰 / 棋子移动动画 ----------
// Shared miniature and property portrait. Each additional floor has its own lit windows.
function buildingArt(level) {
  const roof=45-level*9;
  let windows='';
  for(let i=0;i<level;i++){
    const y=roof+5+i*9;
    windows+='<path fill="#ffe8a1" d="M19 '+y+'l4 2v5l-4-2z m7 3 4 2v5l-4-2z M37 '+(y+4)+'l4-2v5l-4 2z m7-3 4-2v5l-4 2z"/>';
  }
  return '<svg class="tower" aria-hidden="true" viewBox="0 0 66 66"><path fill="#94612e" d="M3 48l30 13 30-13v4L33 65 3 52z"/><path fill="#edce86" d="M3 48l30-13 30 13-30 13z"/>'
    +'<path fill="#28807b" d="M15 '+roof+'l18 8v'+level*9+'l-18-8z"/><path fill="#113d4b" d="M51 '+roof+'l-18 8v'+level*9+'l18-8z"/>'
    +windows+'<path fill="#9ad6bd" stroke="#175361" d="M15 '+roof+'l18-8 18 8-18 8z"/>'
    +(level===4?'<path fill="#f7bf57" d="M26 9l7-9 7 9-7 4z"/>':'')+'</svg>';
}

function pieceXY(posId) {
  const sq = $('board').children[posId];
  if (!sq) return { x: 0, y: 0, width: 0, height: 0 };
  const bd = $('board');
  const br = bd.getBoundingClientRect();
  const sr = sq.getBoundingClientRect();
  return { x: sr.left - br.left + sr.width / 2, y: sr.top - br.top + sr.height / 2, width: sr.width, height: sr.height };
}
function renderPieces() {
  const layer = $('pieces');
  if (!layer || !game) return;
  layer.innerHTML = '';
  const alive = game.players.filter((p) => p.alive);
  const offsets = {};
  alive.forEach((p) => {
    const pos = lastPos[p.id] != null ? lastPos[p.id] : p.position;
    offsets[pos] = (offsets[pos] || 0) + 1;
  });
  const counts = { ...offsets };
  alive.forEach((p) => {
    const pos = lastPos[p.id] != null ? lastPos[p.id] : p.position;
    const xy = pieceXY(pos);
    const idx = offsets[pos]-- - 1;
    if(compactBoard()&&counts[pos]>=2&&idx!==counts[pos]-1)return;
    const d = document.createElement('span');
    d.className = 'piece';
    d.dataset.seat=String(p.seat);
    if(!compactBoard()){
      const token=document.createElement('i');
      token.className='token-sign';
      token.setAttribute('aria-hidden','true');
      d.append(token);
    }
    d.style.background = p.color;d.dataset.playerId=p.id;d.setAttribute('aria-label',p.name+'，'+pos+'号地块');
    if(compactBoard()&&counts[pos]>=2){d.classList.add('piece-group');d.textContent=String(counts[pos]);d.setAttribute('aria-label',counts[pos]+'位玩家在'+pos+'号地块，点地块查看');}
    const columns = Math.min(2, counts[pos]);
    const rows = Math.ceil(counts[pos] / columns);
    const gapX = Math.min(compactBoard()?6:14, xy.width / (columns + 1));
    const gapY = Math.min(compactBoard()?3:14, xy.height / (rows + 1));
    d.style.left = (compactBoard()?xy.x+xy.width/2-4.5:xy.x + (idx % columns - (columns - 1) / 2) * gapX) + 'px';
    d.style.top = (compactBoard()?xy.y+xy.height/2-3:xy.y+(Math.floor(idx / columns) - (rows - 1) / 2)*gapY) + 'px';
    layer.appendChild(d);
  });
}
function movePath(from, to) {
  const cw = [];
  let cur = from;
  while (cur !== to) { cur = (cur + 1) % 42; cw.push(cur); }
  const ccw = [];
  cur = from;
  while (cur !== to) { cur = (cur + 41) % 42; ccw.push(cur); }
  return cw.length <= ccw.length ? cw : ccw;
}
function playMoveAnim(movers, done) {
  const steps = movers.map((p) => ({ id: p.id, path: movePath(lastPos[p.id] != null ? lastPos[p.id] : p.position, p.position) }));
  const maxLen = steps.reduce((m, st) => Math.max(m, st.path.length), 0);
  if (!maxLen) { done(); return; }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const st of steps) lastPos[st.id] = st.path[st.path.length - 1];
    renderPieces();
    done();
    return;
  }
  let i = 0;
  const generation=animationGeneration;
  const iv = moveTimer = setInterval(() => {
    if(generation!==animationGeneration){clearInterval(iv);return;}
    i++;
    for (const st of steps) lastPos[st.id] = st.path[Math.min(i, st.path.length) - 1];
    renderPieces();
    window.TycoonSound?.play('step');
    if (i >= maxLen) { clearInterval(iv);moveTimer=null; done(); }
  }, 220);
}
function clearBoardEffects(){
  document.querySelectorAll('.roll-gem,.cash-flight').forEach(node=>node.remove());
}
function boardEffect(kind){
  const node=document.createElement('div');
  node.className=kind;
  node.setAttribute('aria-hidden','true');
  const map=$('boardMap').getBoundingClientRect();
  if(map.width){
    node.style.left=map.left+map.width/2+'px';
    node.style.top=map.top+map.height*(kind==='cash-flight' ? 0.14 : 0.5)+'px';
  }
  $('view-game').append(node);
  return node;
}
function cashEffect(state){
  if(!game||!state.gameId||game.gameId!==state.gameId||state.phase==='game_over'||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const before=game.players.find(p=>p.id===me.gameId)?.cash;
  const after=state.players.find(p=>p.id===me.gameId)?.cash;
  const delta=after-before;
  if(!Number.isSafeInteger(delta)||!delta)return;
  document.querySelector('.cash-flight')?.remove();
  const fx=boardEffect('cash-flight');
  fx.classList.toggle('outgoing',delta<0);
  fx.textContent='现金 '+(delta>0?'+':'−')+fmt(Math.abs(delta));
  for(let i=0;i<5;i++){
    const coin=document.createElement('i');
    coin.style.setProperty('--spread',(i-2)*19+'px');
    coin.style.animationDelay=i*65+'ms';
    fx.append(coin);
  }
  setTimeout(()=>fx.remove(),1450);
}

function playDiceAnim() {
  window.TycoonSound?.play('roll');
  const el = $('dice');
  if (!el) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    diceAnimating = false;
    if (animQueued) { const st = animQueued; animQueued = null; processState(st); }
    return;
  }
  diceAnimating = true;
  el.classList.add('rolling');
  const generation=animationGeneration;
  document.querySelector('.roll-gem')?.remove();
  const gem=boardEffect('roll-gem');
  gem.textContent='◆';
  setTimeout(()=>gem.remove(),2500);
  el.textContent='掷骰中…';
  diceFinishTimer=setTimeout(() => {
    if(generation!==animationGeneration)return;
    el.textContent='骰子 · 待掷';
    diceFinishTimer=null;
    el.classList.remove('rolling');
    diceAnimating = false;
    if (animQueued) { const st = animQueued; animQueued = null; processState(st); }
  }, 680);
}
function processState(state) {
  const movers = state.players.filter((p) => p.alive && lastPos[p.id] != null && lastPos[p.id] !== p.position);
  if (movers.length) {
    animBusy = true;
    playMoveAnim(movers, () => { animBusy = false; afterAnim(state); });
  } else {
    afterAnim(state);
  }
}
function afterAnim(state) {
  for (const p of state.players) lastPos[p.id] = p.position;
  finishRender(state);
  if (animQueued) { const st = animQueued; animQueued = null; processState(st); }
}
function readingKey(node){return node.id||[node.tagName,node.dataset.bankCity||node.dataset.city||node.dataset.opportunityId||'',node.querySelector(':scope>summary')?.textContent||(['BUTTON','A'].includes(node.tagName)?node.textContent:node.className)].join('|');}
function captureReading(){
  return {gameId:game?.gameId,decisionId:game?.decision?.decisionId,title:$('modalTitle').textContent,views:['newsBar','ledger','modalBody','managementBody','log','compactInfoBody'].map(id=>{const root=$(id);return {id,scroll:root.scrollTop,details:[...root.querySelectorAll('details')].map(node=>({key:readingKey(node),open:node.open})),nested:[...root.querySelectorAll('.ledger-list')].map(node=>({key:readingKey(node),scroll:node.scrollTop})),focus:root.contains(document.activeElement)?readingKey(document.activeElement):null};})};
}
function restoreReading(saved){
  if(saved.gameId!==game?.gameId)return;
  for(const view of saved.views){
    if(view.id==='modalBody'&&(saved.title!==$('modalTitle').textContent||saved.decisionId!==game?.decision?.decisionId&&!modalReadContext))continue;
    const root=$(view.id);
    for(const node of root.querySelectorAll('details')){const prior=view.details.find(item=>item.key===readingKey(node));if(prior)node.open=prior.open;}
    root.scrollTop=view.scroll;
    for(const node of root.querySelectorAll('.ledger-list')){const prior=view.nested.find(item=>item.key===readingKey(node));if(prior)node.scrollTop=prior.scroll;}
    const activeOverlay=document.activeElement?.closest('.overlay:not(.hidden)');
    if(view.focus&&!root.closest('.overlay.hidden')&&(!activeOverlay||activeOverlay.contains(root))){const focus=[...root.querySelectorAll('button,input,summary,a,[tabindex]')].find(node=>readingKey(node)===view.focus&&!node.disabled&&node.getClientRects().length);focus?.focus({preventScroll:true});}
  }
}
function finishRender(state) {
  const reading=captureReading();
  window.TycoonSound?.update(game,state,me.gameId);
  cashEffect(state);
  game = state;offlineReceivedAt=window.performance.now();
  awaitingPlayerId = game.phase === 'waiting_roll' ? game.players[game.turnIndex]?.id : (game.pending?.awaiting || game.pending?.targetId || game.pending?.playerId || null);
  if (state.phase !== 'stock') {
    stockAutoShown = false;
    if(!(StockInvestmentView.enabled(game)&&game.self.stockInvestment.context)&&(stockViewMode!=='market'||stockViewingGameId!==game.gameId||state.phase==='game_over'||(isMyTurn()&&state.phase!=='waiting_roll')))hideOverlay('stockModal');
  }
  renderBoard();
  renderSide();
  renderLedger();
  renderActionBar();
  renderNews();
  updateV3StatusBar();
  syncResponsiveLayout();
  renderPieces();
  renderOpportunities();
  renderRouteChoice();
  syncOnboardingHint(state);
  if (!$('stockModal').classList.contains('hidden')) renderStock();
  if(StockInvestmentView.enabled(game)){const count=(game.self.stockOffers||[]).filter(o=>o.status==='pending'&&o.makerId!==me.gameId).length;$('btnStock').textContent='股票市场'+(count?' · '+count+'份报价':'');if($('investmentOffers')&&!$('investmentOffers').classList.contains('hidden'))renderInvestmentOffers();}
  updateWaitBanner();
  fitActionBarPadding();
  let chanceShown = false;
  const json = JSON.stringify(state);
  if (json !== lastGameJson) {
    lastGameJson = json;
    const ev = state.events || [];
    const fresh = ev.filter((e) => e && e.id != null && e.id > lastEventId);
    if (fresh.length) {
      lastEventId = fresh[fresh.length - 1].id;
      clientLog = fresh.slice().reverse().concat(clientLog).slice(0, 500);
      renderSide();
      const saleFail = fresh.find((e) => e.type === 'sale' && e.text && e.text.indexOf('现金不足，无法购买') >= 0);
      if (saleFail) toast(saleFail.text);
      const chance = fresh.filter((e) => e.type === 'chance');
      if (chance.length && state.phase !== 'game_over') {
        const c = chance[chance.length - 1];
        if (c.text && c.text.indexOf(me.name + ' 抽到机会卡') === 0) {
          receiptPending = true;
          openReceipt(c);
          chanceShown = true;
        }
      }
    }
  }
  // 终局显示优先于尚未确认的机会卡票据，避免旧提示遮住结算。
  if (state.phase === 'game_over') { receiptPending = false;closeManagement();renderGameOver(); return; }
  // 机会卡票据保持显示直到玩家点击「确认」：后续广播（如其他玩家行动）不得自动关闭/替换
  if (!chanceShown && !receiptPending) renderPending();
  finishStockAfterReceipt();
  syncExperience();
  syncManagement();
  restoreReading(reading);
}
function afterReceipt() {
  receiptPending = false;
  closeModal();
  renderPending();
  syncManagement();
}

// ---------- 右侧极简面板 ----------
function renderSide() {
  if (!game) return;
  const meP = game.players.find((p) => p.id === me.gameId);
  if (!meP) return;
  const cur = meP;
  const panel = $('sidePlayer');
  const isHost = hostName() === cur.name;
  const rescueInfo=p=>game.phase==='self_rescue'&&game.pending?.playerId===p.id?'<p class="rescue-player-status"><b>'+escapeHTML(p.name)+' 正在自救</b><span>'+escapeHTML(rescuePaymentReason(game.pending))+'</span><span>还差 '+fmt(Math.max(0,-p.cash))+' · 自救无时限</span></p>':'';
  let state = '';
  if (!cur.alive) state = ' <span class="badge bankrupt">已破产</span>';
  if (cur.jailed) state += ' <span class="badge host">入狱</span>';
  if (cur.frozen) state += ' <span class="badge host">冰冻</span>';
  panel.innerHTML = '<h3>当前玩家</h3>'
    + '<div class="pinfo"><span class="pdot" style="background:' + cur.color + '"></span><b>' + escapeHTML(cur.name) + '</b>' + (isHost ? ' <span class="badge host">房主</span>' : '') + state + '</div>'
    + '<div class="turn-phase">' + (isMyTurn() ? '轮到你行动' : '等待其他玩家行动') + ' · 第 ' + game.rounds + ' 轮</div>'+rescueInfo(cur);
  const others = game.players.filter((p) => p.id !== me.gameId);
  const othersEl = $('sideOthers');
  if (othersEl) {
    othersEl.innerHTML = '<h3>其他玩家</h3>'
      + (others.length ? others.map((p) => {
        let ost = '';
        if (!p.alive) ost = ' <span class="badge bankrupt">已破产</span>';
        if (p.jailed) ost += ' <span class="badge host">入狱</span>';
        if (p.frozen) ost += ' <span class="badge host">冰冻</span>';
        return '<div class="pinfo"><span class="pdot" style="background:' + p.color + '"></span><b>' + escapeHTML(p.name) + '</b>' + ost + '</div>'
          + (p.opportunities?'<div class="public-opportunities">'+p.opportunities.selectedIds.map(id=>game.opportunityCatalog[id].name).join(' · ')+'</div>':'')
          + '<div class="assets">'
          + '<div class="asset-row"><span>' + (game.quickRevision === 'quick-mode-v1' ? '当前净资产' : '总资产') + '</span><b class="total">' + fmt(game.quickRevision === 'quick-mode-v1' && p.netAssetSummary ? p.netAssetSummary.netAssets : totalAssetsFor(p)) + '</b></div>'
          + '<div class="asset-row"><span>当前现金</span><b>' + fmt(p.cash) + '</b></div>'
          + '</div>'+rescueInfo(p);
      }).join('') : '<p class="hint">暂无其他玩家</p>');
  }
  const log = $('log');
  log.innerHTML = '';
  const list = clientLog.filter((e) => e.text).slice(0, 30);
  if (!list.length) log.innerHTML = '<div class="ev">暂无事件记录</div>';
  list.forEach((e, i) => {
    const d = document.createElement('div');
    d.className = 'ev' + (i === 0 ? ' cur' : '');
    d.textContent = e.text;
    log.appendChild(d);
  });
  for (const heading of $('side').querySelectorAll('.panel h3')) {
    heading.tabIndex = 0;
    heading.setAttribute('role', 'button');
    heading.setAttribute('aria-expanded', String(!heading.parentElement.classList.contains('closed')));
  }
}

// ---------- 中心资产台账 ----------
function ledgerCityRow(p, cityId, allowOps) {
  const c = game.cities[cityId];
  const canOpsNow = isMyTurn() && !['auction_bid', 'direct_sale_ask', 'trade_confirm'].includes(game.phase);
  const row = document.createElement('div');
  row.className = 'lrow';
  row.onclick = () => openCityDetail(cityId);
  const nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = (c.country ? c.country + '·' : '') + cityId;
  const info = document.createElement('span');
  info.className = 'info';
  info.innerHTML = '房 <b>' + (c.houseLevel || 0) + '</b> · ' + (c.mortgaged ? '<span class="mg">抵押</span>' : '正常');
  row.appendChild(nm);
  row.appendChild(info);
  if (allowOps && p.id === me.gameId) {
    if (!c.mortgaged) {
      const m = document.createElement('button');
      m.textContent = '抵押';
      m.disabled = !canOpsNow;
      m.title = !canOpsNow ? '轮到你行动时可抵押（竞拍/交易确认期间除外）' : '抵押金 = 总价值 × 50%，无数量限制';
      m.onclick = (e) => { e.stopPropagation(); sendAction({ type: 'mortgage', cityId }); };
      row.appendChild(m);
      if (p.position === 0) {
        const sd = document.createElement('button');
        sd.className = 'risk';
        sd.textContent = '出售';
        sd.onclick = (e) => { e.stopPropagation(); sellChoice(cityId); };
        row.appendChild(sd);
      }
    } else {
      const q=redemptionQuote(cityId),b=document.createElement('button');b.className='secondary';b.dataset.redeemCity=cityId;b.textContent='赎回 '+fmt(q.total);b.disabled=!q.ok;b.title=q.reason||'偿还本金及累计利息';b.onclick=e=>{e.stopPropagation();sendAction({type:'redeem',cityId});};row.append(b);
      const tip = document.createElement('span');
      tip.className = 'info';
      tip.textContent = q.ok?'本金 '+fmt(q.principal)+' + 利息 '+fmt(q.interest):q.reason;
      row.appendChild(tip);
    }
  }
  return row;
}

function renderLedger() {
  const box = $('ledger');
  if (!game || game.phase === 'game_over') { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const meP = game.players.find((p) => p.id === me.gameId);
  const body = $('ledgerBody');
  if (!meP) return;
  body.innerHTML = '';
  if (!meP.alive) {
    box.classList.remove('dim');
    body.innerHTML = '<div class="ledger-liquidate"><h4>破产清算文书</h4>'
      + '<p>你已破产出局。未赎回的抵押城市归银行（债务豁免），其余城市进入拍卖，机场归还银行，持股作废，剩余现金归银行。</p></div>';
    return;
  }
  const waitingRoll = game.phase === 'waiting_roll' && isMyTurn();
  box.classList.toggle('dim', waitingRoll);
  const stocks = Object.entries(meP.stocks || {}).filter(([, n]) => n > 0);
  const stockCount = stocks.reduce((sum, [, n]) => sum + n, 0);
  const mgCount = meP.cities.filter((id) => game.cities[id].mortgaged).length;
  body.innerHTML = '<div class="ledger-title">我的资产 <em>· ' + escapeHTML(meP.name) + '</em></div>'
    + '<div class="ledger-total"><span>'+(quickGame()?'当前净资产':'总资产')+'</span><strong>' + fmt(quickGame()?meP.netAssetSummary.netAssets:totalAssetsFor(meP)) + '</strong></div>'
    + '<div class="ledger-summary">'
    + '<div><span>现金</span><b>' + fmt(meP.cash) + '</b></div>'
    + '<div><span>城市</span><b>' + meP.cities.length + ' 座</b></div>'
    + '<div><span>机场</span><b>' + (meP.airports || []).length + ' 座</b></div>'
    + '<div><span>持股</span><b>' + stockCount + ' 股</b></div></div>';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'ledger-open';
  open.textContent = '查看完整资产 ↗';
  open.onclick = openAssetOverview;
  body.appendChild(open);
  if(TurnExperienceView.enabled(game)){const recent=document.createElement('button');recent.id='btnExperience';recent.type='button';recent.className='ledger-open';recent.textContent='最近经营与分红';recent.onclick=()=>openExperienceReview();body.append(recent);}
  if(game.self?.opportunities){const selected=document.createElement('button');selected.className='ledger-open';selected.type='button';selected.textContent='已选机遇 · '+game.self.opportunities.selectedIds.length+' 项';selected.onclick=()=>{openAssetOverview();$('modalBody').querySelector('.selected-opportunities')?.scrollIntoView({block:'nearest'});};body.append(selected);}
  body.insertAdjacentHTML('beforeend', '<div class="ledger-note">已抵押 ' + mgCount + ' 座 · 无数量限制 · 完整资产中查看城市与操作</div>');
  const support=game.self?.propertySupport;
  const active=game.self?.activeManagement;
  if(active){
    const summary=ContextualRules.managementSummary(game);
    const status=document.createElement('p');status.className='hint';status.textContent=summary.label+(TurnExperienceView.enabled(game)?'':'；'+summary.quotaTexts.join('；'));body.append(status);
    for(const a of (game.promotions||[]).filter(a=>a.playerId===meP.id)){const info=document.createElement('p');info.className='hint';info.textContent=a.cityId+' 促销 · 剩余奖励'+a.remainingRewards+'次 · 第'+a.expiresAfterCompleteRound+'完整轮后结束';body.append(info);}
    if(active.order){const info=document.createElement('p');info.className='hint';info.textContent=active.order.targetId+' 经营订单 · '+(active.order.cancelledReason?'已取消':active.order.paymentsRemaining?(active.order.scheduledPayments?ManagementEconomyView.orderText(active.order,fmt):'后续本人回合各收 '+fmt(active.order.paymentEach)+'，剩余 '+active.order.paymentsRemaining+' 次'):'已结清');body.append(info);}
  }
  if(support&&!support.budgetPurchase&&!support.everOwnedCity&&!support.used){
    const entry=document.createElement('button');entry.className='ledger-open';entry.type='button';
    entry.textContent=support.eligible?'置业扶持 · 查看原价购地机会':'置业扶持 · 无机会 '+support.progress+'/6 回合';
    entry.onclick=openPropertySupport;body.append(entry);
  }
}

let managementDraft=null,managementOpen=false,managementGeneration=0,managementSeenKey=null;
let experienceExpanded=false,experienceGameKey=null,experienceLastEvent=-1,holdingsHistory=false;
function managementReminderSeen(key){
  if(managementSeenKey===key)return true;
  if(!TurnExperienceView.enabled(game))return false;
  try{return JSON.parse(window.sessionStorage.getItem('gt-management-reminders-v1')||'[]').includes(key);}catch{return false;}
}
function rememberManagement(key){
  managementSeenKey=key;if(!TurnExperienceView.enabled(game))return;
  try{const prefix=game.gameId+'|'+game.self.playerId+'|',prior=JSON.parse(window.sessionStorage.getItem('gt-management-reminders-v1')||'[]');window.sessionStorage.setItem('gt-management-reminders-v1',JSON.stringify([...prior.filter(k=>typeof k==='string'&&k.startsWith(prefix)&&k!==key),key].slice(-2)));}catch{ /* Storage is optional; the in-memory key remains authoritative for reminders. */ }
}
function openExperienceReview(reset=true){
  if(!TurnExperienceView.enabled(game))return;if(reset)experienceExpanded=false;
  const body=$('modalBody'),next=TurnExperienceView.review(game.self.turnExperience,fmt,experienceExpanded);
  const row=document.createElement('div');row.className='row';
  const more=document.createElement('button');more.type='button';more.className='secondary';more.textContent=experienceExpanded?'只看最近6条':'展开最近24条';more.id='experienceExpand';more.onclick=()=>{experienceExpanded=!experienceExpanded;openExperienceReview(false);};row.append(more);
  const help=document.createElement('button');help.type='button';help.className='textbtn';help.textContent='相关规则';help.onclick=()=>openRulesTopic('property','management');row.append(help);
  const close=document.createElement('button');close.type='button';close.className='primary';close.textContent='关闭查看';close.onclick=closeModal;row.append(close);next.append(row);
  if(body.firstElementChild?.classList.contains('experience-review'))patchDisplayNode(body.firstElementChild,next);else{body.replaceChildren(next);body.scrollTop=0;}
  openModal('最近经营与分红',{kind:'experience'});
}
function syncExperience(){
  if(!TurnExperienceView.enabled(game))return;
  const key=game.gameId+'|'+game.self.playerId,data=game.self.turnExperience,latest=data?.recent?.[0]?.eventId??-1;
  let live=$('experienceLive');if(!live){live=document.createElement('p');live.id='experienceLive';live.className='sr-only';live.setAttribute('role','status');live.setAttribute('aria-live','polite');live.setAttribute('aria-atomic','true');document.body.append(live);}
  if(experienceGameKey!==key){experienceGameKey=key;experienceLastEvent=latest;holdingsHistory=false;experienceExpanded=false;live.textContent='';return;}
  if(latest>experienceLastEvent){const count=data.recent.filter(r=>r.eventId>experienceLastEvent).length;live.textContent='新增'+count+'条经营与分红，可在资产信息中查看';experienceLastEvent=latest;const entry=$('btnExperience');if(entry)entry.textContent='最近经营与分红 · 新增'+count+'条';}
}
function managementKey(){return [game?.gameId,game?.self?.playerId,game?.turnId??game?.decision?.decisionId].join('|');}
function openActiveManagement(){
  if(!game?.self?.activeManagement)return;
  if(managementDraft?.request?.finished)managementDraft.request=null;
  if(managementDraft?.key!==managementKey())managementDraft={key:managementKey(),type:null,shares:{},error:'',request:null};
  managementGeneration++;rememberManagement(managementKey());managementOpen=true;showOverlay('managementModal');renderManagement();
}
function renderManagement(){
  if(!managementOpen)return;
  if(managementDraft?.key!==managementKey()||game.phase!=='waiting_roll'||!isMyTurn()){closeManagement();return;}
  const data=game.self.activeManagement,d=managementDraft,body=$('managementBody'),top=body.scrollTop;
  if(data.usedThisTurn||data.skippedThisTurn){d.request=null;closeManagement();return;}
  if(ManagementEconomyView.enabled(game)){
    const submit=payload=>{const generation=managementGeneration,key=d.key;sendAction(payload,res=>{if(!managementOpen||managementGeneration!==generation||managementKey()!==key)return;if(res.ok){d.request=null;closeManagement();return;}d.error=res.error||'报价已更新，请重新确认';if(!res.unconfirmed)d.request=null;renderManagement();});d.request=activeRequest;renderManagement();};
    ManagementEconomyView.render({body,footer:$('managementFooter'),game,draft:d,pending:actionPending,connected:socket.connected,locked:actionPending||!!d.request||!!game.decision?.paused||!socket.connected,fmt,submit,close:closeManagement,skip:()=>submit({type:'active_skip'}),rerender:renderManagement});return;
  }
  body.replaceChildren();body.classList.add('management-body');
  const add=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;body.append(el);return el;};
  const summary=ContextualRules.managementSummary(game);
  add('p',summary.label,'management-summary');
  add('p',data.optional?'可以执行一项经营，或放弃本回合经营。关闭查看仅收起窗口，机会保留。':data.mandatory?'本回合先完成一项经营，再掷骰。有可执行项目时，超时按最低支出完成一项并自动掷骰。':'本回合最多经营一项，可直接掷骰。','hint');
  if(!data.mandatory&&!data.optional)add('p','每回合成功一项；每圈额度：'+summary.quotaTexts.join('；'),'hint');
  if(d.error)add('p',d.error,'management-error');
  const locked=actionPending||!!d.request||!!game.decision?.paused||!socket.connected;
  if(d.request&&!actionPending){const retry=add('button','查询刚才的操作结果','secondary');retry.onclick=()=>{d.request.retrieve();renderManagement();};retry.disabled=!socket.connected;}
  const labels={...(data.balanced?{active_order:'经营订单'}:{active_promote:'限时促销'}),active_stock_buy:'主动买股',active_build:'远程建设'};
  const purposes={active_order:'短期现金 · 预付后，两次本人回合开始收款',active_promote:'短期客流 · 他人付租时获得活动奖励',active_stock_buy:data.balanced?'中期投资 · 1–4股免手续费，实际股息另奖30%':'中期投资 · 买入股权，参与真实经营分红',active_build:data.balanced?'长期地产 · 房级梯度费用，三圈冷却且不能连续同城':'长期经营 · 升一级房，提高后续租金'};
  if(data.balanced){add('p',summary.quotaTexts.join('；'),'management-balance-note');if(data.order)add('p',data.order.targetId+'订单：'+(data.order.cancelledReason?'已取消，未付收入不补发':data.order.paymentsRemaining?'剩余'+data.order.paymentsRemaining+'次，每次'+fmt(data.order.paymentEach):'已结清'),'hint');}
  if(!d.type){
    const cards=add('div','','management-types');
    for(const type of Object.keys(labels)){
      if(StockInvestmentView.enabled(game)&&type==='active_stock_buy')continue;
      const rows=data.quotes.filter(q=>q.type===type),count=new Set(rows.filter(q=>q.ok).map(q=>q.cityId)).size;
      const b=document.createElement('button');b.type='button';b.className='management-type';b.dataset.managementType=type;
      const title=document.createElement('strong'),desc=document.createElement('span'),status=document.createElement('small');
      title.textContent=labels[type];desc.textContent=purposes[type];status.textContent=count?count+'个标的可执行':'暂无可执行标的 · 查看原因';b.append(title,desc,status);b.disabled=locked;
      b.onclick=()=>{d.type=type;d.error='';body.scrollTop=0;renderManagement();};cards.append(b);
    }
  }else{
    add('h4',labels[d.type]);
    const rows=data.quotes.filter(q=>q.type===d.type),ids=[...new Set(rows.map(q=>q.cityId))];
    if(!ids.length)add('p',data.balanced?'暂无符合条件的标的。订单需要自有非抵押城市或机场，建设需要自有城市，股票需要已有经营者的城市。':'暂无符合条件的城市。促销和建设需要自有城市；股票需要已有经营者的城市。','hint');
    for(const cityId of ids){
      const choices=rows.filter(q=>q.cityId===cityId),shares=d.shares[cityId]||1,q=choices.find(q=>q.shares===shares)||choices[0],city=game.cities[cityId];
      const row=document.createElement('article');row.className='management-city';row.dataset.cityId=cityId;
      const title=document.createElement('h4');title.textContent=cityId;row.append(title);
      const line=text=>{const el=document.createElement('p');el.textContent=text;row.append(el);};
      if(d.type==='active_stock_buy'){
        const label=document.createElement('label');label.textContent='买入股数 ';const select=document.createElement('select');select.setAttribute('aria-label',cityId+'买入股数');
        for(const n of data.balanced?[1,2,3,4]:[1,2]){const o=document.createElement('option');o.value=n;o.textContent=n+'股';select.append(o);}select.value=shares;select.disabled=locked;select.onchange=()=>{d.shares[cityId]=Number(select.value);renderManagement();};label.append(select);row.append(label);
        const st=game.stocks[cityId];line('每股 '+fmt(st.price)+' · 已持有 '+(st.holders[game.self.playerId]||0)+'股');line('近3轮经营收入 '+fmt((st.rentHistory||[]).reduce((a,b)=>a+b,0))+' · 上次每股派息 '+fmt(st.lastDividendPerShare||0));line('本次手续费 '+fmt(q.fee||0)+' · 市场最多20股，城主最多持有本城4股；收益随经营变化。');
        if(data.balanced)line('本次买入且仍持有的股份：正常起点基础股息另奖30%，本圈奖励剩余 '+fmt(data.investment?Math.max(0,1500-data.investment.bonusPaid):0)+'；本人下次起点结算后到期，转让/清算/封盘不奖，不保证收益。');
      }
      if(q.finalAmount!==undefined)line('实际支出 '+fmt(q.finalAmount)+(q.cashAfter!==undefined?' · 操作后现金 '+fmt(q.cashAfter):''));
      if(d.type==='active_build')line('房级 '+city.houseLevel+' → '+Math.min(4,city.houseLevel+1)+(q.rentAfter!==undefined?' · 标准租金 '+fmt(q.rentBefore)+' → '+fmt(q.rentAfter):''));
      if (d.type === 'active_build' && data.balanced) {
    const rr=v3Rates();
    line('目标房级费率' + rr.remotePct.join('% / ') + '%，实付最低标准费' + rr.floorPct + '%。' + (q.nominalMultiplier ? '本次标准费 ' + fmt(q.baseAmount) + '，名义 ' + q.nominalMultiplier + '%，优惠 ' + fmt(q.nominalAmount - q.finalAmount) + '。' : ''));
    line('成功后需经过起点' + rr.cooldownLaps + '次，且下一次必须换城；普通落点建房不受此限制。');
  }
      if(d.type==='active_order'){line(q.paymentEach?'预付 '+fmt(q.finalAmount)+'；后续两次本人回合开始各收 '+fmt(q.paymentEach)+'，结清净收益 '+fmt(q.paymentEach*2-q.finalAmount)+'。':'订单每圈最多一单、同时一单。');line('产权变化、城市抵押、出局或封盘取消未付收入，不退预付款。');}
      if(d.type==='active_promote'&&q.reward)line('每次客流奖励 '+fmt(q.reward)+' · 最多'+q.remainingRewards+'次 · 第'+q.expiresAfterCompleteRound+'完整轮后到期；无客流可能零收益。');
      if(!q.ok)line(q.reason);
      const confirm=document.createElement('button');confirm.type='button';confirm.className='primary';confirm.dataset.managementConfirm='';confirm.textContent='确认'+labels[d.type];confirm.disabled=locked||!q.ok;
      confirm.onclick=()=>{
        const generation=managementGeneration,key=d.key;
        sendAction({type:d.type,cityId,shares:q.shares,targetKind:q.targetKind,quoteVersion:q.quoteVersion,listingEpoch:q.listingEpoch},res=>{
          if(!managementOpen||managementGeneration!==generation||managementKey()!==key)return;
          if(res.ok){d.request=null;closeManagement();return;}
          d.error=res.error||'报价已更新，请核对后再次确认';if(!res.unconfirmed)d.request=null;renderManagement();
        });
        d.request=activeRequest;renderManagement();
      };
      row.append(confirm);body.append(row);
    }
  }
  const footer=$('managementFooter');footer.replaceChildren();
  if(d.type){
    const back=document.createElement('button');back.type='button';back.className='secondary';back.textContent='返回选择';back.dataset.managementBack='';back.disabled=locked;back.onclick=()=>{d.type=null;d.error='';renderManagement();body.scrollTop=0;};footer.append(back);
  }else if(data.optional){
    const abandon=document.createElement('button');abandon.type='button';abandon.className='secondary management-abandon';abandon.id='btnAbandonManagement';abandon.textContent='放弃经营';abandon.disabled=locked;
    abandon.onclick=()=>{
      const generation=managementGeneration,key=d.key;
      sendAction({type:'active_skip'},res=>{if(!managementOpen||managementGeneration!==generation||managementKey()!==key)return;if(res.ok){d.request=null;closeManagement();}else{d.error=res.error||'操作未确认';if(!res.unconfirmed)d.request=null;renderManagement();}});
      d.request=activeRequest;renderManagement();
    };footer.append(abandon);
  }else{const spacer=document.createElement('span');footer.append(spacer);}
  const close=document.createElement('button');close.type='button';close.className='secondary';close.id='btnCloseManagement';close.textContent='关闭查看';close.onclick=closeManagement;footer.append(close);body.scrollTop=top;
}
function closeManagement(){managementGeneration++;managementOpen=false;hideOverlay('managementModal');}
function syncManagement(){
  syncPropertySupport();
  if(!$('propertySupportModal').classList.contains('hidden'))return;
  const a=game?.self?.activeManagement;
  if(!a||!isMyTurn()||game.phase!=='waiting_roll'||a.usedThisTurn||a.skippedThisTurn){if(managementOpen)closeManagement();return;}
  if(managementOpen&&managementDraft?.key!==managementKey())closeManagement();
  if(managementOpen){renderManagement();return;}
  if(a.optional&&a.available&&a.quotes.some(q=>q.ok)&&!game.decision?.paused&&!receiptPending&&!animBusy&&!diceAnimating&&!orientationController.isBlocked()&&!managementReminderSeen(managementKey())&&(!TurnExperienceView.enabled(game)||!document.querySelector('.overlay:not(.hidden)')))openActiveManagement();
}

let supportDraft=null,supportSeenKey=null;
function supportKey(){return JSON.stringify([game?.gameId,game?.self?.playerId,game?.turnId]);}
function closePropertySupport(){hideOverlay('propertySupportModal');}
function syncPropertySupport(){
  const data=game?.self?.propertySupport,key=supportKey(),valid=data?.budgetPurchase&&data.eligible&&!data.used&&!data.everOwnedCity&&game.phase==='waiting_roll'&&!game.pending&&game.players[game.turnIndex]?.id===me.gameId;
  const visible=!$('propertySupportModal').classList.contains('hidden');
  if(!valid){if(visible)closePropertySupport();supportDraft=null;return;}
  if(visible){
    if(supportDraft?.key!==key){closePropertySupport();supportDraft=null;}
    else if(supportDraft.version!==data.selectionVersion){supportDraft.version=data.selectionVersion;supportDraft.ids=[];supportDraft.error='候选、报价或资金已更新，请重新选择并确认。';renderPropertyBudget();return;}
    else {if(supportDraft.statusKey!==JSON.stringify([!!game.decision?.paused,socket.connected,actionPending]))renderPropertyBudget();return;}
  }
  if(supportSeenKey===key||game.decision?.paused||receiptPending||animBusy||diceAnimating||orientationController.isBlocked()||document.querySelector('.overlay:not(.hidden)'))return;
  supportSeenKey=key;supportDraft={key,version:data.selectionVersion,ids:[],error:'',request:null};
  showOverlay('propertySupportModal');renderPropertyBudget();
}
function renderPropertyBudget(){
  const data=game?.self?.propertySupport,d=supportDraft;if(!d||d.key!==supportKey()||!data?.budgetPurchase)return;
  const body=$('propertySupportBody'),top=body.scrollTop;body.replaceChildren();
  const p=playerById(me.gameId),locked=actionPending||!!d.request||!!game.decision?.paused||!socket.connected;
  d.statusKey=JSON.stringify([!!game.decision?.paused,socket.connected,actionPending]);
  const add=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;body.append(el);return el;};
  add('p','你已获得一次预算选购机会。用自己的现金原价买地，可以选一座或多座；成功后扶持结束，剩余预算不结转。','hint');
  const total=d.ids.reduce((sum,id)=>sum+(data.candidates.find(q=>q.cityId===id)?.finalAmount||0),0);
  add('p','已选 '+d.ids.length+' 座 · 总价 '+fmt(total)+' · 预算剩余 '+fmt(Math.max(0,data.budgetAmount-total))+' / '+fmt(data.budgetAmount)+' · 本圈剩余 '+data.remaining+' 座 · 付款后现金 '+fmt(p.cash-total),'support-summary');
  add('p',data.premiumOpen?'其他城市均已有主，未售纽约和上海已开放。':'纽约和上海暂不开放：其他城市全部被购买后，才可购买未售纽约或上海。','hint');
  if(d.error)add('p',d.error,'support-error');
  if(d.request){const retry=add('button','查询刚才的购买结果','secondary');retry.disabled=actionPending||!socket.connected;retry.onclick=()=>d.request.retrieve();}
  if(!data.candidates.length)add('p','当前没有可售城市，资格仍保留。','hint');
  const list=add('div','','support-cities');
  for(const q of data.candidates){
    const label=document.createElement('label');label.className='support-city';label.dataset.supportCity=q.cityId;
    const input=document.createElement('input');input.type='checkbox';input.checked=d.ids.includes(q.cityId);input.disabled=locked||!q.ok;input.setAttribute('aria-label','选择'+q.cityId);
    const text=document.createElement('span');text.textContent=q.cityId+' · '+fmt(q.finalAmount)+(q.ok?'':' · '+q.reason);
    input.onchange=()=>{d.ids=input.checked?[...d.ids,q.cityId]:d.ids.filter(id=>id!==q.cityId);d.error='';renderPropertyBudget();};label.append(input,text);list.append(label);
  }
  const tooMuch=total>data.budgetAmount||total>p.cash||d.ids.length>data.remaining;
  if(tooMuch)add('p',total>data.budgetAmount?'总价超过选购预算。':total>p.cash?'现金不足。':'超过本圈剩余购地座数。','support-error');
  $('btnSupportLater').disabled=locked;$('btnSupportConfirm').disabled=locked||!d.ids.length||tooMuch||d.ids.some(id=>!data.candidates.find(q=>q.cityId===id)?.ok);
  $('btnSupportLater').onclick=()=>{closePropertySupport();syncManagement();};
  $('btnSupportConfirm').onclick=()=>{
    const key=d.key;
    d.request=sendAction({type:'support_buy',cityIds:d.ids.slice(),quoteVersion:d.version},res=>{
      if(supportDraft!==d||supportKey()!==key)return;
      if(res.ok){d.request=null;closePropertySupport();return;}
      if(!res.unconfirmed)d.request=null;d.error=res.error||'操作未确认，请核对状态或查询原请求。';renderPropertyBudget();
    });renderPropertyBudget();
  };
  body.scrollTop=top;
}

function openPropertySupport(){
  const data=game?.self?.propertySupport;if(!data)return;
  const gameId=game.gameId,decisionId=game.decision?.decisionId;let generation;
  const body=$('modalBody');body.replaceChildren();
  const note=document.createElement('p');note.className='hint';note.textContent='从未拥有城市，解锁后连续6个有效掷骰回合无可负担购地机会，可原价购买一座银行城市。整局一次；本圈剩余购地额度 '+data.remaining+'/4 座。主动拒绝可负担机会会归零。';body.append(note);
  if(!data.candidates.length){const empty=document.createElement('p');empty.className='hint';empty.textContent='当前没有可售的银行城市，资格仍保留。';body.append(empty);}
  for(const q of data.candidates){
    const row=document.createElement('div');row.className='remote-city';
    const text=document.createElement('p');text.textContent=q.cityId+' · '+fmt(q.finalAmount)+' · '+(q.reason||'购买后现金 '+fmt(q.cashAfter));
    const button=document.createElement('button');button.type='button';button.className='primary';button.textContent='原价购买';button.disabled=!q.ok;
    button.onclick=()=>sendAction({type:'support_buy',cityId:q.cityId,quoteVersion:q.quoteVersion},res=>{if(modalGeneration!==generation||latestState?.gameId!==gameId||latestState?.decision?.decisionId!==decisionId)return;if(res.ok)closeModal();else if(!res.unconfirmed)openPropertySupport();});row.append(text,button);body.append(row);
  }
  if(!data.candidates.length){const p=document.createElement('p');p.textContent='暂无可售候选，资格保留。';body.append(p);}
  const close=document.createElement('button');close.type='button';close.className='secondary';close.textContent='关闭';close.onclick=closeModal;body.append(close);
  openModal('置业扶持');
  generation=modalGeneration;
}

// ---------- 底部操作栏 ----------
function renderActionBar() {
  if (!game) return;
  const management=ContextualRules.managementSummary(game);
  $('managementStatus').textContent=management.label;
  $('managementStatus').dataset.state=management.status;
  $('btnManagement').disabled=!management.canOpen||actionPending;
  $('btnManagement').dataset.state=management.status;
  renderTurnSummary();
  const cur = game.players[game.turnIndex];
  $('dice').textContent = game.dice ? '骰子 ' + game.dice : '骰子 · 待掷';
  $('turnInfo').textContent = '当前回合：' + cur.name + '（第 ' + game.rounds + ' 轮）';
  const canRoll = game.phase === 'waiting_roll' && isMyTurn() && (TurnExperienceView.enabled(game)||!game.self?.activeManagement?.required);
  $('btnRoll').disabled = !canRoll;
  $('btnEndTurn').disabled = !canRoll;
  const resumeStock = game.phase === 'stock' && isMyTurn();
  $('btnResumeStock').classList.toggle('hidden', !resumeStock);
  $('btnResumeStock').disabled = !stockReady();
  $('btnRoll').classList.toggle('hidden', resumeStock);
  $('btnEndTurn').title = canRoll ? '掷骰并推进本回合' : '当前阶段由系统自动推进';
  if (game.phase === 'opportunity_choose') $('turnInfo').textContent = '经营机遇 · 等待全员选择';
  if (game.phase === 'route_choose') $('turnInfo').textContent = (game.players.find(p=>p.id===game.routeProgress?.activeChoice?.playerId)?.name || '当前玩家')+' 正在调整经营路线';
}

function quoteExplanation(q) {
  if (!q || q.baseAmount === undefined) return '';
  const player=game?.players.find(p=>p.id===q.playerId),delta=q.cashDeltas?.[q.playerId],cashAfter=player&&Number.isSafeInteger(delta)?player.cash+delta:undefined;
  return '<div class="fee-basis">'+ContextualRules.feeSummary(q,fmt,cashAfter).map(row=>kv(escapeHTML(row.label),escapeHTML(row.value))).join('')+'</div>';
}
function renderNews() {
  const bar=$('newsBar');
  if(newsGameId!==game?.gameId){newsGameId=game?.gameId;bar.replaceChildren();bar.scrollTop=0;}
  const next=document.createElement('section');
  const add=node=>next.append(node);
  bar.classList.remove('hidden');
  for(const a of [...bar.attributes])next.setAttribute(a.name,a.value);
  const label=document.createElement('strong');label.className='news-title';label.textContent='环球资讯';add(label);
  if(!game?.world){const note=document.createElement('p');note.textContent='本局沿用历史规则，未启用环球资讯。';add(note);patchDisplayNode(bar,next);return;}
  const active=game.world.active;
  const info=document.createElement('span');info.className='news-current';
  info.textContent=active?active.name+(active.region?' · '+active.region:'')+' · 剩余 '+active.remaining+' 完整轮':'首次环球行程完成后发布';add(info);
  if(active){
    const detail=document.createElement('details'),sum=document.createElement('summary'),p=document.createElement('p');detail.id='news-impact';sum.textContent='影响说明';p.textContent=active.description;detail.append(sum,p);add(detail);
    const impact=document.createElement('p');impact.className='news-personal';
    const owned=Object.entries(game.cities).filter(([,c])=>c.ownerId===me.gameId&&!c.mortgaged),airports=playerById(me.gameId)?.airports||[];
    const relevant=owned.filter(([,c])=>c.continent===active.region).map(([id])=>id);
    const isS15News = !v3Rates().usesRegionRentNews;
    impact.textContent=['boom','slowdown'].includes(active.type)?(isS15News?'极速试玩 S15 已由全局租金倍率阶段替代地区租金新闻；当前不叠加地区涨跌。实际租金见城市报价。':'本人的受影响城市：'+(relevant.join('、')||'暂无该地区的非抵押城市')+'。实际租金见城市报价。'):active.type==='construction'?'本人的非抵押城市 '+owned.length+' 座可在符合建设条件时使用资讯优惠；实际费用以建设报价为准。':active.type==='aviation'?'本人的机场 '+airports.length+' 座。航班优惠适用本期符合条件的飞行，免费航班不额外返现。':game.worldRevision==='world-news-v2'?'本人的经营订单每次实际收款额外奖励10%，最高150；未收款不发奖励。':'本期没有额外经营加成，可按原费用规划。';add(impact);
  }
  if(game.world.preview){const preview=document.createElement('span');preview.className='news-preview';preview.textContent='下轮预告：'+game.world.preview.name+(game.world.preview.region?' · '+game.world.preview.region:'');add(preview);}
  const expense=game.travelExpense;
  if(game.competition){
    const detail=document.createElement('details'),sum=document.createElement('summary'),info=document.createElement('p');detail.id='competition-public-info';sum.textContent='商业竞争 · 客源动态';
    const period=game.competition.period,bid=game.self?.competition?.bid;
    info.textContent=(period?.status==='open'?'本完整轮末开标，开放地区：'+(period.publishedRegions.join('、')||'暂无')+'；已报名'+game.competition.participants.length+'人。':'等待下期地区竞争。')+(bid?' 本人'+bid.cityId+'报价'+fmt(bid.amount)+'，'+(bid.status==='accepted'?'尚未扣款，等待开标。':'状态 '+bid.status+'。'):'')+game.competition.advantages.map(a=>' '+a.cityId+'客源：剩'+a.remainingHits+'次，第'+a.expiresAfterRound+'完整轮后到期。').join('');detail.append(sum,info);add(detail);
  }
  if(expense){
    const line=document.createElement('span');line.className='travel-expense';
    line.textContent=expense.enabled?'第 '+(expense.completedRounds+1)+' 完整轮 · 回合结束远航开支 '+fmt(expense.currentAmount):'本局沿用原规则 · 无远航开支';
    add(line);
    if(expense.preview){const preview=document.createElement('span');preview.className='travel-preview';preview.textContent='远航预告：'+expense.preview.roundsUntil+' 个完整轮后，第 '+expense.preview.startsAtRound+' 轮起每回合 '+fmt(expense.preview.amount);add(preview);}
  }
  const help=document.createElement('button');help.className='news-help';help.textContent='查看资讯规则';help.onclick=()=>openRulesTopic('opportunities','news');add(help);
  // Keep the authoritative container's identity, class and accessibility attributes.
  for(const a of [...bar.attributes])next.setAttribute(a.name,a.value);
  const scroll=bar.scrollTop;patchDisplayNode(bar,next);bar.scrollTop=scroll;
}
function renderOpportunities() {
  if (game?.phase !== 'opportunity_choose' || !game.self?.choice) { hideOverlay('choiceModal');choiceRenderKey='';return; }
  const c=game.self.choice,stage=game.opportunityStage;
  receiptPending=false;
  const hadFocus=$('choiceModal').contains(document.activeElement);
  const completed=Object.values(stage.completed).filter(Boolean).length;
  $('choiceStatus').textContent=(game.decision.paused?'有玩家离线，对局暂停。':c.submitted?'已提交，等待其他玩家。':'请选择一项经营机遇。')+' '+completed+' / '+stage.participantIds.length+' 已完成';
  const key=c.stageId+':'+c.candidateVersion;
  if (choiceRenderKey!==key) {
    choiceRenderKey=key;$('choiceCards').replaceChildren();$('choiceError').textContent='';
    for (const id of c.candidateIds) {
      const item=game.opportunityCatalog[id],card=document.createElement('article');card.className='opportunity-card';
      const dir=document.createElement('span');dir.className='opportunity-direction';dir.textContent=item.direction;
      const title=document.createElement('h4');title.textContent=item.name;
      const description=document.createElement('p');description.textContent=opportunityDescription(item.id);description.tabIndex=0;description.setAttribute('aria-label',item.name+'完整效果');
      const button=document.createElement('button');button.type='button';button.className='primary';button.textContent='选择这项机遇';button.dataset.opportunityId=id;
      button.onclick=()=>sendAction({type:'opportunity_choose',stageId:c.stageId,candidateVersion:c.candidateVersion,opportunityId:id});
      card.append(dir,title,description,button);$('choiceCards').append(card);
    }
  }
  for(const b of $('choiceCards').querySelectorAll('button')){b.disabled=c.submitted||game.decision.paused;b.textContent=c.submitted?(b.dataset.opportunityId===c.submittedId?'已选择':'已锁定'):'选择这项机遇';}
  $('btnReroll').disabled=c.submitted||game.decision.paused||c.rerollsLeft<1;
  $('btnReroll').textContent='换一组选项 · 剩余 '+c.rerollsLeft+' 次';
  $('btnReroll').onclick=()=>sendAction({type:'opportunity_reroll',stageId:c.stageId,candidateVersion:c.candidateVersion});
  $('btnChoiceRules').onclick=()=>openRulesTopic('opportunities');
  $('btnChoiceDisband').hidden=roomHostId!==socket.id;
  $('btnChoiceDisband').onclick=()=>{if(confirm('解散房间并结算当前资产？'))socket.emit('disbandRoom');};
  closeModal();hideOverlay('stockModal');showOverlay('choiceModal');
  if(hadFocus&&(!$('choiceModal').contains(document.activeElement)||document.activeElement.disabled)){
    const target=c.submitted?$('choiceTitle'):$('choiceCards').querySelector('button:not(:disabled)');
    target?.focus({preventScroll:true});
  }
}
function opportunityDescription(id) {
  if(['active-management-v2','active-management-v3','active-management-v4'].includes(game?.activeManagementRevision))return game.opportunityCatalog[id].description;
  if(id==='H1'&&game?.activeManagementRevision==='active-management-v1')return '每圈首次主动远程建设优惠标准建房费的10个百分点，与其他建设优惠共用10个百分点上限；仍占本回合主动经营次数。';
  if(id==='H12' && game?.routeRevision==='opportunity-routes-v1')return '本局首次取得后获得6000。初始同步选择在全员完成后到账；后续调整在本人确认成功后到账。本局只领取一次，换出不补发。';
  return game.opportunityCatalog[id].description;
}
function opportunityHistory(id) {
  const o=game.self.opportunities,use=o.usage[id]||0;
  if(['active-management-v2','active-management-v3','active-management-v4'].includes(game.activeManagementRevision)){
    if(['H2','H7','H11'].includes(id))return '本圈剩余 '+Math.max(0,2-use)+' 次，换回不恢复';
    if(id==='H3')return '满足同色条件时持续生效';
    if(['H4','H6'].includes(id))return '本圈剩余额度 '+fmt(Math.max(0,(id==='H4'?3000:4000)-use));
    if(id==='H12')return o.oneTimeRewards?.H12?'本局已领取10000，不再补发':'本局尚未领取';
  }
  if(['H1','H2','H3','H7','H11'].includes(id))return use?'本圈已用，换回不恢复':'本圈可用';
  if(id==='H4'||id==='H6')return '本圈剩余额度 '+fmt(Math.max(0,(id==='H4'?1000:2000)-use));
  if(id==='H8')return '本局已领奖机场：'+(o.visitedAirportIds.join('、')||'无')+'；记录保留';
  if(id==='H12')return o.oneTimeRewards?.H12?'本局已领取6000，不再补发':'本局尚未领取';
  return '持续效果，仅影响之后的经营';
}
function currentRouteContext(c) {
  return {kind:'route',gameId:game.gameId,playerId:game.self.playerId,opportunityId:c.opportunityId,candidateVersion:c.candidateVersion};
}
function isCurrentRouteContext(c) {
  const s=latestState||game,w=s?.self?.routeChoice;
  return s?.gameId===c.gameId && s.phase==='route_choose' && s.self?.playerId===c.playerId && w?.opportunityId===c.opportunityId && w.candidateVersion===c.candidateVersion;
}
function renderRouteChoice() {
  const c=game?.self?.routeChoice;
  if(game?.phase!=='route_choose'||!c){
    hideOverlay('routeModal');routeDraft=null;
    if(activeRequest?.context?.kind==='route'){activeRequest=null;actionPending=false;document.body.classList.remove('action-pending');}
    return;
  }
  const context=currentRouteContext(c),key=JSON.stringify(context),hadFocus=$('routeModal').contains(document.activeElement),focusId=document.activeElement?.id;
  if(routeDraft?.key!==key)routeDraft={key,context,newId:null,replaceId:null,status:'editing',error:'',pendingRequest:null};
  const d=routeDraft,held=game.self.opportunities.selectedIds;
  const locked=actionPending||d.status==='submitting'||d.status==='unconfirmed'||game.decision?.paused||!socket.connected||restoringSession;
  $('routeStatus').textContent=game.decision?.paused?'对局暂停，原候选和剩余时间保留。':d.status==='submitting'?'已发送，等待服务器确认…':d.status==='unconfirmed'?'结果尚未确认，请查询原操作结果。':held.length===3?'选择一项新机遇，替换一项原机遇。':'选择一项新机遇加入经营路线。';
  function cards(root,ids,old){
    root.replaceChildren();
    for(const id of ids){
      const item=game.opportunityCatalog[id],card=document.createElement('article');card.className='opportunity-card';
      const title=document.createElement('h4');title.textContent=item.name;
      const direction=document.createElement('span');direction.className='opportunity-direction';direction.textContent=item.direction;
      const description=document.createElement('p');description.textContent=opportunityDescription(id);
      const history=document.createElement('p');history.className='route-history';history.textContent=opportunityHistory(id);
      const button=document.createElement('button');button.type='button';button.className='secondary';button.id=(old?'route-old-':'route-new-')+id;button.dataset.opportunityId=id;
      const selected=(old?d.replaceId:d.newId)===id;button.setAttribute('aria-pressed',String(selected));button.textContent=selected?'已选中':old?'替换这项':'选择这项';button.disabled=locked||(old&&(!d.newId||held.length<3));
      button.onclick=()=>{if(old)d.replaceId=id;else d.newId=id;d.error='';renderRouteChoice();$(button.id)?.focus({preventScroll:true});};
      card.append(direction,title,description,history,button);root.append(card);
    }
  }
  cards($('routeCandidates'),c.candidateIds,false);cards($('routeHeld'),held,true);
  const compare=$('routeComparison');compare.replaceChildren();
  if(d.newId){for(const [label,id] of [['获得',d.newId],['失去',d.replaceId]]){if(!id)continue;const p=document.createElement('p');p.textContent=label+'：'+game.opportunityCatalog[id].name+' — '+opportunityDescription(id);compare.append(p);}}
  else compare.textContent='尚未选定新机遇；当前持有项和资产保持原样。';
  if(d.newId&&held.length===3&&!d.replaceId){const p=document.createElement('p');p.textContent='请选择要替换的原机遇，之后才能确认。';compare.append(p);}
  $('routeError').textContent=d.error;
  $('btnRouteConfirm').disabled=locked||!d.newId||(held.length===3&&!d.replaceId);
  $('btnRouteSkip').disabled=locked;$('btnRouteBack').disabled=locked||!d.newId;
  $('btnRouteBack').onclick=()=>{d.newId=null;d.replaceId=null;renderRouteChoice();$('routeCandidates').querySelector('button')?.focus();};
  function submit(type){
    const payload={type,opportunityId:c.opportunityId,candidateVersion:c.candidateVersion,...(type==='route_confirm'?{newId:d.newId,replaceId:held.length===3?d.replaceId:null}:{})};
    sendAction(payload,()=>renderRouteChoice(),{context});
  }
  $('btnRouteConfirm').onclick=()=>submit('route_confirm');$('btnRouteSkip').onclick=()=>submit('route_skip');
  $('btnRouteRetry').classList.toggle('hidden',d.status!=='unconfirmed');$('btnRouteRetry').disabled=!socket.connected||game.decision?.paused;
  $('btnRouteRetry').onclick=()=>d.pendingRequest?.retrieve();
  $('btnRouteRules').onclick=()=>openRulesTopic('opportunities','routes');
  closeModal();hideOverlay('stockModal');showOverlay('routeModal');
  if(hadFocus&&focusId&&$(focusId)&&!$(focusId).disabled)$(focusId).focus({preventScroll:true});
}
function appendSelectedOpportunities(container) {
  if (!game?.self?.opportunities) return;
  const personal=game.self.opportunities,wrap=document.createElement('section');wrap.className='selected-opportunities';
  const heading=document.createElement('h4');heading.textContent='已选机遇';wrap.append(heading);
  if(game.routeRevision==='opportunity-routes-v1'&&game.self.route){
    const r=game.self.route,line=document.createElement('p');line.className='route-progress';
    line.textContent=typeof V3Experience!=='undefined'?V3Experience.routeScheduleText(game)+(game.gameMode==='quick'?' 待处理 '+r.pending.length+' 次。':''):(game.gameMode==='normal'?(r.baselineLapEpoch===null?'初始三次机遇完成后，每完成3圈可调整一次路线。':r.pending.length?'路线调整已排队，将在本人下一次掷骰前处理。':'距下一次路线调整还需 '+(3-(r.lapsSinceInitial%3))+' 圈。'):(game.routeProgress.laterClosed?'后续调整已关闭；未打开机会已失效。':'后续调整时点：第15、22分钟 · 待处理 '+r.pending.length+' 次。'));
    if(game.gameMode==='quick'&&game.quickTime)line.textContent+=' 总剩余 '+Math.ceil(game.quickTime.totalRemainingMs/60000)+' 分钟；个人选择倒计时另计。';
    wrap.append(line);
  }
  if(!personal.selectedIds.length){const empty=document.createElement('p');empty.className='hint';empty.textContent='尚未完成选择';wrap.append(empty);}
  for(const id of personal.selectedIds){
    const item=game.opportunityCatalog[id],details=document.createElement('details'),summary=document.createElement('summary'),p=document.createElement('p');
    const use=personal.usage[id]||0;
    let note='';
    if(['H1','H2','H3','H7','H11'].includes(id))note=use?'本圈已用':'本圈可用';
    if(['active-management-v2','active-management-v3','active-management-v4'].includes(game.activeManagementRevision)&&['H2','H7','H11'].includes(id))note='本圈剩余 '+Math.max(0,2-use)+' 次';
    if(['active-management-v2','active-management-v3','active-management-v4'].includes(game.activeManagementRevision)&&id==='H3')note='同色连锁满足时持续生效';
    if(id==='H4')note='本圈剩余额度 '+fmt(Math.max(0,(['active-management-v2','active-management-v3','active-management-v4'].includes(game.activeManagementRevision)?3000:1000)-use));
    if(id==='H6')note='本圈剩余额度 '+fmt(Math.max(0,(['active-management-v2','active-management-v3','active-management-v4'].includes(game.activeManagementRevision)?4000:2000)-use));
    if(id==='H8')note='已探访 '+personal.visitedAirportIds.length+' / '+Object.keys(game.airports).length+' 机场';
    if(id==='H12')note='已到账';
    summary.textContent=item.name+(note?' · '+note:'');p.textContent=opportunityDescription(id);details.append(summary,p);wrap.append(details);
    if(id==='H1'&&!game.activeManagementRevision){
      const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent='远程施工';button.disabled=game.phase!=='waiting_roll'||!isMyTurn()||use>0;button.onclick=openRemoteConstruction;wrap.append(button);
    }
  }
  container.append(wrap);
}
function openRemoteConstruction() {
  if(game.self?.activeManagement){openActiveManagement();return;}
  const body=$('modalBody');body.innerHTML='<p class="hint">选择一座自有、非抵押且未满四级的城市；本圈一次，施工后继续当前回合。</p>';
  for(const [id,q] of Object.entries(game.self.quotes.remote)){
    const row=document.createElement('article');row.className='remote-city';
    const title=document.createElement('h4');title.textContent=id;row.append(title);
    const info=document.createElement('div');info.innerHTML=quoteExplanation(q)||'<p class="hint">'+(q.reason||'当前不可施工')+'</p>';row.append(info);
    const button=document.createElement('button');button.type='button';button.className='primary';button.textContent='施工 '+(q.finalAmount!==undefined?fmt(q.finalAmount):'');button.disabled=!q.ok;button.onclick=()=>sendAction({type:'remote_build',cityId:id,quoteVersion:q.quoteVersion});row.append(button);body.append(row);
  }
  const close=document.createElement('button');close.className='textbtn';close.textContent='关闭';close.onclick=closeModal;body.append(close);openModal('远程施工');
}

// ---------- 通用弹窗 ----------
const overlayReturnFocus = new Map();
function showOverlay(id) {
  if(!['compactInfoModal','rulesModal'].includes(id))hideOverlay('compactInfoModal');
  if(TurnExperienceView.enabled(game)&&managementOpen&&!['managementModal','rulesModal'].includes(id))closeManagement();
  const overlay = $(id);
  const opening=overlay.classList.contains('hidden');
  if (opening) {
    const active = document.activeElement;
    overlayReturnFocus.set(id, { element: active, squareId: active?.dataset?.squareId });
  }
  overlay.classList.remove('hidden');
  const title = overlay.querySelector('.mh h3');
  if (title && opening) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
  // Hidden scroll containers cannot reliably reset their retained position.
  // Restore only when opening; a new window always starts at the first city.
  if(managementOpen&&!['managementModal','rulesModal'].includes(id))$('managementTitle').focus({preventScroll:true});
  orientationController.focus();
  if(id==='modal'&&opening)$('modalBody').scrollTop=0;
  if(id==='stockModal'&&opening){const position=stockViewMode==='market'?stockMarketScroll:stockScroll;$('stockList').scrollTop=position?.key===stockDisplayKey()?position.top:0;}
  if(typeof V3Experience!=='undefined')V3Experience.syncTipMount();
}
function hideOverlay(id) {
  if(id==='orientationGate'&&orientationController.isBlocked())return;
  const overlay = $(id);
  if (overlay.classList.contains('hidden')) return;
  if(id==='rulesModal')document.body.classList.remove('management-help');
  if(id==='stockModal'){const position={key:stockDisplayKey(),top:$('stockList').scrollTop};if(stockViewMode==='market')stockMarketScroll=position;else stockScroll=position;stockViewMode=null;}
  overlay.classList.add('hidden');
  if(id==='compactInfoModal')restoreCompactPanels();
  const previous = overlayReturnFocus.get(id);
  overlayReturnFocus.delete(id);
  const target = previous?.element?.isConnected && previous.element.getClientRects().length && !previous.element.disabled && !previous.element.closest('.overlay.hidden')
    ? previous.element
    : (previous?.squareId ? document.querySelector('#board [data-square-id="' + previous.squareId + '"]') : null);
  const fallback = target || [...document.querySelectorAll('.overlay:not(.hidden) button:not(:disabled),#actionBar button:not(:disabled),#btnStart:not(:disabled),#nickname')].find(el => el.getClientRects().length);
  if (fallback && typeof fallback.focus === 'function') fallback.focus({ preventScroll: true });
  if(typeof V3Experience!=='undefined')V3Experience.syncTipMount();
  if(TurnExperienceView.enabled(game))queueMicrotask(()=>syncManagement());
}
let modalGeneration=0;
function openMissions(){
 const m=game?.self?.businessMission;if(!m)return;
 const body=$('modalBody');body.replaceChildren();
 const note=document.createElement('p');note.className='hint';note.textContent='自愿任务，不占主动经营机会，也不延长回合。接受后两次经过起点内完成；奖励券有效两圈，不计入资产。';body.append(note);
 const current=document.createElement('p');current.textContent=m.active?'进行中：'+m.catalog[m.active.type].name+' · 还可经过起点'+Math.max(0,m.active.expiresAtLap-m.lapEpoch)+'次':m.coupon?'奖励券：'+(m.coupon.type==='build'?'建房10%':'机票20%')+'，最多1000；还可经过起点'+Math.max(0,m.coupon.expiresAtLap-m.lapEpoch)+'次':'暂无进行中的任务';body.append(current);
 for(const [type,item] of Object.entries(m.catalog)){
  const card=document.createElement('section');card.className='card';
  const title=document.createElement('h4');title.textContent=item.name;card.append(title);
  const text=document.createElement('p');text.textContent=item.description;card.append(text);
  const q=m.quotes[type],b=document.createElement('button');b.type='button';b.className='secondary';b.textContent='接受任务';b.disabled=!q.ok||actionPending;
  b.onclick=()=>{if(confirm('接受'+item.name+'？本圈最多接受一次。'))sendAction({type:'mission_manage',missionType:type,quoteVersion:q.quoteVersion},r=>{if(!r.ok)toast(r.error);openMissions();});};card.append(b);
  if(!q.ok){const reason=document.createElement('p');reason.className='hint';reason.textContent=q.reason;card.append(reason);}body.append(card);
 }
 const footer=document.createElement('div');footer.className='row';
 if(m.active){const b=document.createElement('button');b.className='secondary';b.textContent='放弃任务';b.disabled=!m.quotes.abandon.ok||actionPending;b.onclick=()=>{if(confirm('放弃任务？本圈不能重新接受。'))sendAction({type:'mission_manage',missionType:'abandon',quoteVersion:m.quotes.abandon.quoteVersion},r=>{if(!r.ok)toast(r.error);openMissions();});};footer.append(b);}
 const help=document.createElement('button');help.className='textbtn';help.textContent='任务规则';help.onclick=()=>openRulesTopic('property','tasks');footer.append(help);
 const close=document.createElement('button');close.className='primary';close.textContent='关闭查看';close.onclick=closeModal;footer.append(close);body.append(footer);openModal('经营任务',{kind:'missions'});
}
function openModal(title,readContext=null) { modalReadContext=readContext?{...readContext,gameId:game?.gameId,decisionId:game?.decision?.decisionId}:null;modalGeneration++;$('modalTitle').textContent = title; showOverlay('modal'); }
function closeModal() { modalReadContext=null;bankContext=null;if(game?.phase!=='build_decide')bankRequest=null;modalGeneration++;hideOverlay('modal'); }
function actionQuote(action) {
  const quotes = game?.self?.quotes;
  if (!quotes) return null;
  if (action.type === 'remote_build') return quotes.remote[action.cityId];
  if (action.type === 'build_house') return quotes.build[action.cityId];
  if(action.type==='redeem')return quotes.redeem?.[action.cityId];
  if (['demolish_house','rescue_demolish'].includes(action.type)) return quotes.demolish[action.cityId];
  if (action.type === 'respond_build') return action.decision === 'build' ? quotes.build[game.pending.cityId] : action.decision === 'demolish' ? quotes.demolish[game.pending.cityId] : null;
  if (action.type === 'flight' && action.target) return quotes.flight[action.target];
  return null;
}
function renderFlightCosts(state) {
  const info=state.self?.flightInfo,fromId=info?.fromAirportId||state.pending.fromAirportId;
  const owner=state.players.find(p=>p.id===(info?.fromOwnerId||state.airports[fromId]?.ownerId));
  const paid=info?.airportFeePaid||state.pending.airportFeePaid;
  const expense=info?.travelExpense||state.travelExpense;
  return '<section class="flight-costs"><p><b>出发机场：</b>'+escapeHTML(fromId)+' · '+escapeHTML(owner?.name||'无主')+'</p>'
    +'<p><b>已发生费用（已扣通行费）：</b>'+(paid&&Number.isSafeInteger(paid.amount)?fmt(paid.amount):'本次资料未提供')+'</p>'
    +'<p><b>下一步新增费用（机票）：</b>'+(state.pending.free?'从自家机场出发，新增机票 ￥0。':'选择下方目的地后才扣机票钱；选「不飞」新增支出 ￥0。目的地属于自己也不免票。')+'飞抵不再收目的机场通行费，不计入未实现航空分账。</p>'
    +'<p><b>结束本回合的远航开支：</b>'+fmt(expense?.enabled?expense.currentAmount:0)+(expense?.enabled?'（独立费用，免费航班也适用）':'（本局无新增远航开支）')+'</p>'
    +(expense?.preview?'<p>预告：第'+expense.preview.startsAtRound+'完整轮起 '+fmt(expense.preview.amount)+'</p>':'')+'</section>';
}
function sendAction(action, callback, options = {}) {
  if (!game) return;
  if(orientationController.isBlocked()){orientationController.focus();return;}
  if (!socket.connected || restoringSession) { toast('连接正在恢复，操作尚未发送；请等恢复完成后再操作。'); return; }
  if (actionPending) { toast('上一操作仍在等待服务器确认，请稍候。'); return; }
  if (game.decision?.paused) { toast(game.connectionStatus?.reason==='self_rescue'?'等待离线玩家重连完成自救。':'当前个人决定暂停，等待重连后可继续。'); return; }
  const context = options.context || (['stock_trade','stock_done','stock_transfer'].includes(action.type) && stockContext ? captureStockContext() : null);
  const routeRequest=context?.kind==='route';
  const current=()=>!context||(routeRequest?isCurrentRouteContext(context):isCurrentStockContext(context));
  if (!current()) return;
  let payload = {...action};
  if (game.ruleVersion === 2) {
    const q = actionQuote(action);
    if (q) payload.quoteVersion = action.quoteVersion || q.quoteVersion;
    if(StockInvestmentView.enabled(game)&&action.type==='stock_trade')payload.stockContext=game.self.stockInvestment.context;
    if (action.type === 'rescue_sell_stock') payload.quoteVersion = game.stocks[action.cityId].quoteVersion;
    if (['stock_trade','stock_transfer'].includes(action.type) && game.phase === 'stock') payload.windowId = game.self.stockWindow?.windowId;
    payload = {...payload,gameId:game.gameId,actionId:window.crypto?.randomUUID?.() || socket.id+':'+Date.now()+':'+(++requestSequence),decisionId:game.decision.decisionId,actorRevision:game.self.actorRevision};
  }
  const request = {payload,context,attempt:0,finished:false,retrieve:null};
  if(action.type==='rescue_sell_stock'&&game.phase==='build_decide')bankRequest=request;
  request.retrieve = () => {
    if (actionPending || request.finished || !current() || !socket.connected) return;
    if (context && (game.ruleVersion !== 2 || latestState?.decision?.paused)) return;
    const attempt=++request.attempt;
    activeRequest=request;actionPending=true;document.body.classList.add('action-pending');
    for(const b of $('modalBody').querySelectorAll('button'))if(b.getAttribute('onclick')?.includes('emitAct'))b.disabled=true;
    toast('操作已发送，等待服务器确认…');
    if(routeRequest){routeDraft.pendingRequest=request;routeDraft.status='submitting';routeDraft.error='';renderRouteChoice();}
    else if(context){stockContext.pendingRequest=request;stockContext.status='submitting';renderStock();}
    const finish = (result) => {
      if(request.attempt!==attempt)return;
      const released = activeRequest === request;
      if(released){activeRequest=null;actionPending=false;document.body.classList.remove('action-pending');for(const b of $('modalBody').querySelectorAll('button'))if(b.getAttribute('onclick')?.includes('emitAct'))b.disabled=false;}
      if(!current())return;
      const res=result||{ok:false,error:'操作未确认',unconfirmed:true};request.finished=!res.unconfirmed;
      if(bankRequest===request&&!res.unconfirmed)bankRequest=null;
      if(routeRequest){routeDraft.status=res.unconfirmed?'unconfirmed':'editing';routeDraft.error=res.ok?'':res.error||'操作尚未确认';if(!res.unconfirmed)routeDraft.pendingRequest=null;}
      else if(context){stockContext.status=res.unconfirmed?'unconfirmed':'editing';if(!res.unconfirmed)stockContext.pendingRequest=null;}
      if(!res.ok){toast(res.error||'操作未确认，请重试');if(game.phase==='opportunity_choose')$('choiceError').textContent=res.error||'操作未确认，请重试';}
      else toast('操作已确认');
      callback?.(res);
      if(routeRequest&&current())renderRouteChoice();
      else if((context&&current())||(released&&!context&&!$('stockModal').classList.contains('hidden')))renderStock();
      if(released){renderActionBar();renderManagement();if(game.phase==='route_choose')renderRouteChoice();if(bankContext&&game.gameId===bankContext.gameId&&game.decision?.decisionId===bankContext.decisionId)renderPending();}
    };
    const transmit = (retry) => {
      if(!current())return;
      socket.timeout(5000).emit('action',payload,(err,res)=>{
        if(request.attempt!==attempt)return;
        if(err&&!retry&&socket.connected&&(!context||game.ruleVersion===2)&&current()){toast('网络响应较慢，正在查询刚才的操作结果；请勿重复提交。');transmit(true);return;}
        finish(err?{ok:false,error:'连接未确认，请重试获取原操作结果；不要重复下单。',unconfirmed:true}:res);
      });
    };
    transmit(false);
  };
  // 首次旧协议请求仍允许正常发送，但不支持自动或显式重复未确认订单。
  if(context&&game.ruleVersion!==2){
    activeRequest=request;actionPending=true;document.body.classList.add('action-pending');stockContext.pendingRequest=request;stockContext.status='submitting';
    socket.timeout(5000).emit('action',payload,(err,res)=>{
      if(activeRequest===request){activeRequest=null;actionPending=false;document.body.classList.remove('action-pending');}
      if(!isCurrentStockContext(context))return;
      stockContext.status=err?'unconfirmed':'editing';if(!err)stockContext.pendingRequest=null;
      callback?.(err?{ok:false,error:'操作未确认，请核对持股和现金。旧对局不自动补单。',unconfirmed:true}:res);renderStock();
    });
  }else request.retrieve();
  return request;
}
function emitAct(action) { sendAction(action); }

function appendLiquidationStocks(body,player,targetCash=0) {
  if(StockInvestmentView.enabled(game)){appendInvestmentLiquidation(body,player,targetCash);return;}
  const heldStocks=Object.entries(player.stocks||{}).filter(([,n])=>n>0);
  const heading=document.createElement('p');heading.className='hint';heading.textContent='出售股票筹资（按当前股价，现金即时到账）：';body.append(heading);
  if(!heldStocks.length){const empty=document.createElement('p');empty.className='hint';empty.textContent='没有可卖出的股票。';body.append(empty);return;}
  heldStocks.forEach(([cid,n],index)=>{
    const st=game.stocks[cid],price=st?.price;
    const tradable=!!game.cities[cid]?.ownerId&&!st?.clearing&&Number.isSafeInteger(price)&&price>0&&player.cash<targetCash;
    const card=document.createElement('article');card.className='rescue-stock';card.dataset.rescueCity=cid;
    const title=document.createElement('h4');title.textContent=cid+' · 持有 '+n+' 股 · 每股 '+(Number.isSafeInteger(price)?fmt(price):'资料未提供');card.append(title);
    const controls=document.createElement('div');controls.className='rescue-stock-controls';
    const label=document.createElement('label');label.textContent='卖出股数';label.htmlFor='rescue-shares-'+index;
    const input=document.createElement('input');input.type='number';input.inputMode='numeric';input.min='1';input.max=String(n);input.step='1';input.id=label.htmlFor;input.setAttribute('aria-label',cid+'卖出股数');input.value=String(Math.min(n,Math.max(1,price>0?Math.ceil((targetCash-player.cash)/price):1)));
    const minus=document.createElement('button'),plus=document.createElement('button');minus.type=plus.type='button';minus.className=plus.className='secondary';minus.textContent='−';plus.textContent='+';minus.setAttribute('aria-label',cid+' 减少卖出股数');plus.setAttribute('aria-label',cid+' 增加卖出股数');
    const preview=document.createElement('p');preview.className='hint';
    const sell=document.createElement('button');sell.type='button';sell.className='secondary';sell.dataset.liquidationCity=cid;
    const update=()=>{const count=Number(input.value),valid=input.value.trim()!==''&&Number.isSafeInteger(count)&&count>=1&&count<=n;minus.disabled=!valid||count<=1;plus.disabled=!valid||count>=n;sell.disabled=!valid||!tradable;sell.textContent=valid?'卖出 '+count+' 股 +'+(Number.isSafeInteger(price)?fmt(count*price):'—'):'请选择卖出股数';preview.textContent=player.cash>=targetCash?'资金已足够，请确认原操作。':!tradable?'当前股票无法卖出（城市未经营、正在清算或报价缺失）':valid?'预计到账 '+fmt(count*price)+'；卖出后还差 '+fmt(Math.max(0,targetCash-player.cash-count*price))+'；剩余持股 '+(n-count)+' 股。':'请输入1至'+n+'之间的整数股数。';};
    input.oninput=update;minus.onclick=()=>{input.value=String(Number(input.value)-1);update();};plus.onclick=()=>{input.value=String(Number(input.value)+1);update();};
    sell.onclick=()=>{const shares=Number(input.value);if(!Number.isSafeInteger(shares)||shares<1||shares>n||!tradable)return;sendAction({type:'rescue_sell_stock',cityId:cid,shares});};
    controls.append(label,minus,input,plus);card.append(controls,preview,sell);update();body.append(card);
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!$('rulesModal').classList.contains('hidden')) { event.preventDefault(); hideOverlay('rulesModal'); return; }
    if (!$('compactInfoModal').classList.contains('hidden')) { event.preventDefault(); hideOverlay('compactInfoModal'); return; }
    if (typeof V3Experience !== 'undefined' && V3Experience.hasActiveTip()) { event.preventDefault(); V3Experience.dismissTip(false); return; }
  }
  if (event.key !== 'Tab'||$('soundPanel')?.open) return;
  const overlay=[...document.querySelectorAll('.overlay:not(.hidden)')].filter(el=>!el.inert).sort((a,b)=>Number(window.getComputedStyle(b).zIndex)-Number(window.getComputedStyle(a).zIndex))[0];
  if (!overlay) return;
  const items = [...overlay.querySelectorAll('a[href],summary,button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')]
    .filter((el) => el.getClientRects().length);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (event.shiftKey && (document.activeElement === first || !items.includes(document.activeElement))) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !items.includes(document.activeElement))) {
    event.preventDefault(); first.focus();
  }
});
function kv(label, val, cls) { return '<div class="kv"><span>' + label + '</span><b class="' + (cls || '') + '">' + val + '</b></div>'; }

function rescuePaymentReason(pending){
  const payment=pending?.payment,parts=[pending?.reason||'付款原因资料未提供'];
  if(payment?.cityId)parts.push(payment.cityId);
  if(payment?.airportId)parts.push(payment.airportId);
  if(payment?.cardName)parts.push('机会卡「'+payment.cardName+'」');
  const recipient=playerById(payment?.recipientId);
  if(recipient)parts.push('收款玩家：'+recipient.name);
  if(Number.isSafeInteger(payment?.amount))parts.push('原付款 '+fmt(payment.amount));
  return parts.join(' · ');
}

function renderPending() {
  if(modalReadContext&&modalReadContext.gameId===game.gameId&&!$('modal').classList.contains('hidden')&&game.phase!=='game_over'&&(!isMyTurn()||game.decision?.decisionId===modalReadContext.decisionId||game.phase==='waiting_roll')){
    const context=modalReadContext;
    if(context.kind==='experience')openExperienceReview(false);
    else if(context.kind==='assets')openAssetOverview(context.fromMarket);
    else if(context.kind==='missions')openMissions();
    else if(context.kind==='city')openCityDetail(context.cityId);
    else openSquareDetail(context.squareId);
    return;
  }
  modalReadContext=null;
  if(bankRequest&&(game.phase!=='build_decide'||game.gameId!==bankRequest.payload.gameId||game.decision?.decisionId!==bankRequest.payload.decisionId))bankRequest=null;
  if(bankContext&&game.gameId===bankContext.gameId&&game.decision?.decisionId===bankContext.decisionId&&isMyTurn()&&!$('modal').classList.contains('hidden')){
    if(bankContext.kind==='build'&&game.phase==='build_decide'){openBank(true);return;}
    if(bankContext.kind==='bank'&&game.phase==='waiting_roll'){openBank();return;}
  }
  bankContext=null;
  const meP = game.players.find((p) => p.id === me.gameId);
  if (!meP || game.phase === 'game_over') return;
  const isMe = isMyTurn();
  const body = $('modalBody');
  switch (game.phase) {
    case 'waiting_roll': closeModal(); break;
    case 'frozen_turn':
      if (isMe) {
        const canPay = meP.cash >= 5000;
        body.innerHTML = '<div class="card-tag">FROZEN</div><p>你被冰冻了！可支付 5000 购买救援服务解除冰冻并正常行动；放弃则跳过本回合。</p>'
          + kv('当前现金', fmt(meP.cash), canPay ? 'g' : 'r')
          + (canPay ? '' : '<p class="hint">现金不足 5000，无法支付救援费，只能跳过本回合。</p>')
          + '<div class="btnrow"><button class="primary" ' + (canPay ? '' : 'disabled') + ' onclick="emitAct({type:\'respond_frozen\',decision:\'pay\'})">支付 5000 解除</button>'
          + (canPay ? '<button class="secondary" onclick="emitAct({type:\'respond_frozen\',decision:\'pass\'})">放弃</button>' : '<button class="secondary" onclick="closeModal(); openAssetOverview()">募集资金</button><button class="secondary" onclick="emitAct({type:\'respond_frozen\',decision:\'pass\'})">放弃</button>') + '</div>';
        openModal('极地救援');
      } else {
        const fp = playerById(game.pending ? game.pending.playerId : null);
        closeModal();
        toast('等待 ' + (fp ? fp.name : '对方') + ' 解除冰冻…');
      }
      break;
    case 'jail_turn':
      if (isMe) {
        const canPayJ = meP.cash >= 15000;
        body.innerHTML = '<p>你被关押在监狱。</p><p class="hint">掷出 1 或 10（幸运点数）即可出狱并移动；其余点数记一回合。出狱费 15000 可提前出狱（非强制）。</p>'
          + (canPayJ ? '' : '<p class="hint">资金不足（当前 ' + fmt(meP.cash) + '），可先募集资金。</p>')
          + '<div class="btnrow"><button class="primary" ' + (canPayJ ? '' : 'disabled') + ' onclick="emitAct({type:\'respond_jail\',decision:\'pay\'})">支付 15000 出狱</button>'
          + '<button class="secondary" onclick="emitAct({type:\'respond_jail\',decision:\'roll\'})">掷骰试出狱</button>'
          + (canPayJ ? '<button class="secondary" onclick="emitAct({type:\'respond_jail\',decision:\'pass\'})">放弃</button>' : '') + '</div>'
          + (canPayJ ? '' : '<div class="btnrow"><button class="secondary" onclick="closeModal(); openAssetOverview()">募集资金</button>'
          + '<button class="secondary" onclick="emitAct({type:\'respond_jail\',decision:\'pass\'})">放弃</button></div>');
        openModal('监狱');
      } else {
        const jp = playerById(game.pending ? game.pending.playerId : null);
        closeModal();
        toast('等待 ' + (jp ? jp.name : '对方') + ' 出狱…');
      }
      break;
    case 'buy':
      if (isMe) {
        const city = game.cities[game.pending.cityId];
        const gap = Math.max(0, city.price - meP.cash);
        const poor = gap > 0;
        const lapCap = (meP.lapBuys || 0) >= 4;
        const afterCash = meP.cash - city.price;
        body.innerHTML = '<div class="card-tag">PROPERTY</div>'
          + kv('地名', escapeHTML((city.country ? city.country + '·' : '') + game.pending.cityId))
          + kv('地价（实付）', fmt(city.price), 'g')
          + kv('当前基础租金', fmt(rentFor(city)))
          + kv('当前现金', fmt(meP.cash), poor ? 'r' : '')
          + (!poor && !lapCap ? kv('操作后现金', fmt(afterCash), afterCash < 10000 ? 'r' : 'g') : '')
          + (poor ? kv('资金缺口', fmt(gap), 'r') : kv('资金缺口', fmt(0)))
          + kv('持有玩家', '无')
          + (poor
            ? '<p class="hint">现金不足，无法直接购买。你可以募集资金（抵押/拆房/卖股凑够地价）或取消购买（进入拍卖）。</p>'
              + '<div class="row"><button class="secondary" onclick="emitAct({type:\'buy_fundraise\',decision:\'start\'})">募集资金（差 ' + fmt(gap) + '）</button><button class="risk" onclick="emitAct({type:\'buy\',decision:\'pass\'})">取消购买（进入拍卖）</button></div>'
            : (lapCap
              ? '<p class="hint">本圈（起点到起点）已达 4 座房产上限（购买、拍卖与直接出售所得均计入，机场不限），本圈不能再获得城市。</p><div class="row"><button class="risk" onclick="emitAct({type:\'buy\',decision:\'pass\'})">放弃购买（进入拍卖）</button></div>'
              : '<p class="hint">放弃购买后，该城市将按规则进入拍卖流程。</p><div class="row"><button class="risk" onclick="emitAct({type:\'buy\',decision:\'pass\'})">放弃购买（进入拍卖）</button><button class="positive" onclick="emitAct({type:\'buy\',decision:\'buy\'})">确认购买 −' + fmt(city.price) + '</button></div>'));
        appendStockOwnershipNotice(body,game.pending.cityId);openModal('地产购买');
      }
      break;
    case 'buy_airport':
      if (isMe) {
        const gap = Math.max(0, 15000 - meP.cash);
        const poor = gap > 0;
        body.innerHTML = '<div class="card-tag">AIRPORT</div>'
          + kv('机场', escapeHTML(game.pending.airportId))
          + kv('购买价格（实付）', '￥15,000', 'g')
          + kv('当前现金', fmt(meP.cash), poor ? 'r' : '')
          + (!poor ? kv('操作后现金', fmt(meP.cash - 15000), meP.cash - 15000 < 10000 ? 'r' : 'g') : '')
          + kv('资金缺口', fmt(gap), poor ? 'r' : '')
          + (poor
            ? '<p class="hint">现金不足，无法直接购买。你可以募集资金凑够 ￥15,000，或取消购买（机场保持无主，不进入拍卖）。</p>'
              + '<div class="row"><button class="secondary" onclick="emitAct({type:\'buy_fundraise\',decision:\'start\'})">募集资金（差 ' + fmt(gap) + '）</button><button class="risk" onclick="emitAct({type:\'buy_airport\',decision:\'pass\'})">不买（保持无主）</button></div>'
            : '<p class="hint">机场不计入每圈4城上限。不买则保持无主，直接结束本回合。</p><div class="row"><button class="secondary" onclick="emitAct({type:\'buy_airport\',decision:\'pass\'})">不买（保持无主）</button><button class="primary" onclick="emitAct({type:\'buy_airport\',decision:\'buy\'})">确认购买 −￥15,000</button></div>');
        openModal('购买机场');
      }
      break;
    case 'buy_fundraise':
      if (isMe) {
        const t = game.pending.target;
        const isCity = t.kind === 'city';
        const price = isCity ? game.cities[t.cityId].price : 15000;
        const tname = isCity ? (game.cities[t.cityId].country ? game.cities[t.cityId].country + '·' : '') + t.cityId : t.airportId;
        const enough = meP.cash >= price;
        const owned = meP.cities.filter((id) => !game.cities[id].mortgaged);
        let html = '<div class="card-tag">FUNDRAISE</div>'
          + kv('购买目标', tname)
          + kv('所需资金', fmt(price), 'g')
          + kv('当前现金', fmt(meP.cash), enough ? 'g' : 'r')
          + kv('尚缺', fmt(Math.max(0, price - meP.cash)), enough ? '' : 'r')
          + '<p class="hint">通过卖出股票、抵押城市或拆除房屋募集资金，凑够后点击「完成购买」。</p>';
        if (owned.length) {
          owned.forEach((id) => {
            const c = game.cities[id];
            html += '<div class="lrow" style="cursor:default"><span class="nm">' + (c.country ? c.country + '·' : '') + id + '（房 ' + (c.houseLevel || 0) + '）</span>'
              + '<button class="secondary" onclick="emitAct({type:\'rescue_mortgage\',cityId:\'' + id + '\'})">抵押 +' + fmt(mortgageValue(c)) + '</button>'
              + (c.houseLevel > 0 ? '<button onclick="emitAct({type:\'rescue_demolish\',cityId:\'' + id + '\'})">拆房 +' + fmt(demolitionRefund(id)) + '</button>' : '')
              + '</div>';
          });
        } else {
          html += '<p class="hint">你没有可抵押/拆房的城市资产。</p>';
        }
        body.innerHTML = html;
        appendLiquidationStocks(body,meP,price);
        body.insertAdjacentHTML('beforeend','<div class="row"><button class="risk" onclick="emitAct({type:\'buy_fundraise\',decision:\'cancel\'})">取消购买</button><button class="positive" ' + (enough ? '' : 'disabled') + ' onclick="emitAct({type:\'buy_fundraise\',decision:\'confirm\'})">完成购买</button></div>');
        openModal('募集资金');
      }
      break;
    case 'build_decide':
      if (isMe) {
        const city = game.cities[game.pending.cityId];
        const bq=game.self?.quotes.build[game.pending.cityId],dq=game.self?.quotes.demolish[game.pending.cityId];
        const cost = bq?.finalAmount ?? Math.round(city.price * (v3Rates().buildStandardPct / 100));
        const refund = Number.isSafeInteger(dq?.finalAmount) ? -dq.finalAmount : Math.round(city.price * (v3Rates().buildStandardPct / 100) * 0.6);
        const canBuild = bq ? bq.ok : city.houseLevel < 4 && meP.cash >= cost;
        const canDemolish = city.houseLevel > 0;
        const gap = Math.max(0, cost - meP.cash);
        const nextRent = city.houseLevel < 4 ? rentFor({ ...city, houseLevel: (city.houseLevel || 0) + 1 }) : null;
        body.innerHTML = '<div class="card-tag">MY CITY</div>'
          + kv('城市', escapeHTML((city.country ? city.country + '·' : '') + game.pending.cityId))
          + kv('房屋等级', (city.houseLevel || 0) + ' / 4')
          + kv('建房费用（实付）', fmt(cost), 'g')
          + (nextRent !== null ? kv('标准租金变化', fmt(rentFor(city)) + ' → ' + fmt(nextRent)) : kv('当前标准租金', fmt(rentFor(city))))
          + (bq ? quoteExplanation(bq) : '')
          + (city.houseLevel > 0 ? kv('拆房返还', fmt(refund)) : '')
          + kv('当前现金', fmt(meP.cash), canBuild ? '' : 'r')
          + (city.houseLevel < 4 ? kv('操作后现金', fmt(meP.cash - cost), meP.cash < cost ? 'r' : 'g') : '')
          + (gap > 0 && city.houseLevel < 4 ? kv('资金缺口', fmt(gap), 'r') : '')
          + '<p class="hint">放弃后保留当前房级并结束本次建设决定。</p>'
          + '<div class="row">'
          + '<button class="positive" ' + (canBuild ? '' : 'disabled title="现金不足或已满级"') + ' onclick="emitAct({type:\'respond_build\',decision:\'build\'})">建造 1 级（−' + fmt(cost) + '）</button>'
          + (gap>0&&city.houseLevel<4&&!city.mortgaged?'<button class="secondary" onclick="openBank(true)">募集资金（差 ' + fmt(gap) + '）</button>':'')
          + '<button class="secondary" ' + (canDemolish ? '' : 'disabled title="空地皮无法拆房"') + ' onclick="emitAct({type:\'respond_build\',decision:\'demolish\'})">'+(canDemolish?'拆除 1 级（+'+fmt(refund)+'）':'暂无房屋可拆')+'</button>'
          + '<button class="secondary" onclick="emitAct({type:\'respond_build\',decision:\'pass\'})">放弃（不建设）</button></div>';
        openModal('建房 / 拆房');
      } else {
        const bp = playerById(game.pending ? game.pending.playerId : null);
        closeModal();
        toast('等待 ' + (bp ? bp.name : '对方') + ' 决定建房/拆房…');
      }
      break;
    case 'stock':
      if (isMe && !stockAutoShown) {
        stockAutoShown = true;
        stockViewMode='trade';
        closeModal(); // 关闭机会卡等上一弹窗，避免残留
        renderStock();
        showOverlay('stockModal');
      }
      break;
    case 'flight':
      if (isMe) {
        const opts = game.board.filter((s) => s.type === 'airport' && s.airportId !== game.pending.fromAirportId);
        body.innerHTML = renderFlightCosts(game)+'<p>选择飞往的机场（基础机票 = 最短格数 × 500' + (game.pending.free ? '，本次免费' : '') + '）：</p><div class="row">'
          + opts.map((o) => {const q=game.self?.quotes.flight[o.airportId],owner=playerById(game.airports[o.airportId].ownerId);return '<article class="flight-option"><strong>'+o.airportId+'</strong><p>目的机场归属：'+escapeHTML(owner?.name||'无主')+'</p>'+(q?quoteExplanation(q):'')+'<button class="secondary" onclick="emitAct({type:\'flight\',target:\''+o.airportId+'\'})">'+(q?fmt(q.finalAmount)+' 飞往':'飞往 ')+o.airportId+'</button></article>';}).join('')
          + '</div><div class="flight-cancel"><button class="textbtn" onclick="emitAct({type:\'flight\',target:null})">不飞</button></div>';
        openModal('机场飞行');
      }
      break;
    case 'auction_bid':
      if (isMe) {
        const city = game.cities[game.pending.cityId];
        const min = game.pending.currentBid ? game.pending.currentBid + 1000 : Math.round(cityTotalValue(city) * 0.75);
        const iAmTop = game.pending.currentBidder === me.gameId;
        body.innerHTML = '<div class="card-tag">AUCTION</div>'
          + kv('竞拍标的', (city.country ? city.country + '·' : '') + game.pending.cityId)
          + kv('当前最高', game.pending.currentBid ? fmt(game.pending.currentBid) : '—')
          + kv('最低出价', fmt(min), 'g')
          + (iAmTop
            ? '<p class="hint">你是当前最高出价者（出价 ' + fmt(game.pending.currentBid) + '）。可以按当前价格结束拍卖成交。</p>'
              + '<div class="row"><button class="primary" onclick="emitAct({type:\'auction_respond\',decision:\'end\'})">结束拍卖</button></div>'
            : '<div class="row"><input id="bidAmt" type="number" class="mono" value="' + min + '" min="' + min + '" style="flex:1" />'
              + '<button class="primary" onclick="emitAct({type:\'auction_respond\',decision:\'bid\',amount:+$(\'bidAmt\').value})">出价</button>'
              + '<button class="secondary" onclick="emitAct({type:\'auction_respond\',decision:\'pass\'})">放弃</button></div>');
        appendStockOwnershipNotice(body,game.pending.cityId);openModal('拍卖');
      } else {
        const bidder = playerById(game.pending.awaiting);
        closeModal();
        const ac = game.cities[game.pending.cityId];
        toast('等待 ' + (bidder ? bidder.name : '对方') + ' 出价（' + (ac && ac.country ? ac.country + '·' : '') + game.pending.cityId + '）…');
      }
      break;
    case 'direct_sale_ask':
      if (isMe) {
        const city = game.cities[game.pending.cityId];
        const seller = playerById(game.pending.sellerId);
        body.innerHTML = '<div class="card-tag">DIRECT SALE</div>'
          + kv('出售标的', (city.country ? city.country + '·' : '') + game.pending.cityId)
          + kv('出售方', seller ? escapeHTML(seller.name) : '—')
          + kv('成交价格', fmt(cityTotalValue(city)), 'g')
          + '<div class="row"><button class="primary" onclick="emitAct({type:\'direct_sale_respond\',decision:\'buy\'})">购买</button><button class="secondary" onclick="emitAct({type:\'direct_sale_respond\',decision:\'pass\'})">放弃</button></div>';
        appendStockOwnershipNotice(body,game.pending.cityId);openModal('直接出售');
      } else {
        const buyer = playerById(game.pending.awaiting);
        const dcity = game.cities[game.pending.cityId];
        if(game.pending.sellerId===me.gameId){
          body.innerHTML=kv('出售城市',escapeHTML(dcity&&dcity.country?dcity.country+'·'+game.pending.cityId:game.pending.cityId))+kv('等待玩家',escapeHTML(buyer?.name||'对方'))+kv('买方成交价',fmt(cityTotalValue(dcity)))+kv('成交后你获得',fmt(Math.round(cityTotalValue(dcity)*.8)))+'<p class="hint">等待买方购买或放弃，未成交前不改变现金与产权。处理完毕后自动返回自救或原回合。</p>';
          openModal('等待城市出售');
        }else closeModal();
        toast('等待 ' + (buyer ? buyer.name : '对方') + ' 决定是否购买 ' + (dcity && dcity.country ? dcity.country + '·' : '') + game.pending.cityId + '…');
      }
      break;
    case 'self_rescue':
      if (isMe) {
        const pend = game.pending;
        const owned = meP.cities.filter((id) => !game.cities[id].mortgaged);
        const gap = Math.max(0, -meP.cash);
        const totalClockNote = quickGame() && quickTimeAnchor ? '；整局总剩余时间见顶部倒计时（总时钟继续）' : '';
        const raisableCity = owned.reduce((n, id) => n + mortgageValue(game.cities[id]), 0);
        const raisableStock = Object.entries(game.stocks).reduce((n, [id, st]) => {
          const h = st.holders[me.gameId] || 0;
          if (!h) return n;
          return n + (StockInvestmentView.enabled(game) ? StockInvestmentView.exit(game, id, h) : h * (st.price || 0));
        }, 0);
        const maxRaisable = raisableCity + raisableStock;
        body.innerHTML = '<div class="rescue-overview">'
          + kv('当前资金缺口（优先）', fmt(gap), gap > 0 ? 'r' : 'g')
          + kv('当前可用现金', fmt(meP.cash), meP.cash < 0 ? 'r' : '')
          + kv('预计可抵押/卖股筹款', fmt(maxRaisable))
          + kv('筹足后剩余缺口', fmt(Math.max(0, gap - maxRaisable)), gap > maxRaisable ? 'r' : 'g')
          + '<p class="rescue-identity"><b>需要自救：'+escapeHTML(meP.name)+'</b><span>'+escapeHTML(rescuePaymentReason(pend))+'</span><span>自救无独立倒计时，不会因超时自动变卖或破产'+totalClockNote+'。资金补足后继续，或主动放弃并破产。</span></p>'
          + '</div><details class="rescue-explanation"'+(layoutMode()==='landscape'?'':' open')+'><summary>本次欠款与自救后果说明</summary>'
          + '<p class="hint">本次初始资金缺口 '+fmt(pend.due)+'；卖股、抵押或拆房后，当前缺口按最新现金实时更新。</p>'
          + (pend.reason?'<p class="hint">债务来源：'+escapeHTML(pend.reason)+'</p>':'')
          + '<p class="hint">抵押 = 标准价值 × '+v3Rates().mortgageRatePct+'%（停租并按轮计息 5%）；直接出售 = 标准价值 × 80%（放弃产权）；拍卖保底 = 标准价值 × 50%。</p></details>';
        owned.forEach((id) => {
          const risk=ManagementEconomyView.assetRisk(game,id,fmt);if(risk)body.insertAdjacentHTML('beforeend','<p class="hint">'+escapeHTML(id+'：'+risk)+'</p>');
          const c = game.cities[id];
          const tv = cityTotalValue(c);
          const mgAmt = mortgageValue(c);
          const sellAmt = Math.round(tv * 0.8);
          const floorAmt = Math.round(tv * 0.5);
          body.innerHTML += '<div class="lrow" style="cursor:default;flex-wrap:wrap"><span class="nm">' + escapeHTML((c.country ? c.country + '·' : '') + id) + '（价值 ' + fmt(tv) + '，房 ' + (c.houseLevel || 0) + '）</span>'
            + '<button class="secondary" onclick="emitAct({type:\'rescue_mortgage\',cityId:\'' + id + '\'})">抵押 +' + fmt(mgAmt) + '（余缺 ' + fmt(Math.max(0, gap - mgAmt)) + '）</button>'
            + (c.houseLevel > 0 ? '<button onclick="emitAct({type:\'rescue_demolish\',cityId:\'' + id + '\'})">拆房 +' + fmt(demolitionRefund(id)) + '</button>' : '')
            + '<button class="risk" onclick="emitAct({type:\'sell_city\',cityId:\'' + id + '\',mode:\'direct\',context:{type:\'self_rescue\',playerId:\'' + me.gameId + '\',due:' + pend.due + '}})">出售 +' + fmt(sellAmt) + '</button>'
            + '<button class="risk" onclick="emitAct({type:\'sell_city\',cityId:\'' + id + '\',mode:\'auction\',context:{type:\'self_rescue\',playerId:\'' + me.gameId + '\',due:' + pend.due + '}})">拍卖保底 +' + fmt(floorAmt) + '</button></div>';
        });
        appendLiquidationStocks(body,meP);
        body.insertAdjacentHTML('beforeend','<div class="row"><button class="risk solid" onclick="emitAct({type:\'rescue_done\'})">放弃自救并破产（不可撤销）</button></div>');
        openModal('自救');
      }
      break;
  }
}


// ---------- 出售选择 ----------
function sellChoice(cityId) {
  const body = $('modalBody');
  body.innerHTML = '<div class="card-tag">LIQUIDATE</div>'
    + kv('出售标的', (game.cities[cityId].country ? game.cities[cityId].country + '·' : '') + cityId)
    + kv('总价值', fmt(cityTotalValue(game.cities[cityId])))
    + (ManagementEconomyView.assetRisk(game,cityId,fmt)?'<p class="hint">'+escapeHTML(ManagementEconomyView.assetRisk(game,cityId,fmt))+'</p>':'')
    + '<div class="row"><button class="secondary" onclick="emitAct({type:\'sell_city\',cityId:\'' + cityId + '\',mode:\'direct\'})">直接出售</button>'
    + '<button class="risk" onclick="emitAct({type:\'sell_city\',cityId:\'' + cityId + '\',mode:\'auction\'})">拍卖</button>'
    + '<button class="textbtn" onclick="closeModal()">取消</button></div>';
  openModal('出售城市');
}

function appendStockHoldings(body,meP,forBuild=false,buildCost=0) {
  if(StockInvestmentView.enabled(game)){if(forBuild)appendInvestmentLiquidation(body,meP,buildCost);else appendInvestmentHoldings(body);return;}
  const holdings=Object.entries(game.stocks).filter(([,st])=>(st.holders[me.gameId]||0)>0);
  const portfolio=document.createElement('section');portfolio.className='bank-holdings';
  const heading=document.createElement('h4');heading.textContent='我的持股明细';portfolio.append(heading);
  if(!holdings.length){const empty=document.createElement('p');empty.className='hint';empty.textContent='当前没有持有股票。';portfolio.append(empty);}
  else {
    portfolio.insertAdjacentHTML('beforeend',kv('持股合计',holdings.reduce((n,[,st])=>n+st.holders[me.gameId],0)+' 股')+kv('当前持股价值',fmt(holdings.reduce((n,[,st])=>n+st.price*st.holders[me.gameId],0))));
    for(const [id,st]of holdings){
      const city=game.cities[id],shares=st.holders[me.gameId],card=document.createElement('article');card.className='bank-stock-card';card.dataset.bankCity=id;
      const title=document.createElement('h5');title.textContent=(city.country?city.country+'·':'')+id;card.append(title);
      card.insertAdjacentHTML('beforeend',kv('持有股数',shares+' 股'+(city.ownerId===me.gameId?' · 城主上限4股':''))+kv('当前每股报价',fmt(st.price))+kv('持股报价价值',fmt(st.price*shares))
        +kv('上次每股基础分红',Number.isSafeInteger(st.lastDividendPerShare)?fmt(st.lastDividendPerShare):'暂无数据')
        +kv('当前待分红池',Number.isSafeInteger(st.dividendFund)?fmt(st.dividendFund):'暂无数据')
        +kv('经营状态',st.clearing?'正在清算':!city.ownerId?'城市尚未经营':city.mortgaged?'已抵押 · 暂停产生租金':'正常经营'));
      if(forBuild){
        bankDraft[id]=Math.min(shares,Math.max(1,bankDraft[id]||1));
        const controls=document.createElement('div');controls.className='rescue-stock-controls';
        const label=document.createElement('label');label.textContent='卖出股数（1–'+shares+'）';
        const input=document.createElement('input');input.type='number';input.min=1;input.max=shares;input.step=1;input.value=bankDraft[id];input.setAttribute('aria-label',id+'卖出股数');
        label.append(input);controls.append(label);
        for(const delta of [-1,1]){const step=document.createElement('button');step.type='button';step.dataset.delta=delta;step.textContent=delta<0?'−':'+';step.setAttribute('aria-label',id+(delta<0?'减少':'增加')+'卖出股数');step.disabled=actionPending||!!bankRequest||meP.cash>=buildCost||(delta<0?bankDraft[id]<=1:bankDraft[id]>=shares);step.onclick=e=>{const field=e.currentTarget.parentElement.querySelector('input');field.value=Math.min(shares,Math.max(1,(Number(field.value)||1)+delta));field.dispatchEvent(new window.Event('input',{bubbles:true}));};controls.append(step);}
        const sell=document.createElement('button');sell.type='button';sell.className='secondary';sell.textContent='卖出所选股份';sell.dataset.fundCity=id;
        const blocked=actionPending||!!bankRequest||meP.cash>=buildCost||!city.ownerId||st.clearing||st.price<=0;
        sell.disabled=blocked;
        const preview=document.createElement('p');preview.className='fund-preview';
        const previewText=n=>Number.isSafeInteger(n)&&n>=1&&n<=shares?'预计变现 '+fmt(n*st.price)+' · 出售后现金 '+fmt(meP.cash+n*st.price)+' · 预计还差 '+fmt(Math.max(0,buildCost-meP.cash-n*st.price)):'请选择1至'+shares+'的整数股数';
        preview.textContent=previewText(bankDraft[id]);
        input.disabled=actionPending||!!bankRequest||meP.cash>=buildCost;
        input.oninput=e=>{const n=Number(e.target.value);bankDraft[id]=n;const parent=e.target.closest('.bank-stock-card');parent.querySelector('.fund-preview').textContent=previewText(n);parent.querySelector('[data-fund-city]').disabled=blocked||!Number.isSafeInteger(n)||n<1||n>shares;for(const step of parent.querySelectorAll('[data-delta]'))step.disabled=blocked||(Number(step.dataset.delta)<0?n<=1:n>=shares);};
        sell.onclick=()=>{const n=bankDraft[id];if(!Number.isSafeInteger(n)||n<1||n>shares){toast('请选择1至'+shares+'股');return;}sendAction({type:'rescue_sell_stock',cityId:id,shares:n});};controls.append(sell);card.append(controls,preview);
      }
      portfolio.append(card);
    }
  }
  const note=document.createElement('p');note.className='hint';note.textContent=forBuild?(meP.cash>=buildCost?'资金已足够。':'卖股收入按当前报价结算。')+'返回建房后自行确认建设；卖股不会自动建房。':'持股价值按当前报价计算，不是可用现金；待分红池属于整座城市，实际分红以结算为准。买卖及转让需在本人经过起点后的股票窗口进行，自救卖股沿原自救入口。';portfolio.append(note);body.append(portfolio);
}

// ---------- 资产总览 ----------
function openAssetOverview(returnToMarket=false) {
  const meP = game.players.find((p) => p.id === me.gameId);
  if (!meP) return;
  const fromMarket=returnToMarket===true||stockViewMode==='market'&&!$('stockModal').classList.contains('hidden');
  if (stockReady()||fromMarket) hideOverlay('stockModal');
  const actualBody=$('modalBody'),body=TurnExperienceView.enabled(game)?document.createElement('div'):actualBody;if(TurnExperienceView.enabled(game))body.className='experience-assets';
  body.innerHTML = '<div class="card-tag">MY ASSETS</div>'
    + (quickGame()?kv('当前净资产（用于排名）',fmt(meP.netAssetSummary.netAssets),'g'):'')
    + kv('总资产', fmt(totalAssetsFor(meP)), 'g')
    + kv('当前现金', fmt(meP.cash))
    + kv('城市 / 抵押', meP.cities.length + ' / ' + meP.cities.filter((id) => game.cities[id].mortgaged).length)
    + kv('机场', (meP.airports || []).length);
  if(meP.assetSummary&&!StockInvestmentView.enabled(game)){const a=meP.assetSummary;body.insertAdjacentHTML('beforeend',kv('地产价值',fmt(a.propertyValue))+kv('股票价值（含待分红）',fmt(a.stockValue))+kv('待结算经营收益',fmt(a.retainedPending))+'<p class="hint">待结算收益计入总资产，派发后才能使用现金；名下持股计入股票价值。</p>');}
  if(meP.netAssetSummary)body.insertAdjacentHTML('beforeend','<details class="net-details"><summary>资产估值与抵押债务</summary>'+netSummaryHTML(meP.netAssetSummary)+'<p class="hint">估值不是可支付现金；'+(quickGame()?'本局按净资产排名，封盘先派息。':'本局沿用原总资产记录规则。')+'</p></details>');
  appendStockHoldings(body,meP);
  const cities=document.createElement('section');
  cities.className='asset-cities';
  cities.innerHTML='<h4>城市资产</h4>';
  if (meP.cities.length) {
    const wrap = document.createElement('div');
    wrap.className = 'ledger-list';
    for (const id of meP.cities) wrap.appendChild(ledgerCityRow(meP, id, true));
    cities.appendChild(wrap);
  } else cities.insertAdjacentHTML('beforeend', '<p class="empty-note">暂无城市资产</p>');
  cities.insertAdjacentHTML('beforeend', '<details class="help-note"><summary>抵押与赎回规则</summary><p class="hint">抵押时机：轮到你行动时可随时抵押（竞拍、交易确认期间除外）。</p><p class="hint">抵押城市数量不限，同一城市不可重复抵押。本人正常回合掷骰前，可在银行或资产详情偿还本金和利息，赎回任意自有抵押城市，无需落到该城市。</p></details>');
  body.append(cities);
  if(!stockReady()&&!StockInvestmentView.enabled(game))body.insertAdjacentHTML('beforeend','<p class="hint">股票转让：仅经过起点后，在本人的股票交易窗口内可发起。</p>');
  appendSelectedOpportunities(body);
  if(TurnExperienceView.enabled(game)){const review=document.createElement('button');review.type='button';review.className='secondary experience-entry';review.textContent='最近经营与分红 · 查看投入与结果';review.onclick=()=>openExperienceReview();body.append(review);}
  if(game.self?.businessMission){const m=game.self.businessMission;body.insertAdjacentHTML('beforeend','<section class="mission-summary"><h4>经营任务</h4><p>'+escapeHTML(m.active?m.catalog[m.active.type].name+' · 两次经过起点内完成':m.coupon?'持有'+(m.coupon.type==='build'?'建房':'机票')+'奖励券':'暂无进行中的任务')+'</p><button class="secondary" type="button" onclick="openMissions()">查看经营任务</button></section>');}
  body.insertAdjacentHTML('beforeend', '<div class="row asset-actions">'+(stockReady()?'<button class="secondary" onclick="clickTransferEntry()">股票转让</button>':'')
    + (stockReady() ? '<button class="primary" onclick="resumeStockView()">继续买卖股票</button>' : '')
    + (fromMarket?'<button class="secondary" onclick="closeModal();openStockMarket()">返回股票市场</button>':'')
    + '<button class="secondary" onclick="closeModal()">关闭</button></div>');

  if(TurnExperienceView.enabled(game)){if(actualBody.firstElementChild?.classList.contains('experience-assets'))patchDisplayNode(actualBody.firstElementChild,body);else actualBody.replaceChildren(body);}
  openModal('资产总览',{kind:'assets',fromMarket});
}


// ---------- 大厅 / 房间 ----------
let botRequest=null;
function manageBot(event,data){
  if(botRequest||!socket.connected)return;
  const request={};botRequest=request;syncLobbyControls();
  socket.timeout(10000).emit(event,data,(err,result)=>{
    if(botRequest!==request)return;
    botRequest=null;syncLobbyControls();
    if(err||!result?.ok)toast(result?.error||'管理电脑玩家超时，请核对房间后重试');
  });
}
function renderTurnSummary() {
  const node = $('turnSummary');
  if (!node || !game) return;
  const current = game.players.find(p=>p.id===(game.routeProgress?.activeChoice?.playerId||awaitingPlayerId))||game.players[game.turnIndex];
  const label = {waiting_roll:'等待掷骰',stock:'股票交易',buy:'购地决定',buy_airport:'机场购买',buy_fundraise:'购地募资',build_decide:'建设决定',flight:'航班选择',self_rescue:'资金自救',auction_bid:'城市拍卖',direct_sale_ask:'产权受让',trade_confirm:'交易确认',frozen_turn:'极地救援',jail_turn:'监狱决定',opportunity_choose:'机遇选择',route_choose:'路线选择',game_over:'对局结束'}[game.phase] || '按操作区提示继续';
  node.textContent = (game.phase==='opportunity_choose'?'全员正在选择':isMyTurn() ? '轮到你行动' : '当前决策：' + (current?.name || '等待推进')) + ' · ' + label;
  if(game.botThinking?.length)node.textContent+=' · '+game.botThinking.map(id=>game.players.find(p=>p.id===id)?.name||'电脑').join('、')+' 正在思考…';
}
function syncRoomModeCards() {
  const source = $('roomMode');
  const selectedMode = lobbyRequest?.event === 'setRoomMode' ? lobbyRequest.gameMode : source.value;
  const selectedProfile = lobbyRequest?.event === 'setRoomMode' ? (lobbyRequest.profileId ?? null) : (lastRoomState?.profileId ?? null);
  for (const radio of document.querySelectorAll('input[name="gameModeCard"]')) {
    radio.checked = !selectedProfile && radio.value === selectedMode;
    radio.disabled = source.disabled;
  }
  const v3Box = $('v3ProfileCards');
  if (!v3Box) return;
  const profiles = Array.isArray(lastRoomState?.availableProfiles) ? lastRoomState.availableProfiles : [];
  v3Box.classList.toggle('hidden', profiles.length === 0);
  if (profiles.length === 0) { v3Box.replaceChildren(); return; }
  const key = profiles.map(p => p.profileId + ':' + p.revision).join('|');
  if (v3Box.dataset.profileKey !== key) {
    v3Box.dataset.profileKey = key;
    v3Box.replaceChildren();
    for (const p of profiles) {
      const lbl = document.createElement('label');
      lbl.className = 'mode-card';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'v3ProfileCard';
      input.value = p.profileId;
      input.dataset.gameMode = p.gameMode;
      input.onchange = () => selectV3Profile(p.profileId, p.gameMode);
      const span = document.createElement('span');
      const title = document.createElement('strong');
      const meta = typeof V3Experience !== 'undefined' ? V3Experience.profileMeta(p.profileId) : null;
      title.textContent = p.label + (p.trial ? '（受控试玩）' : '');
      const d1 = document.createElement('small');
      d1.textContent = meta ? `${meta.durationLabel} · ${meta.winLabel}` : (p.durationMs ? (Math.round(p.durationMs / 60000) + '分钟 · 到时封盘') : '无整局时限 · 分档补贴');
      const d2 = document.createElement('small');
      d2.textContent = meta ? `${meta.audience}` : (p.durationMs ? '提前唯一存活或净资产排名' : '最后存活者获胜');
      const d3 = document.createElement('small');
      d3.className = 'mode-card-rates';
      d3.textContent = meta ? `租金池 ${meta.rentalPoolLabel} · 银行池 ${meta.bankPoolLabel} · ${meta.exitLabel}` : '';
      span.append(title, d1, d2);
      if (d3.textContent) span.append(d3);
      lbl.append(input, span);
      v3Box.appendChild(lbl);
    }
  }
  for (const radio of v3Box.querySelectorAll('input[name="v3ProfileCard"]')) {
    radio.checked = radio.value === selectedProfile;
    radio.disabled = source.disabled;
  }
}
function selectRoomMode(mode) {
  const source = $('roomMode');
  if (source.disabled || !['normal','quick'].includes(mode)) { syncRoomModeCards(); return; }
  if (!lastRoomState?.profileId && source.value === mode) return;
  source.value = mode;
  sendLobbyRequest('setRoomMode', { gameMode: mode, profileId: null, expectedSettingsRevision: lastRoomState?.settingsRevision || 0 });
}
function selectV3Profile(profileId, gameMode) {
  const source = $('roomMode');
  if (source.disabled || !profileId) { syncRoomModeCards(); return; }
  if (lastRoomState?.profileId === profileId) return;
  sendLobbyRequest('setRoomMode', { profileId, gameMode, expectedSettingsRevision: lastRoomState?.settingsRevision || 0 });
}
function syncLobbyControls() {
  const ready = socket.connected && !lobbyRequest && !restoringSession && !botRequest;
  $('nickname').disabled = !!lobbyRequest || restoringSession;
  $('joinCode').disabled = !!lobbyRequest || restoringSession;
  $('btnCreate').disabled = !ready || !$('nickname').value.trim();
  $('btnJoin').disabled = !ready || !($('nickname').value.trim() && $('joinCode').value.trim().length === 6);
  const running=lastRoomState?.started && latestState?.phase!=='game_over';
  const curProfile=lastRoomState?.profileId||null;
  const curRev=lastRoomState?.settingsRevision||0;
  const isHost=!!lastRoomState&&lastRoomState.hostId===socket.id;
  const unreadyHumans=curProfile&&lastRoomState?(lastRoomState.players||[]).filter(p=>p.kind!=='bot'&&!p.isHost&&(p.readyRevision??-1)!==curRev):[];
  const myRoomPlayer=lastRoomState?.players?.find(p=>p.id===lastRoomState.myPlayerId);
  const myReady=!!myRoomPlayer&&(myRoomPlayer.readyRevision??-1)===curRev;
  if($('btnReady')){
    const showReady=!!curProfile&&!isHost&&!!myRoomPlayer&&myRoomPlayer.kind!=='bot'&&!running;
    $('btnReady').classList.toggle('hidden',!showReady);
    $('btnReady').disabled=!ready||!showReady;
    $('btnReady').textContent=myReady?'取消准备':'确认准备';
  }
  if($('readyStatus')){
    const showStatus=!!curProfile&&!running;
    $('readyStatus').classList.toggle('hidden',!showStatus);
    $('readyStatus').textContent=showStatus?(unreadyHumans.length?'等待准备：'+unreadyHumans.map(p=>p.name).join('、'):'所有真人玩家已确认当前模式，可开始对局。'):'';
  }
  $('btnStart').disabled = !ready || !lastRoomState || !isHost || lastRoomState.players.length < 2 || running || unreadyHumans.length > 0;
  $('btnAddBot').disabled=!ready||!lastRoomState||!isHost||lastRoomState.players.length>=4||running;
  for(const b of document.querySelectorAll('[data-remove-bot]'))b.disabled=!ready||!isHost||running;
  $('roomMode').disabled=!ready || !lastRoomState || !isHost || running;
  $('roomMode').value=lastRoomState?.gameMode||'normal';
  syncRoomModeCards();
  const profileDesc = typeof V3Experience !== 'undefined' && curProfile ? V3Experience.modeDescription(curProfile, $('roomMode').value) : (curProfile==='speed_s15'?'极速试玩 S15：15分钟封盘，租金按0/3/8/12分钟分档100/110/130/150%，单层45%、95%普通退出。':curProfile==='quick_qb'?'快速模式 QB：30分钟封盘，固定10%银行股息池，保留45/20/60秒决策窗口。':curProfile==='classic_g'?'经典模式 G：无整局时限，银行股息池按轮次30%→25%→15%→10%。':null);
  $('modeDescription').textContent = profileDesc || (typeof V3Experience !== 'undefined' ? V3Experience.modeDescription(null, $('roomMode').value) : ($('roomMode').value==='quick'?'快速模式：从正式开局起计时30分钟；到时停止新操作，结清分红，按资产减抵押本金和利息后的净资产排名。':'普通模式：保持原回合节奏，最后存活者获胜。'));
  for (const [id, event, label, waiting] of [
    ['btnCreate', 'createRoom', '创建房间', '正在创建…'],
    ['btnJoin', 'joinRoom', '加入房间', '正在加入…'],
    ['btnStart', 'startGame', '开始游戏', '正在开始…'],
  ]) {
    $(id).textContent = lobbyRequest?.event === event ? waiting : label;
    $(id).setAttribute('aria-busy', String(lobbyRequest?.event === event));
  }
  const status = $('connectionStatus');
  status.textContent = !socket.connected
    ? (navigator.onLine === false ? '网络已断开，请恢复网络；连接成功后再操作。' : '正在连接服务器…首次访问或服务唤醒可能较慢，请稍候。')
    : restoringSession ? '正在恢复房间身份，请稍候…' : lobbyFeedback;
  status.classList.toggle('hidden', !status.textContent);
}
function sendLobbyRequest(event, data, onSuccess) {
  if (!socket.connected || lobbyRequest || restoringSession) { syncLobbyControls(); return; }
  const request = { event, socketId: socket.id, roomCode: data.roomCode || null,gameMode:data.gameMode,profileId:data.profileId };
  lobbyRequest = request;
  lobbyFeedback = event === 'setRoomMode' ? '正在确认模式…' : event === 'setRoomReady' ? '正在更新准备状态…' : event === 'startGame' ? '正在开始对局…' : event === 'createRoom' ? '正在创建房间…' : '正在加入房间…';
  syncLobbyControls();
  socket.timeout(10000).emit(event, data, (err, res) => {
    if (lobbyRequest !== request || socket.id !== request.socketId) return;
    lobbyRequest = null;
    if (err || !res?.ok) {
      lobbyFeedback = err ? '请求结果尚未确认，请先核对房间状态或刷新重连；不要连续重复点击。' : res?.error || '操作失败，请重试。';
      toast(lobbyFeedback);
    } else {
      lobbyFeedback = '';
      onSuccess?.(res);
    }
    syncLobbyControls();
  });
}
function setupLobby() {
  const nick = $('nickname'), code = $('joinCode');
  nick.addEventListener('input', syncLobbyControls);
  code.addEventListener('input', syncLobbyControls);
  $('btnCreate').onclick = () => {
    me.name = nick.value.trim();
    sendLobbyRequest('createRoom', { name: me.name }, (res) => {
      if (res.ok) { me.roomCode = res.roomCode; if (pendingToken) { saveReconnect({ roomCode: me.roomCode, name: me.name, token: pendingToken }); pendingToken = null; } else saveReconnect({ roomCode: me.roomCode, name: me.name }); }
    });
  };
  $('btnJoin').onclick = () => {
    me.name = nick.value.trim();
    sendLobbyRequest('joinRoom', { roomCode: code.value.trim(), name: me.name }, (res) => {
      me.roomCode = res.roomCode;
      if (pendingToken) { saveReconnect({ roomCode: me.roomCode, name: me.name, token: pendingToken }); pendingToken = null; } else saveReconnect({ roomCode: me.roomCode, name: me.name });
    });
  };
  $('btnStart').onclick = startSelectedGame;
  if($('btnReady'))$('btnReady').onclick=()=>{
    const rev=lastRoomState?.settingsRevision||0;
    const myP=lastRoomState?.players?.find(p=>p.id===lastRoomState.myPlayerId);
    const ready=(myP?.readyRevision??-1)!==rev;
    sendLobbyRequest('setRoomReady',{ready,settingsRevision:rev});
  };
  $('btnAddBot').onclick=()=>manageBot('addBot',{});
  $('playerList').addEventListener('click',e=>{const b=e.target.closest('[data-remove-bot]');if(b&&!b.disabled)manageBot('removeBot',{playerId:b.dataset.removeBot});});
  $('roomMode').onchange=()=>sendLobbyRequest('setRoomMode',{gameMode:$('roomMode').value});
  for (const radio of document.querySelectorAll('input[name="gameModeCard"]')) radio.onchange = () => selectRoomMode(radio.value);
  $('btnCopyCode').onclick = () => {
    if (navigator.clipboard) navigator.clipboard.writeText($('roomCode').textContent).then(() => toast('房间码已复制')).catch(() => toast('复制失败'));
    else toast('房间码已复制');
  };
  $('btnLeave').onclick = () => {
    if (confirm('确定要退出房间吗？')) { clearReconnect(); location.reload(); }
  };
  $('btnSurrender').onclick = () => { if (confirm('确认认输？')) sendAction({ type: 'surrender' }); };
  $('btnDisband').onclick = () => { if (confirm('解散房间？')) socket.emit('disbandRoom'); };
  $('btnCompactInfo').onclick=()=>openCompactInfo();
  $('btnCompactInfoClose').onclick=()=>hideOverlay('compactInfoModal');
  $('btnCompactInfoRules').onclick=()=>openRulesTopic('connection');
  $('btnZoomMap').onclick=()=>{compactMapZoom=!compactMapZoom;hideOverlay('compactInfoModal');requestPieceLayout();};
  if($('btnCopyPhoneFit'))$('btnCopyPhoneFit').onclick=copyPhoneDiagnostic;
  if($('btnPhoneFullscreen'))$('btnPhoneFullscreen').onclick=requestPhoneFullscreen;
  for(const b of document.querySelectorAll('[data-info-target]'))b.onclick=()=>$(b.dataset.infoTarget).scrollIntoView({block:'start'});
  $('turnInfo').onclick=()=>{if(compactBoard()&&phoneLayout?.headerHeight!==24)openCompactInfo('sidePlayer');};
  $('turnInfo').onkeydown=e=>{if(compactBoard()&&phoneLayout?.headerHeight!==24&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openCompactInfo('sidePlayer');}};
  $('btnMissions').onclick = openMissions;
  $('btnStock').onclick = openStockMarket;
  $('btnStockClose').onclick=()=>hideOverlay('stockModal');
  $('btnStockSkip').onclick = finishStockWindow;
  $('btnStockConfirm').onclick = submitStock;
  $('btnStockTransfer').onclick=()=>StockInvestmentView.enabled(game)?openInvestmentOffers():openTransferPanel('stock');
  $('btnStockAssets').onclick = openAssetOverview;
  $('btnResumeStock').onclick = resumeStockView;
  $('btnRules').onclick = openContextRules;
  if ($('btnGuide')) $('btnGuide').onclick = () => { openRulesTopic('turn', 'onboarding'); };
  $('btnModalRules').onclick = openContextRules;
  $('btnStockRules').onclick = ()=>openRulesTopic('stocks');
  $('btnRulesClose').onclick = () => hideOverlay('rulesModal');
  $('btnSupportRules').onclick=()=>{document.body.classList.add('management-help');openRulesTopic('property','support');};
  $('btnRoll').onclick = () => { if (sendAction({ type: 'roll_dice' })) playDiceAnim(); };
  $('btnEndTurn').onclick = $('btnRoll').onclick;
  $('btnAssets').onclick = openAssetOverview;
  $('btnBank').onclick = openBank;
  // 股票买入/卖出与转让步进：事件委托（不依赖内联 onclick）
  const stockListEl = $('stockList');
  if (stockListEl) stockListEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-city]');
    if (!b) return;
    adjStock(b.dataset.city, b.dataset.kind, parseInt(b.dataset.delta, 10));
  });
  const transferListEl = $('transferList');
  if (transferListEl) transferListEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-city]');
    if (!b) return;
    adjTransfer(b.dataset.city, parseInt(b.dataset.delta, 10));
  });
  // 侧栏卡片点击标题折叠/展开（手机可折叠面板）
  const sideEl = $('side');
  const toggleSidePanel = (heading) => {
    heading.parentElement.classList.toggle('closed');
    heading.setAttribute('aria-expanded', String(!heading.parentElement.classList.contains('closed')));
  };
  if (sideEl) sideEl.addEventListener('click', (e) => {
    const h = e.target.closest('.panel h3');
    if (h) toggleSidePanel(h);
  });
  if (sideEl) sideEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const h = e.target.closest('.panel h3');
    if (h) { e.preventDefault(); toggleSidePanel(h); }
  });
  syncLobbyControls();
}

// ---------- Socket ----------
socket.on('roomState', (rs) => {
  const matchingRoomRequest = lobbyRequest?.event === 'createRoom' ? rs.hostId === socket.id : lobbyRequest?.event === 'joinRoom' && rs.roomCode === lobbyRequest.roomCode;
  if (matchingRoomRequest && rs.players.some(p => p.connected && p.name === me.name)) {
    me.roomCode = rs.roomCode;
    if (pendingToken) { saveReconnect({roomCode:me.roomCode,name:me.name,token:pendingToken}); pendingToken=null; }
    lobbyRequest=null; lobbyFeedback='';
  }
  if (!me.roomCode || rs.roomCode !== me.roomCode) return;
  if(lobbyRequest?.event==='setRoomMode' && rs.gameMode===lobbyRequest.gameMode && (lobbyRequest.profileId===undefined || rs.profileId===lobbyRequest.profileId)){lobbyRequest=null;lobbyFeedback='';}
  lastRoomState = rs;
  restoringSession = false;
  disconnectedNames = rs.players.filter((p) => !p.connected).map((p) => p.name);
  updateWaitBanner();
  roomHostId = rs.hostId;
  $('roomCode').textContent = rs.roomCode;
  $('playerList').innerHTML = rs.players.map((p) => {
    let badge = '';
    if (p.id === rs.hostId) badge += ' <span class="badge host">房主</span>';
    else if (p.kind==='bot') badge += ' <span class="badge">电脑 · 标准</span>';
    else if (!p.connected) badge += ' <span class="badge off">已离线</span>';
    else badge += ' <span class="dot on"></span>';
    if (rs.profileId && p.kind !== 'bot' && p.id !== rs.hostId) {
      const pReady = (p.readyRevision ?? -1) === (rs.settingsRevision || 0);
      badge += pReady ? ' <span class="badge ready">已准备</span>' : ' <span class="badge off">待准备</span>';
    }
    return '<li>' + escapeHTML(p.name) + badge + (p.kind==='bot'&&rs.hostId===socket.id?'<button class="textbtn" data-remove-bot="'+p.id+'">移除</button>':'')+'</li>';
  }).join('') + '<li class="slot">等待玩家加入…</li>';
  syncLobbyControls();
  if (!rs.started && typeof V3Experience !== 'undefined') {
    V3Experience.showTip('lobby', {
      dedupeKey: 'lobby|' + rs.roomCode,
      summary: '目标是在开局前看懂时长与胜负，付款前算清余额。' + V3Experience.buildLobbyIntroText(rs),
    });
  }
  $('roomHint').textContent = rs.started ? '' : rs.players.length < 2 ? '添加电脑玩家或邀请朋友后，即可开始游戏' : rs.hostId !== socket.id ? '等待房主开始游戏' : '玩家已加入，可以开始游戏';
  if (!rs.started) show('view-room');
});

socket.on('gameState', (state) => {
  if (state.gameId === latestState?.gameId && state.revision < latestState.revision) return;
  if(state.gameId===latestState?.gameId && latestState?.phase==='game_over' && state.phase!=='game_over')return;
  if (state.gameId && state.gameId !== latestState?.gameId) { compactMapZoom=false;stopVisualAnimations();for(const el of document.querySelectorAll('.overlay:not(.hidden)'))hideOverlay(el.id);lastPos={};lastEventId=-1;clientLog=[];lastGameJson='';lastRecord=null;stockDraft={};choiceRenderKey='';receiptPending=false;quickTimeAnchor=null; }
  latestState = state;
  updateQuickTime(state.quickTime);
  if (lobbyRequest?.event === 'startGame') { lobbyRequest=null; lobbyFeedback=''; }
  restoringSession = false;
  syncLobbyControls();
  let meP = state.players.find((p) => p.id === state.self?.playerId || p.socketId === socket.id);
  if (!meP) meP = state.players.find((p) => p.name === me.name);
  me.gameId = meP ? meP.id : null;
  syncStockContext(state);
  if (!meP) { console.warn('身份校验失败：昵称=' + me.name + ' socketId=' + socket.id); toast('身份校验失败，请刷新页面重新连接'); }
  if (state.decision) displayTimer({...state.decision,seconds:state.decision.secondsRemaining});
  show('view-game');
  if(state.phase==='game_over'){
    stopVisualAnimations();clearInterval(timerIv);timerIv=null;receiptPending=false;routeDraft=null;
    activeRequest=null;actionPending=false;document.body.classList.remove('action-pending');
    for(const el of document.querySelectorAll('.overlay:not(.hidden)'))hideOverlay(el.id);
    for(const p of state.players)lastPos[p.id]=p.position;
    finishRender(state);return;
  }
  const gem=document.querySelector('.roll-gem:not(.landed)');
  if(gem&&meP&&state.events?.some(e=>e.id>lastEventId&&e.text===meP.name+' 掷出 '+state.dice)){
    gem.textContent=String(state.dice);
    gem.classList.add('landed');
    setTimeout(()=>gem.remove(),1200);
  }
  if (diceAnimating || animBusy) { animQueued = state; return; }
  processState(state);
});
socket.on('quickTimeUpdate',updateQuickTime);

socket.on('timerStarted', (t) => {
  if(latestState?.phase==='game_over')return;
  if (t.gameId && latestState?.gameId && (t.gameId !== latestState.gameId || t.decisionId < latestState.decision?.decisionId)) return;
  displayTimer(t);
});
function displayTimer(t) {
  if (timerIv) clearInterval(timerIv); // 防止旧定时器叠加导致跳动
  timerIv=null;
  if(t.untimed){
    const text=t.paused?'自救暂停 · 无时限':'自救无时限';
    for(const id of ['timer','stockTimer','choiceTimer','routeTimer'])$(id).textContent=text;
    return;
  }
  let remain = t.seconds;
  if (t.paused) {
    $('timer').textContent = '决定暂停 · ' + remain + 's';
    $('stockTimer').textContent=$('timer').textContent;
    $('choiceTimer').textContent = '已暂停 · '+remain+' 秒';
    $('routeTimer').textContent = '已暂停 · '+remain+' 秒';
    timerIv = null;
    return;
  }
  $('timer').textContent = '本次决定 · ' + remain + 's';
  $('stockTimer').textContent=$('timer').textContent;
  $('choiceTimer').textContent = '剩余 '+remain+' 秒';
  $('routeTimer').textContent = '剩余 '+remain+' 秒';
  timerIv = setInterval(() => {
    remain -= 1;
    if (remain <= 0) { clearInterval(timerIv); timerIv = null; }
    $('timer').textContent = remain > 0 ? '本次决定 · ' + remain + 's' : '';
    $('stockTimer').textContent=$('timer').textContent;
    $('choiceTimer').textContent = '剩余 '+Math.max(0,remain)+' 秒';
    $('routeTimer').textContent = '剩余 '+Math.max(0,remain)+' 秒';
  }, 1000);
}

socket.on('error', (e) => toast(e.message || '操作失败'));

socket.on('gameRecord', (rec) => {
  if(latestState?.gameId && rec.gameId && latestState.gameId!==rec.gameId)return;
  lastRecord=rec;
  if(game?.phase==='game_over' && $('modalTitle').textContent==='对局结束' && !$('modal').classList.contains('hidden'))renderGameOver();
});

socket.on('reconnectToken', (d) => {
  pendingToken = d.token;
  if (me.roomCode && me.name) saveReconnect({ roomCode: me.roomCode, name: me.name, token: d.token });
});

socket.on('connect', () => {
  lobbyFeedback = '';
  syncLobbyControls();
  const saved = loadReconnect();
  if (saved && saved.roomCode && saved.name && saved.token) {
    if (!confirm('检测到本浏览器保存的对局身份：' + saved.name + '（房间 ' + saved.roomCode + '）。\n是否以该身份重连？')) {
      clearReconnect();
      return;
    }
    me.name = saved.name;
    me.roomCode = saved.roomCode;
    restoringSession = true;
    syncLobbyControls();
    const reconnectSocketId = socket.id;
    socket.timeout(10000).emit('reconnect', { roomCode: saved.roomCode, name: saved.name, token: saved.token }, (err, res) => {
      if (socket.id !== reconnectSocketId || (err && !restoringSession)) return;
      restoringSession = false;
      if (err) lobbyFeedback = '重连结果未确认，请核对房间状态或刷新后重试。';
      else if (!res?.ok) { clearReconnect(); me.roomCode = null; lastRoomState = null; lobbyFeedback = res?.error || '重连失败，请重新加入房间'; show('view-lobby'); }
      syncLobbyControls();
    });
  }
});
socket.on('connect_error', () => { syncLobbyControls(); });
socket.on('disconnect', () => {
  lobbyRequest = null;
  restoringSession = false;
  syncLobbyControls();
});

// ---------- 结算 ----------
function startSelectedGame(){
  if(orientationController.isPhone()&&!orientationController.isLandscape()){
    pendingLandscapeStart={roomCode:me.roomCode};orientationController.sync(false);void orientationController.request(true);return;
  }
  sendLobbyRequest('startGame',{gameMode:lastRoomState?.gameMode||'normal',...(lastRoomState?.profileId?{profileId:lastRoomState.profileId,settingsRevision:lastRoomState.settingsRevision||0}:{})});
}
function returnToRoom(){closeModal();show('view-room');syncLobbyControls();}
function awardArt(hasWinner){
  if(!hasWinner)return '';
  return '<svg class="award" viewBox="0 0 100 84" aria-hidden="true"><path fill="none" stroke="#e2a746" stroke-width="5" d="M29 15H9Q10 41 36 41M71 15H91Q90 41 64 41"/><path fill="#f5b64c" d="M46 43h8v18l14 7H32l14-7z"/><path fill="#ffdb79" d="M24 8h52Q74 52 50 54Q26 52 24 8"/><path fill="#de903d" d="M66 8h10Q74 52 50 54Q65 43 66 8"/><path fill="#fff3bb" d="M22 5h56v6H22zM30 15h5l4 20-5-4z"/><path fill="#875020" d="M50 16l4 8 9 1-7 7 2 9-8-5-8 5 2-9-7-7 9-1z"/><path fill="#f8cd6b" d="M29 66h42v12H29z"/><path fill="#613b22" d="M33 69h34v6H33z"/></svg>';
}
function renderGameOver() {
  if(quickGame()&&game.quickResult){renderQuickGameOver();return;}
  const body = $('modalBody');
  const winner = playerById(game.winner);
  const rank = game.rank && game.rank.length ? game.rank : game.players.filter((p) => p.alive).map((p) => p.id);
  let rows = '';
  rank.forEach((id, i) => {
    const p = playerById(id);
    const cls = i === 0 ? 'r1' : (i === 1 ? 'r2' : (i === 2 ? 'r3' : (p && !p.alive ? 'rb' : '')));
    rows += '<tr class="' + cls + '"><td>' + (i + 1) + '</td><td>' + (p ? escapeHTML(p.name) : '—') + (p && !p.alive ? '（已破产）' : '') + (p?.opportunities?'<small class="public-opportunities">'+p.opportunities.selectedIds.map(id=>game.opportunityCatalog[id].name).join(' · ')+'</small>':'') + '</td><td class="mono">' + (p ? fmt(totalAssetsFor(p)) : '—') + '</td></tr>';
  });
  body.innerHTML = '<div class="winner-box">'+awardArt(winner)
    + '<div class="cap">Capital Winner</div>'
    + '<div class="name">' + (winner ? escapeHTML(winner.name) : '—') + '</div>'
    + '<div class="total">最终总资产 ' + (winner ? fmt(totalAssetsFor(winner)) : '—') + '</div>'
    + '<span class="stamp">资本赢家</span></div>'
    + '<div class="rule"></div>'
    + '<table class="rank"><tr><th>名次</th><th>玩家</th><th>总资产</th></tr>' + rows + '</table>'
    + recordEconomySummary(lastRecord)
    + '<div class="btnrow"><button class="secondary" onclick="returnToRoom()">返回房间页</button>'
    + (lastRecord ? '<button class="secondary" onclick="openReplay()">回放对局</button>' : '')
    + (roomHostId === socket.id ? '<button class="secondary" onclick="downloadRecord()">下载对局数据</button>' : '')
    + (roomHostId === socket.id ? '<button class="primary" onclick="startSelectedGame()">重新开始新对局</button>' : '') + '</div>';
  openModal('对局结束');
}
function renderQuickGameOver(){
  const mins=game?.rules?.durationMs?Math.round(game.rules.durationMs/60000):30;
  const result=game.quickResult,reason={time_limit:mins+'分钟到时封盘',normal:'提前胜出（最后存活者获胜）',disband:'房主提前解散',idle_timeout:'无人在线，房间清理'}[result.reason]||'对局结束';
  const winners=result.winnerIds.map(id=>escapeHTML(playerById(id)?.name||id)).join('、');
  const modeCap=game?.rules?.shortLabel||(mins===15?'极速试玩 S15':'快速模式');
  const earlyNote=result.reason==='normal'&&Number.isFinite(result.elapsedMs)&&game?.rules?.durationMs&&result.elapsedMs<game.rules.durationMs?' · 截止前提前胜出':'';
  const tieNote=result.winnerIds.length>1?'<strong>并列第一（'+result.winnerIds.length+'位共同获胜）</strong> · ':'';
  $('modalBody').innerHTML='<div class="winner-box">'+awardArt(result.winnerIds.length)+'<div class="cap">'+escapeHTML(modeCap)+' · '+escapeHTML(reason)+escapeHTML(earlyNote)+'</div><div class="name">'+(winners||'无存活玩家')+'</div><p>'+tieNote+'本局上限 '+mins+' 分钟 · 实际用时 '+Math.floor(result.elapsedMs/60000)+'分'+Math.floor(result.elapsedMs/1000%60)+'秒</p></div>'
    +'<table class="rank"><tr><th>名次</th><th>玩家</th><th>最终净资产</th></tr>'+result.ranking.map(p=>'<tr><td>'+p.rank+(result.winnerIds.includes(p.playerId)&&result.winnerIds.length>1?'（并列）':'')+'</td><td>'+escapeHTML(playerById(p.playerId)?.name||p.playerId)+(p.alive?'':'（已出局）')+'</td><td class="mono">'+fmt(p.netAssets)+'</td></tr>').join('')+'</table>'
    +result.ranking.map(p=>'<details class="net-details" open><summary>'+escapeHTML(playerById(p.playerId)?.name||p.playerId)+' · 资产与抵押负债明细（可核对）</summary>'+netSummaryHTML(p.summary)+'</details>').join('')
    +'<details class="net-details"><summary>未成交事项与清算</summary><p>已成立费用及成交保留；未确认事项取消。</p>'+result.cancelled.map(c=>'<p>'+escapeHTML(c.type)+(c.cityId?' · '+escapeHTML(c.cityId):'')+'：已取消</p>').join('')+'<p>已破产城市归银行：'+escapeHTML(result.clearedCityIds.join('、')||'无')+'</p></details>'
    +recordEconomySummary(lastRecord)+'<div class="btnrow"><button class="secondary" onclick="returnToRoom()">返回房间页</button>'+(lastRecord?'<button class="secondary" onclick="openReplay()">回放对局</button><button class="secondary" onclick="downloadRecord()">下载对局数据</button>':'<span class="hint">等待对局记录…</span>')+(roomHostId===socket.id?'<button class="primary" onclick="startSelectedGame()">重新开始新对局</button>':'')+'</div>';
  openModal('对局结束');
}

function downloadRecord() {
  if (!lastRecord) { toast('暂无对局数据'); return; }
  const blob = new Blob([JSON.stringify(lastRecord, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const stamp = new Date(lastRecord.endedAt || Date.now()).toISOString().replace(/[:T]/g, '-').slice(0, 19);
  a.download = '环球大亨-' + (lastRecord.roomCode || 'game') + '-' + stamp + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

let replayIndex = 0;
let replayTimer = null;
function recordEconomySummary(record) {
  const values=record?.stats?.economy;
  const note=record&&!record.quick?'<p class="hint">此记录没有快速封盘债务快照，不据此重新计算净资产或排名。</p>':'';
  const quickInfo=record?.quick?'<p class="hint">快速模式 · '+Math.floor(record.quick.elapsedMs/60000)+'分钟 · '+escapeHTML(record.quick.reason)+' · 排名以冻结净资产为准</p>':'';
  if(!values)return note+quickInfo;
  return note+quickInfo+'<details class="record-economy"><summary>实际收益与费用记录</summary>'+kv('基础股息',fmt(values.baseDividends))+kv('机遇奖励',fmt(values.bankBonuses))+kv('保留经营收益',fmt(values.retainedIncome))+kv('股票清算',fmt(values.stockLiquidation))+kv('银行租金补足',fmt(values.bankRentSupplement))+kv('建房节省',fmt(values.buildSavings||0))+kv('机票节省',fmt(values.flightSavings||0))+kv('远航开支（支出）',fmt(values.travelExpenses||0))+'</details>';
}

function openReplay() {
  if (!lastRecord || !lastRecord.events || !lastRecord.events.length) { toast('暂无回放数据'); return; }
  replayIndex = 0;
  replayTimer = null;
  renderReplay();
}
function renderReplay() {
  const evs = lastRecord.events;
  const e = evs[replayIndex];
  const t = (e && e.text ? e.text : '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  $('modalBody').innerHTML = '<div class="replay-head">事件回放 · 第 ' + (replayIndex + 1) + ' / ' + evs.length + ' 条</div>'
    + '<div class="replay-box">' + t + '</div>'
    + recordEconomySummary(lastRecord)
    + '<div class="btnrow"><button class="secondary" onclick="replayPrev()">上一条</button>'
    + '<button class="secondary" onclick="replayPlay()">' + (replayTimer ? '暂停' : '自动播放') + '</button>'
    + '<button class="secondary" onclick="replayNext()">下一条</button>'
    + '<button class="primary" onclick="replayClose()">关闭</button></div>';
  openModal('回放对局');
}
function replayPrev() {
  if (replayIndex > 0) { replayIndex--; renderReplay(); }
}
function replayNext() {
  if (replayIndex < lastRecord.events.length - 1) { replayIndex++; renderReplay(); }
}
function replayPlay() {
  if (replayTimer) {
    clearInterval(replayTimer);
    replayTimer = null;
    renderReplay();
    return;
  }
  replayTimer = setInterval(() => {
    if (replayIndex >= lastRecord.events.length - 1) {
      clearInterval(replayTimer);
      replayTimer = null;
      renderReplay();
      return;
    }
    replayIndex++;
    renderReplay();
  }, 1200);
}
function replayClose() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
  closeModal();
  renderGameOver();
}


// ---------- 规则速查 ----------
function rulesContext(state) {
  return {modern:!state||state.ruleVersion===2,expensesEnabled:state?!!state.travelExpense?.enabled:document.body.dataset.economyRevision==='travel-expense-v1'};
}
function openContextRules(){
  if(modalReadContext?.kind==='experience')return openRulesTopic('property','management');
  if(modalReadContext?.kind==='missions')return openRulesTopic('property','tasks');
  const title=$('modalTitle').textContent;
  if(!$('propertySupportModal').classList.contains('hidden'))return openRulesTopic('property','support');
  if(!$('managementModal').classList.contains('hidden'))return openRulesTopic('property','management');
  if(!$('stockModal').classList.contains('hidden'))return openRulesTopic('stocks');
  if(!$('modal').classList.contains('hidden')){
    if(/股票转让/.test(title))return openRulesTopic('stocks');
    if(/自救|城市出售/.test(title))return openRulesTopic('connection');
    if(/机场|飞行/.test(title)||modalReadContext?.kind==='square'&&game.board.find(sq=>sq.id===modalReadContext.squareId)?.type==='airport')return openRulesTopic('airport');
    if(/建房|地产|置业/.test(title))return openRulesTopic('property');
    if(/银行|资产|拍卖|出售|交易|募集/.test(title))return openRulesTopic('bank');
  }
  if(game?.phase==='self_rescue')return openRulesTopic('connection');
  if(['opportunity_choose','route_choose'].includes(game?.phase))return openRulesTopic('opportunities');
  openRulesTopic('turn');
}
function openRulesTopic(topic,anchor){
  buildRules();showOverlay('rulesModal');
  const body=$('rulesBody');
  for(const btn of body.querySelectorAll('[data-guide-topic]')){
    btn.onclick=()=>{if(typeof V3Experience!=='undefined'){hideOverlay('rulesModal');V3Experience.showTip(btn.dataset.guideTopic,{force:true,expanded:true,dedupeKey:'manual|'+btn.dataset.guideTopic});}};
  }
  const resetBtn=$('btnGuideReset');
  if(resetBtn)resetBtn.onclick=()=>{if(typeof V3Experience!=='undefined'){V3Experience.resetTips();toast('已重置教学提示进度');openRulesTopic('turn','onboarding');}};
  const section=$('rules-topic-'+topic);if(section){section.open=true;const target=anchor?$('rules-anchor-'+anchor)||section:section;target.scrollIntoView({block:'start'});target.tabIndex=-1;target.focus({preventScroll:true});}
}
function organizeRules() {
  const root=$('rulesBody'),context=rulesContext(game);
  const topics=[['turn','回合与起点'],['property','地产经营'],['bank','银行与交易'],['airport','机场飞行'],['stocks','股票'],['opportunities','资讯与经营机遇'],['connection','自救与联机'],['faq','常见疑问']];
  const content=Object.fromEntries(topics.map(([id,title])=>{const section=document.createElement('details');section.className='rules-topic';section.id='rules-topic-'+id;section.open=id==='turn';const heading=document.createElement('summary');heading.textContent=title;section.append(heading);return [id,section];}));
  let group='turn';
  for(const node of [...root.children]){
    const text=node.textContent;
    if(node.tagName==='P'){
      group=/地产与收租|建房与拆房/.test(text)?'property':/抵押与赎回|城市交易/.test(text)?'bank':/^机场/.test(text)?'airport':/^股票/.test(text)?'stocks':/^环球资讯|^经营机遇/.test(text)?'opportunities':/^自救与破产|^事件记录/.test(text)?'connection':'turn';
      if(/^环球资讯/.test(text))node.id='rules-anchor-news';
      if(/^经营机遇/.test(text))node.id='rules-anchor-routes';
    }else if(node.tagName==='H4')group=text.includes('城市')?'property':'turn';
    content[group].append(node);
  }
  const add=(id,html)=>{const body=document.createElement('div');body.innerHTML=html;if(/<b>置业扶持/.test(html))body.id='rules-anchor-support';if(/<b>(回合经营|每回合主动经营|主动经营)：/.test(html))body.id='rules-anchor-management';content[id].append(body);};
  add('turn','<p>个人回合是一次轮到本人行动；个人圈是本人实际完成起点结算到下一次起点结算；完整轮是该轮参与的存活玩家各完成个人回合，监狱和极地跳过也算。股票、拍卖和自救等待不提前推进完整轮。首圈购置限制要求所有存活玩家完成一次环球行程。</p>');
  const isS15Rule=game?.rules?.profileId==='speed_s15';
  const compareHtml=typeof V3Experience!=='undefined'?V3Experience.modeComparisonHTML(game?.rules?.profileId||null):'';
  const modeRuleHtml=isS15Rule
    ?'<p><b>当前对局 · 极速试玩 15 分钟（S15）：</b>从正式开局起计时15分钟，到时立即封盘。租金按0/3/8/12分钟分档100%/110%/130%/150%（替代地区租金新闻），单层建房45%、远程125/150/175/200%（冷却1圈），股票租金实分30%、银行追加15%、普通回购95%、清算50%。个人决策窗口：掷骰前12秒、购地/机场/建房10秒、拍卖8秒、自救无独立时限。提前出现最后存活者则提前结束。</p>'
    :'<p><b>三种 V3 模式对照（以及旧版兼容）：</b>经典 G 无整局时限（银行股息池 30%→25%→15%→10%）；快速 QB 30 分钟封盘（固定银行池 10%、租金实分 20%、普通回购 90%）；极速试玩 S15（白名单试验房）15 分钟封盘（固定银行池 15%、租金实分 30%、普通回购 95%、租金 0/3/8/12 分 100/110/130/150%）。股息池比例按整城 10 股分摊，不等同单股回款。自救期间无独立自动清算时限，限时局总时钟继续。</p>';
  add('turn',modeRuleHtml+compareHtml+'<p>快速封盘取消未成交的订单、购买、建设、拍卖和转让，不再执行未完成的掷骰或选择；已成交的操作保留。按原规则结清分红，按现金、地产、机场、股票及待结算收益，减抵押本金和累计利息后的净资产排名。相同净资产并列，破产玩家按实际出局顺序排在存活者之后。资产估值不是可支付现金。</p>');
  if(typeof V3Experience!=='undefined')add('turn',V3Experience.renderGuideSectionHTML(lastRoomState));
  add('bank','<p>购买城市或机场缺现金时可进入募资，按股数卖股、抵押或拆房凑足后手动确认购买；取消城市购买会拍卖，取消机场购买结束回合，已成交卖股的现金保留。筹资不重置倒计时。抵押利息按原座位轮转计算，和资讯完整轮次独立。</p>');
  if(game?.propertySupportRevision==='property-support-v2')add('property','<p><b>置业扶持 · 预算选购：</b>默认隐藏机制。购地解锁后，从未拥有城市者连续6个有效正常掷骰回合没有可负担机会，在下一次本人正常掷骰前私有弹窗提醒。整局一次，可用自己的现金原价选择一座或多座银行城市，总价不超过20,000，仍受现金及本圈剩余四城额度限制。允许混合组合，成功统一购买后剩余预算不结转。纽约与上海默认排除，只有其他城市全部当前有主后才开放未售纽约/上海。取消或缺条件保留资格，不新增倒计时，不耗主动经营次数；普通购地、拍卖或受让取得城市后资格永久结束。</p>');
  else if(game?.propertySupportRevision==='property-support-v1')add('property','<p><b>置业扶持：</b>购地解锁后，从未拥有城市者连续6个正常掷骰回合没有可负担购地机会，下次掷骰前可从最多3座低价银行城市中原价购买1座，整局一次。拒绝可负担机会归零；监狱掷骰、跳过和飞行不计。取消或缺现金、库存、圈额度保留资格；曾通过购买、拍卖或受让得到城市后永久失去资格。仍计入每圈4城额度，与主动经营次数独立。</p>');
  if(TurnExperienceView.enabled(game))add('property','<p><b>回合体验：</b>正常待掷骰最多经营一项，也可直接掷骰；直接掷骰会在同一次成功操作中放弃本回合未用机会。关闭查看保留机会，放弃经营只影响本回合。经营只在安全时点自动提醒一次；股票仍独立，不消耗经营机会。最近经营与分红仅列真实已提交的结果，不是全部现金流水；订单返本金、利润和资讯奖分列，竞争名义附加不是个人净利润，股票含估值变化不是已实现利润。</p>');
  if(game?.activeManagementRevision==='active-management-v3')add('property','<p><b>回合经营：</b>正常回合有可执行项目才自动显示经营选择。第一圈、无标的或全部不可执行时不自动弹窗，可直接掷骰。有项目时先经营一项或点击放弃经营再掷骰；关闭查看仅收起窗口，底栏可继续。放弃不扣钱，本回合不能再经营。超时默认放弃并掷骰，不自动投资。普通90秒/快速45秒与掷骰共享。促销、买股、建设费用与12项强化沿用当前显示的真实报价。</p>');
  if(game?.businessMissionRevision)add('property','<section id="rules-anchor-tasks"><h4>自愿经营任务</h4><p>每圈最多接受一个，进行中或持券时不能再接；两次经过起点内完成。建设实践只计接受后的普通落点建房；航线探索只计接受后的实际付费航班，完成后现金须至少6000。奖励券两圈内自动用于对应费用，建房券10%、机票券20%、各最高1000，遵守费用总优惠上限和远程建设150%底价；实际优惠为零不消耗券，失败不完成任务。放弃不退回本圈机会，出局或封盘清除任务和券。</p></section>');
  if(ManagementEconomyView.enabled(game)){
    const rr=v3Rates(),bankText=rr.bankPct===null?'分档30%/25%/15%/10%':(rr.bankPct+'%');
    add('property',"<p><b>回合经营：</b>正常掷骰前可执行订单、远程建设或商业竞争中的一项；允许放弃，关闭查看保留机会。无项目不自动弹；仍与掷骰共用原时限。</p><p><b>经营订单：</b>自有非抵押城市或自有机场，每本人圈一单、同时一单。预付基础价格10%，最低1000、最高2000；基础净利等于预付。下次本人回合领25%利润，再下次返全部本金和余利。实际每笔订单资讯奖励10%最高150，未领不补，最高含资讯净利2200。抵押、产权变更、出局或封盘取消未付本金与尾款；已收不追回。</p><p><b>远程建设：</b>目标一至四级支付标准建房费"+rr.remotePct.join('%/')+"%，优惠后最低"+rr.floorPct+"%；成功后再过本人起点"+rr.cooldownLaps+"次，不能连续同城。正常落地建设不清冷却或同城限制。</p><p><b>商业竞争：</b>同洲至少两名基本合格者才开放。每四完整轮一期，本报名轮末开标；每人每期/本人圈各一次，只投一个地区一座自有非抵押城市，暗价100–3000、步长100。提交耗回合经营机会，现金不冻结，不能改价/撤回；开标时再验现金与产权。最高有效价胜，同价优先非最近赢家，仍多人随机；空期保留赢家历史，一份有效报名也可中标。</p><p>优势下一轮起有效四完整轮、最多两笔真实他人租金，按标准基租附加15%、每笔最多3000，与资讯相加再算原减免和股息；全期名义上限6000不等于本人净收入。0/1/2次净额按当前快照顺序计算，不保证到访。产权变更、抵押、出局到期终止不退款；未开标封盘不扣，已付费用和未赚收益不补，优势不增加估值。股票继续独立按租金"+rr.rentalPct+"%与银行"+bankText+"分红。</p>");
  }
  if(!StockInvestmentView.enabled(game)&&game?.activeManagementRevision==='active-management-v4')add('property','<p><b>回合经营：</b>每个正常回合最多一项，可主动放弃，超时默认放弃并掷骰；无项目不自动弹窗，关闭查看保留选择，普通90秒/快速45秒与掷骰共享。三路线先选类型，再选目标确认。</p><p><b>远程建设：</b>每次升一级，按目标房级收标准建房费150%/200%/300%/350%，优惠合计最多30个百分点，实付最低150%；零优惠不耗次数。成功后需本人经过起点3次，且不能连续建设同一城；等待、普通建房、换机遇、城市买卖均不重置。仅有一城时首次之后可继续普通落点建设。</p><p><b>经营订单：</b>自有非抵押城市或自有机场，每个人圈最多一单、同时一单；预付基础价格10%最高1000，后续两次本人回合开始各收12%最高1500。产权变化、城市抵押、出局或封盘取消未付收入，不退预付款，未付收入不计资产。</p><p><b>主动买股：</b>一城1–4股免手续费，无新增圈购股额度，仍守全城20股与城主4股。只对本圈主动买入且仍持有股份的正常起点基础股息另奖30%，本圈最高1500；本人下一次起点结算完后过期。卖出或转让优先消减奖励股份，受让者不继承，清算/转让派息/封盘不发该奖；与稳健股息各按基础现金股息独立计算，不保证本金和收益。</p>');
  if(game?.activeManagementRevision==='active-management-v2')add('property','<p><b>每回合主动经营：</b>正常掷骰前，有合法可负担项目必须完成一项；全部不可执行则放行。先选促销/买股/建设，再选城市确认。普通90秒、快速45秒与掷骰共享；超时按最低支出经营并掷骰。促销费地价3%最高600，当前及后续3完整轮内，完成他人付租另奖地价10%最高1500、最多3次，同时一个活动；无客流无奖励，抵押/转让/出局/封盘取消且不退费。主动买股1–2股、1%手续费，无圈额度，守市场20股/城主4股。远程建设标准建房费115%，优惠合计最多减30个百分点，最高4级。取消及返回不耗次数，失败以服务端新报价为准。</p>');
  if(game?.activeManagementRevision==='active-management-v1')add('property','<p><b>主动经营：</b>正常掷骰前可成功执行促销、主动买股或远程建设中的1项，取消、失败不耗次数，掷骰可直接跳过。促销费为地价4%最高800；当前及下一完整轮内，每次实际完成他人正额租金获得银行奖励地价8%最高1200，最多2次，每圈启动一次、同时一个活动。欠租偿清才奖；抵押、产权变化、出局、到期或封盘结束活动，不退款，奖金不进入分红池。主动买股一次一城1–2股，整笔手续费1%，每圈最多4股、同城2股，原起点窗口额度独立。远程建设支付标准建房费145%，所有优惠最多减10个百分点；H1每圈一次提供10个百分点优惠。原落点建设费用保持。</p>');
  add('property','<p><b>建房募集资金：</b>本人落到自有城市、仍可建房但现金不足时，可抵押其他城市或选择股数出售持股。现金与剩余缺口按实际状态更新，资金足够后返回手动确认建房。普通银行只展示持股，不提供任意卖股；募资不刷新原决定时限。</p>');
  add('stocks','<p><b>股票窗口时限：</b>普通与快速模式均为60秒；查看、调整草稿和转让编辑返回不补时。快速模式转让接收决定最多20秒，返回股票继续沿原窗口剩余预算；个人决定不超过整局剩余时间。</p>');
  add('connection',(game?.disconnectRevision==='disconnect-v1'?'<p>非当前决策者离线时在线玩家继续；轮到离线玩家最多等20秒且不超过原期限，随后保守托管：放弃经营并掷骰，放弃购买、建房、募资、飞行、股票和拍卖，拒绝转让；冻结不付费，监狱掷骰。持续离线后续普通决定直接默认；认证重连结束托管，同一决定反复断线不补时。同步机遇只替离线者选当前最左项，在线者仍保留60秒；已提交不重选。离线自救无限等待本人重连，全真人离线暂停个人决定和AI。</p>':'<p>任一存活玩家掉线会暂停对局和决定时钟；使用原身份重连恢复实际状态和剩余时间，不能刷新额度。新决定给完整时限，同一决定的无效操作和只读查询不延时。经营机遇共享60秒，超时选当时最左项；交易确认超时拒绝，股票超时结束窗口，飞行超时不飞，购买/建设超时放弃。</p><p>已经扣过的债务不重复扣款。自救补足现金后继续原流程，仍不足可继续处理资产或放弃；没有可变现资产时也等待本人主动放弃，不能因自救等待超时而破产。终局先结算待分红，再按实际总资产记录排名。</p>')+(game?.disconnectRevision==='disconnect-v1'?'<p>自救无独立时限，由本人凑够资金继续或主动放弃破产；已经扣过的债务不重复扣款。只读查看、重复请求和重连不刷新额度或原决定期限。</p>':''));
  add('connection','<p><b>电脑陪玩：</b>房主开局前可添加或移除电脑玩家，一个真人也能开始，房间合计最多4人。电脑使用标准经营策略，遵守相同费用和额度，只读取公开信息及本人的私人信息，约1秒后自动决策；股票改版新局支持按收益与现金储备评估议价，并可在非本人回合回复；旧局沿原交易行为。最后一个真人离线后电脑停止行动，重连后恢复；快速模式总时限继续。</p>');
  if(quickGame()){const qMins=game?.rules?.durationMs?Math.round(game.rules.durationMs/60000):30;add('connection','<p><b>本局'+(qMins===15?'极速试玩':'快速模式')+'：</b>个人决定是否暂停按本局离线版本处理，整局'+qMins+'分钟时钟继续。全员离线也不延长总时限；重连查看已冻结结果。上面的总资产排名说明适用于普通模式，本局按扣除抵押债务后的净资产排名。</p>');}
  if(context.modern){
    const catalog=game?.opportunityCatalog||Object.fromEntries((window.RULES_CATALOG?.opportunities||[]).map(o=>[o.id,o]));
    add('opportunities','<h4>十二项经营机遇</h4>'+Object.values(catalog).map(o=>'<article class="rules-opportunity"><h4>'+escapeHTML(o.name)+'</h4><p>'+escapeHTML(game?.routeRevision==='opportunity-routes-v1'?opportunityDescription(o.id):o.description)+'</p></article>').join(''));
    add('stocks','<p>股票是分红权，不是城市产权。每个新起点窗口重新获得买入额度；同一窗口转让、重连或卖出不刷新累计买入。本人城市最多持有4股；他人城市不受个人4股限制，但全城共20股。报价变化先更新显示，再重新确认；连接未确认时获取原操作结果，不能重复下单。</p>');
  }else{
    content.stocks.querySelectorAll('p').forEach(p=>p.remove());
    add('stocks','<p>本局使用历史股票规则：每城20股、本人城市最多4股，每批买入至多3城6股、单城2股，抵押城市不可交易；股价及股息按本局原规则执行，不使用现代经营分红池或累计窗口协议。未确认订单不自动补发，请先核对实际持股和现金。</p>');
    content.opportunities.replaceChildren(content.opportunities.firstChild);
    add('opportunities','<p>本局为历史玩法，不启用现代资讯与经营机遇。</p>');
  }
  add('faq','<h4>为什么飞到自家机场仍扣钱？</h4><p>免费取决于出发机场。例：落在他人唯一的开罗机场先付3000，再飞到自家希思罗机场，无优惠机票5000，目的地不再收通行费。回合结束远航开支另列。</p><h4>下一圈股票额度如何恢复？</h4><p>再次实际经过起点后形成新窗口，已买累计为0；现金、城市资格和20股供给仍须满足。同窗口重连或卖出不会补额度。</p><h4>本人城市4股和窗口2股有什么区别？</h4><p>4股是本人作为城主的持有上限；2股是本窗口该城累计买入上限。其他玩家城市可以持有超过4股。</p><h4>每股分红是多少？</h4><p>现代规则中城市收入10000，20%即2000进入分红池；20股每股100，持2股基础分红200。实际按累计池除20向下取整，机遇额外奖励另算，未售股份和零头归城主；基础分红在城主经过起点等实际派息时到账。旧局使用其原规则。</p><h4>免费机票为什么还有回合结束开支？</h4><p>机票与远航开支是两项费用。启用该修订的新局第81–120完整轮每回合1500，第121轮起3000；免费飞行仍适用，旧局不收费。</p>');
  if(StockInvestmentView.enabled(game)){content.stocks.replaceChildren();add('stocks','<h4>股票投资 · 每城10股</h4><p>城主最多2股，外部股东每城最多4股，无默认持股减租。每次实际确认租金后，租金20%及银行追加40%按10股即时分配，未发行银行份额不支付，租金未分配余额归城主。H4只奖励租金股息，H6为独立已选机遇。</p><p>本人正常掷骰前累计买2股1城；起点窗口累计4股3城、每城2股。买卖不占主动经营机会，卖出、关闭和重连不恢复额度。参考价＝标准地产建设资产×12%×实际经营系数×抵押系数。</p><p>银行即时回收按当前价与每份来源上限较小值的90%，清算50%。按取得先后出售，玩家高价倒手不能抬高来源上限，低价受让会降低上限；0元受赠可分红但银行回收0。净资产按真实银行回收额计，参考价单列。股票涨价可协商卖给其他玩家，但不保证成交或本金。</p><p>每人每个人回合可发出一次1–4股单城收购或出售报价，卖方付总价2%手续费。双方确认才成交，不预留现金或份额；最多20秒且不延长原决定，掷骰、结束原窗口、任一方离线或报价产权变化即取消。关闭查看不取消，回复不阻塞其他玩家。</p>');add('property',(ManagementEconomyView.enabled(game)?'<p>本局主动经营为经营订单、远程建设和商业竞争；股票使用独立市场，不消耗经营机会，原主动买股30%奖励不适用。</p>':'<p>本局主动经营保留经营订单与远程施工，股票移到独立市场，不消耗经营机会；原主动买股30%奖励在本局不适用。</p>'));}
  if(StockInvestmentView.enabled(game)){for(const h of [...content.faq.querySelectorAll('h4')])if(/股票|本人城市4股|每股分红/.test(h.textContent)){h.nextElementSibling?.remove();h.remove();}add('faq','<h4>股价上涨为什么银行回收没涨？</h4><p>银行按当前价与每份来源上限的较小值90%回收。建房及玩家高价倒手不能提高旧股份的银行上限；想兑现上涨溢价，需要和其他玩家协商成交。买入股票后立即出售有约10%价差，持股主要通过实际股息回报。</p>');}
  const nav=document.createElement('nav');nav.className='rules-nav';nav.setAttribute('aria-label','规则主题');
  for(const [id,title]of topics){const a=document.createElement('a');a.href='#rules-topic-'+id;a.textContent=title;a.onclick=e=>{e.preventDefault();content[id].open=true;content[id].scrollIntoView({block:'start'});content[id].firstChild.focus();};nav.append(a);}
  root.replaceChildren(nav,...topics.map(([id])=>content[id]));
}
function buildRules() {
  const expensesEnabled=rulesContext(game).expensesEnabled;
  const expenseRules=expensesEnabled
    ? '<p><b>远航开支：</b>第1–80完整轮不收费，第81–120完整轮每个存活玩家回合结束支付1500，第121完整轮起支付3000；下一档提前2完整轮预告。监狱/极地跳过也计一次，回合内操作与自救不重复收取。现金不足沿用资产自救，凑足后结束原回合。</p>'
    : '<p><b>远航开支：</b>当前适用原经济规则，无新增回合开支。</p>';
  const groups = [
    { title: '奖励（15 张）', items: [
      '环球市长奖 +8000',
      '世博中奖 +6000、最佳城市投资奖 +6000',
      '投资分红 +4000、遗产继承 +4000、慈善拍卖收益 +4000、房产升值 +4000',
      '街头艺演 +2000、彩票小奖 +2000、亲友红包 +2000、退税返还 +2000',
      '捡到钱包 +2000、兼职导游 +2000、广告代言 +2000、发现宝藏 +2000',
    ]},
    { title: '罚款（15 张，上限 8000）', items: [
      '税务稽查 -8000',
      '古迹修缮 -6000、违规施工 -6000',
      '超速罚款 -4000、噪音扰民 -4000、违章改建 -4000、拖欠物业费 -4000',
      '停车费 -2000、乱扔垃圾 -2000、违规摆摊 -2000、宠物随地便溺 -2000',
      '破坏公共设施 -2000、逾期交通罚单 -2000、违规鸣笛 -2000、遗失证照补办 -2000',
    ]},
    { title: '位移（9 张）', items: ['前进 3 格 ×3、后退 3 格 ×3、移动到起点 ×3（照常结算落点）'] },
    { title: '入狱（1 张）', items: ['直接进入最近的上一个监狱'] },
  ];
  $('rulesBody').innerHTML = expenseRules
    + '<p><b>目标：</b>初始资金 150000；购买地产、建设城市、投资股票，坚持到最后获胜。货币为纯数字、无面额。</p>'
    + '<p><b>回合：</b>掷单个骰子（1–10，洗牌袋机制：1–10 各一张洗乱入袋，每 10 次掷骰各点数恰好出现一次、顺序随机，避免连出重复点数）。落点按格触发事件；主行动 90 秒、子流程 60 秒，超时自动执行默认动作。</p>'
    + '<p><b>起点结算：</b>跨过/停在起点按顺序：① 获得 10000 并计算名下城市股息 ② 开放一次股票交易窗口 ③ 若为跨过则继续结算落点事件。</p>'
    + '<p><b>地产与收租：</b>20 城分五大洲（非洲/大洋洲/欧洲/美洲/亚洲）。租金 = 地价 ×（30% + 30%×房屋等级）：0 级 30%、每级 +30%、4 级 150%；地价 ≥15000 的城市满级租金再 +10%（165%）。经过无主城可购买（支付地价）或放弃（进入拍卖）。第一轮（每个玩家从起点出发后回到起点一次）结束前不能购买房产与机场；每圈（起点到起点）限购 4 座城市（机场不限；购买、拍卖与直接出售所得均计入）。购买/获得城市后需再次到达该城市才能建房；经过自有城可建/拆 1 级；抵押中的城市不收租。</p>'
    + '<p><b>建房与拆房：</b>标准建房费用为地价 × '+v3Rates().buildStandardPct+'%（经典 G / 快速 QB 为 60%，极速试玩 S15 为 45%），最高 4 级。建设优惠、标准化施工与连锁经营按原费用计算、依次截取，总减免最多 30%。拆房返还最后一级实际建房费用的 60%，转手后仍沿用原实付成本。地产估值与抵押额度按标准价值计算。</p>'
    + '<p><b>抵押与赎回：</b>抵押金 = 城市总价值 × 50%，抵押城市数量不限，同一城市不可重复抵押；每轮 5% 利息；抵押可随时进行（竞拍中除外）。本人正常回合掷骰前，可在银行、资产总览或城市详情偿还本金与累计利息，赎回任意自有抵押城市，无需落到该城市；恢复收租、保留产权及房屋，建设仍遵守原规则。现金不足或处理其他决定时不能赎回，查看及赎回不重置倒计时。破产时未赎回的抵押城市归银行。</p>'
    + '<p><b>城市交易：</b>直接出售——成交价 = 城市总价值，整城售予一名玩家，卖家得 80%、银行提成 20%。拍卖——起拍价 = 总价值 × 75%，每次加价至少 1000，参与玩家掷骰定顺序、轮流加价，最高出价者可随时结束拍卖按当前价成交；其余全放弃时最高出价者获得城市及全部房产；拍卖与直接出售所得均计入每圈 4 座上限，已达上限的玩家不能出价/购买；破产拍卖所得归银行、流拍归银行；自愿出售仅在起点执行（资金不足自救除外）；多城同时拍卖按棋盘格号从小到大。</p>'
    + '<p><b>机场：</b>15000购买，不计入城市圈限购，首圈结束前不可购买。从自己的机场出发，通行费与机票均为0；落到他人机场先付3000×该城主拥有机场数，再选择按最短距离×500及实际优惠付机票。免费条件取决于出发机场，飞往自己的目的机场也不免票。飞抵不再收目的机场通行费、不购买无主机场、不触发起点；飞行或不飞后按原规则结束回合，后期远航开支另计。</p>'
    + '<p><b>极地与监狱：</b>极地（南极 14 / 北极 34）冰冻 1 回合，付 5000 解除或跳过。监狱：21 号最多 3 回合——第 1–3 回合可付 15000 或掷出 1/10 提前出狱，一直放弃则关满 3 回合、第 4 回合自动释放（80 轮前免费，80 轮后缴 30% 出狱费 4500）；11/32 号关押 1 回合——下一回合直接跳过、再下一回合自动释放；关押期间仍可收租、参与拍卖。</p>'
    + '<p><b>机会卡：</b>40 张：奖励 15、罚款 15（四档 1:2:4:8、罚款上限 8000）、位移 9、入狱 1；抽取后放回并重新洗牌（避免同一张连续出现）；位移卡照常结算落点；入狱卡送入最近的上一个监狱；移动到起点同样触发 +10000/股息/股票窗口。</p>'
    + '<p><b>股票交易：</b>每城 20 股，城主最多持有 4 股。初始经营报价为地价的 20%；有主城市可交易，抵押城市股票仍可买卖。每个起点交易窗口累计最多买入 3 城、6 股、单城 2 股；卖出或转让返回不会刷新额度。同一订单同城只能买或卖，卖出其他城市的资金可用于买入。买股金额支付银行。协商转让每回合一笔、最多 3 城、每城 1 股，现金由接收方支付给发起方。</p>'
    + '<p><b>股息与报价：</b>城市实际租金收入的 20% 留作待分红，其余给城主。城主经过起点、产权成功转移前及终局时派息；每股为待分红总额除以 20 向下取整，无主股份与零头归经营者，无租金收入就没有基础股息。股价 = 经营报价 + 每股待分红，派息后自然扣除待分红部分。经营报价按建设、抵押与最近 3 个完整轮次的租金变化，每轮涨跌不超过上一报价的 10%，范围为初始的 50%–200%。普通持股不减租；经营机遇带来的优惠由银行补足，不减少城市入账。</p>'
    + '<p><b>股票清算与资产：</b>产权正常转移保留存活玩家股份，新城主超出四股的部分按派息后报价卖出。城市归银行时先派基础股息，再按经营报价的 50% 清算存活玩家股份；重新经营从初始报价与 20 股开始。派息、清算与重新经营使该城市旧订单失效，需看新报价重新确认。股票含待分红价值，经营者待结算收益另计入总资产，到账前不可花费。</p>'
    + (game?.worldRevision==='world-news-v2'?'<p><b>环球资讯：</b>首次环球行程完成后发布，每条持续3完整轮，最后一轮预告。地区租金增减30%、每笔最多6000；建设25%、最多3000，原总优惠上限与远程150%底价仍有效；机票40%，合计最多60%；订单扶持实际收款另奖10%、每次最高150，无收款不奖励。</p>':'<p><b>环球资讯：</b>全员完成首次环球行程后，在完整轮次边界发布。每条持续 3 轮，最后一轮预告下一条。地区旺季/淡季使对应大洲城市租金增加/减少 15%，每次最多 3000；建设优惠每人每轮首笔成功建房减原费用 15%，最多 2000；航空促销付费机票减 30%；市场平稳无额外费用变化。地区按城市所属大洲识别，房产颜色仅影响连锁经营。监狱与冰冻跳过也计入完整轮次，拍卖、自救和股票窗口完成前不推进资讯。</p>')
    + '<p><b>经营机遇：</b>开局、首条资讯发布及资讯运行 6 轮后，各进行一次全员三选一。共享 60 秒，到时默认选当前最左项；全局每人只可换一组选项，换组不延时，提交后锁定。所有人完成后一起公开并生效。个人每圈额度仅在本人实际起点结算刷新，重连和完整轮次不刷新；永久机场奖励与换组次数不刷新。租金先算资讯，再算股东礼遇，再算风险准备金；机票资讯与飞行常客按原费相加，总减免最多 '+(['active-management-v2','active-management-v3','active-management-v4'].includes(game?.activeManagementRevision)?60:50)+'%。</p>'
    + '<p><b>自救与破产：</b>资金不足时可反复抵押/出售/拍卖/拆房/卖出股票凑钱，资金补足后继续原流程，只有主动放弃自救才破产；破产时发放 15000 救济金，分给资产未达最高的存活玩家（资产最高者不发放）；认输按破产处理（资产归银行、不进入拍卖、不发放救济金）。</p>'
    + '<p><b>事件记录：</b>全局日志，所有玩家的事件可见（保留 500 条、显示 30 条）。</p>'
    + '<h4>城市地皮价格（20 城）</h4>'
    + '<div class="rules-group"><ul>'
    + '<li>黄·非洲：内罗毕（肯尼亚）3600 / 卡萨布兰卡（摩洛哥）4800 / 开罗（埃及）6000 / 开普敦（南非）7200</li>'
    + '<li>紫：奥克兰（新西兰）8400 / 阿姆斯特丹（荷兰）10000 / 悉尼（澳大利亚）10800 / 罗马（意大利）12000</li>'
    + '<li>绿·欧洲：莫斯科（俄罗斯）11000 / 巴黎（法国）13000 / 伦敦（英国）14000 / 柏林（德国）15000</li>'
    + '<li>蓝·美洲：墨西哥城（墨西哥）12000 / 里约热内卢（巴西）13000 / 多伦多（加拿大）14000 / 纽约（美国）19000</li>'
    + '<li>红·亚洲：新加坡（新加坡）14000 / 迪拜（阿联酋）15000 / 东京（日本）17000 / 上海（中国）20000</li>'
    + '</ul></div>'
    + '<h4>机会卡图鉴（40 张）</h4>'
    + groups.map((g) => '<div class="rules-group"><b>' + g.title + '</b><ul>' + g.items.map((i) => '<li>' + i + '</li>').join('') + '</ul></div>').join('');
  if(game?.routeRevision==='opportunity-routes-v1')$('rulesBody').innerHTML+='<p><b>经营机遇 · 调整路线：</b>'+(typeof V3Experience!=='undefined'?V3Experience.routeScheduleText(game):(game.gameMode==='normal'?'原三次初始同步机遇完成后，以本人真实起点结算为基准，每完成3圈获得一次后续机会。等待中的机会合并，不补领旧门槛。':'初始机遇按正式开局第0、5、10分钟依序进入；后续第15、22分钟各一份，等待安全交接。第28分钟取消未打开机会，第30分钟由快速核心封盘。'))+'在本人掷骰前处理，一回合最多一次。三选一，满三项须选旧项替换；可以主动跳过，后续不提供换组。'+'个人60秒'+'，到时保留原路线并消耗机会。新项只影响之后，本圈已用额度、机场领奖、应急资金领取和实际建房成本保留；初始共享60秒、超时选择最左项。应急资金本局仅领一次'+(['active-management-v2','active-management-v3','active-management-v4'].includes(game?.activeManagementRevision)?10000:6000)+'，初始全员结算、后续本人确认成功后到账。</p>';
  organizeRules();
}

setupLobby();
buildRules();



// ===== 规则符合性补充：股票卖出/转让、按城利息、详情条件、票据金额 =====
function redemptionQuote(cityId){
  const q=game?.self?.quotes?.redeem?.[cityId];if(q)return q.ok&&game.decision?.paused?{...q,ok:false,reason:'对局暂停，连接恢复后可赎回'}:q;
  const c=game?.cities[cityId],p=playerById(me.gameId);if(!c||!p)return {ok:false,reason:'赎回资料未提供'};
  const principal=mortgageValue(c),interest=c.mortgageInterest||0,total=principal+interest;
  const reason=c.ownerId!==p.id||!c.mortgaged?'只能赎回自己的抵押城市':!isMyTurn()||game.phase!=='waiting_roll'?'请在本人正常回合掷骰前赎回':p.cash<total?'现金不足以偿还本金和利息':'';
  return {ok:!reason,reason,principal,interest,total,cashAfter:p.cash-total};
}

function stockPreview(state, playerId, draft) {
  if(StockInvestmentView.enabled(state))return StockInvestmentView.preview(state,playerId,draft);
  const p=state.players.find(x=>x.id===playerId),w=state.self?.stockWindow;
  const used=w?.boughtByCity||{},usedTotal=w?.boughtTotal||0;
  const buys=Object.keys(draft).filter(id=>draft[id].buy>0);
  const selectedTotal=buys.reduce((n,id)=>n+draft[id].buy,0);
  const cities=new Set([...Object.keys(used).filter(id=>used[id]>0),...buys]);
  let cost=0,proceeds=0;
  for(const [id,d] of Object.entries(draft)){const price=state.stocks[id]?.price||0;cost+=(d.buy||0)*price;proceeds+=(d.sell||0)*price;}
  const rows={},errors=[];let quoteChanged=false;
  for(const [id,st] of Object.entries(state.stocks)){
    const c=state.cities[id],d=draft[id]||{buy:0,sell:0},held=p?.stocks[id]||0;
    const supply=20-Object.values(st.holders).reduce((n,v)=>n+v,0);
    const qualified=!!c.ownerId&&!(state.ruleVersion===2?st.clearing:c.mortgaged);
    const ownCap=c.ownerId===playerId?Math.max(0,4-held+(state.ruleVersion===2?0:d.sell)):20;
    const cityRoom=Math.max(0,2-(used[id]||0));
    const totalRoom=Math.max(0,6-usedTotal-selectedTotal+(d.buy||0));
    const otherCities=new Set([...Object.keys(used).filter(cid=>used[cid]>0),...buys.filter(cid=>cid!==id)]);
    const citySlots=otherCities.has(id)||otherCities.size<3;
    const cashRoom=Math.max(0,Math.floor(((p?.cash||0)+proceeds-cost+(d.buy||0)*st.price)/st.price));
    const maxBuy=qualified&&citySlots?Math.max(0,Math.min(cityRoom,totalRoom,supply,ownCap,cashRoom)):0;
    const reasons=[];
    if(!qualified)reasons.push(!c.ownerId?'城市尚未开始经营':'该城市正在清算或旧规则下已抵押');
    if(cityRoom<=d.buy)reasons.push('本窗口单城最多买2股');
    if(totalRoom<=d.buy)reasons.push('本窗口合计最多买6股');
    if(!citySlots)reasons.push('本窗口最多买3座城市');
    if(supply<=d.buy)reasons.push('全城20股供给不足');
    if(ownCap<=d.buy&&c.ownerId===playerId)reasons.push('本人城市最多持有4股');
    if(cashRoom<=d.buy)reasons.push('现金不足（可先选择卖出其他城市股票）');
    const changed=!!(d.buy||d.sell)&&!!d.basis&&(d.basis.price!==st.price||(state.ruleVersion===2&&(d.basis.quoteVersion!==st.quoteVersion||d.basis.listingEpoch!==st.listingEpoch)));
    quoteChanged ||= changed;
    if((d.buy||d.sell)&&(!qualified||d.buy>maxBuy||d.sell>held||!Number.isSafeInteger(d.buy)||!Number.isSafeInteger(d.sell)))errors.push(id+'：'+(reasons.join('；')||'订单数量或持股已变化'));
    rows[id]={held,supply,cityRoom,maxBuy,reasons,qualified,changed,canIncrementBuy:stockReady()&&!actionPending&&!stockContext?.pendingRequest&&stockContext?.status!=='awaiting_state'&&d.buy<maxBuy,canIncrementSell:stockReady()&&!actionPending&&!stockContext?.pendingRequest&&stockContext?.status!=='awaiting_state'&&qualified&&d.sell<held};
  }
  if(cities.size>3||usedTotal+selectedTotal>6)errors.push('超过本窗口累计买入额度');
  if(cost>(p?.cash||0)+proceeds)errors.push('现金不足');
  return {rows,cost,proceeds,netCash:(p?.cash||0)+proceeds-cost,errors,quoteChanged,usedTotal,usedCities:Object.keys(used).filter(id=>used[id]>0).length,selectedTotal,remaining:Math.max(0,6-usedTotal-selectedTotal),cityRemaining:Math.max(0,3-cities.size)};
}
// Reconcile display nodes in place: controls, expanded details and focus retain identity.
function patchDisplayNode(old,next) {
  if(old.nodeType!==next.nodeType||old.nodeName!==next.nodeName){old.replaceWith(next);return;}
  if(old.nodeType===3){if(old.nodeValue!==next.nodeValue)old.nodeValue=next.nodeValue;return;}
  if(old.nodeType!==1)return;
  for(const a of [...old.attributes])if(a.name!=='open'&&!next.hasAttribute(a.name))old.removeAttribute(a.name);
  for(const a of next.attributes)if(a.name!=='open'&&old.getAttribute(a.name)!==a.value)old.setAttribute(a.name,a.value);
  old.onclick=next.onclick;old.oninput=next.oninput;old.onchange=next.onchange;
  if(old.tagName==='INPUT'&&document.activeElement!==old)old.value=next.value;
  const key=n=>n.nodeType===1?n.tagName+'|'+n.className+'|'+(n.dataset.experienceKey||n.dataset.bankCity||n.dataset.redemptionCity||n.dataset.mortgageCity||'')+'|'+(n.dataset.kind||'')+'|'+(n.dataset.delta||'')+'|'+(n.dataset.quantity||''):n.nodeName;
  const available=[...old.childNodes];
  let index=0;
  for(const child of [...next.childNodes]){
    const i=available.findIndex(n=>key(n)===key(child)),match=i<0?null:available.splice(i,1)[0];
    if(match){patchDisplayNode(match,child);if(old.childNodes[index]!==match)old.insertBefore(match,old.childNodes[index]||null);}else old.insertBefore(child,old.childNodes[index]||null);
    index++;
  }
  for(const child of available)child.remove();
}
function stockDisplayKey(){return stockViewMode==='market'?JSON.stringify(['market',game?.gameId,me.gameId]):stockContext?.key??stockKey(game);}
function openStockMarket(){
  if(!game)return;
  stockViewMode=(StockInvestmentView.enabled(game)?!!game.self.stockInvestment.context:game.phase==='stock'&&isMyTurn())?'trade':'market';stockViewingGameId=game.gameId;
  renderStock();showOverlay('stockModal');
}
function renderStock() {
  if(!game)return;
  if(StockInvestmentView.enabled(game)){renderInvestmentMarket();return;}
  $('stockModal').classList.remove('stock-investment');$('btnStockTransfer').textContent='股票转让';$('btnStockSkip').textContent='放弃交易';
  const market=stockViewMode==='market'||!(game.phase==='stock'&&isMyTurn());
  const p=game.players.find(x=>x.id===me.gameId),preview=stockPreview(game,me.gameId,market?{}:stockDraft);
  const target=$('stockList'),list=document.createElement('div'),key=market?JSON.stringify(['market',game.gameId,me.gameId]):stockDisplayKey();
  $('stockModal').classList.toggle('stock-readonly',market);
  $('stockTitle').textContent=market?'股票市场 · 行情查看':'股票市场';$('stockTimer').classList.toggle('hidden',market);
  for(const id of ['btnStockConfirm','btnStockSkip','btnStockTransfer'])$(id).classList.toggle('hidden',market);
  $('btnStockClose').classList.toggle('hidden',!market);
  const same=stockRenderKey===key,scroll=target.scrollTop,visible=target.getClientRects().length>0,focused=document.activeElement;
  const anchor=visible?[...target.children].find(n=>n.getBoundingClientRect().bottom>target.getBoundingClientRect().top):null;
  const offset=anchor?anchor.getBoundingClientRect().top-target.getBoundingClientRect().top:0;
  for(const [id,st] of Object.entries(game.stocks)){
    const row=preview.rows[id],c=game.cities[id],d=market?{buy:0,sell:0}:stockDraft[id]||{buy:0,sell:0};
    const article=document.createElement('div');article.className='stock-item';article.dataset.stockCity=id;
    const owner=playerById(c.ownerId);
    const rule = ContextualRules.stockLimitSummary({isOwner:c.ownerId===me.gameId,held:row.held,cityRoom:row.cityRoom,available:Math.max(0,row.cityRoom-d.buy),reasons:row.reasons});
    article.innerHTML='<b>'+escapeHTML((c.country?c.country+'·':'')+id)+'</b><span class="mono">股价 '+fmt(st.price)+'</span><span>所有者：'+escapeHTML(owner?.name||'无主')+'</span><span>持有 '+row.held+' 股 · 市场剩余 '+row.supply+' / 20 股</span>'+(market?'':'<small class="stock-quota">本窗口单城累计剩余 '+row.cityRoom+' 股 · 草稿 '+d.buy+' 股 · 还可选 '+Math.max(0,row.cityRoom-d.buy)+' 股</small>');
    if(!market&&game.phase==='stock'&&isMyTurn()){
      const frozen=actionPending||!!stockContext?.pendingRequest||stockContext?.status==='awaiting_state'||!stockReady();
      article.innerHTML+='<div class="stepper"><div class="srow"><span class="lbl">买</span><button '+(frozen||!d.buy?'disabled':'')+' data-city="'+id+'" data-kind="buy" data-delta="-1">−</button><span data-quantity="buy">'+d.buy+'</span><button '+(!row.canIncrementBuy?'disabled':'')+' data-city="'+id+'" data-kind="buy" data-delta="1">+</button></div><div class="srow"><span class="lbl">卖</span><button '+(frozen||!d.sell?'disabled':'')+' data-city="'+id+'" data-kind="sell" data-delta="-1">−</button><span data-quantity="sell">'+d.sell+'</span><button '+(!row.canIncrementSell?'disabled':'')+' data-city="'+id+'" data-kind="sell" data-delta="1">+</button></div></div>';
    }
    const identity=document.createElement('small');identity.className='stock-identity';identity.textContent=rule.identityText+' · '+rule.holdingText;article.append(identity);
    const help=document.createElement('button');help.type='button';help.className='textbtn stock-help';help.textContent='持股与额度说明';help.onclick=()=>openRulesTopic('stocks');article.append(help);
    const reason=document.createElement('small');reason.className=market?'stock-market-status':'stock-reasons';reason.textContent=market?(st.clearing?'正在清算':!c.ownerId?'尚未上市 · 城市未经营':c.mortgaged?'已抵押 · 暂停产生租金':'正常经营 · 买卖需在本人起点交易窗口'):rule.reasonText;article.append(reason);
    const topic=market?null:ContextualRules.helpTopic(rule.reasonText);
    if(topic){const link=document.createElement('button');link.type='button';link.className='textbtn';link.textContent='查看限制说明';link.onclick=()=>openRulesTopic(topic);article.append(link);}
    if(game.ruleVersion===2){
      const note=document.createElement('small');note.className='stock-basis';note.textContent='经营报价 '+fmt(st.operatingPrice)+' + 待分红 '+fmt(Math.floor(st.dividendFund/20))+' / 股。'+(st.priceChange?.reason||'初始报价')+'。上次每股分红 '+fmt(st.lastDividendPerShare||0)+(c.mortgaged?' · 抵押中，股票仍可交易':'');article.append(note);
      const details=document.createElement('details'),summary=document.createElement('summary'),explain=document.createElement('p');summary.textContent='查看报价依据';explain.textContent='初始参考 '+fmt(Math.round(c.price*.2))+'；当前 '+c.houseLevel+' 级房；近三轮实际租金 '+(st.rentHistory||[]).map(fmt).join('、')+(st.priceChange?.target?'；经营目标 '+fmt(st.priceChange.target):'')+'。历史股息仅记录已发收益。';details.append(summary,explain);article.append(details);
    }
    if(!market&&row.changed){const change=document.createElement('p');change.className='stock-reasons';change.textContent='报价已变化：原 '+fmt(d.basis.price)+' → 当前 '+fmt(st.price)+(game.ruleVersion===2?'；报价版本 '+d.basis.quoteVersion+' → '+st.quoteVersion+'，经营批次 '+d.basis.listingEpoch+' → '+st.listingEpoch:'')+'。请更新报价后重新确认。';article.append(change);}
    list.append(article);
  }
  if(!same){target.replaceChildren(...list.children);target.scrollTop=0;stockRenderKey=key;}
  else {
    const old=new Map([...target.children].map(n=>[n.dataset.stockCity,n]));
    for(const n of [...list.children]){const prior=old.get(n.dataset.stockCity);if(prior){patchDisplayNode(prior,n);old.delete(n.dataset.stockCity);}else target.append(n);}
    for(const n of old.values())n.remove();
    target.scrollTop=scroll;
    if(anchor?.isConnected&&visible)target.scrollTop+=anchor.getBoundingClientRect().top-target.getBoundingClientRect().top-offset;
    if(target.contains(focused)&&focused.disabled)focused.closest('.stock-item')?.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
  }
  $('stockHint').textContent=market?'只读行情 · 当前现金 '+fmt(p?.cash||0)+'。可随时查看；买卖与转让仅在本人经过起点后的股票交易窗口进行。':'当前现金 '+fmt(p?.cash||0)+'；'+(game.self?.stockWindow?'本窗口已买 '+preview.usedTotal+'/6 股、'+preview.usedCities+'/3 城；草稿 '+preview.selectedTotal+' 股；剩余可选 '+preview.remaining+' 股、'+preview.cityRemaining+' 城。':'本次订单最多6股、3城、单城2股；仅经过起点时交易。');
  const heldStocks=Object.values(game.stocks),held=st=>st.holders[me.gameId]||0;
  $('stockSummary').textContent=market?'已经营 '+Object.values(game.cities).filter(c=>c.ownerId).length+' / '+heldStocks.length+' 城 · 我的持股 '+heldStocks.reduce((n,st)=>n+held(st),0)+' 股 · 当前持股价值 '+fmt(heldStocks.reduce((n,st)=>n+held(st)*st.price,0)):'本次买入 '+fmt(preview.cost)+' · 卖出收入 '+fmt(preview.proceeds)+' · 净现金变化 '+fmt(preview.proceeds-preview.cost)+' · 交易后现金 '+fmt(preview.netCash)+(stockContext?.error?'。'+stockContext.error:'')+(preview.errors.length?'。'+preview.errors.join('；'):'');
  const uncertain=stockContext?.status==='unconfirmed',endFailed=stockContext?.status==='end_failed';
  $('btnStockConfirm').textContent=uncertain?'重试获取结果':endFailed?'结束窗口':preview.quoteChanged?'更新报价':'确认交易';
  $('btnStockConfirm').disabled=!stockReady()||actionPending||stockContext?.status==='awaiting_state'||(uncertain&&game.ruleVersion!==2)||(!uncertain&&!endFailed&&!preview.quoteChanged&&(!Object.values(stockDraft).some(d=>d.buy||d.sell)||preview.errors.length>0));
  $('btnStockSkip').disabled=!stockReady()||actionPending||!!stockContext?.pendingRequest||stockContext?.status==='awaiting_state';
  $('btnStockTransfer').disabled=!stockReady()||actionPending||!!stockContext?.pendingRequest||stockContext?.status==='awaiting_state';
}
function adjStock(cityId,kind,delta) {
  if(!stockReady()||actionPending||stockContext.pendingRequest||stockContext.status==='awaiting_state')return;
  const current=stockDraft[cityId]||{buy:0,sell:0};
  const d={...current};
  if(kind==='buy')d.buy=Math.max(0,d.buy+delta);else d.sell=Math.max(0,d.sell+delta);
  if(game.ruleVersion===2&&delta>0){if(kind==='buy')d.sell=0;else d.buy=0;}
  const next={...stockDraft,[cityId]:d},preview=stockPreview(game,me.gameId,next);
  if(delta>0&&preview.errors.length){toast(preview.errors[0]);return;}
  if(!d.basis){const st=game.stocks[cityId];d.basis={price:st.price,quoteVersion:st.quoteVersion,listingEpoch:st.listingEpoch};}
  if(StockInvestmentView.enabled(game))d.basis.exit=StockInvestmentView.exit(game,cityId,d.sell||0);
  stockDraft=next;stockContext.error='';renderStock();
}
function finishStockWindow() {
  if(StockInvestmentView.enabled(game)&&game.self.stockInvestment.context?.kind==='turn'){hideOverlay('stockModal');return;}
  if(!stockReady()||actionPending||stockContext.pendingRequest)return;
  const context=captureStockContext();stockContext.status='ending';
  sendAction({type:'stock_done'},res=>{
    if(!res.ok){stockContext.status=res.unconfirmed?'unconfirmed':'end_failed';stockContext.error=(stockContext.error.startsWith('交易已成交')?'交易已成交，':'')+'窗口结束'+(res.unconfirmed?'未确认':'失败')+'，请核对当前状态。';}
    else {hideOverlay('stockModal');stockDraft={};}
  },{context});
}
function finishStockAfterReceipt() {
  const receipt=stockContext?.receipt;
  if(!receipt||!stockReady()||actionPending)return;
  if(game.ruleVersion===2&&game.revision<receipt.revision)return;
  stockDraft={};stockContext.receipt=null;stockContext.error='交易已成交。';if(StockInvestmentView.enabled(game)){stockContext.status='editing';renderStock();}else finishStockWindow();
}
function submitStock() {
  if(!stockReady()||actionPending||stockContext.status==='awaiting_state')return;
  if(stockContext.status==='unconfirmed'){stockContext.pendingRequest?.retrieve();return;}
  if(stockContext.status==='end_failed'){finishStockWindow();return;}
  const preview=stockPreview(game,me.gameId,stockDraft);
  if(preview.quoteChanged){refreshStockDraftQuotes();return;}
  if(preview.errors.length){stockContext.error=preview.errors.join('；');renderStock();return;}
  const orders=[];
  for(const [cityId,d]of Object.entries(stockDraft))for(const side of ['buy','sell'])if(d[side]>0)orders.push({cityId,side,shares:d[side],...(game.ruleVersion===2?{quoteVersion:d.basis.quoteVersion,listingEpoch:d.basis.listingEpoch}:{})});
  if(!orders.length){toast('请先选择交易');return;}
  const context=captureStockContext();stockContext.error='';
  sendAction({type:'stock_trade',orders},res=>{
    if(!res.ok){stockContext.error=res.error||'交易失败，请查看当前状态';stockContext.status=res.unconfirmed?'unconfirmed':'editing';return;}
    stockContext.status='awaiting_state';stockContext.receipt=res;stockContext.error='成交已确认，正在同步状态。';finishStockAfterReceipt();
  },{context});
}
function renderTransferPanel() {
  if (!stockReady() || stockContext?.pendingRequest || actionPending) return;
  const meP = game.players.find((p) => p.id === me.gameId);
  if (!meP || !game || game.phase !== 'stock' || !isMyTurn()) { toast('仅经过起点（股票窗口）时可发起转让'); return; }
  const body = $('modalBody');
  const opts = game.players.filter((p) => p.alive && p.id !== me.gameId).map((p) => '<option value="' + p.id + '">' + escapeHTML(p.name) + '</option>').join('');
  let rows = '';
  let any = false;
  for (const cityId of Object.keys(meP.stocks || {})) {
    const held = meP.stocks[cityId] || 0;
    if (held <= 0) continue;
    any = true;
    const c = game.cities[cityId];
    const n = transferDraft[cityId] || 0;
    rows += '<div class="trow"><span class="nm">' + (c && c.country ? c.country + '·' : '') + cityId + '（持有 ' + held + ' 股）</span>'
      + '<div class="stepper"><button data-city="' + cityId + '" data-delta="-1">−</button><span>' + n + '</span><button data-city="' + cityId + '" data-delta="1">+</button></div></div>';
  }
  if (!any) rows = '<p class="hint">你暂无持有股票可转让（可先经过起点买入）</p>';
  body.innerHTML = '<div class="card-tag">STOCK TRANSFER</div>'
    + '<label>转让给</label><select id="transferTarget" class="mono">' + opts + '</select>'
    + '<div id="transferList">' + rows + '</div>'
    + '<p class="hint">接收者若是该城市城主，接收后本城持股不能超过4股；仍须符合原总持股上限。未提交直接返回不会产生交易。</p>'
    + '<label>附带现金</label><input id="transferCash" type="number" min="0" value="0" class="mono" />'
    + '<div class="btnrow"><button class="primary" onclick="submitTransfer()">发起转让</button>'
    + '<button class="secondary" onclick="returnFromTransfer()">返回</button></div>';
  openModal('股票转让');
  const listEl = $('transferList');
  if (listEl) listEl.onclick = (e) => {
    const b = e.target.closest('button[data-city]');
    if (b) adjTransfer(b.dataset.city, parseInt(b.dataset.delta, 10));
  };
}
function clickTransferEntry() {
  if(StockInvestmentView.enabled(game)){openInvestmentOffers();return;}
  if (!game || game.phase !== 'stock' || !isMyTurn()) { toast('仅经过起点（股票窗口）时可发起转让'); return; }
  openTransferPanel('assets');
}
function openTransferPanel(origin) {
  if (!stockReady() || stockContext?.pendingRequest || actionPending) return;
  transferReturn = { origin, context: captureStockContext() };
  hideOverlay('stockModal');
  renderTransferPanel();
}
function returnFromTransfer() {
  const destination = transferReturn;
  transferReturn = null;
  if (!destination || !isCurrentStockContext(destination.context) || !stockReady()) {
    if ($('modalTitle').textContent === '股票转让') closeModal();
    toast('当前股票窗口已变更，请按最新回合操作。');
    return;
  }
  if (destination.origin === 'stock') {
    closeModal();
    renderStock();
    showOverlay('stockModal');
  } else openAssetOverview();
}
function resumeStockView() {
  if (!stockReady()) return;
  stockViewMode='trade';
  closeModal();
  renderStock();
  showOverlay('stockModal');
}
function adjTransfer(cityId, delta) {
  const next = Math.max(0, (transferDraft[cityId] || 0) + delta);
  if (next > 1) { toast('每座城市最多转让 1 股'); return; }
  const after = Object.assign({}, transferDraft);
  if (next > 0) after[cityId] = next; else delete after[cityId];
  if (Object.keys(after).length > 3) { toast('每笔最多 3 座城市'); return; }
  transferDraft[cityId] = next;
  renderTransferPanel();
}
function submitTransfer() {
  if (!stockReady() || stockContext?.pendingRequest || actionPending) return;
  const targetId = $('transferTarget').value;
  if (!targetId) { toast('请选择转让对象'); return; }
  const items = Object.entries(transferDraft).filter(([, n]) => n > 0).map(([cityId, n]) => ({ cityId, shares: n }));
  if (!items.length) { toast('请选择要转让的股票'); return; }
  const cash = Math.max(0, parseInt($('transferCash').value || '0', 10) || 0);
  sendAction({ type: 'stock_transfer', targetId, items, cash }, (res) => {
    if (!res || !res.ok) {
      toast((res && res.error) || '转让发起失败');
      return;
    }
    Object.keys(transferDraft).forEach((key) => delete transferDraft[key]);
    closeModal();
    toast('已发起转让，等待对方确认');
  });
}
function handleTradeConfirm() {
  const meP = game.players.find((p) => p.id === me.gameId);
  const pend = game && game.pending;
  if (!meP || !pend || pend.type !== 'trade_confirm' || pend.targetId !== me.gameId) return;
  const from = playerById(pend.fromId);
  const items = (pend.items || []).map((it) => it.cityId + ' ×' + it.shares + ' 股').join('、');
  $('modalBody').innerHTML = '<div class="card-tag">TRANSFER</div>'
    + kv('转让方', from ? escapeHTML(from.name) : '—')
    + kv('股票', items)
    + kv('附带现金', fmt(pend.cash || 0), 'g')
    + '<div class="row"><button class="primary" onclick="emitAct({type:\'stock_transfer\',targetId:\'' + me.gameId + '\',accept:true})">接受</button>'
    + '<button class="secondary" onclick="emitAct({type:\'stock_transfer\',targetId:\'' + me.gameId + '\',accept:false})">拒绝</button></div>';
  openModal('股票转让确认');
}
function openBank(buildFundraising=false) {
  const meP = game.players.find((p) => p.id === me.gameId);
  if (!meP) return;
  const body = document.createElement('div'),target=$('modalBody'),scroll=target.scrollTop,focused=document.activeElement,hadFocus=target.contains(focused);body.id='modalBody';
  const forBuild=buildFundraising===true&&game.phase==='build_decide'&&isMyTurn();
  const kind=forBuild?'build':'bank',persistent=forBuild||(game.phase==='waiting_roll'&&isMyTurn());
  const same=persistent&&bankContext?.kind===kind&&bankContext?.gameId===game.gameId&&bankContext?.decisionId===game.decision?.decisionId;
  if(!same){bankDraft={};if(!forBuild||game.gameId!==bankRequest?.payload.gameId||game.decision?.decisionId!==bankRequest?.payload.decisionId)bankRequest=null;}
  bankContext=persistent?{gameId:game.gameId,decisionId:game.decision?.decisionId,kind}:null;
  const buildCost=forBuild?(game.self?.quotes.build[game.pending.cityId]?.finalAmount??Math.round(game.cities[game.pending.cityId].price*.6)):0;
  const un = meP.cities.filter((id) => !game.cities[id].mortgaged&&(!forBuild||id!==game.pending.cityId));
  const md = meP.cities.filter((id) => game.cities[id].mortgaged);
  const limit = un.reduce((s, id) => s + mortgageValue(game.cities[id]), 0);
  const debt = md.reduce((s, id) => s + mortgageValue(game.cities[id]) + (game.cities[id].mortgageInterest || 0), 0);
  const myTurn = isMyTurn();
  const canOps = myTurn && !['auction_bid', 'direct_sale_ask', 'trade_confirm'].includes(game.phase);
  body.innerHTML = '<div class="card-tag">BANK</div>'
    + kv('当前现金', fmt(meP.cash), 'g')
    + kv('可抵押额度', fmt(limit))
    + kv('当前负债', fmt(debt), 'r')
    + '<h4 class="bank-mortgage-heading">抵押城市</h4><p class="hint">自有未抵押城市 · 已抵押 '+md.length+' 座 · 无数量限制</p>';
  if(forBuild)body.insertAdjacentHTML('afterbegin','<p class="hint" id="buildGap">为 '+escapeHTML(game.pending.cityId)+' 建房筹资：还差 '+fmt(Math.max(0,buildCost-meP.cash))+'。可抵押其他城市或卖出持股；原建房决定与倒计时继续，待建房城市不参与本次抵押。</p>');
  if (un.length) {
    const wrap = document.createElement('div');
    wrap.className = 'bank-mortgage-list';
    for (const id of un) {
      const r = document.createElement('div');
      r.className = 'bank-mortgage-row';
      r.dataset.mortgageCity=id;
      const name=document.createElement('strong');name.className='bank-mortgage-name';name.textContent=(game.cities[id].country?game.cities[id].country+'·':'')+id;
      const amount=document.createElement('span');amount.className='bank-mortgage-amount';amount.textContent='可抵押 '+fmt(mortgageValue(game.cities[id]));r.append(name,amount);
      const risk=ManagementEconomyView.assetRisk(game,id,fmt);if(risk){const note=document.createElement('p');note.className='hint bank-mortgage-reason';note.textContent=risk;r.append(note);}
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'secondary';
      b.textContent = '抵押';
      b.disabled = !canOps;
      b.title = !canOps ? '当前阶段无法抵押（需本人行动且非竞拍/交易确认）' : '抵押金 = 总价值 × 50%，无数量限制';
      b.onclick = () => { sendAction({ type: 'mortgage', cityId: id }); };
      r.appendChild(b);
      if(b.disabled){const why=document.createElement('p');why.className='hint bank-mortgage-reason';why.textContent=b.title;r.append(why);}
      wrap.appendChild(r);
    }
    body.appendChild(wrap);
  } else body.insertAdjacentHTML('beforeend', '<p class="hint">没有可抵押的城市</p>');
  body.insertAdjacentHTML('beforeend','<h4>抵押城市与赎回</h4><p class="hint">本人正常回合掷骰前可赎回，无需落到城市；偿还本金及累计利息后恢复收租，建设仍遵守原规则。</p>');
  for(const id of md){const q=redemptionQuote(id),card=document.createElement('article');card.className='bank-stock-card';card.dataset.redemptionCity=id;
    const title=document.createElement('h5');title.textContent=id;card.append(title);card.insertAdjacentHTML('beforeend',kv('抵押本金',fmt(q.principal))+kv('累计利息',fmt(q.interest),'r')+kv('赎回合计',fmt(q.total))+kv('支付后现金',fmt(q.cashAfter)));
    const b=document.createElement('button');b.type='button';b.className='secondary';b.dataset.redeemCity=id;b.textContent='赎回 '+id;b.disabled=!q.ok;b.onclick=()=>sendAction({type:'redeem',cityId:id});card.append(b);
    if(!q.ok){const why=document.createElement('p');why.className='hint';why.textContent=q.reason;card.append(why);}body.append(card);
  }
  if(!md.length)body.insertAdjacentHTML('beforeend','<p class="hint">当前没有抵押城市。</p>');
  appendStockHoldings(body,meP,forBuild,buildCost);
  const footer=document.createElement('div');footer.className='row';const close=document.createElement('button');close.type='button';close.className='textbtn';close.textContent=forBuild?'返回建房':'关闭';close.onclick=forBuild?()=>{bankContext=null;renderPending();}:closeModal;footer.append(close);body.append(footer);
  if(bankRequest&&!actionPending){const retry=document.createElement('button');retry.textContent='查询原卖股结果';retry.onclick=bankRequest.retrieve;footer.prepend(retry);}
  const content=document.createElement('div');content.className='bank-content';content.append(...body.childNodes);body.append(content);
  if(same){patchDisplayNode(target,body);target.scrollTop=scroll;}else target.replaceChildren(...body.childNodes);
  if(same&&hadFocus&&(!focused.isConnected||focused.disabled))target.querySelector('input:not(:disabled),button:not(:disabled)')?.focus({preventScroll:true});
  openModal(forBuild?'建房募集资金':'银行交易');
}
function openCityDetail(cityId) {
  const c = game.cities[cityId];
  if (!c) return;
  const owner = playerById(c.ownerId);
  const mine = c.ownerId === me.gameId && isMyTurn();
  const body = $('modalBody');
  const meP = playerById(me.gameId);
  const sq = game.board.find((s) => s.cityId === cityId);
  const onCity = !!(meP && sq && meP.position === sq.id && game.phase === 'waiting_roll');
  const rq=game.self?.quotes.rent[cityId],bq=game.self?.quotes.build[cityId];
  const redeemQ=c.mortgaged?redemptionQuote(cityId):null;
  body.innerHTML = '<div class="card-tag">PROPERTY DETAIL</div>'
    + (c.houseLevel?'<div class="estate-view">'+buildingArt(c.houseLevel)+'<strong>'+escapeHTML(cityId)+' · '+c.houseLevel+' 级</strong></div>':'')
    + kv('地产名称', (c.country ? c.country + '·' : '') + cityId)
    + kv('地块编号',sq.id)+kv('房产色组',escapeHTML(c.group||'未提供'))
    + kv('地皮价格', fmt(c.price), 'g')
    + kv('持有者', owner ? escapeHTML(owner.name) : '无')
    + kv('房屋等级', (c.houseLevel || 0) + ' 级')
    + kv('标准租金', fmt(c.standardRent ?? rentFor(c)))
    + (rq?.ok ? kv('资讯调整后租金',fmt(rq.income))+(c.ownerId!==me.gameId?quoteExplanation(rq)+'<p class="hint">个人租金减免由银行补足，城市仍按资讯调整后的租金入账。</p>':'') : '')
    + kv('标准升级费用', fmt(Math.round(c.price * (v3Rates().buildStandardPct / 100))))
    + (bq?quoteExplanation(bq):'')
    + kv('抵押价值', fmt(mortgageValue(c)))
    + (c.mortgaged ? kv('累计利息', fmt(c.mortgageInterest || 0), 'r') : '')
    + (c.ownerId===me.gameId&&redeemQ?kv('赎回合计',fmt(redeemQ.total))+kv('支付后现金',fmt(redeemQ.cashAfter))+(redeemQ.ok?'':'<p class="hint">'+escapeHTML(redeemQ.reason)+'</p>'):'')
    + kv('状态', c.mortgaged ? '<span class="mg">已抵押</span>' : '正常')
    + '<div class="row">'
    + (mine && !c.mortgaged && (c.houseLevel || 0) < 4 && onCity && c.buildReady !== false ? '<button class="secondary" '+(bq&&!bq.ok?'disabled':'')+' onclick="emitAct({type:\'build_house\',cityId:\'' + cityId + '\'})">升级</button>' : '')
    + (mine && !c.mortgaged && (c.houseLevel || 0) > 0 && onCity ? '<button class="secondary" onclick="emitAct({type:\'demolish_house\',cityId:\'' + cityId + '\'})">拆房</button>' : '')
    + (mine && !c.mortgaged ? '<button class="secondary" onclick="emitAct({type:\'mortgage\',cityId:\'' + cityId + '\'})">抵押</button>' : '')
    + (c.ownerId===me.gameId&&redeemQ?'<button class="secondary" data-redeem-city="'+cityId+'" '+(redeemQ.ok?'':'disabled')+' onclick="emitAct({type:\'redeem\',cityId:\'' + cityId + '\'})">赎回</button>':'')
    + (mine && !c.mortgaged && meP && meP.position === 0 ? '<button class="risk" onclick="sellChoice(\'' + cityId + '\')">出售</button>' : '')
    + '<button class="textbtn" onclick="closeModal()">关闭</button></div>';
  appendStockOwnershipNotice(body,cityId);appendSquareOccupants(body,sq.id);openModal('地产详情',{kind:'city',cityId});
}
function appendSquareOccupants(body,squareId){const players=game.players.filter(p=>p.alive&&p.position===squareId),row=document.createElement('div');row.innerHTML=kv('当前同格玩家',escapeHTML(players.map(p=>p.name).join('、')||'无'));body.insertBefore(row.firstElementChild,body.querySelector(':scope>.row'));}
function openSquareDetail(squareId) {
  const sq = game && game.board.find((item) => item.id === squareId);
  if (!sq) return;
  if (sq.type === 'city') { openCityDetail(sq.cityId); return; }
  const labels = { start: '起点', airport: '机场', chance: '机会', rest: '休闲', jail: '监狱', pole: '极地' };
  const descriptions = {
    start: '经过或停在起点时按当前规则领取奖励与股息，并开放股票窗口。',
    chance: '落在此格时抽取机会卡，按实际卡面效果结算。',
    rest: '休闲地块不可购买；落点效果以当前对局状态为准。',
    jail: '落在此格时按对应监狱规则处理，具体选项以当次对局提示为准。',
    pole: '落在此格时按极地冰冻规则处理，具体选项以当次对局提示为准。',
    airport: '机场可按当前对局阶段购买或使用，具体操作以落点提示为准。'
  };
  const body = $('modalBody');
  body.innerHTML = '<div class="card-tag">BOARD SQUARE</div>';
  const addRow = (label, value) => {
    const row = document.createElement('div');
    row.className = 'kv';
    const key = document.createElement('span');
    key.textContent = label;
    const val = document.createElement('b');
    val.textContent = value;
    row.append(key, val);
    body.appendChild(row);
  };
  addRow('地块编号', String(sq.id));
  addRow('地块名称', sqLabel(sq));
  addRow('地块类别', labels[sq.type] || '特殊地块');
  if (sq.type === 'airport') {
    const airport = game.airports[sq.airportId];
    const owner = airport && playerById(airport.ownerId);
    addRow('持有者', owner ? owner.name : '无');
    addRow('购买价格', fmt(15000));
    if (owner) addRow('当前机场费', fmt(3000 * owner.airports.length));
  }
  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = descriptions[sq.type] || '落点效果以当前对局状态为准。';
  body.appendChild(note);
  const actions = document.createElement('div');
  actions.className = 'row';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'primary';
  close.textContent = '关闭';
  close.onclick = closeModal;
  actions.appendChild(close);
  body.appendChild(actions);
  appendSquareOccupants(body,squareId);openModal('地块详情',{kind:'square',squareId});
}
function openReceipt(ev) {
  const body = $('modalBody');
  const m = /抽到机会卡「(.+?)」([（(]([+-]?\d+)[）)])?/.exec(ev.text || '');
  const name = m ? m[1] : '机会卡';
  const amt = m && m[3] ? parseInt(m[3], 10) : null;
  body.innerHTML = '<div class="receipt">'
    + '<div class="rt">Opportunity</div>'
    + '<div class="rn">' + escapeHTML(name) + '</div>'
    + (amt !== null ? '<div class="ra' + (amt < 0 ? ' neg' : '') + '">' + (amt >= 0 ? '+' : '') + fmt(amt) + '</div>' : '')
    + '<div class="rd">卡面效果已结算，详见右侧事件记录。</div>'
    + '<span class="stamp">机会 · 资本</span></div>'
    + '<div class="row"><button class="primary" onclick="afterReceipt()">确认</button></div>';
  openModal('机会卡');
}
const btnTransfer = document.getElementById('btnTransfer');
if (btnTransfer) btnTransfer.onclick = submitTransfer;
socket.on('gameState', (state) => { if (state && state.phase === 'trade_confirm') handleTradeConfirm(); });

// Modern stocks share the same authoritative amounts across every surface.
function appendStockOwnershipNotice(body,id){const q=game.self?.stockOwnershipPreviews?.[id];if(!q)return;const p=document.createElement('p');p.className='hint stock-ownership-notice';p.textContent='取得该城市后，超出城主2股上限的'+q.shares+'股将由银行回收，当前合计到账'+fmt(q.bankProceeds)+'；产权取得前报价变化时以最新预览为准。';body.insertBefore(p,body.querySelector(':scope>.row'));}
function renderInvestmentMarket(){
 const data=game.self.stockInvestment,trade=stockReady()&&stockViewMode!=='market',preview=stockPreview(game,me.gameId,trade?stockDraft:{}),target=$('stockList'),key=stockDisplayKey(),same=stockRenderKey===key,scroll=target.scrollTop,next=document.createElement('div');
 const rr=v3Rates();
 const bankPoolLabel=rr.bankPct===null?'分档池':(rr.bankPct+'%');
 $('stockModal').classList.toggle('stock-readonly',!trade);$('stockModal').classList.add('stock-investment');$('stockTitle').textContent=trade?'股票市场 · '+(data.context.kind==='go'?'起点交易':'掷骰前交易'):'股票市场 · 行情查看';$('stockTimer').classList.toggle('hidden',!trade);
 for(const id of ['btnStockConfirm','btnStockSkip'])$(id).classList.toggle('hidden',!trade);$('btnStockClose').classList.toggle('hidden',trade);$('btnStockTransfer').classList.remove('hidden');$('btnStockTransfer').textContent='玩家议价 / 收件';$('btnStockTransfer').disabled=actionPending;
 for(const [id,st]of Object.entries(game.stocks)){
  const c=game.cities[id],row=preview.rows[id],d=trade?stockDraft[id]||{buy:0,sell:0}:{buy:0,sell:0},f=StockInvestmentView.facts(game,id),card=document.createElement('article');card.className='stock-item investment-card';card.dataset.stockCity=id;
  const zeroGift=f.held>0&&f.exit===0;
  const exitText=zeroGift?'￥0（赠股/零退出，不显示收益率）':fmt(f.exit);
  card.innerHTML='<b>'+escapeHTML((c.country?c.country+'·':'')+id)+'</b><span>参考价 '+fmt(st.price)+' / 股 · 房级 '+c.houseLevel+'</span><span>本人 '+row.held+'股 · 市场剩余 '+row.supply+'/10股 · '+(c.ownerId===me.gameId?'城主上限2股':'外部股东上限4股')+'</span><span>普通回购 '+rr.exitPct+'%：'+exitText+' · 持仓成本 '+fmt(f.paidCost)+' · 清算按 '+rr.clearPct+'%</span><span>上次每股：租金实分 '+fmt(st.lastDividend?.rentalPerShare||0)+' ＋ 银行追加 '+fmt(st.lastDividend?.bankPerShare||0)+'</span>';
  const detail=document.createElement('details'),summary=document.createElement('summary'),text=document.createElement('p');summary.textContent='经营与收益依据';text.textContent=(c.ownerId?'经营者 '+(playerById(c.ownerId)?.name||'未知'):'尚未上市')+'；近'+(st.rentHistoryV2?.length||0)+'个完整轮实际收租'+f.rentCount+'次、共'+fmt(f.rentAmount)+'。'+st.priceChange.reason+'。银行普通回购按参考价与来源上限较小值的'+rr.exitPct+'%，破产清算按'+rr.clearPct+'%，建房涨价不保证溢价退出。'+(c.mortgaged?'抵押中不产生租金股息。':'');const theory=game.self.quotes.rent[id]?.stockDividendFacts,extra=document.createElement('p');extra.textContent='玩家持股：'+(Object.entries(st.holders).filter(([,n])=>n>0).map(([pid,n])=>(playerById(pid)?.name||pid)+' '+n+'股').join('、')||'尚无股东')+'。当前资讯：'+(game.world.active?.name||'未生效')+'。'+(theory?'按当前规则计算，每股理论租金实分 '+fmt(theory.rentalPerShare)+' ＋ 银行追加 '+fmt(theory.bankPerShare)+'（池比例按10股分摊，不等同单股回款），实际以落地结算为准。':'城市未经营，无理论租金股息。');detail.append(summary,text,extra);if(TurnExperienceView.enabled(game)){const personal=document.createElement('p');personal.textContent='本人累计投入 '+fmt(f.buyCost)+'；租金分红 '+fmt(f.rental)+'；银行追加 '+fmt(f.bank)+'；机遇奖励 '+fmt(f.extra)+'；卖出净收入 '+fmt(f.sold)+'；累计现金净收支 '+fmt(f.cashNet)+'（含买卖本金）；含普通回购估值变化 '+fmt(f.cashNet+f.exit)+'（含未卖出估值）。';detail.append(personal);}card.append(detail);
  if(trade){const controls=document.createElement('div');controls.className='stepper';for(const kind of ['buy','sell']){const r=document.createElement('div');r.className='srow';const label=document.createElement('span');label.className='lbl';label.textContent=kind==='buy'?'买':'卖';r.append(label);for(const delta of [-1,1]){const b=document.createElement('button');b.type='button';b.textContent=delta<0?'−':'+';Object.assign(b.dataset,{city:id,kind,delta:String(delta)});b.setAttribute('aria-label',id+(kind==='buy'?'买入':'卖出')+(delta<0?'减少':'增加'));b.disabled=actionPending||!!stockContext.pendingRequest||(delta<0?!d[kind]:!row[kind==='buy'?'canIncrementBuy':'canIncrementSell']);r.append(b);if(delta===-1){const n=document.createElement('span');n.dataset.quantity=kind;n.textContent=d[kind];r.append(n);}}controls.append(r);}card.append(controls);const note=document.createElement('small');note.className='stock-reasons';note.textContent=(row.changed?'报价或回收额已改变，请更新报价。':'')+(d.sell?'所选卖出到账 '+fmt(StockInvestmentView.exit(game,id,d.sell))+'。':'')+row.reasons.join('；');card.append(note);}
  next.append(card);
 }
 if(!same){target.replaceChildren(...next.children);stockRenderKey=key;target.scrollTop=0;}else{const old=new Map([...target.children].map(n=>[n.dataset.stockCity,n]));for(const n of [...next.children]){const prev=old.get(n.dataset.stockCity);if(prev)patchDisplayNode(prev,n);else target.append(n);}target.scrollTop=scroll;}
 const q=data.quota;$('stockHint').textContent=trade?'累计已买 '+q.boughtTotal+'/'+q.totalLimit+'股，最多'+q.cityLimit+'城、单城'+q.perCityLimit+'股；买卖不占经营机会。关闭、卖出或重连不恢复额度。':'可随时查看；本人正常掷骰前或起点窗口可买卖。当前模式股息池：租金'+rr.rentalPct+'%＋银行'+bankPoolLabel+'（按10股分摊，仅已持股份额获得银行款）。';
 $('stockSummary').textContent=trade?'买入 '+fmt(preview.cost)+' · 普通回购 '+fmt(preview.proceeds)+' · 交易后现金 '+fmt(preview.netCash)+'。'+(stockContext.error||'')+preview.errors.join('；'):'持股银行可变现额 '+fmt(game.players.find(p=>p.id===me.gameId).assetSummary.stockValue)+'，用于净资产排名；市场参考价不等于回购价。';
 const uncertain=stockContext?.status==='unconfirmed';$('btnStockConfirm').textContent=uncertain?'重试获取结果':preview.quoteChanged?'更新报价':'确认交易';$('btnStockConfirm').disabled=!trade||actionPending||stockContext?.status==='awaiting_state'||(!uncertain&&!preview.quoteChanged&&(!Object.values(stockDraft).some(d=>d.buy||d.sell)||preview.errors.length>0));$('btnStockSkip').textContent=data.context?.kind==='go'?'结束起点窗口':'关闭查看';$('btnStockSkip').disabled=actionPending||!!stockContext?.pendingRequest;
}
function appendInvestmentHoldings(body){
 const rr=v3Rates();
 const immediateLossPct=Math.max(0,100-rr.exitPct);
 const section=document.createElement('section');section.className='bank-holdings';section.innerHTML='<h4>我的持股明细</h4>';let count=0;
 const historyEnabled=TurnExperienceView.enabled(game)&&body.classList.contains('experience-assets');
 if(historyEnabled){const tabs=document.createElement('div');tabs.className='row holdings-tabs';for(const [history,label]of [[false,'当前持仓'],[true,'已清仓记录']]){const b=document.createElement('button');b.type='button';b.className='secondary';b.dataset.experienceKey='holdings-'+history;b.setAttribute('aria-pressed',String(holdingsHistory===history));b.textContent=label;b.onclick=()=>{holdingsHistory=history;openAssetOverview(modalReadContext?.fromMarket);};tabs.append(b);}section.append(tabs);}
 for(const id of Object.keys(game.stocks)){const f=StockInvestmentView.facts(game,id),history=historyEnabled&&holdingsHistory;if(history?(f.held>0||!Object.keys(game.self.stockInvestment.cities[id].ledger).length):!f.held)continue;count++;const zeroGift=f.held>0&&f.exit===0;const exitText=zeroGift?'￥0（赠股/零退出，不显示收益率）':fmt(f.exit);const card=document.createElement('article');card.className='bank-stock-card';card.dataset.bankCity=id;card.innerHTML='<h5>'+escapeHTML(id)+' · '+f.held+'股</h5>'+kv('持仓成本支出',fmt(f.paidCost))+kv('普通回购（'+rr.exitPct+'%）/ 净资产估值',exitText)+kv('市场参考价值',fmt(f.marketValue))+kv('清算回购率',rr.clearPct+'%')+kv('实际租金分红',fmt(f.rental))+kv('银行追加补贴',fmt(f.bank))+kv('机遇奖励（H4等）',fmt(f.extra))+kv('系统买入 / 玩家买入支出',fmt(f.systemBuyCost)+' / '+fmt(f.playerBuyCost))+kv('银行回收 / 玩家出售净收入',fmt(f.bankSaleNet)+' / '+fmt(f.playerSaleNet))+kv('累计现金净收支',fmt(f.cashNet))+kv('含当前回购估值的累计盈亏',fmt(f.cashNet+f.exit));section.append(card);}
 if(!count)section.insertAdjacentHTML('beforeend','<p class="empty-note">'+(historyEnabled&&holdingsHistory?'暂无已清仓记录。卖出或清算后可在此查看。':'当前空仓：暂无持有股票。可在本人掷骰前或经过起点时打开「股票市场」查看已上市城市。')+'</p>');
 section.insertAdjacentHTML('beforeend','<details class="help-note"><summary>收益计算与交易费用</summary>'
   +'<p class="hint">累计现金净收支含买卖本金，不能单独视为已实现利润。累计盈亏含当前未卖出普通回购估值。</p>'
   +'<p class="hint">参考价随经营变化，普通回购受每份成本上限约束（当前 '+rr.exitPct+'%），清算为 '+rr.clearPct+'%。满额参考不变时买入即卖出约损失 '+immediateLossPct+'%。0元受赠可分红但退出价值为 ￥0，不显示虚假百分比。</p>'
   +'<p class="hint">协商出售由对方确认，卖方手续费2%。</p></details>');
 body.append(section);
}
function appendInvestmentLiquidation(body,p,targetCash){
 const heading=document.createElement('h4');heading.textContent='出售股票筹资 · 按实际银行回收额';body.append(heading);let count=0;
 for(const [id,st]of Object.entries(game.stocks)){const held=st.holders[p.id]||0;if(!held)continue;count++;const card=document.createElement('article');card.className='rescue-stock';card.dataset.rescueCity=id;const title=document.createElement('h5');title.textContent=id+' · 持有'+held+'股';const input=document.createElement('input');input.type='number';input.min=1;input.max=held;input.step=1;input.value=Math.min(held,Math.max(1,bankDraft[id]||1));input.setAttribute('aria-label',id+'卖出股数');const controls=document.createElement('div');controls.className='rescue-stock-controls';const label=document.createElement('label');label.textContent='卖出股数';label.append(input);controls.append(label);for(const delta of [-1,1]){const b=document.createElement('button');b.type='button';b.textContent=delta<0?'−':'+';b.setAttribute('aria-label',id+(delta<0?'减少':'增加')+'卖出股数');b.onclick=()=>{input.value=Math.min(held,Math.max(1,Number(input.value)+delta));input.dispatchEvent(new window.Event('input'));};controls.append(b);}const preview=document.createElement('p'),sell=document.createElement('button');sell.type='button';sell.className='secondary';sell.dataset.liquidationCity=id;sell.dataset.fundCity=id;const update=()=>{const n=Number(input.value),valid=Number.isSafeInteger(n)&&n>=1&&n<=held,amount=valid?StockInvestmentView.exit(game,id,n):0;bankDraft[id]=n;preview.textContent=valid?'到账 '+fmt(amount)+' · 仍差 '+fmt(Math.max(0,targetCash-p.cash-amount))+'；按取得先后顺序出售。':'请选择整数股数';sell.textContent='卖出所选股份';sell.disabled=!valid||amount<=0||actionPending||p.cash>=targetCash||!game.cities[id].ownerId||st.clearing;};input.oninput=update;sell.onclick=()=>sendAction({type:'rescue_sell_stock',cityId:id,shares:Number(input.value)});update();card.append(title,controls,preview,sell);body.append(card);}
 if(!count){const p=document.createElement('p');p.textContent='没有可卖出的股票。';body.append(p);}
}
function openInvestmentOffers(){
 if(!$('investmentOffers')){const overlay=document.createElement('div');overlay.id='investmentOffers';overlay.className='overlay hidden';overlay.innerHTML='<div class="modal wide" role="dialog" aria-modal="true" aria-labelledby="investmentOfferTitle"><div class="mh"><h3 id="investmentOfferTitle">玩家议价</h3><button id="offerHelp" class="textbtn">规则速查</button></div><div class="investment-offer-body"><p class="hint">每个人回合最多发起一次，最多20秒且不延长原决定。掷骰、结束原窗口或任一方离线将取消；关闭查看仍保留报价。卖方支付2%手续费。0元受赠股份可分红，但银行回收为0。</p><form id="offerEditor"><label>方向<select id="offerSide"><option value="buy">向玩家收购</option><option value="sell">向玩家出售</option></select></label><label>玩家<select id="offerTarget"></select></label><label>城市<select id="offerCity"></select></label><label>股数<input id="offerShares" type="number" min="1" max="4" value="1"></label><label>协商总价<input id="offerCash" type="number" min="0" step="1" value="1000"></label><p id="offerEditorPreview" class="hint"></p><button id="offerSend" class="primary" type="submit">发出报价</button></form><div id="offerInbox" aria-live="polite"></div></div><div class="mf"><button id="offerClose" class="secondary">关闭查看</button></div></div>';document.body.append(overlay);$('offerClose').onclick=()=>hideOverlay('investmentOffers');$('offerHelp').onclick=()=>openRulesTopic('stocks');$('offerEditor').onsubmit=e=>{e.preventDefault();const id=$('offerCity').value,st=game.stocks[id];sendAction({type:'stock_offer_create',side:$('offerSide').value,targetId:$('offerTarget').value,cityId:id,shares:Number($('offerShares').value),cash:Number($('offerCash').value),stockContext:game.self.stockInvestment.context,quoteVersion:st?.quoteVersion,listingEpoch:st?.listingEpoch},r=>{if(!r.ok)toast(r.error);renderInvestmentOffers();});};for(const id of ['offerCash','offerShares','offerSide'])$(id).oninput=()=>{const cash=Number($('offerCash').value);$('offerEditorPreview').textContent='卖方手续费 '+fmt(Math.round(cash*.02))+'；对方确认前不扣款、不预留股份。成交后银行回收额见下方报价预览。';};}
 $('offerTarget').replaceChildren(...game.players.filter(p=>p.id!==me.gameId&&p.alive&&p.connected!==false).map(p=>new window.Option(p.name,p.id)));$('offerCity').replaceChildren(...Object.keys(game.cities).filter(id=>game.cities[id].ownerId&&!game.stocks[id].clearing).map(id=>new window.Option(id,id)));renderInvestmentOffers();showOverlay('investmentOffers');
}
function renderInvestmentOffers(){
 const data=game.self.stockInvestment;$('offerSend').disabled=!data.context||data.invitationUsed||actionPending;$('offerEditor').classList.toggle('offer-unavailable',!data.context||data.invitationUsed);
 const body=document.createElement('div');for(const o of [...game.self.stockOffers].reverse()){const card=document.createElement('article');card.className='bank-stock-card';card.dataset.bankCity=o.offerId;const buyer=playerById(o.buyerId),seller=playerById(o.sellerId);card.innerHTML='<h4>'+escapeHTML(o.cityId)+' · '+o.shares+'股</h4><p>'+escapeHTML(seller?.name)+' → '+escapeHTML(buyer?.name)+' · 总价 '+fmt(o.cash)+' · 卖方手续费 '+fmt(o.fee)+'</p><p>接收后银行可变现 '+fmt(o.recipientExit)+'（受来源限制）</p><p>'+(o.status==='pending'?'有效至 '+new Date(o.expiresAt).toLocaleTimeString()+'，最多20秒':escapeHTML(o.reason||o.status))+'</p>';if(o.status==='pending')for(const accept of o.makerId===me.gameId?[null]:[false,true]){const b=document.createElement('button');b.type='button';b.className=accept?'primary':'secondary';b.textContent=accept===null?'取消报价':accept?'接受报价':'拒绝报价';b.disabled=actionPending;b.onclick=()=>sendAction({type:accept===null?'stock_offer_cancel':'stock_offer_reply',offerId:o.offerId,offerVersion:o.version,...(accept===null?{}:{accept})},r=>{if(!r.ok)toast(r.error);renderInvestmentOffers();});card.append(b);}body.append(card);}
 if(!body.children.length)body.innerHTML='<p>暂无收到或发出的报价。收到报价后，股票市场入口会显示数量。</p>';const target=$('offerInbox');if(target.firstElementChild)patchDisplayNode(target.firstElementChild,body);else target.append(body);
}
