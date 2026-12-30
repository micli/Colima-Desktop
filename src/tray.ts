// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { MenuItemConstructorOptions } from 'electron';
import { isIncusRuntime } from './colimaProfiles';
import { translate } from './i18n';
import type { TranslationKey } from './i18n';
import type { ColimaAction, ColimaSnapshot } from './types';

export type TrayState = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; snapshot: ColimaSnapshot };

export function trayMenuTemplate(
  locale: unknown,
  state: TrayState,
  busy: boolean,
  actions: { open(): void; settings(): void; about(): void; perform(action: ColimaAction): void; quit(): void }
): MenuItemConstructorOptions[] {
  const instance = state.kind === 'ready' ? state.snapshot.instances.find((item) => item.name === 'default') : undefined;
  const status: TranslationKey = state.kind === 'loading' ? 'loadingStatus'
    : state.kind === 'unavailable' ? 'statusUnavailable'
      : !instance || instance.status === 'Stopped' ? 'stopped'
        : instance.status === 'Running' ? 'running'
          : instance.status === 'Starting' ? 'statusStarting'
            : instance.status === 'Stopping' ? 'statusStopping'
              : instance.status === 'Broken' ? 'statusBroken' : 'unknown';
  return [
    { label: `${translate(locale, 'defaultStatus')}: ${translate(locale, status)}`, enabled: false },
    { type: 'separator' },
    { label: translate(locale, 'trayOpen'), click: actions.open },
    { label: translate(locale, 'settings'), click: actions.settings },
    { type: 'separator' },
    { label: translate(locale, 'startDefault'), enabled: !busy && state.kind === 'ready' && (!instance || instance.status === 'Stopped') && !isIncusRuntime(instance?.runtime), click: () => actions.perform('start') },
    { label: translate(locale, 'trayStopDefault'), enabled: !busy && state.kind === 'ready' && instance?.status === 'Running', click: () => actions.perform('stop') },
    { type: 'separator' },
    { label: translate(locale, 'menuAbout'), click: actions.about },
    { label: translate(locale, 'menuQuit'), click: actions.quit }
  ];
}
