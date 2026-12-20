let config, state, chain = Promise.resolve();
const ready = chrome.storage.local.get(['config']).then(({config: saved}) => {
  config = saved || {server:null,client:crypto.randomUUID().replaceAll('-',''),rooms:[],active:null,tab:null};
  return persist();
});
function persist() { return chrome.storage.local.set({config}); }
function queue(fn) { const result = chain.then(() => ready).then(fn); chain = result.catch(() => {}); return result; }
function canonical(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return null;
    if (['www.youtube.com','youtube.com','m.youtube.com'].includes(u.hostname) && u.pathname === '/watch' && u.searchParams.has('v')) return `https://www.youtube.com/watch?v=${encodeURIComponent(u.searchParams.get('v'))}`;
    if (u.hostname === 'boosty.to' && /\/posts\/[^/]+/.test(u.pathname)) return `https://boosty.to${u.pathname}`;
  } catch {}
  return null;
}
function inviteId(value) {
  try {const url=new URL(value);return url.origin===config.server?url.pathname.match(/^\/room\/([a-f0-9]{32})$/)?.[1]:null;} catch {return null;}
}
async function request(path, data) {
  if (!config.server) throw Error('Укажите адрес сервера в настройках');
  const response = await fetch(config.server + path, {method:data ? 'POST':'GET',headers:data ? {'Content-Type':'application/json'}:{},body:data ? JSON.stringify(data):undefined,signal:AbortSignal.timeout(6000)});
  const result = await response.json();
  if (!response.ok && response.status !== 409) throw Error(result.error || 'Ошибка сервера');
  return {...result,conflict:response.status===409};
}
function roomPath() { return `/api/rooms/${config.active}?client=${config.client}`; }
async function refresh(action, updateTab=true) {
  if (!config.active) return;
  if (action) {
    if(!state) state=await request(roomPath());
    if(action.action==='playback' && state.video?.url!==action.url) return;
    for(let attempt=0;attempt<3;attempt++) {
      state=await request(roomPath(),{...action,version:state.version});
      if(!state.conflict || (action.action==='playback' && state.video?.url!==action.url)) break;
    }
  } else state=await request(roomPath());
  if(updateTab) await apply();
  return state;
}
async function apply() {
  if (!state?.video || !config.tab) return;
  let tab;
  try { tab = await chrome.tabs.get(config.tab); } catch {config.tab=null; await persist(); return;}
  if (canonical(tab.url) !== state.video.url) {
    if (tab.pendingUrl && canonical(tab.pendingUrl) === state.video.url) return;
    await chrome.tabs.update(tab.id,{url:state.video.url});
    return;
  }
  await chrome.tabs.sendMessage(tab.id,{type:'apply',video:state.video,position:state.video.position+(state.video.paused?0:Math.max(0,state.now-state.video.at)/1000*state.video.rate)}).catch(()=>{});
}
async function enter(id, tab, initialUrl) {
  const previous={active:config.active,tab:config.tab,state};
  config.active=id; config.tab=tab; state=null;
  try { await refresh(null,false); } catch(error) {config.active=previous.active;config.tab=previous.tab;state=previous.state;throw error;}
  if (!config.rooms.some(room=>room.id===id)) config.rooms.unshift({id,name:state.name});
  await persist();
  if (!state.video && canonical(initialUrl)) await refresh({action:'navigate',url:canonical(initialUrl)});
  else await apply();
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  ready.then(()=>{
    if(message.type==='tick' && sender.tab?.id!==config.tab) return {active:false};
    return queue(async()=>{
      const tab=sender.tab;
      switch(message.type) {
        case 'status': return {config,state};
        case 'server': {
          const url=new URL(message.server);
          if (!['http:','https:'].includes(url.protocol)) throw Error('Неверный адрес');
          if(url.origin!==config.server){config.server=url.origin;config.active=null;config.tab=null;config.rooms=[];state=null;await persist();}return {config};
        }
        case 'create': {
          const room=await request('/api/rooms',{name:message.name});
          await enter(room.id,message.tab,message.url);return {config,state};
        }
        case 'join': {
          const id=message.id.match(/(?:^|\/)([a-f0-9]{32})(?:$|[?#])/i)?.[1];
          if (!id) throw Error('Неверная ссылка комнаты');
          await enter(id.toLowerCase(),message.tab,message.url);return {config,state};
        }
        case 'leave': config.active=null;config.tab=null;state=null;await persist();return {config};
        case 'share': {
          if (!config.active || !canonical(message.url)) throw Error('Откройте видео YouTube или публикацию Boosty');
          config.tab=message.tab;await persist();
          await refresh({action:'navigate',url:canonical(message.url)});return {config,state};
        }
        case 'tick': if (tab?.id===config.tab && sender.frameId===0) {await refresh();return {active:!!config.active};}return {active:false};
        case 'playback': {
          if(tab?.id!==config.tab||!config.active||!canonical(tab.url)) return {};
          if(!state) await refresh(null,false);
          if(canonical(tab.url)!==state.video?.url) return {};
          await refresh({action:'playback',url:state.video.url,...message.playback});return {};
        }
      }
    });
  }).then(value=>reply({ok:true,...value}),error=>reply({ok:false,error:error.message}));
  return true;
});
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  if (!change.url) return;
  queue(async()=>{
    const id=inviteId(change.url);
    if(id){await enter(id,tabId);return;}
    if(tabId!==config.tab||!config.active)return;
    const url=canonical(change.url);
    if(!url||url===state?.video?.url)return;
    const current=await chrome.tabs.get(tabId);
    if(canonical(current.pendingUrl||current.url)!==url)return;
    if(!state)await refresh(null,false);
    if(url!==state?.video?.url)await refresh({action:'navigate',url});
  }).catch(()=>{});
});
chrome.tabs.onRemoved.addListener(tabId=>queue(async()=>{if(config.tab===tabId){config.tab=null;config.active=null;state=null;await persist();}}));
