import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const code=await readFile(new URL('../extension/player.js',import.meta.url),'utf8');
test('actor notice is rendered once and initialization is not a user seek',()=>{
  const messages=[],notices=[];let listener;
  const video={currentTime:12,paused:true,readyState:4,playbackRate:1};
  const document={querySelectorAll:()=>[video],querySelector:()=>null,addEventListener:()=>{},createElement:()=>({style:{},remove(){}}),documentElement:{append:node=>notices.push(node)}};
  const window={addEventListener:()=>{}};window.top=window;
  const chrome={runtime:{sendMessage:async message=>{messages.push(message);return{active:true};},onMessage:{addListener:fn=>listener=fn}}};
  vm.runInNewContext(code,{document,window,chrome,crypto:globalThis.crypto,HTMLVideoElement:class{},sessionStorage:{getItem:()=>null,setItem:()=>{}},setInterval:()=>{},setTimeout:()=>0,clearTimeout:()=>{}});
  const action={version:1,nick:'Alice <test>',type:'navigate',at:10};
  const message={type:'apply',room:'room',source:true,video:{player:null},action,now:20};listener(message);listener(message);
  assert.equal(notices.length,1);assert.equal(notices[0].textContent,'Alice <test> — выбрал видео');assert.equal(notices[0].style.position,'fixed');assert.equal(notices[0].style.left,'50%');
  assert.equal(messages.filter(message=>message.type==='playback').length,1);assert.equal(messages.find(message=>message.type==='playback').playback.event,'init');
});
