// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { MenuItemConstructorOptions } from 'electron';
import { translate } from './i18n';
import type { TranslationKey } from './i18n';
import type { ColimaAction, ColimaSnapshot } from './types';

export type TrayState = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; snapshot: ColimaSnapshot };

/**
 * Tray status and stop follow the instance the app is connected to. That is the
 * selected profile, which may not be named default.
 */
export function trayMenuTemplate(
  locale: unknown,
  state: TrayState,
  busy: boolean,
  actions: { open(): void; settings(): void; about(): void; perform(action: ColimaAction): void; quit(): void },
  profile = 'default'
): MenuItemConstructorOptions[] {
  const instance = state.kind === 'ready' ? state.snapshot.instances.find((item) => item.name === profile) : undefined;
  const status: TranslationKey = state.kind === 'loading' ? 'loadingStatus'
    : state.kind === 'unavailable' ? 'statusUnavailable'
      : !instance ? 'overviewNoInstances'
        : instance.status === 'Stopped' ? 'stopped'
        : instance.status === 'Running' ? 'running'
          : instance.status === 'Starting' ? 'statusStarting'
            : instance.status === 'Stopping' ? 'statusStopping'
              : instance.status === 'Broken' ? 'statusBroken' : 'unknown';
  const title = translate(locale, 'defaultStatus');
  const detail = translate(locale, status);
  return [
    { label: profile === 'default' ? `${title}: ${detail}` : `${title}: ${profile} · ${detail}`, enabled: false },
    { type: 'separator' },
    { label: translate(locale, 'trayOpen'), click: actions.open },
    { label: translate(locale, 'settings'), click: actions.settings },
    { type: 'separator' },
    { label: translate(locale, 'trayStopDefault'), enabled: !busy && state.kind === 'ready' && instance?.status === 'Running', click: () => actions.perform('stop') },
    { type: 'separator' },
    { label: translate(locale, 'menuAbout'), click: actions.about },
    { label: translate(locale, 'menuQuit'), click: actions.quit }
  ];
}
