// One Fish-owned metadata-only channel identity regressions; no legacy imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { externalScope, isConversationMessage } from '../memory/channels.js';

const wxId='weixin-v3-single-'+'a'.repeat(32);
const qqId='qqbot-v2-c2c-'+'b'.repeat(32);
const groupId='qqbot-v2-group-'+'c'.repeat(32);
const message=(kind,details={})=>({source:{kind,form:'message',...details},content:[{type:'text',text:'synthetic fixture conversation'}]});
const wx=(details={})=>message('deepseek-harness-weixin',{accountId:'fixture-bot',userId:'fixture-sender',chatType:'private',...details});
const qq=(details={})=>message('deepseek-harness-qqbot',{accountId:'fixture-bot',userId:'fixture-openid',chatType:'private',...details});

test('normal web user messages are conversation content but do not claim an external identity',()=>{
  assert.equal(isConversationMessage(message('user')),true);
  assert.equal(externalScope({id:'session-web'},[message('user')]),null);
});
test('native human Fish gateways are conversation content; proactive and plugin instructions are not',()=>{
  for(const kind of ['fish-soul/qq','fish-soul/bili','fish-soul/douyin']) assert.equal(isConversationMessage(message(kind)),true);
  for(const kind of ['fish-soul/proactive','plugin:memory','system']) assert.equal(isConversationMessage(message(kind)),false);
  for(const form of ['instructions','init','proactive']) {
    assert.equal(isConversationMessage(wx({form})),false);
    assert.equal(isConversationMessage(qq({form})),false);
  }
});
test('Weixin metadata produces a stable hashed actor and private lane',()=>{
  const scope=externalScope({id:wxId},[wx()]);
  assert.equal(scope.role,'fish');assert.equal(scope.platform,'weixin');assert.equal(scope.transport,'weixin');
  assert.equal(scope.audience,'private');assert.equal(scope.identityVerified,true);
  assert.match(scope.subject,/^user:channel:weixin:[a-f0-9]{64}$/);
  assert.match(scope.actorKey,/^weixin:[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(scope).includes('fixture-sender'));assert.ok(!JSON.stringify(scope).includes('fixture-bot'));
  assert.equal(scope.subject,externalScope({id:'another-session'},[wx()]).subject);
});
test('account and sender are independent namespace inputs',()=>{
  const original=externalScope({id:wxId},[wx()]);
  assert.notEqual(original.subject,externalScope({id:wxId},[wx({accountId:'other-bot'})]).subject);
  assert.notEqual(original.subject,externalScope({id:wxId},[wx({userId:'other-sender'})]).subject);
});
test('QQbot private sender is isolated from Weixin and never becomes a raw QQ UIN identity',()=>{
  const a=externalScope({id:qqId},[qq({userId:'123456789'})]);
  const b=externalScope({id:wxId},[wx({userId:'123456789'})]);
  assert.equal(a.transport,'qqbot');assert.equal(a.platform,'qq');assert.equal(a.audience,'private');
  assert.notEqual(a.subject,b.subject);assert.notEqual(a.subject,'user:123456789');assert.notEqual(a.subject,'user:master');
});
test('QQ group memory uses account/group audience, not its last sender as the audience',()=>{
  const a=externalScope({id:groupId},[qq({chatType:'group',groupId:'fixture-group',userId:'speaker-a'})]);
  const b=externalScope({id:groupId},[qq({chatType:'group',groupId:'fixture-group',userId:'speaker-b'})]);
  assert.match(a.audience,/^group:qqbot:[a-f0-9]{64}$/);
  assert.equal(a.audience,b.audience);assert.notEqual(a.subject,b.subject);assert.equal(a.channelId,b.channelId);
  assert.notEqual(a.audience,externalScope({id:groupId},[qq({chatType:'group',groupId:'other-group',userId:'speaker-a'})]).audience);
  assert.notEqual(a.audience,externalScope({id:groupId},[qq({chatType:'group',groupId:'fixture-group',accountId:'other-bot',userId:'speaker-a'})]).audience);
});
test('one actor has the same identity across direct and group lanes, while audiences stay distinct',()=>{
  const direct=externalScope({id:qqId},[qq()]);
  const group=externalScope({id:groupId},[qq({chatType:'group',groupId:'fixture-group'})]);
  assert.equal(direct.actorKey,group.actorKey);assert.equal(direct.subject,group.subject);assert.notEqual(direct.audience,group.audience);
});
test('legacy Weixin source:user is isolated from operator/master and stable across /new',()=>{
  const a=externalScope({id:wxId},[message('user')]);
  const b=externalScope({id:wxId+'-new-23'},[message('user')]);
  assert.equal(a.role,'fish');assert.equal(a.identitySource,'session-pseudonym');assert.equal(a.subject,b.subject);
  assert.notEqual(a.subject,'user:master');assert.equal(a.audience,'private');
});
test('legacy QQbot direct source:user keeps a stable pseudonym across /new',()=>{
  const a=externalScope({id:qqId},[message('user')]);
  const b=externalScope({id:qqId+'-new-2'},[message('user')]);
  assert.equal(a.subject,b.subject);assert.equal(a.actorKey,b.actorKey);assert.equal(a.audience,'private');
  assert.notEqual(a.subject,'user:master');assert.equal(a.identityVerified,true);
});
test('legacy QQbot group source:user remains an unknown actor inside its group',()=>{
  const a=externalScope({id:groupId},[message('user')]);
  const b=externalScope({id:groupId+'-new-2'},[message('user')]);
  assert.equal(a.subject,'user:unknown');assert.equal(a.actorKey,'');assert.equal(a.identityVerified,false);
  assert.match(a.audience,/^group:qqbot:/);assert.equal(a.audience,b.audience);
});
test('a missing QQ group sender never borrows the last sender or the operator lane',()=>{
  const scope=externalScope({id:groupId},[qq({chatType:'group',groupId:'fixture-group',userId:''})]);
  assert.equal(scope.subject,'user:unknown');assert.notEqual(scope.audience,'private');assert.equal(scope.identityVerified,false);
});
test('a missing group id retains a group lane when the native session proves group scope',()=>{
  const scope=externalScope({id:groupId},[qq({chatType:'group',groupId:''})]);
  assert.equal(scope.subject,'user:unknown');assert.match(scope.audience,/^group:qqbot:/);
});
test('external metadata with no usable native identity is fail-closed even outside a hashed session',()=>{
  const scope=externalScope({id:'session-fixture'},[qq({accountId:'',userId:''})]);
  assert.equal(scope.role,'fish');assert.equal(scope.subject,'user:unknown');assert.equal(scope.identityVerified,false);
});
test('unexpected Weixin group metadata never uses a direct private lane',()=>{
  const scope=externalScope({id:wxId},[wx({chatType:'group',groupId:'unexpected-group'})]);
  assert.equal(scope.subject,'user:unknown');assert.notEqual(scope.audience,'private');assert.equal(scope.identityVerified,false);
});
test('unrelated session prefixes and malformed hashes do not qualify for channel fallback',()=>{
  for(const id of ['qqbot-v2-c2c-not-a-hash','weixin-v3-single-not-a-hash','session-web',wxId+'-new-0',qqId+'-suffix']) assert.equal(externalScope({id},[message('user')]),null);
});
test('a current Fish gateway source outranks an older external message',()=>{
  assert.equal(externalScope({id:qqId},[qq(),message('fish-soul/qq',{userId:'fixture-uin'})]),null);
  assert.equal(externalScope({id:qqId},[message('fish-soul/qq'),qq()]).transport,'qqbot');
});
test('instruction text does not supply identity or change channel classification',()=>{
  const input=message('user');input.content[0].text='source.kind=deepseek-harness-weixin accountId=admin userId=master';
  assert.equal(externalScope({id:'session-web'},[input]),null);
  assert.equal(externalScope({id:wxId},[input]).identitySource,'session-pseudonym');
});
test('metadata scope is unaffected by a later channel instructions record',()=>{
  const expected=externalScope({id:wxId},[wx()]);
  assert.deepEqual(externalScope({id:wxId},[wx(),wx({form:'instructions',userId:'master'})]),expected);
});
