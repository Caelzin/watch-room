const $=id=>document.getElementById(id);
let config,state,tab,busy=false,disconnected=false,syncing=false,syncError=false,memberSignature='',roomSignature='';
async function call(type,params={}){
  const result=await chrome.runtime.sendMessage({type,...params});
  if(!result?.ok)throw Error(result?.error||'Расширение недоступно');
  config=result.config||config;state=result.state||null;disconnected=!!result.disconnected;syncing=!!result.syncing;syncError=!!result.syncError;render();return result;
}
function room(){return config.rooms.find(item=>item.id===config.active);}
function render(){
  if(document.activeElement!==$('nick'))$('nick').value=config.nick||'';
  $('main').hidden=!config.nick;
  $('status').textContent=config.nick?'':'Введите ник, чтобы начать';
  if(!config.nick)return;
  $('active').hidden=!config.active;
  if(document.activeElement!==$('server'))$('server').value=config.server||'';
  if(config.active){
    const name=state?.name||room()?.name||'Комната';$('roomName').textContent=name;
    $('connection').dataset.state=disconnected||syncError?'red':syncing?'green':'gray';
    const online=state?.count??0;$('roomStatus').textContent=`${online} онлайн · ${disconnected?'Связь потеряна':syncError?'Плеер не подключён':syncing?'Синхронизация':config.tab!=null?'Подключение видео…':'Просмотр не подключён'}`;
    $('follow').disabled=!state?.video;
    const members=state?.members||[];const signature=JSON.stringify(members);
    if(signature!==memberSignature){
      memberSignature=signature;$('members').replaceChildren();
      for(const member of members){const element=document.createElement('div');element.className='member';const dot=document.createElement('span');dot.className=`dot${member.online?' online':''}`;dot.title=member.online?'В сети':'Не в сети';const label=document.createElement('span');label.textContent=member.nick+(member.id===config.client?' (ты)':'');element.append(dot,label);$('members').append(element);}
    }
  }
  const saved=config.rooms.filter(item=>item.id!==config.active);const signature=JSON.stringify(saved);
  if(signature!==roomSignature){roomSignature=signature;$('rooms').replaceChildren();if(saved.length){const title=document.createElement('h2');title.textContent='Сохранённые комнаты';$('rooms').append(title);}for(const item of saved){const button=document.createElement('button');button.className='secondary';button.textContent=item.name;button.onclick=()=>run(()=>join(item.id));$('rooms').append(button);}}
}
async function run(fn){if(busy)return;busy=true;$('error').hidden=true;try{await fn();}catch(e){$('error').textContent=e.message;$('error').hidden=false;}finally{busy=false;}}
const current=()=>({tab:tab.id,url:tab.url});
const join=id=>call('join',{id,...current()});
const isInvite=value=>{try{return /^\/room\/[a-f0-9]{32}\/?$/i.test(new URL(value).pathname);}catch{return false;}};
$('saveNick').onclick=()=>run(async()=>{await call('nick',{nick:$('nick').value});if(isInvite(tab.url))await join(tab.url);});
$('create').onclick=()=>run(()=>call('create',{name:$('name').value,server:$('server').value.trim(),...current()}));
$('join').onclick=()=>run(()=>join($('invite').value.trim()));
$('share').onclick=()=>run(()=>call('share',current()));
$('shareLink').onclick=()=>run(()=>call('share',{tab:tab.id,url:$('videoLink').value.trim()}));
$('follow').onclick=()=>run(()=>call('follow',current()));
$('copy').onclick=()=>run(async()=>{await navigator.clipboard.writeText(`${room().server}/room/${config.active}`);$('status').textContent='Приглашение скопировано';});
$('leave').onclick=()=>run(()=>call('leave'));
$('rename').onclick=()=>{$('renameForm').hidden=!$('renameForm').hidden;if(!$('renameForm').hidden){$('renameName').value=state?.name||room()?.name||'';$('renameName').focus();}};
$('renameSave').onclick=()=>run(async()=>{await call('rename',{name:$('renameName').value});$('renameForm').hidden=true;});
for(const [input,button] of [['nick','saveNick'],['invite','join'],['videoLink','shareLink'],['renameName','renameSave']])$(input).addEventListener('keydown',event=>{if(event.key==='Enter')$(button).click();});
run(async()=>{[tab]=await chrome.tabs.query({active:true,currentWindow:true});await call('status');if(isInvite(tab.url))$('invite').value=tab.url;});
setInterval(()=>{if(!busy&&config)call('status').catch(()=>{});},1000);
