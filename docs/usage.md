# User guide

English | [简体中文](usage.zh-CN.md)

For an illustrated walkthrough of the macOS English interface, see the [user manual](user-manual.md).

## Installation and startup

Colima Desktop targets macOS, Linux, and Windows and requires Node.js 22.12 or later.
To run from source:

```bash
git clone --recurse-submodules https://github.com/micli/Colima-Desktop.git
cd Colima-Desktop
npm ci
npm start
```

The sidebar shows the Colima version, Buildx for Docker instances, and the server version for the selected running containerd instance. Use the install button if a listed component is missing, or update components from the Updates settings page.
Select **About** below the Colima Desktop version in the sidebar for application information.
The app checks for Lima and the Docker CLI, and for QEMU when required. On macOS and Linux, missing dependencies are installed through Homebrew.
The app does not install Homebrew or use sudo.
On Windows, Colima runs inside WSL. Installation and later Colima commands use the default distribution, or `COLIMA_WSL_DISTRO` when that variable names an existing or installable distribution. Prepare an Ubuntu WSL 2 distribution before installing, and leave it able to reach both apt and GitHub. The installer enters that distribution as root, uses apt for QEMU and, for Docker, the Docker CLI and Buildx, then installs Lima and Colima from official Linux archives. It disables the guest Docker service so it does not compete with the Colima VM. A containerd instance does not install the Docker CLI. The guest Docker socket is bridged to the Windows process. The bridge uses `127.0.0.1` when WSL forwards it, and otherwise the WSL virtual address. macOS and Linux still pass the Unix socket path directly to Docker.
Start the WSL distribution once before the first detection. A cold start can exceed the check timeout; choose **Check again** after WSL is running. If the sidebar says Colima is not installed, use **Install latest Colima** or create the instance. Creating an instance also installs only the dependencies that runtime needs. The first start downloads a VM image and can take several minutes. If creation reports that the new instance could not be selected, refresh the list and select it; the VM may already be running.
Linux also needs a working virtualization environment; KVM acceleration may require hardware virtualization and user access to `/dev/kvm`. WSL likewise needs nested virtualization so QEMU can use KVM.
Native-architecture VZ virtual machines on macOS 13 or later do not require QEMU, but QEMU VMs and cross-architecture VMs do.

Installing components does not create or start an instance. The first instance start may download a VM image.
See the [Colima installation documentation](https://colima.run/docs/installation/) for platform requirements.

## Manage instances

1. On the Instances page, create and start an instance. Choose Docker (the default) or containerd, and set the CPU count, memory, and disk size. You cannot change its runtime without deleting the instance, and the disk can only be increased later. Incus is not supported. Existing Incus instances can be stopped or deleted, but the app will not start them or manage their containers.
2. Select an instance in the list. The title bar and overview show only the name, runtime, and status of an instance that exists in the list. When none exists, both say there is no instance instead of showing an uncreated `default` as stopped. Start, stop, and switch instances only on the Instances page. Containers, images, volumes, and builds use the selected instance.
3. Stop an instance when you no longer need it. Stopping does not delete its data.
4. Before deleting an instance, stop it and back up its data. Deletion permanently removes the VM, configuration, containers, images, and volumes, but not files in host mount directories.

Creating an instance installs Colima if missing and checks Lima and the VM's QEMU requirements. Docker needs the Docker CLI. Containerd uses `colima nerdctl` and does not need the Docker CLI or Buildx.

Success notices clear automatically without moving the page content. Errors remain visible.
The selection returns to `default` when the application restarts. Switching instances does not change the host Docker context, but Colima may change it when starting an instance.
The Containers, Images, Volumes, and Builds pages support Docker and containerd. Containerd operations use the selected instance's `default` namespace; they do not include Kubernetes's `k8s.io` namespace. Both runtimes support logs, metrics, and Docker Hub image search and pulls. Select a container name to view its properties; editing resource limits on containerd requires a nerdctl version that supports the update flags.

Container properties has **Edit container configuration** for the name, network, published ports, mounts, environment, entrypoint, command, and working directory. Applying stops that container and starts it again with the new startup settings under the name you enter. No backup container is kept, and no extra result dialog is shown. Mounted volumes are reused; data that was only in the container writable layer is not kept. CPU and memory can still be updated in place, with an optional restart. Change Compose or Kubernetes containers in their source configuration instead.
The tray shows the status of the instance the app is currently using. It does not start or stop instances. That instance is the selected profile, not necessarily one named default. The title-bar close button hides the window instead of destroying it. Open Colima Desktop in the tray shows that same window again. Quitting from the tray exits the app and does not stop Colima.
Linux desktop environments need system tray support.

## Manage containers and images

Scheduled refreshes update instances, containers, images, volumes, and build history in place. The current list stays visible until new data arrives, and a failed refresh keeps the last successful list instead of reloading the page.
On the Containers page, search and filter containers, inspect their configuration and resource usage, or start, stop, restart, pause, resume, and delete them.
Running containers are forcibly stopped when deleted.
CPU weight and memory limits can be updated in place; Compose or Kubernetes may override these changes.

Select Create Container to use a local image or search public Docker Hub images, then set ports, environment variables, mounts, and the command.
Ports bind to `127.0.0.1` by default; binding to `0.0.0.0` exposes the port on all network interfaces.
Host paths must already be mapped into the Colima VM. Command arguments are separated by line and are not parsed by a shell.
The creation screen provides a copyable Docker command that may contain environment variables, so take care when sharing it.
Container configuration environment variables are not suitable for secrets. Run only trusted images.

The Images page lets you inspect, run, and delete local images.
**Run** opens the same configuration dialog as **Create container**, with the selected local image fixed by image ID. Configure port mappings, environment variables, named volumes or bind mounts (including read-only mounts), and an optional command override; the command preview uses the current instance. Containers start by default, or you can clear **Start after creation** to only create one. Errors leave the settings in the dialog for correction and retry.
Docker may reject deletion of images still used by containers.
Image details show the image's build history. Long commands wrap to fit the dialog; repeated horizontal whitespace is collapsed for display while original line breaks and command text are retained.
In a local image row, select **Tag image** to add a reference such as `my-team/app:v2` or `registry.example.com/my-team/app:v2`.
The original tags stay in place, and the app does not overwrite a local tag that points to another image.
Select **Push image** and enter a destination such as `micl/nginx:latest`. If that tag is not already on the selected image, the app adds it first, then uploads only that tag. Existing tags stay in place. An untagged image can be pushed once a destination is entered.
Pushes to Docker Hub use the app's signed-in account when available; other pushes use the local Docker CLI's credentials.
For a private registry, run `docker login registry.example.com` first if needed.
Use the account button to sign in to Docker Hub, then browse repositories and tags and pull images from My Hub. Until you sign in, the button is a generic user icon; after signing in, it shows the account initial and a signed-in mark. Sign-in opens Docker's device confirmation page and shows the one-time code in the app. It works on macOS, Linux, and Windows for both Docker and containerd, and does not use the Docker CLI. A Docker ID and personal access token can be used instead if browser sign-in cannot start.
The sign-in is encrypted in the system credential store and restored when the app starts. It is not written to app settings. Signing out removes the saved sign-in. It does not revoke access tokens Docker may have created.

## Volumes, builds, and terminal

The Volumes page lists named volumes and host path mounts for the selected Docker or containerd instance.
Containerd volumes are limited to that instance's `default` namespace. A volume row shows the containers that reference it, their state, and the path inside the container. Select a container name to open its properties.
Labels, including the Compose project, are shown. A 64-character hexadecimal name is marked anonymous.
Sizes load separately. Older nerdctl builds without volume size support still list volumes, with size shown as unavailable.
Create a volume by name. Deleting a referenced volume is disabled; the row names the containers that block deletion. Delete unused volumes only after confirming the listed names and reclaimable size. The app deletes those names one by one and does not force-remove a volume that a container starts using.
Docker also shows creation time, driver, scope, and driver options. Cloning is Docker-only and requires the local `busybox:latest` image. Running containers using the source volume must be stopped before copying and remain stopped.
An incomplete destination volume may remain after a failure; cloning is not a consistent backup for databases or similar applications. Mountpoints are paths inside the Colima VM.

The Builds page shows the active Colima instance and the builder it uses for new builds and history.
New builds require a running instance and a ready build service. Docker uses Buildx. Containerd uses the VM's BuildKit and loads the image into the same `default` namespace. Select a Dockerfile in a directory mounted at the same path in the VM. The app stores only its own containerd build history; deleting these records does not remove images. Buildx Dockerfile checks are not available for containerd.
If either is still starting, the Builds page checks again automatically. An empty history does not prevent a new build.
The app automatically uses a built-in builder connected to the instance's Docker socket. In **Settings > Builders**, you can choose an existing compatible builder or return to **Automatic**.
This preference is saved per Colima instance and does not change the Docker CLI context or the Buildx command-line default.
Build history shows image names and tags when an output digest matches an image in the selected Colima instance.
If no local image matches, the image columns show a dash. Use the column picker to show the original build name.
Buildx history does not identify the author, so the table does not show an author column or a "my builds" filter. Select a successful build's image-name link, or the image link in the success message, to open Local images filtered to that exact name and tag. The matching row is focused for subsequent tagging or pushing; clear the search to show other images.

Select **New build** and choose a Dockerfile. Its parent directory becomes the build context, so place a `.dockerignore` there to exclude files from the build.
Choose `linux/arm64` or `linux/amd64`. **Check Dockerfile** runs Buildx checks without building an image. An image name and tag are required only when building.
Checks still fetch base-image metadata. If a Docker Hub metadata request fails, checks and builds retry the instance's other configured registry mirrors, then connect directly to Docker Hub. Each switch appears in the output. This uses a temporary BuildKit source policy without editing the Dockerfile, changing the builder, or restarting the instance. Other registries and build-step errors are not retried; an existing `EXPERIMENTAL_BUILDKIT_SOURCE_POLICY` is left unchanged.
In **Build arguments**, add a name and value for each optional Dockerfile `ARG`. For example, enter `PIP_INDEX_URL` and `https://pypi.org/simple` to pass `--build-arg PIP_INDEX_URL=https://pypi.org/simple` to Buildx.
The arguments apply to both checks and builds. Do not enter passwords or tokens, because Buildx can retain arguments in its build records.
Select **Build image** to see live output and load the successful result into the selected Colima instance. Build history refreshes automatically.
Scroll the output to review logs and errors. The action buttons stay visible at the bottom of the dialog.

Select Terminal at the bottom right to open a local login shell. It does not require Colima to be running.
The more-actions menu for a running container opens an interactive `/bin/sh` if the image provides it. Docker uses the local Docker CLI; containerd uses Colima's built-in nerdctl wrapper.
The more-actions menu provides logs for both runtimes when the container's logging driver supports reading them. You can follow live output, read retained output from a stopped container, and load earlier logs.
Logs may also be available for stopped containers, depending on the Docker logging driver and rotation configuration.
Open container terminal and log sessions do not move when you switch instances.

## Change settings

Settings include language, appearance, instance resources, mounts, DNS, Docker daemon, and Kubernetes.
Start an instance at least once to create its configuration; some options appear only for supported runtimes or platforms.
Stop and restart the instance after saving for changes to take effect. Disks can only be expanded.
The Docker daemon JSON object replaces the entire Docker configuration; preserve required fields and verify the configuration.
If another program modifies the file, reload settings before saving.

## Troubleshooting

* Dependency installation fails: ensure Homebrew is installed and its network, development-tool, and permission requirements are met, or install the missing dependencies yourself and retry.
* Containers are missing: check that the correct Docker or containerd instance is selected and running. For containerd, check that the containers are in the `default` namespace.
* A container cannot access a mount: ensure the host path is mapped into the Colima VM.
* Saved settings have not taken effect: stop and restart the selected instance.
* Container logs cannot be read: check the Docker logging driver and rotation configuration, and reconnect if needed.

For more operation details, see the [project README](../README.md). For implementation details, see [Architecture and design](./design.md).
