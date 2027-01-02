# Architecture and design

English | [简体中文](design.zh-CN.md)

Colima Desktop is a local graphical interface for Colima on macOS, Linux, and Windows. It manages virtual machines through the Colima CLI. Container resources go through a runtime port: Docker uses the selected instance's socket, and containerd uses `colima nerdctl` in that profile's default namespace. Remote connections are not supported. On Windows the socket stays inside WSL; the main process bridges it to `127.0.0.1` when WSL forwards that listener, and otherwise to the WSL virtual address. It does not change the Unix socket path used on macOS and Linux.

## Processes and data flow

```text
React renderer
    │ window.desktop
    ▼
Typed preload bridge
    │ Electron IPC
    ▼
Electron main process
    ├── Colima CLI ── Colima instances and configuration
    ├── dockerode ── selected instance's Docker Socket
    ├── Docker CLI / Buildx ── build history, builders and container terminals
    └── Network services ── component downloads, Docker Hub and browser login
```

The interface calls `window.desktop`, exposed by the [preload bridge](../src/preload/index.ts).
Channel names live in [ipcChannels.ts](../src/ipcChannels.ts). The preload bridge and the main-process registrars both reference that table, so a renamed channel cannot compile on only one side.
The [composition root](../src/main/index.ts) wires the process. It does not implement a feature.
[DesktopSession](../src/main/session.ts) owns the selected profile and chooses the runtime port.
IPC registrars in [src/main/ipc](../src/main/ipc) translate bridge calls into session and service calls.
The [application shell](../src/main/shell/application.ts) owns windows, menus, and the tray.
Shared result types are defined in [types.ts](../src/types.ts).
Docker and containerd both implement [ContainerRuntime](../src/main/runtime/contracts.ts). Volume catalogs share [VolumeRuntime](../src/main/runtime/contracts.ts); clone stays on the Docker adapter.
Most requests return either `value` or an `error` with a localization key and parameters.
Progress, terminal output, and logs use events; subscribers are responsible for unsubscribing.

The renderer facade is [useDesktop](../src/renderer/src/useDesktop.ts). It composes preferences, the instance session, and user commands. Pages depend on that facade, not on the main-process services.

The principal directories are:

* [src/renderer/src](../src/renderer/src): React pages. Instance state and commands are under [desktop](../src/renderer/src/desktop)
* [src/main/services](../src/main/services): Colima, Docker, containerd, settings, build, Hub, terminal, and log adapters
* [src/main/ipc](../src/main/ipc): one registrar per domain
* [src/preload](../src/preload): restricted renderer interface
* [test](../test): service, UI logic, and Electron behavior tests
* [vendor/colima](../vendor/colima): upstream submodule pinned to a commit, not a runtime binary

## Instance and resource isolation

The main process stores the selected instance name and Docker Socket. Switching instances recreates the Docker, volume, and settings services. Containers, images, volumes, and instance settings target the selected instance. The selection returns to `default` when the application restarts. Existing container terminal and log sessions retain the Socket captured when they were created.

Docker management requires the selected instance to use the Docker runtime and have an accessible Socket.
Containerd container, image, and volume requests instead run `colima nerdctl` against the selected profile and its `default` namespace. They do not use the Docker Socket or context. Volume size is read only when that nerdctl supports `--size`.
Containerd log sessions follow `nerdctl logs` in the selected guest. Historical reads filter the whole-second Nerdctl response at nanosecond precision to preserve the cursor.
Incus is not supported. Existing Incus instances can be stopped or deleted, but the app will not start them or manage their containers.
Switching instances in the app does not change the host Docker context, although starting an instance with Colima may change it.
Build operations and history use an explicit Buildx builder connected to the selected instance's Docker socket.
Named Docker-context builders use `--context`; the `default` builder and `docker-container` builders use the selected local socket directly.
The app stores builder preferences per instance and does not modify the Buildx command-line default.
Containerd builds use the VM's BuildKit and image store. The app keeps a local history per profile, separate from Buildx history.
The tray displays the selected instance's status and does not start or stop it. The selected instance is the one the app is connected to, not necessarily the profile named default. The title-bar close button hides the window; the tray's Open action shows that same window instead of creating another. Quit still closes it.

## Security boundaries

The window enables context isolation and sandboxing and disables Node.js integration in the renderer.
The renderer calls a limited IPC interface through the preload script rather than accessing main-process Node.js APIs directly.
The window denies new windows and navigation; the packaged interface's content security policy restricts scripts, resources, and network connections.
The main process validates operation parameters; the relevant terminal, log, and Hub IPC handlers also check the sender.
These controls do not replace trust decisions about images, containers, and mounted content.

Docker Hub sign-in uses Docker's device-code flow in the main process. The app opens `https://login.docker.com/activate`, shows the one-time code, and exchanges the access token for a token that Hub and the registry accept. It does not start the Docker CLI, register a custom protocol, or write the user's Docker configuration.
The same browser sign-in works on macOS, Linux, and Windows, for both Docker and containerd. A Docker ID and personal access token remain available if browser sign-in cannot start.
The personal access token used for Hub and registry requests is encrypted with the operating system credential store and restored at startup. It is not written to app settings or the Docker CLI configuration. If that store is unavailable, the sign-in stays in memory for the current run. Signing out deletes the saved token. It does not revoke an access token Docker may have created.
containerd registry transfers send credentials over standard input to a temporary in-memory guest configuration instead of changing the VM's registry configuration.

## Configuration and state

The Colima settings service reads the selected instance's configuration file, validates changes, and preserves other settings.
Saving does not restart the instance; reload if another program changes the file while you are editing it.
The application stores language and theme preferences locally; Colima manages instance data.

The installation service stores app-managed Colima and Buildx binaries in the application user-data directory without overwriting system Colima or third-party Buildx plugins.
On macOS and Linux, system dependencies are installed through Homebrew; the app does not install Homebrew or use sudo.
On Windows, Colima has no native release, so the Windows installer uses WSL. It selects `COLIMA_WSL_DISTRO` or the default distribution, installs QEMU with apt, and installs the Docker CLI and Buildx only for the Docker runtime. Official Linux archives supply Lima and Colima. Guest commands run through `wsl.exe` with `WSL_UTF8=1`; a missing guest program is reported as not installed, while a cold distribution may first time out and should be retried after it is running.
Component updates require a manual action.

## Development and verification

See the [project README](../README.md#development-and-testing) for requirements, build commands, and tests.
When changing IPC, update the shared types, preload bridge, main-process handler, and calling page together, and test behavior and failure paths.
For instance-related changes, also verify instance switching and existing sessions.
