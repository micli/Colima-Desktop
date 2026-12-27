# 使用指南

[English](usage.md) | 简体中文

## 安装和启动

Colima Desktop 面向 macOS 和 Linux，需要 Node.js 22.12 或更高版本。
从源码运行：

```bash
git clone --recurse-submodules https://github.com/micli/Colima-Desktop.git
cd Colima-Desktop
npm ci
npm start
```

侧边栏显示 Colima 版本。选择 Docker 实例时显示 Buildx；选择运行中的 containerd 或 Incus 实例时显示其服务端版本。
列出的组件缺失时可使用安装按钮，也可在设置的更新页面手动更新。
应用检查 Lima 和 Docker CLI，必要时也检查 QEMU；缺少依赖时使用 Homebrew 安装。
应用不会安装 Homebrew 或使用 sudo。Linux 还需要可用的虚拟化环境；
KVM 加速可能需要硬件虚拟化和当前用户对 `/dev/kvm` 的访问权限。
macOS 13 及以上的原生架构 VZ 虚拟机不需要 QEMU，
QEMU 虚拟机或跨架构虚拟机仍需要它。

安装组件不会自动创建或启动实例。首次启动实例可能需要下载虚拟机镜像。
更多平台要求参见 [Colima 安装文档](https://colima.run/docs/installation/)。

## 管理实例

点击侧栏 Colima Desktop 版本号下方的“关于”，可查看应用信息。

1. 在实例页面选择“启动默认实例”，或创建并启动命名实例。创建时可选择 Docker（默认）或 containerd；实例删除前不可更改运行时。也可选择并管理已有的 Incus 实例。
2. 在实例列表中选择要管理的实例。标题栏显示实例名称和运行时，管理操作针对所选实例。
3. 不再使用实例时可以停止它；停止不会删除数据。
4. 删除实例前先停止实例并备份数据。删除会永久删除虚拟机、配置及其容器、镜像和数据卷，
   但不会删除主机挂载目录中的文件。

创建实例时，应用会安装缺失的 Colima，并检查 Lima 和虚拟机是否需要 QEMU。
Docker 需要 Docker CLI；containerd 使用 `colima nerdctl`，不需要 Docker CLI 或 Buildx。

成功提示会自动消失，页面内容不会随之移动；错误提示会保留。
应用重启后选择恢复为 `default`。切换实例不会改变主机 Docker 上下文，
但 Colima 启动时可能改变它。
容器、镜像和构建支持 Docker 和 containerd。containerd 操作只针对所选实例的 `default` 命名空间，不包含 Kubernetes 的 `k8s.io`。
两种运行时都支持日志、指标、Docker Hub 镜像搜索与拉取。点击容器名称可查看属性；containerd 需使用支持相应更新参数的 nerdctl 版本才能编辑资源限制。数据卷页面仍仅支持 Docker。
托盘显示并控制默认实例；关闭窗口后应用继续在后台运行，退出应用不会停止实例。
Linux 桌面环境需要支持系统托盘。

### Incus

应用管理所选 Colima 实例的 Incus `default` 项目。可以查看容器属性、启动、停止、重启、暂停、恢复和打开交互式 Shell。删除 Incus 容器前须先停止。Shell 需要本机 Incus CLI，且容器镜像须提供 `/bin/sh`。

在镜像页可导入公开系统镜像（例如 `alpine/3.22`）；服务端支持 OCI 时，也可导入公开 Docker Hub 镜像（例如 `alpine:3.22`）。导入后可用该镜像创建容器。预览版不支持 Dockerfile 构建、嵌套虚拟机、私有仓库、指标和日志。

新建 Incus Colima 实例是 macOS 开发者预览功能。可在源码目录运行 `COLIMA_DESKTOP_ENABLE_INCUS_CREATE=1 npm start` 试用。预览关闭宿主机直连，不切换默认 Incus remote。启用了宿主机直连的已有实例请在终端启动，以便处理可能出现的管理员授权。应用不会重写其网络配置，也不会在新建时覆盖同名保留数据。

## 管理容器和镜像

在“容器”页面可以搜索、筛选、查看配置、查看资源用量，以及启动、停止、重启、
暂停、恢复或删除容器。运行中的容器删除时会被强制停止。
可以原地修改 CPU 权重和内存限制；Compose 或 Kubernetes 可能覆盖这些修改。

选择“创建容器”，使用本地镜像或搜索 Docker Hub 的公开镜像，并设置端口、环境变量、
挂载和命令。端口默认绑定 `127.0.0.1`；绑定 `0.0.0.0` 会向所有网络接口开放端口。
主机路径必须已映射到 Colima 虚拟机。命令按行分割参数，不经过 shell 解析。
创建界面提供可复制的 Docker 命令，其中可能包含环境变量，请谨慎分享。
容器配置中的环境变量不适合存储敏感信息；仅运行信任的镜像。

“镜像”页面支持查看本地镜像、运行和删除镜像。
Docker 可能拒绝删除仍被容器使用的镜像。
在本地镜像所在行点击“打标签”，输入 `my-team/app:v2` 或 `registry.example.com/my-team/app:v2` 等目标。
原有标签会保留，应用不会覆盖已指向其他镜像的本地标签。
点击“推送镜像”并确认目标后，只上传该行的标签。无标签的镜像需先打标签。
推送至 Docker Hub 时优先使用应用内已登录的账号，其他推送沿用本机 Docker CLI 的凭据。
私有仓库如需登录，请先运行 `docker login registry.example.com`。
通过账户按钮登录 Docker Hub 后，可以在“我的 Hub”中浏览仓库和标签、拉取镜像。
Docker 使用 Docker CLI 的浏览器授权；containerd 使用 Docker ID 和个人访问令牌，不需要 Docker CLI。
登录凭据保存在应用内存中，退出应用后需要重新登录。
应用内登出不会撤销 Docker 账户可能创建的访问令牌。

## 数据卷、构建和终端

“数据卷”页面列出 Docker 数据卷和容器使用的主机路径挂载。
删除卷会永久删除数据，Docker 不允许删除被容器引用的卷。
克隆卷需要本地 `busybox:latest` 镜像，且使用源卷的运行中容器必须在复制前停止并保持停止。
失败时目标卷可能保留不完整数据；复制不是数据库等应用的一致性备份。

“构建”页面显示当前 Colima 实例，以及新建构建和读取历史所用的构建器。
新建构建要求所选实例正在运行且构建服务已就绪。Docker 使用 Buildx；containerd 使用虚拟机内的 BuildKit，并将镜像加载到同一个 `default` 命名空间。
containerd 构建需选择在虚拟机中以同一路径挂载的 Dockerfile。应用只记录自己发起的 containerd 构建，删除历史不会删除镜像。Buildx 的 Dockerfile 检查不适用于 containerd。
服务仍在启动时，构建页会自动重试；没有历史记录时也能新建构建。
应用会按 Docker Socket 自动选择当前实例的内置构建器。也可在“设置 > 构建器”中选用已有的兼容构建器，或恢复“自动选择”。
此偏好按 Colima 实例保存，不修改 Docker CLI 上下文或 Buildx 命令行默认值。
构建输出摘要与所选 Colima 实例中的镜像匹配时，历史表格会显示镜像名称和标签；没有匹配的本地镜像时显示短横线。
可以通过列设置显示原始构建名称。

点击“新建构建”并选择 Dockerfile。应用将其所在目录作为构建上下文，可在该目录放置 `.dockerignore` 排除不应参与构建的文件。
选择 `linux/arm64` 或 `linux/amd64`。“检查 Dockerfile”运行 Buildx 检查，不生成镜像。只有构建镜像时才需要填写镜像名称和标签。
在“构建参数”中可填写 Dockerfile 的 `ARG` 名称和值。例如，填写 `PIP_INDEX_URL` 和 `https://pypi.org/simple`，等同于传入 `--build-arg PIP_INDEX_URL=https://pypi.org/simple`。
构建参数同时用于检查和构建。Buildx 可能将参数保留在构建记录中，请勿填写密码或令牌。
点击“构建镜像”可查看实时输出。成功后，镜像加载到所选 Colima 实例，构建历史自动刷新。
日志和错误详情可在输出区滚动查看，操作按钮固定在窗口底部。

点击窗口右下角的“终端”打开本机登录 Shell；它不需要运行中的 Colima。
可从运行中容器的更多操作菜单打开交互式 `/bin/sh`，前提是镜像提供该 Shell。
Docker 使用本机 Docker CLI；containerd 使用 Colima 内置的 nerdctl 命令。
两种运行时都提供日志入口，可以跟随实时输出、查看已停止容器的保留输出，以及加载更早的日志。具体内容受日志驱动和轮转设置限制。
已打开的容器终端和日志会话不会因切换实例而迁移。

## 调整设置

设置页面提供语言、外观、实例资源、挂载、DNS、Docker daemon 和 Kubernetes 等选项。
实例需要至少启动一次以生成配置；部分选项只在支持的运行时或平台上显示。
保存后需停止并重新启动实例才能生效，磁盘只能扩容。
Docker daemon 配置以 JSON 对象整体替换，请保留所需字段并确认配置有效。
如果文件被其他程序修改，请重新加载设置后再保存。

## 常见问题

* 无法安装依赖：确认 Homebrew 已安装，网络、开发工具和权限满足其要求，
  或自行安装缺失的依赖后重试。
* 看不到容器：确认选中了正确且正在运行的 Docker 或 containerd 实例。对于 containerd，检查容器是否属于 `default` 命名空间。
* 容器无法访问挂载路径：确认该主机路径已映射到 Colima 虚拟机。
* 设置保存后未生效：停止并重新启动所选实例。
* 容器日志不可读取：检查 Docker 日志驱动和轮转配置，必要时重新连接。

更多操作细节见[项目首页](../README.zh-CN.md)，实现方式见[架构与设计](./design.zh-CN.md)。
