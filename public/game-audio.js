'use strict';

// Decode existing recordings only after a player gesture. Audio must never hold up a turn.
(() => {
  const byId = id => document.getElementById(id);
  const panel = byId('soundPanel');
  const key = 'tycoon.sound.v1';
  const preferences = {musicOn:true,effectsOn:true,musicLevel:24,effectsLevel:48};
  const tracks = {
    music:['voyage.mp3',1], click:['click_002.wav',.26], roll:['dice-throw-1.wav',.8],
    step:['chip-lay-1.wav',.18], income:['chips-stack-2.wav',.69],
    cost:['card-slide-4.wav',.56], turn:['glass_002.wav',.35], end:['confirmation_001.wav',.65]
  };
  let context, musicBus, effectsBus, music, request=0, lastStep=0;
  const buffers = new Map();
  const stagePlayed = new Set();
  const stats = { played: [], suppressed: [] };
  let persistent = true;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    for(const name of Object.keys(preferences)){
      const value=saved?.[name];
      if(typeof value===typeof preferences[name] && (typeof value==='boolean'||Number.isInteger(value)&&value>=0&&value<=100))preferences[name]=value;
    }
  } catch { persistent=false; }
  const active = group => preferences[group+'On'] && preferences[group+'Level']>0;
  function isMuted(){ return !active('music') && !active('effects'); }
  function updateControls(){
    for(const group of ['music','effects']){
      byId(group+'On').checked=preferences[group+'On'];
      byId(group+'Level').value=preferences[group+'Level'];
      byId(group+'Value').textContent=active(group)?preferences[group+'Level']+'%':'已关闭';
    }
    const muted=isMuted();
    byId('btnSound').classList.toggle('muted-all',muted);
    byId('muteAll').disabled=muted;
    byId('soundNote').textContent=persistent?'设置自动保存在本设备，切到后台时暂停。':'设置仅在本次打开期间有效。';
  }
  function load(name){
    if(!buffers.has(name)){
      const path='audio/'+tracks[name][0];
      const job=fetch(path).then(r=>{
        if(!r.ok)throw new Error('audio');
        return r.arrayBuffer();
      }).then(data=>context.decodeAudioData(data)).catch(()=>{
        buffers.delete(name);
        byId('soundNote').textContent='部分声音暂时无法加载，请稍后重新开启。';
        return null;
      });
      buffers.set(name,job);
    }
    return buffers.get(name);
  }
  async function startMusic(){
    if(music||!context||!active('music'))return;
    const id=++request;
    const buffer=await load('music');
    if(!buffer||id!==request||!active('music')||music)return;
    music=context.createBufferSource();
    music.buffer=buffer;
    music.loop=true;
    music.connect(musicBus);
    music.start();
  }
  function sync(){
    if(!context)return;
    musicBus.gain.setTargetAtTime(active('music')?preferences.musicLevel/100:0,context.currentTime,.04);
    effectsBus.gain.setTargetAtTime(active('effects')?preferences.effectsLevel/100:0,context.currentTime,.01);
    if(active('music'))startMusic();
    else if(music){music.stop();music=null;}
  }
  function unlock(){
    if(document.hidden||(!active('music')&&!active('effects')))return;
    try{
      if(!context){
        const AudioEngine=window.AudioContext||window.webkitAudioContext;
        context=new AudioEngine();
        musicBus=context.createGain();
        effectsBus=context.createGain();
        musicBus.gain.value=effectsBus.gain.value=0;
        musicBus.connect(context.destination);
        effectsBus.connect(context.destination);
        sync();
      }
      if(context.state!=='running')context.resume().catch(()=>{});
    }catch{byId('soundNote').textContent='当前浏览器无法启用声音。';}
  }
  async function play(name){
    if(document.hidden||!active('effects')||!tracks[name]){
      stats.suppressed.push({name,reason:!active('effects')?'muted':document.hidden?'hidden':'invalid'});
      return;
    }
    if(!context){
      stats.suppressed.push({name,reason:'locked'});
      return;
    }
    const now=window.performance.now();
    if(name==='step'){
      if(now-lastStep<170)return;
      lastStep=now;
    }
    stats.played.push({name,at:Date.now()});
    if(stats.played.length>100)stats.played.shift();
    const buffer=await load(name);
    if(!buffer||document.hidden||context.state!=='running'||!active('effects')||window.performance.now()-now>800)return;
    const source=context.createBufferSource(),gain=context.createGain();
    source.buffer=buffer;
    gain.gain.value=tracks[name][1];
    source.connect(gain);
    gain.connect(effectsBus);
    source.start();
  }
  function playStageEvent(gameId,eventKey,track='turn'){
    if(!gameId||!eventKey)return false;
    const key=gameId+'|'+eventKey;
    if(stagePlayed.has(key)){
      stats.suppressed.push({name:track,eventKey,reason:'duplicate'});
      return false;
    }
    stagePlayed.add(key);
    play(track);
    return true;
  }
  function update(previous,next,id){
    if(!id||!previous||previous.gameId!==next.gameId||previous.phase==='game_over')return;
    if(next.phase==='game_over'){playStageEvent(next.gameId,'game_over','end');return;}
    const cash=s=>s.players.find(p=>p.id===id)?.cash;
    const delta=cash(next)-cash(previous);
    if(Number.isSafeInteger(delta)&&delta)play(delta>0?'income':'cost');
    const myRoll=s=>s.phase==='waiting_roll'&&s.players[s.turnIndex]?.id===id;
    if(myRoll(next)&&!myRoll(previous)&&previous.players[previous.turnIndex]?.id!==id)play('turn');
  }
  function apply(){
    try{localStorage.setItem(key,JSON.stringify(preferences));}catch{persistent=false;}
    updateControls();
    unlock();
    sync();
  }
  for(const group of ['music','effects']){
    const on=byId(group+'On'),level=byId(group+'Level');
    on.onchange=()=>{
      preferences[on.id]=on.checked;
      if(on.checked&&!preferences[level.id])preferences[level.id]=group==='music'?24:48;
      apply();
      if(group==='effects')play('click');
    };
    level.oninput=()=>{
      preferences[level.id]=Number(level.value);
      preferences[on.id]=Number(level.value)>0;
      apply();
    };
    if(group==='effects')level.onchange=()=>play('income');
  }
  byId('muteAll').onclick=()=>{preferences.musicOn=preferences.effectsOn=false;apply();};
  byId('btnSound').onclick=()=>panel.showModal();
  document.addEventListener('pointerdown',unlock,true);
  document.addEventListener('keydown',unlock,true);
  document.addEventListener('click',event=>{
    unlock();
    if(event.target.closest('button:enabled:not(.sq):not(#btnRoll):not(#muteAll),summary'))play('click');
  },true);
  document.addEventListener('visibilitychange',()=>{
    if(!context)return;
    if(document.hidden)context.suspend().catch(()=>{});
    else unlock();
  });
  updateControls();
  window.TycoonSound={play,playStageEvent,update,isMuted,getStats:()=>({muted:isMuted(),played:stats.played.slice(),suppressed:stats.suppressed.slice(),stageKeys:[...stagePlayed]})};
})();
