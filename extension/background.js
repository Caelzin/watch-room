let config, state, chain=Promise.resolve(), disconnected=false, polling=false, playerSeenAt=0, attachedAt=0;
const recentTabs=new Map();
const pendingNavigation=new Map();
const candidates=new Map();
let chosenFrame=null;
const ready=chrome.storage.local.get(['config']).then(({config:saved})=>{
  config=saved||{server:null,client:crypto.randomUUID().replaceAll('-',''),rooms:[],active:null,tab:null};
  config.nick ||= '';
  if(config.tab!=null&&!config.binding)config.binding=crypto.randomUUID();
  config.rooms=config.rooms.map(room=>({...room,server:room.server||config.server}));
  if(config.tab) attachedAt=Date.now();
  return persist();
});
function persist(){return chrome.storage.local.set({config});}
function queue(fn){const result=chain.then(()=>ready).then(fn);chain=result.catch(()=>{});return result;}
function canonical(value){
  try{
    const u=new URL(value);if(u.protocol!=='https:')return null;
    if(u.hostname==='youtu.be'&&u.pathname.length>1)return `https://www.youtube.com/watch?v=${encodeURIComponent(u.pathname.slice(1).split('/')[0])}`;
    if(['www.youtube.com','youtube.com','m.youtube.com'].includes(u.hostname)&&u.pathname==='/watch'&&u.searchParams.has('v'))return `https://www.youtube.com/watch?v=${encodeURIComponent(u.searchParams.get('v'))}`;
    if(u.hostname==='boosty.to'&&/\/posts\/[^/]+/.test(u.pathname))return `https://boosty.to${u.pathname}`;
  }catch{}
  return null;
}
function invitation(value){
  try{const u=new URL(value);const id=u.pathname.match(/^\/room\/([a-f0-9]{32})\/?$/i)?.[1];if(id&&['http:','https:'].includes(u.protocol))return{id:id.toLowerCase(),server:u.origin};}catch{}
  return null;
}
function activeRoom(){return config.rooms.find(room=>room.id===config.active);}
function serverForRoom(){return activeRoom()?.server||config.server;}
function roomPath(id=config.active){return `/api/rooms/${id}?client=${config.client}&nick=${encodeURIComponent(config.nick)}`;}
async function request(server,path,data){
  if(!server)throw Error('Укажите адрес сервера для создания комнаты');
  const response=await fetch(server+path,{method:data?'POST':'GET',headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(6000)});
  const result=await response.json();if(!response.ok&&response.status!==409)throw Error(result.error||'Ошибка сервера');
  return {...result,conflict:response.status===409};
}
function badge(tab,color='gray'){
  if(!chrome.action||tab==null)return;
  const colors={gray:'#777777',green:'#16a34a',red:'#dc2626'};
  chrome.action.setBadgeBackgroundColor({tabId:tab,color:colors[color]}).catch(()=>{});
  chrome.action.setBadgeText({tabId:tab,text:'●'}).catch(()=>{});
  chrome.action.setTitle({tabId:tab,title:{gray:'Watch Room — нет синхронизации',green:'Watch Room — синхронизация',red:'Watch Room — связь потеряна'}[color]}).catch(()=>{});
}
function connection(){return disconnected?'red':config.tab==null?'gray':Date.now()-playerSeenAt<5000?'green':state?.video&&Date.now()-attachedAt>12000?'red':'gray';}
function resetPlayer(){candidates.clear();chosenFrame=null;attachedAt=Date.now();playerSeenAt=0;}
async function attach(tab){
  if(config.tab!==tab){badge(config.tab);if(config.tab!=null)chrome.tabs.sendMessage(config.tab,{type:'detach'}).catch(()=>{});config.tab=tab;config.documentKey=null;}
  config.binding=crypto.randomUUID();config.recovery=null;config.attachedUrl=null;config.remoteTargets=[];resetPlayer();await persist();
}
async function lostTab(){
  if(config.tab==null)return;
  config.recovery={tabId:config.tab,key:config.documentKey,url:config.attachedUrl||state?.video?.url,until:Date.now()+15000};
  config.tab=null;config.documentKey=null;resetPlayer();await persist();
}
async function apply(){
  if(config.tab==null&&config.recovery?.until>Date.now()&&chrome.tabs.query){
    const candidates=(await chrome.tabs.query({})).filter(tab=>Date.now()-(recentTabs.get(tab.id)||0)<15000&&canonical(tab.url||tab.pendingUrl)===config.recovery.url);
    if(candidates.length===1)await attach(candidates[0].id);
  }
  if(config.tab==null)return;
  if(!state?.video){badge(config.tab);return;}
  let tab;
  try{tab=await chrome.tabs.get(config.tab);}catch{await lostTab();return;}
  if(canonical(tab.url)!==state.video.url){
    const pending=pendingNavigation.get(tab.id);
    if(pending&&pending===canonical(tab.pendingUrl||tab.url)&&!(config.remoteTargets||[]).some(target=>target.url===pending&&target.until>Date.now()))return;
    if(canonical(tab.pendingUrl)!==state.video.url){
      resetPlayer();
      config.remoteTargets=(config.remoteTargets||[]).filter(target=>target.until>Date.now());
      config.remoteTargets.push({url:state.video.url,until:Date.now()+15000});await persist();
      await chrome.tabs.update(tab.id,{url:state.video.url});
    }
    badge(tab.id);return;
  }
  if(config.attachedUrl!==state.video.url){config.attachedUrl=state.video.url;resetPlayer();await persist();}
  const message={room:config.active,binding:config.binding,video:state.video,position:state.video.position+(state.video.paused?0:Math.max(0,state.now-state.video.at)/1000*state.video.rate),action:state.lastAction,source:state.lastAction?.client===config.client,now:state.now};
  // Discover the actual local player; the other browser's iframe index is only a hint.
  chrome.tabs.sendMessage(tab.id,{type:'probe',...message}).catch(()=>{});
  const available=[...candidates.values()].filter(candidate=>candidate.url===state.video.url&&Date.now()-candidate.at<4000).sort((a,b)=>b.score-a.score);
  const strongest=available[0],exact=available.find(candidate=>candidate.player===state.video.player&&candidate.score>=strongest.score/2);
  const player=exact||available.find(candidate=>candidate.frame===chosenFrame&&candidate.score>=strongest.score/2)||strongest;
  if(player){
    if(chosenFrame!==null&&chosenFrame!==player.frame)chrome.tabs.sendMessage(tab.id,{type:'unselect'},{frameId:chosenFrame}).catch(()=>{});
    chosenFrame=player.frame;chrome.tabs.sendMessage(tab.id,{type:'apply',...message,localPlayer:player.player},{frameId:player.frame}).catch(()=>{});
  }
  badge(tab.id,connection());
}
async function refresh(action,updateTab=true){
  if(!config.active||!config.nick)return;
  const server=serverForRoom();
  try{
    if(action){
      if(!state)state=await request(server,roomPath());
      if(['playback','metadata'].includes(action.action)&&state.video?.url!==action.url)return;
      for(let attempt=0;attempt<3;attempt++){
        state=await request(server,roomPath(),{...action,version:state.version});
        if(!state.conflict||action.automatic||(['playback','metadata'].includes(action.action)&&state.video?.url!==action.url))break;
      }
    }else state=await request(server,roomPath());
    disconnected=false;
    const room=activeRoom();if(room&&room.name!==state.name){room.name=state.name;await persist();}
    if(updateTab)await apply();
    return state;
  }catch(error){disconnected=true;badge(config.tab,'red');throw error;}
}
async function leavePresence(){
  if(config.active&&config.nick)await request(serverForRoom(),roomPath(),{action:'leave'}).catch(()=>{});
}
async function enter(room,tab,initialUrl,attachOnJoin=false){
  const next=await request(room.server,roomPath(room.id));
  if(config.active&&config.active!==room.id)await leavePresence();
  const saved=config.rooms.find(item=>item.id===room.id);
  if(saved)Object.assign(saved,{name:next.name,server:room.server});else config.rooms.unshift({...room,name:next.name});
  if(config.active!==room.id){badge(config.tab);if(config.tab!=null)chrome.tabs.sendMessage(config.tab,{type:'detach'}).catch(()=>{});config.tab=null;config.documentKey=null;config.recovery=null;}
  config.active=room.id;config.server=room.server;state=next;disconnected=false;await persist();
  if(attachOnJoin){await attach(tab);if(!state.video&&canonical(initialUrl))await refresh({action:'navigate',url:canonical(initialUrl)});else await apply();}
}
function status(){return{config,state,disconnected,syncing:config.tab!=null&&Date.now()-playerSeenAt<5000&&!disconnected,syncError:config.tab!=null&&!!state?.video&&Date.now()-attachedAt>12000&&Date.now()-playerSeenAt>=5000};}
function poll(){
  if(polling)return;polling=true;
  queue(()=>refresh()).catch(()=>{}).finally(()=>{polling=false;});
}
// Content messages and alarms wake the service worker after browser suspension.
setInterval(poll,900);
chrome.alarms?.create('watch-room-heartbeat',{periodInMinutes:0.5});
chrome.alarms?.onAlarm.addListener(alarm=>{if(alarm.name==='watch-room-heartbeat')poll();});
ready.then(()=>{if(chrome.action){chrome.action.setBadgeText({text:'●'}).catch(()=>{});chrome.action.setBadgeBackgroundColor({color:'#777777'}).catch(()=>{});}});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  ready.then(()=>{
    const tab=sender.tab;
    if(message.type==='status'){if(config.active&&!state)poll();return status();}
    if(message.type==='tick'&&tab?.id!==config.tab){
      const recovery=config.recovery;
      if(!config.active||!recovery||recovery.until<Date.now()||canonical(tab?.url)!==recovery.url||(!message.key||message.key!==recovery.key))return{active:false};
    }
    return queue(async()=>{
      if(message.type==='nick'){
        if(typeof message.nick!=='string'||!message.nick.trim())throw Error('Введите ник');
        config.nick=message.nick;await persist();if(config.active)await refresh().catch(()=>{});return status();
      }
      if(!config.nick)throw Error('Сначала введите ник');
      switch(message.type){
        case 'server':{
          const url=new URL(message.server);if(!['http:','https:'].includes(url.protocol))throw Error('Неверный адрес');
          config.server=url.origin;await persist();return status();
        }
        case 'create':{
          const server=message.server?new URL(message.server).origin:config.server;
          const room=await request(server,'/api/rooms',{name:message.name});
          await enter({id:room.id,server},message.tab,message.url,!!canonical(message.url));return status();
        }
        case 'join':{
          const room=invitation(message.id)||config.rooms.find(saved=>saved.id===message.id);
          if(!room)throw Error('Вставьте полную ссылку комнаты');
          await enter(room,message.tab,message.url,!!invitation(message.url));return status();
        }
        case 'leave':case 'forget':{
          await leavePresence();badge(config.tab);if(config.tab!=null)chrome.tabs.sendMessage(config.tab,{type:'detach'}).catch(()=>{});
          if(message.type==='forget')config.rooms=config.rooms.filter(room=>room.id!==config.active);
          config.active=null;config.tab=null;config.documentKey=null;config.recovery=null;state=null;disconnected=false;resetPlayer();await persist();return status();
        }
        case 'rename':if(!config.active)throw Error('Выберите комнату');await refresh({action:'rename',name:message.name});return status();
        case 'share':{
          if(!config.active||!canonical(message.url))throw Error('Укажите видео YouTube или публикацию Boosty');
          const url=canonical(message.url);
          await refresh({action:'navigate',url},false);
          if(state?.video?.url!==url)throw Error('Видео комнаты изменилось. Повторите выбор');
          await attach(message.tab);await apply();return status();
        }
        case 'follow':{
          if(!config.active)throw Error('Выберите комнату');
          await refresh(null,false);if(!state.video)throw Error('В комнате пока нет видео');
          await attach(message.tab);await apply();return status();
        }
        case 'tick':{
          if(!config.active||sender.frameId!==0)return{active:false};
          if(tab?.id!==config.tab){const r=config.recovery;if(!r||r.until<Date.now()||message.key!==r.key||canonical(tab?.url)!==r.url)return{active:false};await attach(tab.id);}
          if(message.key&&config.documentKey!==message.key){config.documentKey=message.key;await persist();}
          poll();return{active:true,connection:connection()};
        }
        case 'candidate':{
          if(tab?.id===config.tab&&message.binding===config.binding&&message.room===config.active&&message.url===state?.video?.url&&canonical(tab.url)===state?.video?.url&&typeof message.player==='string')candidates.set(sender.frameId??0,{frame:sender.frameId??0,player:message.player,score:message.score||0,url:state.video.url,at:Date.now()});
          return{};
        }
        case 'metadata':{
          if(tab?.id===config.tab&&sender.frameId===0&&message.binding===config.binding&&message.room===config.active&&message.url===state?.video?.url&&canonical(tab.url)===state?.video?.url&&((message.title&&!state.video.title)||(message.thumbnail&&!state.video.thumbnail)))await refresh({action:'metadata',url:state.video.url,title:message.title,thumbnail:message.thumbnail},false);
          return{};
        }
        case 'player-ready':if(tab?.id===config.tab&&message.binding===config.binding&&message.room===config.active&&message.url===state?.video?.url&&canonical(tab.url)===state?.video?.url&&(chosenFrame===null||sender.frameId===chosenFrame)){playerSeenAt=Date.now();if(!disconnected)badge(tab.id,'green');}return{};
        case 'playback':{
          if(tab?.id!==config.tab||!config.active||!canonical(tab.url))return{};
          if(!state)await refresh(null,false);if(canonical(tab.url)!==state.video?.url)return{};
          if(message.binding!==config.binding||message.room!==config.active||message.url!==state.video.url)return{ignored:true};
          if(chosenFrame!==null&&sender.frameId!==chosenFrame&&!message.interacted)return{};
          if(message.interacted&&sender.frameId!==chosenFrame){if(chosenFrame!==null)chrome.tabs.sendMessage(tab.id,{type:'unselect'},{frameId:chosenFrame}).catch(()=>{});chosenFrame=sender.frameId??0;}
          await refresh({action:'playback',url:state.video.url,...message.playback});return{};
        }
      }
    });
  }).then(value=>reply({ok:true,...value}),error=>reply({ok:false,error:error.message}));return true;
});
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  if(!change.url)return;
  const changedUrl=canonical(change.url);if(changedUrl)pendingNavigation.set(tabId,changedUrl);
  queue(async()=>{
    const room=invitation(change.url);
    if(room&&config.nick){await enter(room,tabId,null,true);return;}
    if(tabId!==config.tab||!config.active||!config.nick)return;
    const url=canonical(change.url);if(!url||url===state?.video?.url)return;
    if((config.remoteTargets||[]).some(target=>target.url===url&&target.until>Date.now()))return;
    const current=await chrome.tabs.get(tabId);if(canonical(current.pendingUrl||current.url)!==url)return;
    // A transfer/replacement or a server-initiated URL must never publish a new video.
    await refresh(null,false);
    if(!config.attachedUrl||state?.video?.url!==config.attachedUrl){await apply();return;}
    if(url!==state?.video?.url)await refresh({action:'navigate',url,automatic:true});
  }).catch(()=>{}).finally(()=>{if(pendingNavigation.get(tabId)===changedUrl)pendingNavigation.delete(tabId);});
});
chrome.tabs.onRemoved.addListener(tabId=>queue(async()=>{if(config.tab===tabId)await lostTab();}));
chrome.tabs.onCreated?.addListener(tab=>{recentTabs.set(tab.id,Date.now());for(const [id,at] of recentTabs)if(Date.now()-at>15000)recentTabs.delete(id);});
chrome.tabs.onReplaced?.addListener((added,removed)=>queue(async()=>{if(config.tab===removed||(config.tab==null&&config.recovery?.tabId===removed&&config.recovery.until>Date.now()))await attach(added);}));
chrome.tabs.onAttached?.addListener(tabId=>{ready.then(()=>{if(config.tab===tabId)poll();});});
