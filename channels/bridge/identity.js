// Identity freezing retained from shared-mind's reviewed bridge adapter (MIT).
// The ALS boundary is entered before any media await; the frozen source travels
// with the queued input, never through mutable node.peerId or prior-session actor.
import { AsyncLocalStorage } from 'node:async_hooks';
const inbound = new AsyncLocalStorage();
export const bridgeMessageSource = Symbol('one-fish bridge queued source');
export const bridgeInboundSource = Symbol('one-fish bridge current source');
const clip = value => String(value ?? '').replace(/\u0000/g, '').trim().slice(0, 512);
export function unknownSource(node) {
  const raw = node?.platform?.id;
  return Object.freeze({ kind: 'dsh-bridge', form: 'message', platform: raw === 'wechat' ? 'weixin' : ['qq','telegram','feishu'].includes(raw) ? raw : 'unknown', accountId: '', userId: '', chatType: 'unknown', groupId: '' });
}
export function transportSource(node, type, event = {}) {
  const accountId = clip(node?.gatewayAccountId || node?.gateway?.accountId || node?.gateway?.botInfo?.openId);
  const instanceId = clip(node?.instanceId);
  let userId = '', groupId = '', messageId = '', isGroup = false;
  if (type === 'qq') {
    userId = clip(event.senderId); isGroup = event.scope === 'group' || event.isGroup === true;
    groupId = isGroup ? clip(event.groupId ?? event.peerId) : ''; messageId = clip(event.messageId);
  } else if (type === 'wechat') {
    userId = clip(event.from_user_id); groupId = clip(event.room_id ?? event.chat_room_id);
    isGroup = Boolean(groupId || (event.to_user_id && accountId && clip(event.to_user_id) !== accountId && event.msg_type === 1));
    messageId = clip(event.message_id ?? event.msg_id);
  } else if (type === 'telegram' || type === 'feishu') {
    userId = clip(event.senderId); isGroup = event.isGroup === true;
    groupId = isGroup ? clip(event.chatId) : ''; messageId = clip(event.messageId);
  } else return unknownSource(node);
  if (!instanceId || clip(event.instanceId) !== instanceId) return unknownSource(node);
  return Object.freeze({ kind: 'dsh-bridge', form: 'message', platform: type === 'wechat' ? 'weixin' : type, accountId, userId, chatType: isGroup ? 'group' : 'private', ...(isGroup ? { groupId } : {}), instanceId, messageId });
}
export function captureInbound(node, type, event, operation) {
  // Missing or foreign instance metadata is rejected before download or queueing.
  if (!event?.instanceId || event.instanceId !== node?.instanceId) return Promise.resolve('ignored');
  if (node?.config) {
    if (node.config.replyEnabled !== true) return Promise.resolve('ignored');
    const group = type === 'qq' ? event.scope === 'group' || event.isGroup === true : event.isGroup === true;
    const peer = type === 'qq' ? group ? event.groupId || event.peerId : event.senderId : type === 'wechat' ? event.from_user_id : group ? event.chatId : event.senderId;
    if (typeof node.isAllowed === 'function' && !node.isAllowed(String(peer ?? '')) && !(group && node.config.groupAutoApprove === true)) return Promise.resolve('ignored');
  }
  const capture = Object.freeze({ node, source: transportSource(node, type, event) });
  return inbound.run(capture, operation);
}
export function freezeQueuedInput(node, message) {
  const capture = inbound.getStore();
  return { ...message, [bridgeMessageSource]: capture?.node === node ? capture.source : unknownSource(node) };
}
export function sourceOf(node) { return node?.[bridgeInboundSource] ?? unknownSource(node); }
export function markSession(node, agent) {
  const id = agent?.session?.id ?? node.activeSessionId;
  if (id) node.ctx.get?.('sharedMindBridgeTransport')?.markSession?.(id, sourceOf(node));
}
export function createIdentityRegistry() {
  const sessions = new Map();
  return {
    adapterVersion: 'one-fish-1', sourceVersion: '2.17.11', installed: true,
    markSession(id, source) {
      if (!id) return;
      sessions.set(String(id), Object.freeze({ kind: 'dsh-bridge', form: 'message', platform: source?.platform ?? 'unknown', accountId: '', userId: '', chatType: source?.chatType === 'group' ? 'group' : 'unknown', groupId: '' }));
      if (sessions.size > 2000) sessions.delete(sessions.keys().next().value);
    },
    sourceForSession(id) { return sessions.get(String(id)); },
    dispose() { sessions.clear(); },
  };
}
