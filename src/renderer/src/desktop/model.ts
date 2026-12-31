// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { errorDetail } from '../../../errors';
import type { Locale, TranslationKey, TranslationParameters } from '../../../i18n';
import { resolveLocale } from '../../../i18n';
import type { ColimaAction, ColimaInstallStage, ColimaOperation, ColimaResult, DesktopTheme, ImageTransferProgress, LocalizedMessage } from '../../../types';

/**
 * Renderer-only phrases and operation display. These functions do not call the
 * bridge. Pages receive the resulting messages; they do not translate keys
 * themselves except through the shared `t` helper.
 */
export const languageStorageKey = 'colima-desktop-language';
export const themeStorageKey = 'colima-desktop-theme';
export const transientNotices = new Set<TranslationKey>(['started', 'stoppedNotice', 'profileCreated', 'profileDeleted', 'containerActionComplete']);
export const noticeDuration = 5_000;
export const installStageKeys: Record<ColimaInstallStage, TranslationKey> = {
  checking: 'installChecking',
  dependencies: 'installDependencies',
  colima: 'installDownloadingColima',
  buildx: 'installDownloadingBuildx',
  verifying: 'installVerifying'
};

export interface OperationDisplay {
  message: LocalizedMessage;
  detail?: string;
  transfer?: ImageTransferProgress;
  transferMeasurement?: { layer: string; current: number; total: number };
  download?: { current: number; total: number };
  lines?: string[];
}

export function appendLine(lines: string[] | undefined, detail: string | undefined): string[] {
  if (!detail || lines?.[lines.length - 1] === detail) return lines ?? [];
  return [...(lines ?? []).slice(-499), detail];
}

/**
 * Byte progress belongs to the latest event. A status line such as "Verifying"
 * has no measurement and must not keep the previous percentage, or the bar
 * keeps showing a stale value.
 */
export function transferState(transfer: ImageTransferProgress): Pick<OperationDisplay, 'transfer' | 'transferMeasurement'> {
  const { layer, current, total } = transfer;
  if (layer && current !== undefined && total !== undefined && current >= 0 && total > 0 && current <= total) {
    return { transfer, transferMeasurement: { layer, current, total } };
  }
  return { transfer, transferMeasurement: undefined };
}

export function message(key: TranslationKey, parameters: TranslationParameters = {}): LocalizedMessage {
  return { key, parameters };
}

export function operationKey(action: ColimaAction, complete = false): TranslationKey {
  if (action === 'create') return complete ? 'profileCreated' : 'profileCreating';
  if (action === 'delete') return complete ? 'profileDeleted' : 'profileDeleting';
  if (action === 'start') return complete ? 'started' : 'starting';
  return complete ? 'stoppedNotice' : 'stopping';
}

/** A bridge failure that already has a translation key. */
export class LocalizedError extends Error {
  constructor(readonly localizedMessage: LocalizedMessage) {
    super(localizedMessage.key);
  }
}

export function errorMessage(error: unknown): LocalizedMessage {
  return error instanceof LocalizedError
    ? error.localizedMessage
    : message('errorUnexpected', { detail: errorDetail(error) });
}

export function unwrap<T>(result: ColimaResult<T>): T {
  if (result.error) throw new LocalizedError(result.error);
  return result.value;
}

export function initialLanguage(): { locale: Locale; error: LocalizedMessage | null } {
  try {
    const saved = window.localStorage.getItem(languageStorageKey);
    return { locale: resolveLocale(saved || navigator.language), error: null };
  } catch (error) {
    return {
      locale: resolveLocale(navigator.language),
      error: message('errorPreference', { detail: errorDetail(error) })
    };
  }
}

export function initialTheme(): { value: DesktopTheme; error: LocalizedMessage | null } {
  try {
    const saved = window.localStorage.getItem(themeStorageKey);
    if (saved === null || saved === 'system' || saved === 'light' || saved === 'dark') {
      return { value: saved ?? 'system', error: null };
    }
    throw new Error('Invalid saved theme');
  } catch (error) {
    return { value: 'system', error: message('errorThemePreference', { detail: errorDetail(error) }) };
  }
}

/**
 * The operation banner the pages render. A Colima or quit operation reported
 * by the main process replaces a local banner. After it ends, the refresh
 * banner stays up until the next snapshot arrives.
 */
export function visibleOperation(
  colimaOperation: ColimaOperation | null,
  lines: string[],
  local: OperationDisplay | null,
  refreshing: boolean
): OperationDisplay | null {
  if (!colimaOperation) return local ?? (refreshing ? { message: message('refreshingOperation') } : null);
  const install = colimaOperation.action === 'create' ? colimaOperation.install : undefined;
  return {
    message: install ? message(installStageKeys[install.stage])
      : colimaOperation.action === 'quit' ? message('stoppingOnQuit')
        : message(operationKey(colimaOperation.action), { name: colimaOperation.profile }),
    detail: colimaOperation.action === 'quit' && colimaOperation.profile
      ? [colimaOperation.profile, colimaOperation.detail].filter(Boolean).join(': ') : colimaOperation.detail,
    lines,
    ...(install?.current !== undefined && install.total !== undefined
      ? { download: { current: install.current, total: install.total } } : {})
  };
}
