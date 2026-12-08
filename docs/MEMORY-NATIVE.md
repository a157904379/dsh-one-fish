# Memory 与 native 交接

## 阶段 1：已核实（2026-12-07）

- 实际范围为 `memory/**`、`channels/native/**`、`channels/bridge/**`，测试为 `tests/memory*.test.mjs`、`tests/native*.test.mjs`、`tests/bridge*.test.mjs`。旧项目和 release 仅只读回退，本轮未改动。
- 已加载 dsh-doc，按技能读取 plugin-development、host-plugin、practices、user-actions、locate-docs。已核实本机 DSH `0.2.2-rc.5`；读取 credentials、tools、agent、system-prompt 的本机包文档。没有 live Cordis inspector，故 API 证据来自已安装包与源码测试。
- native 当前提供 `oneFishNative.status()/action(name,args)`，默认不构建 transport；bridge 提供 `oneFishBridge.status()/action()` 与兼容身份注册表 `sharedMindBridgeTransport`，默认无连接。
- memory 当前缺统一 service API，且 source 目录仍指旧 fish-soul/tieba-duty，将迁为独立 one-fish 根下的 social/tieba/shared。保留共享身份、群隔离、跨平台一次性绑定与现有 QQ turn 所属修复。
- 已执行现有 native-controller 合成离线回归：16/16 通过，0 失败。未调用平台、未使用真实凭据、未安装或重启 profile。
- 待做：最终依赖闭包/许可证复核、完整本范围重跑及最终交接。

## 阶段 2：接口已实现

`config.home` 最终约定为 **One Fish 数据根**，缺省 `DSH_HOME/one-fish`；不再是 DSH home。根 Host 显式传 `home=root,dataDir=root/memory,socialDir=root/social,tiebaDir=root/tieba,sharedDir=root/shared`，native/bridge 也传 `home=root`。memory 的 `resolveMemoryPaths()` 是本范围唯一解析函数。旧 fish-soul-config、fish-soul、tieba-duty 与 Prime 数据库不再默认扫描；Prime 仅支持显式 `primeDir` 导入。没有旧状态自动迁移。

memory 现在提供 `oneFishMind` 和兼容 `sharedMind` 的同一 service：`active/version/personaText()/socialContext()/decorateSocialPrompt()/status()/action()/authorizeManagement(exec)/dispose()`。导出 `name='one-fish-memory'`、`inject=['tools','systemPrompt','agents']`，不导出独立 Config；根 Config 负责声明配置。`status/actions/config.get/config.patch/sync/maintain/learning.run` 为准确动作清单。`config.patch` 接 `{patch}`，仅接受预算及 `learningEnabled/personaEverywhere`，以传入 `persistConfig(patch)` 或宿主 configEditor 保存 `entry.memory`。学习默认关闭，显式开启后才使用可选的 llm/agentDefaultModel 服务。

原 `/api/shared-mind` 路由和旧发现 JSON 写入已移除；统一 HTTP/owner/CSRF 边界由根 Host 负责。agent-scoped recall、一次性绑定、归档恢复与群边界继续走原有工具 seam，不经管理 action 接受任意 scope。

native 继续提供 `oneFishNative`，另提供 `oneFishWeixin/oneFishQqbot` 的 `status()/action()`；局部 action 可用 `connect/configure/login.start` 等或本通道完整前缀。不同通道前缀返回固定错误。连接成功须确认实际 connected；停止期间迟到失败保持 offline。

bridge 新增 `replyEnabled` 普通布尔设置，默认 false。登录、连接与回复分离；空 allowFrom 不再给首条消息自动授予使用权。显式开启回复且配置白名单后才路由，groupAutoApprove 仍为单独显式开关。身份快照仍在媒体等待前冻结，默认回复关闭时也在媒体下载前退出。

阶段二回归：初次扩大到116项发现1个新测试失败（force sync 未穿透来源60秒缓存），已修 force 传播。修复后受影响 `memory-service + bridge-contract` 31/31 通过，0失败。此前纯记忆/native-controller 65/65 通过。完整最新结果以下列阶段三为准。

## 阶段 3：本范围完成（2026-12-07）

最终命令在项目独立依赖安装成功后执行：

```sh
node --test --test-timeout=30000 tests/memory-*.test.mjs tests/native*.test.mjs tests/bridge*.test.mjs
```

| 测试组 | 通过 | 失败 | 主要证据 |
| --- | ---: | ---: | --- |
| memory | 77 | 0 | 真实 Host 注册、新来源根、显式学习、隐私/群隔离、一次性绑定、衰减、来源撤销、上下文续步 |
| native controller | 18 | 0 | 默认 offline、凭据引用、扫码/验证数字生命周期、刷新取消、固定错误、配置保存、真实 connected 与迟到失败 |
| native entrypoint | 3 | 0 | 实际模块导入、服务别名、默认新凭据引用、新 session 命名空间 |
| QQ turn runtime | 14 | 0 | 最终完整回复、interrupted/tool-call 丢弃、own turn/end、超时取消、ALS 迟到输入、外来轮次保护 |
| bridge | 23 | 0 | 四平台真实内置类构造零网络、实例/会话隔离、QR隔离、OneBot协议fixture、回复与白名单显式开启 |
| **合计** | **135** | **0** | **0 skipped，exit 0** |

原始日志：[最终测试](<../verification/memory-native-final-tests.txt>)。语法与静态闭包审计：[最终审计](<../verification/memory-native-final-audit.json>)。扫描 48 个运行模块，48 个 `node --check` 全过，相对模块缺项 0，旧插件 resolver/profile 依赖与本机硬编码路径发现 0；10 份本范围原始通道许可文件存在并记录 SHA256。

此前 native 入口出现 `@tencent-connect/qqbot-nodejs` 缺包，属于项目依赖尚未安装的中间失败；主代理完成项目 `pnpm install` 后，真实入口与完整 QQ 回归均通过，未把普通 SDK fallback 到旧 profile。

另执行一次 **无测试 resolver hook** 的直接导入，memory/native/weixin/qqbot/bridge 五个入口全部成功，11 个运行包均已声明、均从本项目 `node_modules` 解析，fetch 调用 0。证据：[直接导入](<../verification/memory-native-direct-import.json>)。QQ SDK 是 ESM-only；解析审计使用 `import.meta.resolve`，不使用 CommonJS `require.resolve` 判断其入口。

本机 DSH SDK 版本为 `0.2.2-rc.5`；`memory-sdk` 与 bridge 兼容测试允许仅核心 `@deepseek-ai/*` 测试锚点 fallback，已在测试头注明。最终直接导入证据没有该 hook。以上属于离线功能、实际 SDK 兼容与项目依赖闭包验证，**没有标为空环境打包总验收**。打包后的独立空环境、统一 Client 与根 Host 总验收归主代理；真人登录、平台收发和浏览器渲染均未执行。未读取真实凭据、未联网平台、未安装/重启现有 profile。

## 根 Host 最终接入表

| 组件 | 调用与服务 | 注入及返回 |
| --- | --- | --- |
| memory | [入口](<../memory/index.js>) 的 `apply(ctx,{home:root,dataDir:root/memory,socialDir:root/social,tiebaDir:root/tieba,sharedDir:root/shared,...memoryConfig})` | `inject=['tools','systemPrompt','agents']`；返回可调用 disposer，附带完整 `oneFishMind` API；`sharedMind` 为同对象兼容名；无独立 `Config` 导出 |
| native | [入口](<../channels/native/index.js>) 的 `apply(ctx,{...nativeConfig,home:root,cwd,weixin,qqbot,persistConfig})` | 注入 agentDefaultModel/agentPresets/agents/approval/attachments/commands/credentials/llm/permissionPresets/sessionPersistence/sessionQuery/systemPrompt；返回可调用 `oneFishNative` disposer，附带 `status/action/dispose`，并注册 `oneFishWeixin/oneFishQqbot` |
| bridge | [入口](<../channels/bridge/index.js>) 的 `apply(ctx,{home:root})` | `inject=['agents','sessions','credentials']`；返回可调用 `oneFishBridge` disposer，附带原工厂的全部 API；另注册身份 seam `sharedMindBridgeTransport` |

根只挂载 native 一次，两种单通道服务是同一 controller 的视图。native 的 `persistConfig(kind,patch)` 与 memory 的 `persistConfig(patch)` 签名不同。没有回调时，模块尝试宿主 `configEditor.edit`；根若使用 `ctx.plugin` 子作用域，建议显式传持有根 entry 的回调，避免把配置保存到子插件 entry。

### memory 动作

- `status` / `actions` / `config.get`：统计、动作清单、无路径和秘密的公开配置。
- `config.patch({patch})`：允许 `learningEnabled/personaEverywhere`，以及 `contextChars,memoryChars,personaChars,maxRecall,expressionChars,maxExpressions,maxDailyCalls,learningCooldownMs,observationChars`；校验布尔、整数和范围后持久化。数据目录不从此动作改写。
- `sync`：强制但仍有上限地同步指定来源；`maintain`：本地衰减和归档；`learning.run`：仅显式开启学习时整理待处理经历。action 成功为 `{ok:true,...}`，失败为固定 `{ok:false,error:{code,message}}`。
- 普通个人记忆、身份绑定、归档恢复与人格回滚继续使用已注册的 10 个 `shared_mind_*` agent 工具，不接受根 action 传来的自定义身份范围。外部社交辅助上下文只取 public 资料。

### native 动作与凭据

`oneFishNative.action(name,args)` 使用完整名称：`status`、`weixin.login.start/poll/verify/cancel`、`weixin.connect/disconnect/configure`、`qqbot.connect/disconnect/configure`、`qqbot.secret.set`。单通道视图可省去自身 `weixin.` / `qqbot.` 前缀；其他通道前缀返回固定错误。

登录 start 接 `{refresh?:boolean}`；poll 接 `{attempt}`；verify 接 `{attempt,value}`（1到12位数字）；临时 QR 仅在匹配 poll 中返回 `qr`（PNG data URL）及保留的 `qrUrl`；生成期间取消、刷新或 URL 轮换后会重新核对并丢弃旧图。默认微信 `accessPolicy='disabled'`，QQ `c2cPolicy/groupPolicy='disabled'`。微信独立引用 `ONE_FISH_WEIXIN_CREDENTIAL`，QQ 为 `ONE_FISH_QQBOT_APP_SECRET`，不自动复用原插件引用。`qqbot.secret.set({value})` 只写凭据；此类秘密输入和临时登录材料由根本人设置界面控制投递。

微信允许的普通配置字段：`cwd,agentPreset,permissionPreset,accessPolicy,allowFrom,imageInputMode,responseTimeoutMs,loginTimeoutMs`。QQ字段：`appId,cwd,agentPreset,c2cPolicy,c2cAllowFrom,groupPolicy,groupAllowFrom,requireMentionInGroup,ignoreOtherMentions,imageInputMode,responseTimeoutMs,startupTimeoutMs`。

### bridge 动作与默认回复

`oneFishBridge.status()` 返回脱敏 `{module,state,autoStart:false,slots,supportedPlatforms,constraints}`；`action()` 成功使用 `{ok:true,value}`。动作是 `list`、`add({platform,config?,credentials?})`、`config({id,config?,credentials?})`、`login.start({id,refresh?})`、`login.poll({id})`、`start({id})`、`stop({id})`。平台为 wechat/qq/onebot/telegram/feishu；QQ 扫码附加 connector 保持 `CONNECTOR_NOT_DISTRIBUTED`，OneBot 为外部 Universal WebSocket 协议网关。

`config.replyEnabled` 默认为 false，配置它与 `allowFrom` 后再显式 start 才进入回复路径。`groupAutoApprove` 独立显式启用时才允许新增群。状态仅返回 replyEnabled 和白名单计数，不返回白名单正文、账户、会话、秘密或二维码。资料冻结、入站队列与会话可见性限制继续生效。

## 出处、保留项与最短接续

源码清单与原始 SHA256 记录在 [memory 出处](<../memory/UPSTREAM.json>)、[native 出处](<../channels/native/UPSTREAM.json>)、[bridge 出处](<../channels/bridge/UPSTREAM.json>)。memory 的 identities/expressions 与原 1.1.0 源码摘要一致；其余变更明确记录于 localChanges。原本地 memory manifest 未声明 license 字段，出处文件据实留空；通道 MIT/Apache 的作者许可全文保留在项目 licenses 目录。旧项目原 memory 文件摘要再次核对一致；本轮只读旧项目与安装文档，没有改旧项目或 release。

主代理接续顺序：按上述路径与 service 合入根 Host；UI bridge配置加 replyEnabled；memory学习开关保持默认关闭；通过新的已鉴权根接口调用 status/action；执行整包依赖、打包与隔离目录总验收。阶段三的135项是集成前基线，最新结果以下列阶段四为准。

## 阶段 4：根集成收口（2026-12-08）

### 管理身份门禁

`oneFishMind.authorizeManagement(exec)`（兼容 sharedMind 的同一方法）只返回 Promise<boolean>。内部调用现有 `scopeFor(exec)`，只有当前 scope 的 `role==='operator'` 才返回 true；无 agent、未知/公共/群聊身份、分类异常和已卸载服务均返回 false。外部传来的 role/scope 字段不参与判定，不返回原始身份范围。新输入切换为 unknown 后，前一轮 operator 权限失效。

根 `one_fish_control` 应只在该方法严格返回 true 时执行管理动作；memory 服务或方法缺席时保持关闭。本人网页的已鉴权 UI 请求仍由根 Host 的会话接口验证。实现：[管理判断](<../memory/index.js:143>)；回归：[身份门禁测试](<../tests/memory-service.test.mjs:112>)。

### 微信二维码图片

有效 `weixin.login.poll({attempt})` 现在通过本项目已有 `qrcode.toDataURL` 返回 `qr`（PNG data URL，280px、margin 2），同时保留 `qrUrl`。渲染只发生在匹配的当前 QR 阶段，常规 status 没有图片。渲染 await 后重核对操作、阶段与 URL；取消/刷新/URL 轮换丢弃旧图。生成失败返回固定 `QR_RENDER_FAILED`，保留当前 QR URL，不透传异常文本。

测试使用本机实际 qrcode 验证 PNG 签名，另用合成渲染等待覆盖取消/轮换，以及错误脱敏；没有平台网络调用。

### 默认零计时器

根真实 Host 验收指出原60秒 interval 虽未发起学习，仍在默认配置下分配后台句柄，已修复。`reconcileLearningSchedule()` 仅在 `learningEnabled===true` 时创建一个 interval；默认 false 不调用 setInterval。`config.patch` 保存成功后真实同步启停：false 清除 interval 并取消在途学习，true 恢复一个，重复预算变更不重复分配；卸载清除。手动 sync/maintain 仍可用。实现：[计时器生命周期](<../memory/index.js:214>)；回归：[计时器计数测试](<../tests/memory-service.test.mjs:134>)。

### 最新验证与停写交接

完整本范围收口回归 **139/139 通过，0失败、0跳过，exit 0**：memory 79、native controller 20、native entrypoint 3、QQ turn runtime 14、bridge 23。日志：[收口全组测试](<../verification/memory-native-closeout-tests.txt>)；元数据与两个变更运行文件的语法重核对：[收口审计](<../verification/memory-native-closeout-audit.json>)。运行依赖没有新增包。

已通知 lead 与 clean-acceptance：运行源码停写，可重跑默认 fetch0/无后台的真实 root Host 门禁。该根门禁及整包空环境结果由对应代理保存；此文不提前声称其通过。本轮增量继续只修改获分配 memory/native 与相应测试、出处、本文和获准证据文件。

## 阶段 5：Cordis Effect 与 runner 公共身份修复（2026-12-08）

本阶段接续阶段四 139 项基线。先检查本轮技能目录清单并加载 `dsh-doc`，按 `locate-docs` 与 `plugin-development` 读取安装版；核实 DSH `0.2.2-rc.5`、Cordis `4.1.0`。本轮没有 live inspector；API 事实来自实际安装包及本项目同版本依赖源码。具体 package 路径、源码摘要与行号记录在 [最终审计](<../verification/module-effects-final-audit.json>)。

### 生命周期与直接调用

Cordis `src/fiber.ts:77` 定义 Effect 为 disposer、Promise 或 iterable；`:362` 的实际校验器对普通对象抛出 `Invalid effect`。`:257` 还区分可构造普通函数与无 prototype 的函数。因此本轮把 [memory 入口](<../memory/index.js:51>)、[native 入口](<../channels/native/index.js:10>)、[bridge 入口](<../channels/bridge/index.js:251>) 的 `apply` 明确改为箭头函数，返回附带原服务 API 的可调用 disposer，真实 `ctx.plugin(module)` 会走 Effect 路径。

- memory 返回的函数、`oneFishMind` 与 `sharedMind` 是同一个对象；`active/version/status/action/personaText/socialContext/decorateSocialPrompt/authorizeManagement/dispose` 全保留，`active` 随卸载即时变更。
- native 返回可调用函数，保留 `status/action` 并增加 `dispose`；`oneFishWeixin/oneFishQqbot` 视图继续共享同一 controller。transport 不在 apply 中创建。
- bridge 的 `createBridgeService()` 工厂继续返回原对象；仅插件 `apply` 将它包装为 callable，原 `status/action/dispose/sourceForSession/markSession` 及身份注册表继续可用。
- 三入口继续注册原 `ctx.effect` 清理，因此直接调用 `apply()` 也由调用方 context 的 fiber 持有生命周期。调用返回函数会停用运行状态；`ctx.provide` 的服务绑定按 Cordis 契约在 owning fiber 卸载时撤销。回归分别验证这两个时点，未将外层 Effect 清理误当成 root fiber 卸载。

[真实 Cordis 回归](<../tests/memory-cordis-effects.test.mjs>) 共 7 项：三模块各执行两轮真实 plugin 挂载、`child.await()`、ACTIVE、卸载和重挂；另各执行 direct apply 作为真实 Effect；加一个普通对象触发校验失败的负例，证明测试会捕获旧缺陷。使用实际 ToolsService/SystemPrompt，不使用 mock Effect 校验器；收集并断言 Cordis error 日志为 0。默认 fetch、setTimeout/setInterval、模型调用、真实凭据读取计数均为 0。

### 真实贴吧 runner 来源

lead 的 runner 使用固定 source：

```json
{"kind":"tieba","platform":"tieba","audience":"public","feature":"round"}
```

[精确来源 helper](<../memory/channels.js:38>) 同时核对四字段取值与字段数。分类器在 observer 早退前仅把这一结构映射为 `{role:'tieba',subject:'self',audience:'public',platform:'tieba',sessionId}`；字段缺失、错误、额外身份/form 声明或未知新输入仍是 observer。runner 的任务词可作为公共记忆检索主题；`isConversationMessage` 和 session/event 真人观察入口保持原契约，任务提示不会作为真人经历写入。没有设置全局 TIEBA 环境，也没有将 runner 伪装为 user。

[来源正负回归](<../tests/memory-turn-source.test.mjs:91>) 与 [公共召回隔离](<../tests/memory-unified.test.mjs:69>) 覆盖：前一轮 operator/bridge 不污染 runner、真实 operator/未知新输入可以覆盖旧 runner、缺失或错误 tuple 不升格、公开检索和注入上下文只见 public 记忆、私人及群内记忆不出现、任务提示新增真人 observation 为 0。

### 独立依赖、许可证与完整测试

原来四份本范围 SDK 测试中的 `registerHooks` 与宿主安装环境 fallback 已移除。测试只从本项目已安装依赖或本项目声明的 CLI 锚点解析 SDK，并断言 realpath 位于项目 node_modules。原 QQ 最终回复、own turn/end、ALS 迟到输入、超时取消及外来轮次保护 14 项全部保留并通过；身份绑定、群边界、未知来源门禁、二维码取消/轮换和默认学习关闭的已有回归也全部通过。

最终复跑命令（清空宿主安装/profile/home、NODE_PATH 与 TIEBA 环境）：

```sh
env -u DSH_INSTALL_DIR -u DSH_PROFILE_DIR -u DSH_PROFILE -u NODE_PATH -u DSH_HOME -u TIEBA_ROUND_ID -u TIEBA_DUTY_NO_SCHEDULE \
  node --test --test-timeout=30000 tests/memory*.test.mjs tests/native*.test.mjs tests/bridge*.test.mjs
```

结果为 **149/149 通过，0失败、0取消、0跳过，exit 0**，原始日志：[完整本范围测试](<../verification/module-effects-final-tests.txt>)。其中阶段四既有 139 项保留，本轮新增真实 Cordis 7 项、来源正负 2 项、公共检索隔离 1 项。

可复跑 [审计程序](<../verification/module-effects-audit.mjs>) 的结果：48 个运行模块全部 `node --check` 成功，68 个相对依赖目标存在，11 个必须运行包全部有 manifest 声明并由本项目依赖树解析，旧插件运行依赖/宿主绝对路径/fallback 发现 0；10 份本范围原始许可全文存在并记录 SHA256。两个 bundled SDK 中 guarded `bufferutil/utf-8-validate/supports-color` 为可选加速或颜色探测，既有 JS/Node 内置 fallback 保留，单独记录而非误计为必须依赖。

[审计结果](<../verification/module-effects-final-audit.json>) 同时记录：旧 memory 9 个原始摘要再次全部匹配；identities/expressions 与原文件一致；48 个当前派生文件摘要均写入三份 UPSTREAM 的 `derivedSnapshot`，原始 sourceSha256/upstreamSha256 与许可陈述保留。memory 原始 manifest 未声明 license 的事实仍为 null，未添加猜测。审计命令为：

```sh
node --experimental-vm-modules verification/module-effects-audit.mjs
# 仅在确有本范围源码更新并已复测后刷新派生库存：
node --experimental-vm-modules verification/module-effects-audit.mjs --refresh-provenance
```

初次重点运行的四个失败已留在 [初次重点日志](<../verification/module-effects-focused-tests.txt>)：三项是对 Effect 与 fiber provide 所有权的测试预期差异，一项揭示 runner 首步缺检索主题；修正后 [重点重跑](<../verification/module-effects-focused-tests-rerun.txt>) 为 74/74，最新完整结果以上述 149 项为准。

已向 lead 与 clean-review 告知运行源码停写。本子任务没有改 root、scripts、manifest、锁文件或其他代理文件；没有平台登录/收发、真实凭据访问、现有 profile 安装/重启或 commit/push。当前工作区没有 Git 仓库，改动核对以源码逐项复读、测试日志和 SHA256 库存为据。root/真实 runner/整包空目录总验收仍归对应代理，本阶段只交付上述模块级结果。

