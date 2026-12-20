import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const code=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
const youtube='https://www.youtube.com/watch?v=old';
const boosty='https://boosty.to/test/posts/new';
function fixture(fresh=false){
 const id='a'.repeat(32), client='b'.repeat(32), tab={id:1,url:youtube};
 let stored=fresh?undefined:{server:'https://watch.example.com',client,rooms:[{id,name:'Friends'}],active:id,tab:1};
 let server={id,name:'Friends',version:1,video:{url:youtube,position:0,paused:true,rate:1,at:0,player:'0'},now:0,count:1};
 let messageListener,updateListener;const nav=[];
 const chrome={storage:{local:{get:async()=>({config:structuredClone(stored)}),set:async({config})=>{stored=structuredClone(config);}}},runtime:{onMessage:{addListener:fn=>messageListener=fn}},tabs:{get:async()=>({...tab}),update:async(id,{url})=>{tab.url=url;nav.push(url);updateListener(id,{url});},sendMessage:async()=>{},onUpdated:{addListener:fn=>updateListener=fn},onRemoved:{addListener:()=>{}}}};
 const fetch=async(path,options)=>{let conflict=false;if(options.method==='POST'){let action=JSON.parse(options.body);if(action.version!==server.version){conflict=true;}else{server={...server,version:server.version+1,video:action.action==='navigate'?{url:action.url,paused:true,position:0,rate:1,at:0,player:null}:{...action,at:0}};}}return{ok:!conflict,status:conflict?409:200,json:async()=>structuredClone(server)};};
 vm.runInNewContext(code,{chrome,fetch,URL,AbortSignal,crypto:globalThis.crypto});
 const send=(message,sender={})=>new Promise(resolve=>messageListener(message,sender,resolve));
 return{tab,nav,send,server:()=>server,change:url=>{tab.url=url;updateListener(tab.id,{url});}};
}
test('fresh installation requires a user-selected server',async()=>{
 const f=fixture(true);let result=await f.send({type:'status'});assert.equal(result.config.server,null);
 result=await f.send({type:'create',name:'Friends',tab:1,url:youtube});assert.equal(result.ok,false);
 result=await f.send({type:'server',server:'https://sync.example.com'});assert.equal(result.ok,true);assert.equal(result.config.server,'https://sync.example.com');
});
test('publishing a new tab does not redirect it to the old video',async()=>{
 const f=fixture();f.tab.url=boosty;const result=await f.send({type:'share',tab:1,url:boosty});assert.equal(result.ok,true);assert.equal(f.server().video.url,boosty);assert.deepEqual(f.nav,[]);
});
test('playback action works after service worker restart',async()=>{
 const f=fixture();const result=await f.send({type:'playback',playback:{player:'0',position:43,paused:false,rate:1}},{tab:f.tab});assert.equal(result.ok,true);assert.equal(f.server().video.position,43);assert.equal(f.server().video.paused,false);
});
test('opening stable invitation automatically joins and follows room video',async()=>{
 const f=fixture();f.change('https://watch.example.com/room/'+'a'.repeat(32));await f.send({type:'status'});assert.equal(f.tab.url,youtube);assert.equal(f.server().video.url,youtube);
});
