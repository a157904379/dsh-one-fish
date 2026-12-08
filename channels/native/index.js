import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { Config as WeixinConfig, WeixinHarnessBridge } from './weixin.js';
import { Config as QqbotConfig, QQHarnessBridge } from './qqbot.js';
import { createNativeController } from './controller.js';

export const name = 'one-fish-native';
export const inject = ['agentDefaultModel','agentPresets','agents','approval','attachments','commands','credentials','llm','permissionPresets','sessionPersistence','sessionQuery','systemPrompt'];

/** Installs controls only. No transport, login, CLI socket or receive loop starts. */
export const apply = (ctx, config = {}) => {
  const controller = createNativeController(ctx, config, {
    credentialRef, WeixinConfig, QqbotConfig,
    WeixinBridge: WeixinHarnessBridge, QqbotBridge: QQHarnessBridge,
  });
  const service = Object.assign(() => controller.dispose(), {
    status: controller.status, action: controller.action, dispose: controller.dispose,
  });
  ctx.provide('oneFishNative', service);
  for (const [kind, serviceName] of [['weixin','oneFishWeixin'],['qqbot','oneFishQqbot']]) {
    const channelStatus=async()=>{const value=await controller.status();return {ok:value.ok,mounted:value.mounted,defaultOffline:true,...value.channels[kind]};};
    ctx.provide(serviceName, {
      status:channelStatus,
      action(actionName, args = {}) {
        if (actionName === 'status') return channelStatus();
        const local=String(actionName || '');
        if (local.includes('.') && !local.startsWith(`${kind}.`) && (local.startsWith('weixin.') || local.startsWith('qqbot.'))) return Promise.resolve({ok:false,error:{code:'UNKNOWN_NATIVE_ACTION',message:'未识别的原生通道动作'}});
        return controller.action(local.startsWith(`${kind}.`)?local:`${kind}.${local}`,args);
      },
    });
  }
  ctx.effect(() => controller.dispose, 'one-fish: native lifecycle');
  return service;
};
