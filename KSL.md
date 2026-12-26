# KiraAI SnowLuma（KSL）改版说明

本仓库是 upstream [SnowLuma](https://github.com/TomyJan/SnowLuma) 的 KiraAI 适配分支。
在保持上游全部功能的前提下，合入了 KiraAI（及 QQ 增强类插件）所需的协议端修正，
并提供带独立内部版本号的「检查更新 → 一键更新」能力。

## 版本号规则：基座版本 + KSL 版本

| | 含义 | 示例 | 位置 |
| --- | --- | --- | --- |
| 基座版本 | 上游 SnowLuma 的 SemVer（`package.json` 的 `version`） | `2.4.2` | `APP_VERSION` |
| **KSL 版本** | 本分支自己的发布序号，每次仅改分支时 +1 | `KSL 1` | `KSL_VERSION`（`packages/common/src/version.ts`） |
| 发布 tag | `v<基座>-ksl.<KSL>` | `v2.4.2-ksl.1` | `KSL_RELEASE_TAG` |
| 界面显示 | `v2.4.2 · KSL 1` | — | 侧栏 / 设置 / 关于 / 登录页 |

- 发版全自动：改完分支修复后把 `KSL_VERSION` 加 1（同步上游时再改 `package.json` 的 `version`），
  合并到 `main` 即可 —— `.github/workflows/ksl-auto-release.yml` 会计算
  `v<基座>-ksl.<KSL>`、在该 commit 上打 tag 并派发 `Build and Release` 构建发行包；
  已有同 tag 的 Release 时自动跳过（幂等）。也可手动 `git tag v<基座>-ksl.<KSL> && git push origin <tag>`
  （同样触发 `release.yml`）。**KSL tag 以正式版发布，会被 `/releases/latest` 看到**。
  需要仓库 Settings → Actions 允许 workflow 读写（Workflow permissions → Read and write）。
- 版本比较：先比基座 SemVer，基座相同再比 KSL 序号 —— 所以「同基座的 KSL 2 修补」和
  「升到新基座的 KSL 1」都能被客户端正确识别为更新。

## 一键更新（检测更新 → 下载 → 重启生效）

- 更新源默认指向本仓库的 Releases（`znq19/KiraAI_SnowLuma`），比较规则见上；镜像列表沿用上游。
- WebUI → 设置 → 关于 →「检查更新」：可看到「当前 v2.4.2 · KSL 1 → 最新 v2.4.2-ksl.2」，
  点击即可下载（校验 sha256、路径白名单、原子替换，失败自动回滚），完成后「重启并更新」。
- 检查时机（对齐 KiraAI 的「打开页面就查」）：打开 WebUI 立即检查；之后每 **10 分钟** 轮询一次
  （页面隐藏时暂停，切回页面立即刷新）；服务端结果缓存 10 分钟（手动「重新检查」强制刷新）。
  发现在新版本 → 左侧栏底部「有新版本可用 v… 点击查看」。
- 重启走上游的 supervisor 流程（`RESTART_EXIT_CODE=75` 退出 → 父进程套用更新 → 重新拉起 `index.mjs`，
  `launcher` 参数与环境变量原样保留），**进程注入（HookManager）在重启后按原有 autoload 逻辑重新注入，
  不需要重新配置**。
- `release.json` 里额外记录了 `ksl` 字段；更新应用日志会显示成 `v2.4.2-ksl.2`，与基座版本分开。

### 更新不会动用户数据

更新包清单（`release.json` 的 `entries`）只允许运行文件：`*.mjs`、`native`、`client`、
`package.json`、`release.json`、`launcher.*`、`check-node-version.cjs`、`EULA.md`、`PRIVACY.md`
（`isRuntimeEntry()` 白名单硬校验）。`data/`、`config/`、`logs/`、`tmp/` **不在白名单内**，
既不可能被打进清单、也不会被替换或删除；替换前还会把旧文件备份到 `pending/backup`，失败自动回滚
（上游测试 `preserves user data and Node` 覆盖）。

## 大文件传输

KSL 2.4.2 已内置 **NapCat 兼容的分块流式上传** `upload_file_stream`（与 KiraAI 的
`napcat_large_file_transport` 插件协议一致）：

- 客户端按 `stream_id` 分块调用（`chunk_index` / `total_chunks` / `chunk_data`），
  服务端逐块落盘（不整包进内存）、可带 `expected_sha256` 校验、`is_complete` 触发合并并返回
  `file_path`；之后用普通 `upload_group_file` / `upload_private_file` / `send_*_msg(video)`
  传该 `file_path` 即可（本地路径 / `file://` / `http(s)://` / `base64://` 四种来源都支持）。
- 安全限制：`stream_id` 白名单（防路径穿越）、单块 ≤ 32 MiB、单流累计 ≤ 4 GiB、并发流 ≤ 64、
  `total_chunks` 上限、空闲 10 分钟回收、合并文件默认 5 分钟自动删除（`file_retention` 可调）。
- 不走分块时：`upload_group_file` 对 `http(s)://` 是流式下载到临时文件，对大 base64 在 ksl.2
  起改为**分片解码直写磁盘**（降低峰值内存）；WS 单连接事件背压阈值由 16 MiB 提升到 64 MiB
  （环境变量 `SNOWLUMA_WS_MAX_BUFFERED_BYTES` 可调），避免正常大数据突发误杀连接。

## ksl.6（基于上游 v2.4.2）

**修复「引用回复 + @某人」时用户真实 @ 被误剥（ksl.5 引入的回归）**

- 现象：引用回复时同时 @ 别人（如 `@bot 这是啥`），OneBot 消息里那个 @ 不见了
  （`[回复 [小岸]: [图片]] 这是啥`，@ 丢失）。
- 根因：QQ NT 给**用户真实 @** 的编码同样是 `MentionExtra.type=2, uin=0`（目标 uin 放在
  `attr6Buf` 字节 7..10，以及 `uid`；NapCat 的 `PacketMsgAtElement` 也是这么读的）。
  ksl.5 把「回复的自动 @ 剥离」改成不看顺序后，条件只剩 `type=2 && uin===0`，
  于是**在 `srcMsg` 之前出现的真实 @ 也被当成结构性自动 @ 剥掉了**（2.4.2 只在见过
  `srcMsg` 之后才剥，所以那时前序的真实 @ 侥幸保留）。
- 修复（`packages/protocol/src/msg-push/rich-body-decoder.ts`）：预扫 `srcMsg` 时一并取
  `SrcMsg.senderUin`（被回复者），只有当这条 `type=2/uin=0` mention 的**目标 uin
  （attr6Buf）等于被回复者**时，才认作回复的结构性自动 @ 并剥离；目标不同（例如 `@bot`）
  一律保留为真实 `at`。目标或 senderUin 未知时退回旧判据（与 2.4.2 行为一致）。
- 补充：**每条回复最多只剥一个**结构性自动 @（QQ 本来也只加一个）；剥过之后再来
  `type=2/uin=0` 的 mention 一律视为用户真实 @ 保留（即使没有 attr6Buf 可比对）。
- 新增 5 条回归测试：真实 @（type=2, uin=0, attr6Buf=他人）在 `srcMsg` 之后 / 之前都保留；
  attr6Buf 指向被回复者时仍剥离；非零 `MentionExtra.uin`（SnowLuma 发送形状）保留；
  每条回复只剥一个自动 @。

## ksl.5（基于上游 v2.4.2）

**修复「引用回复 + @某人」时 OneBot 消息段错序（`@` 跑到 `reply` 前面）并多出一个空文本段。**

QQ NT 的引用回复线路里，`srcMsg` 与结构化的自动 @（`MentionExtra.type=2, uin=0`）、空白分隔文本的
**相对顺序不固定**：有的客户端版本是 `[自动@][空白][srcMsg][真实@][正文]`（先 @ 再引用）。2.4.2 的 #127
修复只在「已经看到 srcMsg」时才剥离自动 @，于是反序时：

- 自动 @ 没被识别成结构化提及 → 变成消息开头的 `@xxx`，排在了 `reply` 前面；
- 紧跟着的空白分隔文本没被吞掉 → 一个 `text: " "` 的空段（下游显示为「空消息」）。

修复（`packages/protocol/src/msg-push/rich-body-decoder.ts`）：

1. `convertElements` 先扫一遍 `srcMsg` 得出 `hasReply`，自动 @（type=2、uin=0）的剥离不再依赖出现位置；
2. **空白分隔只吞「紧跟在自动 @ 后面的那一个」空白 text（single-shot，与上游 #127 相同）**；
   第二个及之后的空白 text 一律当作用户内容保留（宁可留一个空段，也不吞用户打的空格）；
   若自动 @ 之后先遇到 srcMsg / 媒体等非 text 元素，这发「待吞」标记立即作废（不会波及后面的正文）。
3. 收尾 `normalizeReplyLayout()`：把 `reply` 段重新锚到最前（QQ 界面里引用本来就永远在气泡头部），
   并**只**丢弃紧贴在错位 `reply` 前面的那一个空白分隔段（结构性分隔）。消息里**没有**引用时不做任何改动；
   正文里任何纯空白/换行 `text` 段（例如回复时正文只有一个 `\n`，或用户打的空格 `"   "` / `"  你好"`）原样保留。

对下游（KiraAI、S/Z 的 `read_forward` / `get_msg`）是纯顺序规范化，字段与内容都不变；
新增 13 条解码回归测试：反序自动@、反序真实@、正序不变、只吞单个分隔空白（第二个空白保留）、
用户打的前导空格/纯空格正文保留×2、换行正文保留×2、无引用空白不动、无引用整体不动、
proton 物化(null text)语义、protobuf 编解码往返、无 origSeqs 的畸形 srcMsg 仍按旧 sawReply 语义剥离。

## ksl.4（基于上游 v2.4.2）

1. **修复多账号同时登录 / 重连时进程 V8 OOM 崩溃**
   （`Fatal JavaScript out of memory: MemoryChunk allocation failed during deserialization`）。
   根因：每个账号登录时都会为「消息库迁移」拉起一个 `worker_threads` Worker（= 一个新的 V8 isolate），
   即使该账号的库早已迁移完成、根本无事可做。多账号同一秒重连 → 多个 isolate 同时分配 → 低内存机器直接崩。
   - **快速通道**：账号库已迁移完（`message_store_migration_state` 与 `media_migration_state` 都是
     `complete`）时**不再创建 Worker**，直接进入正常会话启动；
   - **并发闸门**：仍需迁移时，全局同一时刻最多只跑 1 个迁移 Worker，其余排队（避免 N 个 isolate 同时分配）；
     排队超过 60 秒仍没轮到会直接放行（避免一个卡死的迁移把其它账号永远挡住）。
2. 无行为变化：迁移结果、进度显示、重试逻辑都与之前一致；只是不再白白拉起 Worker。
   创建 Worker 本身失败（例如内存仍不足）时按「迁移失败」上报并释放队列槽位，不会卡住其它账号。
3. **恢复 1.14.x 的「探测登录」**：进程卡片新增「探测登录」按钮（`GET /api/processes/:pid/probe-login`）。
   向 QQ 进程的本地 Ptlogin 快速登录端口（4301–4310）查询当前登录账号（`pt_get_uins`），
   结果只表示账号身份已识别，协议会话是否就绪仍以进程状态为准。与 2.x 的「本地账号数据识别」互补：
   本地 login.db 读不出/还没注入时也能看到账号。逻辑与 1.14.x 完全一致（含超时、进程数判定、
   odd/even 端口、两次取样去重），只是接进 2.x 的 `HookManager` 与 WebUI。
4. 测试稳定性：`packages/bridge/tests/qq-account-watch.integration.test.ts` 的 `vi.waitFor` 超时
   从默认 1s 放宽到 5s（Linux CI 负载高时 fs.watch 事件 + 250ms 防抖会超过 1s，导致 Build and Release
   的 preflight 偶发失败）。

## ksl.3（基于上游 v2.4.2）

1. **修复「更新包版本或平台不匹配」（ksl.1/ksl.2 无法一键升到新版本）**：`
download.ts` 用 `manifest.version !== version` 比对，但 KSL 发布包 `release.json` 的 `version`
只写基座 `2.4.2`（fork 序号在 `ksl` 字段）→ 与检查更新给出的 `2.4.2-ksl.N` 永不相等。
现在统一用 `manifestVersion()`（`version` + `ksl` → `2.4.2-ksl.3`，已是组合串则原样）。
2. **发布包清单版本改为组合串**：`release.json` 与 `dist/package.json` 的 `version` 写
`APP_RELEASE_VERSION`（`2.4.2-ksl.3`）—— 这样 **仍在 ksl.1 / ksl.2 的旧校验代码**
（`manifest.version === version`）也能通过校验，直接一键更新到 ksl.3。
3. 更新状态里 ready 的版本号也用组合串显示。

## ksl.2（基于上游 v2.4.2）

1. **更新检查更及时**：服务端缓存 6h → 10min；前端轮询 6h → 10min（隐藏暂停 / 可见立即刷新）。
2. **关于页仓库链接**：GitHub 仓库 / 发行版 / Issues 链接改指本仓库（原指向已不存在的 `SnowLuma/SnowLuma`）。
3. **大文件**：base64 上传分片解码直写磁盘（峰值内存）；WS 事件背压阈值 16 MiB → 64 MiB
   （`SNOWLUMA_WS_MAX_BUFFERED_BYTES` 可调）；文档化 NapCat 兼容 `upload_file_stream` 大文件流程。

## ksl.1（基于上游 v2.4.2）包含的 KiraAI 适配修复

移植自 1.14.20 的 KiraAI 改版分支，全部按 2.4.2 的代码结构/新特性重写（不覆盖上游新逻辑）：

1. **回复段 content 预览**：`reply` 段在保留 `id` 的同时附带 `content`（引用消息的短预览：
   文本取原文，图片/语音/视频/文件/聊天记录/表情转占位符，超 10 字截成 `前5……后5`）——
   KiraAI 只需 `id`，但其它客户端可借此展示引用内容。
2. **嵌套合并转发**：`get_forward_msg` 可选展开嵌套卡片 —— **WebUI → 设置 → 全局配置 →
   「展开嵌套合并转发」**（`config/snowluma.json` 的 `flattenNestedForward`，默认 `false`，
   对所有账号立即生效）。开启后把嵌套节点展开为缩进文本行（`┌─嵌套转发#N` … `└─嵌套转发#N结束`），
   媒体保持就近输出、深度上限 4、循环引用保护；关闭时保持结构化 `forward` 段
   （S/Z 等插件的 `read_forward` 会按 `data.id` 自动下钻，已实测正常）。
3. **合并转发内层文件哈希**：`file` 元素转换时记录 `file_id → file_hash`
   （`ctx.fileHashSink`，实例内 4096 条 LRU），`lookupFileHash` 暴露给动作上下文；
   `downloadUpdate` 的合并转发解压/压缩改用异步 zlib（不再阻塞事件循环）；内层 piggyback
   UUID 兼容 `MultiMsg_` 前缀两种写法，并把内层按节点 `msgId` 额外登记以便 `get_forward_msg(message_id=…)`。
4. **卡片解析**：`com.tencent.multimsg` 卡片 `resid` 兼容数字，缺失时回退 `uniseq`；
   `serviceID=35` 的 `m_fileName` 处理沿用 2.4.2 的 `MultiMsg_<uuid>` 校验（更严格，防误判）。
5. **资料卡点赞降级**：`profile_like` 推送缺少 `operator uin` 时不再整条丢弃，
   依次回退 `ctx.fromUin` → `identity.findUinByUid(fromUid)` → 0；昵称回退用户资料，
   次数回退 `msg.times`（QQ增强2 的点赞轮询已覆盖这种情况，此处在协议层也兜底）。
6. **连接健壮性**：
   - WebSocket 升级阶段空闲超时（15s，`UPGRADE_PHASE_TIMEOUT_MS`）——避免半连接占满 accept 队列；
   - 客户端握手超时（15s，`connectTimeoutMs` 可配）+ `bufferedAmount` 访问器；
   - 反向 WS 服务端：单连接发送缓冲 > 16 MiB 判定慢客户端并断开（1013）；心跳容错改为 9 次
     （约 5 分钟）；断开时优先发 close 帧（1001/1013）而不是裸 `terminate()`；
   - 反向 WS 客户端：重连指数退避 + 抖动（上限 5 分钟）；
   - `sendRawPacket` 默认超时 8s（低于 KiraAI `send_action` 的 10s 预算，让客户端先看到明确失败而不是连环重试）。

> 注：上游 2.4.2 自身的 `SnowLuma/SnowLuma` 发布仓库地址在本分支改为本仓库
> （`KSL_REPO = znq19/KiraAI_SnowLuma`），使检查更新/下载都指向本分支的发行包。
