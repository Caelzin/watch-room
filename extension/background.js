let config, state, chain=Promise.resolve(), disconnected=false, polling=false, playerSeenAt=0, attachedAt=0;
const recentTabs=new Map();
const pendingNavigation=new Map();
const candidates=new Map();
const snapshotTimes=new WeakMap();
let chosenFrame=null, playbackSample;
let lastProbe=0,lastProbeReply=0,lastApplyReply=0,lastPhase='',lastInject=0,repairCount=0,nextRepair=0;
const trace=[];
function note(event,detail=''){const last=trace.at(-1);if(last?.event===event&&last.detail===detail)return;trace.push({time:new Date().toISOString(),event,detail});if(trace.length>35)trace.shift();}
const accountOrigin='https://watch.endls.ru';
let loginPending=false,accountError='',nextSync=0,syncPending=false;
chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'});
const ready=chrome.storage.local.get(['config']).then(({config:saved})=>{
  config=saved||{server:null,client:crypto.randomUUID().replaceAll('-',''),rooms:[],active:null,tab:null};
  if(config.nick&&!config.guest&&!config.account)config.previousNick=config.nick;
  config.nick = config.account?.label || (config.guest?config.nick:'');
  if(config.tab!=null&&!config.binding)config.binding=crypto.randomUUID();
  config.rooms=config.rooms.map(room=>({...room,server:room.server||config.server}));
  if(config.tab) attachedAt=Date.now();
  return persist();
});
function persist(){return chrome.storage.local.set({config});}
function queue(fn){const result=chain.then(()=>ready).then(fn);chain=result.catch(()=>{});return result;}
function sendTab(tab,message,options={}){
  return new Promise((resolve,reject)=>{
    try{
      const promise=chrome.tabs.sendMessage(tab,message,options,response=>{const error=chrome.runtime.lastError;if(error)reject(Error(error.message));else resolve(response);});
      if(promise?.then)promise.then(resolve,reject);
    }catch(error){reject(error);}
  });
}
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
  const headers=data?{'Content-Type':'application/json'}:{};
  const authenticated=server===accountOrigin&&config.account;
  if(authenticated)headers.Authorization='Bearer '+config.account.token;
  const sentAt=Date.now();
  const response=await fetch(server+path,{method:data?'POST':'GET',headers,redirect:authenticated?'error':'follow',body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(6000)});
  const receivedAt=Date.now();
  if(authenticated&&response.status===401){config.account.expired=true;await persist();}
  const result=await response.json();if(!response.ok&&response.status!==409)throw Error(result.error||'Ошибка сервера');
  const snapshot={...result,conflict:response.status===409};
  snapshotTimes.set(snapshot,(sentAt+receivedAt)/2);
  return snapshot;
}
function badge(tab,color='gray'){
  if(!chrome.action||tab==null)return;
  const colors={gray:'#777777',green:'#16a34a',red:'#dc2626'};
  chrome.action.setBadgeBackgroundColor({tabId:tab,color:colors[color]}).catch(()=>{});
  chrome.action.setBadgeText({tabId:tab,text:'●'}).catch(()=>{});
  chrome.action.setTitle({tabId:tab,title:{gray:'Watch Room — нет синхронизации',green:'Watch Room — синхронизация',red:'Watch Room — связь потеряна'}[color]}).catch(()=>{});
}
function connection(){return disconnected?'red':config.tab==null?'gray':Date.now()-playerSeenAt<5000?'green':state?.video&&Date.now()-attachedAt>12000?'red':'gray';}
function resetPlayer(){candidates.clear();chosenFrame=null;playbackSample=null;attachedAt=Date.now();playerSeenAt=0;lastProbe=0;lastProbeReply=0;lastApplyReply=0;lastPhase='';}
async function ensureScripts(tab){
  if(!chrome.scripting?.executeScript||tab==null)return;
  lastInject=Date.now();
  try{const frames=await chrome.scripting.executeScript({target:{tabId:tab,allFrames:true},files:['player.js']});note('script-injected',`${frames.length} frames`);}
  catch{try{await chrome.scripting.executeScript({target:{tabId:tab,frameIds:[0]},files:['player.js']});note('script-injected','top frame');}catch{note('script-injection-error','injection failed');}}
}
async function attach(tab){
  if(config.tab!==tab){badge(config.tab);if(config.tab!=null)sendTab(config.tab,{type:'detach'}).catch(()=>{});config.tab=tab;config.documentKey=null;}
  config.binding=crypto.randomUUID();config.recovery=null;config.attachedUrl=null;config.remoteTargets=[];resetPlayer();repairCount=0;nextRepair=Date.now()+5000;await persist();note('tab-bound');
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
  const message={room:config.active,binding:config.binding,video:state.video,position:state.video.position+(state.video.paused?0:Math.max(0,state.now-state.video.at)/1000*state.video.rate),action:state.lastAction,source:state.lastAction?.client===config.client,now:state.now,connection:connection()};
  const valid=()=>config.tab===tab.id&&config.binding===message.binding&&state?.video?.url===message.video.url;
  // Discover the actual local player; the other browser's iframe index is only a hint.
  lastProbe=Date.now();
  sendTab(tab.id,{type:'probe',...message,skipTop:true}).catch(()=>{});
  sendTab(tab.id,{type:'probe',...message,direct:true},{frameId:0}).then(response=>{if(!response)return;queue(async()=>{
    if(!valid()||response.binding!==message.binding)return;lastProbeReply=Date.now();if(Date.now()-lastApplyReply>2500)lastPhase=response.phase||'';
    if(response.candidate)candidates.set(0,{frame:0,...response.candidate,url:message.video.url,at:Date.now()});
    note('probe',response.phase||'received');
  }).catch(()=>{});}).catch(()=>{if(valid())note('probe-unreachable');});
  const available=[...candidates.values()].filter(candidate=>candidate.url===state.video.url&&Date.now()-candidate.at<4000).sort((a,b)=>b.score-a.score);
  const strongest=available[0],exact=available.find(candidate=>candidate.player===state.video.player&&candidate.score>=strongest.score/2);
  const player=exact||available.find(candidate=>candidate.frame===chosenFrame&&candidate.score>=strongest.score/2)||strongest;
  if(player){
    if(chosenFrame!==null&&chosenFrame!==player.frame)sendTab(tab.id,{type:'unselect'},{frameId:chosenFrame}).catch(()=>{});
    const version=state.version, snapshotAt=snapshotTimes.get(state);
    chosenFrame=player.frame;sendTab(tab.id,{type:'apply',...message,localPlayer:player.player},{frameId:player.frame}).then(response=>{if(!response)return;queue(async()=>{
      if(!valid()||response.binding!==message.binding||chosenFrame!==player.frame)return;lastApplyReply=Date.now();lastPhase=response.phase||'';note('apply',lastPhase);
      if(version===state.version&&Number.isFinite(response.measuredAt)&&response.measuredAt>(playbackSample?.at??0)){
        const elapsed=message.video.paused?0:Math.max(0,response.measuredAt-snapshotAt)/1000*message.video.rate;
        playbackSample={room:message.room,binding:message.binding,version,at:response.measuredAt,offset:response.position-message.position-elapsed};
      }
      if(response.synced){playerSeenAt=Date.now();badge(tab.id,connection());}
    }).catch(()=>{});}).catch(()=>{if(valid())note('apply-unreachable');});
  }
  if(Date.now()>=nextRepair&&repairCount<2&&Date.now()-playerSeenAt>5000&&Date.now()-attachedAt>4500){
    repairCount++;nextRepair=Date.now()+6000;note('auto-recovery',`attempt ${repairCount}`);
    if(Date.now()-lastInject>3500)await ensureScripts(tab.id);
    const attempts=repairCount;await attach(tab.id);repairCount=attempts;nextRepair=Date.now()+6000;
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
    }else{
      let path=roomPath();
      const sample=playbackSample;
      playbackSample=null;
      const age=sample?Date.now()-sample.at:0;
      if(sample?.room===config.active&&sample.binding===config.binding&&age>=0&&age<2500)path+=`&sampleVersion=${sample.version}&offset=${sample.offset}&sampleAge=${age}`;
      state=await request(server,path);
    }
    disconnected=false;
    const room=activeRoom();if(room&&room.name!==state.name){room.name=state.name;recordRoom('rename',room);await persist();}
    if(updateTab)await apply();
    return state;
  }catch(error){disconnected=true;note('refresh-error',error.name||'Error');badge(config.tab,'red');throw error;}
}
async function connectCurrent(tab){
  await refresh(null,false);if(!state?.video)throw Error('В комнате пока нет видео');
  await attach(tab);await ensureScripts(tab);await apply();
}
async function leavePresence(){
  if(config.active&&config.nick)await request(serverForRoom(),roomPath(),{action:'leave'}).catch(()=>{});
}
async function enter(room,tab,initialUrl,attachOnJoin=false){
  const next=await request(room.server,roomPath(room.id));
  if(config.active&&config.active!==room.id)await leavePresence();
  const saved=config.rooms.find(item=>item.id===room.id);
  if(saved&&saved.server!==room.server)Object.assign(saved,{name:next.name,server:room.server});
  if(saved&&saved.name!==next.name){saved.name=next.name;recordRoom('rename',saved);}
  if(!saved) config.rooms.unshift({...room,name:next.name});
  if(config.active!==room.id){badge(config.tab);if(config.tab!=null)sendTab(config.tab,{type:'detach'}).catch(()=>{});config.tab=null;config.documentKey=null;config.recovery=null;}
  if(!saved)recordRoom('add',config.rooms[0]);
  config.active=room.id;config.server=room.server;state=next;disconnected=false;await persist();
  if(attachOnJoin){await attach(tab);if(!state.video&&canonical(initialUrl))await refresh({action:'navigate',url:canonical(initialUrl)});else await apply();}
}
function status(){
  const {account,...visible}=config;
  return{config:{...visible,account:account?.label,expired:account?.expired,loginPending,accountError},state,disconnected,phase:lastPhase,syncing:config.tab!=null&&Date.now()-playerSeenAt<5000&&!disconnected,syncError:config.tab!=null&&!!state?.video&&Date.now()-attachedAt>12000&&Date.now()-playerSeenAt>=5000};}
async function accountRequest(token,input){
  const res=await fetch(accountOrigin+'/api/account',{method:'POST',redirect:'error',credentials:'omit',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(6000)});
  if(res.status===401)return null;
  if(!res.ok)throw Error('Синхронизация недоступна');
  return res.json();
}
function recordRoom(action,room){
  if(!config.account)return;
  config.account.changes.push({device:config.account.device,seq:++config.account.seq,action,id:room.id,name:room.name,server:room.server});
  nextSync=0;
  queue(scheduleSync);
}
function scheduleSync(){
  if(!config.account||config.account.expired||syncPending||Date.now()<nextSync)return;
  syncPending=true;
  syncRooms().catch(()=>{if(config.account)accountError='Нет связи с endls. Повторим автоматически';})
    .finally(()=>{nextSync=Date.now()+15000;syncPending=false;});
}
async function syncRooms(){
  const account=config.account;
  if(!account)return;
  do{
    const changes=account.changes.slice(0,8);
    const result=await accountRequest(account.token,{changes});
    await queue(async()=>{
      if(config.account!==account)return;
      if(!result){account.expired=true;await persist();return;}
      account.changes.splice(0,changes.length);
      if(!account.changes.length){
        if(config.active&&!result.rooms.some(room=>room.id===config.active))await clearSelection();
        config.rooms=result.rooms;
      }
      await persist();
    });
  }while(config.account===account&&!account.expired&&account.changes.length);
  accountError='';
}
async function clearSelection(){
  await leavePresence();
  badge(config.tab);
  if(config.tab!=null)sendTab(config.tab,{type:'detach'}).catch(()=>{});
  config.active=null;config.tab=null;config.documentKey=null;config.recovery=null;state=null;disconnected=false;resetPlayer();
}
async function logout(){
  if(!config.account)return status();
  const token=config.account.token;
  await clearSelection();
  config.rooms=[];config.server=null;config.nick='';delete config.account;accountError='';
  await persist();
  accountRequest(token,{logout:true}).catch(()=>{});
  return status();
}
async function startLogin(){
  if(loginPending)return;
  loginPending=true;accountError='';
  try{
    const redirect=await chrome.identity.launchWebAuthFlow({interactive:true,url:accountOrigin+'/sso/login?extension='+chrome.runtime.id});
    const prefix=chrome.identity.getRedirectURL()+'#';
    if(!redirect?.startsWith(prefix)||!/^([a-f0-9]{64})$/.test(redirect.slice(prefix.length)))throw Error();
    const token=redirect.slice(prefix.length);
    const result=await accountRequest(token,{changes:[]});
    if(!result)throw Error();
    await queue(async()=>{
      const previous=config.account;
      if(previous&&previous.user!==result.user){
        if(previous.changes.length){
          accountError='Сначала синхронизируйте комнаты текущего аккаунта';
          accountRequest(token,{logout:true}).catch(()=>{});
          return;
        }
        await clearSelection();
        config.rooms=result.rooms;
        config.server=accountOrigin;
        config.client=crypto.randomUUID().replaceAll('-','');
        delete config.account;
      }
      const device=config.account?.device||crypto.randomUUID().replaceAll('-','');
      const changes=previous?(config.account?.changes||[]):config.rooms.slice().reverse().map(({id,server,name},i)=>({device,seq:i+1,action:'add',id,server,name}));
      config.account={token,user:result.user,label:result.label,device,seq:config.account?.seq??changes.length,changes};
      config.nick=result.label;
      delete config.guest;delete config.previousNick;
      config.server ||= accountOrigin;
      await persist();
      if(previous&&previous.token!==token)accountRequest(previous.token,{logout:true}).catch(()=>{});
      nextSync=0;scheduleSync();
    });
  }catch{accountError='Вход в endls не завершён. Попробуйте ещё раз';}
  finally{loginPending=false;}
}
function poll(){
  if(polling)return;polling=true;
  queue(()=>refresh()).catch(()=>{}).finally(()=>{polling=false;});
}
// Content messages and alarms wake the service worker after browser suspension.
setInterval(poll,900);
chrome.alarms?.create('watch-room-heartbeat',{periodInMinutes:0.5});
chrome.alarms?.onAlarm.addListener(alarm=>{if(alarm.name==='watch-room-heartbeat'){poll();scheduleSync();}});
ready.then(()=>{if(chrome.action){chrome.action.setBadgeText({text:'●'}).catch(()=>{});chrome.action.setBadgeBackgroundColor({color:'#777777'}).catch(()=>{});}});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  ready.then(()=>{
    const tab=sender.tab;
    if(message.type==='login'||message.type==='logout'){
      if(sender.url!==chrome.runtime.getURL('popup.html'))throw Error('Нет доступа');
      if(message.type==='login'){startLogin();return status();}
      return queue(logout);
    }
    if(message.type==='status'){scheduleSync();if(config.active&&!state)poll();return status();}
    if(message.type==='diagnostics')return{diagnostics:{version:chrome.runtime.getManifest?.().version,connection:connection(),roomSelected:!!config.active,videoSelected:!!state?.video,serverPlayer:!!state?.video?.player,tabAttached:config.tab!=null,currentTabAttached:message.tab===config.tab,candidates:candidates.size,chosenFrame,phase:lastPhase,lastProbe,lastProbeReply,lastApplyReply,lastPlayerReady:playerSeenAt,repairCount,events:trace.slice()}};
    if(message.type==='tick'&&tab?.id!==config.tab){
      const recovery=config.recovery;
      if(!config.active||!recovery||recovery.until<Date.now()||canonical(tab?.url)!==recovery.url||(!message.key||message.key!==recovery.key))return{active:false};
    }
    return queue(async()=>{
      if(message.type==='nick'){
        if(config.account)throw Error('Логин задаётся в endls');
        if(typeof message.nick!=='string'||!message.nick.trim())throw Error('Введите ник');
        delete config.previousNick;config.guest=true;config.nick=message.nick.trim();await persist();if(config.active)await refresh().catch(()=>{});return status();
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
          if(message.type==='forget'&&config.active){
            recordRoom('remove',activeRoom());
            config.rooms=config.rooms.filter(room=>room.id!==config.active);
          }
          await clearSelection();await persist();return status();
        }
        case 'rename':if(!config.active)throw Error('Выберите комнату');await refresh({action:'rename',name:message.name});return status();
        case 'share':{
          if(!config.active||!canonical(message.url))throw Error('Укажите видео YouTube или публикацию Boosty');
          const url=canonical(message.url);
          note('share-start');await refresh({action:'navigate',url},false);
          if(state?.video?.url!==url)throw Error('Видео комнаты изменилось. Повторите выбор');
          note('share-published');await connectCurrent(message.tab);return status();
        }
        case 'follow':{
          if(!config.active)throw Error('Выберите комнату');
          note('follow-start');await connectCurrent(message.tab);return status();
        }
        case 'tick':{
          if(!config.active||sender.frameId!==0)return{active:false};
          if(tab?.id!==config.tab){const r=config.recovery;if(!r||r.until<Date.now()||message.key!==r.key||canonical(tab?.url)!==r.url)return{active:false};await attach(tab.id);}
          if(message.key&&config.documentKey!==message.key){config.documentKey=message.key;await persist();}
          poll();return{active:true,connection:connection()};
        }
        case 'candidate':{
          if(tab?.id===config.tab&&message.binding===config.binding&&message.room===config.active&&message.url===state?.video?.url&&typeof message.player==='string')candidates.set(sender.frameId??0,{frame:sender.frameId??0,player:message.player,score:message.score||0,url:state.video.url,at:Date.now()});
          return{};
        }
        case 'metadata':{
          if(tab?.id===config.tab&&sender.frameId===0&&message.binding===config.binding&&message.room===config.active&&message.url===state?.video?.url&&canonical(tab.url)===state?.video?.url&&((message.title&&!state.video.title)||(message.thumbnail&&!state.video.thumbnail)))await refresh({action:'metadata',url:state.video.url,title:message.title,thumbnail:message.thumbnail},false);
          return{};
        }
        case 'player-ready':if(tab?.id===config.tab&&message.binding===config.binding&&message.room===config.active&&message.url===state?.video?.url&&(chosenFrame===null||sender.frameId===chosenFrame)){playerSeenAt=Date.now();note('player-ready');if(!disconnected)badge(tab.id,'green');}return{};
        case 'playback':{
          if(tab?.id!==config.tab||!config.active)return{};
          if(!state)await refresh(null,false);
          if(message.binding!==config.binding||message.room!==config.active||message.url!==state.video.url)return{ignored:true};
          if(chosenFrame!==null&&sender.frameId!==chosenFrame&&!message.interacted)return{};
          if(message.interacted&&sender.frameId!==chosenFrame){if(chosenFrame!==null)sendTab(tab.id,{type:'unselect'},{frameId:chosenFrame}).catch(()=>{});chosenFrame=sender.frameId??0;}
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
