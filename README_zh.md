# pi-image-context-trimmer

[English](README.md) | 简体中文

减少 Pi 中图片的重复传输，同时保留按需恢复视觉证据的能力。

## 安装

```sh
pi install npm:pi-image-context-trimmer
```

版本 `0.7.0` · Pi 1.6.0+ · Node.js 22.19.0+。支持具备视觉能力的无状态模型 API。[兼容性（英文）](docs/usage.md#compatibility)。

## 核心功能

- 裁剪冗余图片上下文，并按需召回原图。
- 在独立会话工作区自动对可替换预览分组。
- 平衡图片裁剪与提示词缓存成本，避免不必要的自动压缩。
- 可选设置单次请求的图片数量和 Base64 体积目标，同时保留受保护证据。
- 可选导出文件归档清单，不删除或上传文件。

## 使用

无需额外配置。使用 `/trimmer status` 查看统计，或通过 `/trimmer on` / `/trimmer off` 开关裁剪。

[使用、配置与升级说明（英文）](docs/usage.md) · [文件归档接入（英文）](docs/artifact-manifest.md)

## 基准测试

![默认配置预览基准：无插件、0.6.0 与 0.7.0](assets/benchmark-comparison.svg)

2026-12-02，Pi 1.6.0 本机模拟工作流：默认配置相比 v0.6.0，冷缓存 Base64 减少 **16.81%**，每组均通过 **71/71** 项必要图片检查。模拟热缓存 Base64 不变。以上为序列化请求测量，不代表账单或真实模型效果。[详细测试结果（英文）](docs/benchmarks.md)。

## 参与贡献

[贡献指南（英文）](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
