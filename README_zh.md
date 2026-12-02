# pi-image-context-trimmer

[English](README.md) | 简体中文

裁剪 Pi 中的冗余上下文，同时保留证据及会话文件的持久化需求。

## 安装

```sh
pi install npm:pi-image-context-trimmer
```

npm 已发布版本：`0.7.0` · Pi 1.6.0+ · Node.js 22.19.0+。下文的路径清单和文本结果裁剪属于开发版本功能。[兼容性（英文）](docs/usage.md#compatibility)。

## 核心功能

- 裁剪冗余图片上下文，并按需召回原图。
- 在会话工作区自动对可替换预览分组。
- 平衡图片裁剪与缓存成本，并可选延后自动压缩。
- 限制请求图片流量并保护证据；可选裁剪可替换文本结果。
- 维护持久化和上传路径清单，不移动、删除或上传文件。

## 使用

无需额外配置。使用 `/trimmer status` 查看统计，或通过 `/trimmer on` / `/trimmer off` 开关裁剪。

[使用、配置与升级说明（英文）](docs/usage.md) · [文件归档接入（英文）](docs/artifact-manifest.md)

## 基准测试

![默认配置预览基准：无插件、0.6.0 与 0.7.0](assets/benchmark-comparison.svg)

已发布 v0.7.0：2026-12-02，Pi 1.6.0 本机模拟工作流：默认配置相比 v0.6.0，冷缓存 Base64 减少 **16.81%**，每组均通过 **71/71** 项必要图片检查。模拟热缓存 Base64 不变。以上为序列化请求测量，不代表账单或真实模型效果。[详细测试结果（英文）](docs/benchmarks.md)。

## 参与贡献

[贡献指南（英文）](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
