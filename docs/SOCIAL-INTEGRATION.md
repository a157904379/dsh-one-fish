# 根 Host 真实 runner 接续（2026-12-08）

根入口已注入 [model-runner.js](<../channels/tieba/model-runner.js>)：显式run才读取宿主默认模型并创建独占DSH Agent；使用固定公开source、轮次专属工具包装、每轮step上限及AbortSignal。全局工具只保留公共shared_mind能力，tieba_run_round递归入口关闭；本轮结束、停止和卸载后晚到动作返回ROUND_CLOSED。缺默认模型返回MODEL_NOT_CONFIGURED。

[真实AgentLoop测试](<../tests/tieba-host-runner.test.mjs>) 使用项目SDK的真实模型循环/会话/工具执行器和确定性离线LlmAdapter，5/5通过：工具写日报→最终turn/end→专属Agent及Session清理，停止/卸载取消，步数超限失败。Client18项与runner5项合计23项通过，日志在源码工作区verification/runner-client-final.tap。没有调用外部模型或真实平台；浏览器/设备收发分列。

下文是模块迁入阶段记录；其中“root尚待接runner”已由本段取代，独立模块在未注入时仍保留RUNNER_UNAVAILABLE行为。

# 内置社交与贴吧模块集成

本文是独立项目 `dsh-one-fish` 的模块集成记录。旧项目与 release 仅作回退，验证只使用项目源码、项目依赖与合成临时数据。文中 `verification/` 下的证据属于本机验收材料，按忽略规则保留在部署环境，不随公开仓库发布；复查时使用文末命令重新生成。

social 内含 dsh-fish-soul 0.19.35 的 123 个非 Client 原始发布资源及派生 Host；tieba 内含 dsh-tieba-dive 1.34.0 的 Host、库和提示资源。运行时不解析或安装原插件包，未复制旧 Client。原版权保留于源码头、嵌套 LICENSE 与根 licenses 目录。原始来源摘要和当前派生摘要分别保存在 [SOURCE-MANIFEST.json](../channels/social/SOURCE-MANIFEST.json)、[MIGRATION.json](../channels/social/MIGRATION.json)、[SOURCE.json](../channels/tieba/SOURCE.json)。

## 根路径和导出契约

**最终约定：所有模块的 `config.home` 均是 OneFish 数据根。** 未传 home 时采用 `<DSH_HOME || ~/.dsh>/one-fish`。显式 `config.dataDir` 始终优先；tieba 还支持显式 `config.sharedDir`。代码只读取环境，不改写 `process.env`。

| 模块 | Host 入口 | 静态 inject | 服务 | 默认数据 |
|---|---|---|---|---|
| social | [index.js](../channels/social/index.js)；`apply` 为 async | tools / systemPrompt / llm / agents / workspaceRegistry | oneFishSocial | `<home>/social/soul.db` |
| tieba | [index.js](../channels/tieba/index.js)；`apply` 为同步 | tools | oneFishTieba | `<home>/tieba/{persona.json,style-lib.json,reports}` |

根 Host 应只装载一个 social Host，并显式传目录：

```js
const root = /* root paths resolver: config.home || DSH_HOME/one-fish */;
await social.apply(ctx, {
  home: root, dataDir: join(root, 'social'),
  networkEnabled: false, backgroundEnabled: false,
  getSharedMind: () => ctx.get('oneFishMind'),
});
tieba.apply(ctx, {
  home: root, dataDir: join(root, 'tieba'), sharedDir: join(root, 'shared'),
  getSharedMind: () => ctx.get('oneFishMind'),
  // runModelRound: a real unified model runner, when connected
});
```

social 的模块路径由 [db.js](../channels/social/db.js) 绑定。启动显式 dataDir 后，旧磁盘配置的 dataDir/dataDirActive 不再触发隐式迁移。`/storage/datadir` 返回 `UNIFIED_PATH_REQUIRED`，路径变更归根 Host。tieba 的路径与网络缓存通过 [runtime.mjs](../channels/tieba/lib/runtime.mjs) 的 AsyncLocalStorage 隔离，双实例配置和合成凭据隔离已测试。

## 统一界面与唯一 HTTP 入口

**两个模块均不向真实 webServer 注册原前缀。** `/api/one-fish/social` 与 `/api/one-fish/tieba` 仅是内置处理器的私有分发标识。模块将原处理器捕获于实例内，`action()` 创建合成请求调用它们。social 已移除静态 webServer 依赖，headless 也可通过服务使用。

根统一 Client 通过根 Host 的 owner 鉴权入口调用服务；主代理约定使用 `ctx.connection.fetch.register` 注册 `GET /api/one-fish/status`、`POST /api/one-fish/action`。本模块测试证实裸前缀注册数为 0；根鉴权及浏览器渲染验收归主代理，不以本模块 mock 结果替代。

社交提供 `status()/action(name,args)/capabilities()`；贴吧同时提供 `status()/action(name,args)/actions()/capabilities()`。失败保留 `ok:false` 与 code/error；social 私有路由还保留 status/result。业务逻辑由服务共用，不维护第二套 UI 执行逻辑。两个 apply 返回值均为携带这些方法的可调用清理函数，ctx.provide 提供同一值，满足 Cordis 的 Effect 契约；普通对象（即使附带 dispose 方法）不是当前版本的合法 apply 返回值。

## 共同人格服务注入

两个模块按以下顺序延迟解析共享服务：`config.getSharedMind()` → `ctx.get('oneFishMind')` → 兼容的 `ctx.get('sharedMind')`。服务可在模块 apply 后注册，不要求固定启动顺序。

- social 使用 `active`、`personaText()`、`decorateSocialPrompt(prompt,platform,feature)`。
- tieba 使用 `socialContext(query,'tieba')`，缺少此方法时取 `personaText()`；模型轮提示和 `tieba_persona` 均附加共同上下文。
- social 的稳定 source kind `fish-soul/qq`、`fish-soul/bili`、`fish-soul/douyin` 保持，用于记忆分类；这些标签不是旧包依赖。
- 共同核心应读取当前 social/tieba 目录。身份绑定、可见性和 shared service 具体实现归 memory 负责人，本模块不猜测平台账号等同。

## social 动作

| action | 参数 | 行为 |
|---|---|---|
| status / capabilities | `{}` | 脱敏运行状态 / 动作表 |
| config.get | `{}` | 脱敏配置 |
| config.patch | `{patch:{...}}` | 合并业务配置；剔除 home/dataDir/dataDirActive/networkEnabled/backgroundEnabled；返回 restartRequired |
| online.set | `{enabled:boolean}` | 显式启停已配置传输；false 同时关闭全部后台 |
| background.set | `{enabled:boolean}` | 在线时显式启停维护、学习与日常任务；重复启停幂等 |
| request | `{method,path,body}` | 私有原功能路由；method 为 GET/POST/PUT/DELETE |

默认网络和后台均 false。默认 apply、状态、配置保存和卸载的测试中，fetch=0、子进程=0、setTimeout/setInterval=0。修复覆盖备份、内存归档、聊天清理、表情预热、补标签五类漏网任务；读状态不再顺带启动浏览器版本探测。普通配置保存保留实例在线/后台状态，不从旧磁盘开关复活网络。离线 request 只放行缓存状态类 GET，其余返回 `SOCIAL_OFFLINE`。

原 `/update/*` 动作统一返回 `UNIFIED_UPDATE_REQUIRED`，新 bundle 统一更新。SDK seam 直接导入声明的 `@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`，不搜索 profile/global 插件包。sharp、浏览器、ffmpeg、douyin-open-cli、OneBot 均为可选能力，默认不启动或安装。

常用别名包括 qq.config、douyin.config、bili.config、douyin.browser.start/close、douyin.screenshot/click/window/selfcheck/browse/post/video/comments、bili.qr.start/poll、bili.logout/browse/post。151 个原功能路径及源行号见 [UI-ACTIONS.json](../channels/social/UI-ACTIONS.json)。其中 SEE_SOURCE 是静态方法推断待核条目；路径清单不等于逐接口端到端验收。

## tieba 动作和 runner

保留全部 39 个 `tieba_*` 工具与对应动作。另有 status、actions、capabilities、config.get/save、cookie.set/clear、request、collect、run、stop。实时参数以服务 `actions()` 为准，静态快照见 [actions.json](../channels/tieba/actions.json)。

`request({method,path,body})` 仅作服务内分发，保留原图片管理、风格导出等 UI 资源。status/config/cookie/model-run/stop 旧路径重用同一服务操作；保存 cookie 不隐式测试登录。私人日记 request 仍需 `confirm=true`，二进制资源返回 `{mediaType,base64}`。调用 request 是显式动作，不新增自动平台请求。

默认 apply/status/actions/config.get 不发请求、不运行 curl、不创建数据目录、不启动定时器。自动运行/自动签到强制关闭；公开回复、新帖、提及、楼中楼、图片仍有原确认、开关和配额检查。网络层仅在显式动作中使用已有 curl，未动态安装依赖。

可注入 runner 定义在 [runner.mjs](../channels/tieba/lib/runner.mjs)：

```js
runModelRound: async ({ prompt, source, signal, roundId, action }) => {
  // Connect the real model here and call only the supplied scoped action.
  // Observe signal; return evidence from the actual run.
  return actualRunner.run({ prompt, source, signal, roundId, action });
}
```

上例只描述回调形状，不是已连接的实现。`source` 固定为 `{kind:'tieba',platform:'tieba',audience:'public',feature:'round'}`。回调必须返回显式 `{ok:boolean,...}`；空值或任意字符串返回 `RUNNER_INVALID_RESULT`。未注入时返回 `RUNNER_UNAVAILABLE`。异常返回 `RUNNER_FAILED`；停止、卸载或超时返回 `ROUND_ABORTED`。默认期限 20 分钟。

runner 建立同一轮 state.round，使原每轮配额生效；run/status/tieba_run_status 共用运行状态；重复启动返回 `ROUND_RUNNING`。提供给 runner 的 action 在本轮结束、取消或卸载后返回 `ROUND_CLOSED`，晚到动作不会再写本地日报。状态仅保留 ok/roundId/at/code，不回传模型正文。**这些是合成 runner 的生命周期测试结果，实际模型执行、工具桥接、平台发布尚未验收。**

## 验证证据与接续

本轮已加载 dsh-doc，按 locate-docs/plugin-development/practices/user-actions 参考核对本机 DSH 0.2.2-rc.5、Cordis 4.1.0、dsh-tools 0.2.2-rc.5 官方文档；没有可用 live Inspect，未宣称 live 服务/Client 注册已验。本轮未使用 Office、未安装或重启现有 profile、未读取真实凭据、未向平台发消息。

- 基线 12/12；增强后 **28/28 测试通过**，6 个测试文件。最终清空环境复验与摘要见 [social-tests.tap](../verification/social-tests.tap)、[social-evidence.json](../verification/social-evidence.json)。清空进程环境只保留 PATH/HOME/DSH_HOME/LANG/TZ，HOME/DSH_HOME 指向临时空目录，不继承 DSH_INSTALL_DIR，不用 SDK 解析钩子；依赖来自项目 node_modules。
- 新增 [social-cordis.test.mjs](../tests/social-cordis.test.mjs)：使用项目依赖中的真实 Cordis Context、ToolsService、SystemPrompt，等待 child.await() 后验证两个模块 ACTIVE、工具注册、零网络和卸载清理。此回归发现并修复了 mock 未覆盖的 Invalid effect 返回契约。
- **150 个 JS/MJS 语法检查通过**：social 122、tieba 28；证据 [social-syntax.json](../verification/social-syntax.json)。
- social 全部静态相对导入闭包由测试检查；tieba 27 个运行文件闭包只依赖 Node 内置模块，npm=[]、动态安装=false；证据 [social-tieba-closure.json](../verification/social-tieba-closure.json)。
- 覆盖零默认网络/进程/定时器、零裸 HTTP、配置与路径、共享服务优先级、纯解析器、双实例隔离、配置脱敏、后台幂等、runner 成功/空结果/异常/重入/停止/卸载/期限/晚到动作、私有资源入口。
- 修改前局部备份在 verification/social-before；实际变更清单与已审阅补丁见 [social-changes.json](../verification/social-changes.json)、[social-diff.patch](../verification/social-diff.patch)。未创建 git commit。

余项与最短接续步骤：

1. 主代理按本页根路径、服务名称和注入约定组合 root；完成根 owner 鉴权、统一 Client 和打包空环境验收。
2. 接入真实模型 runner，保存真实 session/report/工具执行证据；当前默认应显示 modelRunner=false，而不是宣称模型轮已执行。
3. 后续另行验证真实平台登录、QQ/抖音收发、媒体、浏览器/CLI/ffmpeg、公开贴吧发布、真人记忆绑定和跨入口人格。这些未在本轮触发。
4. social 内部仍有模块级路径绑定，当前根组合仅支持一个活跃 social Host；完整并发多实例数据上下文尚未实现。tieba 的多实例路径/缓存已测试。
5. 旧 Client 未复制。原静态路径表和上游测试、旧发布树均不替代新统一 UI 的实际渲染与平台端到端验证。

续跑模块测试：

```sh
node --test --test-timeout=30000 tests/social*.test.mjs tests/tieba*.test.mjs
node channels/tieba/scripts/check-closure.mjs
```
