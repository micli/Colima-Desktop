# Colima Desktop

Colima Desktop 是面向 macOS 和 Linux 的开源桌面应用，为
[Colima](https://github.com/abiosoft/colima) 提供图形界面。
当前版本是基础框架，可以查看实例、启动默认实例以及启动或停止已有实例。

## 开始使用

需要 Node.js 22 或更高版本，以及已安装的 Colima 和其依赖项。
Colima Desktop 调用本机 `PATH` 中的 `colima` 命令，不会自动安装或更新 Colima。
macOS 上还会搜索 `/opt/homebrew/bin` 和 `/usr/local/bin`。
有关各平台的安装方式，请参阅 [Colima 安装文档](https://github.com/abiosoft/colima/blob/main/docs/INSTALL.md)。

```bash
git clone --recurse-submodules https://github.com/micli/Colima-Desktop.git
cd Colima-Desktop
npm ci
npm start
```

应用首次启动时，如果 Colima 尚未创建实例，可以选择“启动默认实例”。
首次启动可能需要下载虚拟机镜像，并花费较长时间。停止实例不会删除其数据。
容器、镜像和存储管理尚未实现。

## Colima 上游

`vendor/colima` 是跟踪 Colima `main` 分支的 Git 子模块。
项目记录的是经验证的上游提交，不会在运行时自动更新，也不会自动构建或使用子模块中的二进制文件。
本机安装的 Colima 版本可以与该提交不同。

更新本地上游引用并审查变更：

```bash
git submodule update --init --remote vendor/colima
git diff --submodule
```

## 开发和测试

```bash
npm test
```

测试使用模拟命令，不会启动或修改真实的 Colima 实例。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。Colima 子模块保留其自身的许可证和版权声明。
