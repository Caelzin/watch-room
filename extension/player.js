(() => {
  let applyingUntil=0,selected=null,active=false,announced=false,lastReady=0,lastNotice='',notice,timer;
  const videos=()=>Array.from(document.querySelectorAll('video'));
  function framePath(){
    const path=[];let frame=window;
    try{while(frame!==frame.top){const parent=frame.parent;let index=0;while(index<parent.length&&parent.frames[index]!==frame)index++;path.unshift(index);frame=parent;}}catch{}
    return path.join('.');
  }
  const key=video=>`${framePath()}:${videos().indexOf(video)}`;
  const playerFor=id=>videos().find(video=>key(video)===id);
  const ad=()=>!!document.querySelector('.html5-video-player.ad-showing');
  function send(video,event){
    if(!active||ad()||Date.now()<applyingUntil||!Number.isFinite(video.currentTime))return;
    chrome.runtime.sendMessage({type:'playback',playback:{player:key(video),position:video.currentTime,paused:video.paused,rate:video.playbackRate,event}}).catch(()=>{});
  }
  function ready(){
    if(Date.now()-lastReady<2000)return;lastReady=Date.now();
    chrome.runtime.sendMessage({type:'player-ready'}).catch(()=>{});
  }
  function showAction(message){
    const action=message.action;if(window!==window.top||!action||message.now-action.at>4000)return;
    const id=`${message.room}:${action.version}`;if(lastNotice===id)return;lastNotice=id;
    const labels={play:'запустил видео',pause:'поставил на паузу',seeked:'перемотал видео',ratechange:'изменил скорость',navigate:'выбрал видео'};
    if(!labels[action.type])return;
    notice?.remove();clearTimeout(timer);
    notice=document.createElement('div');notice.textContent=`${action.nick} — ${labels[action.type]}`;
    Object.assign(notice.style,{position:'fixed',top:'18px',left:'50%',transform:'translateX(-50%)',zIndex:'2147483647',padding:'10px 18px',borderRadius:'12px',background:'rgba(0,0,0,.76)',color:'#fff',font:'600 15px/1.4 system-ui,sans-serif',maxWidth:'85vw',overflowWrap:'anywhere',textAlign:'center',pointerEvents:'none',boxShadow:'0 2px 8px #0004'});
    (document.fullscreenElement||document.documentElement).append(notice);timer=setTimeout(()=>notice?.remove(),2200);
  }
  for(const event of ['play','pause','seeked','ratechange'])document.addEventListener(event,e=>{
    if(!(e.target instanceof HTMLVideoElement)||Date.now()<applyingUntil||ad())return;
    if(event==='play'||!selected||!selected.isConnected)selected=e.target;
    if(selected===e.target)send(e.target,event);
  },true);
  for(const event of ['pointerdown','keydown'])document.addEventListener(event,()=>{applyingUntil=0;},true);
  chrome.runtime.onMessage.addListener(message=>{
    if(message.type==='detach'){active=false;selected=null;announced=false;notice?.remove();return;}
    if(message.type!=='apply')return;
    active=true;showAction(message);
    if(ad())return;
    if(!message.video.player){
      const available=videos().find(video=>video.readyState>0);if(available)ready();
      const playing=videos().find(video=>!video.paused&&video.readyState>0);
      const initial=playing||available;
      if(message.source&&initial&&!announced){selected=initial;announced=true;send(initial,'init');}
      return;
    }
    announced=false;
    const video=playerFor(message.video.player);if(!video)return;
    ready();selected=video;
    const target=Math.max(0,message.position),drift=Math.abs(video.currentTime-target),threshold=message.video.paused?0.25:1.0;
    if(drift<=threshold&&video.paused===message.video.paused&&video.playbackRate===message.video.rate)return;
    applyingUntil=Date.now()+500;
    if(drift>threshold&&video.readyState>0)video.currentTime=Math.min(target,Number.isFinite(video.duration)?video.duration:target);
    if(video.playbackRate!==message.video.rate)video.playbackRate=message.video.rate;
    if(message.video.paused&&!video.paused)video.pause();
    if(!message.video.paused&&video.paused)video.play().catch(()=>{});
  });
  if(window===window.top){
    let pending=false,documentKey=crypto.randomUUID();
    try{documentKey=sessionStorage.getItem('watch-room-tab')||documentKey;sessionStorage.setItem('watch-room-tab',documentKey);}catch{}
    async function heartbeat(){
      if(pending)return;pending=true;
      try{const response=await chrome.runtime.sendMessage({type:'tick',key:documentKey});active=!!response?.active;}
      catch{active=false;}finally{pending=false;}
    }
    heartbeat();setInterval(heartbeat,900);
    for(const event of ['pageshow','focus','visibilitychange'])window.addEventListener(event,heartbeat);
  }
})();
