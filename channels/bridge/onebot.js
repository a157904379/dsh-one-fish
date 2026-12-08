// External OneBot v11 forward-WebSocket transport. No gateway installation or
// process management: the operator supplies and owns the external gateway.
import { randomUUID } from 'node:crypto';
export class OneBotGateway {
  constructor(ctx, config = {}, { WebSocketClass } = {}) {
    this.ctx = ctx; this.config = config; this.instanceId = config.instanceId;
    this.WebSocketClass = WebSocketClass; this.status = 'offline'; this.accountId = '';
    this.socket = null; this.pending = new Map(); this.maxPending = 64;
  }
  get configured() { return Boolean(this.config.wsUrl); }
  get capabilities() { return { supportsGroup: true, supportsMedia: true, supportsTyping: false, supportsStreaming: false, supportsButtons: false, maxMessageChars: 2000 }; }
  async start() {
    if (this.status === 'connected') return true;
    if (!this.configured) return false;
    if (this.socket) await this.stop();
    const WS = this.WebSocketClass ?? (await import('ws')).default;
    const options = this.config.accessToken ? { headers: { Authorization: `Bearer ${this.config.accessToken}` } } : {};
    const socket = new WS(this.config.wsUrl, options); this.socket = socket; this.status = 'starting';
    socket.on('message', data => { try { this.receive(JSON.parse(String(data))); } catch { /* invalid external frame */ } });
    socket.on('error', () => { this.status = 'error'; });
    socket.on('close', () => { this.status = 'offline'; for (const p of this.pending.values()) p.reject(Object.assign(new Error('OneBot connection closed'), { code: 'ONEBOT_CLOSED' })); this.pending.clear(); });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.terminate?.(); reject(Object.assign(new Error('OneBot connect timeout'), { code: 'CONNECT_TIMEOUT' })); }, 10000);
      const open = () => { clearTimeout(timer); this.status = 'connected'; resolve(); };
      const error = () => { clearTimeout(timer); reject(Object.assign(new Error('OneBot connection failed'), { code: 'CONNECT_FAILED' })); };
      socket.once('open', open); socket.once('error', error);
    });
    try { const info = await this.call('get_login_info'); this.accountId = String(info?.user_id ?? ''); if (!this.accountId) throw new Error('missing identity'); } catch { await this.stop(); throw Object.assign(new Error('OneBot identity check failed'), { code: 'IDENTITY_UNCONFIRMED' }); }
    return true;
  }
  receive(event) {
    if (event?.echo && this.pending.has(event.echo)) {
      const task = this.pending.get(event.echo); this.pending.delete(event.echo);
      if (event.status === 'ok' && Number(event.retcode ?? 0) === 0) task.resolve(event.data);
      else task.reject(Object.assign(new Error('OneBot action failed'), { code: 'ONEBOT_ACTION_FAILED' }));
      return;
    }
    if (this.status !== 'connected' || event?.post_type !== 'message' || !this.accountId || String(event.self_id ?? '') !== this.accountId) return;
    const isGroup = event.message_type === 'group';
    if (isGroup && this.config.requireMentionInGroup !== false && (!Array.isArray(event.message) || !event.message.some(x => x?.type === 'at' && String(x.data?.qq ?? '') === this.accountId))) return;
    const text = Array.isArray(event.message) ? event.message.filter(x => x?.type === 'text').map(x => String(x.data?.text ?? '')).join('') : String(event.raw_message ?? '');
    const attachments = Array.isArray(event.message) ? event.message.filter(x => x?.type === 'image').map(x => ({ url: x.data?.url || '', contentType: 'image/jpeg' })).filter(x => x.url) : [];
    this.ctx.emit('qq/message', { instanceId: this.instanceId, senderId: String(event.user_id ?? ''), peerId: String(isGroup ? event.group_id : event.user_id), ...(isGroup ? { groupId: String(event.group_id ?? '') } : {}), scope: isGroup ? 'group' : 'c2c', isGroup, messageId: String(event.message_id ?? ''), text, content: text, attachments });
  }
  call(action, params = {}) {
    if (this.status !== 'connected') return Promise.reject(Object.assign(new Error('OneBot offline'), { code: 'OFFLINE' }));
    if (this.pending.size >= this.maxPending) return Promise.reject(Object.assign(new Error('OneBot queue full'), { code: 'BUSY' }));
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(echo); reject(Object.assign(new Error('OneBot timeout'), { code: 'ACTION_TIMEOUT' })); }, 10000);
      this.pending.set(echo, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: err => { clearTimeout(timer); reject(err); } });
      try { this.socket.send(JSON.stringify({ action, params, echo })); } catch { this.pending.get(echo)?.reject(Object.assign(new Error('OneBot send failed'), { code: 'SEND_FAILED' })); this.pending.delete(echo); }
    });
  }
  sendText(peer, text, opts = {}) { const group = opts.scope === 'group'; return this.call(group ? 'send_group_msg' : 'send_private_msg', { [group ? 'group_id' : 'user_id']: peer, message: [{ type: 'text', data: { text: String(text) } }] }); }
  sendMarkdown(peer, text, opts) { return this.sendText(peer, text, opts); }
  sendTyping() { return Promise.resolve(); }
  sendKeyboard() { throw Object.assign(new Error('OneBot buttons unsupported'), { code: 'UNSUPPORTED_CAPABILITY' }); }
  sendMediaFile(peer, file, opts = {}) { const group = opts.scope === 'group'; return this.call(group ? 'upload_group_file' : 'upload_private_file', { [group ? 'group_id' : 'user_id']: peer, file, name: String(file).split(/[\\/]/).pop() }); }
  async stop() { const socket = this.socket; this.socket = null; this.status = 'offline'; for (const task of this.pending.values()) task.reject(Object.assign(new Error('OneBot stopped'), { code: 'STOPPED' })); this.pending.clear(); socket?.close?.(); socket?.terminate?.(); return true; }
  dispose() { return this.stop(); }
}
