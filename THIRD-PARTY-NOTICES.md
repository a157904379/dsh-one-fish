# Third-party notices

One fish incorporates source rather than importing the former DSH channel plugins at runtime. Existing headers and nested LICENSE files remain authoritative. The root MIT license covers this project's original additions and does not replace licenses on incorporated files.

| Source group | Incorporated code | Preserved notice |
|---|---|---|
| dsh-fish-soul 0.19.35 | Social transport, media, persistence and derived Host, with a new internal controller | licenses/social-fish-MIT.txt and channels/social nested notices |
| dsh-tieba-dive 1.34.0 | Tieba Host, libraries and prompt resources | licenses/tieba-MIT.txt |
| Weixin 0.2.6-dsh.2 local revision | Native Weixin transport and scoped Host | licenses/native-weixin-LICENSE |
| QQ Bot 0.1.6-dsh.2 local revision | Native QQ transport and scoped Host | licenses/native-qqbot-LICENSE |
| DSH bridge 2.17.11 source | Multi-platform bridge transports and gateway | licenses/bridge-MIT.txt |
| Lark channel and Node SDK | Incorporated bridge components | licenses/bridge-lark-channel-MIT.txt, licenses/bridge-lark-node-sdk-MIT.txt |
| Long bridge component | Incorporated bridge component | licenses/bridge-long-APACHE-2.txt |
| Tencent QQ SDK | Native and bridge SDK integration | licenses/native-qqbot-sdk-LICENSE, licenses/bridge-qq-sdk-MIT.txt |
| ws and qrcode-terminal | Runtime transport and QR support | licenses/native-ws-LICENSE, licenses/native-qrcode-terminal-LICENSE |

The social tree also preserves nested notices for dsh-qq-bridge and douyin-bridge, and the original attribution supplied with the Douyin signing implementation. Source inventories and migration changes are recorded in the respective module directories. Those inventories document provenance; an upstream test result is not an acceptance result for this package.

The common-memory source was brought forward from the local dsh-shared-mind 1.1.0 project. Its original manifest did not contain a license field; memory/UPSTREAM.json records that fact and the original file digests rather than inventing an upstream license. New integration work is identified separately. Review the provenance of the local original code before public redistribution if its ownership has not already been established.

Exact npm dependency versions and transitive notices are available through package.json and pnpm-lock.yaml (the archive includes locks/pnpm-lock.yaml). DSH, Cordis and Schemastery are host SDK dependencies, not copied legacy channel packages. Optional browsers, ffmpeg and command-line tools are external system capabilities and are neither silently installed nor represented as bundled code.
