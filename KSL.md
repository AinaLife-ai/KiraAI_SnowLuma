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
- WebUI → 设置 → 软件更新：可看到「当前 v2.4.2 · KSL 1 → 最新 v2.4.2 · KSL 2」，
  点击即可下载（校验 sha256、路径白名单、原子替换，失败自动回滚），完成后「重启并更新」。
- 重启走上游的 supervisor 流程（`RESTART_EXIT_CODE=75` 退出 → 父进程套用更新 → 重新拉起 `index.mjs`，
  `launcher` 参数与环境变量原样保留），**进程注入（HookManager）在重启后按原有 autoload 逻辑重新注入，
  不需要重新配置**。
- `release.json` 里额外记录了 `ksl` 字段；更新应用日志会显示成 `v2.4.2-ksl.2`，与基座版本分开。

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
