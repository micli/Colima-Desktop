# Architecture and design

English | [简体中文](design.zh-CN.md)

Colima Desktop is a local graphical interface for Colima. It manages virtual machines through the Colima CLI and container resources through the selected instance's Docker Socket. Remote connections are not supported.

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
The [main process](../src/main/index.ts) registers IPC handlers and calls the relevant services.
Shared interfaces and result types are defined in [types.ts](../src/types.ts).
Most requests return either `value` or an `error` with a localization key and parameters.
Progress, terminal output, and logs use events; subscribers are responsible for unsubscribing.

The principal directories are:

* [src/renderer/src](../src/renderer/src): React pages, state, and interactions
* [src/main/services](../src/main/services): Colima, Docker, settings, build, Hub, terminal, and log services
* [src/preload](../src/preload): restricted renderer interface
* [test](../test): service, UI logic, and Electron behavior tests
* [vendor/colima](../vendor/colima): upstream submodule pinned to a commit, not a runtime binary

## Instance and resource isolation

The main process stores the selected instance name and Docker Socket. Switching instances recreates the Docker, volume, and settings services. Containers, images, volumes, and instance settings target the selected instance. The selection returns to `default` when the application restarts. Existing container terminal and log sessions retain the Socket captured when they were created.

Docker management requires the selected instance to use the Docker runtime and have an accessible Socket.
Containerd container and image requests instead run `colima nerdctl` against the selected profile and its `default` namespace. They do not use the Docker Socket or context.
Containerd log sessions follow `nerdctl logs` in the selected guest. Historical reads filter the whole-second Nerdctl response at nanosecond precision to preserve the cursor.
Incus uses its own Unix socket provider scoped to the selected Colima profile and the Incus `default` project. The provider waits for server operations to finish and excludes nested VMs. Interactive CLI sessions use a private configuration with an explicit local remote.
Switching instances in the app does not change the host Docker context, although starting an instance with Colima may change it.
Build operations and history use an explicit Buildx builder connected to the selected instance's Docker socket.
Named Docker-context builders use `--context`; the `default` builder and `docker-container` builders use the selected local socket directly.
The app stores builder preferences per instance and does not modify the Buildx command-line default.
Containerd builds use the VM's BuildKit and image store. The app keeps a local history per profile, separate from Buildx history.
The tray displays and controls the default instance.

## Security boundaries

The window enables context isolation and sandboxing and disables Node.js integration in the renderer.
The renderer calls a limited IPC interface through the preload script rather than accessing main-process Node.js APIs directly.
The window denies new windows and navigation; the packaged interface's content security policy restricts scripts, resources, and network connections.
The main process validates operation parameters; the relevant terminal, log, and Hub IPC handlers also check the sender.
These controls do not replace trust decisions about images, containers, and mounted content.

Docker Hub login uses the local Docker CLI's browser authorization flow.
A temporary CLI configuration and an in-memory credential helper avoid changing the existing Docker login configuration.
Signing out in the app does not revoke access tokens that may have been created in the Docker account.
Containerd sign-in uses a personal access token. Registry transfers send credentials over standard input to a temporary in-memory guest configuration instead of changing the VM's registry configuration.

## Configuration and state

The Colima settings service reads the selected instance's configuration file, validates changes, and preserves other settings.
Saving does not restart the instance; reload if another program changes the file while you are editing it.
The application stores language and theme preferences locally; Colima manages instance data.

The installation service stores app-managed Colima and Buildx binaries in the application user-data directory without overwriting system Colima or third-party Buildx plugins.
System dependencies are installed through Homebrew; the app does not install Homebrew or use sudo.
Component updates require a manual action.

## Development and verification

See the [project README](../README.md#development-and-testing) for requirements, build commands, and tests.
When changing IPC, update the shared types, preload bridge, main-process handler, and calling page together, and test behavior and failure paths.
For instance-related changes, also verify instance switching and existing sessions.
