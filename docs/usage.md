# User guide

English | [简体中文](usage.zh-CN.md)

## Installation and startup

Colima Desktop targets macOS and Linux and requires Node.js 22.12 or later.
To run from source:

```bash
git clone --recurse-submodules https://github.com/micli/Colima-Desktop.git
cd Colima-Desktop
npm ci
npm start
```

The sidebar shows whether Colima and Buildx are installed. Use the install button when either is missing; when both are installed, update them manually from the Updates settings page.
Select **About** below the Colima Desktop version in the sidebar for application information.
The app checks for Lima and the Docker CLI, and for QEMU when required. Missing dependencies are installed through Homebrew.
The app does not install Homebrew or use sudo.
Linux also needs a working virtualization environment; KVM acceleration may require hardware virtualization and user access to `/dev/kvm`.
Native-architecture VZ virtual machines on macOS 13 or later do not require QEMU, but QEMU VMs and cross-architecture VMs do.

Installing components does not create or start an instance. The first instance start may download a VM image.
See the [Colima installation documentation](https://colima.run/docs/installation/) for platform requirements.

## Manage instances

1. On the Instances page, start the default instance or create and start a named instance.
2. Select an instance in the list. Containers, images, volumes, and settings target that instance.
3. Stop an instance when you no longer need it. Stopping does not delete its data.
4. Before deleting an instance, stop it and back up its data. Deletion permanently removes the VM, configuration, containers, images, and volumes, but not files in host mount directories.

Success notices clear automatically without moving the page content. Errors remain visible.
The selection returns to `default` when the application restarts. Switching instances does not change the host Docker context, but Colima may change it when starting an instance.
Docker management pages require the Docker runtime and an accessible Socket.
The tray shows and controls the default instance. Closing the window leaves the app running in the background; quitting does not stop Colima.
Linux desktop environments need system tray support.

## Manage containers and images

On the Containers page, search and filter containers, inspect their configuration and resource usage, or start, stop, restart, pause, resume, and delete them.
Running containers are forcibly stopped when deleted.
CPU weight and memory limits can be updated in place; Compose or Kubernetes may override these changes.

Select Create Container to use a local image or search public Docker Hub images, then set ports, environment variables, mounts, and the command.
Ports bind to `127.0.0.1` by default; binding to `0.0.0.0` exposes the port on all network interfaces.
Host paths must already be mapped into the Colima VM. Command arguments are separated by line and are not parsed by a shell.
The creation screen provides a copyable Docker command that may contain environment variables, so take care when sharing it.
Container configuration environment variables are not suitable for secrets. Run only trusted images.

The Images page lets you inspect, run, and delete local images.
Docker may reject deletion of images still used by containers.
In a local image row, select **Tag image** to add a reference such as `my-team/app:v2` or `registry.example.com/my-team/app:v2`.
The original tags stay in place, and the app does not overwrite a local tag that points to another image.
Select **Push image** and confirm the destination to upload only that row's tag. Add a tag first if the image is untagged.
Pushes to Docker Hub use the app's signed-in account when available; other pushes use the local Docker CLI's credentials.
For a private registry, run `docker login registry.example.com` first if needed.
Use the account button to sign in to Docker Hub through Docker CLI browser authorization, then browse repositories and tags and pull images from My Hub.
Credentials stay in application memory, so you must sign in again after quitting.
Signing out in the app does not revoke access tokens Docker may have created.

## Volumes, builds, and terminal

The Volumes page lists Docker volumes and host path mounts used by containers.
Deleting a volume permanently deletes its data, and Docker does not allow deletion while a container references it.
Cloning requires the local `busybox:latest` image. Running containers using the source volume must be stopped before copying and remain stopped.
An incomplete destination volume may remain after a failure; cloning is not a consistent backup for databases or similar applications.

The Builds page shows the active Colima instance and the builder it uses for new builds and history.
New builds require a running Colima instance with a reachable Docker service and a ready Buildx builder.
If either is still starting, the Builds page checks again automatically. An empty history does not prevent a new build.
The app automatically uses a built-in builder connected to the instance's Docker socket. In **Settings > Builders**, you can choose an existing compatible builder or return to **Automatic**.
This preference is saved per Colima instance and does not change the Docker CLI context or the Buildx command-line default.
Build history shows image names and tags when an output digest matches an image in the selected Colima instance.
If no local image matches, the image columns show a dash. Use the column picker to show the original build name.

Select **New build** and choose a Dockerfile. Its parent directory becomes the build context, so place a `.dockerignore` there to exclude files from the build.
Choose `linux/arm64` or `linux/amd64`. **Check Dockerfile** runs Buildx checks without building an image. An image name and tag are required only when building.
In **Build arguments**, add a name and value for each optional Dockerfile `ARG`. For example, enter `PIP_INDEX_URL` and `https://pypi.org/simple` to pass `--build-arg PIP_INDEX_URL=https://pypi.org/simple` to Buildx.
The arguments apply to both checks and builds. Do not enter passwords or tokens, because Buildx can retain arguments in its build records.
Select **Build image** to see live output and load the successful result into the selected Colima instance. Build history refreshes automatically.
Scroll the output to review logs and errors. The action buttons stay visible at the bottom of the dialog.

Select Terminal at the bottom right to open a local login shell. It does not require Colima to be running.
The more-actions menu for a running container provides container shell and log options.
A container shell requires the local Docker CLI and `/bin/sh` inside the container.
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
* Containers are missing: check that the correct instance is selected, running, using the Docker runtime, and has an accessible Socket.
* A container cannot access a mount: ensure the host path is mapped into the Colima VM.
* Saved settings have not taken effect: stop and restart the selected instance.
* Container logs cannot be read: check the Docker logging driver and rotation configuration, and reconnect if needed.

For more operation details, see the [project README](../README.md). For implementation details, see [Architecture and design](./design.md).
