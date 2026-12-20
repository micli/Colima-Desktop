# Colima Desktop

Colima Desktop 是面向 macOS 和 Linux 的开源桌面应用，为
[Colima](https://github.com/abiosoft/colima) 提供图形界面。
应用基于 Electron、React 和 TypeScript，可以查看实例、启动默认实例以及启动或停止已有实例。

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

## 语言和单实例

界面支持简体中文（`zh-CN`）、繁体中文（`zh-TW`）和美式英语（`en-US`）。
首次启动时，应用根据系统语言选择界面语言；不支持的语言使用英语。
可以在窗口右上角切换语言，选择会保存在本机。

同一个系统用户只能运行一个 Colima Desktop 实例，即使使用不同的用户数据目录也是如此。
再次启动时，已有窗口会被恢复并置于前台；如果 macOS 上没有打开的窗口，将重新打开窗口。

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

`npm start` 会先执行 TypeScript 类型检查并构建 Electron 主进程、预加载脚本和 React 界面。
也可以分别运行以下命令：

```bash
npm run typecheck
npm run build
```

```bash
npm test
```

测试使用模拟命令，不会启动或修改真实的 Colima 实例。
在有图形桌面的环境中，可以运行以下命令测试真实 Electron 窗口、语言持久化和单实例行为：
运行前请先关闭当前用户正在运行的 Colima Desktop。

```bash
COLIMA_DESKTOP_E2E=1 npm test
```

## 许可证

本项目采用 [MIT 许可证](LICENSE)。Colima 子模块保留其自身的许可证和版权声明。
