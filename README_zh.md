# pi-session-trimmer

[English](README.md) | 简体中文

裁剪 Pi 中的冗余上下文，同时保留证据及会话文件的持久化需求。

## 安装

```sh
pi install npm:pi-session-trimmer
```

版本 `1.0.1` · Pi 1.6.0+ · Node.js 22.19.0+。[兼容性（英文）](docs/usage.md#compatibility)。

## 核心功能

- 裁剪冗余图片上下文，并按需召回原图。
- 按工作区第一级目录对可替换预览分组，并报告分组利用情况。
- 平衡图片裁剪与缓存成本，并可选延后自动压缩。
- 限制请求图片流量并保护证据；可选裁剪可替换文本结果。
- 维护持久化和上传路径清单，不移动、删除或上传文件。

## 使用

无需额外配置：工作区默认就是会话的工作目录，产物和预览与项目文件放在一起。可通过 `session-trimmer.json` 的 `workspaceBaseDir` 改用其他目录。使用 `/trimmer status` 查看统计，或通过 `/trimmer on` / `/trimmer off` 开关裁剪。

[使用、配置与升级说明（英文）](docs/usage.md) · [文件归档接入（英文）](docs/artifact-manifest.md)

## 基准测试

![1.0.1 对照基准：无插件、1.0.0 和 1.0.1](assets/benchmark-comparison.svg)

Pi 1.6.0 本机模拟工作流（2026-12-03）：图片 Base64 和可选文本 JSON 与 1.0.0 一致；强化图片指引使 15 次请求累计 JSON 增加 6,585 字节。相比无插件，冷缓存图片 Base64 减少 **16.81%**，可选文本工作流累计 JSON 减少 **17.27%**。全部必要证据检查通过。[详细测试结果（英文）](docs/benchmarks.md)。

## 参与贡献

[贡献指南（英文）](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
