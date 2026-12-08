# One Fish unified Client

实现与静态测试已完成（18/18）；**尚未进行真实浏览器验收**。当前环境没有 browser 工具，未使用 mock 网页、自制 React / DOM 渲染器或 iframe。共享人格状态来自 memory；社交来源角色卡的编辑用途已单独标明。

根 Host 已接真实 DSH Agent runner；Client 的普通贴吧区与高级 run 都保留专用停止按钮，独立 stopGate 防二次提交，长 run 的全局 busy 不锁住停止。pendingRef 只对本次主动停止的对应 run 抑制预期 ROUND_ABORTED 反馈，真实停止失败仍显示，状态刷新失败单列 REFRESH_FAILED；卸载或 API 实例替换后迟到结果不更新新实例。React 仅为声明的测试开发依赖，浏览器产物仍使用宿主的 React。

## Verification status

Implemented against the installed **DSH 0.2.2-rc.5** packages and the current One Fish controllers. The browser entry is a native React `settings.section` contribution with id `one-fish` and namespace `one-fish`.

**No real-browser acceptance has been performed.** This session has no browser-control tool. No mock webpage, screenshot surrogate, custom React renderer, custom DOM renderer, iframe or old client was used. Static checks and isolated request / registration tests are evidence for contracts, not evidence for the rendered layout, console, light/dark appearance or live platform sign-in.

The scoped checks currently pass: `node --check client/index.js`, `node --check client/page.mjs`, and `node --test tests/client-settings.test.mjs` (**18/18**). A separate read-only UI/UX subagent reviewed the source. Substantiated feedback was applied: response validation errors retain error feedback; bridge/tab selection stays locked during requests; Weixin verification preserves its attempt; credential arguments use password inputs and clear on submit; screenshot reads abort on unload; explicit empty allowlists receive validation; stale QR images are discarded before refresh.

## Entry and build

- [Browser entry](../client/index.js): self-contained `window.__ModuleLoader__.load({ id: '@local/dsh-one-fish', factory(require) { const React = require('react'); … } })` artifact. The factory returns `{ inject: ['slots', 'locale'], apply(ctx) { … } }` without startup network activity.
- [React page](../client/page.mjs): section registration, eight areas and real controls.
- [Client core](../client/core.mjs): request envelope, precise failure handling, cancellation, synchronous pending gate, field conversion and redaction.
- [Form schemas](../client/schema.mjs): controller-aligned configuration fields and action catalog.
- [Component-local styles](../client/style.mjs): rendered through `h('style')`; every CSS variable reference uses `--dsw-alias-*` tokens.
- [Copy source](../client/copy.mjs): complete English/Chinese dictionaries, including `meta.title` and `meta.description`. Exported JSON also contains nested `meta: {title, description}` for Host plugin metadata; the registered Client dictionaries remain flat.
- [English locale](../locale/en.json), [Chinese locale](../locale/zh.json) and [route catalog](../client/routes.json) are build outputs.
- [Build script](../client/build.mjs) combines the sources and embeds all **151** social endpoints from [the service action manifest](../channels/social/UI-ACTIONS.json). `SEE_SOURCE` methods are resolved to POST only for the four verified shared-POST controllers. An unexpected source/method makes the build fail.

From the plugin root:

```sh
node client/build.mjs
node --check client/index.js
node --test tests/client-settings.test.mjs
```

The Client artifact requires only the module table's existing `react`. It imports no Harness Client implementation package, installs no duplicate React, appends no external DOM and embeds no old navigation. The root manifest/exports and Host installation remain the lead agent's responsibility.

## Verified DSH APIs

The installed package manifests identify `@deepseek-ai/dsh` and the referenced Client packages as `0.2.2-rc.5`. These facts were checked from the running installation, not inferred from the workspace name:

1. `dsh-client-ui-settings/README.md:43` and `src/client/contract/slots.ts:47`: settings sections register with `name`, `id`, `order`, `locale` and a label. The installed `dsh-client-ui-settings-general/src/client/index.ts:129` and `:163` confirm locale-aware label thunks and a locale revision subscription. The Client uses `ctx.slots.inject('settings.section', () => ctx.slots.register(...))` and `label: () => t('title')`.
2. `dsh-client-locale/README.md:38` and `src/client/index.ts:403`, `:459`: `ctx.locale.register(namespace, { zh, en })` returns a disposer; `ctx.locale.bind(namespace)` translates; `subscribe/getSnapshot` support live updates. Dictionary registration is owned by `ctx.effect`. The component subscribes with real React `useSyncExternalStore`.
3. `dsh-client-connection/src/client/rpc.ts:14` and `:46`: transport paths are document-relative; the default transport is global `fetch`. The page uses `window.__DSH_TRANSPORT__?.fetch` when supplied, otherwise global fetch, matching the running web carrier. It requests `api/one-fish/...` without a leading slash, preserving a mount such as `/dsh/`.
4. `dsh-app-boot/src/package-meta.ts:137` reads nested `parsed.meta.title/description` for plugin metadata. Generated locale JSON includes that nested metadata alongside the flat Client translation keys.
5. The management-page spacing, type hierarchy and settings-card treatment were read from `dsh-client-ui-plugin-manager/src/client/PluginManagerPage.module.css:1871`. Color/background/border/state values are theme aliases. Responsive behavior is defined for narrow settings panels.

The dsh-doc `ui-plugin`, `practices`, `verification`, `user-actions` and location instructions were read before implementation. Host actions are reused as-is; the Client contains no second implementation of service operations.

## HTTP contract

The root Host owns `connection.fetch.register` and authentication. The Client never reads account tokens or browser profiles to authenticate.

```js
GET  api/one-fish/status
POST api/one-fish/action
// JSON body
{ target, action, args }
```

Requests use `credentials: 'same-origin'`, `cache: 'no-store'` and JSON request/response headers. Status is expected as:

```js
{ ok: true, version: '2.0.0', components: {
  memory: { ready: true, status: {} },
  social: { ready: true, status: {} },
  native: { ready: true, status: {} },
  tieba: { ready: true, status: {} },
  bridge: { ready: true, status: {} }
} }
```

An action returns its original service result, including social `{ok,status,result}`, bridge `{ok,value}` and direct native/memory/Tieba results. HTTP errors, `ok:false`, nested original-result `ok:false`, and terminal login `error` / `errorCode` are displayed as errors with their specific code and message. A failed status refresh after an accepted action is explicitly reported instead of claiming the status was refreshed. No success is synthesized from an absent/malformed result.

## Main controls and exact action arguments

| Area | Form / operation | Target and action arguments |
|---|---|---|
| Overview | Read status; enable/disable network; start/stop background work | `social online.set({enabled})`, `background.set({enabled})` |
| Memory | Load/save budgets and learning switches | `memory config.get({})`, `config.patch({patch})` |
| Memory | Sync, maintain, process pending learning | `memory sync({})`, `maintain({})`, `learning.run({})` |
| Social source character card | Load/edit an existing card or explicitly choose a built-in template; preserve other card fields | `social request({method:'GET',path:'/persona/state'})`; save with `{method:'POST',path:'/persona/apply',body:{card,fresh}}` |
| Weixin | QR start, manual poll, verification, cancel | `native weixin.login.start({})`, `weixin.login.poll({attempt})`, `weixin.login.verify({attempt,value})`, `weixin.login.cancel({})` |
| Weixin | Connect/disconnect and receiving settings | `native weixin.connect({})`, `weixin.disconnect({})`, `weixin.configure(fields)`; fields are direct args, not `{patch}` |
| Personal QQ | External OneBot address/token/allowlists and connect/disconnect | `social qq.config(fields)`; explicit `{enabled:true/false}` toggles the connection |
| Official QQ Bot | AppID, private/group policy and secret | `native qqbot.configure(fields)`, `qqbot.secret.set({value})`, `qqbot.connect({})`, `qqbot.disconnect({})` |
| Douyin | Configuration and explicit receiving toggle | `social douyin.config(fields)`, with `{enabled:true/false}` only on explicit enable/disable |
| Douyin | Browser, QR screenshot, scaled remote click | `social douyin.browser.start({})`, `douyin.browser.close({})`, `douyin.screenshot({checkLogin:true})`, `douyin.click({x,y})` |
| Tieba | Cookie, configuration and manual round | `tieba cookie.set({cookie})`, `cookie.clear({})`, `config.get({})`, `config.save({patch})`, `collect({})`, `run({confirm:true})`, `stop({})` |
| Bridge | New slot and configuration | `bridge add({platform,config,credentials})`, `config({id,config,credentials})` |
| Bridge | QR login and connection | `bridge login.start({id})`, `login.poll({id})`, `start({id})`, `stop({id})` |
| Advanced | Complete route catalog, editable methods/paths/JSON and all target actions | `social request({method,path,body})`; all target/action names remain editable; `tieba actions({})` loads its full tool catalog |

The shared personality is read from `memory.status().personality` and shown with real revision/traits, memory counts and learning state. The card editor explicitly edits only the social source card: existing shared personality is seeded once and is not overwritten by `/persona/apply`. No unsupported shared-personality edit action is invented. An empty environment presents the Host’s built-in templates for explicit selection; loading or selecting a template does not apply it.

The native controller, memory controller, social wrappers and concrete QQ/Douyin/personality routes, Tieba wrapper and bridge controller were read to establish these signatures. Native config has no read action, so its form edits only explicitly touched fields. Bridge also exposes no settings read action; projected slot state and allowlist counts are shown, and blank config fields retain existing values. Reloading a supported config explicitly replaces its draft and is labelled accordingly.

The advanced panel contains all 151 routes, including typed method choices and an editable path for query strings. Credential operations automatically use a password input for their JSON arguments; an explicit credential-mode switch covers other credential-bearing payloads. A detected credential key entered in ordinary JSON clears that draft and requests re-entry in password mode. Sensitive submissions clear before the request and suppress result display.

## State, credentials and ownership

- Only the local status read runs when the page mounts. There are no timers, automatic logins, automatic background starts or unsolicited sends. Config reads and every action require a user interaction.
- All action buttons require the relevant `components[target].ready === true`. Native QR/connection buttons additionally use credential availability/configuration flags when the Host reports them. The overview keeps missing services visible instead of hiding their existence.
- A synchronous gate closes the duplicate-click window before React re-renders. Visible pending state disables controls, top-level area changes and bridge-slot switching. The service remains the authority for its own concurrency.
- A component-owned API instance supports React effect replay and aborts all read requests on unload, including POST-shaped config/status/login polls and screenshots. Accepted mutations are not replayed when a component closes. Component callbacks guard their mounted API instance.
- Password fields never load returned secret values. Native QQ Secret, Weixin verification digits, OneBot Access Token, Tieba Cookie and bridge credentials clear on submit. Credential responses are suppressed; diagnostic results are recursively redacted. Error messages also remove the exact secret strings submitted in that request.
- Weixin supports both the Host-rendered `qr` data image and a sanitized temporary `qrUrl` link. Verify preserves `attempt` so the next poll remains available. Polling discards the previous QR image first; cancelling clears local attempt state only after success.
- Douyin renders only validated PNG/JPEG/WebP data images, keeps original width/height, scales pointer coordinates and requires an explicit click-forwarding toggle. A successful click invalidates the image; capture again before another click.
- Bridge slots default to `replyEnabled:false`. New slots require an allowlist; start stays disabled until a saved allowlist exists. Turning replies on while explicitly clearing the allowlist is rejected in the form. QQ bridge uses Bot credentials; the personal QQ entry uses OneBot.
- No Host or profile configuration was installed or activated by this Client task. No live platform sign-in or public posting was performed.

## Remaining real-browser acceptance

Use the existing authenticated DSH URL after installing/reloading the final bundle. Verify section discoverability, keyboard navigation, console errors, narrow settings-panel layout and theme switching in both light/dark modes. Then, only with explicit operator interaction, verify empty-environment form feedback; QR start/poll/verification/cancel; personal/official QQ separation; Douyin screenshot scaling/click invalidation; Tieba run confirmation; bridge allowed-sender flow; and advanced error responses. These remain pending and are not covered by the static pass.
