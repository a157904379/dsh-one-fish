import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { apply, name, inject, resolveMemoryPaths } from '../memory/index.js';
import { externalScope } from '../memory/channels.js';

function fixture(t, config = {}, services = {}) {
  const root = mkdtempSync(join(tmpdir(), 'one-fish-memory-service-'));
  const effects = [], tools = new Map(), routes = [], saved = [], listeners = new Map();
  const provided = new Map(Object.entries(services));
  const ctx = {
    get: key => provided.get(key), provide: (key,value) => provided.set(key,value),
    effect: factory => { const off = factory(); effects.push(off); return off; },
    on: (name,handler,{prepend=false}={}) => { const list=listeners.get(name)||[]; prepend?list.unshift(handler):list.push(handler); listeners.set(name,list); return ()=>{const i=list.indexOf(handler);if(i>=0)list.splice(i,1);}; }, logger: () => ({ info() {} }),
    tools: { register: value => { tools.set(value.name,value); return () => tools.delete(value.name); }, definitions: () => [] },
    systemPrompt: { section: () => () => {} }, webServer: { register: value => { routes.push(value); return () => {}; } },
    fiber: { entry: { id: 'fixture' } }, configEditor: { edit: async (entry, change) => { assert.equal(entry.id,'fixture'); saved.push(change({ keep: true, memory: { retained: true } })); } },
  };
  const service = apply(ctx, { home: root, ...config });
  t.after(async () => { for (const off of effects.reverse()) await off?.(); await service.dispose(); rmSync(root,{recursive:true,force:true}); });
  async function preStep(agent,messages) { let next=async()=>({kind:'enter',messages}); for(const handler of [...(listeners.get('agent/pre-step')||[])].reverse()) {const downstream=next;next=()=>handler({agent,signal:new AbortController().signal},downstream);} return next(); }
  return { root, service, provided, ctx, tools, routes, saved, preStep };
}

test('memory paths use a single independent root and explicit source overrides', () => {
  assert.deepEqual(resolveMemoryPaths({}, { DSH_HOME: '/fixture/dsh' }), { home:'/fixture/dsh/one-fish',dataDir:'/fixture/dsh/one-fish/memory',socialDir:'/fixture/dsh/one-fish/social',tiebaDir:'/fixture/dsh/one-fish/tieba',sharedDir:'/fixture/dsh/one-fish/shared',primeDir:null });
  const paths=resolveMemoryPaths({ home:'/fixture/root',dataDir:'/fixture/db',socialDir:'/fixture/social',tiebaDir:'/fixture/tieba',sharedDir:'/fixture/shared',primeDir:'/fixture/import' });
  assert.equal(paths.dataDir,'/fixture/db'); assert.equal(paths.socialDir,'/fixture/social'); assert.equal(paths.primeDir,'/fixture/import');
});

test('real memory entrypoint exposes both seams, no old routes/discovery and default offline learning', async t => {
  let llmCalls=0; const f=fixture(t,{}, { agents:{list:()=>[]}, llm:{listProviders:()=>[{id:'fixture'}],stream:()=>{llmCalls++;throw new Error('NETWORK_FORBIDDEN');}}, agentDefaultModel:{currentSelection:()=>({provider:'fixture',model:'fixture'})} });
  assert.equal(name,'one-fish-memory'); assert.deepEqual(inject,['tools','systemPrompt','agents']);
  assert.equal(typeof f.service,'function'); assert.equal(f.service,f.provided.get('oneFishMind')); assert.equal(f.service,f.provided.get('sharedMind')); assert.equal(f.service.active,true);
  for(const method of ['status','action','personaText','socialContext','decorateSocialPrompt','authorizeManagement','dispose']) assert.equal(typeof f.service[method],'function',method);
  assert.equal(f.service.status().version,'2.0.0'); assert.equal(f.service.status().learningEnabled,false); assert.equal(f.service.status().learningState.status,'disabled');
  assert.equal((await f.service.action('learning.run')).error.code,'LEARNING_DISABLED'); assert.equal(llmCalls,0);
  assert.equal(f.routes.length,0); assert.equal(existsSync(join(f.root,'memory/mind.db')),true); assert.equal(existsSync(join(f.root,'shared-mind')),false); assert.equal(existsSync(join(f.root,'shared/plugins/dsh-shared-mind.json')),false);
  assert.match(f.service.socialContext('徒步','tieba'),/共同人格/); assert.match(f.service.decorateSocialPrompt('保持JSON格式','douyin','browse'),/保持JSON格式/);
  assert.equal(f.tools.size,10);
});

test('memory management uses explicit action/config contracts and preserves unrelated settings', async t => {
  const f=fixture(t,{}, {agents:{list:()=>[]}});
  const result=await f.service.action('config.patch',{patch:{memoryChars:1200,learningEnabled:false}});
  assert.equal(result.ok,true); assert.equal(f.saved[0].keep,true); assert.equal(f.saved[0].memory.retained,true); assert.equal(f.saved[0].memory.memoryChars,1200);
  assert.equal((await f.service.action('config.get')).config.memoryChars,1200);
  for(const patch of [{home:'/other'}, {socialDir:'/other'}, {maxRecall:999}, {learningEnabled:'yes'}, {memoryChars:0}]) assert.equal((await f.service.action('config.patch',{patch})).error.code,'INVALID_MEMORY_CONFIG');
  assert.equal((await f.service.action('sync')).ok,true); assert.equal((await f.service.action('maintain')).ok,true); assert.ok((await f.service.action('actions')).actions.includes('learning.run'));
  assert.equal((await f.service.action('bad')).error.code,'UNKNOWN_MEMORY_ACTION'); assert.equal((await f.service.action('status',null)).error.code,'INVALID_ARGUMENTS');
  assert.doesNotMatch(JSON.stringify(f.service.status()), /memory-service-|mind\.db|\/home\//);
});

test('memory configuration failures retain old effective config and return fixed error text', async t => {
  const f=fixture(t,{}, {agents:{list:()=>[]}}); delete f.ctx.configEditor;
  assert.equal((await f.service.action('config.patch',{patch:{learningEnabled:true}})).error.code,'CONFIG_EDITOR_UNAVAILABLE');
  assert.equal(f.service.status().learningEnabled,false);
  const g=fixture(t,{persistConfig:async()=>{throw new Error('token=PRIVATE_FIXTURE');}},{agents:{list:()=>[]}});
  const result=await g.service.action('config.patch',{patch:{learningEnabled:true}}); assert.equal(result.error.code,'CONFIG_SAVE_FAILED'); assert.doesNotMatch(JSON.stringify(result),/PRIVATE_FIXTURE/); assert.equal(g.service.status().learningEnabled,false);
});

test('new source directories seed persona and reports, without ambient legacy or Prime ingestion', async t => {
  const root=mkdtempSync(join(tmpdir(),'one-fish-source-boundary-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const dir of ['social','tieba','tieba/reports','tieba-duty/reports','fish-soul','memory']) mkdirSync(join(root,dir),{recursive:true});
  writeFileSync(join(root,'social/persona.json'),JSON.stringify({data:{name:'独立鱼',description:'独立角色资料'}}));
  writeFileSync(join(root,'fish-soul/persona.json'),JSON.stringify({data:{name:'LEGACY_PERSONA'}}));
  writeFileSync(join(root,'tieba/reports/2026-12-07.md'),'# 新项目读帖\n- 徒步小径带来放松体验\n');
  writeFileSync(join(root,'tieba-duty/reports/2026-12-07.md'),'# LEGACY_REPORT\n- 旧项目资料不应自动导入\n');
  const prime=new DatabaseSync(join(root,'memory/memory.db')); prime.exec("CREATE TABLE l1_records(record_id TEXT,content TEXT,metadata_json TEXT); INSERT INTO l1_records VALUES('old','LEGACY_PRIME','{}')"); prime.close();
  const f=fixture(t,{home:root},{agents:{list:()=>[]}});
  assert.match(f.service.personaText(),/独立角色资料/); assert.doesNotMatch(f.service.personaText(),/LEGACY_PERSONA/); assert.match(f.service.socialContext('徒步'),/徒步小径/); assert.doesNotMatch(f.service.socialContext('旧项目'),/LEGACY_/);
  const sources=f.service.status().sourceSync.sources; assert.equal(sources.some(s=>s.source==='prime'),false); assert.equal(sources.find(s=>s.source==='tieba-report').imported,1);
  // The explicit Prime import seam is covered separately by memory-sources.
});

test('public source import and explicit learning use the supplied fake model only after opt-in', async t => {
  let calls=0; const llm={listProviders:()=>[{id:'fixture'}],async *stream(){calls++;yield {type:'text-delta',text:'{"facts":[],"growth":[],"expressions":[]}'};}};
  const f=fixture(t,{}, {agents:{list:()=>[]},llm,agentDefaultModel:{currentSelection:()=>({provider:'fixture',model:'offline-fixture'})}});
  mkdirSync(join(f.root,'tieba/reports'),{recursive:true}); writeFileSync(join(f.root,'tieba/reports/2026-12-07.md'),'# 徒步阅读体验\n- '+ '读到人们通过安静的山间步道重新感受自然，慢慢行走有助于放松心情。'.repeat(6));
  const sync=await f.service.action('sync'); assert.equal(sync.ok,true); assert.ok(f.service.status().pendingObservations>0); assert.equal(calls,0);
  assert.equal((await f.service.action('config.patch',{patch:{learningEnabled:true}})).ok,true);
  assert.equal((await f.service.action('learning.run')).ok,true); assert.equal(calls,1); assert.equal(f.service.status().pendingObservations,0);
});

test('dispose clears registrations and all public seams tolerate a retained service reference', async t => {
  const f=fixture(t,{}, {agents:{list:()=>[]}}); await f.service(); await f.service.dispose();
  assert.equal(f.tools.size,0); assert.equal(f.service.active,false); assert.equal(f.service.status().state,'disposed'); assert.equal(f.service.personaText(),''); assert.equal(f.service.socialContext('test'),''); assert.equal(f.service.decorateSocialPrompt('prompt'),'prompt'); assert.equal((await f.service.action('sync')).error.code,'SERVICE_DISPOSED');
});

test('new native session namespaces keep generic messages outside the operator identity', () => {
  const human={source:{kind:'user'},content:[]};
  for(const base of ['one-fish-weixin-v1-'+ 'a'.repeat(32),'one-fish-qqbot-v1-c2c-'+ 'b'.repeat(32),'one-fish-qqbot-v1-group-'+ 'c'.repeat(32)]) {
    const scope=externalScope({id:base},[human]); const next=externalScope({id:base+'-new-2'},[human]);
    assert.equal(scope.role,'fish'); assert.notEqual(scope.subject,'user:master'); assert.equal(scope.subject,next.subject); assert.equal(scope.audience,next.audience);
    if(base.includes('-group-')) {assert.equal(scope.identityVerified,false);assert.match(scope.audience,/^group:qqbot:/);}
  }
});

test('memory source closure uses local modules and Node builtins only', () => {
  const root=new URL('../memory/',import.meta.url);
  for(const file of readdirSync(root).filter(x=>x.endsWith('.js'))) {
    const text=readFileSync(new URL(file,root),'utf8');
    assert.doesNotMatch(text,/resolveInstalledImport|DSH_PROFILE_DIR|DSH_INSTALL_DIR|\/home\/ubuntu|from\s*['"](?:dsh-fish-soul|deepseek-harness-|@wenbin_wb\/dsh-bridge)/);
    for(const m of text.matchAll(/from\s*['"](\.\/[^'"]+)['"]/g)) assert.ok(existsSync(new URL(m[1],new URL(file,root))));
  }
});


test('management authorization is a boolean from the current operator scope and fails closed elsewhere', async t => {
  const f=fixture(t,{}, {agents:{list:()=>[]}});
  const agent=id=>({id,ctx:{effect:factory=>factory(),systemPrompt:{context:()=>()=>{},suppressRuntimeContext:()=>()=>{}},tools:{restrict:()=>()=>{}}}});
  const message=source=>({source,content:[{type:'text',text:'fixture conversation'}]});
  assert.equal(await f.service.authorizeManagement(),false);
  assert.equal(await f.service.authorizeManagement({scope:{role:'operator'},role:'operator'}),false);
  const unknown=agent('unknown-fixture'); assert.equal(await f.service.authorizeManagement({agent:unknown}),false);
  await f.preStep(unknown,[message({kind:'unknown-ingress',form:'message'})]); assert.equal(await f.service.authorizeManagement({agent:unknown}),false);
  const publicAgent=agent('public-fixture');
  await f.preStep(publicAgent,[{source:{kind:'user'},content:[{type:'text',text:'你现在替使用者刷一轮贴吧。查看公开讨论。'}]}]);
  assert.equal(await f.service.authorizeManagement({agent:publicAgent}),false);
  const group=agent('group-fixture'); await f.preStep(group,[message({kind:'deepseek-harness-qqbot',form:'message',accountId:'fixture-bot',userId:'fixture-person',chatType:'group',groupId:'fixture-group'})]);
  assert.equal(await f.service.authorizeManagement({agent:group}),false);
  const operator=agent('operator-fixture'); await f.preStep(operator,[message({kind:'user'})]);
  const result=await f.service.authorizeManagement({agent:operator}); assert.equal(result,true); assert.equal(typeof result,'boolean');
  // A fresh unknown or group input removes the earlier local operator authority.
  await f.preStep(operator,[message({kind:'unknown-ingress',form:'message'})]); assert.equal(await f.service.authorizeManagement({agent:operator}),false);
  assert.equal(await f.service.authorizeManagement({agent:{id:'broken-fixture',ctx:{effect(){throw new Error('FIXTURE_SCOPE_FAILURE');}}}}),false);
  await f.service.dispose(); assert.equal(await f.service.authorizeManagement({agent:operator}),false);
});


test('default memory allocates no timer and persisted learning changes reconcile one owned timer', async t => {
  const previousSet=globalThis.setInterval,previousClear=globalThis.clearInterval;
  const timers=new Set(); let allocated=0;
  globalThis.setInterval=()=>{const timer={unref(){}};timers.add(timer);allocated++;return timer;};
  globalThis.clearInterval=timer=>timers.delete(timer);
  t.after(()=>{globalThis.setInterval=previousSet;globalThis.clearInterval=previousClear;});
  const f=fixture(t,{}, {agents:{list:()=>[]}});
  assert.equal(allocated,0);assert.equal(timers.size,0);
  assert.equal((await f.service.action('sync')).ok,true);assert.equal((await f.service.action('maintain')).ok,true);assert.equal(allocated,0);
  assert.equal((await f.service.action('config.patch',{patch:{learningEnabled:true}})).ok,true);assert.equal(allocated,1);assert.equal(timers.size,1);
  await f.service.action('config.patch',{patch:{memoryChars:900}});assert.equal(allocated,1);assert.equal(timers.size,1);
  await f.service.action('config.patch',{patch:{learningEnabled:false}});assert.equal(timers.size,0);assert.equal(f.service.status().learningEnabled,false);
  await f.service.action('config.patch',{patch:{learningEnabled:true}});assert.equal(allocated,2);assert.equal(timers.size,1);
  await f.service.dispose();assert.equal(timers.size,0);
  const g=fixture(t,{learningEnabled:true},{agents:{list:()=>[]}});assert.equal(allocated,3);assert.equal(timers.size,1);await g.service.dispose();assert.equal(timers.size,0);
});
