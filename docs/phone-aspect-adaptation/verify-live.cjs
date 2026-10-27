'use strict';
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const base='https://global-tycoon-abx0.onrender.com',out=path.join(__dirname,'live-release.json');
(async()=>{
 const result={checkedAt:new Date().toISOString(),base,codeCommit:'9ed5d6f0cf29c25b0c1491dcf04f411dd031cda4',resources:[],errors:[],screens:[]};
 for(const file of ['index.html','client.js','style.css','phone-layout.js','sw.js']){
  const response=await fetch(base+'/'+(file==='index.html'?'':file)+'?release-check=phone-fit');assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer()),local=execFileSync('git',['show',result.codeCommit+':public/'+file]);
  const hash=data=>crypto.createHash('sha256').update(data).digest('hex');assert.equal(hash(bytes),hash(local),file+' source mismatch');result.resources.push({file,sha256:hash(bytes),matched:true});
 }
 const browser=await chromium.launch({headless:true}),context=await browser.newContext({viewport:{width:844,height:390},isMobile:true,hasTouch:true,reducedMotion:'reduce'}),p=await context.newPage();let created=false;
 p.setDefaultTimeout(15000);p.on('pageerror',e=>result.errors.push(e.message));p.on('dialog',d=>d.accept());
 try{
  await p.goto(base,{waitUntil:'networkidle',timeout:60000});await p.fill('#nickname','屏幕适配验收');await p.click('#btnCreate');await p.waitForSelector('#view-room:not(.hidden)');created=true;await p.click('#btnAddBot');await p.waitForFunction(()=>!document.getElementById('btnStart').disabled);await p.click('#btnStart');await p.waitForSelector('#choiceModal:not(.hidden)');await p.locator('#choiceCards button').first().click();await p.waitForSelector('#choiceModal',{state:'hidden'});
  for(const [width,height]of [[568,260],[844,390],[932,430],[1440,900]]){
   await p.setViewportSize({width,height});await p.waitForFunction(({width,height})=>Math.abs(window.innerWidth-width)<1&&Math.abs(window.innerHeight-height)<1,{width,height});await p.evaluate(()=>new Promise(r=>window.requestAnimationFrame(()=>window.requestAnimationFrame(r))));
   const sample=await p.evaluate(()=>{const wrap=document.getElementById('boardWrap'),bar=document.getElementById('actionBar').getBoundingClientRect();return {width:window.innerWidth,height:window.innerHeight,scale:window.visualViewport.scale,tiles:document.querySelectorAll('#board .sq').length,phone:document.body.classList.contains('compact-game'),mode:phoneLayout.mapMode,scrollX:wrap.scrollWidth-wrap.clientWidth,scrollY:wrap.scrollHeight-wrap.clientHeight,barBottom:bar.bottom};});assert.equal(sample.tiles,42);assert.ok(Math.abs(sample.scale-1)<.02);if(sample.phone){assert.equal(sample.mode,'overview');assert.equal(sample.scrollX,0);assert.equal(sample.scrollY,0);assert.ok(sample.barBottom<=height+1);}result.screens.push(sample);
  }
  await p.setViewportSize({width:844,height:390});await p.click('#btnRoll');await p.waitForFunction(()=>game.players[0].position>0);result.realRoll=true;
  for(const id of ['btnAssets','btnBank']){await p.click('#'+id);await p.waitForSelector('#modal:not(.hidden)');await p.getByRole('button',{name:'关闭',exact:true}).last().click();}result.assetAndBank=true;assert.deepEqual(result.errors,[]);
 }finally{
  if(created){result.temporaryRoomDisbanded=await p.evaluate(()=>new Promise(resolve=>socket.timeout(10000).emit('disbandRoom',{},(error,receipt)=>resolve(!error&&receipt?.ok===true))));assert.equal(result.temporaryRoomDisbanded,true);}
  await context.close();await browser.close();fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
 }
 console.log(JSON.stringify(result));
})().catch(error=>{console.error(error);process.exitCode=1;});
