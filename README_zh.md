# pi-image-context-trimmer

[English](README.md) | 简体中文

减少 Pi 中图片 Base64 的重复传输，同时保留当前任务所需的视觉证据。符合经济性条件的历史图片会转换为可恢复引用。

## 安装

包版本：`0.5.1`。

```sh
pi install npm:pi-image-context-trimmer
```

不修改全局设置，直接试用最新源码：

```sh
git clone https://github.com/yoonshilee/pi-image-context-trimmer.git
cd pi-image-context-trimmer
npm ci --ignore-scripts
pi -e ./src/index.ts
```

需要支持 `context_with_system` 的 Pi（已在 1.6.0 验证）。支持具备视觉能力的无状态 `openai-completions`、`openai-responses` 和 `anthropic-messages` API。明确使用 `openai-codex-responses` SSE 传输的 SDK 宿主可通过 `extensionFactories` 加载 `pi => imageContext(pi, { codexTransport: "sse" })`。原生增量/WebSocket 传输及未启用原图恢复工具的会话不执行裁剪。只使用 Agent Core 的宿主需自行接入 `src/image-context.ts` 的上下文转换和图片查找。

## 核心功能

- **保留证据：** 默认保留当前任务的不同图片，去除完全重复的图片，将符合条件的已完成任务图片转换为 SHA-256 引用。`recall_context_image` 可以从当前会话分支恢复原图。
- **可选的预览保留策略：** 明确选择输出可替换中间预览的工具。模型成功响应且同一工具产生更新的图片批次后，较早预览可转换为引用。用户附件、最新批次、独立工具的图片及显式召回图片在任务中保持可见。
- **保护缓存：** 按有序内容块比较前缀，权衡缓存重建成本和后续读取节省，选择经济的历史图片后缀，而非整批裁剪；考虑裁剪前后的计价分档。参考 [SoL-Pi](https://github.com/NVlabs/SoL-Pi/blob/097fad0105181dd93003eb4948a0d649a550bfe2/src/sol-pi/extensions/online-context-compact/economics.ts)。
- **限制传输：** 对暂缓裁剪的 Base64 设置单次及累计预算；上下文容量压力优先于暂缓策略。
- **可选的文件归档清单：** 显式登记图片及其他受管理文件，每轮任务结束后生成独立会话的 JSON 清单，记录 `archive`、`delete`、`upload` 三种处置意图。任意接入程序均可读取，插件不执行文件处置。参见[归档清单接入文档](docs/artifact-manifest.md)。
- **协调压缩：** 在裁剪后空间足够时避免原生阈值压缩，不干预手动压缩及溢出恢复。

不引入外部图片存储、持久化历史改写或额外总结请求。单张图片缩放仍由 Pi 的 `inputLimits.images.resize` 负责。

## 配置与统计

在 `~/.pi/agent/image-context-trimmer.json`（或配置的 Pi Agent 目录）设置默认项：

```json
{
  "enabled": true,
  "display": "summary",
  "cacheAware": true,
  "cacheHorizonRequests": 4,
  "maxDeferredBase64Bytes": 1048576,
  "maxCumulativeDeferredBase64Bytes": 4194304,
  "compactionGuard": true,
  "replaceableImageTools": [],
  "artifactManifest": false
}
```

`cacheAware: false` 或任一字节预算设为 `0` 表示优先节省传输。请求次数仅是假定的计算范围，不是预测。符合条件的历史全部裁剪后，或缓存/会话上下文变更时累计预算重置，统计值仍累计。SDK 宿主可覆盖 `configPath`。

将 `replaceableImageTools` 设置为连续输出可替换视觉预览的工具的准确名称，例如宿主存在名为 `preview` 的工具时配置 `["preview"]`。列表为空时沿用原有活跃图片保留行为。不要选择读取独立文档、页面或需要同时比较的图片的工具。时间戳和相同工具名称均不能证明语义冗余，重新检查较早预览可能需要召回。待处理、失败及并行工具批次受到保护，现有缓存与带宽决策仍然适用。

启用 `artifactManifest` 时配置独立的绝对文件管理根目录和清单目录，通过 Pi 共享事件总线或白名单工具返回元数据显式登记文件。[接入文档](docs/artifact-manifest.md)说明版本化 JSON 接口、登记示例、会话隔离、有效性检查与接入方职责。裁剪上下文不代表允许删除文件。

| 命令 | 效果 |
|---|---|
| `/image-context-trimmer status` | 展示加载以来的累计统计。 |
| `/image-context-trimmer on` / `off` | 开启/关闭裁剪。 |
| `/image-context-trimmer display summary` / `display off` | 开启/关闭自动任务卡片。 |

使用 `Ctrl+O` 展开 Pi 原生对话卡片，查看省略字节、原图恢复、报告的 Token 用量及缓存读取比例、预计回本次数、暂缓体积和压缩次数。卡片不进入模型上下文。命令作用于当前加载的会话，不修改配置文件。

## 验证

`npm run check` 通过类型检查及 64 项单元和 Pi SDK 集成测试。

### 最新开发工作流对比（0.5.1）

2026-12-01 · Pi 1.6.0、无状态 OpenAI 兼容 HTTP/SSE、确定性本地模拟模型。各组执行相同的分阶段前端文件修改与检查，使用同样的五张参考图和九张真实浏览器渲染的工具图片。冷缓存及模拟热缓存下的三组共六次试验均发送 19 次请求、通过 23/23 项浏览器检查。两个插件版本均只将可替换预览工具加入配置；0.5.1 额外启用清单并登记所有受管理图片文件。热缓存条件模拟前缀缓存用量，不代表实际服务端计费或模型视觉理解。

![最新开发工作流基准：无插件、0.5.0 与 0.5.1；请求行为一致及实测文件处置意图](assets/benchmark-comparison.svg)

| 缓存条件 | 指标 | 无插件 | 0.5.0 | 0.5.1 |
|---|---|---:|---:|---:|
| 冷缓存 | 累计 Base64 字节 | 12,404,496 | 9,744,424 | 9,744,424 |
| 冷缓存 | 序列化请求字节 | 12,642,091 | 9,991,777 | 9,991,777 |
| 冷缓存 | 图片块 | 176 | 144 | 144 |
| 冷缓存 | Pi 会话 JSONL 字节 | 1,050,617 | 1,051,308 | 1,059,879 |
| 模拟热缓存 | 累计 Base64 字节 | 12,404,496 | 11,632,948 | 11,632,948 |
| 模拟热缓存 | 序列化请求字节 | 12,642,091 | 11,880,853 | 11,880,853 |
| 模拟热缓存 | 图片块 | 176 | 167 | 167 |
| 模拟热缓存 | Pi 会话 JSONL 字节 | 1,050,920 | 1,051,535 | 1,060,106 |

0.5.1 与 0.5.0 的所有实测请求体积指标完全一致：冷缓存累计 Base64 比无插件减少 **21.44%**，模拟热缓存减少 **6.22%**。新版本新增文件处置元数据，而非新的图片裁剪策略。

### 受管理的本地文件

各组均完整保留同样的 14 个实际文件，共 764,180 字节。只有 0.5.1 生成以下实测清单：

| 文件处置意图 / 存储 | 冷缓存 | 模拟热缓存 |
|---|---:|---:|
| `archive`（保留） | 6 个 / 332,384 B | 9 个 / 513,806 B |
| `delete`（可回收候选） | 3 个 / 181,422 B | 0 个 / 0 B |
| `upload`（请求上传） | 5 个 / 250,374 B | 5 个 / 250,374 B |
| 清单文件 | 5,048 B | 5,039 B |
| 追加式文件登记及确认元数据 | 8,571 B | 8,571 B |

全部登记文件保持字节一致。冷缓存试验识别出 181,422 字节明确可回收的预览；模拟热缓存条件下暂缓裁剪，保留这些预览。上传意图不等同于删除许可。**实际回收本地字节数为零。** 无插件和 0.5.0 不生成清单。独立接入程序必须验证并执行处置；未测量 Sandbox 快照大小及外部上传性能。

Base64 与 JSON 是序列化请求内容的测量值，并非网络抓包。固定工作流不衡量真实模型准确性、实际服务端缓存行为、费用或延迟。图像召回仍使用原有会话图像块。

[MIT](LICENSE)。
