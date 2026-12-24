'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {server}=require('../server');

test('audio starts on gesture, plays decoded files, respects mute and survives reload',async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch();
  try{
    const p=await browser.newPage({viewport:{width:568,height:320},hasTouch:true});
    p.setDefaultTimeout(6000);
    await p.addInitScript(()=>{
      window.played=[];
      const start=window.AudioBufferSourceNode.prototype.start;
      window.AudioBufferSourceNode.prototype.start=function(...args){
        window.played.push({duration:this.buffer.duration,loop:this.loop});
        return start.apply(this,args);
      };
    });
    await p.goto('http://127.0.0.1:'+server.address().port);
    assert.equal(await p.evaluate(()=>window.played.length),0);
    await p.click('#btnSound');
    await p.waitForFunction(()=>window.played.some(x=>x.loop&&x.duration>59));
    await p.screenshot({path:'tmp/sound-settings.png'});
    assert.ok(await p.locator('#soundPanel').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight));
    await p.uncheck('#musicOn');
    await p.evaluate(async()=>{
      for(const key of ['click','roll','step','income','cost','turn','end'])await window.TycoonSound.play(key);
    });
    const played=await p.evaluate(()=>window.played);
    assert.equal(new Set(played.filter(x=>!x.loop).map(x=>x.duration)).size,6);
    await p.click('#muteAll');
    const count=await p.evaluate(()=>window.played.length);
    await p.evaluate(()=>window.TycoonSound.play('roll'));
    assert.equal(await p.evaluate(()=>window.played.length),count);
    await p.reload();
    await p.click('#btnSound');
    assert.equal(await p.isChecked('#musicOn'),false);
    assert.equal(await p.isChecked('#effectsOn'),false);
    await p.check('#musicOn');
    await p.waitForFunction(()=>window.played.some(x=>x.loop));
    await p.click('#soundPanel .primary');
    assert.equal(await p.locator('#soundPanel').isVisible(),false);
  }finally{await browser.close();server.close();}
});
