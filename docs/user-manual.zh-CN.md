# Colima Desktop 用户手册

[English](user-manual.md) | 简体中文

本手册以 macOS 上的英文（美国）界面为准。截图来自 macOS 上的 Colima Desktop 1.4.0，所选实例为正在运行的 Docker 实例 `default`。演示镜像为 `nginx`、`busybox`、`postgres` 和 `python`。下文的按钮名称与该英文界面一致。

同一套功能也可使用简体中文、繁體中文、Français 和 Español。在 **Settings > General**（设置 > 常规）中切换语言。浅色、深色和跟随系统的外观也在这一页。

Colima Desktop 是 [Colima](https://colima.run/) 的图形界面，不是 Colima 官方产品。每个 Colima 实例都是一台独立虚拟机，有自己的运行时和容器数据。容器、镜像、存储和构建都只作用于标题栏 **Current instance**（当前实例）所显示的实例。

## 安装和打开

Colima Desktop 可在 macOS、Linux 和 Windows 上运行。在 macOS 和 Linux 上，缺少的 Lima、Docker CLI，以及必要时缺少的 QEMU，会通过 Homebrew 安装。应用不会安装 Homebrew，也不使用 sudo。macOS 13 及以上的原生架构 VZ 虚拟机不需要 QEMU；QEMU 虚拟机和跨架构客户机仍需要它。

在 Windows 上，Colima 运行在 WSL 中。命令使用默认发行版；若设置了 `COLIMA_WSL_DISTRO`，则使用该变量指定的发行版。客户机中的 Docker 套接字会桥接到 Windows 进程。

安装 Colima 或 Buildx 不会创建或启动虚拟机。实例第一次启动时可能会下载虚拟机镜像。平台要求见 [Colima 安装文档](https://colima.run/docs/installation/)。

从“应用程序”文件夹或 Dock 打开应用。标题栏的关闭按钮只隐藏窗口，不退出应用，也不停止 Colima。可从 Dock 或托盘中的 **Open Colima Desktop** 再次显示窗口。

侧边栏列出组件版本。Docker 实例显示 Colima 和 Buildx。正在运行的 containerd 实例显示 Colima 和 containerd 服务端版本。缺少列出的组件时，使用侧边栏中的安装按钮，或打开 **Settings > Software updates**（软件更新）并选择 **Install latest Colima**。应用管理的 Colima 二进制文件保存在应用数据目录中，不会替换系统已安装的 Colima，也不会修改 `PATH`。

## 工作区

标题栏显示所选实例的名称、运行时和状态。齿轮按钮打开设置。人物按钮打开 Docker Hub 账户对话框。未登录时它是通用用户图标；登录后显示账号首字母和已登录标记。

侧边栏有五个页面：

| 页面 | 管理内容 |
| --- | --- |
| **Colima instances**（Colima 实例） | 创建、启动、停止、选用和删除本地虚拟机 |
| **Containers**（容器） | 所选实例中正在运行和已停止的容器 |
| **Images**（镜像） | 本地镜像、Docker Hub 搜索和 My Hub |
| **Volumes**（存储） | 命名卷和主机路径挂载 |
| **Builds**（构建） | Dockerfile 构建和构建历史 |

右下角的 **Terminal**（终端）可打开本机 Shell，或进入正在运行的容器。本机 Shell 不要求 Colima 正在运行。

![Colima 实例页面，default 实例正在运行](images/user-manual/01-instances.png)

定时刷新会就地更新实例、容器、镜像、存储和构建历史。新数据到达前，当前列表保持显示。刷新失败时保留上次成功的列表。

## Colima 实例

每一行是一个本地 Colima 配置（profile）。表格上方的概览显示当前实例、正在运行的实例数量，以及运行中实例占用的 CPU、内存和磁盘。

### 创建实例

1. 在 **Colima instances** 中选择 **Create instance**（创建实例）。
2. 输入名称。最多 52 个小写字母、数字和连字符，且必须以字母或数字开头和结尾。名称 `colima` 和前缀 `colima-` 为保留名称。
3. 选择运行时。默认是 **docker**，另一个受支持的运行时是 **containerd**。不支持 Incus。运行时之后不能更改；要换运行时，必须删除实例后重建。
4. 设置 **CPU count**（CPU 数量）、**Memory (GiB)**（内存）和 **Disk (GiB)**（磁盘）。这些值在创建时保存。磁盘以后只能扩大。
5. 选择 **Create and start**（创建并启动）。

![创建实例对话框，已选择 Docker 运行时](images/user-manual/03-create-instance-docker.png)

![同一对话框，已选择 containerd](images/user-manual/04-create-instance-containerd.png)

创建时如果缺少 Colima，应用会先安装它，并检查 Lima 和 QEMU 是否满足要求。Docker 需要 Docker CLI。containerd 使用 `colima nerdctl`，不需要 Docker CLI 或 Buildx。第一次启动可能要花几分钟下载虚拟机镜像。操作完成前会显示进度。成功提示会自动消失，错误提示会保留。

同名实例可能复用以前保留的数据。在应用中创建实例本身不会改变主机的 Docker 上下文，但 Colima 在启动实例时可能会改变它。

### 选用、启动和停止

在某一行选择 **Use**（使用），该实例就成为当前实例。当前行显示 **Current**，而不再显示 Use。此后容器、镜像、存储、构建和实例设置都针对这个实例。已经打开的容器终端和日志会话仍连着打开它们时的实例，切换实例不会把这些会话迁走。

在行内选择 **Start**（启动）或 **Stop**（停止）。停止不会删除容器、镜像或存储。启动和停止只能在这个页面进行，托盘不能执行这两项操作。

应用重新启动后，选择会回到 `default`。

### 删除实例

先停止实例。实例仍在运行时，删除按钮保持禁用。删除会永久移除虚拟机、配置，以及其中的容器、镜像和存储。主机挂载目录中的文件不会被删除。确认前请先备份需要保留的数据。

已有的 Incus 实例可以停止或删除。应用不会启动它们，也不会管理其中的容器。

页面底部链到 Colima 官方文档，分别说明实例管理、资源与配置、运行时与数据，以及常见问题与排障。这些链接在浏览器中打开。

## 镜像

打开 **Images**。页面有两个标签：**Local**（本地）和 **My Hub**。存储用量会把共享层重复计算，因此只是参考值，不是去重后的磁盘占用。可以按名称、标签或 ID 搜索。筛选器可以把列表限制为被容器引用的镜像，或未被引用的镜像。

![本地镜像，包括 nginx、python、postgres、busybox 和一次构建得到的镜像](images/user-manual/14-images.png)

绿点表示至少有一个容器引用该镜像。行内操作从左到右依次是 **Run**（运行）、**Image details**（镜像详情）、**Tag image**（打标签）、**Push image**（推送）和 **Delete**（删除）。仍被容器使用的镜像，Docker 可能拒绝删除。

### 拉取公开镜像

**Pull image** 把一个公开的 Docker Hub 镜像下载到所选实例，不会创建容器。私有镜像使用 **My Hub**。

1. 选择 **Pull image**。
2. 搜索 Docker Hub，例如 `nginx`；也可以勾选 **Enter a Docker Hub image manually**（手动输入 Docker Hub 镜像），直接填写仓库和标签，例如 `nginx` 和 `1.27-alpine`。
3. 选择一条结果。官方镜像会标为 **Official image**。
4. 选择标签。存在 `latest` 时它排在最前，其余标签按更新时间从新到旧排列。更早的标签可以继续加载。
5. 选择 **Pull image**。

![搜索公开 nginx 镜像的结果](images/user-manual/15-pull-image.png)

搜索词会发送到 Docker Hub，最多显示 25 条结果。拉取使用所选实例配置的镜像站。搜索和登录仍会连接 Docker Hub。只运行信任的镜像。

### 查看镜像属性

**Image details** 显示镜像 ID、标签、创建时间、大小、平台和构建历史。历史按从新到旧排列。Docker 的历史记录可能不完整，也不是原始 Dockerfile。过长的命令会按对话框宽度折行。

![nginx:1.27-alpine 的镜像详情](images/user-manual/16-image-details.png)

### 为镜像打标签

**Tag image** 增加一个名称，不删除已有标签。如果本地已有同名标签指向另一镜像，应用不会覆盖它。省略标签时，Docker 使用 `latest`。

例如 `demo/nginx:manual` 或 `registry.example.com/team/app:v2`。

![为 nginx:1.27-alpine 打标签](images/user-manual/17-tag-image.png)

### 推送镜像

**Push image** 上传一个标签。输入目标，例如 `demo/nginx:manual` 或 `team/app:latest`。如果所选镜像还没有这个标签，应用会先加上它，然后只推送这个标签。原有本地标签保留。没有标签的镜像也可以在填写目标后推送。推送可能更新目标仓库中已经存在的同名标签。

![已填写推送目标的对话框](images/user-manual/18-push-image.png)

推送到 Docker Hub 时，如果应用内已登录账号，则使用该账号。其他仓库使用本机 Docker CLI 的凭据。私有仓库如尚未登录，先运行 `docker login registry.example.com`。containerd 的推送使用所选实例的 nerdctl 凭据。

### 从镜像创建容器

**Run** 打开与 **Create container** 相同的对话框，并按镜像 ID 锁定所选本地镜像。设置端口、环境变量、挂载和可选命令后启动容器。取消 **Start container after creation**（创建后启动）则只创建、不启动。创建失败时，对话框保留已填内容，便于修改后重试。

### My Hub

**My Hub** 列出已登录 Docker ID 命名空间中的仓库，包括可以访问的私有仓库。未登录时，这个标签要求先登录。

![登录前的 My Hub](images/user-manual/19-my-hub.png)

登录后可以搜索仓库，打开 **View tags**（查看标签），再选择 **Pull**（拉取）。拉取要求所选实例正在运行。不需要账号的公开镜像，仍可在不登录的情况下用 **Pull image** 拉取。

## 容器

打开 **Containers**。页面列出所选实例中正在运行和已停止的容器，并显示资源合计。**Show charts**（显示图表）展开 CPU 和内存图表。搜索匹配容器名称、镜像和 Compose 项目。**Only show running containers**（只显示运行中的容器）隐藏其余容器。**Choose columns**（选择列）可显示或隐藏 ID、CPU、启动时间和命名空间。列宽只在本次运行期间保留。

Docker 可以用命名空间菜单限制列表。containerd 只管理所选实例的 `default` 命名空间，不包含 Kubernetes 的 `k8s.io` 命名空间。

![由 busybox、python、postgres 和 nginx 创建的容器](images/user-manual/05-containers.png)

选择容器名称可打开属性。选择镜像名称可打开镜像详情。操作图标用于停止或启动、打开更多操作，或删除容器。删除正在运行的容器时会先强制停止。应用会要求确认删除。

更多操作菜单包括 **Start**、**Stop**、**Restart**（重启）、**Pause**（暂停）、**Unpause**（恢复）、**Open shell in terminal**（在终端中打开 Shell）和 **View logs**（查看日志）。不适用于当前状态的项目会被禁用。暂停和恢复要求容器正在运行。Compose 或 Kubernetes 可能覆盖手动修改的资源；这类容器应改其源配置。

### 创建容器

选择 **Create container**。搜索和拉取 Docker Hub 镜像需要网络连接。

在 **Image**（镜像）标签：

1. 选择本地镜像，或搜索公开的 Docker Hub 镜像。
2. 选定镜像，例如 `nginx:1.27-alpine`，或在搜索结果中选择标签。
3. 可选填写容器名称。留空则由运行时自动命名。
4. 保持 **Start container after creation** 为选中即可立即启动；取消则只创建已停止的容器。

![用本地 nginx 镜像创建容器](images/user-manual/38-create-container.png)

在 **Network & ports**（网络与端口）中选择 **Add port**（添加端口）。主机地址默认为 `127.0.0.1`，只接受本机连接。`0.0.0.0` 会在所有网络接口上发布该端口。主机端口留空时由 Docker 选择。容器端口例如 nginx 用 `80`，postgres 用 `5432`，协议选 TCP 或 UDP。

![端口映射编辑器](images/user-manual/39-add-port.png)

![已保存的映射：主机 8080 到容器 80](images/user-manual/40-container-ports.png)

在 **Mounts**（挂载）中选择 **Add mount**（添加挂载）。

* **Named volume**（命名卷）使用 Docker 或 containerd 卷。不存在的命名卷会被创建。例如来源 `manual-pgdata`，容器路径 `/var/lib/postgresql/data`。
* **Host path**（主机路径）绑定一个目录。路径在 Colima 虚拟机内解析，并且必须已经共享进该虚拟机。可用文件夹按钮选择路径，也可以直接输入。容器不应写入该目录时，打开 **Read only**（只读）。

![在创建对话框中添加命名卷](images/user-manual/41-container-mounts.png)

在 **Environment variables**（环境变量）中逐对添加名称和值。如果容器定义会被复制或分享，不要在这里填写机密。在 **Advanced**（高级）中可以覆盖命令，每行一个参数。参数不经过 shell 解析。留空则使用镜像的默认命令。

**Create command**（创建命令）显示与当前设置对应的 Docker 命令。其中可能包含环境变量和本机套接字路径。只在可以分享这些内容时再复制。

![nginx 容器设置对应的命令预览](images/user-manual/42-create-command.png)

选择 **Create container** 或 **Run**。出错时对话框保持打开。

### 查看和修改启动参数

打开容器名称。属性对话框有镜像、网络与端口、挂载、环境变量、启动命令和资源几个标签。

![manual-nginx 的容器属性](images/user-manual/06-container-properties.png)

**Network & ports** 显示网络模式、已连接网络和已发布端口。

![nginx 容器已发布的端口](images/user-manual/07-container-properties-network.png)

**Mounts** 显示每个来源、容器内路径，以及是否只读。

![容器上的主机路径挂载](images/user-manual/08-container-properties-mounts.png)

环境变量的值默认隐藏，选择 **Show values**（显示变量值）后才显示。这些值可能包含敏感信息。

**Edit container configuration**（编辑容器配置）可修改名称、网络、端口、挂载、环境变量、入口点、命令和工作目录。**Apply and start**（应用并启动）会停止该容器，并用新的启动配置再次启动，名称保持为所填名称。不会保留备份容器。挂载卷继续使用。只写在容器可写层、没有进入卷的数据不会保留。这个对话框不修改 CPU 和内存。

![编辑容器配置](images/user-manual/10-edit-container-configuration.png)

**Resources**（资源）可原地修改 CPU 权重和内存限制。CPU 权重 `0` 表示默认值，内存限制 `0` 表示无限制。保存成功后，应用会询问是否重启。重启也会启动已停止的容器。部分 Docker 版本不能把值重置为 `0`；对话框会显示 Docker 实际应用的值。containerd 只有在 nerdctl 支持相应更新参数时，才能在这里修改这些限制。

![可原地修改的 CPU 和内存](images/user-manual/09-container-properties-resources.png)

### 查看日志

在更多操作菜单中选择 **View logs**。对话框显示标准输出和标准错误。**Live logs**（实时日志）跟随新输出。**Load earlier logs**（加载更早日志）向后翻阅保留的历史。**Auto-scroll**（自动滚动）使最新一行保持可见。能看到多少历史，取决于日志驱动和轮转设置。驱动保留了日志时，已停止的容器也可以查看。日志流结束后，容器重新运行时可选择 **Reconnect**（重新连接）。

![nginx 容器的实时日志，其中有一次 HTTP 请求](images/user-manual/11-container-logs.png)

Docker 日志历史使用完整 tail，再在本地分页，因为部分基于文件的驱动会先应用 `tail` 再应用 `until`。containerd 会请求到游标所在的那一秒，再在本地按纳秒过滤，因为 nerdctl 会把 `--until` 截断到整秒。

### 打开 Shell

在正在运行的容器的更多操作菜单中选择 **Open shell in terminal**。镜像提供 `/bin/sh` 时，应用会启动交互式 Shell。Docker 使用本机 Docker CLI。containerd 使用 Colima 自带的 nerdctl。会话出现在底部终端面板，并标有容器名称。镜像没有该 Shell 时，会话会立即退出，面板会显示退出码。

![nginx 容器中的交互式 Shell](images/user-manual/12-container-shell.png)

本机 Shell 是另一个会话。选择 **Terminal**，再选择 **+**（**New local terminal**，新建本机终端）。这是 Mac 上的登录 Shell，不会进入虚拟机或容器。会话标签旁可以搜索、复制和清除滚动记录。关闭标签即结束该会话。切换 Colima 实例不会迁移已打开的终端或日志会话。

![本机 Shell 标签与容器 Shell 并列](images/user-manual/13-local-terminal.png)

## 存储

打开 **Volumes**。页面上有两类存储。

**Volumes**（卷）是 Docker 或 containerd 管理的命名卷，位于所选实例内部。每一行显示引用该卷的容器、容器状态和容器内路径。选择容器名称可打开其属性。64 位十六进制名称会标为 **Anonymous**（匿名）。详情对话框会显示标签，包括 Compose 项目。大小单独加载。旧版 nerdctl 若不支持卷大小，列表仍然可用，大小显示为无法取得。

**Host path mounts**（主机路径挂载）是运行中和已停止容器的绑定挂载。来源路径在 Colima 虚拟机内解析。这些行只能查看，不能在此页当作可删除的卷。删除容器或实例不会删除主机上的目录。

![postgres 使用的命名卷，以及 nginx 使用的只读主机路径](images/user-manual/21-volumes.png)

只有 Docker 显示创建时间、驱动、作用域和驱动选项。克隆仅适用于 Docker，并且需要本地 `busybox:latest` 镜像。复制前必须停止所有使用源卷的运行中容器，并在复制期间保持停止。失败时目标卷可能留下不完整数据。克隆不是数据库的一致性备份。

### 创建存储对象

选择 **New volume**（新建卷），输入名称并确认。卷创建在所选实例中。之后在 **Create container** 或 **Edit container configuration** 里选择 **Named volume**，并把该名称填作来源，即可挂载它。

![创建卷对话框](images/user-manual/23-create-volume.png)

选择卷名称可查看详情，包括虚拟机内的挂载点。该路径不是 Mac 上的路径。

![manual-pgdata 的卷详情](images/user-manual/22-volume-details.png)

被容器引用的卷不能删除，行内会列出挡住删除的容器。**Delete unused**（删除未使用）会先确认，再逐个删除没有被引用的卷。删除过程中若有容器开始使用某个卷，应用不会强制删除它。

要挂载主机目录，该目录必须已经共享进虚拟机。Colima 默认共享主目录。其他路径在 **Settings > Resources > File sharing**（设置 > 资源 > 文件共享）中添加。修改挂载后，停止并重新启动实例。然后在容器上添加 **Host path** 挂载，容器路径使用绝对路径，例如 `/usr/share/nginx/html`。

## 构建

打开 **Builds**。页面显示新建构建和读取历史所用的构建器。Docker 使用 Buildx，以及连接到所选实例 Docker 套接字的构建器。containerd 使用虚拟机内的 BuildKit，并把镜像加载到同一个 `default` 命名空间。containerd 的历史只包含在本应用中发起的构建。删除这类历史记录不会删除镜像。

![一次 Dockerfile 构建的历史](images/user-manual/24-builds.png)

输出摘要与所选实例中的本地镜像匹配时，表格显示镜像名称和标签；否则这两列显示短横线。列设置可以显示原始构建名称。Buildx 历史不提供作者身份，因此没有作者列，也没有“仅我的构建”筛选。选择成功构建的镜像名称链接，会打开 **Images** 并精确筛选该名称和标签。

### 根据 Dockerfile 构建

所选实例必须正在运行，并且构建服务已就绪。服务仍在启动时，页面会自动重试。

1. 选择 **New build**（新建构建）。
2. 选择 **Choose Dockerfile**（选择 Dockerfile）。其所在目录成为构建上下文。把 `.dockerignore` 放在该目录，以排除不应参与构建的文件。containerd 要求虚拟机内同一路径能够读到这个 Dockerfile，因此应选择已经挂载的目录。
3. 选择 `linux/arm64` 或 `linux/amd64`。
4. 填写镜像名称和标签。只有构建时这两项才是必填；只检查文件时可以不填。
5. 可打开 **Build arguments**（构建参数），添加 Dockerfile 的 `ARG` 名称和值，例如 `PIP_INDEX_URL` 和 `https://pypi.org/simple`。不要填写密码或令牌。Buildx 可能把参数保留在构建记录中。最多 20 个参数，检查和构建都会使用它们。
6. 选择 **Check Dockerfile**（检查 Dockerfile）可运行 Buildx 检查而不生成镜像。containerd 没有这项检查。检查仍会获取基础镜像的元数据。
7. 选择 **Build image**（构建镜像）。输出显示在对话框中，操作按钮固定在底部。成功后，镜像加载到所选实例，历史自动刷新。

![尚未选择 Dockerfile 的新建构建对话框](images/user-manual/25-new-build.png)

![构建参数标签](images/user-manual/26-build-arguments.png)

Docker Hub 元数据请求失败时，检查和构建会依次尝试该实例配置的其他镜像站，最后直连 Docker Hub。每次切换都会写进输出。此过程使用临时 BuildKit 源策略，不修改 Dockerfile，不更换构建器，也不重启实例。其他仓库的错误和构建步骤中的错误不会触发这次重试。

取消会停止正在进行的检查或构建。containerd 的取消会停止客户机内该构建的临时 systemd 单元。

在 **Settings > Builders**（设置 > 构建器）中，保留 **Automatic (recommended)**（自动选择，推荐），或对另一个兼容构建器选择 **Use in app**（在应用中使用），然后 **Apply**（应用）。该偏好按 Colima 实例保存，不修改 Docker CLI 上下文或 Buildx 命令行默认值。命名的 Docker context 构建器使用 `--context`；其他兼容构建器使用 `--host`。每次构建都会显式传入 `--builder`。

![所选实例的构建器偏好](images/user-manual/32-settings-builders.png)

## 设置

打开齿轮按钮。语言和外观立即生效，并保存在本机。其余页面作用于所选 Colima 实例。选择 **Apply** 后，必须停止并重新启动该实例，这些更改才会生效。如果其他程序修改了实例文件，保存前先重新加载设置。关闭设置时若有未应用的更改，应用会询问是否放弃。

![常规设置：登录行为、语言和外观](images/user-manual/27-settings-general.png)

**Start Colima Desktop when you sign in**（登录电脑时启动 Colima Desktop）会在登录时启动应用。**Stop all running Colima instances when quitting Colima Desktop**（退出时停止所有正在运行的 Colima 实例）会在退出过程中停止每一个正在运行的实例。若停止失败，应用保持打开。不勾选时，退出不会停止实例。

### 资源

**Resource allocation**（资源分配）设置所选实例的 CPU 数量、内存和磁盘。磁盘只能扩大。

![资源分配](images/user-manual/28-settings-resources.png)

**File sharing**（文件共享）编辑 Colima 的 mounts JSON 数组。`null` 表示不挂载。空数组表示以可写方式挂载主目录。路径不能包含空格。

![文件共享挂载](images/user-manual/29-settings-file-sharing.png)

**Network**（网络）设置 DNS 服务器，每行一个 IPv4 或 IPv6 地址。留空则使用 Colima 的默认设置。

![DNS 设置](images/user-manual/30-settings-network.png)

这些页面要在实例至少启动一次、生成配置之后才能读取。部分页面只在相应运行时下显示。

### Docker 引擎

此页只对 Docker 实例显示。应用设置时会替换整个 Docker daemon 配置。请保留仍然需要的字段。值必须是 JSON 对象，使用双引号，不能有注释或末尾逗号。应用只检查 JSON 语法。错误的配置项仍可能导致 Docker 无法启动。`{}` 表示不额外指定选项。

编辑器下方的列表可以添加、删除和调整镜像站顺序，最多 20 个 URL。如果同时修改 JSON 中的 `registry-mirrors` 和这个列表，以列表为准。Docker 会优先尝试镜像站。搜索和登录仍需要连接 Docker Hub。没有配置镜像站的实例会使用默认的第三方镜像站；请确认信任其运营者。清空列表可禁用镜像站。更改后需要重启实例。

![Docker 引擎配置，其中包括镜像站](images/user-manual/31-settings-engine.png)

日志大小示例不会自动应用。需要时把它的字段合并到上方配置中，不要直接覆盖已有设置。它只影响之后新建、且没有单独指定日志选项的容器。

### Kubernetes 和更新

**Kubernetes** 在应用更改并重启实例后，随所选实例启动或停止 Kubernetes。应用不管理 Kubernetes 命名空间中的容器。

![Kubernetes 复选框](images/user-manual/33-settings-kubernetes.png)

**Software updates**（软件更新）安装或更新应用管理的 Colima，并可安装 Docker Buildx 和缺少的运行依赖。这些组件之后不会自动更新。如果 Docker CLI 已经有一个不是由本应用管理的 Buildx 插件，应用会保留它。

![软件更新](images/user-manual/34-settings-updates.png)

只有所选实例提供 Colima 模型运行器时，才会出现 **AI** 页。它选择 `colima model` 使用的运行器。保存不会安装运行器，也不会启用主机 TCP 服务。应用后需要重启实例。

## 登录 Docker Hub

选择标题栏的人物图标，或在 **My Hub** 中选择 **Sign in to Docker Hub**。

选择 **Sign in**。应用会打开 Docker 的设备确认页面，并在对话框中显示一次性确认码。在浏览器中确认该确认码。macOS、Linux 和 Windows 上的 Docker 与 containerd 都使用此流程，不依赖 Docker CLI。若浏览器登录无法开始，选择 **Use a personal access token**，输入 Docker ID 和个人访问令牌。令牌不会写入应用设置。

![Docker Hub 登录对话框](images/user-manual/20-hub-sign-in.png)

应用把登录信息加密保存在系统凭据存储中，下次启动时自动恢复。**Sign out**（登出）会删除这份本地副本，但不会撤销 Docker 在浏览器登录时可能创建的访问令牌。该令牌需在 Docker 账户中管理。

登录后，标题栏按钮显示账号首字母。推送到 Docker Hub 时可以使用这个账号。**My Hub** 随后可以列出仓库并拉取标签。

## 菜单栏和托盘

在 macOS 上，应用程序菜单包含标准的编辑和窗口命令，以及 **About Colima Desktop** 和 **Quit Colima Desktop**。**Close Window** 只隐藏窗口。

托盘图标跟随当前所选实例，不一定是名为 `default` 的配置。菜单先显示该实例及其状态，然后是：

* **Open Colima Desktop**：显示已有窗口
* **Settings**：打开设置
* **About Colima Desktop**
* **Quit Colima Desktop**：退出应用

托盘不能启动或停止实例。除非勾选了退出时停止所有正在运行的 Colima 实例，否则退出不会停止 Colima。Linux 桌面需要系统托盘支持，托盘图标才会出现。

## 关于

**About Colima Desktop** 位于侧边栏底部、应用程序菜单和托盘中。**Basic information**（基本信息）显示版本、简短说明、项目仓库，以及一个用户手册链接。简体中文界面打开中文手册，其他语言打开英文手册。**Third-party libraries**（第三方库）列出直接运行依赖、Electron 和 Tailwind CSS。**Privacy notice**（隐私声明）是应用内对本地存储、网络使用、遥测和容器敏感数据的摘要。

![关于对话框](images/user-manual/36-about.png)

![应用内隐私声明](images/user-manual/37-about-privacy.png)

## 常见问题

* 无法安装依赖：确认 Homebrew 已安装且可以访问网络，或自行安装缺少的工具后重试。
* 看不到容器或镜像：确认标题栏是预期实例，并且该实例正在运行。对于 containerd，确认工作负载位于 `default` 命名空间。
* 容器看不到主机目录：在 **Settings > Resources > File sharing** 中加入该目录，重启实例，再以 **Host path** 挂载。
* 保存的实例设置没有生效：停止并重新启动所选实例。
* 日志为空或无法读取：检查日志驱动和轮转设置，然后重新连接。
* Shell 立即退出：镜像可能没有 `/bin/sh`，或容器已经停止。
* containerd 构建读不到 Dockerfile：选择一个在虚拟机中以同一路径挂载的目录里的 Dockerfile。

更短的操作说明见[使用指南](usage.zh-CN.md)。实现说明见[架构与设计](design.zh-CN.md)。

## 隐私声明

本声明说明当前版本的 Colima Desktop 如何在本机和网络上处理信息。它与 **About Colima Desktop > Privacy notice** 中的声明相同，并补充每条声明对应的实际行为。

语言和外观偏好保存在本机。Docker Hub 登录信息加密保存在系统凭据存储中，并在应用启动时恢复，不会写入应用的设置文件。在应用中登出会删除这份本地副本，但不会撤销 Docker 在浏览器登录期间可能创建的访问令牌。Colima、Docker 或 containerd，以及本应用，都在本机管理实例配置、容器数据、镜像、存储和日志。删除实例会移除该实例的虚拟机数据，但不会移除已挂载进虚拟机的主机目录中的文件。

安装或更新 Colima 会连接 GitHub 以下载发行版。搜索 Docker Hub、列出标签，以及拉取或推送镜像，会连接 Docker Hub 或镜像引用中指定的仓库。输入的搜索词会发送到 Docker Hub。已配置的镜像站，包括实例未配置镜像站时使用的默认第三方镜像站，会收到镜像请求，并可能看到 IP 地址等网络信息。Colima 可能从其提供方下载虚拟机镜像和其他客户机资源。这些提供方也可能收到同类网络信息。应用不会安装 Homebrew，也不会要求 sudo 密码。

当前版本没有实现自己的遥测或分析。第三方服务、仓库运营者，以及容器内的程序，各自有自己的隐私政策和网络行为。即使应用本身处于空闲，容器也可以发起出站连接。

容器环境变量、终端输出、日志，以及 **Create command** 预览，都可能包含敏感信息。环境变量的值在选择显示之前保持隐藏。复制或分享前请先检查。构建参数可能被保留在构建记录中，不要在其中填写密码或令牌。应用不把容器环境变量当作机密存储。
