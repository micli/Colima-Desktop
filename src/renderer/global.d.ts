import type { DesktopBridge } from '../types';

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}

export {};
