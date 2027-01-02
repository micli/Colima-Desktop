# Colima Desktop user manual

English | [简体中文](user-manual.zh-CN.md)

This manual describes the macOS app in the English (US) interface. Screenshots were taken from Colima Desktop 1.4.0 on macOS, with a running Docker instance named `default`. Example images are `nginx`, `busybox`, `postgres`, and `python`. Button names below match that interface.

The same controls are available in 简体中文, 繁體中文, Français, and Español. Choose the language in **Settings > General**. Light, dark, and system appearance are on the same page.

Colima Desktop is a graphical front end for [Colima](https://colima.run/). It is not an official Colima product. Each Colima instance is a separate virtual machine with its own runtime and container data. Containers, images, volumes, and builds always apply to the instance shown in the title bar as **Current instance**.

## Install and open the app

Colima Desktop runs on macOS, Linux, and Windows. On macOS and Linux, missing Lima, Docker CLI, and, when required, QEMU dependencies are installed through Homebrew. The app does not install Homebrew and does not use sudo. Native-architecture VZ virtual machines on macOS 13 or later do not need QEMU. QEMU virtual machines and cross-architecture guests do.

On Windows, Colima runs inside WSL. Commands use the default distribution, or the distribution named by `COLIMA_WSL_DISTRO`. The guest Docker socket is bridged to the Windows process.

Installing Colima or Buildx does not create or start a virtual machine. The first start of an instance may download a VM image. Platform requirements are in the [Colima installation documentation](https://colima.run/docs/installation/).

Open the app from the Applications folder or the Dock. The title-bar close button hides the window. It does not quit the app and does not stop Colima. Open the window again from the Dock or from **Open Colima Desktop** in the tray.

The sidebar lists component versions. A Docker instance shows Colima and Buildx. A running containerd instance shows Colima and the containerd server version. If a listed component is missing, use the install button in the sidebar, or open **Settings > Software updates** and choose **Install latest Colima**. The managed Colima binary is stored in the application data directory. It does not replace a system Colima installation and does not change `PATH`.

## Workspace

The title bar shows the selected instance name, runtime, and status. The gear button opens Settings. The person button opens the Docker Hub account dialog. Until you sign in, it is a generic user icon. After you sign in, it shows the account initial and a signed-in mark.

The sidebar has five pages:

| Page | What it manages |
| --- | --- |
| **Colima instances** | Create, start, stop, select, and delete local virtual machines |
| **Containers** | Running and stopped containers in the selected instance |
| **Images** | Local images, Docker Hub search, and My Hub |
| **Volumes** | Named volumes and host path mounts |
| **Builds** | Dockerfile builds and build history |

**Terminal** at the bottom right opens a local shell or a shell inside a running container. It does not require Colima to be running for a local shell.

![Colima instances page, with the default instance running](images/user-manual/01-instances.png)

Scheduled refresh updates instances, containers, images, volumes, and build history in place. The current list stays visible until new data arrives. A failed refresh keeps the last successful list.

## Colima instances

Each row is one local Colima profile. The overview above the table shows the current instance, how many instances are running, and the CPU, memory, and disk in use by running instances.

### Create an instance

1. On **Colima instances**, select **Create instance**.
2. Enter a name. Use up to 52 lowercase letters, numbers, and hyphens. The name must start and end with a letter or number. The name `colima` and the `colima-` prefix are reserved.
3. Choose the runtime. **docker** is the default. **containerd** is the other supported runtime. Incus is not supported. The runtime cannot be changed later; delete the instance to use a different runtime.
4. Set **CPU count**, **Memory (GiB)**, and **Disk (GiB)**. These values are saved when the instance is created. Disk size can only be increased later.
5. Select **Create and start**.

![Create instance dialog with the Docker runtime selected](images/user-manual/03-create-instance-docker.png)

![The same dialog with containerd selected](images/user-manual/04-create-instance-containerd.png)

Creation installs Colima if it is missing and checks Lima and QEMU requirements. Docker needs the Docker CLI. containerd uses `colima nerdctl` and does not need the Docker CLI or Buildx. The first start can take several minutes while a VM image downloads. A progress dialog stays open until the operation finishes. Success notices clear on their own. Errors stay visible.

An existing instance with the same name may reuse previously retained data. Creating an instance does not by itself change the host Docker context, but Colima may change that context when an instance starts.

### Select, start, and stop

Select **Use** on a row to make that instance the current one. The current row shows **Current** instead. Containers, images, volumes, builds, and instance settings then use that instance. Open container terminals and log sessions stay attached to the instance they were opened on; they do not move when you switch.

Select **Start** or **Stop** on the row. Stopping does not delete containers, images, or volumes. Start and stop are available only on this page, not from the tray.

The app selects `default` again after it restarts.

### Delete an instance

Stop the instance first. The delete button stays disabled while the instance is running. Deletion permanently removes the virtual machine, its configuration, and its containers, images, and volumes. Files in host mount directories are not deleted. Back up anything you need before you confirm.

Existing Incus instances can be stopped or deleted. The app will not start them and will not manage their containers.

The bottom of the page links to official Colima documentation for managing instances, resources and configuration, runtimes and data, and FAQ and troubleshooting. Those links open in the browser.

## Images

Open **Images**. The page has two tabs: **Local** and **My Hub**. The storage line counts shared layers more than once, so it is a reference total, not a unique disk measurement. Search by name, tag, or ID. The filter can limit the list to images referenced by containers or not referenced by containers.

![Local images, including nginx, python, postgres, busybox, and a built image](images/user-manual/14-images.png)

A green dot means at least one container references that image. Row actions, from left to right, are **Run**, **Image details**, **Tag image**, **Push image**, and **Delete**. Docker may refuse to delete an image that a container still uses.

### Pull a public image

**Pull image** downloads a public Docker Hub image into the selected instance. It does not create a container. Private images use **My Hub** instead.

1. Select **Pull image**.
2. Search Docker Hub, for example `nginx`, or turn on **Enter a Docker Hub image manually** and type a repository and tag such as `nginx` and `1.27-alpine`.
3. Select a result. Official images are marked **Official image**.
4. Choose a tag. `latest` is listed first when it exists. Other tags are ordered by update time, newest first. Older tags can be loaded on demand.
5. Select **Pull image**.

![Search results for the public nginx image](images/user-manual/15-pull-image.png)

The search term is sent to Docker Hub. At most 25 results are shown. Pulls use the registry mirrors configured for the selected instance. Search and sign-in still contact Docker Hub. Run only images you trust.

### View image properties

**Image details** shows the image ID, tags, creation time, size, platform, and build history. History is newest first. Docker history can be incomplete and is not the original Dockerfile. Long commands wrap to the dialog width.

![Image details for nginx:1.27-alpine](images/user-manual/16-image-details.png)

### Tag an image

**Tag image** adds another name without removing existing tags. The app does not overwrite a local tag that already points to a different image. If you omit the tag, Docker uses `latest`.

Examples: `demo/nginx:manual` or `registry.example.com/team/app:v2`.

![Tag dialog for nginx:1.27-alpine](images/user-manual/17-tag-image.png)

### Push an image

**Push image** uploads one tag. Enter the destination, such as `demo/nginx:manual` or `team/app:latest`. If the selected image does not already have that tag, the app adds it and then pushes only that tag. Existing local tags stay in place. An untagged image can be pushed after a destination is entered. A push can update a tag that already exists in the destination registry.

![Push dialog with a destination entered](images/user-manual/18-push-image.png)

A push to Docker Hub uses the account signed in to the app when one is available. Other registries use the local Docker CLI credentials. For a private registry, run `docker login registry.example.com` first if the CLI is not already signed in. containerd pushes use the selected instance's nerdctl credentials.

### Run a container from an image

**Run** opens the same dialog as **Create container**, with the selected local image fixed by image ID. Configure ports, environment, mounts, and an optional command, then start the container. Clear **Start container after creation** to create it without starting it. If creation fails, the dialog keeps the values so they can be corrected.

### My Hub

**My Hub** lists repositories in the signed-in Docker ID namespace, including accessible private repositories. Until you sign in, the tab asks you to sign in.

![My Hub before sign-in](images/user-manual/19-my-hub.png)

After sign-in, search repositories, open **View tags**, and select **Pull**. Pulls require the selected instance to be running. Public images that do not need an account can still be pulled from **Pull image** without signing in.

## Containers

Open **Containers**. The page lists running and stopped containers for the selected instance, including resource totals. **Show charts** expands CPU and memory charts. Search matches container names, images, and Compose projects. **Only show running containers** hides the others. **Choose columns** shows or hides ID, CPU, start time, and namespace. Column widths last for the current app session.

For Docker, a namespace menu can limit the list. containerd management uses the selected instance's `default` namespace only. It does not include Kubernetes's `k8s.io` namespace.

![Containers created from busybox, python, postgres, and nginx](images/user-manual/05-containers.png)

Select a container name to open its properties. Select the image name to open image details. The action icons stop or start the container, open more actions, or delete it. Deleting a running container force-stops it first. The app asks you to confirm deletion.

The more-actions menu includes **Start**, **Stop**, **Restart**, **Pause**, **Unpause**, **Open shell in terminal**, and **View logs**. Items that do not apply to the current state are disabled. Pause and unpause require a running container. Compose or Kubernetes may overwrite manual resource changes; change those containers in their source configuration.

### Create a container

Select **Create container**. Docker Hub search and pulls need a network connection.

On **Image**:

1. Choose **Local images** or **Public Docker Hub images**.
2. Select an image, such as `nginx:1.27-alpine`, or search Docker Hub and pick a tag.
3. Optionally enter a container name. Leave it blank for an automatic name.
4. Leave **Start container after creation** selected to start immediately, or clear it to create a stopped container.

![Create container with a local nginx image selected](images/user-manual/38-create-container.png)

On **Network & ports**, select **Add port**. The host address defaults to `127.0.0.1`, which accepts connections only on the local machine. `0.0.0.0` publishes the port on all interfaces. Leave the host port blank for Docker to choose one. Set the container port, for example `80` for nginx or `5432` for postgres, and choose TCP or UDP.

![Port mapping editor](images/user-manual/39-add-port.png)

![A saved mapping from host port 8080 to container port 80](images/user-manual/40-container-ports.png)

On **Mounts**, select **Add mount**.

* **Named volume** uses a Docker or containerd volume. A missing named volume is created. Example: source `manual-pgdata`, container path `/var/lib/postgresql/data`.
* **Host path** bind-mounts a directory. The path is resolved inside the Colima VM and must already be shared into that VM. Use the folder button to choose a path, or type one. Turn on **Read only** when the container should not write to it.

![A named volume added in the create dialog](images/user-manual/41-container-mounts.png)

On **Environment variables**, add names and values one pair at a time. Do not put secrets here if the container definition will be copied or shared. On **Advanced**, enter an optional command override, one argument per line. Arguments are not parsed by a shell. Leave the field empty to use the image default.

**Create command** shows the Docker command for the current settings. It can include environment variables and the local socket path. Copy it only if you are comfortable sharing those values.

![Command preview for the nginx container settings](images/user-manual/42-create-command.png)

Select **Create container** or **Run**. Errors leave the dialog open.

### View and change startup settings

Open the container name. The properties dialog has tabs for the image, network and ports, mounts, environment variables, the startup command, and resources.

![Container properties for manual-nginx](images/user-manual/06-container-properties.png)

**Network & ports** shows the network mode, connected networks, and published ports.

![Published ports for the nginx container](images/user-manual/07-container-properties-network.png)

**Mounts** shows each source, the path inside the container, and whether it is read-only.

![Host path mount shown on the container](images/user-manual/08-container-properties-mounts.png)

Environment variable values are hidden until you select **Show values**. They may contain sensitive information.

**Edit container configuration** changes the name, network, ports, mounts, environment, entrypoint, command, and working directory. **Apply and start** stops the container and starts it again with the new settings, under the name you entered. No backup container is kept. Mounted volumes are reused. Data that existed only in the container writable layer is not kept. CPU and memory are not changed by this dialog.

![Edit container configuration](images/user-manual/10-edit-container-configuration.png)

**Resources** updates CPU shares and the memory limit in place. CPU shares of `0` means the default. A memory limit of `0` means unlimited. After a successful save, the app asks whether to restart. Restarting also starts a stopped container. Some Docker versions cannot reset a value to `0`; the dialog shows the value Docker actually applied. containerd can edit these limits only when nerdctl supports the update flags.

![In-place CPU and memory settings](images/user-manual/09-container-properties-resources.png)

### View logs

From the more-actions menu, select **View logs**. The dialog shows stdout and stderr. **Live logs** follows new output. **Load earlier logs** pages backward through retained history. **Auto-scroll** keeps the latest line in view. History depends on the logging driver and rotation settings. Stopped containers can still have logs when the driver retained them. If the stream ends, select **Reconnect** after the container is running again.

![Live logs for the nginx container, including one HTTP request](images/user-manual/11-container-logs.png)

Docker log history is read with a full tail and paged locally, because some file-based drivers apply `tail` before `until`. containerd log history is requested through the cursor's second and then filtered locally, because nerdctl truncates `--until` to whole seconds.

### Open a shell

From the more-actions menu of a running container, select **Open shell in terminal**. The app starts an interactive `/bin/sh` when the image provides it. Docker uses the local Docker CLI. containerd uses Colima's nerdctl wrapper. The session appears in the terminal panel at the bottom, labeled with the container name. A missing shell exits immediately; the panel reports the exit code.

![Interactive shell in the nginx container](images/user-manual/12-container-shell.png)

The local shell is separate. Select **Terminal**, then **+** (**New local terminal**). That shell is a login shell on the Mac. It does not enter the virtual machine or a container. Search, copy, and clear controls sit beside the session tabs. Closing a tab ends that session. Switching Colima instances does not move an open terminal or log session.

![Local shell tab next to a container shell](images/user-manual/13-local-terminal.png)

## Volumes

Open **Volumes**. The page has two kinds of storage.

**Volumes** are named volumes managed by Docker or containerd. They live inside the selected instance. A row shows the containers that reference the volume, their state, and the path inside the container. Select a container name to open its properties. A 64-character hexadecimal name is marked **Anonymous**. Labels, including a Compose project, are shown in the details dialog. Sizes load separately. If an older nerdctl build has no volume size support, the list still works and size is shown as unavailable.

**Host path mounts** are bind mounts from running and stopped containers. The source path is resolved inside the Colima VM. These rows are view-only. They are not volumes you can delete from this page. The host directory itself is not removed when a container or instance is deleted.

![A named volume used by postgres, and a read-only host path used by nginx](images/user-manual/21-volumes.png)

Docker also shows creation time, driver, scope, and driver options. Cloning is Docker-only. It requires a local `busybox:latest` image. Stop every running container that uses the source volume and leave those containers stopped during the copy. An incomplete destination volume can remain after a failure. Cloning is not a consistent backup for a database.

### Create a volume

Select **New volume**, enter a name, and confirm. The volume is created in the selected instance. Attach it later from **Create container** or **Edit container configuration** by choosing **Named volume** and entering that name as the source.

![Create volume dialog](images/user-manual/23-create-volume.png)

Select the volume name for details, including the mountpoint inside the VM. That path is not a path on the Mac.

![Volume details for manual-pgdata](images/user-manual/22-volume-details.png)

A volume referenced by a container cannot be deleted. The row names the containers that block deletion. **Delete unused** asks for confirmation and then deletes unreferenced volumes one by one. It does not force-remove a volume that a container starts using during the operation.

To mount a host directory, the directory must already be shared into the VM. Default Colima sharing includes the home directory. Other paths are added under **Settings > Resources > File sharing**. After changing mounts, stop and start the instance. Then add a **Host path** mount on the container, with an absolute container path such as `/usr/share/nginx/html`.

## Builds

Open **Builds**. The page shows the builder used for new builds and for history. Docker uses Buildx and a builder attached to the selected instance's Docker socket. containerd uses BuildKit inside the VM and loads the image into the same `default` namespace. History for containerd includes only builds started in this app. Deleting a containerd history record does not delete the image.

![Build history for an image built from a Dockerfile](images/user-manual/24-builds.png)

The image name and tag appear when an output digest matches a local image in the selected instance. Otherwise those columns show a dash. The column picker can show the original build name. Buildx history does not identify an author, so there is no author column and no "my builds" filter. Select a successful build's image-name link to open **Images** filtered to that name and tag.

### Build from a Dockerfile

The selected instance must be running, and the build service must be ready. If it is still starting, the page checks again automatically.

1. Select **New build**.
2. Select **Choose Dockerfile**. The parent directory becomes the build context. Put a `.dockerignore` there to exclude files. For containerd, the Dockerfile must be readable at the same path inside the VM, so choose a directory that is already mounted.
3. Choose `linux/arm64` or `linux/amd64`.
4. Enter an image name and tag. Both are required to build. They are not required to check the file.
5. Optionally open **Build arguments** and add Dockerfile `ARG` names and values, for example `PIP_INDEX_URL` and `https://pypi.org/simple`. Do not enter passwords or tokens. Buildx can keep arguments in build records. Up to 20 arguments are accepted. They apply to both checks and builds.
6. Select **Check Dockerfile** to run Buildx checks without producing an image. This check is not available for containerd. Checks still fetch base-image metadata.
7. Select **Build image**. Output streams into the dialog. The action buttons stay at the bottom. A successful image is loaded into the selected instance, and history refreshes.

![New build dialog before a Dockerfile is chosen](images/user-manual/25-new-build.png)

![Build arguments tab](images/user-manual/26-build-arguments.png)

If a Docker Hub metadata request fails, checks and builds try the instance's other configured registry mirrors, then connect directly to Docker Hub. Each switch is printed in the output. This uses a temporary BuildKit source policy. It does not edit the Dockerfile, change the builder, or restart the instance. Other registries and build-step errors are not retried.

Cancel stops the running check or build. For containerd, cancellation stops that build's transient systemd unit inside the guest.

In **Settings > Builders**, leave **Automatic (recommended)** or choose another compatible builder with **Use in app**, then **Apply**. The preference is saved per Colima instance. It does not change the Docker CLI context or the Buildx command-line default. Named Docker-context builders are invoked with `--context`. Other compatible builders use `--host`. Every build passes `--builder` explicitly.

![Builder preference for the selected instance](images/user-manual/32-settings-builders.png)

## Settings

Open the gear button. Language and theme apply immediately and are stored on this computer. Other pages apply to the selected Colima instance. Select **Apply**, then stop and start that instance before those changes take effect. If another program changes the instance file, reload settings before saving. Closing settings with unsaved changes asks whether to discard them.

![General settings: login behavior, language, and theme](images/user-manual/27-settings-general.png)

**Start Colima Desktop when you sign in** launches the app at login. **Stop all running Colima instances when quitting Colima Desktop** stops every running instance during quit. If that stop fails, the app stays open. With the box cleared, quitting leaves instances running.

### Resources

**Resource allocation** sets CPU count, memory, and disk for the selected instance. Disk size can only increase.

![Resource allocation](images/user-manual/28-settings-resources.png)

**File sharing** edits Colima's mounts JSON array. `null` means no mounts. An empty array mounts the home directory writable. Paths cannot contain spaces.

![File sharing mounts](images/user-manual/29-settings-file-sharing.png)

**Network** sets DNS servers, one IPv4 or IPv6 address per line. Leave it empty to use Colima's default.

![DNS settings](images/user-manual/30-settings-network.png)

Start the instance at least once before these pages can read its configuration. Some pages appear only for a supported runtime.

### Docker Engine

This page is shown for Docker instances. The editor replaces the entire Docker daemon configuration when you apply it. Keep fields you still need. The value must be a JSON object with double quotes, no comments, and no trailing commas. The app checks JSON syntax only. An invalid option can still prevent Docker from starting. `{}` means no extra options.

Registry mirrors can also be added, removed, and reordered in the list below the editor, up to 20 URLs. If both the JSON `registry-mirrors` field and the list are edited, the list wins. Docker tries mirrors first. Search and sign-in still require Docker Hub. An instance with no mirrors is given default third-party mirrors; confirm that you trust those operators. Clear the list to disable mirrors. Restart the instance after a change.

![Docker Engine configuration, including registry mirrors](images/user-manual/31-settings-engine.png)

The log-size example is not applied automatically. Merge it into the configuration above if you want it. It affects new containers that do not set their own logging options.

### Kubernetes and updates

**Kubernetes** starts or stops Kubernetes with the selected instance after you apply the change and restart the instance. The app does not manage containers in the Kubernetes namespace.

![Kubernetes checkbox](images/user-manual/33-settings-kubernetes.png)

**Software updates** installs or updates the app-managed Colima binary and can install Docker Buildx and missing runtime dependencies. Those downloads are not automatic later. If the Docker CLI already has a Buildx plugin that the app does not manage, the app keeps it.

![Software updates](images/user-manual/34-settings-updates.png)

An **AI** page appears only when the selected instance exposes a Colima model runner. It chooses the runner used by `colima model`. Saving it does not install the runner or enable a host TCP service. Restart the instance after applying.

## Sign in to Docker Hub

Select the person icon in the title bar, or **Sign in to Docker Hub** on **My Hub**.

Select **Sign in**. The app opens Docker's device confirmation page and shows a one-time code. Confirm that code in the browser. This works on macOS, Linux, and Windows, for Docker and containerd. It does not use the Docker CLI. If browser sign-in cannot start, choose **Use a personal access token** and enter a Docker ID and token. The token is not written to app settings.

![Docker Hub sign-in dialog](images/user-manual/20-hub-sign-in.png)

The app encrypts the sign-in in the system credential store and restores it the next time it starts. **Sign out** removes that saved sign-in. It does not revoke an access token Docker may have created. Manage that token in the Docker account.

After sign-in, the title-bar button shows the account initial. Pushes to Docker Hub can use that account. **My Hub** can then list repositories and pull tags.

## Menu bar and tray

On macOS, the application menu includes standard edit and window commands, **About Colima Desktop**, and **Quit Colima Desktop**. **Close Window** hides the window.

The tray icon follows the selected instance, not necessarily a profile named `default`. The menu shows that instance and its status, then:

* **Open Colima Desktop** — shows the existing window
* **Settings** — opens Settings
* **About Colima Desktop**
* **Quit Colima Desktop** — exits the app

The tray cannot start or stop an instance. Quitting does not stop Colima unless **Stop all running Colima instances when quitting Colima Desktop** is selected. Linux desktops need system tray support for the tray icon to appear.

## About

**About Colima Desktop** is at the bottom of the sidebar, in the application menu, and in the tray. **Basic information** shows the version, a short description, the project repository, and one user-manual link. Simplified Chinese opens the Chinese manual; every other language opens the English manual. **Third-party libraries** lists direct runtime dependencies, Electron, and Tailwind CSS. **Privacy notice** is the in-app summary of local storage, network use, telemetry, and sensitive container data.

![About dialog](images/user-manual/36-about.png)

![In-app privacy notice](images/user-manual/37-about-privacy.png)

## Troubleshooting

* A dependency will not install: confirm Homebrew is installed and can reach the network, or install the missing tool yourself and try again.
* Containers or images are missing: confirm the title bar shows the intended instance and that it is running. For containerd, confirm the workload is in the `default` namespace.
* A container cannot see a host directory: add that directory under **Settings > Resources > File sharing**, restart the instance, and mount it as a **Host path**.
* Saved instance settings have no effect: stop and start the selected instance.
* Logs are empty or cannot be read: check the logging driver and rotation settings, then reconnect.
* A shell exits immediately: the image may not include `/bin/sh`, or the container may have stopped.
* A build cannot read the Dockerfile on containerd: choose a Dockerfile in a directory mounted at the same path in the VM.

Shorter operational notes are in the [user guide](usage.md). Implementation notes are in [Architecture and design](design.md).

## Privacy notice

This notice describes what the current version of Colima Desktop does with information on the local machine and on the network. It is the same notice shown in **About Colima Desktop > Privacy notice**, with the operational detail behind each statement.

Language and appearance preferences are stored locally on this computer. Docker Hub sign-in is encrypted in the system credential store and restored when the app starts. It is not written to the app's settings file. Signing out removes the saved sign-in. It does not revoke an access token that Docker may have created during browser sign-in. Colima, Docker or containerd, and the app keep instance configuration, container data, images, volumes, and logs on the local machine. Deleting an instance removes that instance's virtual-machine data. It does not remove files in host directories that were mounted into the VM.

Installing or updating Colima contacts GitHub to download a release. Searching Docker Hub, listing tags, and pulling or pushing images contact Docker Hub or the registry named in the image reference. The search text you type is sent to Docker Hub. Configured registry mirrors, including default third-party mirrors used when an instance has none, receive image requests and can observe network information such as an IP address. Colima may download virtual-machine images and other guest resources from its providers. Those providers can receive the same kind of network information. The app does not install Homebrew and does not ask for a sudo password.

The current version does not implement its own telemetry or analytics. Third-party services, registry operators, and programs inside containers have their own privacy policies and their own network behavior. A container can open outbound connections even when the app itself is idle.

Container environment variables, terminal output, logs, and the **Create command** preview may contain sensitive information. Environment values are hidden until you choose to show them. Review them before copying or sharing. Build arguments can be retained in build records; do not put passwords or tokens in them. The app does not use container environment variables as a secret store.
