// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { DesktopBridge } from '../../types';

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}

export {};
