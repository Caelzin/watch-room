(() => {
  let applyingUntil=0, selected=null, active=false, announced=false;
  const videos=()=>Array.from(document.querySelectorAll('video'));
  function framePath(){
    const path=[];let frame=window;
    try{while(frame!==frame.top){const parent=frame.parent;let index=0;while(index<parent.length && parent.frames[index]!==frame)index++;path.unshift(index);frame=parent;}}catch{}
    return path.join('.');
  }
  const key=video=>`${framePath()}:${videos().indexOf(video)}`;
  const playerFor=id=>videos().find(video=>key(video)===id);
  const ad=()=>!!document.querySelector('.html5-video-player.ad-showing');
  function send(video) {
    if (!active||ad()||Date.now()<applyingUntil||!Number.isFinite(video.currentTime))return;
    chrome.runtime.sendMessage({type:'playback',playback:{player:key(video),position:video.currentTime,paused:video.paused,rate:video.playbackRate}}).catch(()=>{});
  }
  for(const event of ['play','pause','seeked','ratechange']) document.addEventListener(event,e=>{
    if (!(e.target instanceof HTMLVideoElement)||Date.now()<applyingUntil||ad())return;
    if(event==='play'||!selected||!selected.isConnected)selected=e.target;
    if(selected===e.target)send(e.target);
  },true);
  for(const event of ['pointerdown','keydown']) document.addEventListener(event,()=>{applyingUntil=0;},true);
  chrome.runtime.onMessage.addListener(message=>{
    if(message.type!=='apply')return;
    active=true;
    if(ad())return;
    if(!message.video.player){
      const playing=videos().find(video=>!video.paused&&video.readyState>0);
      if(playing&&!announced){selected=playing;announced=true;send(playing);}
      return;
    }
    announced=false;
    const video=playerFor(message.video.player);
    if(!video)return;
    selected=video;
    const target=Math.max(0,message.position);
    const drift=Math.abs(video.currentTime-target);
    const threshold=message.video.paused?0.25:1.0;
    if(drift<=threshold&&video.paused===message.video.paused&&video.playbackRate===message.video.rate)return;
    applyingUntil=Date.now()+500;
    if(drift>threshold&&video.readyState>0)video.currentTime=Math.min(target,Number.isFinite(video.duration)?video.duration:target);
    if(video.playbackRate!==message.video.rate)video.playbackRate=message.video.rate;
    if(message.video.paused&&!video.paused)video.pause();
    if(!message.video.paused&&video.paused)video.play().catch(()=>{});
  });
  if(window===window.top){
    let pending=false;
    setInterval(async()=>{
      if(pending)return;pending=true;
      try{const response=await chrome.runtime.sendMessage({type:'tick'});active=!!response?.active;}
      catch{active=false;}finally{pending=false;}
    },800);
  }
})();
