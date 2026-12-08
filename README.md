# 同一条鱼 / One fish

一个源码内置的 DSH 插件，集中管理共同记忆、人格、微信、QQ、抖音和贴吧。网页设置页统一调用同一组 Host 服务；不加载旧 fish、bridge、微信、QQ、贴吧插件包或旧 Client。

要求：Node.js >=24.9、pnpm 10.34.5、DSH 0.2.2-rc.5。宿主版本范围和固定 SDK 版本见 package.json。尚未安装本插件的当前运行界面不会因修改源码而自动更新。

## 安装

1. 在源码目录执行 `pnpm install --frozen-lockfile --ignore-scripts`。仓库依赖锁为 pnpm-lock.yaml；发布包同时附带 locks/pnpm-lock.yaml，解包后可复制回根目录再运行同一命令。
2. 在 DSH 插件页选择“添加插件”，选中本项目目录或最终发布包。通过 Plugin Manager 安装、启用，不手工覆盖用户 profile。
3. 查看插件应用结果，出现 restart-required 时按宿主提示重启。成功后打开“设置 → 同一条鱼”。

本包提供一个根 Host 与一个设置页。原集成包只作回退；切换运行实例前，先用宿主禁用重复的旧 Host，保留其数据和安装包，避免双重接收与重复回复。本项目不会自动禁用或改写其他插件。

## 初次设置

默认不登录平台、不启动社交后台、不自动回复、不调用学习模型。所有模块的 `home` 都指本插件数据根，默认 `<DSH_HOME>/one-fish`；子目录为 memory、social、tieba、native、bridge、shared。设置页会区分服务已装载、已配置、已连接与实际动作结果。

- 微信：在统一设置发起扫码，轮询当前登录尝试；手机要求数字验证时输入本次数字，再查看连接状态。凭据写入 DSH 凭据服务，不放到聊天或源码。
- QQ 个人号：使用内置 OneBot 客户端配置网关地址和白名单；OneBot 服务需要另行准备。QQ 官方 Bot 是另一入口，配置 AppID，Secret 通过专用凭据动作保存。
- 抖音：显式开启社交网络后启动服务器浏览器，在统一页面的画面中扫码并按需启用预定测试会话的回复。Chromium、ffmpeg、CLI 等属于可选系统能力，不会静默安装。
- 贴吧：在统一设置填写登录材料，先检查状态；自动运行、聊天触发、发表动作各有开关与配额。手动模型轮已接 DSH 默认模型，缺模型时返回 MODEL_NOT_CONFIGURED；运行只开放本轮贴吧工具和公共记忆，停止与卸载会取消并清理专属 Agent。
- 其它 bridge：添加并登录账号后连接。回复还需要显式 replyEnabled 与 allowFrom；初次消息不会自动成为白名单。
- 共同记忆：只同步本插件内部来源，默认不读取旧插件目录或 Prime。学习默认关闭；启用后可能使用宿主默认模型及预算。个人事实按身份绑定，群内容保持原群边界；未识别的身份不继承旧轮身份。

现有账号与记忆数据不会自动迁入。需要迁移时先备份，明确选择源范围并记录导入结果。不能以本包空环境测试代替真人扫码、媒体投递、绑定或群隔离实测。

## 接口

根服务 `oneFish` 提供异步 `status()` 与 `action({target,action,args})`。target 为 memory、social、native、tieba、bridge；具体动作和参数见模块文档及服务 actions/capabilities。

UI 通过 DSH 共享 Connection 的 `GET /api/one-fish/status`、`POST /api/one-fish/action` 调用，继承宿主的登录、Origin 与 owner 检查。原模块的原始 HTTP 前缀不对外注册。工具 `one_fish_control` 调用同一控制器，另要求当前执行身份为已识别的本人主会话。

所有动作返回实际结果；服务未就绪、缺模型、配置编辑器缺失、登录或连接失败都会保留明确失败状态。成功安装与真实收发分开验收。高级动作入口用于尚未单列到表单的内置功能。

## 开发与验收

```sh
pnpm test
pnpm run verify:independence
pnpm run pack:release
node scripts/verify-clean.mjs --archive verification/local-dsh-one-fish-2.0.0.tgz
```

最终可复跑命令、实际包名、测试计数和限制以 docs/ACCEPTANCE.md 与 verification 中本次生成的证据为准。验收应从最终压缩包进入新的临时目录、用固定锁重新安装，并清除旧 profile 解析环境；平台真人验收与浏览器视觉验收单列，未执行的项目保持待验。

## 备份、升级和回退

停用插件后备份本插件数据根及宿主凭据服务的正规备份。升级通过 Plugin Manager 替换同一包，再检查实际应用/重启结果。回退时先停用本包，再启用此前保留的旧集成；不要同时启用两套消息处理器。卸载不等同于删除运行数据，本项目不会主动删除用户数据根。

## 发布范围与许可

发布白名单包含源码、通用文档、合成测试、固定依赖锁和许可证；不包含运行数据库、cookie、个人账号配置、浏览器 profile、私人日记、原始聊天或本机回退备份。根许可证适用于本项目自有改动；内置第三方源码遵循各自原许可证，详见 THIRD-PARTY-NOTICES.md 与 licenses。
