(() => {
  const version=chrome.runtime.getManifest?.().version||'current';
  if(globalThis.__watchRoomPlayerVersion===version)return;
  globalThis.__watchRoomPlayerVersion=version;
  let applyingUntil=0,selected=null,active=false,bound=false,lastInit=0,lastReady=0,lastNotice='',notice,timer,mediaUrl='',roomId='',binding='',metaSignature='',mediaSince=0,lastInput=0;
  const videos=()=>Array.from(document.querySelectorAll('video'));
  function framePath(){
    const path=[];let frame=window;
    try{while(frame!==frame.top){const parent=frame.parent;let index=0;while(index<parent.length&&parent.frames[index]!==frame)index++;path.unshift(index);frame=parent;}}catch{}
    return path.join('.');
  }
  const key=video=>`${framePath()}:${videos().indexOf(video)}`;
  const playerFor=id=>videos().find(video=>key(video)===id);
  const ad=()=>!!document.querySelector('.html5-video-player.ad-showing');
  const cleanTitle=()=>String(document.title||'').replace(/^(?:🟢|⚪|🔴) /u,'');
  function markTab(color){
    if(window!==window.top)return;
    const mark={green:'🟢 ',gray:'⚪ ',red:'🔴 '}[color]||'';
    const title=mark+cleanTitle();if(document.title!==title)document.title=title;
  }
  function localPlayer(hint){
    const exact=playerFor(hint);if(exact?.readyState>0)return exact;
    if(selected?.isConnected&&selected.readyState>0)return selected;
    const score=video=>{const box=video.getBoundingClientRect?.();return (box?.width||video.videoWidth||0)*(box?.height||video.videoHeight||0);};
    return videos().filter(video=>video.readyState>0).sort((a,b)=>score(b)-score(a))[0];
  }
  function metadata(message){
    if(window!==window.top||message.video.title&&message.video.thumbnail)return;
    const url=new URL(message.video.url);
    const meta=name=>document.querySelector(`meta[property="${name}"]`)?.content||'';
    const watch=document.querySelector('ytd-watch-flexy');
    const heading=document.querySelector('ytd-watch-metadata h1')?.textContent?.trim();
    const matchingWatch=!watch||watch.getAttribute('video-id')===url.searchParams.get('v');
    const canonical=document.querySelector('link[rel="canonical"]')?.href;
    let matchingPage=true;
    if(canonical){try{const page=new URL(canonical);matchingPage=page.pathname===url.pathname&&(url.hostname!=='www.youtube.com'||page.searchParams.get('v')===url.searchParams.get('v'));}catch{matchingPage=false;}}
    const committed=matchingPage&&Date.now()-mediaSince>1000;
    const title=(matchingWatch&&committed?(heading||meta('og:title')||cleanTitle()):'').replace(/\s*-\s*YouTube$/i,'').trim();
    const thumbnail=url.hostname==='www.youtube.com'?`https://i.ytimg.com/vi/${encodeURIComponent(url.searchParams.get('v'))}/hqdefault.jpg`:meta('og:image')||videos().find(video=>video.poster)?.poster||'';
    const data={room:roomId,binding,url:mediaUrl,title:title&&!/^(YouTube|Boosty)$/i.test(title)?title:'',thumbnail:url.hostname==='www.youtube.com'||committed?thumbnail:''};
    const signature=JSON.stringify([message.video.url,data]);if(signature===metaSignature)return;metaSignature=signature;
    if(data.title||data.thumbnail)chrome.runtime.sendMessage({type:'metadata',...data}).then(result=>{if(!result?.ok)metaSignature='';}).catch(()=>{metaSignature='';});
  }
  function send(video,event,interacted=false){
    if(!active||ad()||Date.now()<applyingUntil||!Number.isFinite(video.currentTime))return false;
    chrome.runtime.sendMessage({type:'playback',room:roomId,binding,url:mediaUrl,interacted,playback:{player:key(video),position:video.currentTime,paused:video.paused,rate:video.playbackRate,event}}).then(result=>{if(event==='init'&&(!result?.ok||result?.ignored))lastInit=0;}).catch(()=>{if(event==='init')lastInit=0;});return true;
  }
  function ready(){
    if(Date.now()-lastReady<2000)return;lastReady=Date.now();
    chrome.runtime.sendMessage({type:'player-ready',room:roomId,binding,url:mediaUrl}).catch(()=>{});
  }
  function showAction(message){
    const action=message.action;if(window!==window.top||!action||message.now-action.at>4000)return;
    const id=`${message.room}:${action.version}`;if(lastNotice===id)return;lastNotice=id;
    const labels={play:'запустил видео',pause:'поставил на паузу',seeked:'перемотал видео',ratechange:'изменил скорость',navigate:'выбрал видео'};
    if(!labels[action.type])return;
    notice?.remove();clearTimeout(timer);
    notice=document.createElement('div');notice.textContent=`${action.nick}${action.guest?' (гость)':''} — ${labels[action.type]}`;
    Object.assign(notice.style,{position:'fixed',top:'18px',left:'50%',transform:'translateX(-50%)',zIndex:'2147483647',padding:'10px 18px',borderRadius:'12px',background:'rgba(0,0,0,.76)',color:'#fff',font:'600 15px/1.4 system-ui,sans-serif',maxWidth:'85vw',overflowWrap:'anywhere',textAlign:'center',pointerEvents:'none',boxShadow:'0 2px 8px #0004'});
    (document.fullscreenElement||document.documentElement).append(notice);timer=setTimeout(()=>notice?.remove(),2200);
  }
  for(const event of ['play','pause','seeked','ratechange'])document.addEventListener(event,e=>{
    if(!(e.target instanceof HTMLVideoElement)||Date.now()<applyingUntil||ad())return;
    const interacted=Date.now()-lastInput<2000;
    if(!bound&&!interacted)return;
    if((interacted&&event==='play')||!selected||!selected.isConnected)selected=e.target;
    if(selected===e.target)send(e.target,event,interacted);
  },true);
  for(const event of ['pointerdown','keydown'])document.addEventListener(event,()=>{applyingUntil=0;lastInput=Date.now();},true);
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message.type==='detach'){active=false;bound=false;selected=null;lastInit=0;binding='';notice?.remove();markTab(null);return;}
    if(message.type==='unselect'){bound=false;return;}
    if(message.type!=='probe'&&message.type!=='apply')return;
    let position,measuredAt;
    const respond=(phase,synced=false,candidate)=>reply?.({binding:message.binding,phase,synced,candidate,position,measuredAt});
    if(mediaUrl!==message.video.url||roomId!==message.room||binding!==message.binding){mediaUrl=message.video.url;roomId=message.room;binding=message.binding;mediaSince=Date.now();lastInit=0;lastReady=0;applyingUntil=0;bound=false;selected=null;metaSignature='';}
    if(message.type==='probe'){
      if(message.skipTop&&window===window.top)return;
      active=true;markTab(message.connection||'gray');showAction(message);metadata(message);
      if(ad()){respond('ad');return;}
      const video=localPlayer(message.video.player);if(!video){respond(videos().length?'waiting-video':'no-video');return;}
      const box=video.getBoundingClientRect?.();const score=(box?.width||video.videoWidth||0)*(box?.height||video.videoHeight||0);
      const candidate={player:key(video),score};
      if(!message.direct)chrome.runtime.sendMessage({type:'candidate',room:roomId,binding,url:mediaUrl,...candidate}).catch(()=>{});
      respond('player-found',false,candidate);return;
    }
    active=true;bound=true;showAction(message);
    if(ad()){respond('ad');return;}
    const video=localPlayer(message.localPlayer||message.video.player);if(!video){respond('waiting-video');return;}
    selected=video;
    if(Number.isFinite(video.currentTime)){position=video.currentTime;measuredAt=Date.now();}
    if(!message.video.player){
      if(message.source){if(Date.now()-lastInit>=2000&&send(video,'init'))lastInit=Date.now();respond('initializing');return;}
      // If the original publisher disappeared, recover the player binding without changing the room's timing.
      if(Date.now()-lastInit>=2000&&!message.source&&message.now-message.video.at>=3000){
        lastInit=Date.now();chrome.runtime.sendMessage({type:'playback',room:roomId,binding,url:mediaUrl,playback:{player:key(video),position:message.video.position,paused:message.video.paused,rate:message.video.rate,event:'init'}}).then(result=>{if(!result?.ok||result?.ignored)lastInit=0;}).catch(()=>{lastInit=0;});
      }
    }
    else lastInit=0;
    const confirmed=!!message.video.player;
    const acknowledge=()=>{if(confirmed){ready();markTab('green');respond('synced',true);}else respond('initializing');};
    const target=Math.max(0,message.position),drift=Math.abs(video.currentTime-target),threshold=message.video.paused?0.25:1.0;
    if(drift<=threshold&&video.paused===message.video.paused&&video.playbackRate===message.video.rate){acknowledge();return;}
    applyingUntil=Date.now()+500;
    try{
      if(drift>threshold&&video.readyState>0)video.currentTime=Math.min(target,Number.isFinite(video.duration)?video.duration:target);
      if(video.playbackRate!==message.video.rate)video.playbackRate=message.video.rate;
      if(message.video.paused&&!video.paused)video.pause();
      if(!message.video.paused&&video.paused){
        const currentBinding=binding,currentRoom=roomId,currentUrl=mediaUrl;
        video.play().then(()=>{if(bound&&selected===video&&binding===currentBinding&&roomId===currentRoom&&mediaUrl===currentUrl&&!video.paused)acknowledge();else respond('stale');}).catch(()=>respond('autoplay-blocked'));
        return true;
      }
      acknowledge();
    }catch{respond('player-error');}
  });
  if(window===window.top){
    let pending=false,documentKey=crypto.randomUUID();
    try{documentKey=sessionStorage.getItem('watch-room-tab')||documentKey;sessionStorage.setItem('watch-room-tab',documentKey);}catch{}
    async function heartbeat(){
      if(pending)return;pending=true;
      try{const response=await chrome.runtime.sendMessage({type:'tick',key:documentKey});active=!!response?.active;markTab(active?(response.connection||'gray'):null);}
      catch{if(active)markTab('red');}finally{pending=false;}
    }
    heartbeat();setInterval(heartbeat,900);
    for(const event of ['pageshow','focus','visibilitychange'])window.addEventListener(event,heartbeat);
  }
})();
