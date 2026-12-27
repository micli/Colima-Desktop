# 架构与设计

[English](design.md) | 简体中文

Colima Desktop 是运行在本机的 Colima 图形界面。它通过 Colima CLI 管理虚拟机，
通过所选实例的 Docker Socket 管理容器资源；不提供远程连接。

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

界面调用 [预加载桥接](../src/preload/index.ts) 暴露的 `window.desktop`，
由[主进程](../src/main/index.ts)注册 IPC 处理器并调用对应服务。
共享接口和结果类型定义在 [types.ts](../src/types.ts)。
通常的请求返回值包含 `value` 或带本地化键和参数的 `error`；
进度、终端和日志使用事件推送，订阅者负责取消监听。

主要代码位于：

* [src/renderer/src](../src/renderer/src)：React 页面、状态和交互
* [src/main/services](../src/main/services)：Colima、Docker、设置、构建、Hub、终端和日志服务
* [src/preload](../src/preload)：受限的渲染进程接口
* [test](../test)：服务、界面逻辑和 Electron 行为测试
* [vendor/colima](../vendor/colima)：固定提交的上游子模块，不作为运行时二进制

## 实例与资源隔离

主进程保存当前实例名称及其 Docker Socket。切换实例时重新创建 Docker、数据卷和设置服务；
容器、镜像、数据卷和实例设置针对所选实例。应用重启后恢复选择 `default`。
现有容器终端和日志会话使用创建时的 Socket，不会随实例切换而迁移。

Docker 管理功能需要所选实例使用 Docker 运行时且 Socket 可用。
containerd 则通过 `colima nerdctl` 访问所选实例的 `default` 命名空间，不使用 Docker Socket 或上下文。
containerd 日志会话通过虚拟机内的 `nerdctl logs` 跟随输出。读取历史时，在应用内按纳秒过滤 nerdctl 的整秒查询结果，以保留准确的分页边界。
Incus 使用所选 Colima 实例的专用 Unix Socket，并显式指定 Incus `default` 项目。服务等待异步操作完成，不管理嵌套虚拟机。交互式 CLI 会话使用独立配置和显式指定的本机 remote。
应用内切换实例不更改主机 Docker 上下文；Colima 启动实例时可能更改该上下文。
构建操作和历史记录均显式指定连接到所选实例 Docker Socket 的 Buildx 构建器。
命名 Docker 上下文的构建器使用 `--context`；`default` 和 `docker-container` 构建器直接使用所选实例的 Docker Socket。
构建器偏好按实例保存，不修改 Buildx 命令行默认值。
containerd 构建使用虚拟机内的 BuildKit 和镜像库。应用按实例保存本地构建历史，与 Buildx 历史分开。
托盘状态及启停操作针对默认实例。

## 安全边界

窗口启用上下文隔离和沙箱，禁用渲染进程 Node.js 集成。
渲染进程通过预加载脚本调用有限的 IPC 接口，不能直接使用主进程的 Node.js API。
窗口拒绝新窗口和页面导航；打包界面的内容安全策略限制脚本、资源和网络连接。
主进程负责校验操作参数；终端、日志和 Hub 的相关 IPC 还检查发送方。
这些约束不替代对镜像、容器和挂载内容的信任判断。

Docker Hub 登录使用本机 Docker CLI 的浏览器授权流程，
通过临时 CLI 配置和内存凭据助手避免修改现有 Docker 登录配置。
应用内登出不撤销 Docker 账户中可能创建的访问令牌。
containerd 使用个人访问令牌登录。仓库传输通过标准输入将凭据传给虚拟机内的临时内存配置，不修改已有仓库配置。

## 配置与状态

Colima 设置服务读取所选实例的配置文件，校验修改并保留其他配置。
保存不自动重启实例；若配置在编辑期间被外部程序修改，需要重新加载。
应用语言和主题保存在本机；Colima 实例数据由 Colima 管理。

安装服务将应用管理的 Colima 和 Buildx 保存到应用用户数据目录，
不会覆盖系统 Colima 或第三方 Buildx 插件。
系统依赖通过 Homebrew 安装，应用不自动安装 Homebrew，也不使用 sudo。
组件更新需要用户手动触发。

## 开发验证

环境要求、构建和测试命令见[项目首页](../README.zh-CN.md#开发和测试)。
修改 IPC 时应同步更新共享类型、预加载桥接、主进程处理器和调用页面，
并针对行为及失败路径添加测试。更改实例相关功能时，还需验证切换实例和现有会话的行为。
