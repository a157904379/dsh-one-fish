import { existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { resolveMemoryPaths } from './paths.js';
const hash=x=>createHash('sha256').update(String(x)).digest('hex').slice(0,32);
const json=x=>{try{return JSON.parse(x);}catch{return null;}};
const clean=x=>String(x ?? '').replace(/\u0000/g,'').trim().slice(0,500);
const sensitive=/BDUSS|STOKEN|cookie|access.?token|authorization|password|api.?key|密钥|密码|私钥|手机号|住址|身份证|https?:|\/home\/|\/root\/|\b\d{5,}\b/i;
const stamp=p=>{try{const s=statSync(p);return `${s.ino}:${s.size}:${s.mtimeMs}`;}catch{return '';}};
export function syncStyleSources(store,options={}) {
  const {socialDir,tiebaDir}=resolveMemoryPaths(options),{ownerFor=()=>''}=options;
  const now=Date.now(),results=[];
  const tieba=join(tiebaDir,'style-lib.json'),tiebaStamp=stamp(tieba),tiebaKey='shared-mind:style-sources:tieba';
  if(tiebaStamp && store.getMeta(tiebaKey,'')!==tiebaStamp) {
    let imported=0;
    try {
      if(statSync(tieba).size>1024*1024) throw new Error('size-limit');
      const all=json(readFileSync(tieba,'utf8'));
      for(const [bar,value] of Object.entries(all || {}).slice(0,20)) {
        for(const sample of (Array.isArray(value?.samples)?value.samples:[]).slice(0,40)) {
          const text=clean(sample.text);
          if(text.length<6 || sensitive.test(text)) continue;
          const sourceId=`${hash(bar)}:${hash(text)}`;
          if(store.observe({source:'reading:tieba-style',sourceId,subject:'self',audience:'public',text:`公开贴吧语风参考，只学说话方式、不照抄或把作者的事当成自己经历：${text}`,at:Date.parse(value.updatedAt)||now})) imported++;
        }
      }
      store.setMeta(tiebaKey,tiebaStamp);results.push({source:'tieba-style',imported});
    } catch {results.push({source:'tieba-style',error:'style-source-unavailable'});}
  } else results.push({source:'tieba-style',skipped:true,missing:!tiebaStamp});
  const fish=join(socialDir,'soul.db'),fishStamp=`${stamp(fish)}:${stamp(fish+'-wal')}`,fishKey='shared-mind:style-sources:fish';
  if(!existsSync(fish)) {results.push({source:'fish-style',missing:true});return results;}
  if(store.getMeta(fishKey,'')===fishStamp) {results.push({source:'fish-style',skipped:true});return results;}
  let db,imported=0;
  try {
    db=new DatabaseSync(fish,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kv'").get()) {results.push({source:'fish-style',missing:true});return results;}
    const rows=db.prepare("SELECT key,value FROM kv WHERE key LIKE 'slang.%' ORDER BY key LIMIT 100").all();
    for(const row of rows) {
      const channel=row.key.slice(6),value=json(row.value);if(!value || !Array.isArray(value.terms)) continue;
      let subject='',audience='private';
      if(channel==='global') {subject='self';audience='public';}
      else if(channel.startsWith('group:')) {subject='self';audience=channel;}
      else if(channel.startsWith('private:')) subject=ownerFor(db,channel,{kind:'fish-soul/qq'}) || `user:channel:qq:${hash('fish:qq:'+channel.slice(8))}`;
      if(!subject) continue;
      const lines=[];
      for(const term of value.terms.slice(0,40)) {
        const t=clean(term.term),meaning=clean(term.meaning);if(!t||!meaning||sensitive.test(t+' '+meaning)) continue;
        lines.push(`梗：${t}；含义：${meaning}`);
      }
      for(const expr of (Array.isArray(value.expressions)?value.expressions:[]).slice(0,40)) {
        const cue=clean(expr.situation),style=clean(expr.style);if(!cue||!style||sensitive.test(cue+' '+style)) continue;
        lines.push(`适用场合：${cue}；表达方式：${style}`);
      }
      for(const text of lines.slice(0,80)) {
        if(store.observe({source:'style:fish-qq',sourceId:`${hash(channel)}:${hash(text)}`,subject,audience,text,at:Number(value.learnedAt)||now})) imported++;
      }
    }
    store.setMeta(fishKey,fishStamp);results.push({source:'fish-style',imported});
  } catch {results.push({source:'fish-style',error:'style-source-unavailable'});}
  finally {db?.close();}
  return results;
}
