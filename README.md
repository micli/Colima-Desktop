# Colima Desktop

English | [简体中文](README.zh-CN.md)

## Why Colima Desktop?

Docker Desktop has revised its commercial agreement repeatedly. Core changes in the second half of 2026 include, but are not limited to:

* **AI Agents count as users.** The [Subscription Service Agreement](https://www.docker.com/legal/docker-subscription-service-agreement/) of December 9, 2026 says that, for AI Features, a User is a human or an AI Agent. An agent calling those features from CI or another automated workflow counts toward the entitlement. It is not a free extra on a human seat. Sandboxes and inference have their own usage rates, and do not come along for free on a human login.
* **Government entities have no free tier.** The current agreement says no government entity may use Docker Desktop or the related service entitlements without a paid subscription, whatever its size. The definition covers bodies the government owns or controls, directly or indirectly, and bodies principally funded by government. A public university or a state research institute can fall inside it. Docker decides who counts. This exclusion was already in the May 2026 text; the December agreement keeps it.
* **The product line was rebuilt, and sandboxes are metered.** In November 2026 Docker launched the [Run on Trust](https://www.docker.com/blog/meet-the-new-docker-built-to-run-on-trust/) brand and rebuilt the [pricing page](https://www.docker.com/pricing/) around product lines. Cloud Sandboxes are billed by vCPU-hour, from $0.07 an hour. Inference is billed by token. AI Governance, including the MCP gateway, is priced per organization. The plan cards went from Personal, Pro, Team, and Business to Free, Teams, and Custom. The Business card is now contact sales. In the comparison table, Pro is still $9 per user per month on annual billing, and Team is $15.
* **Audit and auto-renewal remain in the agreement.** Docker may inspect usage records on at least 10 days' notice. Use beyond what was purchased, including extra Desktop use or AI Feature calls, can be invoiced. A subscription renews for 12 months unless you email renewals@docker.com at least 30 days ahead. The December text restates these terms. It does not make audits more frequent.

Checked in January 2027 against Docker's published terms. This is not legal advice.

### Who has to pay

Docker Desktop is free only for personal use, education, non-commercial open source, and a business with fewer than 250 employees and less than US $10 million in annual revenue. A paid subscription is required for:

* Professional use in a larger organization: 250 or more employees, or US $10 million or more in annual revenue.
* Any government entity. The definition covers bodies owned, controlled, created by law, or principally funded by government, and Docker decides who counts. US public-sector users, including public education, are not entitled to the free tier.
* Work for an employer, client, university, or research lab, paid or unpaid. A personal login does not cover it. Pooling personal accounts for institutional work does not either.
* Every person authorized to use a paid feature, not only whoever opened the app that day. Teams currently start at $15 per user per month. New annual Team or Business purchases through sales, a marketplace, or a reseller have a 25-seat minimum.
* An AI Agent that uses Docker AI Features. It counts as a User.

Docker may inspect usage records on 10 days' notice and invoice the shortfall.

### This project

![Colima Desktop containers page: inspect and operate local containers from the graphical interface, without Docker Desktop](docs/images/user-manual/05-containers.png)

Colima Desktop is an MIT-licensed desktop app. Its backend is MIT-licensed [Colima](https://github.com/abiosoft/colima), plus the Apache 2.0 Docker CLI and containerd. The graphical interface manages images and containers. Volumes, builds, and terminals are being filled in as well.

It also stays outside the Docker Desktop commercial subscription that organizations have to buy. That agreement covers the Docker Desktop product and Docker's subscription services, not the mere fact that a computer runs containers. The reason is simple: this app does not install, start, or call Docker Desktop. The window hands work to Colima. Colima uses Lima to start a Linux VM and runs dockerd or containerd inside it. With the Docker runtime, the guest socket `/var/run/docker.sock` is forwarded to the host, for example `~/.colima/default/docker.sock`. With containerd, `colima nerdctl` talks to containerd in the guest. The host `docker` command is only a client of that socket, so existing Compose files and Dockerfiles still work.

Docker's own documentation puts open-source Docker Engine and Docker Desktop under different licenses. Per-seat fees, the government-entity rule, counting an AI Agent as a user, and metered sandboxes and inference attach to Docker Desktop and to Docker's hosted services. Opening the local socket Colima forwards does not make those terms apply.

This is not pulling the engine out of a Docker Desktop install and keeping it. That would still follow the Desktop terms. An order already signed with Docker is not cancelled by switching. Docker Hub pull limits, Build Cloud, Scout, and Cloud Sandboxes are still billed under Docker's own rules.

Colima Desktop is not affiliated with, endorsed by, or sponsored by Docker. Docker, Docker Desktop, and Docker Hub are trademarks of Docker, Inc.

> [!IMPORTANT]
> The code in this project was written using GitHub Copilot.

## Highlights

* Manage multiple local Colima instances and their resource settings
* Inspect and manage Docker containers, images, and volumes
* Browse Docker Hub repositories and pull images
* View build history, container logs, and resource usage
* Open local and container terminals from the app
* Use the system tray, light and dark themes, and five interface languages

## Documentation

* [User manual](docs/user-manual.md)
* [User guide](docs/usage.md)
* [Architecture and design](docs/design.md)
* [Build and packaging guide](docs/packaging.md)

## Quick start

Requires macOS, Linux, or Windows, and Node.js 22.12 or later. Run from source:

```bash
git clone --recurse-submodules https://github.com/micli/Colima-Desktop.git
cd Colima-Desktop
npm ci
npm start
```

Use the sidebar to install missing components, then create and start an instance.
The first start may download a VM image.

## Installation and requirements

<details>
<summary>Component installation and platform requirements</summary>

Node.js 22.12 or later is required. The sidebar displays the installation status and versions of Colima and Buildx, with an install button when either is missing. Once both are installed, you can install the latest versions from the Updates settings page.
Installation supports x86-64 and ARM64 on macOS and Linux, and x64 on Windows.

On macOS and Linux, the app checks for Lima and the Docker CLI and checks for QEMU when the default instance requires it.
Missing dependencies are installed through [Homebrew](https://brew.sh/).
Native virtualization on macOS 13 or later does not require QEMU; older macOS versions, QEMU instances, and cross-architecture VMs still require it.
If a dependency is missing and Homebrew is not installed, install Homebrew or install the missing dependencies yourself and retry.
Homebrew installation can require network access, developer tools, and appropriate permissions. The app does not install Homebrew or use sudo.
On Windows, Colima runs inside WSL. The app installs Linux releases of Lima and Colima in the selected distribution, and apt supplies QEMU and the Docker CLI. Set `COLIMA_WSL_DISTRO` to choose a distribution; otherwise WSL uses its default. The guest Docker socket is bridged to the Windows process.

The app downloads and verifies the latest stable Colima release from the official GitHub releases page and stores it in `bin/colima` under the application user-data directory. It does not overwrite the system installation or change the system `PATH`. Update the managed version from the Updates settings page.

If the Docker CLI can already use a Buildx plugin not managed by the app, the app keeps it and does not force an update. Otherwise, it downloads and verifies the latest Buildx, stores it under the application user-data directory, and creates a link at `cli-plugins/docker-buildx` in the Docker configuration directory.
The default configuration directory is `~/.docker`; `DOCKER_CONFIG` is also supported.
You can update the app-managed Buildx from the Updates settings page.
The app does not overwrite existing third-party plugins; repair an unusable plugin yourself before retrying.
The app validates the plugin using the Docker CLI. Removing application data can leave the app-created plugin link broken.
These manually downloaded components do not update automatically.

Installation does not create, start, or change a VM. Linux hosts also need a working virtualization environment; KVM acceleration may require hardware virtualization and user access to `/dev/kvm`.
For platform-specific installation requirements, see the [Colima installation documentation](https://colima.run/docs/installation/).

</details>

## Features in detail

### Instances and lifecycle

<details>
<summary>Instance management, progress, and tray behavior</summary>

If Colima has not created an instance, create one on first launch. When creating an instance, choose Docker or containerd. The runtime cannot change until you delete the instance. Incus is not supported.
Each instance is a separate VM with its own runtime, configuration, and container data.
Creation uses Colima defaults; Colima may reuse previously retained data with the same name.
The first start can take time while a VM image downloads. Stopping an instance does not delete its data.

Stop an instance before deletion; broken instances can also be deleted. Confirmed deletion permanently removes its VM, configuration, containers, images, and volumes, but not files in host mount directories. Back up important data first.

Select an instance from the list; the selection returns to `default` when the app restarts.
The Instances page links to official Colima documentation on profiles, resources, runtimes, and common questions, which opens in your browser.
Switching instances in the app does not change the host Docker context, but Colima may change it when starting an instance.
Containers, images, builds, and instance settings use the selected local instance. Containerd uses the `default` namespace, and volume management requires Docker. See [runtime support](docs/usage.md#manage-instances) for differences.
Builds and their history use a builder connected to the selected Colima instance.

While creating, deleting, starting, or stopping instances, installing Colima, creating containers, or running local images, the window displays a waiting state and temporarily disables other controls.
The read-only progress log scrolls to the latest output as it arrives. When Docker supplies byte counts, the dialog also shows the current image layer's download progress.
No overall percentage is shown when overall progress cannot be determined. The interface refreshes and becomes interactive again when the operation finishes.

The system tray shows the current instance status, and can open the window, settings, or About, or quit. The current instance is the one the app is using, not necessarily a profile named default. Start and stop instances from the Instances page.
Open **About Colima Desktop** from the sidebar, application menu, or tray. The window has tabs for basic information (including the GitHub link), third-party libraries, and the privacy notice.
Status updates approximately every 30 seconds. The title-bar close button hides the window; Open Colima Desktop in the tray shows that same window. Quitting does not stop Colima. Linux desktops need system tray support.

</details>

### Containers

<details>
<summary>Container management, creation, and resource usage</summary>

For an instance using the Docker runtime, the app reads containers through `docker.sock` in that instance's configuration directory.
Container management is unavailable for other runtimes or when the Socket is unavailable.
The Containers page supports search, a running-only filter, column selection, Compose project grouping, and resource usage charts.
The column menu closes on outside click, focus leaving it, or Escape.
Resize columns by dragging header edges or focusing an edge and using the arrow keys. Widths last for the current app session.
The actions column uses icons with tooltips and stays fixed on the right in narrow windows. The table scrolls with a fixed header, and the more-actions menu supports keyboard use and dark mode.

The image column displays names and tags. If a container records only an image ID, one available tag is shown; `+N` and a tooltip indicate additional tags.
The original tag is not guessed when unknown, and an image without an available name or tag is shown as untagged.
Select the image name for image details. Select the container name to inspect its image, network and ports, mounts, environment variables, and startup command; these settings cannot be edited on the original container.
Environment variable values are hidden by default. CPU weight and memory limits can be updated in place; after saving, the app asks whether to restart.
Resource updates take effect immediately, and restarting a stopped container starts it. Changing memory may also change the combined memory and swap limit.
The app checks the actual settings and displays Docker warnings or unapplied changes. Compose or Kubernetes may override manual changes.

Select Create Container to choose a local image or search public Docker Hub images, select a tag, and pull it.
Docker Engine performs the search, returns at most 25 results, and sends the query to Docker Hub.
The tag list puts `latest` first and sorts other tags by Docker Hub update time, newest first. Tags load in pages; older tags can be loaded on demand, and `latest` is unavailable if absent.
Public image pulls do not use account login and can be affected by connectivity and Docker Hub rate limits.

Set a container name, TCP/UDP port mappings, environment variables, named volumes or host path mounts, and an optional override for the image command. You can create without starting.
Command arguments are separated by line and are not shell-parsed.
The creation screen has tabs for the image, network and ports, mounts, environment variables, and advanced settings.
The final page shows a copyable, read-only Docker command that changes with the settings and targets the selected instance's Socket.
The command contains environment variables: take care when copying or sharing it. The preview uses the local Docker CLI for Docker instances and `colima nerdctl` for containerd instances.

Port mappings and environment variables are managed in lists and checked for format and duplicates.
Ports bind to `127.0.0.1` by default; Docker assigns the host port when left blank. Binding to `0.0.0.0` exposes the port on all network interfaces.
New mounts default to a host path, with named volumes also available. Docker creates missing named volumes; host paths are resolved by the Colima VM and must already be mapped into it.

Run only trusted images: container programs can access their network, environment variables, and mounted data.
Environment variables are stored in Docker's container configuration and are not suitable for secrets.

If creation succeeds but startup fails, the interface displays the container ID so you can inspect or remove it.
You can start, stop, restart, pause, resume, and delete individual containers or perform actions on applicable containers currently displayed in a Compose project.
Deletion requires confirmation; running containers are forcibly stopped.

The namespace filter reads the `io.kubernetes.pod.namespace` container label and shows all containers by default.
Docker containers without this label appear under the no-Kubernetes-namespace category.
The filter does not list containerd namespaces from other runtimes or query Kubernetes clusters outside the Docker Socket.
CPU and memory use come from Docker statistics; charts contain only samples collected while the app runs.
Memory usage is not collected for paused containers, and total memory use is unavailable while any container is paused.

</details>

### Images and Docker Hub

<details>
<summary>Local images and Docker Hub login</summary>

The Images page shows local Docker images for the selected instance. Search by name, tag, or ID, filter, choose columns, inspect details, and create and start a container using an image's default command.
Select Pull image to search public Docker Hub images or enter a repository and tag manually, then pull it into the selected instance without creating a container.
Public pulls do not use Docker Hub account credentials. Use My Hub for private repositories.
Image details include Docker's build history, which may be incomplete and is not the original Dockerfile.
Use **Tag image** on a local row to add a new tag without removing existing tags. Use **Push image** to upload only the selected tag after confirming its destination.
Delete individual image tags after confirmation. Docker may refuse to delete an image still used by a container. Untagged images are deleted by ID.
Status indicators include running and stopped containers. Image size totals count distinct image IDs, so shared layers may be counted more than once and the result does not represent actual disk usage.

Use the account button at the top right to sign in. The app opens Docker's device confirmation page and shows a one-time code. This works on macOS, Linux, and Windows for both Docker and containerd, and does not use the Docker CLI. A Docker ID and personal access token can be used instead if browser sign-in cannot start.
The app opens the browser and returns to the app after authorization.
Sign-in does not change the local Docker CLI configuration. containerd pulls still use temporary guest registry credentials and do not change the VM's registry configuration.
The sign-in is encrypted in the system credential store and restored when the app starts. Signing out removes the saved sign-in.
Docker may automatically create an access token for browser login. Signing out in the app does not revoke it; manage or delete it on the Docker account's personal access token page.

My Hub lists public repositories in that Docker ID's namespace and private repositories the account can access, with search and pagination for repositories and tags.
Select a tag to pull it into the current instance using the login credentials.
My Hub does not list organization namespaces or delete remote images. To push an image, use its row in **Local images**.

</details>

### Volumes

<details>
<summary>Volume management and cloning</summary>

The Volumes page supports search, filters, sorting, column selection, and individual or bulk deletion.
It separately lists host path mounts from running and stopped containers, including source, container, target path, and access mode.
Host path mounts are not Docker volumes and can only be viewed here, not cloned or deleted.
Deleting a volume permanently deletes its data; Docker does not allow deleting a volume referenced by a container.
Status indicators include running and stopped containers. Sizes come from Docker disk-usage statistics and are unavailable when Docker cannot provide them.

Cloning a volume uses a temporary container based on the local `busybox:latest` image and Docker's archive API to copy data into a new local volume.
The app does not download the image or stop containers automatically.
Stop running containers using the source volume before cloning and keep them stopped throughout the copy. Driver options and labels are not copied.
Docker must provide the source volume creation time so the app can detect replacement during the copy.
If copying fails, the new destination volume may contain incomplete data; inspect it before use or deletion.
Archive copying is not a substitute for application-consistent backups of databases and similar applications. To prepare the helper image manually:

```bash
docker --host "unix://$HOME/.colima/default/docker.sock" image pull busybox:latest
```

</details>

## Terminal

<details>
<summary>Local shells, container shells, and logs</summary>

Select Terminal at the bottom right to open the bottom panel. The first opening starts a local login shell in the home directory without requiring Colima or changing the host Docker context.
Use `+` to create local sessions, and switch or close individual sessions on the right.
Collapsing the panel does not end sessions; closing a session or window disconnects the terminal.
The panel supports output search, copying selected text, and clearing scrollback.

On the Containers page, use a running container's more-actions menu and select Open Shell in Terminal.
The app runs `/bin/sh` inside the container through the selected Docker instance's Socket or through Colima's built-in nerdctl wrapper for containerd.
Open container terminals retain their original instance, shown in their tabs, when you switch instances.
Paused or stopped containers cannot open a shell. If the image lacks `/bin/sh`, the operation fails without injecting debugging tools.

For Docker or containerd containers, select View Logs from the more-actions menu to inspect standard output and standard error.
The log window initially shows the latest 1,000 entries and follows live output; load older entries or return to the live view.
Retained logs for stopped containers can also be viewed. History depends on Docker's logging driver and rotation configuration; some drivers do not support reading logs.
Reconnect after a container restart or connection interruption.
Live output and each history read are memory-limited; excessively large individual entries or too many records with the same timestamp produce an error.
Loading history scans retained earlier logs and may take time for large logs.
The log window displays program output and is not an interactive shell.

</details>

## Project structure

The following structure excludes dependencies, build output, and files inside the Colima submodule:

<details>
<summary>Show directory tree</summary>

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

See the [architecture guide](docs/design.md) for process boundaries and service responsibilities.

Colima commands, the Docker API, and terminal processes run in main-process services.
The preload script exposes a typed IPC interface; the renderer enables context isolation and sandboxing and disables Node.js integration.
The interface uses Tailwind CSS and Lucide icons and follows the system's light or dark appearance.
The macOS application shell and package use `src/assets/icon-macos.icns`; direct Electron runs use `src/assets/icon-macos.png`. Update both when changing the macOS icon.
Linux windows, the About panel, and interface branding use `src/assets/icon.png`; the Windows application icon uses `src/assets/icon-windows.ico`.

## Language and single instance

<details>
<summary>Appearance, instance settings, and single-instance behavior</summary>

The interface supports Simplified Chinese (`zh-CN`), Traditional Chinese (`zh-TW`), US English (`en-US`), French (`fr-FR`), and Spanish (`es-ES`).
On first launch, it selects a language from the system locale and falls back to English for unsupported languages.
Use the settings button at the top right to change the language and light, dark, or system appearance. Changes take effect immediately and persist locally.
Packaged macOS applications can also enable launch at login.
In General, you can also enable stopping all running Colima instances when quitting the application. This option is off by default.
Closing a window does not quit the application. If an operation is in progress or an instance cannot be stopped, the application stays open and reports the error.

Settings provide CPU, memory, disk, file mounts, DNS, Docker daemon configuration, and Kubernetes options for the selected instance.
Start the instance once to generate its configuration file. Docker engine and Kubernetes settings appear only when supported by the selected runtime.
Changes are written to the selected instance's Colima configuration while preserving other settings; saving does not stop or start the instance.
Stop and restart it for changes to take effect. Disks can only be expanded.

Docker daemon configuration is a JSON object and replaces the entire Docker configuration when applied; retain the fields you need.
The log-rotation example is illustrative and is not applied automatically. Default logging changes affect only containers created afterward without their own logging configuration.
The app validates JSON syntax only; invalid configuration options may still prevent Docker from starting.
The settings page links to the [Docker daemon configuration documentation](https://docs.docker.com/reference/cli/dockerd/#daemon-configuration-file).
In Docker Engine, use Add to enter HTTP or HTTPS Docker Hub mirror URLs in a dialog, then select entries to remove or reorder them before applying the changes.
The list configures `registry-mirrors` for the selected instance and takes precedence over simultaneous edits to that field in the JSON editor.
Docker profiles without a mirror setting are automatically configured with `https://docker.xuanyuan.me`, `https://docker.1ms.run`, and `https://docker.m.daocloud.io`.
Existing mirror settings and explicit empty lists are preserved. Clear the list and apply to disable the defaults.
New profiles respect any mirror settings or non-Docker runtime in the Colima template. Older Colima versions require an automatic stop and start after initial creation to apply the defaults.
These mirrors are operated by third parties that can observe the requesting IP address and image names; use only providers you trust.
Stop and start the instance to apply it. Docker handles mirror selection and fallback; mirrors do not replace Docker Hub search or sign-in.
When creating a container, choose manual Docker Hub image entry to pull a known repository and tag without searching Docker Hub or loading its tag list.

File mounts use a JSON array: `null` means no mounts, while an empty array means a writable mount of the user home directory.
If another program modifies the configuration during editing, reload it before applying changes.

The Builders page uses Docker Buildx to view and switch the default builder.
When a version of Colima supporting models uses the Docker runtime and a krunkit VM on Apple Silicon, you can select the `colima model` runner; the setting is hidden otherwise.
This does not install a runner or enable a host TCP service. Proxy settings must be managed directly in the Colima configuration.

Only one Colima Desktop instance can run per system user, even with different user-data directories.
Starting it again restores and focuses the existing window; on macOS, if no window is open, it opens a new one.

</details>

## Colima upstream

`vendor/colima` is a Git submodule tracking Colima's `main` branch.
The project records a verified upstream commit; it does not automatically update, build, or use the submodule's binaries at runtime.
The locally installed Colima version can differ from that commit.

To update and review the local upstream reference:

```bash
git submodule update --init --remote vendor/colima
git diff --submodule
```

## Development and testing

`npm start` runs TypeScript checks and builds the Electron main process, preload script, and React interface. Development mode supports hot reload:

```bash
npm run dev
npm run typecheck
npm run build
```

On macOS, `npm start` and `npm run dev` use a dedicated Electron app shell with a native icon to avoid displaying the default icon during startup and exit.
The first launch creates a cache in `.cache/electron-runtime` without modifying the original Electron installation. You can delete the cache after closing the app; it will be recreated on the next launch.

### Packaging

Install Node.js 22.12 or later and run `npm ci` on the target operating system.
To build and package for that system, use:

```bash
npm run package
```

You can instead use `npm run package:macos`, `npm run package:linux`, or `npm run package:windows`.
Each command must run on its named operating system and builds for the architecture of the installed Node.js.
Packages are placed in new directories under `release/`, without overwriting earlier builds.

The all-platform command uses GitHub Actions to build and download macOS and Linux packages
for arm64 and x64, and a Windows x64 package:

```bash
npm run package:all
```

Published macOS builds are Developer ID signed and notarized. A build without signing credentials uses an ad hoc signature and is not notarized. GitHub Actions Windows builds are unsigned and include the Visual Studio VC++ runtime DLLs.
Windows installs Colima inside an Ubuntu WSL 2 distribution and bridges its Docker socket to localhost. Start that distribution before the first detection, and see the user guide for the apt, KVM, and first-start requirements. macOS and Linux still use the Unix socket directly.
Run `npm run package:windows:ci` to build only the Windows app on GitHub Actions.
See the [build and packaging guide](docs/packaging.md) for signing, notarization, GitHub Actions setup,
and Linux desktop entry instructions.

Run tests with:

```bash
npm test
```

Tests use mock commands and Docker Sockets and do not start or modify real Colima instances.
In an environment with a graphical desktop, run the following to test real Electron windows, terminal sessions, language persistence, and single-instance behavior.
First close any Colima Desktop app running for the current user.

```bash
COLIMA_DESKTOP_E2E=1 npm test
```

## License

This project is licensed under the [MIT License](LICENSE). The Colima submodule retains its own license and copyright notices.
