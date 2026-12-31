# 构建和打包指南

[English](packaging.md) | 简体中文

本指南介绍本地打包、macOS 签名和公证，以及使用 GitHub Actions 构建三个平台。

## 本地构建

在目标操作系统上安装 Node.js 22.12 或更高版本，在项目根目录执行：

```bash
npm ci
npm run package
```

也可以使用指定平台的命令：

```bash
npm run package:macos
npm run package:linux
npm run package:windows
```

每个命令都必须在对应系统上运行，目标架构与运行 Node.js 的架构一致。
命令会先运行类型检查和构建，然后在 `release/` 下创建新的构建目录，不会覆盖之前的构建。
完成后，终端中的 `Packaged application` 显示产物目录。

* macOS 产物是目录中的 `Colima Desktop.app`。发布版使用 Developer ID 签名并完成公证。未配置签名凭据的本地构建只有临时签名，不适合直接分发
* Linux 产物包含 `colima-desktop` 可执行文件、PNG 图标和桌面入口
* Windows 产物包含可执行文件和 ICO 图标，但未签名。本机安装了 Visual Studio 时，打包会把最新的 VC++ 运行库 DLL 复制到可执行文件旁边。GitHub Actions 必须找到这些 DLL。Colima 通过 WSL 安装；Docker API 经本机回环桥接到客机套接字

Linux 桌面入口中的 `Exec` 和 `Icon` 是打包时的绝对路径。下载或移动应用后，
先将这两个路径更新为实际路径，再把 `io.github.micli.colimadesktop.desktop`
复制到 `~/.local/share/applications/`。

## 在 macOS 上签名和公证

向 Mac App Store 以外的用户分发应用，需要 Developer ID Application 签名和 Apple 公证。
以下步骤需要 Apple Developer Program 账户、可用网络和包含 `notarytool` 的 Xcode。

### 1. 创建并安装证书

1. 在“钥匙串访问”中打开“证书助理”，选择“从证书颁发机构请求证书”。
2. 输入邮箱和名称，CA 电子邮件地址留空，选择“存储到磁盘”，保存证书签名请求文件。
3. 在 [Apple Developer 证书页面](https://developer.apple.com/account/resources/certificates/list)
   创建 **Developer ID Application** 证书，上传请求文件并下载证书。
4. 双击下载的 `.cer` 文件，将它导入生成请求的 Mac 的钥匙串。

证书必须与生成请求时创建的私钥配对。检查可用的签名身份：

```bash
security find-identity -v -p codesigning
```

输出应包含 `Developer ID Application: ... (TEAMID)`。Apple Development
证书不能代替 Developer ID Application 证书。
详见 [Apple 的证书签名请求说明](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/)。

### 2. 创建公证凭据

在 [Apple Account](https://account.apple.com/) 中创建专用 App 密码，
再运行以下命令，替换账户和 Team ID：

```bash
xcrun --find notarytool
xcrun --find stapler
xcrun notarytool store-credentials "colima-notary" \
  --apple-id "你的Apple账号邮箱" \
  --team-id "TEAMID"
```

按提示输入专用 App 密码，不要输入 Apple 账户登录密码。
`colima-notary` 是本机钥匙串中的凭据名称，可以自行更换。

### 3. 构建、签名和公证

使用前面 `security find-identity` 输出的完整证书名称：

```bash
export COLIMA_MAC_SIGN_IDENTITY="Developer ID Application: 你的名字 (TEAMID)"
export COLIMA_MAC_NOTARY_PROFILE="colima-notary"
npm run package:macos
```

签名和公证会随打包自动执行。必须同时设置这两个变量；证书、公证凭据或公证过程出错时，
命令会失败，不会改为输出临时签名构建。
若证书和公证凭据都位于非默认钥匙串，还需要将 `COLIMA_MAC_KEYCHAIN` 设置为该钥匙串路径。

不再需要时，在当前终端清除变量：

```bash
unset COLIMA_MAC_SIGN_IDENTITY COLIMA_MAC_NOTARY_PROFILE COLIMA_MAC_KEYCHAIN
```

### 4. 验证和分发

将 `APP` 替换为本次构建输出目录中的应用路径：

```bash
APP="/构建输出目录/Colima Desktop.app"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -dv --verbose=4 "$APP"
xcrun stapler validate "$APP"
spctl --assess --type execute --verbose=4 "$APP"
```

确认签名身份、时间戳和公证票据正确后，将应用打包为 ZIP：

```bash
ditto -c -k --sequesterRsrc --keepParent "$APP" ColimaDesktop-macos.zip
```

在目标 Mac 上测试下载、解压、拖入“应用程序”和首次启动。
不要在签名和公证后修改 `.app` 内容；修改后需要重新构建、签名和公证。

## 使用 GitHub Actions 构建三个平台

总命令通过 [GitHub Actions 工作流](../.github/workflows/package.yml)，
分别在 macOS、Linux 和 Windows 托管运行器上构建，然后下载压缩包。
macOS 和 Linux 分别构建 arm64 和 x64，Windows 构建 x64。
各运行器使用自己的原生架构，压缩包名称标明目标架构。

使用前：

1. 安装并登录 [GitHub CLI](https://cli.github.com/)，并确保有权限运行仓库的 Actions。
2. 在仓库启用 Actions，确保打包工作流已经存在于默认分支。
3. 提交并推送当前分支。工作区存在未提交文件，或本地提交与远程分支不同时，命令会停止。

然后执行：

```bash
npm run package:all
```

命令等待所选任务完成，成功后将产物下载到 `release/github-<run-id>/`。
macOS 产物为包含应用和“应用程序”快捷方式的 DMG，Windows 产物为 ZIP，Linux 产物为 `.tar.gz`。
已发布的 macOS 应用和 DMG 使用 Developer ID 签名并完成公证，对应命令是 `npm run package:all -- --sign-macos`。
未配置这些凭据时，应用只有临时签名，DMG 未签名且未经公证。
Windows 产物未签名。Windows 压缩包包含运行器上的 Visual Studio VC++ 运行库 DLL，因此应用可以在未安装 Visual Studio 的电脑上启动。
Linux 桌面入口需要在下载或移动后按[本地构建](#本地构建)一节更新路径。

只构建 Windows x64 时，在工作流页面的 Platforms 中选择 **windows**，或执行：

```bash
npm run package:windows:ci
```

该命令用 `platforms=windows` 触发同一个工作流，并下载 `ColimaDesktop-windows-x64.zip`。工作流文件需要已经在默认分支上，所选分支也必须已推送。

### 签名和公证 macOS 发布版

1. 在“钥匙串访问”中将 Developer ID Application 证书及其私钥一起导出为受密码保护的 `.p12`。
   只有 `.cer` 文件不包含签名所需的私钥。
2. 在仓库的 Settings > Secrets and variables > Actions 中添加以下 repository secrets。

| Secret | 内容 |
|--------|------|
| `MACOS_CERTIFICATE` | 包含证书和私钥的 `.p12` 文件的 base64 内容 |
| `MACOS_CERTIFICATE_PASSWORD` | 导出 `.p12` 时设置的密码 |
| `MACOS_SIGNING_IDENTITY` | 完整的 `Developer ID Application: ... (TEAMID)` 名称 |
| `APPLE_ID` | Apple Developer 账户邮箱 |
| `APPLE_TEAM_ID` | 对应证书的 Apple Developer Team ID |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple 专用 App 密码 |

在 macOS 上，可以将 base64 内容复制到剪贴板，再粘贴到 `MACOS_CERTIFICATE`：

```bash
base64 -i "/证书路径/certificate.p12" | pbcopy
```

Base64 不会加密私钥。不要将 `.p12`、密码或密钥提交到 Git，也不要在日志或公开位置展示它们。
只允许可信的分支和工作流使用这些 secrets。

配置完成后执行：

```bash
npm run package:all -- --sign-macos
```

macOS 任务会导入证书到临时钥匙串，分别对应用和 DMG 完成签名、公证和票据附加，然后删除临时钥匙串。
缺少凭据或签名、公证失败时任务会失败。下载后仍需在目标系统上验证并测试应用。

## 常见问题

* 找不到 Developer ID 签名身份：确认 `.cer` 已导入，而且同一钥匙串中有与证书匹配的私钥
* 公证凭据无效：检查 Apple 账户、Team ID 和专用 App 密码，并重新创建钥匙串凭据
* 公证失败：根据构建输出检查错误；可以用 `xcrun notarytool history --keychain-profile "colima-notary"` 查看提交记录
* 三平台命令无法启动：确认工作流在默认分支、Actions 已启用、`gh` 已登录，且当前分支已推送
* Linux 桌面入口无法启动：检查移动或下载后 `Exec` 和 `Icon` 是否指向当前路径

Apple 的更多说明见[自定义公证流程](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)。
