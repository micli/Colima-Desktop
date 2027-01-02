# 架构与设计

[English](design.md) | 简体中文

Colima Desktop 是运行在 macOS、Linux 和 Windows 本机上的 Colima 图形界面。它通过 Colima CLI 管理虚拟机。
容器资源走运行时端口：Docker 使用所选实例的 Socket，containerd 使用该配置档默认命名空间中的 `colima nerdctl`。不提供远程连接。在 Windows 上，套接字留在 WSL 中；主进程在 WSL 能转发时把它桥接到 `127.0.0.1`，否则桥接到 WSL 虚拟地址，不改变 macOS 和 Linux 使用的 Unix 套接字路径。

## 进程与数据流

```text
React 渲染进程
    │ window.desktop
    ▼
preload 类型化桥接
    │ Electron IPC
    ▼
Electron 主进程
    ├── Colima CLI ── Colima 实例及配置
    ├── dockerode ── 所选实例的 Docker Socket
    ├── Docker CLI / Buildx ── 构建记录、构建器及容器终端
    └── 网络服务 ── 组件下载、Docker Hub 和浏览器登录
```

界面调用 [预加载桥接](../src/preload/index.ts) 暴露的 `window.desktop`。
通道名集中在 [ipcChannels.ts](../src/ipcChannels.ts)。预加载桥接和主进程注册器都引用这张表，因此通道不能只在一侧改名。
[组合根](../src/main/index.ts)只负责装配进程，不实现具体功能。
[DesktopSession](../src/main/session.ts)保存当前配置档，并选择运行时端口。
[src/main/ipc](../src/main/ipc) 中的注册器按领域把桥接调用转成会话和服务调用。
[应用外壳](../src/main/shell/application.ts)负责窗口、菜单和托盘。
共享结果类型定义在 [types.ts](../src/types.ts)。
Docker 与 containerd 都实现 [ContainerRuntime](../src/main/runtime/contracts.ts)。数据卷目录共享 [VolumeRuntime](../src/main/runtime/contracts.ts)；克隆只留在 Docker 适配器上。
通常的请求返回值包含 `value` 或带本地化键和参数的 `error`；
进度、终端和日志使用事件推送，订阅者负责取消监听。

渲染进程的门面是 [useDesktop](../src/renderer/src/useDesktop.ts)。它组合偏好、实例会话和用户命令。页面依赖这个门面，而不直接依赖主进程服务。

主要代码位于：

* [src/renderer/src](../src/renderer/src)：React 页面。实例状态和命令位于 [desktop](../src/renderer/src/desktop)
* [src/main/services](../src/main/services)：Colima、Docker、containerd、设置、构建、Hub、终端和日志适配器
* [src/main/ipc](../src/main/ipc)：按领域划分的 IPC 注册器
* [src/preload](../src/preload)：受限的渲染进程接口
* [test](../test)：服务、界面逻辑和 Electron 行为测试
* [vendor/colima](../vendor/colima)：固定提交的上游子模块，不作为运行时二进制

## 实例与资源隔离

主进程保存当前实例名称及其 Docker Socket。切换实例时重新创建 Docker、数据卷和设置服务；
容器、镜像、数据卷和实例设置针对所选实例。应用重启后恢复选择 `default`。
现有容器终端和日志会话使用创建时的 Socket，不会随实例切换而迁移。

Docker 管理功能需要所选实例使用 Docker 运行时且 Socket 可用。
containerd 的容器、镜像和数据卷通过 `colima nerdctl` 访问所选实例的 `default` 命名空间，不使用 Docker Socket 或上下文。只有该 nerdctl 支持 `--size` 时才读取数据卷大小。
containerd 日志会话通过虚拟机内的 `nerdctl logs` 跟随输出。读取历史时，在应用内按纳秒过滤 nerdctl 的整秒查询结果，以保留准确的分页边界。
不再支持 Incus。已有 Incus 实例可以停止或删除，但应用不会启动它们，也不会管理其容器。
应用内切换实例不更改主机 Docker 上下文；Colima 启动实例时可能更改该上下文。
构建操作和历史记录均显式指定连接到所选实例 Docker Socket 的 Buildx 构建器。
命名 Docker 上下文的构建器使用 `--context`；`default` 和 `docker-container` 构建器直接使用所选实例的 Docker Socket。
构建器偏好按实例保存，不修改 Buildx 命令行默认值。
containerd 构建使用虚拟机内的 BuildKit 和镜像库。应用按实例保存本地构建历史，与 Buildx 历史分开。
托盘显示当前实例的状态，不能启动或停止该实例。当前实例是应用正在连接和操作的配置，不一定名为 default。标题栏关闭按钮只隐藏窗口；托盘的打开操作显示同一个窗口，而不是新建一个。退出仍会关闭窗口。

## 安全边界

窗口启用上下文隔离和沙箱，禁用渲染进程 Node.js 集成。
渲染进程通过预加载脚本调用有限的 IPC 接口，不能直接使用主进程的 Node.js API。
窗口拒绝新窗口和页面导航；打包界面的内容安全策略限制脚本、资源和网络连接。
主进程负责校验操作参数；终端、日志和 Hub 的相关 IPC 还检查发送方。
这些约束不替代对镜像、容器和挂载内容的信任判断。

Docker Hub 登录在主进程中使用 Docker 的设备码流程。应用打开 `https://login.docker.com/activate`，显示一次性确认码，再用得到的 access token 换取 Hub 和仓库可接受的访问令牌。它不启动 Docker CLI，不注册自定义协议，也不写入用户的 Docker 配置。
macOS、Linux 和 Windows 上的 Docker 与 containerd 使用同一浏览器登录。浏览器登录无法开始时，仍可使用 Docker ID 和个人访问令牌。
用于 Hub 和仓库请求的个人访问令牌用操作系统凭据存储加密保存，并在启动时恢复。它不会写入应用设置或 Docker CLI 配置。凭据存储不可用时，登录只在本次运行的内存中保留。应用内登出会删除保存的令牌，但不撤销 Docker 账户中可能创建的访问令牌。
containerd 的仓库传输通过标准输入将凭据传给虚拟机内的临时内存配置，不修改已有仓库配置。

## 配置与状态

Colima 设置服务读取所选实例的配置文件，校验修改并保留其他配置。
保存不自动重启实例；若配置在编辑期间被外部程序修改，需要重新加载。
应用语言和主题保存在本机；Colima 实例数据由 Colima 管理。

安装服务将应用管理的 Colima 和 Buildx 保存到应用用户数据目录，
不会覆盖系统 Colima 或第三方 Buildx 插件。
macOS 和 Linux 的系统依赖通过 Homebrew 安装，应用不自动安装 Homebrew，也不使用 sudo。
Windows 没有原生 Colima 发布包，因此 Windows 安装器使用 WSL。它选择 `COLIMA_WSL_DISTRO` 或默认发行版，用 apt 安装 QEMU，并且只在 Docker 运行时安装 Docker CLI 和 Buildx。Lima 和 Colima 来自官方 Linux 归档。客机命令经设置了 `WSL_UTF8=1` 的 `wsl.exe` 执行；客机缺少程序时报告为未安装，发行版冷启动则可能先超时，待其运行后重试。
组件更新需要用户手动触发。

## 开发验证

环境要求、构建和测试命令见[项目首页](../README.zh-CN.md#开发和测试)。
修改 IPC 时应同步更新共享类型、预加载桥接、主进程处理器和调用页面，
并针对行为及失败路径添加测试。更改实例相关功能时，还需验证切换实例和现有会话的行为。
