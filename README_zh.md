# pi-session-trimmer

[English](README.md) | 简体中文

裁剪 Pi 中的冗余上下文，同时保留证据及会话文件的持久化需求。

## 安装

```sh
pi install npm:pi-session-trimmer
```

源码要求 Pi 1.5.2+，`pi-session-trimmer@1.2.1` 要求 Pi 1.6.0+。两者均要求 Node.js 22.19.0+。[兼容性（英文）](docs/usage.md#compatibility)。

## 核心功能

- 裁剪冗余图片，即使在 Codemode 的 `only` 模式下，模型也能直接召回原图。
- 组织中间产物和可替换预览，不改变最终交付物的位置。
- 控制预览轮换和图片预算，支持基于缓存的裁剪及可选文本裁剪。
- 查看请求与运行诊断，可选测量 JSON 请求体积。
- 可选启用 Sandbox 持久化和上传意图管理，不移动、删除或上传文件。

## 使用

无需额外配置。最终文件遵循用户要求及项目路径。独立 Sandbox 可在 `session-trimmer.json` 设置 `sandboxMode: true` 和绝对路径 `workspaceBaseDir`。使用 `/trimmer status` 或 `/trimmer on` / `/trimmer off`。

[使用、配置与升级说明（英文）](docs/usage.md) · [文件归档接入（英文）](docs/artifact-manifest.md)

## 基准测试

![1.2.1 基准测试对比无插件、1.2.0 和 1.2.1](assets/benchmark-comparison.svg)

2026-12-12 的 Pi 1.10.0 本机模拟测试中，请求体积与 1.2.0 一致。相比无插件，冷缓存图片 Base64 减少 **16.51%**，启用文本裁剪时累计 JSON 减少 **20.92%**。所需图片和文本均可用。[详细测试结果（英文）](docs/benchmarks.md)。

## 参与贡献

[贡献指南（英文）](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
