const $=id=>document.getElementById(id);
let config,state,tab,busy=false,disconnected=false,syncing=false,syncError=false,phase='',memberSignature='',roomSignature='',previewSignature='',settingsOpen=false,editing=false,copyTimer,requestIndex=0,renderedIndex=0;
async function call(type,params={}){
  const index=++requestIndex;
  const result=await chrome.runtime.sendMessage({type,...params});
  if(!result?.ok)throw Error(result?.error||'Расширение недоступно');
  if(index>=renderedIndex){renderedIndex=index;config=result.config||config;state=result.state||null;disconnected=!!result.disconnected;syncing=!!result.syncing;syncError=!!result.syncError;phase=result.phase||'';render();}return result;
}
function room(){return config.rooms.find(item=>item.id===config.active);}
function preview(video){
  let thumbnail=video?.thumbnail||'',title=video?.title||'';
  if(video?.url&&!thumbnail){try{const url=new URL(video.url);if(url.hostname==='www.youtube.com')thumbnail=`https://i.ytimg.com/vi/${encodeURIComponent(url.searchParams.get('v'))}/hqdefault.jpg`;}catch{}}
  const signature=JSON.stringify([video?.url,title,thumbnail]);if(signature===previewSignature)return;previewSignature=signature;
  $('currentMedia').hidden=!video?.url||(!title&&!thumbnail);$('videoTitle').textContent=title||'Текущее видео';
  $('preview').hidden=!thumbnail;if(thumbnail)$('preview').src=thumbnail;else $('preview').removeAttribute('src');
}
$('preview').addEventListener('error',()=>{$('preview').hidden=true;if(!state?.video?.title)$('currentMedia').hidden=true;});
function edit(value){editing=value;$('roomHeading').hidden=value;$('renameForm').hidden=!value;if(value){$('renameName').value=state?.name||room()?.name||'';$('renameName').focus();}}
let guestForm=false;
$('signOut').onclick=()=>run(async()=>{
  if(!confirm('Выйти из endls? Комнаты аккаунта исчезнут с устройства. Несинхронизированные изменения будут потеряны.'))return;
  settingsOpen=guestForm=false;
  await call('logout');
});
$('switchAccount').onclick=$('account').onclick=()=>run(async()=>{guestForm=settingsOpen=false;await call('login');});
$('guest').onclick=()=>{guestForm=true;render();$('nick').focus();};
function render(){
  const signed=!!config.account,guest=!!config.guest&&!signed;
  const choosing=!signed&&!guest;
  $('identity').textContent=signed?config.account:guest?config.nick+' · Гость':'';
  $('settings').hidden=choosing;
  $('preferences').hidden=choosing||!settingsOpen;
  $('switchAccount').hidden=$('signOut').hidden=!signed;
  $('signOut').disabled=$('switchAccount').disabled=config.loginPending;
  $('choices').hidden=signed?!config.expired:guest&&!settingsOpen;
  $('guest').hidden=signed||guest||guestForm;
  $('guest').disabled=$('account').disabled=config.loginPending;
  $('account').textContent=config.loginPending?'Вход…':config.expired?'Войти снова':'Войти через endls';
  $('accountStatus').textContent=config.accountError||(config.expired?'Сеанс истёк. Войдите для синхронизации':'');
  $('accountStatus').hidden=!$('accountStatus').textContent;
  $('forget').textContent=signed?'Убрать на всех устройствах':'Убрать комнату из сохранённых';
  $('nickSettings').hidden=signed||!(guest?settingsOpen:guestForm);
  $('saveNick').textContent=guest?'Сохранить':'Войти';
  if(document.activeElement!==$('nick'))$('nick').value=signed?'':config.nick||config.previousNick||'';
  $('main').hidden=choosing;
  if(choosing)return;
  $('active').hidden=!config.active;
  if(document.activeElement!==$('server'))$('server').value=config.server||'';
  if(config.active){
    $('roomName').textContent=state?.name||room()?.name||'Комната';
    $('connection').dataset.state=disconnected||syncError?'red':syncing?'green':'gray';
    const online=state?.count??0;const waiting={ad:'Реклама', 'waiting-video':'Ожидание загрузки видео', 'no-video':'Поиск видеоплеера', 'autoplay-blocked':'Нажмите Play на видео', 'player-error':'Ошибка видеоплеера',initializing:'Инициализация видео…'}[phase];$('roomStatus').textContent=`${online} онлайн · ${disconnected?'Связь потеряна':syncing?'Синхронизация':waiting|| (syncError?'Плеер не подключён':config.tab!=null?'Подключение видео…':'Просмотр не подключён')}`;
    preview(state?.video);
    // Always permit a fresh server request even while the worker has no cached video.
    $('follow').disabled=false;
    const members=state?.members||[], showDrift=!disconnected&&config.tab!=null;
    const signature=JSON.stringify([showDrift,members]);
    if(signature!==memberSignature){
      memberSignature=signature;
      $('members').replaceChildren();
      for(const member of members){
        const element=document.createElement('div');element.className='member';
        const dot=document.createElement('span');dot.className=`dot${member.online?' online':''}`;dot.title=member.online?'В сети':'Не в сети';
        const label=document.createElement('span');label.textContent=member.nick+(member.id===config.client?' (ты)':'');
        element.append(dot,label);
        if(showDrift&&Number.isFinite(member.drift)){
          const drift=document.createElement('small');drift.className='drift';
          const sign=member.drift<0?'−':member.drift>0?'+':'';
          drift.textContent=`${sign}${Math.abs(member.drift).toLocaleString('ru-RU',{maximumFractionDigits:1})} с`;
          drift.title=member.drift<0?'Отстаёт от вас':member.drift>0?'Опережает вас':'Синхронно с вами';
          element.append(drift);
        }
        if(member.guest!==false){const tag=document.createElement('small');tag.textContent='Гость';element.append(tag);}
        $('members').append(element);
      }
    }
  }else if(editing)edit(false);
  const saved=config.rooms.filter(item=>item.id!==config.active);const signature=JSON.stringify(saved);
  if(signature!==roomSignature){roomSignature=signature;$('rooms').replaceChildren();if(saved.length){const title=document.createElement('h2');title.textContent='Сохранённые комнаты';$('rooms').append(title);}for(const item of saved){const button=document.createElement('button');button.className='secondary';button.textContent=item.name;button.onclick=()=>run(()=>join(item.id));$('rooms').append(button);}}
}
async function run(fn){if(busy)return;busy=true;$('error').hidden=true;try{await fn();}catch(e){$('error').textContent=e.message;$('error').hidden=false;}finally{busy=false;}}
async function current(){[tab]=await chrome.tabs.query({active:true,currentWindow:true});if(!tab)throw Error('Нет текущей вкладки');return{tab:tab.id,url:tab.url};}
const join=async id=>call('join',{id,...await current()});
const isInvite=value=>{try{return /^\/room\/[a-f0-9]{32}\/?$/i.test(new URL(value).pathname);}catch{return false;}};
$('settings').onclick=()=>{settingsOpen=!settingsOpen;render();if(settingsOpen&&!config.account)$('nick').focus();};
$('diagnostics').onclick=()=>run(async()=>{const curr=await current();const result=await chrome.runtime.sendMessage({type:'diagnostics',tab:curr.tab});if(!result?.ok)throw Error(result?.error||'Диагностика недоступна');const text=JSON.stringify(result.diagnostics,null,2);try{await navigator.clipboard.writeText(text);$('diagnostics').textContent='Диагностика скопирована';setTimeout(()=>$('diagnostics').textContent='Скопировать диагностику',2000);}catch{$('diagnosticText').value=text;$('diagnosticText').hidden=false;$('diagnosticText').select();}});
$('saveNick').onclick=()=>run(async()=>{settingsOpen=false;await call('nick',{nick:$('nick').value});if(isInvite(tab?.url))await join(tab.url);});
$('create').onclick=()=>run(async()=>call('create',{name:$('name').value,server:$('server').value.trim(),...await current()}));
$('join').onclick=()=>run(()=>join($('invite').value.trim()));
$('share').onclick=()=>run(async()=>call('share',await current()));
$('shareLink').onclick=()=>run(async()=>{const url=$('videoLink').value.trim();const curr=await current();await call('share',{tab:curr.tab,url});});
$('follow').onclick=()=>run(async()=>call('follow',await current()));
$('copy').onclick=()=>run(async()=>{await navigator.clipboard.writeText(`${room().server}/room/${config.active}`);$('copyNotice').hidden=false;clearTimeout(copyTimer);copyTimer=setTimeout(()=>$('copyNotice').hidden=true,2200);});
$('leave').onclick=()=>run(()=>call('leave'));
$('rename').onclick=()=>edit(true);
$('renameCancel').onclick=()=>edit(false);
$('renameSave').onclick=()=>run(async()=>{await call('rename',{name:$('renameName').value});edit(false);});
$('forget').onclick=()=>run(async()=>{await call('forget');edit(false);});
for(const [input,button] of [['nick','saveNick'],['invite','join'],['videoLink','shareLink'],['renameName','renameSave']])$(input).addEventListener('keydown',event=>{if(event.key==='Enter')$(button).click();if(event.key==='Escape'&&input==='renameName')edit(false);});
run(async()=>{await current();await call('status');if(isInvite(tab.url))$('invite').value=tab.url;});
setInterval(()=>{if(!busy&&config)call('status').catch(()=>{});},1000);
