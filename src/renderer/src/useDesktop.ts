// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { DesktopBridge, LocalizedMessage } from '../../types';
import { createDesktopCommands } from './desktop/commands';
import { visibleOperation } from './desktop/model';
import { useInstanceSession } from './desktop/useInstanceSession';
import { usePreferences } from './desktop/usePreferences';

/**
 * Facade the pages call. Preferences, the selected instance, and user commands
 * live in separate modules. This hook only composes them and keeps the object
 * shape those pages already depend on.
 *
 * Call order matters: the instance session registers its refresh effects
 * before preference effects, matching the previous single-hook sequence.
 */
export function useDesktop(bridge: DesktopBridge | undefined) {
  const session = useInstanceSession(bridge);
  const preferences = usePreferences(bridge);
  const commands = createDesktopCommands(session.controls);
  const preferenceErrors = [preferences.languageError, preferences.menuError, preferences.savedThemeError, preferences.themeError]
    .filter((error): error is LocalizedMessage => error !== null);
  return {
    locale: preferences.locale,
    theme: preferences.theme,
    snapshot: session.snapshot,
    activeProfile: session.activeProfile,
    socketPath: session.socketPath,
    components: session.components,
    runtimeVersion: session.runtimeVersion,
    componentsError: session.componentsError,
    containers: session.containers,
    containerError: session.containerError,
    metrics: session.metrics,
    metricsError: session.metricsError,
    loadError: session.loadError,
    guideError: session.guideError,
    preferenceErrors,
    errors: [session.loadError, session.containerError, session.metricsError, session.actionError, session.operationError,
      ...preferenceErrors].filter((error): error is LocalizedMessage => error !== null),
    notice: session.notice,
    installNotice: session.installNotice,
    installError: session.installError,
    installing: session.installing,
    busy: session.operationBusy,
    operation: visibleOperation(session.colimaOperation, session.colimaState.lines, session.operation, session.colimaRefreshing),
    search: session.search,
    changeLanguage: preferences.changeLanguage,
    changeTheme: preferences.changeTheme,
    setSearch: session.setSearch,
    refreshComponents: session.controls.refreshComponents,
    ...commands
  };
}

export type DesktopModel = ReturnType<typeof useDesktop>;
