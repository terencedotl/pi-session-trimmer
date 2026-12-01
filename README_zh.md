# pi-image-context-trimmer

[English](README.md) | 简体中文

减少 Pi 中图片 Base64 的重复传输，同时保留当前任务所需的视觉证据。符合经济性条件的历史图片会转换为可恢复引用。

## 安装

包版本：`0.6.0`。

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
- **可选的预览保留策略：** 通过原生 `read` 的目录或配置的工具输出对可替换预览分组。同组更新的批次才能使已处理的较早预览符合裁剪资格；其他分组、用户附件、独立图像和显式召回图片继续保留。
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
  "replaceableReadDirs": [],
  "maxRequestImages": 0,
  "maxRequestImageBytes": 0,
  "imageOffloadCountQuantum": 5,
  "imageOffloadByteQuantum": 2621440,
  "artifactManifest": false
}
```

`cacheAware: false` 或任一字节预算设为 `0` 表示优先节省传输。请求次数仅是假定的计算范围，不是预测。符合条件的历史全部裁剪后，或缓存/会话上下文变更时累计预算重置，统计值仍累计。SDK 宿主可覆盖 `configPath`。

原生工具通过 `replaceableReadDirs` 配置仅存放一次性预览的目录，例如 `["/tmp/shots"]`。目录下任意深度的文件被 `read` 读取后，共享该目录的可替换预览分组：模型成功响应且同一目录出现更新的预览后，更早的预览会转换为 SHA-256 引用。路径为绝对路径或相对于会话工作目录；目录互相嵌套时以最具体的那个为准。trimmer 只为已启用的目录补充提示，不创建、移动、覆盖或删除预览文件。参考图、前后对比、独立页面与交付物请放在这些目录之外；写入已配置目录的文件即被视为可替换。读取失败、嵌套读取及不支持的路径别名（`~`、`@`、文件 URL）不参与分组。已用 Pi 本地原生读取实现验证。

分组限定在对应工具内，不与原生读取的目录分组混合。

`maxRequestImages` 与 `maxRequestImageBytes` 限制单次请求。投影后的请求超过任一上限时，从最老的图片开始转换为引用（永不裁掉最新一张），并按 `imageOffloadCountQuantum` / `imageOffloadByteQuantum` 的整档删除，避免一次超限后每轮重复触发。设为 `0` 表示不限制。以每张截图约 0.5 MiB 的 14 页文稿为例，`{ "maxRequestImages": 20, "maxRequestImageBytes": 10485760, "imageOffloadCountQuantum": 5, "imageOffloadByteQuantum": 2621440 }` 可把每次请求压到 10 MiB 以内，同时保留当前页可见。该上限在请求发出前生效；若带宽比前缀缓存更重要，可配合 `cacheAware: false` 使用。

启用 `artifactManifest` 时配置独立的绝对文件管理根目录

| 命令 | 效果 |
|---|---|
| `/trimmer status` | 展示加载以来的累计统计。 |
| `/trimmer on` / `off` | 开启/关闭裁剪。 |
| `/trimmer display summary` / `display off` | 开启/关闭自动任务卡片。 |

使用 `Ctrl+O` 展开 Pi 原生对话卡片，查看省略字节、原图恢复、报告的 Token 用量及缓存读取比例、预计回本次数、暂缓体积和压缩次数。卡片不进入模型上下文。命令作用于当前加载的会话，不修改配置文件。

## 验证

`npm run check` 通过类型检查及 75 项单元和 Pi SDK 集成测试，包括不安装第三方截图工具的纯原生工具测试与请求图片预算。

### 最新分组预览对比（0.6.0）

2026-12-01 · Pi 1.6.0 · 无状态 OpenAI 兼容 HTTP/SSE，确定性本地模拟模型。各组使用 11 张不同的固定 Chromium 渲染 PNG，执行相同的 15 次请求及原生 Bash 复制、读取和自定义分组图片工作流。上一发布版本不配置多用途截图工具，以保留独立证据；0.6.0 使用两个原生读取路径及工具分组。两个插件版本均使用默认缓存策略。冷缓存及模拟热缓存下六组试验均保留 11 张原始会话图像，实际序列化请求通过 **71/71 项必要图像可见性检查**。

![分组预览基准：无插件、0.5.0 与 0.6.0](assets/benchmark-comparison.svg)

| 缓存条件 | 指标 | 无插件 | 0.5.0 | 0.6.0 |
|---|---|---:|---:|---:|
| 冷缓存 | 累计 Base64 字节 | 6,473,364 | 6,473,364 | 5,384,916 |
| 冷缓存 | 序列化请求字节 | 6,598,084 | 6,606,394 | 5,525,143 |
| 冷缓存 | 图片块 | 85 | 85 | 71 |
| 模拟热缓存 | 累计 Base64 字节 | 6,473,364 | 6,473,364 | 6,473,364 |
| 模拟热缓存 | 序列化请求字节 | 6,598,084 | 6,606,394 | 6,614,059 |
| 模拟热缓存 | 图片块 | 85 | 85 | 85 |

冷缓存累计 Base64 比上一发布版本减少 **16.81%**，同时保留必要图像。模拟热缓存下，默认缓存策略暂缓全部新增裁剪候选，Base64 传输量不变，提示词指导产生少量 JSON 开销。这是序列化请求测量，不是网络抓包、真实模型视觉准确性、服务端缓存行为或计费结果。插件不删除实际文件。

### 归档清单与专用预览工具兼容性

第二个固定工作流在三组中执行相同的分阶段前端修改，采用同样的五张参考图及九张浏览器渲染工具图像。各组完成 19 次请求、通过 23/23 项浏览器检查，并保留同样的 14 个实际文件，共 764,180 字节。两个插件版本均启用专用预览工具，0.6.0 额外启用显式归档登记。请求体积与 0.5.0 一致。

| 缓存条件 | 指标 | 无插件 | 0.5.0 | 0.6.0 |
|---|---:|---:|---:|---:|
| 冷缓存 | 累计 Base64 字节 | 12,404,496 | 9,744,424 | 9,744,424 |
| 冷缓存 | 序列化请求字节 | 12,642,091 | 9,991,777 | 9,991,777 |
| 冷缓存 | 图片块 | 176 | 144 | 144 |
| 模拟热缓存 | 累计 Base64 字节 | 12,404,496 | 11,632,948 | 11,632,948 |
| 模拟热缓存 | 序列化请求字节 | 12,642,091 | 11,880,853 | 11,880,853 |
| 模拟热缓存 | 图片块 | 176 | 167 | 167 |

0.6.0 生成以下文件处置意图，其他两组不生成清单。

| 文件处置意图及存储 | 冷缓存 | 模拟热缓存 |
|---|---:|---:|
| `archive` | 6 个文件 / 332,384 B | 9 个文件 / 513,806 B |
| `delete` | 3 个文件 / 181,422 B | 0 个文件 / 0 B |
| `upload` | 5 个文件 / 250,374 B | 5 个文件 / 250,374 B |
| 清单文件 | 5,048 B | 5,039 B |
| 登记及确认元数据 | 8,571 B | 8,571 B |

所有文件字节保持不变。实际本地回收字节数为 **零**。清单仅登记处置意图，接入程序必须进行验证并执行实际文件操作。本机确定性测试不代表服务端计费、视觉模型准确性、Sandbox 快照节省量或上传性能。

## 参与贡献

参阅[贡献指南（英文）](CONTRIBUTING.md)，了解本地开发、测试和提交 Pull Request 的流程。

[MIT](LICENSE)。
