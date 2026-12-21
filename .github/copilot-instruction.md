# Colima Desktop project instructions

English | [简体中文](#中文)

## Role and task

Act as a senior desktop full-stack engineer with expertise in Electron, React, TypeScript, Node.js, and the Docker Engine API. Create a macOS desktop application skeleton named **Colima Desktop**.

## Technology stack

* Use `electron-vite`, React, and TypeScript for the project scaffold.
* Use Tailwind CSS and Lucide React for a minimalist, modern macOS-style interface with light and dark modes.
* Use `dockerode` and `@types/dockerode` in the Electron main process to access the local Docker Socket, and Node.js `child_process` to invoke the local `colima` CLI.

## Architecture and security

1. Enable Electron context isolation (`contextIsolation: true`) and disable Node.js integration in the renderer (`nodeIntegration: false`).
2. Encapsulate all `dockerode` and `colima` interactions in `src/main/services/`, and expose type-safe IPC interfaces to React using the preload script's `contextBridge`.
3. When wrapping shell commands on macOS, add `/opt/homebrew/bin` and `/usr/local/bin` to `PATH` so packaged GUI applications can find `colima`.

## Initial skeleton deliverables

Provide the full directory structure and complete runnable code for:

1. `package.json` with the required dependencies
2. `src/main/services/colimaService.ts` for querying, starting, and stopping Colima
3. `src/main/services/dockerService.ts` for connecting to `~/.colima/default/docker.sock` and listing containers
4. `src/preload/index.ts` for the IPC bridge and type definitions
5. `src/renderer/src/App.tsx` with a status bar, Colima start/stop buttons, and a container table

## 中文

[English](#colima-desktop-project-instructions) | 简体中文

**角色与任务**：
你是一个资深的桌面端全栈工程师，精通 Electron、React、TypeScript、Node.js 以及 Docker Engine API。请帮我创建一个名为 **Colima Desktop** 的 macOS 桌面应用骨架。

**技术栈要求**：

- **脚手架**：使用 `electron-vite` + React + TypeScript
- **UI 与样式**：Tailwind CSS + Lucide React（图标库），整体视觉风格参考现代 macOS 原生应用（极简、支持浅色/深色模式）。
- **核心后端依赖**：在 Electron 主进程（Main Process）中引入 `dockerode`（及 `@types/dockerode`）对接本地 Docker Socket，使用 Node.js 原生 `child_process` 调用本地 `colima` CLI。
**架构与安全规范**：

1. 严格开启 Electron 上下文隔离（`contextIsolation: true`），禁用渲染进程直接使用 Node.js API（`nodeIntegration: false`）。
2. 所有与 `dockerode` 和 `colima` 的交互必须封装在主进程的 `src/main/services/` 目录下，通过 `preload.ts` 的 `contextBridge` 暴露类型安全的 IPC 接口给 React 前端。
3. **macOS 环境变量处理**：封装执行 Shell 命令的工具函数时，必须自动将 `/opt/homebrew/bin` 和 `/usr/local/bin` 注入 `PATH`，防止打包后的 GUI 应用找不到 `colima` 命令。
**首期骨架输出要求**：
请给出完整的目录结构，并生成以下核心文件的完整可运行代码：

1. `package.json`（包含必要依赖）
2. `src/main/services/colimaService.ts`（查询 Colima 运行状态、启动、停止）
3. `src/main/services/dockerService.ts`（连接 `~/.colima/default/docker.sock` 并获取容器列表）
4. `src/preload/index.ts`（IPC 桥接与类型定义）
5. `src/renderer/src/App.tsx`（包含顶部状态栏显示 Colima 运行状态及启停按钮，以及主区域展示容器列表表格）
