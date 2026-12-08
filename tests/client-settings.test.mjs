import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createApi, createGate, assertSuccess, publicResult, errorDetail, componentReady, componentState, formPatch, draftFrom, parseObject, containsSecret, redactSubmitted, screenshotPoint, imageSource, loginLink, personaCatalog, updatePersonaCard } from '../client/core.mjs';
import { FIELD_GROUPS, BRIDGE_CREDENTIAL_FIELDS, ACTIONS } from '../client/schema.mjs';
import { DICTIONARIES } from '../client/copy.mjs';
import { STYLE } from '../client/style.mjs';
const source = await readFile(new URL('../client/page.mjs',import.meta.url),'utf8');
const entry = await readFile(new URL('../client/index.js',import.meta.url),'utf8');
const routes = JSON.parse(await readFile(new URL('../client/routes.json',import.meta.url),'utf8'));
const manifest = JSON.parse(await readFile(new URL('../channels/social/UI-ACTIONS.json',import.meta.url),'utf8'));
const response = (value, status=200) => ({ok:status<400,status,json:async()=>value});

test('relative authenticated status/action requests preserve a mounted Host path',async()=>{
  const calls=[];
  const api=createApi(async(input,init)=>{calls.push({input,init});return response({ok:true});});
  await api.status();
  await api.action('native','weixin.login.verify',{attempt:'a',value:'1234'});
  assert.equal(calls[0].input,'api/one-fish/status');
  assert.equal(new URL(calls[0].input,'https://example.test/dsh/').pathname,'/dsh/api/one-fish/status');
  assert.equal(calls[1].input,'api/one-fish/action');
  assert.equal(calls[1].init.credentials,'same-origin');
  assert.equal(calls[1].init.cache,'no-store');
  assert.deepEqual(JSON.parse(calls[1].init.body),{target:'native',action:'weixin.login.verify',args:{attempt:'a',value:'1234'}});
  api.dispose();
});

test('HTTP 200 ok:false preserves specific service error',async()=>{
  const api=createApi(async()=>response({ok:false,error:{code:'LOGIN_FAILED',message:'Specific login reason'}}));
  await assert.rejects(api.action('native','weixin.login.start'),error=>error.code==='LOGIN_FAILED'&&error.message==='Specific login reason');
});

test('nested original social and bridge failures do not become success',()=>{
  for(const value of [{ok:true,result:{ok:false,error:'Bad websocket'}},{ok:true,value:{ok:false,error:{code:'BAD_ARGUMENT',message:'Invalid slot'}}},{ok:true,value:{phase:'error',errorCode:'LOGIN_FAILED'}},{ok:true,state:'error',error:{code:'WEIXIN_LOGIN_FAILED',message:'Try again'}}]) assert.throws(()=>assertSuccess(value));
  assert.equal(assertSuccess({ok:true,value:{state:'offline'}}).value.state,'offline');
  assert.deepEqual(errorDetail({ok:false,code:'SOCIAL_OFFLINE'}),{code:'SOCIAL_OFFLINE',message:''});
});

test('HTTP failure and invalid JSON produce explicit errors',async()=>{
  await assert.rejects(createApi(async()=>response({ok:false,error:{code:'SERVICE_UNAVAILABLE',message:'Missing service'}},503)).status(),{code:'SERVICE_UNAVAILABLE'});
  await assert.rejects(createApi(async()=>({ok:true,json:async()=>{throw new Error('bad')}})).status(),{code:'INVALID_RESPONSE'});
  assert.throws(()=>assertSuccess('ok'),{code:'INVALID_RESPONSE'});
  assert.throws(()=>assertSuccess({value:1}),{code:'INVALID_RESPONSE'});
});

test('all read requests are aborted on disposal, including POST read actions',async()=>{
  const signals=[];
  const api=createApi((input,init)=>new Promise((resolve,reject)=>{signals.push(init.signal);init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});}));
  const tasks=[api.status(),api.action('memory','config.get'),api.action('native','weixin.login.poll',{attempt:'a'}),api.action('bridge','list'),api.action('social','request',{method:'GET',path:'/channels/state'})];
  assert.equal(signals.length,5);
  api.dispose();
  const outcomes=await Promise.allSettled(tasks);
  assert.ok(signals.every(signal=>signal.aborted));
  assert.ok(outcomes.every(item=>item.status==='rejected'&&item.reason.name==='AbortError'));
  await assert.rejects(api.status(),{code:'DISPOSED'});
});

test('pending gate blocks duplicate clicks before a React state update',async()=>{
  const gate=createGate();let complete;let calls=0;
  const first=gate.run(()=>{calls++;return new Promise(resolve=>{complete=resolve;});});
  assert.equal(gate.pending,true);
  await assert.rejects(gate.run(()=>{calls++;}),{code:'ACTION_PENDING'});
  assert.equal(calls,1);complete('done');assert.equal(await first,'done');assert.equal(gate.pending,false);
  await assert.rejects(gate.run(()=>{throw new Error('failure');}));assert.equal(gate.pending,false);
});

test('credential inputs are never populated from config or output',()=>{
  const values=draftFrom(FIELD_GROUPS.onebot,{wsUrl:'ws://localhost:3001',accessToken:'private',privateAllowList:['a']});
  assert.equal(Object.hasOwn(values,'accessToken'),false);
  const result=publicResult({ok:true,appSecret:'a',nested:{cookie:'b',qr:'data:image/png;base64,YQ==',image:'data:image/jpeg;base64,YQ==',count:2},message:'BDUSS=hidden'});
  assert.equal(JSON.stringify(result).includes('private'),false);
  assert.deepEqual(result.nested,{count:2});
  assert.equal(result.message,'[redacted]');
  for(const list of Object.values(BRIDGE_CREDENTIAL_FIELDS)) assert.ok(list.every(field=>field.secret===true));
  assert.match(source,/type: spec.secret \? 'password'/);
  for(const name of ['setSecret','setCookie','setCode','setCredentials']) assert.ok(source.includes(`${name}('')`) || source.includes(`${name}({})`));
});

test('errors redact the exact submitted credential even without a label',async()=>{
  const api=createApi(async()=>response({ok:false,error:{code:'BAD_CREDENTIAL',message:'Credential was plain-secret'}}));
  await assert.rejects(api.action('native','qqbot.secret.set',{value:'plain-secret'}),error=>error.message==='Credential was [redacted]');
  assert.equal(redactSubmitted('server echoed abc',{credentials:{appSecret:'abc'}}),'server echoed [redacted]');
});

test('typed form values match controller contracts and retain false/zero',()=>{
  assert.deepEqual(formPatch(FIELD_GROUPS.memory,{learningEnabled:'false',maxDailyCalls:'0'}),{learningEnabled:false,maxDailyCalls:0});
  assert.deepEqual(formPatch(FIELD_GROUPS.douyin,{'browser.kind':'chrome','browse.perDay':'4',allowList:'A\nB,C'}),{browser:{kind:'chrome'},browse:{perDay:4},allowList:['A','B','C']});
  assert.deepEqual(formPatch(FIELD_GROUPS.weixin,{allowFrom:'',agentPreset:''}),{allowFrom:[],agentPreset:''});
  assert.deepEqual(formPatch(FIELD_GROUPS.weixin,{}),{});
  assert.throws(()=>formPatch(FIELD_GROUPS.memory,{contextChars:'399'}),{code:'INVALID_NUMBER'});
  assert.throws(()=>formPatch(FIELD_GROUPS.memory,{maxRecall:'1.5'}),{code:'INVALID_NUMBER'});
  assert.deepEqual(draftFrom(FIELD_GROUPS.memory,{learningEnabled:false}),{learningEnabled:'false'});
  assert.match(source,/wrap: patch => \(\{patch\}\)/);
  assert.match(source,/action:'weixin.configure'/);
  assert.match(source,/action:'qqbot.configure'/);
  assert.match(source,/config,credentials:values/);
});

test('missing service stays disabled even when a status object exists',()=>{
  const state={ok:true,components:{native:{ready:false,status:{mounted:true}},memory:{ready:true,status:{state:'ready'}}}};
  assert.equal(componentReady(state,'native'),false);assert.equal(componentReady(state,'memory'),true);
  assert.equal(componentReady(null,'memory'),false);assert.equal(componentState(state,'memory').state,'ready');
  assert.match(source,/target && !app\.ready\(target\)/);
});

test('advanced route directory exactly covers all 151 migrated endpoints',()=>{
  assert.equal(routes.length,151);assert.equal(routes.length,manifest.endpoints.length);
  assert.deepEqual(routes.map(route=>route.path),manifest.endpoints.map(route=>route.path));
  assert.ok(routes.every(route=>['GET','POST','PUT','DELETE'].includes(route.method)));
  assert.equal(new Set(routes.map(route=>`${route.method} ${route.path}`)).size,routes.length);
  assert.ok(ACTIONS.social.includes('request'));assert.ok(ACTIONS.tieba.includes('actions'));
  assert.match(source,/routes\.filter/);assert.match(source,/advanced\.loadActions/);
});

test('advanced JSON validates objects and directs secrets to password forms',()=>{
  assert.deepEqual(parseObject('{"enabled":false}'),{enabled:false});
  assert.throws(()=>parseObject('[]'),{code:'OBJECT_REQUIRED'});assert.throws(()=>parseObject('{'),{code:'INVALID_JSON'});
  assert.equal(containsSecret({nested:{appSecret:'x'}}),true);assert.equal(containsSecret({patch:{enabled:false}}),false);
  assert.match(source,/containsSecret\(parsed\)/);
});

test('screenshots only accept data images and coordinate scaling stays within bounds',()=>{
  const event={clientX:110,clientY:70,currentTarget:{getBoundingClientRect:()=>({left:10,top:20,width:200,height:100})}};
  assert.deepEqual(screenshotPoint(event,1000,500),{x:500,y:250});
  assert.equal(imageSource('data:image/jpeg;base64,YQ=='),'data:image/jpeg;base64,YQ==');
  assert.equal(imageSource('https://remote.example/track.png'),null);assert.equal(imageSource('data:image/svg+xml;base64,YQ=='),null);
  assert.equal(loginLink('javascript:alert(1)'),null);assert.equal(loginLink('https://name:pass@example.test'),null);
  assert.equal(loginLink('https://example.test/qr'),'https://example.test/qr');
});

test('all field, option, tab and literal visible text keys exist in both locales',async()=>{
  assert.deepEqual(Object.keys(DICTIONARIES.en).sort(),Object.keys(DICTIONARIES.zh).sort());
  for(const locale of ['en','zh']) {
    const {meta,...dict}=JSON.parse(await readFile(new URL(`../locale/${locale}.json`,import.meta.url),'utf8'));
    assert.deepEqual(dict,DICTIONARIES[locale]);assert.deepEqual(meta,{title:DICTIONARIES[locale]['meta.title'],description:DICTIONARIES[locale]['meta.description']});
    assert.ok(DICTIONARIES[locale]['meta.title']);assert.ok(DICTIONARIES[locale]['meta.description']);
    for(const group of [...Object.values(FIELD_GROUPS),...Object.values(BRIDGE_CREDENTIAL_FIELDS)]) for(const field of group) {assert.ok(DICTIONARIES[locale][`field.${field.name}`],field.name);for(const value of field.options||[])assert.ok(DICTIONARIES[locale][`option.${value}`],value);}
    for(const [,key] of source.matchAll(/\bt\('([^']+)'/g)) assert.ok(DICTIONARIES[locale][key],`${locale}:${key}`);
  }
});

test('component styles use only alias theme tokens with no global DOM or old UI',()=>{
  const tokens=[...STYLE.matchAll(/var\((--[^,)]+)/g)].map(match=>match[1]);assert.ok(tokens.length>20);assert.ok(tokens.every(token=>token.startsWith('--dsw-alias-')));
  assert.doesNotMatch(STYLE,/#(?:[0-9a-f]{3}){1,2}\b|rgba?\(|hsla?\(/i);
  assert.doesNotMatch(entry,/iframe|dangerouslySetInnerHTML|document\.body|createRoot|react-dom|https:\/\/.*(?:react|cdn)/i);
  assert.doesNotMatch(entry,/require\(['"]@deepseek-ai\/dsh-client/);
  assert.match(source,/h\('style',null,style\)/);
  assert.doesNotMatch(source,/setInterval\(/);
});

test('real React ModuleLoader factory registers exactly one settings section and makes no action calls',()=>{
  const require=createRequire(import.meta.url);
  const React=require('react');
  let definition;const effects=[];const registrations=[];
  vm.runInNewContext(entry,{window:{__ModuleLoader__:{load:value=>{definition=value;}}},AbortController,URL,console});
  assert.equal(definition.id,'@local/dsh-one-fish');
  const plugin=definition.factory(id=>{assert.equal(id,'react');return React;});
  assert.deepEqual(Array.from(plugin.inject),['slots','locale']);
  const ctx={effect(fn){const result=fn();if(typeof result==='function')effects.push(result);},locale:{register(ns,dict){assert.equal(ns,'one-fish');assert.equal(dict.en.title,'One Fish');return()=>{};},bind(){return key=>DICTIONARIES.en[key]||key;}},slots:{inject(name,fn){assert.equal(name,'settings.section');return fn();},register(options,component){registrations.push({options,component});return()=>{};}}};
  plugin.apply(ctx);assert.equal(registrations.length,1);assert.equal(registrations[0].options.id,'one-fish');assert.equal(registrations[0].options.locale,'one-fish');assert.equal(registrations[0].options.label(),'One Fish');assert.equal(typeof registrations[0].component,'function');
  effects.forEach(dispose=>dispose());
  // Components are intentionally not rendered: no browser or custom React/DOM renderer is used.
});


test('empty-environment persona offers templates and preserves complete cards on edit',()=>{
  const card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'Fish',description:'Original',system_prompt:'Keep',extensions:{fish_soul:{template:'fish'}}}};
  const view=personaCatalog({ok:true,result:{ok:true,current:{card:null},templates:[{id:'fish',title:'Fish',card}]}});
  assert.equal(view.card,null);assert.equal(view.templates.length,1);
  const edited=updatePersonaCard(view.templates[0].card,{description:'Edited'});
  assert.equal(edited.data.system_prompt,'Keep');assert.equal(edited.data.description,'Edited');assert.equal(edited.data.extensions.fish_soul.template,'fish');assert.equal(card.data.description,'Original');
  assert.match(source,/persona\.empty/);assert.match(source,/chooseTemplate/);assert.doesNotMatch(source,/if \(!data\) throw new ClientError\('PERSONA_NOT_FOUND'\)/);
});


test('generated browser entry embeds the latest source modules',async()=>{
  for(const name of ['core.mjs','schema.mjs','page.mjs']) {
    const code=(await readFile(new URL(`../client/${name}`,import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
    assert.ok(entry.includes(code),`Stale generated Client: ${name}`);
  }
  assert.ok(entry.includes(JSON.stringify(DICTIONARIES)));
});
