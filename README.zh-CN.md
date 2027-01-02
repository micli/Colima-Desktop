# Colima Desktop

[English](README.md) | 简体中文

## 为什么是 Colima Desktop？

近期 Docker Desktop 频繁修改商业协议。2026 年下半年的核心变化包括但不限于：

* **AI Agent 计入用户。** [2026 年 12 月 9 日的订阅服务协议](https://www.docker.com/legal/docker-subscription-service-agreement/)规定，使用 AI 功能时，User 既包括人，也包括 AI Agent。在 CI 或自动化流程里调用这些功能的代理，会计入授权用量，不是人类座位上的免费附加。沙箱和推理另有按量价目表，不随人类账号无限复用。
* **政府实体没有免费档。** 现行协议规定，任何政府实体未经付费订阅，不得使用 Docker Desktop 或访问相关服务权益，不论规模。定义涵盖政府直接或间接拥有、控制的机构，以及主要资金来自政府的单位，公立大学和国有科研院所都可能算入。是否属于政府实体，由 Docker 认定。这条排除在 2026 年 5 月的文本里已经写明，12 月的协议继续保留。
* **产品线重组，沙箱按量计费。** 2026 年 11 月，Docker 以 [Run on Trust](https://www.docker.com/blog/meet-the-new-docker-built-to-run-on-trust/) 调整品牌，[定价页](https://www.docker.com/pricing/)改为按产品线展示。Cloud Sandboxes 按 vCPU 小时计费，公开价从每小时 0.07 美元起；推理按 token 计费。含 MCP 网关的 AI Governance 按组织报价。方案卡片从 Personal / Pro / Team / Business 收成 Free、Teams 和 Custom，Business 卡片改为联系销售。对比表里 Pro 仍为按年计费每位用户每月 9 美元，Team 为 15 美元。
* **审计与自动续约仍写在协议里。** Docker 可提前至少 10 天通知后检查使用记录。用量超出已购买的授权时，包括超额的桌面使用或 AI 功能调用，可以直接就差额开票。订阅默认按 12 个月自动续约，不续须提前 30 天书面通知 renewals@docker.com。协议是重申这两条，不是把审计改成更频繁。

以上核对于 2027 年 1 月，依据是 Docker 公开文本，不是法律意见。

### 哪些客户、哪些场景要付费

Docker Desktop 只对个人使用、教育、非商业开源，以及员工少于 250 人且年收入低于 1000 万美元的企业免费。以下情形需要付费订阅：

* 较大组织中的职业使用：员工达到或超过 250 人，或年收入达到或超过 1000 万美元。
* 任何政府实体。定义覆盖政府拥有、控制、依法设立，或主要由政府出资的机构，是否属于政府实体，由 Docker 认定。美国公共部门用户，包括公立教育机构，不能使用免费档。
* 为雇主、客户、大学或实验室工作，有偿无偿都不例外。个人登录不算豁免。把个人账号拼起来做机构用途，也不算。
* 每一个获准使用付费功能的人，不只是当天打开应用的那个人。Teams 目前从每位用户每月 15 美元起。经销售、市场或经销商新购的年度 Team 或 Business，最少 25 个座位。
* 使用 Docker AI 功能的 AI Agent。它算一个 User。

Docker 还可以提前 10 天检查使用记录，并就差额开票。

### 本项目

![Colima Desktop 的容器页：在图形界面里查看和操作本机容器，不经过 Docker Desktop](docs/images/user-manual/05-containers.png)

Colima Desktop 是一款基于 MIT 协议的桌面应用。后端是 MIT 协议的 [Colima](https://github.com/abiosoft/colima)，以及 Apache 2.0 的 Docker CLI 和 containerd。它用图形界面管理镜像和容器，数据卷、构建和终端也在继续补齐。

同时，Colima Desktop 避开了 Docker Desktop 商业许可协议对企业用户的限制。企业要为 Docker Desktop 付费，是因为那份协议管的是 Docker Desktop 这个产品，以及 Docker 的订阅服务，不是因为电脑上跑了容器。原因是：本应用不安装、不启动、也不调用 Docker Desktop。界面上的操作交给 Colima。Colima 用 Lima 启动一台 Linux 虚拟机，在虚拟机里运行 dockerd 或 containerd。选 Docker 时，客机里的 `/var/run/docker.sock` 被转发到本机，例如 `~/.colima/default/docker.sock`；选 containerd 时，通过 `colima nerdctl` 连接客机里的 containerd。主机上的 `docker` 命令只是这个套接字的客户端，所以原来的 Compose 文件和 Dockerfile 还能用。

Docker 自己的文档把开源的 Docker Engine 和 Docker Desktop 分成了两套许可。座位费、政府实体必须付费、AI Agent 计入用户、沙箱和推理按量计费，都挂在 Docker Desktop 和 Docker 的托管服务上。打开 Colima 转发出来的本地套接字，不会让这些条款生效。

这不是从 Docker Desktop 的安装包里拆出引擎继续用。那样做仍然受 Desktop 的条款约束。已经签下的 Docker 订单也不会因此取消。Docker Hub 的拉取限制、Build Cloud、Scout 和 Cloud Sandboxes 仍然按 Docker 的规则计费。

Colima Desktop 与 Docker 没有附属、认可或赞助关系。Docker、Docker Desktop 和 Docker Hub 是 Docker, Inc. 的商标。

> [!IMPORTANT]
> 本项目代码使用 GitHub Copilot 编写。

## 功能概览

* 管理多个本地 Colima 实例及其资源设置
* 查看和管理 Docker 容器、镜像与数据卷
* 浏览 Docker Hub 仓库并拉取镜像
* 查看构建记录、容器日志和资源用量
* 在应用内打开本机终端和容器终端
* 使用系统托盘、浅色与深色主题，以及五种界面语言

## 文档

* [用户手册](docs/user-manual.zh-CN.md)
* [使用指南](docs/usage.zh-CN.md)
* [架构与设计](docs/design.zh-CN.md)
* [构建和打包指南](docs/packaging.zh-CN.md)

## 快速开始

需要 macOS、Linux 或 Windows，以及 Node.js 22.12 或更高版本。从源码运行：

```bash
git clone --recurse-submodules https://github.com/micli/Colima-Desktop.git
cd Colima-Desktop
npm ci
npm start
```

通过侧边栏安装缺失的组件，然后创建并启动实例。
首次启动可能需要下载虚拟机镜像。

## 安装和运行要求

<details>
<summary>组件安装与平台要求</summary>

需要 Node.js 22.12 或更高版本。
侧边栏显示 Colima 和 Buildx 的安装状态和版本；任一组件缺失时提供安装按钮。
两者均已安装时，可以在设置的更新页面安装最新版。
安装功能支持 macOS 和 Linux 的 x86-64、ARM64，以及 Windows 的 x64。

在 macOS 和 Linux 上，应用会检查 Lima 和 Docker CLI，并在默认实例需要 QEMU 时检查 QEMU。
缺失的依赖通过 [Homebrew](https://brew.sh/) 安装。
macOS 13 及以上版本使用原生虚拟化时不需要安装 QEMU；旧版 macOS、
使用 QEMU 的实例或跨架构虚拟机仍需要 QEMU。
如果缺少依赖且未安装 Homebrew，请先安装 Homebrew，或自行安装缺失的依赖后重试。
Homebrew 安装可能需要网络、开发工具和相应权限；应用不会自动安装 Homebrew 或使用 sudo。
在 Windows 上，Colima 运行在 WSL 中。应用在所选发行版内安装 Linux 版 Lima 和 Colima，并用 apt 安装 QEMU 和 Docker CLI。设置 `COLIMA_WSL_DISTRO` 可选择发行版，否则使用 WSL 的默认发行版。客机里的 Docker 套接字会桥接到 Windows 进程。

应用从官方 GitHub 发布页下载并校验最新的稳定版 Colima，保存到应用用户数据目录的 `bin/colima`，
不会覆盖系统安装或修改系统 `PATH`。可以在设置的更新页面更新该版本。

如果 Docker CLI 已能使用非本应用管理的 Buildx，应用保留现有插件，不强制更新它。
否则应用下载并校验最新版 Buildx，保存到应用用户数据目录，并在 Docker 配置目录的
`cli-plugins/docker-buildx` 创建链接。默认配置目录为 `~/.docker`，也支持 `DOCKER_CONFIG`。
可以在设置的更新页面更新本应用管理的 Buildx。
应用不会覆盖已有的第三方插件；如果它无法运行，请自行修复后重试。
应用使用 Docker CLI 验证插件，卸载应用数据可能导致应用创建的插件链接失效。
这些手动下载的组件不会自动更新，需要在设置中手动更新。

安装不会自动创建、启动或更改虚拟机。Linux 宿主机还需要可用的虚拟化环境；
KVM 加速可能需要启用硬件虚拟化并授予当前用户 `/dev/kvm` 的访问权限。
有关各平台的安装方式，请参阅 [Colima 安装文档](https://colima.run/docs/installation/)。

</details>

## 功能详解

### 实例和生命周期

<details>
<summary>实例管理、操作进度与托盘行为</summary>

应用首次启动时，如果 Colima 尚未创建实例，请先创建实例。
创建实例时，可以选择 Docker 或 containerd。实例删除前不可更改运行时。不再支持 Incus。
每个实例都是独立的虚拟机，拥有自己的配置和容器数据。
创建时使用 Colima 默认配置；如果先前保留了同名数据，Colima 可能重新使用这些数据。
首次启动可能需要下载虚拟机镜像，并花费较长时间。停止实例不会删除其数据。

删除前必须先停止实例，异常实例也可以删除；确认删除会永久删除该实例的虚拟机、配置及容器、镜像和数据卷。
主机挂载目录中的文件不属于删除范围。删除前请备份重要数据。

通过实例列表切换当前实例；应用重新启动时恢复选择 `default`。
实例页面的“开始使用”区域提供多实例、资源配置、运行时和常见问题的 Colima 官方文档链接，
点击后会在浏览器中打开。
应用内切换不会更改主机的 Docker 上下文，但 Colima 启动实例时可能改变该上下文。
容器、镜像、构建和实例设置使用当前本机实例。containerd 使用 `default` 命名空间，数据卷管理仅支持 Docker。
运行时差异参见[实例使用说明](docs/usage.zh-CN.md#管理实例)。
本应用目前不支持远程连接。构建及其历史记录均使用连接到所选 Colima 实例的构建器。

创建、删除、启动或停止实例，安装 Colima，创建容器及运行本地镜像期间，窗口会显示等待状态并暂时禁用其他控件。
只读进度日志会随新消息自动滚动到最新一行；Docker 提供字节数时，窗口还会显示当前镜像层的下载进度。
无法确定整体进度时不会显示整体百分比。操作结束后，界面会刷新并恢复交互。

系统托盘显示当前实例状态，并可打开窗口、设置、关于或退出应用。当前实例是应用正在使用的配置，不一定名为 default。实例的启动和停止在实例页面操作。
从侧栏、应用菜单或系统托盘可打开“关于 Colima Desktop”窗口。窗口分为基本信息（含 GitHub 链接）、第三方库和隐私声明三个标签页。
状态约每 30 秒更新一次。标题栏关闭按钮只隐藏窗口；托盘中的“打开 Colima Desktop”会显示同一个窗口。退出应用不会停止 Colima 实例。
Linux 桌面环境需要支持系统托盘。

</details>

### 容器

<details>
<summary>容器管理、创建与资源用量</summary>

所选实例使用 Docker 运行时时，应用通过该实例配置目录中的 `docker.sock` 显示容器。
如果实例使用其他运行时，或 Docker Socket 不可用，容器管理不可用。
容器页面支持搜索、仅显示运行中的容器、列选择、Compose 项目分组和资源用量图表。
列选择菜单在点击外部、焦点移出或按下 Escape 时关闭。
拖动容器表头的列边缘可以调整列宽，也可以聚焦列边缘后使用左右方向键。
列宽在当前应用会话中保留。操作列使用带提示的图标，并在窄窗口中固定于表格右侧。
容器较多时可以在表格内上下滚动，表头保持可见；更多操作菜单支持键盘操作和深色模式。

镜像列显示名称和标签；如果容器只记录镜像 ID，会显示该镜像的一个可用标签，
`+N` 和悬停提示表示还有其他标签。无法确定原始标签时不会猜测；没有可用名称或标签的镜像显示为“无标签”。
选择容器的镜像名称可以查看镜像详情。
点击容器名称可以查看镜像、网络和端口、挂载、环境变量及启动命令；这些配置不可在原容器中修改。
环境变量的值默认隐藏，按需显示。CPU 权重和内存限制可通过 Docker 原地更新，保存后会询问是否重启；
资源更新会立即生效，重启已停止的容器会将其启动。修改内存可能同时改变内存与交换空间的总限制。
应用会核对实际资源设置，Docker 返回警告或未应用的设置时会显示提示。Compose 或 Kubernetes 可能覆盖手动更改。

点击“创建容器”可以选择本地镜像，或搜索 Docker Hub 公开镜像后指定标签并拉取。
搜索由 Docker Engine 执行，最多显示 25 条结果；搜索词会发送至 Docker Hub。
选择公开镜像后，标签下拉框会将 `latest` 置顶，其余标签按 Docker Hub 的更新时间倒序排列。
标签按页加载，可以继续加载较旧标签；如果镜像没有 `latest`，该选项不可用。
公开镜像拉取不使用账户登录，可能受到网络连接和 Docker Hub 速率限制的影响。

创建时可以设置容器名称、TCP/UDP 端口映射、环境变量、命名卷或主机路径挂载，
以及覆盖镜像的默认命令；也可以选择只创建而不启动。命令按行分割参数，不经过 shell 解析。
创建界面按镜像、网络与端口、挂载、环境变量和高级设置分为标签页。
最后一页以只读代码块显示随设置变化的 Docker 命令，可以复制；命令使用当前实例的 Docker Socket。
命令包含环境变量，请谨慎复制或分享。运行命令需要安装本机 Docker CLI。

端口映射和环境变量通过各自的列表新增、编辑或删除，保存时会检查格式和重复项。
端口映射默认绑定 `127.0.0.1`，主机端口留空时由 Docker 分配；
绑定 `0.0.0.0` 会向所有网络接口开放端口。
新增挂载默认使用主机路径，也可以选择命名卷。
不存在的命名卷会由 Docker 创建，主机路径由 Colima 虚拟机解析，必须已映射到虚拟机中。

仅运行信任的镜像；容器内的程序可以访问其网络、环境变量和挂载的数据。
环境变量会保存在 Docker 的容器配置中，不适合存储敏感信息。

如果容器已创建但启动失败，界面会显示容器 ID，用户可以在容器列表中检查或删除它。
可以启动、停止、重启、暂停、恢复和删除单个容器，也可以对 Compose 项目中当前显示的适用容器执行操作。
删除前需要确认，运行中的容器会被强制停止。

命名空间筛选读取容器的 `io.kubernetes.pod.namespace` 标签，默认显示全部容器。
没有该标签的 Docker 容器归入“无 Kubernetes 命名空间”。此筛选不列出其他运行时的
containerd 命名空间，也不会查询 Docker Socket 以外的 Kubernetes 集群。
CPU 和内存用量来自 Docker 统计数据，图表只显示应用运行期间采集的样本。
暂停的容器不采集内存用量，存在暂停容器时总内存用量显示为不可用。

</details>

### 镜像和 Docker Hub

<details>
<summary>本地镜像与 Docker Hub 登录</summary>

镜像页面显示当前实例的本地 Docker 镜像，可以按名称、标签或 ID 搜索，筛选、选择显示列、查看详情，
以及使用镜像的默认命令创建并启动容器。
点击“拉取镜像”可以搜索 Docker Hub 公开镜像，或手动输入镜像名和标签，将其拉取到当前实例而不创建容器。
公开镜像拉取不使用 Docker Hub 账户凭据；私有仓库请使用“我的 Hub”。
镜像详情包含 Docker 提供的构建历史，但该历史可能不完整，并非原始 Dockerfile。
在本地镜像行点击“打标签”可添加新标签并保留原标签。点击“推送镜像”并确认目标后，只上传该行的标签。
可以删除单个镜像标签；
删除前需要确认，Docker 可能拒绝删除仍被容器使用的镜像。没有标签的镜像按镜像 ID 删除。
状态标记包含运行中和已停止的容器。镜像大小按不同镜像 ID 汇总，共享层可能被重复计算，
不代表实际磁盘占用。

点击右上角账户按钮登录。应用会打开 Docker 的设备确认页面并显示一次性确认码。macOS、Linux 和 Windows 上的 Docker 与 containerd 都使用同一流程，不依赖 Docker CLI。若浏览器登录无法开始，可以改用 Docker ID 和个人访问令牌。
应用会打开浏览器，并在授权完成后返回应用。
登录不会修改本机 Docker CLI 配置。containerd 拉取仍使用临时的虚拟机仓库凭据，不修改已有仓库配置。
登录信息加密保存在系统凭据存储中，下次启动时自动恢复。应用内退出登录会删除这份本地副本。
Docker 可能为浏览器登录自动创建访问令牌。应用内退出登录不会撤销该令牌，
可以在 Docker 账户的个人访问令牌页面管理或删除。

“我的 Hub”展示该 Docker ID 命名空间下的公开仓库及有权访问的私有仓库，支持搜索和分页浏览仓库、标签。
选择标签可以将镜像拉取到当前实例；该操作会使用登录凭据。
“我的 Hub”不列出组织命名空间，也不删除远程镜像。推送请使用“本地镜像”中对应行的按钮。

</details>

### 数据卷

<details>
<summary>数据卷管理与克隆</summary>

数据卷页面支持搜索、筛选、排序、列选择，以及删除单个或批量选中的数据卷。
页面单独展示运行中和已停止容器的主机路径挂载，包括来源、容器、目标路径和读写方式。
主机路径挂载不是 Docker 数据卷，只能在此页面查看，不提供克隆或删除操作。
删除数据卷会永久删除其中的数据，Docker 不允许删除被容器引用的数据卷。
状态标记包含运行中和已停止的容器；大小由 Docker 的磁盘用量统计提供，
无法获取大小时显示为不可用。

克隆数据卷会使用本地 `busybox:latest` 镜像创建临时容器，
通过 Docker 归档接口将数据复制到新的本地卷，应用不会自动下载镜像或停止容器。
克隆前必须停止使用源卷的运行中容器，并在复制期间保持停止；驱动选项和标签不会复制。
Docker 必须提供源卷的创建时间，以便在复制时检测卷是否被替换。
如果复制失败，新建的目标卷可能保留不完整数据，需检查后再使用或删除。
归档复制不能替代数据库等应用的一致性备份。如需手动准备辅助镜像，可以运行：

```bash
docker --host "unix://$HOME/.colima/default/docker.sock" image pull busybox:latest
```

</details>

## 终端

<details>
<summary>本机 Shell、容器 Shell 与日志</summary>

点击窗口右下角的“终端”可打开底部面板。首次打开时会在主目录启动本机登录 Shell，
不需要先启动 Colima，也不会切换本机 Docker 上下文。使用 `+` 新建本机会话，
可在右侧切换或关闭单个会话。折叠面板不会结束会话；关闭会话或窗口会断开终端。
面板提供输出搜索、复制选中文本和清除滚动记录。

在“容器”页面，使用运行中容器的更多操作菜单，选择“在终端中打开 Shell”。
Docker 通过所选实例的 Docker Socket 执行容器内的 `/bin/sh`；containerd 使用 Colima 内置的 nerdctl 命令。
已打开的容器终端会保留原实例，并在标签中显示实例名称；切换实例不会转移现有终端。
暂停或停止的容器不能打开 Shell；镜像没有 `/bin/sh` 时会显示失败，不会注入调试工具。

对于 Docker 和 containerd 容器，可在更多操作菜单中选择“查看日志”，查看标准输出和标准错误。
日志窗口先显示最近 1000 条并跟随实时输出；可以继续加载更早的日志，再返回实时视图。
已停止的容器也可以查看保留的日志。日志历史取决于 Docker 日志驱动和轮转配置，
某些驱动不支持读取日志；容器重新启动或连接中断后需要重新连接。
实时显示内容和单次历史读取受到内存限制；单条日志过大或同一时间戳的记录过多时会显示错误。
加载历史时需要扫描当前保留的较早日志，日志量大时可能需要较长时间。
日志窗口显示的是程序输出，不是可输入命令的交互式 Shell。

</details>

## 项目结构

以下结构不包含依赖、构建产物和 Colima 子模块内部文件：

<details>
<summary>展开目录结构</summary>

```text
.
├── .gitignore
├── .gitmodules
├── LICENSE
├── README.md
├── README.zh-CN.md
├── docs
│   ├── design.md
│   ├── design.zh-CN.md
│   ├── packaging.md
│   ├── packaging.zh-CN.md
│   ├── usage.md
│   └── usage.zh-CN.md
├── electron.vite.config.ts
├── package.json
├── package-lock.json
├── tsconfig.json
├── tsconfig.main.json
├── tsconfig.test.json
├── src
│   ├── assets
│   │   ├── icon-macos.icns
│   │   ├── icon-macos.png
│   │   ├── icon-windows.ico
│   │   └── icon.png
│   ├── containerCreation.ts
│   ├── containerLogs.ts
│   ├── errors.ts
│   ├── hubTags.ts
│   ├── i18n.ts
│   ├── menu.ts
│   ├── single-instance.ts
│   ├── styles.css
│   ├── types.ts
│   ├── main
│   │   ├── index.ts
│   │   └── services
│   │       ├── colimaInstaller.ts
│   │       ├── colimaService.ts
│   │       ├── containerLogService.ts
│   │       ├── dockerService.ts
│   │       ├── hubLoginService.ts
│   │       ├── hubService.ts
│   │       ├── settingsService.ts
│   │       ├── terminalService.ts
│   │       └── volumeService.ts
│   ├── preload
│   │   └── index.ts
│   └── renderer
│       ├── index.html
│       └── src
│           ├── AboutDialog.tsx
│           ├── App.tsx
│           ├── Containers.tsx
│           ├── ContainerLogs.tsx
│           ├── ContainerEntryEditor.tsx
│           ├── ContainerProperties.tsx
│           ├── CreateContainer.tsx
│           ├── HubAccount.tsx
│           ├── Images.tsx
│           ├── MyHub.tsx
│           ├── Settings.tsx
│           ├── TerminalPanel.tsx
│           ├── Volumes.tsx
│           ├── assets.d.ts
│           ├── containerUtils.ts
│           ├── format.ts
│           ├── global.d.ts
│           ├── icons.tsx
│           ├── imageUtils.ts
│           ├── main.tsx
│           ├── uiUtils.ts
│           ├── useDesktop.ts
│           └── volumeUtils.ts
├── test
│   ├── colima.test.ts
│   ├── container.test.ts
│   ├── containerCreation.test.ts
│   ├── docker.test.ts
│   ├── electron-launch.test.ts
│   ├── electron.test.ts
│   ├── hubLogin.test.ts
│   ├── hubTags.test.ts
│   ├── i18n.test.ts
│   ├── image.test.ts
│   ├── settings.test.ts
│   ├── single-instance.test.ts
│   ├── volume.test.ts
│   └── fixtures
│       ├── branded-launch-observer.cjs
│       ├── colima
│       ├── dock-icon-observer.cjs
│       ├── docker-login.cjs
│       ├── hub-tags-entry.cjs
│       └── terminal-entry.cjs
├── scripts
│   ├── launch-electron.cjs
│   ├── package-all.cjs
│   └── package-app.cjs
└── vendor
    └── colima
```

</details>

进程边界和服务职责见[架构与设计](docs/design.zh-CN.md)。

Colima 命令、Docker API 和终端进程在主进程的服务中运行。
预加载脚本通过类型化的 IPC 接口暴露所需操作；渲染进程启用上下文隔离和沙箱，不启用 Node.js 集成。
界面使用 Tailwind CSS 和 Lucide 图标，并跟随系统的浅色或深色外观。
macOS 应用壳和应用包使用 `src/assets/icon-macos.icns`，直接运行 Electron 时使用
`src/assets/icon-macos.png`；修改 macOS 图标时需要同步更新这两个文件。
Linux 窗口及其关于面板和界面品牌标识使用 `src/assets/icon.png`，
Windows 应用程序图标使用 `src/assets/icon-windows.ico`。

## 语言和单实例

<details>
<summary>外观、实例设置与单实例行为</summary>

界面支持简体中文（`zh-CN`）、繁体中文（`zh-TW`）、美式英语（`en-US`）、
法语（`fr-FR`）和西班牙语（`es-ES`）。
首次启动时，应用根据系统语言选择界面语言；不支持的语言使用英语。
通过窗口右上角的设置按钮，可以切换语言和浅色、深色或跟随系统的外观。
选择会立即生效并保存在本机。已打包的 macOS 应用还可以设置登录时启动。
常规设置还可以选择退出应用时停止所有运行中的 Colima 实例，此选项默认关闭。
关闭窗口不等于退出应用。如果操作尚未完成或实例停止失败，应用会保持运行并显示错误。

设置页面提供所选 Colima 实例的 CPU、内存、磁盘、文件挂载、DNS、
Docker daemon 配置和 Kubernetes 设置。需要先启动一次实例以生成配置文件。
Docker 引擎和 Kubernetes 设置仅在所选运行时支持时显示。
修改会写入所选实例的 Colima 配置，并保留其他配置；保存不会自动停止或启动实例。
停止并重新启动该实例后，修改才会生效。磁盘只能扩容，不能缩小。

Docker daemon 配置使用 JSON 对象；应用时会替换整个 Docker 配置，请保留需要的原有字段。
界面中的日志轮转示例仅供参考，不会自动应用。日志默认设置只影响修改后新建且未单独指定日志配置的容器。
应用只检查 JSON 格式，错误的配置项仍可能导致 Docker 无法启动。
设置页面提供 [Docker daemon 配置文档](https://docs.docker.com/reference/cli/dockerd/#daemon-configuration-file)的入口，可查看全部可用选项。
在 Docker 引擎设置中，点击添加并在弹窗中逐个输入 HTTP 或 HTTPS 格式的 Docker Hub 镜像站地址；选中列表中的地址后，可以删除或调整顺序，再应用修改。
该列表为所选实例配置 `registry-mirrors`；如果同时修改 JSON 编辑器中的该字段，以列表为准。
未配置镜像站的 Docker 实例会自动使用 `https://docker.xuanyuan.me`、`https://docker.1ms.run` 和 `https://docker.m.daocloud.io`。
已有镜像站配置及明确的空列表会被保留；清空列表并应用即可禁用默认镜像站。
新建实例会保留 Colima 模板中的镜像站设置和非 Docker 运行时；旧版 Colima 会在首次创建后自动停止并重新启动，以应用默认镜像站。
这些镜像站由第三方运营，可能获知请求者的 IP 地址和镜像名称，请只使用信任的服务。
停止并重新启动实例后生效。镜像站的选择和回退由 Docker 处理，不替代 Docker Hub 的搜索或登录。
创建容器时，可以选择手动输入已知的 Docker Hub 镜像名和标签，无需搜索或加载标签列表即可拉取。

文件挂载使用 JSON 数组：`null` 表示不挂载，空数组表示可写挂载用户主目录。
如果配置文件在编辑期间被其他程序修改，需要重新加载后再应用。

构建器页面可为当前实例选择已有的兼容构建器，不影响 Docker Buildx 的命令行默认值。
支持模型功能的 Colima 在 Apple Silicon 上使用 Docker 运行时和 krunkit 虚拟机时，
可以选择 `colima model` 的运行器；不满足条件时不显示此设置。
此设置不会安装运行器或开启主机 TCP 服务。

代理设置需直接通过 Colima 配置管理。

同一个系统用户只能运行一个 Colima Desktop 实例，即使使用不同的用户数据目录也是如此。
再次启动时，已有窗口会被恢复并置于前台；如果 macOS 上没有打开的窗口，将重新打开窗口。

</details>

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
开发模式支持热更新。也可以分别运行以下命令：

```bash
npm run dev
npm run typecheck
npm run build
```

macOS 上，`npm start` 和 `npm run dev` 会使用带原生图标的专用 Electron 应用壳，
避免启动和退出时显示默认图标。首次启动会在 `.cache/electron-runtime` 中创建缓存，
不会修改原始 Electron 安装。关闭应用后可以删除该缓存；下次启动时会重新生成。

### 构建和打包

在目标操作系统上安装 Node.js 22.12 或更高版本并运行 `npm ci`，然后执行：

```bash
npm run package
```

也可以分别使用 `npm run package:macos`、`npm run package:linux` 或
`npm run package:windows`。每个命令必须在对应系统上运行，构建目标为当前 Node.js 的架构。
应用生成在 `release/` 下的新目录中，不会覆盖之前的构建。

总命令通过 GitHub Actions 构建并下载 macOS、Linux 的 arm64 和 x64 产物，以及 Windows x64 产物：

```bash
npm run package:all
```

已发布的 macOS 构建使用 Developer ID 签名并完成公证。未配置签名凭据的构建使用临时签名且未经公证。GitHub Actions 上的 Windows 构建未签名，并包含 Visual Studio VC++ 运行库 DLL。
Windows 在 Ubuntu WSL 2 发行版中安装 Colima，并把 Docker 套接字桥接到本机回环。首次检测前先启动该发行版；apt、KVM 和首次启动要求见使用指南。macOS 和 Linux 仍直接使用 Unix 套接字。
执行 `npm run package:windows:ci` 可只在 GitHub Actions 上构建 Windows 应用。
签名、公证、GitHub Actions 配置和 Linux 桌面入口说明见[构建和打包指南](docs/packaging.zh-CN.md)。

运行测试：

```bash
npm test
```

测试使用模拟命令和 Docker Socket，不会启动或修改真实的 Colima 实例。
在有图形桌面的环境中，可以运行以下命令测试真实 Electron 窗口、终端会话、语言持久化和单实例行为。
运行前请先关闭当前用户正在运行的 Colima Desktop。

```bash
COLIMA_DESKTOP_E2E=1 npm test
```

## 许可证

本项目采用 [MIT 许可证](LICENSE)。Colima 子模块保留其自身的许可证和版权声明。
