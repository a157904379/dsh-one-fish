import { createHash, randomBytes } from 'node:crypto';
const digest=x=>createHash('sha256').update(String(x)).digest('hex');
const known=s=>Boolean(s && s.startsWith('user:') && !s.startsWith('user:unknown'));
const privateActor=scope=>scope?.audience==='private' && known(scope.subject) && (scope.role==='operator' || scope.identityVerified===true);

export function installIdentities(store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS shared_identity_links(alias TEXT PRIMARY KEY,subject TEXT NOT NULL,platform TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS shared_identity_codes(code_hash TEXT PRIMARY KEY,subject TEXT NOT NULL,expires_at INTEGER NOT NULL,used_at INTEGER);
    CREATE TABLE IF NOT EXISTS shared_identity_attempts(actor TEXT PRIMARY KEY,at INTEGER NOT NULL,count INTEGER NOT NULL);`);
  store.resolveIdentity=function(scope) {
    if(!scope) return null;
    if(!known(scope.subject)) return {...scope,subjects:[]};
    const link=this.db.prepare('SELECT subject FROM shared_identity_links WHERE alias=?').get(scope.subject);
    let subject=scope.subject;
    const visited=new Set();
    while(!visited.has(subject) && visited.size<32) {visited.add(subject);const next=this.db.prepare('SELECT subject FROM shared_identity_links WHERE alias=?').get(subject)?.subject;if(!next)break;subject=next;}
    const aliases=this.db.prepare('SELECT alias FROM shared_identity_links WHERE subject=? ORDER BY at DESC LIMIT 30').all(subject).map(r=>r.alias);
    return {...scope,originalSubject:scope.originalSubject ?? scope.subject,subject,subjects:[...new Set([subject,...aliases])],linked:Boolean(link),identityVerified:scope.identityVerified===true || scope.role==='operator'};
  };
  store.issueIdentityLink=function(scope) {
    if(!privateActor(scope)) return {ok:false,error:'请从已确认身份的私聊或本机网页生成绑定口令'};
    const subject=this.resolveIdentity(scope).subject,now=this.now(),code=`FISH-${randomBytes(12).toString('hex').toUpperCase()}`;
    this.db.prepare('DELETE FROM shared_identity_codes WHERE expires_at<? OR used_at IS NOT NULL').run(now);
    this.db.prepare('INSERT INTO shared_identity_codes VALUES(?,?,?,NULL)').run(digest(code),subject,now+600000);
    return {ok:true,code,expiresAt:now+600000,instruction:'10分钟内，在另一个平台与鱼的私聊中发送：绑定记忆 '+code+'。口令只用一次，请勿发到群里。'};
  };
  store.acceptIdentityLink=function(code,scope) {
    if(!privateActor(scope) || scope.role==='operator') return {ok:false,error:'请在要绑定的平台私聊中使用口令'};
    const now=this.now(),actor=scope.originalSubject ?? scope.subject;
    const attempt=this.db.prepare('SELECT at,count FROM shared_identity_attempts WHERE actor=?').get(actor);
    if(attempt && now-attempt.at<600000 && attempt.count>=5) return {ok:false,error:'尝试较多，请10分钟后再试'};
    this.db.prepare('INSERT INTO shared_identity_attempts VALUES(?,?,1) ON CONFLICT(actor) DO UPDATE SET at=excluded.at,count=CASE WHEN excluded.at-shared_identity_attempts.at<600000 THEN shared_identity_attempts.count+1 ELSE 1 END').run(actor,now);
    const token=String(code ?? '').trim().toUpperCase();
    if(!/^FISH-[A-F0-9]{24}$/.test(token)) return {ok:false,error:'绑定口令格式有误'};
    const row=this.db.prepare('SELECT subject FROM shared_identity_codes WHERE code_hash=? AND used_at IS NULL AND expires_at>?').get(digest(token),now);
    if(!row) return {ok:false,error:'口令已过期或已使用，请回原平台生成新的口令'};
    const current=this.db.prepare('SELECT subject FROM shared_identity_links WHERE alias=?').get(actor);
    if(current && current.subject!==row.subject) return {ok:false,error:'当前平台身份已有不同绑定，请从本机网页核对'};
    const target=this.resolveIdentity({subject:row.subject}).subject;
    if(actor===target) return {ok:false,error:'这是原平台身份，请到另一个平台使用口令'};
    if(actor==='user:master' && target!=='user:master') return {ok:false,error:'主人身份保留在本机，请从本机生成绑定口令'};
    const accepted=this.transaction(()=>{
      const used=this.db.prepare('UPDATE shared_identity_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?').run(now,digest(token),now);
      if(Number(used.changes)!==1) return false;
      this.db.prepare('UPDATE shared_identity_links SET subject=? WHERE subject=?').run(target,actor);
      this.db.prepare('INSERT INTO shared_identity_links VALUES(?,?,?,?) ON CONFLICT(alias) DO UPDATE SET subject=excluded.subject,platform=excluded.platform,at=excluded.at').run(actor,target,String(scope.platform || scope.transport || 'channel').slice(0,40),now);
      return true;
    });
    if(!accepted) return {ok:false,error:'口令已过期或已使用，请回原平台生成新的口令'};
    return {ok:true,linked:true,platform:scope.platform || scope.transport || 'channel',note:'已确认为同一个人；各平台私聊将共享此人的记忆，群聊仍只使用本群及公开内容。'};
  };
  store.identitySummary=function(scope) {
    const resolved=this.resolveIdentity(scope);
    if(!resolved) return {known:false};
    return {known:known(resolved.subject),platform:resolved.platform || 'web',linked:resolved.linked===true,owner:resolved.subject==='user:master',linkedPlatforms:known(resolved.subject)?this.db.prepare('SELECT platform,count(*) AS accounts FROM shared_identity_links WHERE subject=? GROUP BY platform').all(resolved.subject):[]};
  };
}
