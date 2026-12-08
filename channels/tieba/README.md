# 内置贴吧通道

来源为 `dsh-tieba-dive` 1.34.0，MIT 许可证与原版权保留于 `licenses/tieba-MIT.txt`。`SOURCE.json` 列出原始白名单和原文件 SHA-256；运行时不导入、搜索或安装旧插件。

Host 入口为 `channels/tieba/index.js`，导出 `name='one-fish-tieba'`、`inject=['tools']` 与 `apply(ctx, config)`；返回带服务方法的可调用清理函数以满足 Cordis Effect 契约。提供 `oneFishTieba.status()`、`oneFishTieba.action(action,args)`、`oneFishTieba.actions()` / `capabilities()`。39 个原 `tieba_*` 工具保持名称，用于共同人格 Host 的来源判定与已有工具调用契约。准确动作参数另见 `actions.json`。

默认装载只注册服务、工具并捕获私有处理器，不创建数据目录、不发请求、不运行 CLI、不启动定时器。自动运行与自动签到全部由独立插件显式动作取代；原回帖、新帖、图片、提及与楼中楼开关仍默认关闭，动作保留原有确认和配额检查。`config.registerTools=false` 可只保留服务而不注册工具；`enabled=false` 仍可读状态、枚举动作、更新配置、清凭证或停止任务。

home 是 OneFish 数据根，默认 `<DSH_HOME || ~/.dsh>/one-fish`。数据路径是 `config.dataDir`，否则是 `<home>/tieba`。参数通过 AsyncLocalStorage 传给库，网络缓存也逐实例隔离，不改写 `process.env`。文件级集成清单与事件位于 `config.sharedDir` 或同一 home 的 `shared`，不扫描旧 shared 目录。根共同记忆服务需把新的贴吧数据根加入自己的来源同步配置。

不向真实 webServer 注册原 `/api/one-fish/tieba` 前缀。外部调用只走根 owner 鉴权入口，由根统一 Client 转发 `oneFishTieba.action`；内部 `request({method,path,body})` 保留图片管理、风格导出等原 UI 资源。账户、配置、运行控制复用服务动作；私人日记仍需 confirm，二进制返回 `{mediaType,base64}`。旧 Client 的 ModuleLoader、CSS 注入和独立 settings.section 均未复制。

常用动作：`config.get`、`config.save({patch})`、`cookie.set({cookie})`、`cookie.clear`、`request({method,path,body})`、`collect`、`run({confirm:true})`、`stop`，以及全部原始 `tieba_*` 动作。保存凭证只落本通道文件，不附带登录测试请求；登录测试为显式的 `tieba_whoami`。状态不含凭证、账号、原配置、目录或文件路径。动作结果剔除登录令牌与服务器路径，公开读帖内容仍作为外部资料。

网络层唯一系统 CLI 是已有的 `curl`；没有 npm 依赖或动态安装。模型轮采用同进程 `config.runModelRound({prompt,source,signal,roundId,action})`；未注入时返回 `RUNNER_UNAVAILABLE`。回调必须返回显式 `{ok:boolean,...}`，空返回为 `RUNNER_INVALID_RESULT`。结束、停止、卸载或超时后的 scoped action 返回 `ROUND_CLOSED`；runner 负责建立并清理同一轮配额状态。执行器应识别可信 `source={kind:'tieba',platform:'tieba',audience:'public',feature:'round'}`、响应 AbortSignal，并只调用提供的 action。优先读取根 `oneFishMind.socialContext(query,'tieba')` / `personaText()`，兼容 sharedMind 与 config.getSharedMind 显式注入 为提示词与人设动作补充共同人格。旧 headless profile、dsh 启动器、taskkill 与子进程心跳均不再是运行依赖。

独立 MCP stdio 入口与遍历 profile 的旧诊断脚本不属于 Host 运行闭包，未内置；新源码闭包诊断脚本为 `scripts/check-closure.mjs`。原 README、CHANGELOG、package.json、cordis.patch 和 Client 均不参与运行。

本轮只做离线验收：默认装载、状态/动作、双实例配置与合成凭据隔离、环境变量不变、解析器、导入闭包、私有资源入口和合成 runner 成功/异常/空结果/重入/停止/卸载/期限。全模块测试 28/28，通过证据与接续步骤见 [集成交接](../../docs/SOCIAL-INTEGRATION.md)。没有运行 DSH、安装启用、真实平台请求、登录验收或统一 Client 视觉验收；模型执行器尚需根集成。
