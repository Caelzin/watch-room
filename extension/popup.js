const $=id=>document.getElementById(id);
let config,state,tab,busy=false;
async function call(type,params={}){
  const result=await chrome.runtime.sendMessage({type,...params});
  if(!result?.ok) throw Error(result?.error||'Расширение недоступно');
  config=result.config||config; state=result.state||null; render();
}
function render(){
  $('active').style.display=config.active?'grid':'none';
  $('status').textContent=config.active?`${config.rooms.find(r=>r.id===config.active)?.name||'Комната'}${state?` · ${state.count} участников`:''}`:config.server?'Выберите комнату':'Укажите адрес сервера';
  $('server').value=config.server||'';
  $('create').disabled=!config.server;
  $('join').disabled=!config.server;
  if(!config.server) document.querySelector('details').open=true;
  $('rooms').replaceChildren();
  if(config.rooms.length){const title=document.createElement('strong');title.textContent='Сохранённые комнаты';$('rooms').append(title);}
  for(const room of config.rooms){const button=document.createElement('button');button.className='secondary';button.textContent=room.name;button.onclick=()=>run(()=>join(room.id));$('rooms').append(button);}
}
async function run(fn){if(busy)return;busy=true;$('error').textContent='';try{await fn();}catch(e){$('error').textContent=e.message;}finally{busy=false;}}
const current=()=>({tab:tab.id,url:tab.url});
const join=id=>call('join',{id,...current()});
$('create').onclick=()=>run(()=>call('create',{name:$('name').value,...current()}));
$('join').onclick=()=>run(()=>join($('invite').value.trim()));
$('share').onclick=()=>run(()=>call('share',current()));
$('copy').onclick=()=>run(async()=>{await navigator.clipboard.writeText(`${config.server}/room/${config.active}`);$('status').textContent='Ссылка скопирована';});
$('leave').onclick=()=>run(()=>call('leave'));
$('save').onclick=()=>run(()=>call('server',{server:$('server').value}));
run(async()=>{[tab]=await chrome.tabs.query({active:true,currentWindow:true});await call('status');const prefix=`${config.server}/room/`;if(tab.url?.startsWith(prefix))$('invite').value=tab.url;});
