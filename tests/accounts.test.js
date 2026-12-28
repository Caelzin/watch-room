import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAccounts} from '../server/accounts.js';

const extensionId='nkhdhdmodakbfomkdkjjaeolhgbnlbha';

test('manifest key retains the published extension ID',()=>{
  const {key}=JSON.parse(readFileSync(new URL('../extension/manifest.json',import.meta.url),'utf8'));
  const digest=createHash('sha256').update(Buffer.from(key,'base64')).digest('hex');
  const id=digest.slice(0,32).replace(/./g,digit=>'abcdefghijklmnop'[parseInt(digit,16)]);
  assert.equal(id,extensionId);
});

test('endls callback, replay rejection, persistent cross-device rooms and logout',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'watch-account-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const issuer='https://issuer.example',id='a'.repeat(32);
  const flow='c'.repeat(32);
  const env={WATCH_ROOM_OIDC_ISSUER:issuer,WATCH_ROOM_OIDC_CLIENT_ID:'watch',WATCH_ROOM_OIDC_CLIENT_SECRET:'fixture',WATCH_ROOM_EXTENSION_IDS:extensionId};
  const {login,sync}=createAccounts(dir,env);
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  let nonce,sub;
  t.mock.method(globalThis,'fetch',async url=>{
    const path=new URL(url).pathname;
    if(path==='/.well-known/openid-configuration')return Response.json({issuer,authorization_endpoint:issuer+'/auth',token_endpoint:issuer+'/token',jwks_uri:issuer+'/keys'});
    if(path==='/keys')return Response.json({keys:[publicKey.export({format:'jwk'})]});
    assert.equal(path,'/token');
    const iat=Math.floor(Date.now()/1000);
    const payload=encode({alg:'RS256'})+'.'+encode({iss:issuer,aud:'watch',preferred_username:'brok',iat,exp:iat+60,sub,nonce});
    const id_token=payload+'.'+sign('sha256',Buffer.from(payload),privateKey).toString('base64url');
    return Response.json({id_token,access_token:'test',token_type:'Bearer'});
  });
  async function visit(path,cookie){
    const res={setHeader(){},writeHead(status,headers){Object.assign(this,{status,headers});},end(){}};
    await login(new URL(path,'https://watch.endls.ru'),{method:'GET',headers:{cookie}},res);
    return res;
  }
  async function authorize(subject){
    const start=await visit('/sso/login?extension='+extensionId);
    assert.equal(start.status,302);
    assert.equal(start.headers.Location,issuer+'/sign-in/?app=watch-room');
    const cookie=start.headers['Set-Cookie'].split(';')[0];
    const hint=subject==='one'?'&account=brok':'';
    const picked=await visit('/sso/login?flow='+flow+hint,cookie);
    const params=new URL(picked.headers.Location).searchParams;
    assert.equal(params.get('login_hint'),hint?'brok':null);
    assert.equal(params.get('prompt'),hint?null:'login');
    nonce=params.get('nonce');sub=subject;
    const callback='/sso/callback?code=test&state='+params.get('state');
    assert.equal((await visit(callback)).status,400);
    const result=await visit(callback,cookie);
    assert.equal(result.status,302);
    assert.equal((await visit(callback,cookie)).status,400);
    assert.equal(result.headers.Location,issuer+'/sign-in/?app=watch-room#flow='+flow+'&account=brok');
    assert.equal((await visit('/sso/finish')).status,400);
    const finish=await visit('/sso/finish',cookie);
    assert.equal((await visit('/sso/finish',cookie)).status,400);
    const redirect=new URL(finish.headers.Location);
    assert.equal(redirect.origin,'https://'+extensionId+'.chromiumapp.org');
    return 'Bearer '+redirect.hash.slice(1);
  }
  const start=await visit('/sso/login?extension='+extensionId);
  const cookie=start.headers['Set-Cookie'].split(';')[0];
  const pick=await visit('/sso/login?flow='+flow+'&account=another',cookie);
  async function complete(response){
    const params=new URL(response.headers.Location).searchParams;
    nonce=params.get('nonce');sub='one';
    return visit('/sso/callback?code=test&state='+params.get('state'),cookie);
  }
  const retry=await complete(pick);
  assert.equal(new URL(retry.headers.Location).searchParams.get('prompt'),'login');
  assert.equal((await complete(retry)).status,400);
  assert.equal((await visit('/sso/finish',cookie)).status,400);
  const first=await authorize('one'),second=await authorize('one'),other=await authorize('two');
  assert.equal(createAccounts(dir,env).identity(first),'brok');
  assert.equal(createAccounts(dir,env).identity(undefined),null);
  const room={id,server:'https://rooms.example',name:'Test'};
  const add={changes:[{...room,action:'add',device:id,seq:1}]};
  assert.equal(sync(null,add)[0],401);
  sync(first,add);sync(first,add);
  const restarted=createAccounts(dir,env);
  assert.deepEqual(restarted.sync(second,{changes:[]})[1].rooms,[room]);
  assert.deepEqual(sync(other,{changes:[]})[1].rooms,[]);
  sync(second,{changes:[{id,action:'remove',device:'b'.repeat(32),seq:1}]});
  assert.deepEqual(sync(first,add)[1].rooms,[]);
  assert.deepEqual(sync(first,{changes:[{...room,action:'rename',device:id,seq:2}]})[1].rooms,[]);
  sync(first,{logout:true});
  assert.equal(sync(first,add)[0],401);
});
