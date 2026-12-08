# Native 与 bridge 独立内置接入

本文件记录新版独立模块的真实控制契约。模块源码位于 `channels/native` 与 `channels/bridge`，统一页面、HTTP权限边界及工具入口由项目根控制层提供。旧 DSH 平台插件不是运行依赖；DSH 自身服务与独立 SDK 仍按宿主/包依赖提供。

## 原生模块

`channels/native/index.js` 导出 `name='one-fish-native'` 与 `apply(ctx, config)`。`apply` 仅注册 `oneFishNative`，不创建真实传输实例、不扫码、不建控制 socket、不启动接收循环。卸载时停止本模块已显式开启的连接。

根模块调用示例：

```js
import * as native from './channels/native/index.js';
native.apply(ctx, {
  ...config.native,
  home: dataRoot,
  cwd: config.cwd,
  configSection: 'native',
});
const service = ctx.get('oneFishNative');
await service.status();
await service.action('weixin.login.start', {});
```

`config.home` 是 One Fish 数据根，默认 `join(DSH_HOME || ~/.dsh, 'one-fish')`，微信游标写入其 `native/weixin/cursors/<account-hash>.sync.json`。新会话命名空间为 `one-fish-weixin-v1` 与 `one-fish-qqbot-v1`，不恢复旧插件命名空间。不会读取旧配置、cookie或旧凭据文件；现有正式状态须后续显式迁移。

DSH 服务依赖：`agentDefaultModel`、`agentPresets`、`agents`、`approval`、`attachments`、`commands`、`credentials`、`llm`、`permissionPresets`、`sessionPersistence`、`sessionQuery`、`systemPrompt`。源码静态导入的宿主包为 `@deepseek-ai/dsh-commands`、`dsh-credentials`、`dsh-llm`、`dsh-session`、`dsh-tools`、`schemastery`。这些是 DSH 宿主 API，不是微信/QQ/bridge插件依赖。

普通依赖固定为 `@tencent-connect/qqbot-nodejs@1.0.5`（MIT，使用 `ws@8.23.0`）、`qrcode-terminal@0.12.0`（Apache-2.0，仅保留底层显示函数，默认新登录UI不调用终端显示）。网页二维码可用根项目已有 `qrcode@1.5.4` 渲染。出处、摘要与修复记录见 `channels/native/UPSTREAM.json`，完整许可见 `licenses/native-*`。

## 状态与动作

`status()` 返回 `ok/mounted/defaultOffline/channels`；每个通道只有平台类型、传输类型、enabled/connected/configured、凭据可写性、状态、阶段及固定错误码。QQ只返回 `appIdConfigured` 布尔值。常规状态不返回账户ID、会话ID、用户名、AppID正文、秘密、二维码或登录操作编号。

所有动作返回 `{ok:true,...}` 或 `{ok:false,error:{code,message}}`，底层异常文本不会透传。原生SDK日志也只输出静态通道/严重级别事件，忽略SDK任意参数，避免网络错误泄露标识或凭据。

| 动作 | 入参 | 结果与真实效果 |
| --- | --- | --- |
| `status` | `{}` | 同 `status()` |
| `weixin.login.start` | `{refresh?:boolean}` | 立即返回 `{attempt,state:'starting'}`；后台调用内置官方 iLink QR 流程，`refresh`取消旧流程再创建。不会调用旧CLI。 |
| `weixin.login.poll` | `{attempt:string}` | `starting/qr/verification-required/connected/error/cancelled`；只有匹配的活跃操作且阶段为 `qr` 时返回 `qrUrl`，用于本人设置页临时渲染。`needsVerification=true`时需要手机显示的验证数字。扫码完成后的结果不含token或账户。 |
| `weixin.login.verify` | `{attempt:string,value:string}` | 仅匹配正在等待的操作接受1到12位数字，返回 `verifying`，数字只交给该官方iLink轮询，不回显、不入状态；取消/刷新会终止等待，不回退终端。 |
| `weixin.login.cancel` | `{}` | 停止该模块微信登录/连接，返回 `cancelled`。已连接通道也会停止。 |
| `weixin.connect` | `{}` | 只恢复独立凭据引用；未配置返回 `CREDENTIAL_NOT_CONFIGURED`，不自动扫码。 |
| `weixin.disconnect` | `{}` | 停止微信传输；不删除凭据。 |
| `weixin.configure` | 允许的非秘密配置字段 | 用宿主 `configEditor.edit`保存 `entry.native.weixin`；运行或登录中返回 `CHANNEL_BUSY`。 |
| `qqbot.configure` | 允许的非秘密配置字段 | 保存 `entry.native.qqbot`，可填AppID、cwd、私聊/群策略。 |
| `qqbot.secret.set` | `{value:string}` | 只写宿主独立 `ONE_FISH_QQBOT_APP_SECRET`引用，返回configured布尔，不回显输入。只供本人设置UI；模型工具应排除此秘密输入动作。 |
| `qqbot.connect` | `{}` | 要求AppID和独立secret引用均存在；显式启动官方QQBot SDK。 |
| `qqbot.disconnect` | `{}` | 停止SDK；不删除凭据。 |

微信使用独立 `ONE_FISH_WEIXIN_CREDENTIAL`，内置登录实现通过 `ctx.credentials.set`保存，在Host内部解析/消费。QQ使用独立 `ONE_FISH_QQBOT_APP_SECRET`。旧 `WEIXIN_ILINK_CREDENTIAL`、`QQBOT_APP_SECRET`均不自动复用。

默认微信 `accessPolicy='disabled'`，QQ `c2cPolicy='disabled'`、`groupPolicy='disabled'`。因此扫码/连接与开始自动回复分离；用户在新UI保存预定测试对象的allowlist后才放行。动作 `configure`默认使用root entry的 `native`子节；若root使用不同配置结构，可传 `configSection`或异步 `persistConfig(kind,patch)`回调。该回调须遵循DSH config editor，不直接改profile文件。保存普通配置可能触发宿主原生重组，UI应在成功后重新查询状态。

允许的微信字段：`cwd,agentPreset,permissionPreset,accessPolicy,allowFrom,imageInputMode,responseTimeoutMs,loginTimeoutMs`。允许的QQ字段：`appId,cwd,agentPreset,c2cPolicy,c2cAllowFrom,groupPolicy,groupAllowFrom,requireMentionInGroup,ignoreOtherMentions,imageInputMode,responseTimeoutMs,startupTimeoutMs`。秘密、数据路径、旧状态路径与control socket字段不从UI任意接受。

根层HTTP建议统一为 `POST /api/one-fish/action`，把 `{component:'native',action,args}`分派到上述service；也可用统一root自己的等价契约。登录二维码及secret动作须仅向当前认证owner设置页面提供；常规模型工具只暴露状态与合适非秘密动作，不能把二维码/绑定权限操作自动披露给其他身份。根层应在调用前做owner/CSRF/来源检查，模块不是独立公网权限网关。

## 内置范围与保留修复

微信内置原 `dist/index.js`派生逻辑及完整 `chunk-KXS44R2N.js`的iLink、媒体、扫码协议和control helper源码。原独立CLI provider创建器已移除；旧 `/weixin-login`注册及旧socket生命周期未挂载。新统一service直接调用本地 `WeixinHarnessBridge.requestLogin`，二维码无需回旧终端。相对导入均指向项目内部文件。

QQ内置原派生Host与 `qq-turn-runtime.js`。保留 UserMessage → inbox claimed turn → turn/end 归属；只采集所属轮次最终完整、非interrupted、无tool-call的assistant；超时取消仅作用所属轮次；命令ALS guard丢弃同一取消命令的迟到输入。新增加SDK ready/resumed/disconnected与失败标志，状态反映实际连接而不是Host已挂载。

本地源码不再使用 `resolveInstalledImport`、profile查找或旧插件class。`UPSTREAM.json`中的包名只用于出处说明，静态SDK imports与DSH host API保持独立。

## bridge与外部协议边界

`channels/bridge/index.js`导出 `name='one-fish-bridge'`、`apply(ctx,config)`并提供 `oneFishBridge.status()/action()`。不启动原bridge整体proxy/tunnel应用，不加载旧Client或导航。默认 `autoStart=false`；数据根为 `home/bridge`，DSH凭据records scope为 `one-fish-bridge/<本地slot>`。桥创建的本地slot编号只用于新插件设置定位，不是平台账号。

`await status()` 返回 `{module,state,autoStart:false,slots,supportedPlatforms,constraints}`。slots只包含本地slot编号、platform/state/connected/configured/loginPhase/errorCode，以及hasAccount/hasSession/allowFromCount等布尔/计数；账号与会话值、秘密、正文和二维码不进入状态。`action`统一返回 `{ok:true,value}` 或 `{ok:false,error:{code,message}}`。

| bridge动作 | 入参 | 行为 |
| --- | --- | --- |
| `list` | `{}` | 脱敏状态清单 |
| `add` | `{platform,config?,credentials?}` | platform为wechat/qq/onebot/telegram/feishu，创建独立本地slot，返回value.id；credentials只写官方record，不回显。 |
| `config` | `{id,config?,credentials?}` | 只在停止状态修改该slot；秘密与公开设置分开。 |
| `login.start` | `{id,refresh?}` | 微信/飞书生成本人可见二维码；成功只保存新的独立credentials，仍需显式start。 |
| `login.poll` | `{id}` | 返回 `{id,phase,errorCode,qr}`；qr为临时data URL，仅用于本人登录页。 |
| `start` / `stop` | `{id}` | 显式启停所选slot；无自动恢复或旧账号导入。 |

QQ Bot的bridge扫码附加能力返回 `CONNECTOR_NOT_DISTRIBUTED`；onebot/telegram没有网页登录流程，返回 `UNSUPPORTED_LOGIN`。其他失败使用固定脱敏错误码，不透传SDK响应。桥的真实隔离回归及SDK许可验证由bridge子审查补充；上述契约不表示已进行真人登录或收发。

原bridge的可选 `@tencent-connect/qqbot-connector@1.2.0`声明UNLICENSED且无许可文件，原源码亦明确不可内联。新项目不分发该SDK；其附加官方QQBot扫码绑定能力须明确返回 `CONNECTOR_NOT_DISTRIBUTED`，普通QQBot使用独立MIT SDK+AppID/Secret流程。不得把QQBot此功能误标为个人QQ登录。

fish个人QQ是 **OneBot 11正向Universal WebSocket外部协议服务**，不是原DSH fish插件依赖。独立One Fish内置连接器和新配置UI即可；网关可来自用户已有设备/独立部署，安装网关和登录个人QQ另列真实条件。不应为满足“独立插件”偷偷依赖原 `dsh-fish-soul`或自动安装全局QQ。

## 已执行验证与未验层

2026-12-07本轮：`tests/native-controller.test.mjs`16/16通过，0失败；7个native JS均通过 `node --check`。这些测试使用合成工厂，不调用平台、不扫码、不发消息、不读真实凭据。覆盖默认offline、缺凭据短路、独立引用、QR生命周期/刷新/取消、错误脱敏、配置保存、相对闭包、最终回复过滤和取消命令ALS guard。

真实安装环境入口导入、打包后闭包、全部既有QQ轮次回归、DSH实际挂载、新统一界面的owner/明暗主题/操作反馈，以及微信/QQ真人收发，需继续各自留证。复制源码与隔离测试不会被记作真人连接或收发通过。任何依赖解析若仍使用旧profile钩子，仅能用于迁移审计，不是独立验证。
