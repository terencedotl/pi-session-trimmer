# pi-image-context-trimmer

[English](README.md) | 简体中文

减少 Pi 中图片 Base64 的重复传输，同时保留当前任务所需的视觉证据。符合经济性条件的历史图片会转换为可恢复引用。

## 安装

包版本：`0.7.0`。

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
- **自动预览分组：** 为原生 `read` 提供会话级预览工作区，并接受自定义工具明确声明的可替换分组，无需配置路径或工具列表。同组更新的批次才能使已处理的较早预览符合裁剪资格；其他分组、用户附件、独立图像和显式召回图片继续保留。
- **保护缓存：** 按有序内容块比较前缀，权衡缓存重建成本和后续读取节省，选择经济的历史图片后缀，而非整批裁剪；考虑裁剪前后的计价分档。参考 [SoL-Pi](https://github.com/NVlabs/SoL-Pi/blob/097fad0105181dd93003eb4948a0d649a550bfe2/src/sol-pi/extensions/online-context-compact/economics.ts)。
- **限制传输：** 对暂缓裁剪的 Base64 设置单次及累计预算；上下文容量压力优先于暂缓策略。可选的单次请求图片数量和体积目标允许分批裁剪较早已处理的工具图像，同时保留受保护证据。
- **可选的文件归档清单：** 显式登记图片及其他受管理文件，每轮任务结束后生成独立会话的 JSON 清单，记录 `archive`、`delete`、`upload` 三种处置意图。任意接入程序均可读取，插件不执行文件处置。参见[归档清单接入文档](docs/artifact-manifest.md)。
- **协调压缩：** 在裁剪后空间足够时避免原生阈值压缩，不干预手动压缩及溢出恢复。

不引入外部图片存储、持久化历史改写或额外总结请求。单张图片缩放仍由 Pi 的 `inputLimits.images.resize` 负责。

## 配置与统计

在 `~/.pi/agent/image-context-trimmer.json`（或配置的 Pi Agent 目录）中的默认项：

```json
{
  "enabled": true,
  "display": "summary",
  "cacheAware": true,
  "cacheHorizonRequests": 4,
  "maxDeferredBase64Bytes": 1048576,
  "maxCumulativeDeferredBase64Bytes": 4194304,
  "compactionGuard": true,
  "maxRequestImages": 0,
  "maxRequestImageBytes": 0,
  "imageOffloadCountQuantum": 5,
  "imageOffloadByteQuantum": 2621440,
  "artifactManifest": false
}
```

`cacheAware: false` 或任一字节预算设为 `0` 表示优先节省传输。请求次数仅是假定的计算范围，不是预测。符合条件的历史全部裁剪后，或缓存/会话上下文变更时累计预算重置，统计值仍累计。SDK 宿主可覆盖 `configPath`。

原生工具无需配置路径。支持裁剪且启用 `read` 的任务开始时，Trimmer 自动创建 `~/.pi/agent/image-context-trimmer/sessions/<session-id>/previews/`，并在系统提示词中提供实际路径。每个一级子目录（例如 `desktop/`、`mobile/`）是独立的可替换预览分组，Agent 可自主命名并在同组生成多个文件。仅将同一视图的可替换迭代放入同组；设计参考图、独立页面、对比图及交付物应放在其他位置。根目录直接文件、失败或嵌套读取、文件不可用、越界或分组别名路径及不支持的路径别名不参与分组。插件创建目录，但不移动、覆盖或删除文件。工作区不可用时继续执行保守图片处理。SDK 宿主在隔离环境中可指定 `previewBaseDir`（会话 ID 目录的父目录）；使用自定义 `configPath` 时，默认工作区位于其配置目录下。

直接返回图像的工具可以通过 `details: { imageContextTrimmerReplaceablePreviewGroup: "desktop" }` 明确声明可替换的预览分组。仅在后续迭代可以替代当前图像时使用该字段，并提供稳定且非空的分组标识。分组限定在对应工具内，与原生读取分组隔离。未声明的图像遵循常规生命周期策略。待处理、失败及并行批次仍受保护，缓存与带宽决策仍然适用。

**升级说明：** 删除配置文件中的 `replaceableReadPaths`、`replaceableReadDirs` 和 `replaceableImageTools`。这些键不再生效，其他设置仍有效。旧的 `imageContextTrimmerPreviewGroup` 元数据不等同于明确的可替换声明，不再使用。自定义工具只应为一次性预览采用新字段。图片分组声明不赋予实际文件处置权限。

`maxRequestImages` 和 `maxRequestImageBytes` 是可选的单次请求**目标**（设为 `0` 分别关闭对应限制）。常规生命周期和缓存决策完成后，若请求超出目标，从最早符合条件的保留图像开始转换为可召回的引用。即使工具图像不属于已识别预览组，较早已处理的图像也可能被预算裁剪，因此对比任务可能需要显式召回。当前任务的用户附件、显式召回、失败或待处理的工具结果、各已识别分组的最新批次以及最新一张保留图像优先。不明或无法召回的图片不会被替换。若受保护证据阻止满足目标，请求仍可超过目标，统计卡片会报告超限情况。

`imageOffloadCountQuantum` 和 `imageOffloadByteQuantum` 按批次增加裁剪量，减少频繁修改提示词前缀。已发送的引用在同一加载上下文的成功请求之间保持稳定，除非相关图像变为受保护证据；切换会话分支、模型或会话会重置策略。例如可以设置 `maxRequestImages` 为 `20`、`maxRequestImageBytes` 为 `10485760`（10 MiB Base64 内容）。预算可优先于缓存暂缓决策，因此更小的请求不一定意味着更低成本。两个请求目标均默认关闭。

启用 `artifactManifest` 时配置独立的绝对文件管理根目录和清单目录，通过 Pi 共享事件总线或白名单工具返回元数据显式登记文件。[接入文档](docs/artifact-manifest.md)说明版本化 JSON 接口、登记示例、会话隔离、有效性检查与接入方职责。仅因请求预算省略图像不会赋予文件自动删除资格。

| 命令 | 效果 |
|---|---|
| `/trimmer status` | 展示加载以来的累计统计。 |
| `/trimmer on` / `off` | 开启/关闭裁剪。 |
| `/trimmer display summary` / `display off` | 开启/关闭自动任务卡片。 |

使用 `Ctrl+O` 展开 Pi 原生对话卡片，查看省略字节、原图恢复、报告的 Token 用量及缓存读取比例、预计回本次数、暂缓体积和压缩次数。卡片不进入模型上下文。命令作用于当前加载的会话，不修改配置文件。

## 验证

`npm run check` 通过类型检查及 86 项单元和 Pi 1.6.0 SDK 集成测试，包括无需路径配置的纯原生分组、会话隔离、提示词覆盖兼容性、原图召回、请求预算和文件登记授权。

### 默认配置预览对比（0.7.0）

2026-12-02 · Pi 1.6.0 · 无状态 OpenAI 兼容 HTTP/SSE，确定性本地模拟模型。各组使用同样的 11 张不同的固定 Chromium 渲染 PNG，完成相同的 15 次请求及 Bash/read、自定义工具预览工作流。两个插件版本均未配置预览路径或工具列表，使用默认缓存策略，请求图片预算保持关闭。新版本自动创建工作区并识别自定义工具的可替换分组声明。六组试验均保留全部 11 张原始会话图片，实际序列化请求通过 **71/71 项必要图像可见性检查**。

![默认配置预览基准：无插件、0.6.0 与 0.7.0](assets/benchmark-comparison.svg)

| 缓存条件 | 指标 | 无插件 | 0.6.0 | 0.7.0 |
|---|---|---:|---:|---:|
| 冷缓存 | 累计 Base64 字节 | 6,473,364 | 6,473,364 | 5,384,916 |
| 冷缓存 | 序列化请求字节 | 6,615,307 | 6,623,617 | 5,544,616 |
| 冷缓存 | 图片块 | 85 | 85 | 71 |
| 模拟热缓存 | 累计 Base64 字节 | 6,473,364 | 6,473,364 | 6,473,364 |
| 模拟热缓存 | 序列化请求字节 | 6,615,307 | 6,623,617 | 6,633,532 |
| 模拟热缓存 | 图片块 | 85 | 85 | 85 |

默认配置下，冷缓存累计 Base64 比上一发布版本减少 **16.81%**，这不证明相比手动配置的 0.6.0 仍有相同收益。模拟热缓存下默认策略暂缓新裁剪候选，Base64 不变，工作区指导增加 JSON 开销。可选请求预算独立验证：在 8 次请求的 SDK 模拟热缓存流程中，启用图片数量目标后，累计 Base64 从 230,040 降至 172,256 字节，保留测试所需附件及召回图片。目标不是受保护证据的硬限制。归档清单测试确认未修改或删除实际文件，未授权工具的元数据无法登记处置意图。这些是序列化请求与本机正确性测量，不代表真实模型遵循率、视觉准确性、实际网络流量、服务端缓存行为、计费或 Sandbox 存储回收。

## 参与贡献

参阅[贡献指南（英文）](CONTRIBUTING.md)，了解本地开发、测试和提交 Pull Request 的流程。

[MIT](LICENSE)。
