const number = (name, min, max) => ({ name, type: 'number', min, max });
const bool = name => ({ name, type: 'boolean' });
const list = name => ({ name, type: 'list' });
const text = name => ({ name, type: 'text' });
const select = (name, options) => ({ name, type: 'select', options });
export const FIELD_GROUPS = {
  memory: [bool('learningEnabled'), bool('personaEverywhere'), number('contextChars',400,12000), number('memoryChars',100,8000), number('personaChars',100,3000), number('maxRecall',1,20), number('expressionChars',0,800), number('maxExpressions',0,4), number('maxDailyCalls',0,100), number('learningCooldownMs',1000,86400000), number('observationChars',100,6000)],
  weixin: [select('accessPolicy',['disabled','allowlist','open']), list('allowFrom'), text('cwd'), text('agentPreset'), text('permissionPreset'), select('imageInputMode',['auto','always','never']), number('responseTimeoutMs',1), number('loginTimeoutMs',1)],
  qqbot: [text('appId'), select('c2cPolicy',['disabled','allowlist','open']), list('c2cAllowFrom'), select('groupPolicy',['disabled','allowlist','open']), list('groupAllowFrom'), bool('requireMentionInGroup'), bool('ignoreOtherMentions'), text('cwd'), text('agentPreset'), select('imageInputMode',['auto','always','never']), number('responseTimeoutMs',1), number('startupTimeoutMs',1)],
  onebot: [text('wsUrl'), { name:'accessToken', secret:true }, list('privateAllowList'), list('groupAllowList'), bool('allFriends'), bool('allGroups'), bool('mentionOnly'), number('replyWindowMinutes',1,1440), number('batchMs',0,15000), list('callNames')],
  douyin: [bool('autoReply'), list('allowList'), list('groups'), bool('groupReply'), bool('replyAll'), text('masterName'), text('masterUid'), number('replyWindowMinutes',1,1440), select('browser.kind',['edge','chrome','chromium','brave']), text('browser.customPath'), select('window',['visible','background']), bool('browse.enabled'), select('browse.mode',['http','browser']), number('browse.perDay',0,12), number('browse.videosPerSession',1,6)],
  tieba: [bool('enabled'), list('bars'), list('keywords'), bool('allowChatRun'), bool('autoReply'), bool('answerQuestions'), bool('allowSubReply'), bool('allowMentionReply'), bool('allowNewThread'), bool('allowImages'), bool('evolvePersona'), number('readPerRound',1,200), number('replyPerRound',0,20), number('replyPerDay',0,200), number('replyGapSec',0,3600), { name:'personaText', type:'multiline' }],
  persona: [text('name'), { name:'description',type:'multiline' }, { name:'personality',type:'multiline' }, { name:'scenario',type:'multiline' }, bool('fresh')],
  bridge: [list('allowFrom'), bool('replyEnabled'), text('cwd'), text('agentPreset'), bool('requireMentionInGroup'), bool('streamReply'), number('maxMessageChars',200,10000)],
};
export const BRIDGE_CREDENTIAL_FIELDS = {
  wechat: [{name:'token',secret:true},{name:'accountId',secret:true},{name:'baseUrl',secret:true}],
  qq: [{name:'appId',secret:true},{name:'appSecret',secret:true}],
  onebot: [{name:'accessToken',secret:true}],
  telegram: [{name:'botToken',secret:true},{name:'proxy',secret:true}],
  feishu: [{name:'appId',secret:true},{name:'appSecret',secret:true}],
};
export const ACTIONS = {
  memory:['status','actions','config.get','config.patch','sync','maintain','learning.run'],
  native:['status','weixin.login.start','weixin.login.poll','weixin.login.verify','weixin.login.cancel','weixin.connect','weixin.disconnect','weixin.configure','qqbot.connect','qqbot.disconnect','qqbot.configure','qqbot.secret.set'],
  social:['status','capabilities','config.get','config.patch','online.set','background.set','qq.config','douyin.config','douyin.browser.start','douyin.browser.close','douyin.screenshot','douyin.click','douyin.window','douyin.selfcheck','douyin.browse','douyin.post','douyin.video','douyin.comments','bili.config','bili.qr.start','bili.qr.poll','bili.logout','bili.browse','bili.post','request'],
  tieba:['status','actions','config.get','config.save','cookie.set','cookie.clear','collect','run','stop'],
  bridge:['list','add','config','login.start','login.poll','start','stop'],
};
