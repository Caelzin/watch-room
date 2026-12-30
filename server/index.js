import { createAccounts } from './accounts.js';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const data = process.env.WATCH_ROOM_DATA || new URL('./data/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
mkdirSync(data, { recursive: true });
const accounts=createAccounts(data);
const rooms = new Map();
const validId = /^[a-f0-9]{32}$/;
const clients = new Map();
const playbackSamples = new WeakMap();
const send = (res, status, body) => {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'GET,POST,OPTIONS'});
  res.end(JSON.stringify(body));
};
function save(room) {
  const file = join(data, `${room.id}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(room));
  renameSync(`${file}.tmp`, file);
}
function load(id) {
  if (!rooms.has(id)) {
    try { rooms.set(id, JSON.parse(readFileSync(join(data, `${id}.json`), 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return rooms.get(id);
}
function playbackUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    if (['www.youtube.com','youtube.com','m.youtube.com'].includes(url.hostname) && url.pathname === '/watch' && url.searchParams.has('v')) return `https://www.youtube.com/watch?v=${encodeURIComponent(url.searchParams.get('v'))}`;
    if (url.hostname === 'boosty.to' && /\/posts\/[^/]+/.test(url.pathname)) return `https://boosty.to${url.pathname}`;
  } catch {}
  return null;
}
function active(room, client, nick, now, guest, leaving=false) {
  let peers = clients.get(room.id);
  if (!peers) clients.set(room.id, peers = new Map());
  const last = Math.max(0, ...peers.values());
  for (const [id, seen] of peers) if (now - seen > 45000) peers.delete(id);
  if (leaving) peers.delete(client);
  if (!peers.size && room.video && !room.video.paused) {
    const until = Math.max(room.video.at, Math.min(now, last || room.video.at));
    room.video.position += (until - room.video.at) / 1000 * room.video.rate;
    room.video.paused = true;
    room.video.at = now;
    room.version++;
    save(room);
  }
  room.members ||= [];
  if (!leaving && client && validId.test(client)) {
    peers.set(client, now);
    const member = room.members.find(item => item.id === client);
    if (!member || member.nick !== nick || member.guest !== guest) {
      if (member) Object.assign(member,{nick,guest});
      else room.members.push({id:client,nick,guest});
      save(room);
    }
  }
  return peers;
}
async function body(req) {
  let result = '';
  for await (const chunk of req) {
    result += chunk;
    if (result.length > 16384) throw new Error('Request too large');
  }
  return JSON.parse(result || '{}');
}
function playbackOffsets(room, peers, client, query, now) {
  let samples=playbackSamples.get(room.video);
  if(!samples)playbackSamples.set(room.video,samples=new Map());
  const offset=Number(query?.get('offset')??NaN);
  const age=Number(query?.get('sampleAge')??NaN);
  if(peers.has(client)&&query?.get('sampleVersion')===String(room.version)&&Number.isFinite(offset)&&age>=0&&age<2500){
    const history=samples.get(client)||[];
    const at=now-age;
    if(at>=(history.at(-1)?.at??0)+200)history.push({offset,at});
    samples.set(client,history);
  }
  const averages=new Map();
  for(const [id,history] of samples){
    const recent=history.filter(sample=>sample.at>now-5000);
    if(!peers.has(id)||!recent.some(sample=>sample.at>now-2500)){
      samples.delete(id);
      continue;
    }
    samples.set(id,recent);
    averages.set(id,recent.reduce((sum,sample)=>sum+sample.offset,0)/recent.length);
  }
  return averages;
}
export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const now = Date.now();
    if (req.method === 'OPTIONS') return send(res, 200, {});
    if (['/sso/login','/sso/callback','/sso/finish'].includes(url.pathname)) return accounts.login(url,req,res);
    if (url.pathname === '/api/account' && req.method === 'POST') {
      const [status,result]=accounts.sync(req.headers.authorization,await body(req));
      return send(res,status,result);
    }
    if (url.pathname === '/health') return send(res, 200, {ok:true});
    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      const input = await body(req);
      const room = {id:randomBytes(16).toString('hex'),name:String(input.name || 'Комната').trim().slice(0,80) || 'Комната',version:0,video:null};
      save(room); rooms.set(room.id, room);
      return send(res, 201, room);
    }
    const match = url.pathname.match(/^\/(api\/rooms|room)\/([a-f0-9]{32})$/);
    if (!match) return send(res, 404, {error:'Not found'});
    const room = load(match[2]);
    if (!room) return send(res, 404, {error:'Room not found'});
    if (match[1] === 'room') {
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
      return res.end('<!doctype html><meta charset="utf-8"><title>Watch Room</title><h1>Совместный просмотр</h1><p>Откройте расширение Watch Room в браузере, чтобы войти в комнату.</p>');
    }
    const input = req.method === 'POST' ? await body(req) : {};
    const client = url.searchParams.get('client');
    const login = accounts.identity(req.headers.authorization);
    if (req.headers.authorization && !login) return send(res,401,{error:'Сеанс истёк'});
    const nick = login || url.searchParams.get('nick')?.trim() || 'Участник';
    const peers = active(room, client, nick, now, !login, input.action === 'leave');
    const snapshot = () => {
      const offsets=room.video?.player?playbackOffsets(room,peers,client,req.method==='GET'?url.searchParams:null,now):new Map();
      const own=offsets.get(client);
      const members=room.members.map(member=>{
        const offset=offsets.get(member.id);
        const drift=member.id!==client&&own!==undefined&&offset!==undefined?Math.round((offset-own)*10)/10:undefined;
        return {...member,online:peers.has(member.id),drift};
      });
      return {...room,members,count:peers.size,now};
    };
    if (req.method === 'POST') {
      const canonical = playbackUrl(input.url);
      if (!client || !validId.test(client)) return send(res, 400, {error:'Invalid client'});
      if (input.action === 'leave') return send(res, 200, snapshot());
      if (input.action === 'metadata') {
        if(!canonical||room.video?.url!==canonical)return send(res,200,snapshot());
        let changed=false;
        if(!room.video.title&&typeof input.title==='string'&&input.title.trim()){room.video.title=input.title.trim().slice(0,300);changed=true;}
        if(!room.video.thumbnail&&typeof input.thumbnail==='string'){
          try{const img=new URL(input.thumbnail);if(img.protocol==='https:'&&!img.username&&!img.password&&img.href.length<3000){room.video.thumbnail=img.href;changed=true;}}catch{}
        }
        if(changed)save(room);
        return send(res,200,snapshot());
      }
      if (input.version !== room.version) return send(res, 409, snapshot());
      let action;
      if (input.action === 'navigate') {
        if (!canonical) return send(res, 400, {error:'Invalid video'});
        if (room.video?.url === canonical) return send(res,200,snapshot());
        room.video = {url:canonical, player:null, position:0, paused:true, rate:1, at:now};
        action = 'navigate';
      } else if (input.action === 'rename' && typeof input.name === 'string' && input.name.trim()) {
        room.name = input.name.trim().slice(0,80);
      } else if (input.action === 'playback' && canonical && room.video?.url === canonical && Number.isFinite(input.position) && input.position >= 0 && typeof input.paused === 'boolean' && Number.isFinite(input.rate) && input.rate >= 0.25 && input.rate <= 4 && typeof input.player === 'string') {
        if(input.event==='init'&&(room.video.player||(room.lastAction?.client!==client&&now-room.video.at<3000)))return send(res,200,snapshot());
        if(input.event!=='init')action = ['play','pause','seeked','ratechange'].includes(input.event) ? input.event : (room.video.paused !== input.paused ? (input.paused ? 'pause' : 'play') : 'seeked');
        const fallback=input.event==='init'&&room.lastAction?.client!==client;
        const preserved=room.video.position+(room.video.paused?0:Math.max(0,now-room.video.at)/1000*room.video.rate);
        room.video = {...room.video,url:canonical,player:input.player.slice(0,400),position:fallback?preserved:input.position,paused:fallback?room.video.paused:input.paused,rate:fallback?room.video.rate:input.rate,at:now};
      } else return send(res, 400, {error:'Invalid playback'});
      room.version++;
      if (action) room.lastAction = {version:room.version,client,nick,guest:!login,type:action,at:now};
      save(room);
    } else if (req.method !== 'GET') return send(res, 405, {error:'Method not allowed'});
    return send(res, 200, snapshot());
  } catch (error) { console.error(error.message); return send(res, 500, {error:'Server error'}); }
});
server.listen(Number(process.env.PORT || 18216), process.env.HOST || '127.0.0.1');
