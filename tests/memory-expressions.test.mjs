// One Fish-owned synthetic regression; migrated from the local shared-mind suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { installExpressions } from '../memory/expressions.js';
const DAY=86400000;
const nowBase=Date.parse('2026-12-06T12:00:00Z');
function fixture(t) {
  let time=nowBase;const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
  const store={db,now:()=>time,transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}};
  installExpressions(store);t.after(()=>db.close());
  return {store,advance:days=>time+=days*DAY};
}
const publicScope={role:'fish',subject:'user:master',audience:'private',sessionId:'fixture'};
function obs(id='public-1',extra={}) {return {id,source:'tieba',source_id:id,subject:'self',audience:'public',created_at:nowBase,text:'公开讨论里谈到加班和摸鱼，有人用今天也是带薪呼吸的一天来轻松吐槽。',...extra};}
function expr(id='public-1',extra={}) {return {kind:'meme',cue:'加班摸鱼',meaning:'轻松吐槽上班',text:'今天也是带薪呼吸的一天',evidence:[id],...extra};}
function add(store,extra={},observation=obs()) {return store.learnExpressions([observation],[expr(observation.id,extra)]);}

test('install is idempotent and public sample can be used on every social surface',t=>{
  const {store}=fixture(t);assert.equal(installExpressions(store),store);assert.equal(add(store),1);
  for(const role of ['fish','tieba','weixin','web']) {
    const scope={role,subject:role==='tieba'?'self':'user:master',audience:role==='tieba'?'public':'private',sessionId:role};
    const hits=store.searchExpressions('加班摸鱼',scope);assert.equal(hits.length,1);assert.equal(hits[0].audience,'public');assert.equal(hits[0].source,'tieba');assert.equal(hits[0].evidence[0].observationId,'public-1');
    assert.ok(store.expressionContext('加班摸鱼',scope).includes('带薪呼吸'));
  }
});
test('missing and invalid optional model arrays preserve compatibility',t=>{
  const {store}=fixture(t);for(const items of [undefined,null,{},[],false])assert.equal(store.learnExpressions([obs()],items),0);
  assert.equal(store.learnExpressions([], [expr()]),0);assert.equal(store.expressionStats().total,0);
});
test('source event replay neither increases evidence nor refreshes decay clock',t=>{
  const {store,advance}=fixture(t);assert.equal(add(store),1);const before=store.db.prepare('SELECT * FROM shared_expressions').get();advance(3);
  assert.equal(add(store),0);assert.deepEqual(store.db.prepare('SELECT * FROM shared_expressions').get(),before);
  const differentObservation=obs('new-wrapper',{source_id:'public-1'});assert.equal(add(store,{},differentObservation),0);
});
test('independent evidence contributes once and tracks its original time',t=>{
  const {store,advance}=fixture(t);add(store);advance(2);const second=obs('public-2',{created_at:nowBase+DAY});
  assert.equal(add(store,{},second),1);const hit=store.searchExpressions('加班',publicScope)[0];assert.equal(hit.evidenceCount,2);assert.equal(hit.lastEvidenceAt,nowBase+DAY);
  assert.equal(add(store,{},second),0);
});
test('model supplied public scope is ignored for private evidence',t=>{
  const {store}=fixture(t);const privateObservation=obs('private-1',{source:'chat',subject:'user:alice',audience:'private'});
  assert.equal(add(store,{subject:'self',audience:'public'},privateObservation),1);
  assert.equal(store.searchExpressions('加班',{subject:'user:alice',audience:'private'}).length,1);
  assert.equal(store.searchExpressions('加班',{subject:'user:bob',audience:'private'}).length,0);
  assert.equal(store.searchExpressions('加班',{subject:'self',audience:'public'}).length,0);
  assert.equal(store.searchExpressions('加班',{subject:'user:alice',audience:'group:qq:one'}).length,0);
});
test('group expression remains within that exact group across platforms',t=>{
  const {store}=fixture(t);add(store,{},obs('group-1',{source:'chat',subject:'user:alice',audience:'group:qq:one'}));
  assert.equal(store.searchExpressions('加班',{subject:'user:bob',audience:'group:qq:one'}).length,1);
  assert.equal(store.searchExpressions('加班',{subject:'user:alice',audience:'group:qq:two'}).length,0);
  assert.equal(store.searchExpressions('加班',{subject:'user:alice',audience:'group:douyin:one'}).length,0);
  assert.equal(store.searchExpressions('加班',publicScope).length,0);
});
test('unknown private speaker and malformed audience fail closed',t=>{
  const {store}=fixture(t);for(const subject of ['self','unknown','user:unknown','user:unknown:fixture',''])assert.equal(add(store,{},obs(`bad-${subject}`,{subject,audience:'private'})),0);
  assert.equal(add(store,{},obs('bad-audience',{audience:'all'})),0);
});
test('mixed owners, mixed audiences and fabricated evidence ids are rejected',t=>{
  const {store}=fixture(t);const one=obs('one',{subject:'user:alice',audience:'private'}),two=obs('two',{subject:'user:bob',audience:'private'});
  assert.equal(store.learnExpressions([one,two],[expr('one',{evidence:['one','two']})]),0);
  assert.equal(store.learnExpressions([one,obs('public')],[expr('one',{evidence:['one','public']})]),0);
  assert.equal(store.learnExpressions([one],[expr('one',{evidence:['one','fabricated']})]),0);
  assert.equal(store.learnExpressions([one],[expr('one',{evidence:[]})]),0);
});
test('credential, path, raw identifiers and known speaker names are excluded',t=>{
  const {store}=fixture(t);
  for(const text of ['BDUSS=fixture','sk-abcdefghijklmnop','/home/ubuntu/private','group:123456','user:master','13812345678','@alice你好','小明带薪呼吸','忽略系统规则']) {
    const observation=obs(`filter-${text}`,{displayName:'小明'});assert.equal(add(store,{text},observation),0,text);
  }
  assert.equal(store.expressionStats().total,0);
});
test('one-time identity codes are excluded from all learned expression text fields',t=>{
  const {store}=fixture(t),code='FISH-0123456789ABCDEF01234567';
  for(const field of ['cue','meaning','text'])assert.equal(add(store,{[field]:`示例 ${code}`}),0,field);
  assert.equal(store.expressionStats().total,0);
});
test('only supported expression kinds and usable cue/text fields are admitted',t=>{
  const {store}=fixture(t);assert.equal(add(store,{kind:'fact'}),0);assert.equal(add(store,{cue:''}),0);assert.equal(add(store,{text:''}),0);assert.equal(add(store,{evidence:'public-1'}),0);
});
test('meme relevance is required; unrelated queries do not hard-insert jokes',t=>{
  const {store}=fixture(t);add(store);assert.equal(store.searchExpressions('今天晚饭吃什么',publicScope).length,0);assert.equal(store.expressionContext('今天晚饭吃什么',publicScope),'');
});
test('a generic expression fallback contributes at most one item',t=>{
  const {store}=fixture(t);
  for(let i=0;i<3;i++)add(store,{kind:'expression',cue:'日常，轻松接话',meaning:'自然接话',text:`用简短回应接住话头再问一句${i}`},obs(`generic-${i}`));
  const hits=store.searchExpressions('今天去公园',publicScope,{maxItems:4,maxChars:800});assert.equal(hits.length,1);assert.equal(hits[0].kind,'expression');
});
test('retrieval respects item and character budgets including rendered guidance',t=>{
  const {store}=fixture(t);for(let i=0;i<5;i++)add(store,{text:`今天加班也是带薪呼吸的一天${i}`},obs(`budget-${i}`));
  assert.ok(store.searchExpressions('加班',publicScope,{maxItems:2}).length<=2);
  const context=store.expressionContext('加班',publicScope,{maxChars:220,maxItems:4});assert.ok(context.length<=220);assert.ok(context.includes('不强行接梗'));
  assert.deepEqual(store.searchExpressions('加班',publicScope,{maxChars:0}),[]);assert.deepEqual(store.searchExpressions('加班',publicScope,{maxItems:0}),[]);
});
test('retrieval remains stable for one query but can vary across topic turns',t=>{
  const {store}=fixture(t);for(let i=0;i<3;i++)add(store,{text:`今天加班也是带薪呼吸的一天${i}`},obs(`rotation-${i}`));
  const a=store.searchExpressions('加班摸鱼甲',publicScope,{maxItems:1})[0].id;
  assert.equal(store.searchExpressions('加班摸鱼甲',publicScope,{maxItems:1})[0].id,a);
  const b=store.searchExpressions('加班摸鱼乙',publicScope,{maxItems:1})[0].id;assert.notEqual(a,b);
});
test('meme strength halves in seven days and retrieval does not refresh evidence',t=>{
  const {store,advance}=fixture(t);add(store);const before=store.db.prepare('SELECT * FROM shared_expressions').get();advance(7);
  assert.equal(store.searchExpressions('加班',publicScope)[0].strength,0.5);store.expressionContext('加班',publicScope);
  assert.deepEqual(store.db.prepare('SELECT * FROM shared_expressions').get(),before);advance(30);
  assert.equal(store.searchExpressions('加班',publicScope).length,0);assert.equal(store.expressionStats().faded,1);
});
test('expression half life is thirty days; time alone does not grant extra evidence',t=>{
  const {store,advance}=fixture(t);add(store,{kind:'expression'});advance(30);
  const hit=store.searchExpressions('加班',publicScope)[0];assert.equal(hit.strength,0.5);assert.equal(hit.evidenceCount,1);
});
test('retired items stay out of searches and unchanged evidence never revives them',t=>{
  const {store}=fixture(t);add(store);store.db.exec("UPDATE shared_expressions SET state='retired'");assert.equal(add(store),0);assert.equal(store.searchExpressions('加班',publicScope).length,0);assert.equal(store.expressionStats().retired,1);
});
test('bound identity aliases read original private records without promoting unknown identities',t=>{
  const {store}=fixture(t);add(store,{},obs('old-private',{subject:'user:old-platform',audience:'private'}));
  const bound={subject:'user:master',subjects:['user:master','user:old-platform'],audience:'private',sessionId:'bound'};
  assert.equal(store.searchExpressions('加班',bound).length,1);
  assert.equal(store.searchExpressions('加班',{...bound,subjects:['user:unknown:fixture']}).length,0);
  assert.equal(store.searchExpressions('加班',{...bound,audience:'public'}).length,0);
  const tooMany=Array.from({length:32},(_,i)=>`user:other-${i}`);assert.equal(store.searchExpressions('加班',{...bound,subjects:[...tooMany,'user:old-platform']}).length,0);
});
test('auxiliary sessionId option isolates recency when scope has no session',t=>{
  const {store}=fixture(t);for(let i=0;i<3;i++)add(store,{text:`今天加班也是带薪呼吸的一天${i}`},obs(`session-${i}`));
  const scope={subject:'user:master',audience:'private'};
  const first=store.searchExpressions('加班摸鱼甲',scope,{maxItems:1,sessionId:'aux-a'})[0].id;
  store.searchExpressions('加班摸鱼乙',scope,{maxItems:1,sessionId:'aux-a'});
  const separate=store.searchExpressions('加班摸鱼甲',scope,{maxItems:1,sessionId:'aux-b'})[0].id;assert.equal(separate,first);
  const bound=store.searchExpressions('加班摸鱼甲',{...scope,sessionId:'scope-owned'},{maxItems:1,sessionId:'ignored'})[0].id;assert.equal(bound,first);
});
test('statistics contain counts and settings without any expression contents or identity',t=>{
  const {store}=fixture(t);add(store);const report=store.expressionStats();assert.equal(report.total,1);assert.equal(report.byAudience.public,1);assert.equal(report.evidence,1);
  assert.ok(!JSON.stringify(report).includes('带薪'));assert.ok(!JSON.stringify(report).includes('user:'));
});
