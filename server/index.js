import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const data = process.env.WATCH_ROOM_DATA || new URL('./data/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
mkdirSync(data, { recursive: true });
const rooms = new Map();
const validId = /^[a-f0-9]{32}$/;
const clients = new Map();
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
function active(room, client, now) {
  let peers = clients.get(room.id);
  if (!peers) clients.set(room.id, peers = new Map());
  const last = Math.max(0, ...peers.values());
  for (const [id, seen] of peers) if (now - seen > 12000) peers.delete(id);
  if (!peers.size && room.video && !room.video.paused) {
    const until = Math.max(room.video.at, Math.min(now, last || room.video.at));
    room.video.position += (until - room.video.at) / 1000 * room.video.rate;
    room.video.paused = true;
    room.video.at = now;
    room.version++;
    save(room);
  }
  if (client && validId.test(client)) peers.set(client, now);
  return peers.size;
}
async function body(req) {
  let result = '';
  for await (const chunk of req) {
    result += chunk;
    if (result.length > 16384) throw new Error('Request too large');
  }
  return JSON.parse(result || '{}');
}
export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const now = Date.now();
    if (req.method === 'OPTIONS') return send(res, 200, {});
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
    const count = active(room, client, now);
    if (req.method === 'POST') {
      const canonical = playbackUrl(input.url);
      if (!canonical || !client || !validId.test(client)) return send(res, 400, {error:'Invalid video or client'});
      if (input.version !== room.version) return send(res, 409, {...room,count,now});
      if (input.action === 'navigate') {
        room.video = {url:canonical, player:null, position:0, paused:true, rate:1, at:now};
      } else if (input.action === 'playback' && room.video?.url === canonical && Number.isFinite(input.position) && input.position >= 0 && typeof input.paused === 'boolean' && Number.isFinite(input.rate) && input.rate >= 0.25 && input.rate <= 4 && typeof input.player === 'string') {
        room.video = {url:canonical, player:input.player.slice(0,400), position:input.position, paused:input.paused, rate:input.rate, at:now};
      } else return send(res, 400, {error:'Invalid playback'});
      room.version++; save(room);
    } else if (req.method !== 'GET') return send(res, 405, {error:'Method not allowed'});
    return send(res, 200, {...room,count,now});
  } catch (error) { console.error(error.message); return send(res, 500, {error:'Server error'}); }
});
server.listen(Number(process.env.PORT || 18216), process.env.HOST || '127.0.0.1');
