import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';

// Every Host SDK and ordinary dependency resolves from this project's own tree.
const own = createRequire(import.meta.url);
const dependencyRoot = realpathSync(new URL('../node_modules/', import.meta.url)) + sep;
for (const name of ['@deepseek-ai/dsh-credentials', '@deepseek-ai/schemastery', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-commands', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tools', 'qrcode', 'qrcode-terminal']) {
  assert.ok(realpathSync(own.resolve(name)).startsWith(dependencyRoot), `SDK_OUTSIDE_PROJECT: ${name}`);
}
assert.ok(realpathSync(new URL(import.meta.resolve('@tencent-connect/qqbot-nodejs'))).startsWith(dependencyRoot));
let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { networkCalls++; throw new Error('NETWORK_FORBIDDEN_IN_NATIVE_IMPORT_TEST'); };
let native, WeixinConfig, QqbotConfig, wxSession, qqSession;
try {
  native = await import('../channels/native/index.js');
  ({ Config: WeixinConfig } = await import('../channels/native/weixin.js'));
  ({ Config: QqbotConfig, sessionIdFor: qqSession } = await import('../channels/native/qqbot.js'));
  ({ sessionIdFor: wxSession } = await import('../channels/native/weixin-runtime.js'));
} finally { globalThis.fetch = originalFetch; }

test('the real independent native entrypoint imports and applies with zero network or transport effects', async () => {
  assert.equal(native.name, 'one-fish-native');
  const effects = [], services = new Map(); let secretResolutions = 0;
  const ctx = {
    credentials: { describe: async () => ({ configured: false, writable: true }), resolve: () => { secretResolutions++; throw new Error('UNEXPECTED_SECRET_READ'); } },
    provide: (name, value) => services.set(name, value),
    effect: factory => effects.push(factory()),
  };
  const service = native.apply(ctx, { home: '/fixture/one-fish' });
  assert.equal(service, services.get('oneFishNative'));
  assert.equal(typeof service, 'function'); assert.equal(typeof service.dispose, 'function');
  for(const name of ['oneFishWeixin','oneFishQqbot']) {
    const channel=services.get(name); assert.equal(typeof channel.status,'function');
    const action=channel.action; assert.equal((await action('status')).connected,false);
  }
  assert.equal((await services.get('oneFishWeixin').action('qqbot.connect')).error.code,'UNKNOWN_NATIVE_ACTION');
  assert.equal(effects.length, 1);
  const status = await service.status();
  assert.equal(status.channels.weixin.connected, false);
  assert.equal(status.channels.qqbot.connected, false);
  assert.equal(networkCalls, 0); assert.equal(secretResolutions, 0);
  await service(); await effects[0](); await service.dispose();
  assert.equal((await service.status()).mounted, false);
});

test('actual native schemas default to the new private credential references', () => {
  const parse = (schema, value) => typeof schema === 'function' ? schema(value) : schema.parse(value);
  assert.equal(parse(WeixinConfig, { cwd: '/fixture' }).credentialRef, 'ONE_FISH_WEIXIN_CREDENTIAL');
  assert.equal(parse(QqbotConfig, { cwd: '/fixture' }).appSecretRef, 'ONE_FISH_QQBOT_APP_SECRET');
});

test('actual native session functions cannot reopen the old plugin namespaces', () => {
  const wx = wxSession('fixture-account', { from_user_id: 'fixture-person' });
  assert.match(wx, /^one-fish-weixin-v1/);
  const qq = qqSession('fixture-account', { kind: 'c2c', senderId: 'fixture-person' });
  assert.match(qq, /^one-fish-qqbot-v1/);
});
