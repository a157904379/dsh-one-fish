import { createHash } from 'node:crypto';

// Channel metadata comes from the installed gateway adapter, never from message text.
// QQ Bot sender openids are scoped to a bot account, not interchangeable with QQ UINs.
const WEIXIN = new Set(['deepseek-harness-weixin', 'weixin']);
const QQBOT = new Set(['deepseek-harness-qqbot', 'qqbot']);
const BRIDGE = 'dsh-bridge';
const FISH_HUMAN = new Set(['fish-soul/qq', 'fish-soul/bili', 'fish-soul/douyin']);
const clip = value => String(value ?? '').replace(/\u0000/g, '').trim().slice(0, 512);
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const sessionOf = agent => clip(agent?.id ?? agent?.session?.id);
const transportOf = source => WEIXIN.has(source?.kind) ? 'weixin' : QQBOT.has(source?.kind) ? 'qqbot' : '';
const humanForm = source => source?.form !== 'instructions' && source?.form !== 'init' && source?.form !== 'proactive';
const CONTEXT_FORMS = new Map([
  ['skill-catalog', 'catalog'], ['skill-invocation', 'instructions'],
  ['time-context', 'snapshot'], ['runtime-context', 'snapshot'], ['agent-instructions', 'instructions'],
  ['agent-message', 'relay'], ['subagent-settled', 'notice'], ['working-directory', undefined],
  ['tool-jobs', 'notice'], ['plan-mode', 'notice'], ['model-selection', 'notice'], ['user-approval', undefined],
]);

/** Only known Host-generated context is neutral; an unfamiliar input remains a scope barrier. */
export function isScopeContext(message) {
  const source = message?.source;
  if (/^plugin:memory(?:$|[:/])/.test(String(source?.kind ?? ''))) return true;
  if (CONTEXT_FORMS.get(source?.kind) === source?.form && CONTEXT_FORMS.has(source?.kind)) return true;
  const channel = source?.kind === BRIDGE || FISH_HUMAN.has(source?.kind) || Boolean(transportOf(source));
  return channel && !humanForm(source);
}

export function currentScopeMessage(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (!isScopeContext(list[i])) return list[i];
  }
  return undefined;
}

/** The built-in round task is public context, never a human conversation input. */
export function isTiebaRoundMessage(message) {
  const source = message?.source;
  return source?.kind === 'tieba' && source.platform === 'tieba' && source.audience === 'public' && source.feature === 'round' && Object.keys(source).length === 4;
}

/** Human conversation content; channel instructions and proactive triggers are excluded. */
export function isConversationMessage(message) {
  const source = message?.source;
  if (!humanForm(source)) return false;
  return source?.kind === 'user' || source?.kind === BRIDGE || FISH_HUMAN.has(source?.kind) || Boolean(transportOf(source));
}

function bridgeScope(sessionId, source) {
  const rawPlatform = clip(source.platform).toLowerCase();
  const platform = rawPlatform === 'wechat' ? 'weixin' : rawPlatform;
  const supported = new Set(['weixin', 'qq', 'telegram', 'feishu']);
  const transport = `dsh-bridge:${supported.has(platform) ? platform : 'unknown'}`;
  const accountId = clip(source.accountId);
  const sender = clip(source.userId);
  const groupId = clip(source.groupId);
  const group = source.chatType === 'group' || Boolean(groupId);
  const verified = supported.has(platform) && Boolean(accountId && sender && (!group || groupId));
  const actorDigest = verified ? hash(['channel-actor', transport, accountId, sender]) : '';
  const audienceDigest = group && accountId && groupId
    ? hash(['channel-group', transport, accountId, groupId])
    : actorDigest || hash(['unresolved-channel', transport, sessionId]);
  return {
    role: 'fish', platform: supported.has(platform) ? platform : 'other', transport,
    subject: verified ? `user:channel:${platform}:${actorDigest}` : 'user:unknown',
    actorKey: verified ? `${transport}:${actorDigest}` : '',
    audience: group ? `group:${transport}:${audienceDigest}` : 'private',
    channelId: `${transport}:${group ? 'group' : 'private'}:${audienceDigest}`,
    sessionId, identityVerified: verified, canObserve: verified,
    identitySource: verified ? 'gateway-metadata' : 'unresolved-channel',
  };
}

function legacySession(sessionId) {
  const weixin = /^((?:weixin-v3-single|one-fish-weixin-v1)-[a-f0-9]{32})(?:-new-[1-9]\d*)?$/i.exec(sessionId);
  if (weixin) return { platform: 'weixin', transport: 'weixin', base: weixin[1].toLowerCase(), group: false };
  const qq = /^((?:qqbot-v2|one-fish-qqbot-v1)-(group|c2c)-[a-f0-9]{32})(?:-new-[1-9]\d*)?$/i.exec(sessionId);
  return qq ? { platform: 'qq', transport: 'qqbot', base: qq[1].toLowerCase(), group: qq[2].toLowerCase() === 'group' } : null;
}
function pseudonymScope(sessionId, legacy) {
  const digest = hash(['session-pseudonym', legacy.transport, legacy.base]);
  return {
    role: 'fish', platform: legacy.platform, transport: legacy.transport,
    subject: legacy.group ? 'user:unknown' : `user:channel:${legacy.platform}:${digest}`,
    actorKey: legacy.group ? '' : `${legacy.transport}:${digest}`,
    audience: legacy.group ? `group:qqbot:${digest}` : 'private',
    channelId: `${legacy.transport}:${legacy.group ? 'group' : 'private'}:${digest}`,
    sessionId, identityVerified: !legacy.group, identitySource: 'session-pseudonym',
  };
}
function unknownScope(sessionId, transport, source = {}) {
  const platform = transport === 'qqbot' ? 'qq' : 'weixin';
  const group = source.chatType === 'group' || source.kind === 'group' || Boolean(clip(source.groupId));
  const digest = hash(['unresolved-channel', transport, sessionId]);
  return { role: 'fish', platform, transport, subject: 'user:unknown', actorKey: '',
    audience: group ? `group:${transport}:${digest}` : 'private',
    channelId: `${transport}:${group ? 'group' : 'private'}:${digest}`, sessionId,
    identityVerified: false, identitySource: 'unresolved-channel' };
}

/**
 * Classify installed Weixin / QQ Bot channels before an operator fallback.
 * A legacy hashed session is a stable isolated pseudonym, never proof of master identity.
 * Private memory and human identity are not joined across transports here.
 */
export function externalScope(agent, messages = []) {
  const sessionId = sessionOf(agent);
  const legacy = legacySession(sessionId);
  const current = currentScopeMessage(messages);
  // A known neutral context can trail the current input. Anything else, including
  // missing metadata, stops the lookup rather than borrowing an older speaker.
  if (!current) return legacy ? pseudonymScope(sessionId, legacy) : null;
  const source = current.source;
  if (!humanForm(source)) return null;
  if (source?.kind === BRIDGE) return bridgeScope(sessionId, source);
  if (FISH_HUMAN.has(source?.kind)) return null;
  if (source?.kind === 'user') return legacy ? pseudonymScope(sessionId, legacy) : null;
  if (!transportOf(source)) return null;
  const transport = transportOf(source);
  const platform = transport === 'qqbot' ? 'qq' : 'weixin';
  const accountId = clip(source.accountId);
  const sender = clip(source.userId ?? source.senderId);
  const groupId = clip(source.groupId ?? source.groupOpenid);
  const group = source.chatType === 'group' || Boolean(groupId) || (legacy?.transport === transport && legacy.group);
  // The installed Weixin iLink transport is direct-only. Unexpected group metadata
  // is kept isolated rather than being treated as a direct conversation.
  if (!accountId || !sender || (group && !groupId) || (transport === 'weixin' && group)) {
    if (legacy?.transport === transport) {
      const fallback = pseudonymScope(sessionId, legacy);
      return group && !legacy.group ? unknownScope(sessionId, transport, { ...source, chatType: 'group' }) : fallback;
    }
    return unknownScope(sessionId, transport, source);
  }
  const actorDigest = hash(['channel-actor', transport, accountId, sender]);
  const audienceDigest = group ? hash(['channel-group', transport, accountId, groupId]) : actorDigest;
  return {
    role: 'fish', platform, transport, subject: `user:channel:${platform}:${actorDigest}`,
    actorKey: `${transport}:${actorDigest}`,
    audience: group ? `group:qqbot:${audienceDigest}` : 'private',
    channelId: `${transport}:${group ? 'group' : 'private'}:${audienceDigest}`,
    sessionId, identityVerified: true, identitySource: 'gateway-metadata',
  };
}
