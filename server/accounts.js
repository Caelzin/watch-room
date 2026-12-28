import * as oidc from 'openid-client';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const callback='https://watch.endls.ru/sso/callback';
const hash=value=>createHash('sha256').update(value).digest('hex');
const random=()=>randomBytes(32).toString('hex');
function read(file){
  try{return JSON.parse(readFileSync(file,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
}
function save(file,value){
  writeFileSync(file+'.tmp',JSON.stringify(value),{mode:0o600});
  renameSync(file+'.tmp',file);
}
export function createAccounts(data,env=process.env){
  const pending=new Map();
  const issuer=env.WATCH_ROOM_OIDC_ISSUER;
  const ids=(env.WATCH_ROOM_EXTENSION_IDS||'').split(',').map(id=>id.trim());
  async function authorize(attempt,forced){
    const state=oidc.randomState(),nonce=oidc.randomNonce(),verifier=oidc.randomPKCECodeVerifier();
    Object.assign(attempt,{state,nonce,verifier,forced});
    const params={redirect_uri:callback,scope:'openid profile',state,nonce,
      code_challenge_method:'S256',code_challenge:await oidc.calculatePKCECodeChallenge(verifier)};
    if(attempt.hint)params.login_hint=attempt.hint;
    if(forced)params.prompt='login';
    return oidc.buildAuthorizationUrl(attempt.client,params);
  }
  async function login(url,req,res){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    const fail=()=>{res.writeHead(400);res.end('Endls login failed. Please retry from Watch Room.');};
    try{
      if(req.method!=='GET'||!issuer)return fail();
      const picker=new URL('/sign-in/?app=watch-room',issuer);
      const cookie=req.headers.cookie?.match(/(?:^|;\s*)__Host-watch=([a-f0-9]{64})(?:;|$)/)?.[1];
      const redirect=(target,headers={})=>res.writeHead(302,{Location:String(target),...headers});
      for(const [key,item] of pending)if(item.until<Date.now())pending.delete(key);
      if(url.pathname==='/sso/login'&&url.searchParams.has('extension')){
        const id=url.searchParams.get('extension');
        if(!/^[a-p]{32}$/.test(id)||!ids.includes(id)||pending.size>=512)return fail();
        const browser=random();
        pending.set(browser,{id,until:Date.now()+300000});
        redirect(picker,{'Set-Cookie':'__Host-watch='+browser+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=300'});
      }else{
        const attempt=pending.get(cookie);
        if(!attempt)return fail();
        if(url.pathname==='/sso/login'){
          const flow=url.searchParams.get('flow'),hint=url.searchParams.get('account');
          if(attempt.flow||!/^[a-f0-9]{32}$/.test(flow)||hint&&(!hint.trim()||hint.length>160))return fail();
          attempt.flow=flow;
          attempt.hint=hint;
          attempt.client=await oidc.discovery(new URL(issuer),env.WATCH_ROOM_OIDC_CLIENT_ID,env.WATCH_ROOM_OIDC_CLIENT_SECRET);
          oidc.enableNonRepudiationChecks(attempt.client);
          redirect(await authorize(attempt,!hint));
        }else if(url.pathname==='/sso/finish'){
          if(!attempt.token)return fail();
          pending.delete(cookie);
          redirect('https://'+attempt.id+'.chromiumapp.org/#'+attempt.token,{'Set-Cookie':'__Host-watch=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'});
        }else{
          if(!attempt.state||attempt.state!==url.searchParams.get('state'))return fail();
          const expectedState=attempt.state;
          delete attempt.state;
          const tokens=await oidc.authorizationCodeGrant(attempt.client,new URL(callback+url.search),{
            expectedState,expectedNonce:attempt.nonce,pkceCodeVerifier:attempt.verifier,idTokenExpected:true
          });
          const {iss,sub,preferred_username:label}=tokens.claims();
          if(typeof label!=='string'||!label.trim())return fail();
          if(attempt.hint&&label!==attempt.hint){
            if(attempt.forced)return fail();
            redirect(await authorize(attempt,true));
          }else{
            const user=hash(JSON.stringify([iss,sub]));
            attempt.token=random();
            save(join(data,'session-'+hash(attempt.token)+'.json'),{user,label,until:Date.now()+30*86400000});
            picker.hash=new URLSearchParams({flow:attempt.flow,account:label}).toString();
            redirect(picker);
          }
        }
      }
      res.end();
    }catch{fail();}
  }
  function readSession(auth){
    const token=auth?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const file=token&&join(data,'session-'+hash(token)+'.json');
    const session=file&&read(file);
    return {file,session};
  }
  function identity(auth){
    const {session}=readSession(auth);
    return session&&session.until>Date.now()?session.label:null;
  }
  function sync(auth,input){
    const {file,session}=readSession(auth);
    if(!session)return [401,{}];
    if(input.logout||session.until<=Date.now()){
      unlinkSync(file);
      return [input.logout?200:401,{}];
    }
    const path=join(data,'account-'+session.user+'.json');
    const {rooms,cursors}=read(path)||{rooms:[],cursors:{}};
    if(!Array.isArray(input.changes))return [400,{}];
    for(const change of input.changes){
      const {id,server,name,action,device,seq}=change||{};
      if(typeof device!=='string'||!/^[a-f0-9]{32}$/.test(device)||!Number.isSafeInteger(seq)||seq<1)return [400,{}];
      if(seq<=(cursors[device]||0))continue;
      cursors[device]=seq;
      if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))return [400,{}];
      const index=rooms.findIndex(item=>item.id===id);
      if(action==='remove'){
        if(index>=0)rooms.splice(index,1);
        continue;
      }
      if(!['add','rename'].includes(action)||typeof server!=='string'||server.length>512||!/^https?:\/\//.test(server)||!URL.canParse(server)||new URL(server).origin!==server||typeof name!=='string')return [400,{}];
      if(index<0&&action==='add')rooms.unshift({id,server,name:name.slice(0,80)});
      if(index>=0&&rooms[index].server===server&&action==='rename')rooms[index].name=name.slice(0,80);
    }
    if(input.changes.length)save(path,{rooms,cursors});
    return [200,{user:session.user,label:session.label,rooms}];
  }
  return {login,sync,identity};
}
