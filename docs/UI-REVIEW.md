# 统一设置页 UI/UX 独立只读审查

## 范围与证据边界

- 用户目标：独立 One Fish 项目内提供统一设置页，完成微信、个人 QQ / 官方 QQ Bot、抖音、贴吧与其它 bridge 的配置和显式接入；共用记忆和人格，默认离线、默认无自动回复。
- 审查者：memory-native，受 lead 单独委托，独立于 unified-client 的实现工作。此次只读 Client、locale、根 Host 及相关服务契约，仅新增本文；没有修改源码、配置、测试、profile 或旧回退项目。
- 方法：沿用已加载的 dsh-doc，另读取 ui-plugin、verification 参考，以及本机 DSH `0.2.2-rc.5` 的 settings、locale、theme、Cordis effect 和插件显示元数据源码。没有 live Inspector 或浏览器工具，没有新版运行界面、截图、点击录像或控制台证据。
- 没有启动浏览器、模拟浏览器、模拟 React/DOM、自制 renderer 或截图页。只执行文本静态比对、字典/字段键分析与 `node --check`。本文中的“已核对”均限定为源码和契约；实际可见、可点击、扫描成功及明暗主题观感仍待真浏览器验证。
- Client 正并行收尾：审查发现逐条直接发给 unified-client，并抄送 lead；修复项按随后实际读回的源码标记，未仅凭口头承诺关闭。

## 结论

统一设置页的分区、标准设置槽、显式平台启停、缺服务禁用、等待/错误反馈、秘密输入和主题令牌已具备静态实现。审查中发现的微信 QR 缺图、构建产物落后、空环境角色卡编辑阻塞、角色卡语义误导与 bridge 回复状态隐蔽已陆续由实现代理处理；各项最终状态见下表。**根 Host 插件 effect 返回契约仍是本次读回快照中的优先启动阻塞，交主代理确认修复与真实挂载验收。**

## 按优先级的发现与处置

| 编号 / 优先级 | 静态证据与实际影响 | 状态 / 验收要求 |
| --- | --- | --- |
| H-01 / P0 | [根 Host](<../index.js:27>) 通过 `ctx.plugin` 挂载 memory/native/bridge，自身 [返回 controller](<../index.js:56>)；[memory](<../memory/index.js:242>)、[native](<../channels/native/index.js:30>)、[bridge](<../channels/bridge/index.js:257>) 返回普通对象。本机 Cordis 4.1.0 `src/fiber.ts:362` 的 `_execute` 仅接受 void、disposer function、Promise<disposer> 或迭代 disposer，普通对象到403行抛 `Invalid effect`。UI可能只得到缺服务或在真实插件激活时失败。 | 已直接通知 lead；当前读回仍为普通对象，**未关闭**。由主代理统一包装有效 disposer 或修正入口返回，再通过真实 `Context.plugin` 挂载、查询状态及卸载断言留证；直接调用 apply 的 fixture 通过不等价于插件加载通过。 |
| U-01 / P1 | 首读微信页只用 `qrUrl` 链接，没有显示 Host 已返回的 `qr` 图片；首次扫码主流程缺少页面内可扫描对象。 | 已关闭（静态）：后续 [微信 QR 渲染](<../client/page.mjs:135>) 使用 `imageSource(login.qr)` 和 `img.of-qr`；保留临时链接、登录阶段、验证数字及取消。真机扫码未执行。 |
| U-02 / P1 | 首读版本的角色卡加载将 `current.card=null` 当作错误且保存要求 `card`；但 [Host persona state](<../channels/social/routes-persona.js:24>) 在空环境合法返回内置人格、`current.card:null` 和 `templates`，因此首次配置被阻断。 | 已关闭（静态）：后续 [显式模板选择](<../client/page.mjs:102>) 允许读取内置模板并由用户明确选择，未自动应用、登录或保存；空卡显示提示。需在真实空数据根中验证选择、编辑、保存、重新读取。 |
| U-03 / P1 | 原 UI 在“共同记忆 / 人格”中称“基础人格”，但保存调用 social `/persona/apply`，只写来源角色卡并 reload social persona；[memory seedPersona](<../memory/core.js:133>) 有 `personaSeeded` 一次性守卫，[social personaFull](<../channels/social/derived-host.js:234>) 在共享记忆激活时从 `sharedMind.personaText()` 读取，编辑源卡并不覆盖既有共同人格。 | 已以准确呈现关闭误导：最新 copy 将其称为“社交来源角色卡”，说明它不覆盖既有共同人格；共同记忆区增加真实 memory.status 的 revision/traits/记忆统计。**既有共同人格的直接编辑并非当前 Host 提供的动作**，属于明确功能边界，不得称源卡保存已更改全平台人格。 |
| U-04 / P2 | bridge 状态已有 `replyEnabled`，原列表只显示连接状态/允许数；选择接入时草稿为空，“保持当前值”使用户难以判断当前回复是否开启。 | 已关闭（静态）：最新 [bridge 列表](<../client/page.mjs:215>) 显示回复开启/关闭；新接入默认 false，保存校验允许来源，连接与回复开关分开。 |
| U-05 / P2 | 导出 locale JSON 首读仅有扁平 `meta.title/meta.description`。本机 DSH `dsh-app-boot/src/package-meta.ts:137` 实际读取 `parsed.meta.title/description`，导致插件管理名称/说明回退包名与 manifest，尤其英文发现性受损。 | 已关闭（静态）：[中文资源](<../locale/zh.json:291>)、[英文资源](<../locale/en.json:291>) 均已实读嵌套 `meta`，[build](<../client/build.mjs:21>) 同步生成此结构；Client namespace 继续使用扁平消息键。 |
| U-06 / P1 | 首读生成的 Client 与 `core.mjs/page.mjs` 不一致，缺少最新 `errorCode` 失败识别、提交值错误脱敏及 QR 渲染。 | 已关闭（静态）：后续生成文件包含对应实现；重建后源码块与产物静态一致。最终交付应在收尾修改后再次核对，避免仅交付已改源码和旧入口。 |

## 主流程复核

| 流程 | 已核对的实现与契约 | 留待真浏览器 / 设备 |
| --- | --- | --- |
| 找到设置页 | [Client factory](<../client/index.js:2>) 的 id 与包名一致；[设置槽注册](<../client/page.mjs:317>) 为单个 `settings.section/id=one-fish`，通过 locale 标题提供导航。标准槽与本机 settings README 的扩展契约一致。没有第二应用根、旧面板 iframe 或嵌入旧 HTML。 | 设置导航真实可见、插件管理标题/图标、刷新后页面激活、控制台无 slot crash。 |
| 微信首次登录 | 显式 start → 手动 poll → PNG QR/临时链接 → 必要时数字验证 → 再 poll；凭据状态来自 Host，取消清本地登录材料。接收策略和允许来源与登录分开设置。 | 微信真机扫描、过期刷新、验证数字、取消后无旧 QR、断连与重连，账号实际消息收发。 |
| QQ | 个人 OneBot 与官方 Bot 分卡，避免把 Bot AppID/Secret 当个人 QQ 登录；个人通道提示先在概览开网络，官方 Secret 使用独立密码表单且连接需凭据就绪。 | 外部网关连接条件、错误端口/Secret、真实 ready 与断连、两种QQ互不串状态。 |
| 抖音 | 概览网络开关 → 显式启用抖音 → 浏览器启动 → 登录截图；点击转发需勾选，截图限定 data image，并按原始尺寸与显示比例换算。 | 浏览器依赖缺失、首次QR、截图清晰度、缩放后的坐标、超时/关闭反馈。 |
| 贴吧 | 凭据提交/清除与活动开关分离；手动模型轮有本次确认，配置文案明确不启用自动定时运行与签到；重复运行受 busy/running 反馈约束。 | 无凭据/失效凭据反馈、停轮反馈、实际回帖开关与限额是否按配置执行。 |
| bridge | 新建/选中独立入口、普通设置与凭据分区、默认停止和回复关闭、允许来源校验、显式login/start/stop、QR只在对应登录区呈现；官方QQ扫码限制有说明。 | 多个同平台入口辨识、凭据错误、QR过期、回复关时无自动外发、修改时停止提示。 |
| 共同记忆 | 预算/学习与本地sync/maintain/learning.run调用准确；最新页展示实际共享人格统计；源卡编辑用途与共享人格明确区分。 | 保存触发Host重组后的就绪反馈、学习关闭状态、预算持久化、既有人格统计更新。 |

## 反馈、秘密输入、双语与样式

- **缺服务与等待**：[Button](<../client/page.mjs:9>) 根据 Host `ready` 与 busy 禁用操作，概览有组件状态；统一 pending、成功、重启要求和错误码区域配备 `aria-live/role`。读请求卸载可 abort；同步 gate 关闭二次点击窗口。请求长期无返回、网络中断恢复、屏幕阅读器播报和焦点行为仍需真实页面验证。
- **秘密输入**：普通 Field 对 secret 使用 password、new-password；原生 QQ、贴吧 Cookie、微信验证数字在提交时清本地值；bridge 切平台/选入口清凭据；加载配置过滤 secret；通用结果隐藏 token/cookie/QR/image；错误通过提交值逐字脱敏。高级动作已有凭据模式，密码字段、提交清空与敏感结果抑制。没有 localStorage/真实浏览器凭据读取的静态路径。输入验证未提交时的保留、浏览器自动填充、返回/切页残留和失败提示仍需实机核对。
- **双语**：Client 使用 `ctx.locale.register/bind` 和订阅快照；对已读快照执行字段、选项、字典键静态分析，中文/英文键集合一致、字段和枚举键缺项0；生成产物在复核点与源代码块一致。Host原始错误说明和内置角色模板标题可能仍为中文，保留具体错误码，不据此声称所有服务数据均英文。
- **主题与无旧 UI**：[样式](<../client/style.mjs:2>) 的颜色取 `--dsw-alias-*`；settings-card令牌已对照本机 theme `base.css:32`，状态、hover、层级和文本令牌对照 `design-platform.css`。组件局部style、响应式单列、focus-visible和图片max-width均有静态实现。没有 Harness Client 私有组件 require、react-dom、自建根、document.body写入或旧UI iframe。**明暗主题实际对比、对比度、布局、中文换行、移动端及视觉一致性未验。**

## 必须补齐的真实页面验收

1. 在现有新版 DSH GUI 刷新后打开设置页，核对导航、插件标题/描述/图标以及控制台；不另起一个服务器当成当前 GUI。
2. 中文/英文与明/暗主题各走一次主要分区；检查窄屏、键盘Tab、焦点、错误/等待播报、按钮禁用和恢复。
3. 在空数据根完成来源角色卡的显式模板选择，验证保存不会被描述为覆盖既有共享人格。
4. 使用合成/测试账号逐个平台验证配置→登录/连接→回复开关→停止；QR过期、取消、刷新和验证数字均需真实设备留证。
5. 验证秘密输入成功/失败后清理，状态/结果/错误中不回显，关闭设置和切换分区后无旧临时图；不读取实际个人账号数据来补审查证据。
6. 以真实 Cordis 插件加载确认 H-01 已修复，再标记统一页操作可用；静态语法、ModuleLoader登记或直接apply测试不代替此层。

## 审查通知记录

发现及证据已按次序发送给 unified-client，并抄送 lead；Host effect 返回阻塞另直接转交 lead。实现代理报告的客户端测试属于其测试证据，本审查没有重新执行涉及伪页面环境的工厂测试，也没有进行 React 渲染。本文只保存静态结论，不把“已实现”写成“真人验收通过”。U-05 已按最终资源读回关闭；H-01 保留为主代理的真实 Host 挂载门禁。Client 实现代理报告最新18/18测试通过，本独立审查未将该报告当作浏览器验收。


## 最终静态快照（2026-12-08）

- 客户端源代码块与生成入口一致；`node --check client/index.js` exit 0。
- 289 个中文/英文消息键集合一致，字段与选项消息缺项0；导出资源包含 Client 扁平消息和 Host 嵌套 meta，已逐项核对。
- 样式引用的13个 alias token全部存在于本机主题定义；未发现旧 UI iframe、自建应用根或直接 document.body 写入。
- [page](<../client/page.mjs>) SHA256：`9d7bbf5efc1312458d74b2704245e6aed7f09274fbde6b2a4fb8ebd8c54aa9f2`。
- [生成入口](<../client/index.js>) SHA256：`7b523e539ef00a8022e8abcde1e8ab0b0f1ed660aa195cc7f9c0946792a95b4a`。
- U-01到U-06在Client最终语义/资源上均已静态关闭，没有剩余UI级P1/P2；H-01在本轮最后读取的根/子模块构造代码中仍为plain对象，属于独立的发布前Host阻塞。源码若由主代理随后修复，应以其真实插件加载结果更新该项，不能仅以本文关闭。
- 本次写入仅为本文。运行中视觉、交互、明暗主题与真实平台登录继续留待前述真浏览器/设备验收。

## 停轮增量与 Host 门禁复核（module-effects，2026-12-08）

本段是 lead 后续单独委托的窄范围只读审查，**覆盖前文旧快照中的 H-01 未关闭状态**。沿用本轮先加载的 `dsh-doc`，补读 ui-plugin、user-actions、practices、verification；只读新版 Client/core、根 Host 与 runner 契约，源码修改全部由 lead 完成。本审查仅追加本文及 module-effects 证据，未改 Client。

### H-01 已按真实 SDK Host 与 Loader 证据关闭

实际读回的 [根入口](<../index.js:19>) 已是箭头 apply，并在末尾返回 callable disposer；[memory](<../memory/index.js:51>)、[native](<../channels/native/index.js:10>)、[bridge](<../channels/bridge/index.js:251>) 也明确进入 Cordis Effect 路径，返回带完整原 API 的 callable service。早先有关“所有普通 function 返回对象都会直接触发 Invalid effect”的描述应按实际分支细化：Cordis 对可构造函数走 constructor/Service.init 路径，箭头函数才直接将返回值交 Effect 校验；本次两条调用契约都已用真实框架验证。

已实读 clean-review 的 [真实 root 重跑日志](<../verification/clean-review-root-rerun.log>) 与 [围栏重跑元数据](<../verification/clean-review-fenced-rerun.json>)：9/9 通过，fenced 元数据 `ok:true`、进程审计完整、缺失 PID/测试文件为 0；其中 SDK Host 和真实 DSH app-boot Loader 两层各有 children=5、lifecycleErrors=0、fetch/timers/processes/model/secretReads 全 0、unload=true，Loader 还验证 4 次 ConfigEditor 保存。该证据足以关闭 H-01 的加载/异步状态/卸载问题；**本段没有把 checkout 小测标为最终 tgz 空目录验收**，后者仍由主代理与 clean-review 收口。

本模块另有 [真实 Cordis 7 项生命周期](<../tests/memory-cordis-effects.test.mjs>) 和 [149/149 全组日志](<../verification/module-effects-final-tests.txt>)，包含三模块各两次挂载/卸载重挂、直接 apply 的合法 Effect 返回及普通对象校验负例；这些只作为对应层级补充。

### 两个停止入口与异步反馈

- [普通贴吧页停止](<../client/page.mjs:185>) 使用原生 button，禁用条件仅为 stopping/服务就绪，不继承通用 Button 的 app.busy。长模型轮占用全局 gate 时，停止请求仍可发起。
- [高级 run 头部停止](<../client/page.mjs:336>) 根据 `pendingAction.target==='tieba' && action==='run'` 显示，即使当前页在高级区、导航因 busy 暂停，也保留同一 `stopTieba` 入口。普通入口和头部入口共用独立 stopGate，pending 在 React 下一次渲染前同步建立，重复 stop 由该 gate 管理。
- 本次发现并转交 lead 的 U-07/P2：stop 成功与原长 run 的预期 ROUND_ABORTED 争写同一 notice/output，完成次序不同会改变最终提示。已实读 [请求标记与反馈修复](<../client/page.mjs:289>)：pendingRef 持有对应 api/target/action；stop 只标记当前 Tieba run 的 stopRequested；只有该请求的 ROUND_ABORTED 作为预期中止处理，晚到 run 成功与 run 刷新失败也不覆盖 stop 结果。真实 stop 失败继续显示，stop 后状态刷新失败明确为 REFRESH_FAILED。**U-07 已静态关闭**；真实按钮点击及双 Promise 完成次序的页面反馈仍留待浏览器验证。

### Promise、卸载与回显复核

[stopTieba](<../client/page.mjs:313>) await Host stop 和后续 status，action 错误、刷新错误和 finally 都有处理；run/stop catch/finally 按当前 apiRef 核对，成功回写还检查 alive，避免已卸载或已替换 API 的旧请求更新界面。[core API](<../client/core.mjs:106>) 继续使用同源已鉴权的 status/action 路径，status 及只读 POST 在 dispose 时 abort；写请求的业务生命周期仍由 Host 动作拥有。Client core/API 本次未改，root 的 await service.status/action 与上述真实回归排除了 Promise 直接进入可见状态的既有缺口。

停止调用只提交 target/action，不含秘密输入；结果继续走 publicResult，异常经原 createApi 的参数脱敏和统一 fail 路径。已读新代码未发现新增 Promise 悬空、卸载后回写或凭据回显缺口。浏览器自动填充、焦点、屏幕阅读器、真实平台与视觉效果仍按前文真页面清单验收。

### 最新证据层级

[只读复核程序](<../verification/module-effects-ui-review.mjs>) 仅执行 JavaScript 语法、源码/生成入口一致性、摘要和已保存的真实 root 日志核对；[结果快照](<../verification/module-effects-ui-review.json>) 记录最终源代码与产物 SHA256。它没有启动浏览器、模拟 React/DOM 或运行自制 renderer。lead 的 [Client+真实 runner 23项日志](<../verification/runner-client-final.tap>) 包含 Client 18 项与真实 Agent runner 5 项，属于 API/模块/模型循环证据，不属于视觉验收。

源码更新期间曾短暂观察到 page 已更新而生成入口尚未重建；lead 宣告最终重建停写后，本审查已复跑只读程序，**exit 0**。page/core/生成入口三个文件语法检查成功，core/schema/page 三块源码在产物中完整匹配，11 项停轮源码契约检查全部为 true。冻结时 page SHA256 为 `0f7fd1e341b5c8491881e25ed333b36d5c41842710e0c634b2400476c5d46e7b`，生成入口 SHA256 为 `1644a787de4180c49c9c1d6917a43e3136aa123137b2faea8c8c392f8cccba57`；详见 [最终静态快照](<../verification/module-effects-ui-review.json>) 与 [执行日志](<../verification/module-effects-ui-review.log>)。

真实页面上的两个停止入口、双 Promise 实际完成次序、明暗主题、窄屏和视觉一致性继续待验；本文没有声称这些已通过。

