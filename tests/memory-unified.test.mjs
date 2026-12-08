// One Fish-owned synthetic regression; migrated from the local shared-mind suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MindStore,DAY } from '../memory/core.js';
import { installHost } from '../memory/host.js';
import { externalScope } from '../memory/channels.js';
import { classifyAgent } from '../memory/sources.js';
import { syncStyleSources } from '../memory/style-sources.js';

function fixture(t,config={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'one-fish-test-')));let now=Date.now();
  const store=new MindStore({dataDir:join(root,'derived'),config,now:()=>now});
  t.after(()=>{store.close();assert.ok(realpathSync(root).startsWith(join(tmpdir(),'one-fish-test-')));rmSync(root,{recursive:true});});
  return {root,store,advance:n=>{now+=n;}};
}
const owner={role:'operator',subject:'user:master',audience:'private',platform:'web',identityVerified:true};
function channel(platform,id='a') {
  const source=platform==='weixin'?{kind:'deepseek-harness-weixin',form:'message',accountId:'fixture-account',userId:id,chatType:'private'}
    :platform==='qq'?{kind:'deepseek-harness-qqbot',form:'message',accountId:'fixture-account',userId:id,chatType:'private'}
    :{kind:'fish-soul/douyin',userId:'douyin:123456',channelId:'douyin:'+id,chatType:'private'};
  return {id:platform==='weixin'?'weixin-v3-single-'+('a'.repeat(32)):platform==='qq'?'qqbot-v2-c2c-'+('b'.repeat(32)):'fish-soul-'+id,message:{id:'fixture-'+platform,source,content:[{type:'text',text:'今天徒步走到山顶，感觉终于能好好放松一下了。'}]}};
}
function mockRoot(){
  const listeners=new Map(),effects=[];
  const ctx={tools:{definitions:()=>[],},get:()=>({list:()=>[]}),effect(fn){const off=fn();effects.push(off);return off;},on(name,fn,options={}){const list=listeners.get(name)||[];options.prepend?list.unshift(fn):list.push(fn);listeners.set(name,list);return()=>{const i=list.indexOf(fn);if(i>=0)list.splice(i,1);};},async emit(name,...args){for(const fn of listeners.get(name)||[])await fn(...args);},async pre(agent,messages){let next=async()=>({kind:'enter',messages,startsRequestSeries:true});for(const fn of [...(listeners.get('agent/pre-step')||[])].reverse()){const n=next;next=()=>fn({agent,signal:new AbortController().signal},n);}return next();},dispose(){for(const off of effects.reverse())off?.();}};return ctx;
}
function agent(ctx,id){const contexts=[];const effects=[];return {id,contexts,ctx:{effect(fn){const off=fn();effects.push(off);return off;},systemPrompt:{context(def){contexts.push(def);return()=>{const i=contexts.indexOf(def);if(i>=0)contexts.splice(i,1);};},suppressRuntimeContext(){return()=>{};}},tools:{restrict(){return()=>{};}}},dispose(){for(const off of effects.reverse())off?.();}};}

test('one-time private linking shares both existing and new memories without guessing another user',t=>{
  const {store}=fixture(t);const wx=externalScope({id:'fixture'},[channel('weixin').message]);const qq=externalScope({id:'fixture'},[channel('qq').message]);
  store.remember({source:'chat:weixin',sourceId:'before',content:'山顶徒步是这个人放松的方式',kind:'preference',subject:wx.subject,audience:'private'});
  store.remember({source:'chat:web',sourceId:'owner',content:'主人喜欢在山顶安静休息',kind:'preference',subject:owner.subject,audience:'private'});
  assert.equal(store.search('山顶',wx).length,1);assert.equal(store.search('山顶',qq).length,0);
  const first=store.issueIdentityLink(owner);assert.equal(store.acceptIdentityLink(first.code,wx).ok,true);
  const second=store.issueIdentityLink(owner);assert.equal(store.acceptIdentityLink(second.code,qq).ok,true);
  assert.equal(store.search('山顶',wx).length,2);assert.equal(store.search('山顶',qq).length,2);assert.equal(store.search('山顶',owner).length,2);
  const other=externalScope({id:'fixture'},[channel('weixin','other').message]);assert.equal(store.search('山顶',other).length,0);
  assert.equal(store.search('山顶',{...wx,audience:'group:qqbot:fixture-group'}).length,0);
  assert.equal(store.acceptIdentityLink(first.code,other).ok,false);
  const rows=store.db.prepare('SELECT code_hash FROM shared_identity_codes').all();assert.ok(rows.every(r=>r.code_hash!==first.code&&!r.code_hash.includes('FISH-')));
});
test('binding rejects group, unknown identity, expired token and rate limited guesses',t=>{
  const f=fixture(t),wx=externalScope({id:'fixture'},[channel('weixin').message]);
  assert.equal(f.store.issueIdentityLink({...wx,audience:'group:test'}).ok,false);
  assert.equal(f.store.issueIdentityLink({...wx,identityVerified:false}).ok,false);
  const code=f.store.issueIdentityLink(owner).code;f.advance(600001);assert.equal(f.store.acceptIdentityLink(code,wx).ok,false);
  for(let i=0;i<4;i++)f.store.acceptIdentityLink('bad',wx);
  assert.match(f.store.acceptIdentityLink('bad',wx).error,/尝试较多/);
});
test('the same public learned expression is usable in Weixin, QQ, Douyin, Tieba and web',async t=>{
  const {store,root}=fixture(t);const obs={id:'public-one',source:'tieba',source_id:'fixture-tid',subject:'self',audience:'public',created_at:store.now(),text:'公开讨论里，人们用先上手试试来鼓励尝试。'};
  store.learnExpressions([obs],[{kind:'expression',cue:'尝试动手',meaning:'鼓励先尝试再判断',text:'先上手试试，答案就在动手以后。',evidence:[obs.id]}]);
  const ctx=mockRoot(),off=installHost(ctx,store,{home:root,contextChars:2800});t.after(()=>{off();ctx.dispose();});
  const channels=[channel('weixin'),channel('qq'),channel('douyin'),{id:'tieba-case',message:{id:'tieba-prompt',source:{kind:'user'},content:[{type:'text',text:'你现在替使用者刷一轮贴吧。聊聊尝试动手。'}]}},{id:'web-case',message:{id:'web-prompt',source:{kind:'user'},content:[{type:'text',text:'我想尝试动手。'}]}}];
  for(const c of channels){c.message.content[0].text+=' 我想尝试动手。';const a=agent(ctx,c.id);t.after(()=>a.dispose());await ctx.pre(a,[c.message]);const text=a.contexts.map(d=>d.text()).join('\n');assert.ok(text.includes('共同人格'),c.id);assert.ok(text.includes('先上手试试'),c.id);assert.ok(text.length<=2800,c.id);}
});
test('committed human messages from all conversational entrypoints become observations; instructions and proactive prompts do not',async t=>{
  const {store,root}=fixture(t);const ctx=mockRoot(),off=installHost(ctx,store,{home:root});t.after(()=>{off();ctx.dispose();});
  const channels=[channel('weixin'),channel('qq'),channel('douyin'),{id:'web-observe',message:{id:'w',source:{kind:'user'},content:[{type:'text',text:'以后我周末徒步时更喜欢清静的路线。'}]}}];
  for(const c of channels){const a=agent(ctx,c.id);t.after(()=>a.dispose());await ctx.pre(a,[c.message]);await ctx.emit('session/event',{id:c.id},{type:'user/message',data:c.message,seq:2,time:store.now()});await new Promise(setImmediate);}
  const sources=store.db.prepare('SELECT source,count(*) AS n FROM observations GROUP BY source').all();assert.deepEqual(new Set(sources.map(r=>r.source)),new Set(['chat:weixin','chat:qq','chat:douyin','chat:web']));
  const a=agent(ctx,'instructions-test');t.after(()=>a.dispose());await ctx.pre(a,[]);
  await ctx.emit('session/event',{id:a.id},{type:'user/message',data:{source:{kind:'deepseek-harness-weixin',form:'instructions'},content:[{type:'text',text:'这里是平台规则说明，不是聊天经历。'}]},seq:3,time:store.now()});await new Promise(setImmediate);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM observations').get().n,4);
});
test('a built-in Tieba runner recalls public memories and never private or group material',async t=>{
  const {store,root}=fixture(t);
  const publicText='徒步时可以公开分享的山间路线';
  const privateText='徒步时本人保留的私人路线';
  const groupText='徒步时只在固定群里讨论的路线';
  for(const [sourceId,content,subject,audience] of [
    ['public',publicText,'self','public'],
    ['private',privateText,'user:master','private'],
    ['group',groupText,'user:channel:fixture','group:qqbot:fixture'],
  ]) store.remember({source:'fixture',sourceId,content,kind:'fact',importance:4,subject,audience});
  const message={source:{kind:'tieba',platform:'tieba',audience:'public',feature:'round'},content:[{type:'text',text:'本轮看帖任务：聊聊徒步。'}]};
  const scope=classifyAgent({id:'runner-public-fixture'},[message],root);
  assert.equal(scope.role,'tieba');assert.equal(scope.platform,'tieba');
  assert.deepEqual(store.search('徒步',scope).map(row=>row.content),[publicText]);
  const ctx=mockRoot(),off=installHost(ctx,store,{home:root,contextChars:5000});t.after(()=>{off();ctx.dispose();});
  const a=agent(ctx,'runner-public-fixture');t.after(()=>a.dispose());
  await ctx.pre(a,[message]);
  const context=a.contexts.map(def=>def.text()).join('\n');
  assert.ok(context.includes(publicText));assert.ok(!context.includes(privateText));assert.ok(!context.includes(groupText));
  assert.equal((await off.scopeFor(a)).role,'tieba');
  await ctx.emit('session/event',{id:a.id},{type:'user/message',data:message,seq:1,time:store.now()});await new Promise(setImmediate);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM observations').get().n,0,'runner task prompt is not human experience');
  // A fresh unknown turn ends the exact runner identity; old inputs do not certify it.
  await ctx.pre(a,[message,{source:{kind:'tieba',platform:'tieba',audience:'private',feature:'round'},content:[]}]);
  const unknown=await off.scopeFor(a);assert.equal(unknown.role,'observer');assert.equal(unknown.canObserve,false);
});

test('a short observation from one person does not block a ready batch belonging to another',t=>{
  const {store}=fixture(t);store.observe({source:'chat:weixin',sourceId:'short',subject:'user:one',audience:'private',text:'今天山顶风景真好看',at:store.now()-100});
  store.observe({source:'chat:qq',sourceId:'long',subject:'user:two',audience:'private',text:'下次周末徒步时我想选择一条人少的路线，因为安静的环境会让我觉得更放松。'.repeat(5),at:store.now()});
  assert.equal(store.pendingBatch()[0].subject,'user:two');
});
test('Tieba public style library seeds authentic scoped observations exactly once',t=>{
  const {store,root}=fixture(t);mkdirSync(join(root,'tieba'));mkdirSync(join(root,'social'));
  writeFileSync(join(root,'tieba','style-lib.json'),JSON.stringify({fixture:{updatedAt:new Date().toISOString(),samples:[{text:'先上手试试，折腾一下就有答案。'},{text:'BDUSS=secret-only-fixture'}]}}));
  const first=syncStyleSources(store,{home:root,fishDir:join(root,'social')});assert.equal(first[0].imported,1);
  syncStyleSources(store,{home:root,fishDir:join(root,'social')});const rows=store.db.prepare('SELECT * FROM observations').all();assert.equal(rows.length,1);assert.equal(rows[0].audience,'public');assert.ok(!rows[0].text.includes('secret-only-fixture'));
});
