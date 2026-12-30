import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
const clientA='a'.repeat(32), clientB='b'.repeat(32);
const url='http://127.0.0.1:18217';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function api(path, body){const res=await fetch(url+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:res.status,...await res.json()};}
async function start(dir){const child=spawn(process.execPath,['server/index.js'],{env:{...process.env,PORT:'18217',WATCH_ROOM_DATA:dir},stdio:'inherit'});for(let i=0;i<50;i++){try{if((await api('/health')).ok)return child;}catch{}await delay(100);}child.kill();throw Error('Server unavailable');}
async function stop(child){if(child.exitCode!==null)return;await new Promise(resolve=>{child.once('exit',resolve);child.kill();});}
test('persistent room, three peers, synchronized play/pause and cross-site changes',async()=>{
  await mkdir('server/data',{recursive:true});const dir=await mkdtemp(join(process.cwd(),'server','data','test-'));let child;
  try {
    child=await start(dir);
    const room=await api('/api/rooms',{name:'Friends'});assert.equal(room.status,201);
    const path=`/api/rooms/${room.id}`;
    const a=path+`?client=${clientA}&nick=Alice`,b=path+`?client=${clientB}&nick=Bob`,c=path+`?client=${'c'.repeat(32)}&nick=Alice`;
    let state=await api(a,{version:0,action:'navigate',url:'https://www.youtube.com/watch?v=abc'});
    assert.equal(state.video.url,'https://www.youtube.com/watch?v=abc');
    state=await api(a,{version:state.version,action:'playback',url:state.video.url,player:'youtube:0',position:30,paused:false,rate:1});
    const unchanged=await api(a,{version:state.version,action:'navigate',url:state.video.url});assert.equal(unchanged.version,state.version);assert.equal(unchanged.video.player,'youtube:0');assert.equal(unchanged.video.position,30);
    const media=await api(a,{action:'metadata',url:state.video.url,title:'A video',thumbnail:'https://i.ytimg.com/vi/abc/hqdefault.jpg'});assert.equal(media.video.title,'A video');assert.equal(media.version,state.version);
    await delay(50);let other=await api(b);assert.equal(other.video.position,30);assert.equal(other.video.paused,false);assert.equal(other.count,2);assert.ok(other.now>=other.video.at);
    const roster=await api(c);assert.equal(roster.count,3);assert.ok(roster.members.every(member=>member.guest));assert.equal(roster.members.length,3);assert.ok(roster.members.every(member=>member.online));
    const sample=(peer,offset,age=0)=>api(`${peer}&sampleVersion=${state.version}&offset=${offset}&sampleAge=${age}`);
    const drift=(snapshot,id)=>snapshot.members.find(member=>member.id===id).drift;
    await sample(a,-1);
    await sample(b,-4,500);
    assert.equal(drift(await sample(b,-2),clientA),2);
    assert.equal(drift(await api(a),clientB),-2);
    assert.equal(drift(await api(c),clientB),undefined);
    state=await api(b,{version:other.version,action:'playback',url:other.video.url,player:'youtube:0',position:40,paused:true,rate:1,event:'pause'});
    const paused=await api(a);assert.equal(paused.video.paused,true);assert.equal(paused.lastAction.nick,'Bob');assert.equal(paused.lastAction.type,'pause');assert.equal(paused.video.title,'A video');
    assert.equal(drift(paused,clientB),undefined);
    await sample(a,0);await sample(b,1);
    assert.equal((await api(c,{version:0,action:'navigate',url:'https://boosty.to/test/posts/demo'})).status,409);
    state=await api(c,{version:state.version,action:'navigate',url:'https://boosty.to/test/posts/demo'});
    assert.equal((await api(a)).video.url,'https://boosty.to/test/posts/demo');
    assert.equal(state.video.title,undefined);
    await delay(3100);assert.equal(drift(await sample(a,0),clientB),undefined);
    state=await api(b,{version:state.version,action:'playback',event:'init',url:state.video.url,player:'different-local-frame:0',position:75,paused:false,rate:1});assert.equal(state.video.player,'different-local-frame:0');assert.equal(state.video.paused,true);assert.equal(state.video.position,0);
    state=await api(c,{version:state.version,action:'navigate',url:'https://www.youtube.com/watch?v=next'});
    assert.equal((await api(b)).video.url,'https://www.youtube.com/watch?v=next');
    state=await api(b,{version:state.version,action:'rename',name:'New name'});assert.equal((await api(a)).name,'New name');
    const left=await api(b,{action:'leave'});assert.equal(left.count,2);assert.equal(left.members.find(member=>member.id===clientB).online,false);
    await stop(child);child=await start(dir);other=await api(b);assert.equal(other.id,room.id);assert.equal(other.video.url,state.video.url);assert.equal(other.name,'New name');assert.equal(other.count,1);assert.equal(other.members.length,3);assert.equal(other.members.find(member=>member.id===clientA).online,false);
  } finally {if(child)await stop(child);await rm(dir,{recursive:true,force:true});}
});
