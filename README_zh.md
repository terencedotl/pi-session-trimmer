# pi-session-trimmer

[English](README.md) | 简体中文

裁剪 Pi 中的冗余上下文，同时保留证据及会话文件的持久化需求。

## 安装

```sh
pi install npm:pi-session-trimmer
```

版本 `1.0.2` · Pi 1.6.0+ · Node.js 22.19.0+。[兼容性（英文）](docs/usage.md#compatibility)。

## 核心功能

- 裁剪冗余图片上下文，并按需召回原图。
- 组织中间产物和可替换预览，不改变最终交付物的位置。
- 平衡图片裁剪与缓存成本，并可选延后自动压缩。
- 限制请求图片流量并保护证据；可选裁剪可替换文本结果。
- 可选启用 Sandbox 持久化和上传意图管理，不移动、删除或上传文件。

## 使用

无需额外配置。最终文件遵循用户要求及项目路径。独立 Sandbox 可在 `session-trimmer.json` 设置 `sandboxMode: true` 和绝对路径 `workspaceBaseDir`。使用 `/trimmer status` 或 `/trimmer on` / `/trimmer off`。

[使用、配置与升级说明（英文）](docs/usage.md) · [文件归档接入（英文）](docs/artifact-manifest.md)

## 基准测试

![1.0.2 对照基准：无插件、1.0.1 和 1.0.2](assets/benchmark-comparison.svg)

Docker 中的 Pi 1.6.0 模拟工作流（2026-12-04）：默认图片与可选文本请求大小与 1.0.1 一致。相比无插件，冷缓存图片 Base64 减少 **16.81%**，可选文本累计 JSON 减少 **17.67%**。全部必要证据检查通过。[详细测试结果（英文）](docs/benchmarks.md)。

## 参与贡献

[贡献指南（英文）](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
