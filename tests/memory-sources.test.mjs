// One Fish-owned synthetic regression; migrated from the local shared-mind suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { MindStore, DAY } from '../memory/core.js';
import { syncSources, classifyAgent } from '../memory/sources.js';

const key=source=>`shared-mind:sources:v1:${source}`;
const scope={role:'operator',subject:'user:master',audience:'private'};
function fixture(t) {
  const home=mkdtempSync(join(tmpdir(),'shared-mind-source-test-'));
  mkdirSync(join(home,'social'));mkdirSync(join(home,'memory'));
  const fish=new DatabaseSync(join(home,'social','soul.db'));
  fish.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE memory(id INTEGER PRIMARY KEY,character_id TEXT DEFAULT 'feiyu',owner_id TEXT,channel TEXT,channel_id TEXT,visibility TEXT DEFAULT 'normal',kind TEXT DEFAULT 'event',content TEXT,importance INTEGER DEFAULT 1,created_at INTEGER,updated_at INTEGER,status TEXT DEFAULT 'active',valid_to INTEGER,superseded_by INTEGER);
    CREATE TABLE person(canonical_id TEXT PRIMARY KEY,qq_uin TEXT,bili_uid TEXT,douyin_uid TEXT,deleted_at INTEGER);
    CREATE TABLE chat_session(session_id TEXT,channel TEXT,channel_id TEXT,status TEXT);`);
  const prime=new DatabaseSync(join(home,'memory','memory.db'));
  prime.exec('PRAGMA journal_mode=WAL; CREATE TABLE l1_records(record_id TEXT PRIMARY KEY,content TEXT,type TEXT,priority INTEGER,timestamp_str TEXT,created_time TEXT,updated_time TEXT,metadata_json TEXT);');
  const store=new MindStore({dataDir:join(home,'derived')});
  const insert=(id,owner,audience,text)=>fish.prepare('INSERT INTO memory(id,owner_id,channel,channel_id,visibility,content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,owner,audience==='public'?'bili':'qq',audience==='public'?'bili:video:fixture':audience.startsWith('group:')?audience:'private:100',audience==='private'?'private':'normal',text,Date.now(),Date.now());
  const refresh=()=>{for(const source of ['fish','prime','tieba-report','tieba-event']) {const s=store.getMeta(key(source),{});store.setMeta(key(source),{...s,checkedAt:0});}return syncSources(store,{home,primeDir:join(home,'memory')});};
  t.after(()=>{store.close();fish.close();prime.close();const actual=realpathSync(home);assert.ok(actual.startsWith(join(tmpdir(),'shared-mind-source-test-')));rmSync(actual,{recursive:true});});
  return {home,store,fish,prime,insert,refresh};
}
test('WAL sources import once and preserve scope, revocation and source rows',t=>{
  const f=fixture(t);f.insert(1,'user:master','private','小鱼偏爱晨间看海的真实经历');f.insert(2,'self','public','小鱼分享海边散步的公共心得');f.insert(3,'user:other','group:888','海边群聊的公共讨论');
  f.prime.prepare('INSERT INTO l1_records VALUES(?,?,?,?,?,?,?,?)').run('p1','主人的工作偏好是先核对证据','fact',80,new Date().toISOString(),new Date().toISOString(),new Date().toISOString(),'{}');
  assert.equal(f.refresh().ok,true);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM memories').get().n,4);
  assert.equal(f.fish.prepare('SELECT count(*) n FROM memory').get().n,3);
  const before=f.store.db.prepare('SELECT last_evidence_at,evidence_count FROM memories ORDER BY id').all();
  f.refresh();assert.deepEqual(f.store.db.prepare('SELECT last_evidence_at,evidence_count FROM memories ORDER BY id').all(),before);
  assert.equal(f.store.search('海边',{role:'tieba',subject:'self',audience:'public'}).length,1);
  assert.equal(f.store.search('海边',{role:'fish',subject:'user:other',audience:'private'}).length,1);
  assert.equal(f.store.search('海边',{role:'fish',subject:'user:other',audience:'group:888'}).length,2);
  f.fish.prepare("UPDATE memory SET status='superseded' WHERE id=1").run();f.refresh();
  assert.equal(f.store.db.prepare("SELECT state FROM memories WHERE source='fish' AND source_id='1'").get().state,'retired');
  f.fish.prepare('DELETE FROM memory WHERE id=2').run();f.refresh();
  assert.equal(f.store.search('海边',{role:'tieba',subject:'self',audience:'public'}).length,0);
});
test('Prime retirement marker is honored without a timestamp change',t=>{
  const f=fixture(t);const at=new Date().toISOString();
  f.prime.prepare('INSERT INTO l1_records VALUES(?,?,?,?,?,?,?,?)').run('p1','主人的长期偏好是先看证据','preference',80,at,at,at,'{}');f.refresh();
  f.prime.prepare('UPDATE l1_records SET metadata_json=? WHERE record_id=?').run(JSON.stringify({dsh_superseded:{at,reason:'manual'}}),'p1');f.refresh();
  assert.equal(f.store.db.prepare("SELECT state FROM memories WHERE source='prime'").get().state,'retired');
});
test('paged scan converges and verifies deletions outside its current page',t=>{
  const f=fixture(t);f.fish.exec('BEGIN');for(let i=1;i<=620;i++) f.insert(i,'user:master','private',`海边记录编号 ${i}`);f.fish.exec('COMMIT');
  let r;for(let i=0;i<10;i++){r=f.refresh();if(!r.sources[0].pending)break;}assert.equal(r.sources[0].pending,false);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM memories WHERE source='fish' AND source_active=1").get().n,620);
  f.fish.exec('DELETE FROM memory WHERE id IN (1,620)');
  for(let i=0;i<10;i++){r=f.refresh();if(!r.sources[0].pending)break;}
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM memories WHERE source='fish' AND source_active=1").get().n,618);
});
test('report and allowlisted event imports exclude telemetry, secrets and private diary',t=>{
  const f=fixture(t);mkdirSync(join(f.home,'tieba','reports'),{recursive:true});mkdirSync(join(f.home,'shared','events'),{recursive:true});
  writeFileSync(join(f.home,'tieba','private-diary.md'),'PRIVATE_DIARY_SENTINEL');
  writeFileSync(join(f.home,'tieba','reports','2026-12-06.md'),'# 读帖心得\n- 海边观潮时应留意潮汐变化\n- BDUSS=secret-fixture\n');
  const events=join(f.home,'shared','events','2026-12-06.jsonl');
  writeFileSync(events,JSON.stringify({type:'tieba.round.start',summary:'遥测并非学习内容'})+'\n'+JSON.stringify({type:'tieba.read.summary',summary:'公开阅读体验是海边散步让人放松'})+'\n');
  f.refresh();const rows=f.store.db.prepare("SELECT content FROM memories WHERE source LIKE 'tieba-%'").all();assert.equal(rows.length,2);
  assert.ok(rows.every(r=>!r.content.includes('PRIVATE_DIARY_SENTINEL')&&!r.content.includes('secret-fixture')&&!r.content.includes('遥测')));
  appendFileSync(events,JSON.stringify({type:'tieba.learning.summary',summary:'海边观察带来新的公共体验'}));f.refresh();
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM memories WHERE source='tieba-event'").get().n,1);
  appendFileSync(events,'\n');f.refresh();assert.equal(f.store.db.prepare("SELECT count(*) n FROM memories WHERE source='tieba-event'").get().n,2);
});
test('current fish identity outranks bindings and does not inherit operator memory',t=>{
  const f=fixture(t);f.fish.exec("INSERT INTO person VALUES('person-a','100',NULL,NULL,NULL); INSERT INTO chat_session VALUES('fish-soul-fixture','qq','private:100','active');");
  const agent={id:'fish-soul-fixture'};
  assert.equal(classifyAgent(agent,[],f.home).subject.startsWith('user:unknown:'),true);
  const message={source:{kind:'fish-soul/qq',channelId:'private:100',chatType:'private',userId:'100'}};
  assert.equal(classifyAgent(agent,[message],f.home).subject,'user:person-a');
  assert.equal(classifyAgent(agent,[{source:{kind:'fish-soul/qq',channelId:'group:100',chatType:'group',userId:'999'}}],f.home).audience,'group:100');
  assert.equal(classifyAgent({id:'fixture'},[{source:{kind:'user'},content:[{type:'text',text:'你现在替使用者刷一轮贴吧。先看配置。'}]}],f.home).role,'tieba');
});
