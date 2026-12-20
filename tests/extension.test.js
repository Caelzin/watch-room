import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const code=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
const youtube='https://www.youtube.com/watch?v=old';
const boosty='https://boosty.to/test/posts/new';
const origin='https://watch.example.com';
const id='a'.repeat(32);
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(fresh=false){
  const client='b'.repeat(32),tab={id:1,url:youtube};
  let stored=fresh?undefined:{server:origin,client,nick:'Tester',rooms:[{id,name:'Friends',server:origin}],active:id,tab:1,attachedUrl:youtube,binding:'initial-binding'};
  let server={id,name:'Friends',version:1,video:{url:youtube,position:0,paused:true,rate:1,at:0,player:'0'},now:0,count:1,members:[]};
  let messageListener,updateListener,removeListener,replaceListener,poll;const nav=[],requests=[],badges=[],requestStates=[];
  const chrome={storage:{local:{get:async()=>({config:structuredClone(stored)}),set:async({config})=>{stored=structuredClone(config);}}},runtime:{onMessage:{addListener:fn=>messageListener=fn}},tabs:{get:async()=>({...tab}),update:async(id,{url})=>{tab.url=url;nav.push(url);updateListener(id,{url});},sendMessage:async()=>{},onUpdated:{addListener:fn=>updateListener=fn},onRemoved:{addListener:fn=>removeListener=fn},onReplaced:{addListener:fn=>replaceListener=fn}},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async v=>{badges.push(v);},setTitle:async()=>{}}};
  const fetch=async(path,options)=>{
    requests.push(path);requestStates.push({tab:stored?.tab,action:options.body?JSON.parse(options.body).action:null});let conflict=false;
    if(options.method==='POST'){
      const action=JSON.parse(options.body);
      if(action.action==='leave'){}else if(action.version!==server.version){conflict=true;}
      else if(action.action==='rename'){server={...server,version:server.version+1,name:action.name};}
      else server={...server,version:server.version+1,video:action.action==='navigate'?{url:action.url,paused:true,position:0,rate:1,at:0,player:null}:{...action,at:0}};
    }
    return{ok:!conflict,status:conflict?409:200,json:async()=>structuredClone(server)};
  };
  vm.runInNewContext(code,{chrome,fetch,URL,AbortSignal,crypto:globalThis.crypto,setInterval:fn=>{poll=fn;}});
  const send=(message,sender={})=>new Promise(resolve=>messageListener(message,sender,resolve));
  return{tab,nav,requests,badges,requestStates,send,server:()=>server,change:url=>{tab.url=url;updateListener(tab.id,{url});},remove:()=>removeListener(tab.id),replace:(added,removed)=>replaceListener(added,removed),poll:()=>poll()};
}
test('nickname required; full invite infers server and join/follow are distinct',async()=>{
  const f=fixture(true);let result=await f.send({type:'status'});assert.equal(result.config.server,null);
  result=await f.send({type:'join',id:`${origin}/room/${id}`,tab:1,url:youtube});assert.equal(result.ok,false);assert.equal(f.requests.length,0);
  await f.send({type:'nick',nick:'Ник !'});
  result=await f.send({type:'join',id:`${origin}/room/${id}`,tab:1,url:boosty});assert.equal(result.ok,true);assert.equal(result.config.rooms[0].server,origin);assert.equal(result.config.tab,null);assert.ok(f.requests[0].includes('nick='));
  f.tab.url=boosty;result=await f.send({type:'follow',tab:1});assert.equal(result.ok,true);assert.equal(f.tab.url,youtube);
});
test('publishing a new tab does not redirect it to the old video',async()=>{
  const f=fixture();f.tab.url=boosty;const result=await f.send({type:'share',tab:1,url:boosty});assert.equal(result.ok,true);assert.equal(f.server().video.url,boosty);assert.deepEqual(f.nav,[]);
});
test('playback action works after service worker restart',async()=>{
  const f=fixture();const result=await f.send({type:'playback',room:id,binding:'initial-binding',url:youtube,playback:{player:'0',position:43,paused:false,rate:1}},{tab:f.tab,frameId:0});assert.equal(result.ok,true);assert.equal(f.server().video.position,43);assert.equal(f.server().video.paused,false);
});
test('opening stable invitation automatically joins and follows room video',async()=>{
  const f=fixture();f.change(`${origin}/room/${id}`);await settle();assert.equal(f.tab.url,youtube);assert.equal(f.server().video.url,youtube);
});
test('tab replacement and document recovery do not leave the room',async()=>{
  const f=fixture();await f.send({type:'tick',key:'doc'},{tab:f.tab,frameId:0});await settle();
  f.remove();await settle();let result=await f.send({type:'status'});assert.equal(result.config.active,id);assert.equal(result.config.tab,null);
  f.tab.id=4;result=await f.send({type:'tick',key:'doc'},{tab:f.tab,frameId:0});assert.equal(result.active,true);result=await f.send({type:'status'});assert.equal(result.config.tab,4);
  f.replace(5,4);f.tab.id=5;await settle();result=await f.send({type:'status'});assert.equal(result.config.tab,5);assert.equal(result.config.active,id);
  await f.send({type:'player-ready',room:id,binding:result.config.binding,url:youtube},{tab:f.tab,frameId:0});assert.equal(f.badges.at(-1).color,'#16a34a');
});
test('share publishes before binding a new tab; stale acknowledgements cannot mark it synced',async()=>{
  const f=fixture();f.tab.id=2;f.tab.url=boosty;
  let result=await f.send({type:'share',tab:2,url:boosty});assert.equal(result.ok,true);assert.equal(f.requestStates.find(item=>item.action==='navigate').tab,1);
  const binding=result.config.binding;assert.notEqual(binding,'initial-binding');
  await f.send({type:'player-ready',room:id,binding:'initial-binding',url:boosty},{tab:f.tab,frameId:0});result=await f.send({type:'status'});assert.equal(result.syncing,false);
  await f.send({type:'player-ready',room:id,binding,url:boosty},{tab:f.tab,frameId:0});result=await f.send({type:'status'});assert.equal(result.syncing,true);
});
test('genuine navigation on an established tab changes the room video',async()=>{
  const f=fixture();f.change(boosty);await settle();assert.equal(f.server().video.url,boosty);
});
test('leaving retains saved room; forgetting removes only local membership',async()=>{
  const f=fixture();let result=await f.send({type:'leave'});assert.equal(result.config.active,null);assert.equal(result.config.rooms.length,1);
  await f.send({type:'join',id,tab:1,url:youtube});result=await f.send({type:'forget'});assert.equal(result.config.active,null);assert.equal(result.config.rooms.length,0);assert.equal(f.server().id,id);
});
test('rename changes saved room while retaining stable identifier',async()=>{
  const f=fixture();const result=await f.send({type:'rename',name:'New name'});assert.equal(result.ok,true);assert.equal(result.config.rooms[0].name,'New name');assert.equal(result.config.active,id);
});
