// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { managementRuntime } from '../../colimaProfiles';
import { applyRefreshResult } from './quietRefresh';
import { errorDetail } from '../../errors';
import { resolveLocale } from '../../i18n';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaAction, ColimaGuide, ColimaInstallStage, ColimaOperation, ColimaOperationArgs, ColimaResult, ColimaSnapshot, ComponentSnapshot, ContainerAction, ContainerCreateRequest, ContainerCreateResult, ContainerCreateStage, ContainerMetrics, ContainerSummary, DesktopBridge, DesktopTheme, ImageTarget, ImageTransferProgress, LocalizedMessage } from '../../types';

const languageStorageKey = 'colima-desktop-language';
const themeStorageKey = 'colima-desktop-theme';
const transientNotices = new Set<TranslationKey>(['started', 'stoppedNotice', 'profileCreated', 'profileDeleted', 'containerActionComplete']);
const noticeDuration = 5_000;
const installStageKeys: Record<ColimaInstallStage, TranslationKey> = {
  checking: 'installChecking',
  dependencies: 'installDependencies',
  colima: 'installDownloadingColima',
  buildx: 'installDownloadingBuildx',
  verifying: 'installVerifying'
};

interface OperationDisplay {
  message: LocalizedMessage;
  detail?: string;
  transfer?: ImageTransferProgress;
  transferMeasurement?: { layer: string; current: number; total: number };
  download?: { current: number; total: number };
  lines?: string[];
}

function appendLine(lines: string[] | undefined, detail: string | undefined): string[] {
  if (!detail || lines?.[lines.length - 1] === detail) return lines ?? [];
  return [...(lines ?? []).slice(-499), detail];
}

function transferState(previous: OperationDisplay | null, transfer: ImageTransferProgress) {
  const { layer, current, total } = transfer;
  return {
    transfer,
    transferMeasurement: layer && current !== undefined && total !== undefined && current >= 0 && total > 0 && current <= total
      ? { layer, current, total } : previous?.transferMeasurement
  };
}

function message(key: TranslationKey, parameters: TranslationParameters = {}): LocalizedMessage {
  return { key, parameters };
}

function operationKey(action: ColimaAction, complete = false): TranslationKey {
  if (action === 'create') return complete ? 'profileCreated' : 'profileCreating';
  if (action === 'delete') return complete ? 'profileDeleted' : 'profileDeleting';
  if (action === 'start') return complete ? 'started' : 'starting';
  return complete ? 'stoppedNotice' : 'stopping';
}

class LocalizedError extends Error {
  constructor(readonly localizedMessage: LocalizedMessage) {
    super(localizedMessage.key);
  }
}

function errorMessage(error: unknown): LocalizedMessage {
  return error instanceof LocalizedError
    ? error.localizedMessage
    : message('errorUnexpected', { detail: errorDetail(error) });
}

function unwrap<T>(result: ColimaResult<T>): T {
  if (result.error) throw new LocalizedError(result.error);
  return result.value;
}

function initialLanguage(): { locale: Locale; error: LocalizedMessage | null } {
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

function initialTheme(): { value: DesktopTheme; error: LocalizedMessage | null } {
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

export function useDesktop(bridge: DesktopBridge | undefined) {
  const [language, setLanguage] = useState(initialLanguage);
  const [theme, setTheme] = useState(initialTheme);
  const [themeError, setThemeError] = useState<LocalizedMessage | null>(null);
  const [snapshot, setSnapshot] = useState<ColimaSnapshot | null>(null);
  const [components, setComponents] = useState<ComponentSnapshot | null>(null);
  const [runtimeVersion, setRuntimeVersion] = useState<{ profile: string; runtime: 'containerd'; result: ColimaResult<string> } | null>(null);
  const [componentsError, setComponentsError] = useState<LocalizedMessage | null>(null);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [containers, setContainers] = useState<ContainerSummary[] | null>(null);
  const [containerError, setContainerError] = useState<LocalizedMessage | null>(null);
  const [metrics, setMetrics] = useState<ContainerMetrics | null>(null);
  const [metricsError, setMetricsError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [guideError, setGuideError] = useState<LocalizedMessage | null>(null);
  const [installError, setInstallError] = useState<LocalizedMessage | null>(null);
  const [installNotice, setInstallNotice] = useState<LocalizedMessage | null>(null);
  const [installing, setInstalling] = useState(false);
  const [menuError, setMenuError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<OperationDisplay | null>(null);
  const [colimaState, setColimaState] = useState<{ current: ColimaOperation | null; lines: string[] }>({ current: null, lines: [] });
  const colimaOperation = colimaState.current;
  const [colimaRefreshing, setColimaRefreshing] = useState(false);
  const [operationError, setOperationError] = useState<LocalizedMessage | null>(null);
  const [search, setSearch] = useState('');
  const [activeProfile, setActiveProfile] = useState('default');
  const [socketPath, setSocketPath] = useState<string | null>(null);
  const activeProfileRef = useRef('default');
  const socketPathRef = useRef<string | null>(null);
  const profileInitialization = useRef<Promise<{ profile: string; socketPath: string }> | null>(null);
  const busyRef = useRef(false);
  const externalBusyRef = useRef(false);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const componentsRequestRef = useRef(0);
  const refreshingRef = useRef(0);
  const operationBusy = busy || !!colimaOperation || colimaRefreshing;

  useEffect(() => {
    if (!notice || operationBusy || !transientNotices.has(notice.key)) return;
    const timer = window.setTimeout(() => setNotice((current) => current === notice ? null : current), noticeDuration);
    return () => window.clearTimeout(timer);
  }, [notice, operationBusy]);

  const refreshComponents = useCallback(async () => {
    const request = ++componentsRequestRef.current;
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      const current = unwrap(await bridge.components());
      if (!mountedRef.current || request !== componentsRequestRef.current) return;
      setComponents(current);
      setComponentsError(null);
      if (current.colima.status !== 'installed' || current.buildx.status !== 'installed') setInstallNotice(null);
    } catch (error) {
      if (!mountedRef.current || request !== componentsRequestRef.current) return;
      setComponents(null);
      setComponentsError(errorMessage(error));
      setInstallNotice(null);
    }
  }, [bridge]);

  const refresh = useCallback(async (waitForComponents = false) => {
    const request = ++requestRef.current;
    refreshingRef.current++;
    const componentRefresh = refreshComponents();
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      if (!socketPathRef.current) {
        const initializing = profileInitialization.current ??
          (profileInitialization.current = bridge.selectProfile(activeProfileRef.current).then(unwrap));
        try {
          const target = await initializing;
          if (!mountedRef.current || request !== requestRef.current) return;
          activeProfileRef.current = target.profile;
          socketPathRef.current = target.socketPath;
          setActiveProfile(target.profile);
          setSocketPath(target.socketPath);
        } finally {
          if (profileInitialization.current === initializing) profileInitialization.current = null;
        }
      }
      const current = unwrap(await bridge.snapshot());
      if (!mountedRef.current || request !== requestRef.current) return;
      setSnapshot(current);
      setLoadError(null);
      const selected = current.instances.find((instance) => instance.name === activeProfileRef.current);
      const runtime = selected ? managementRuntime(selected.runtime) : null;
      if (selected?.status === 'Running' && runtime === 'containerd') {
        const profile = selected.name;
        const updateVersion = (result: ColimaResult<string>) => {
          if (mountedRef.current && request === requestRef.current) setRuntimeVersion({ profile, runtime, result });
        };
        void bridge.containerdVersion(profile).then(updateVersion, (error: unknown) => updateVersion({ error: errorMessage(error) }));
      } else setRuntimeVersion(null);
      if (selected?.status !== 'Running' || !runtime) {
        setContainers(null);
        setMetrics(null);
        setContainerError(null);
        setMetricsError(null);
        return;
      }
      // Keep the visible list until the new payload arrives. Clearing it first
      // replaces the table with a loading row and looks like a page reload.
      try {
        const currentContainers = unwrap(await bridge.listContainers());
        if (!mountedRef.current || request !== requestRef.current) return;
        setContainers(currentContainers);
        setContainerError(null);
      } catch (error) {
        if (!mountedRef.current || request !== requestRef.current) return;
        setContainers((current) => applyRefreshResult(current, null, true));
        setMetrics((current) => applyRefreshResult(current, null, true));
        setContainerError(errorMessage(error));
        return;
      }
      try {
        const currentMetrics = unwrap(await bridge.containerMetrics());
        if (!mountedRef.current || request !== requestRef.current) return;
        setMetrics(currentMetrics);
        setMetricsError(null);
      } catch (error) {
        if (!mountedRef.current || request !== requestRef.current) return;
        setMetrics((current) => applyRefreshResult(current, null, true));
        setMetricsError(errorMessage(error));
      }
    } catch (error) {
      if (!mountedRef.current || request !== requestRef.current) return;
      setLoadError(errorMessage(error));
      setSnapshot((current) => applyRefreshResult(current, null, true));
      setContainers((current) => applyRefreshResult(current, null, true));
      setMetrics((current) => applyRefreshResult(current, null, true));
      setContainerError(null);
      setMetricsError(null);
    } finally {
      if (waitForComponents) await componentRefresh;
      refreshingRef.current--;
    }
  }, [bridge, refreshComponents]);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      if (!busyRef.current && !externalBusyRef.current && refreshingRef.current === 0) void refresh();
    }, 30_000);
    return () => {
      mountedRef.current = false;
      requestRef.current++;
      componentsRequestRef.current++;
      window.clearInterval(timer);
    };
  }, [bridge, refresh]);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    let received = false;
    let revision = 0;
    const unsubscribe = bridge.onColimaOperation((current) => {
      received = true;
      if (!active) return;
      const sequence = ++revision;
      setColimaState((previous) => ({
        current,
        lines: current ? appendLine(previous.current ? previous.lines : [], current.action === 'quit' && current.profile
          ? [current.profile, current.detail].filter(Boolean).join(': ') : current.detail) : []
      }));
      externalBusyRef.current = true;
      if (current) {
        setColimaRefreshing(false);
      } else {
        setColimaRefreshing(true);
        void refresh().finally(() => {
          if (active && sequence === revision) {
            externalBusyRef.current = false;
            setColimaRefreshing(false);
          }
        });
      }
    });
    void bridge.colimaOperation().then((current) => {
      if (active && !received) {
        externalBusyRef.current = !!current;
        setColimaState({ current, lines: appendLine([], current?.detail) });
      }
    }).catch((error: unknown) => {
      if (active) setOperationError(errorMessage(error));
    });
    return () => { active = false; unsubscribe(); };
  }, [bridge, refresh]);

  useLayoutEffect(() => {
    document.documentElement.lang = language.locale;
  }, [language.locale]);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.setLocale(language.locale).then(() => {
      if (active) setMenuError(null);
    }).catch((error: unknown) => {
      if (active) setMenuError(message('errorMenu', { detail: errorDetail(error) }));
    });
    return () => { active = false; };
  }, [bridge, language.locale]);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.setTheme(theme.value).then(() => {
      if (active) setThemeError(null);
    }).catch((error: unknown) => {
      if (active) setThemeError(message('errorThemePreference', { detail: errorDetail(error) }));
    });
    return () => { active = false; };
  }, [bridge, theme.value]);

  function changeLanguage(value: string) {
    const locale = resolveLocale(value);
    try {
      window.localStorage.setItem(languageStorageKey, locale);
      setLanguage({ locale, error: null });
    } catch (error) {
      setLanguage({ locale, error: message('errorPreference', { detail: errorDetail(error) }) });
    }
  }

  function changeTheme(value: DesktopTheme) {
    try {
      window.localStorage.setItem(themeStorageKey, value);
      setTheme({ value, error: null });
    } catch (error) {
      setTheme({ value, error: message('errorThemePreference', { detail: errorDetail(error) }) });
    }
  }

  async function setProfile(profile: string) {
    if (!bridge) throw new LocalizedError(message('errorBridge'));
    const target = unwrap(await bridge.selectProfile(profile));
    activeProfileRef.current = target.profile;
    socketPathRef.current = target.socketPath;
    if (mountedRef.current) {
      setActiveProfile(target.profile);
      setSocketPath(target.socketPath);
      setContainers(null);
      setMetrics(null);
      setContainerError(null);
      setMetricsError(null);
    }
  }

  async function selectProfile(profile: string) {
    if (profile === activeProfileRef.current || busyRef.current || externalBusyRef.current) return;
    requestRef.current++;
    busyRef.current = true;
    setBusy(true);
    setOperation({ message: message('profileSwitching', { name: profile }) });
    setActionError(null);
    setNotice(null);
    try {
      await setProfile(profile);
    } catch (error) {
      if (mountedRef.current) setActionError(errorMessage(error));
    } finally {
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  async function perform(...args: ColimaOperationArgs) {
    const [action, profile] = args;
    if (busyRef.current || externalBusyRef.current) return;
    requestRef.current++;
    busyRef.current = true;
    setBusy(true);
    setOperation({ message: message(operationKey(action), { name: profile }) });
    setActionError(null);
    setNotice(message(operationKey(action), { name: profile }));
    let completed = false;
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      unwrap(await bridge.perform(...args));
      completed = true;
      if (action === 'create') await setProfile(profile);
      if (action === 'delete' && profile === activeProfileRef.current) await setProfile('default');
      if (mountedRef.current) setNotice(message(operationKey(action, true), { name: profile }));
    } catch (error) {
      if (mountedRef.current) {
        setNotice(completed && (action === 'create' || action === 'delete')
          ? message(action === 'create' ? 'profileCreatedSelectFailed' : 'profileDeletedSelectFailed', { name: profile })
          : null);
        setActionError(errorMessage(error));
      }
    } finally {
      if (mountedRef.current) setOperation({ message: message('refreshingOperation') });
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  async function installColima() {
    if (busyRef.current || externalBusyRef.current) return;
    requestRef.current++;
    componentsRequestRef.current++;
    busyRef.current = true;
    setBusy(true);
    setOperation({ message: message('installingColima') });
    setInstalling(true);
    setInstallError(null);
    setInstallNotice(message('installingColima'));
    let installed = false;
    let unsubscribe: (() => void) | undefined;
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      unsubscribe = bridge.onColimaInstallProgress(({ stage, detail, current, total }) => {
        if (mountedRef.current) setOperation((previous) => ({
          message: message(installStageKeys[stage]),
          lines: appendLine(previous?.lines, detail),
          ...(current !== undefined && total !== undefined ? { download: { current, total } } : {})
        }));
      });
      const result = unwrap(await bridge.installColima());
      installed = true;
      if (mountedRef.current) {
        setInstallNotice(message(result.buildxExisting ? 'colimaInstalledExistingBuildx' : 'colimaInstalled', {
          version: result.version, buildx: result.buildxVersion
        }));
      }
    } catch (error) {
      if (mountedRef.current) {
        setInstallNotice(null);
        setInstallError(errorMessage(error));
      }
    } finally {
      unsubscribe?.();
      if (mountedRef.current) setInstalling(false);
      if (installed) {
        if (mountedRef.current) setOperation({ message: message('refreshingOperation') });
        await refresh(true);
      } else {
        await refreshComponents();
      }
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  async function performContainers(action: ContainerAction, targets: ContainerSummary[]) {
    if (busyRef.current || externalBusyRef.current || targets.length === 0) return;
    requestRef.current++;
    busyRef.current = true;
    setBusy(true);
    setOperation({ message: message('operationInProgress') });
    setActionError(null);
    setNotice(null);
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      for (const target of targets) {
        const result = await bridge.performContainer(action, target.id);
        if (result.error) {
          throw new LocalizedError({
            ...result.error,
            parameters: { ...result.error.parameters, name: target.name }
          });
        }
      }
      if (mountedRef.current) setNotice(message('containerActionComplete', { count: targets.length }));
    } catch (error) {
      if (mountedRef.current) setActionError(errorMessage(error));
    } finally {
      if (mountedRef.current) setOperation({ message: message('refreshingOperation') });
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  async function loadContainerImage(id: string) {
    setActionError(null);
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      return unwrap(await bridge.containerImage(id));
    } catch (error) {
      if (mountedRef.current) setActionError(errorMessage(error));
      return null;
    }
  }

  async function createContainer(options: ContainerCreateRequest, onProgress: (stage: ContainerCreateStage) => void): Promise<ColimaResult<ContainerCreateResult>> {
    if (busyRef.current || externalBusyRef.current) return { error: message('errorBusy') };
    requestRef.current++;
    busyRef.current = true;
    setBusy(true);
    setOperation({ message: message(options.image.source === 'hub' ? 'pullingImage' : 'creatingContainer') });
    setNotice(null);
    setActionError(null);
    let unsubscribe: (() => void) | undefined;
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      unsubscribe = bridge.onContainerCreateProgress((stage, pull) => {
        onProgress(stage);
        if (mountedRef.current) setOperation((previous) => ({
          message: message(stage === 'pulling' ? 'pullingImage' : stage === 'starting' ? 'startingContainer' : 'creatingContainer'),
          lines: appendLine(previous?.lines, pull ? [pull.layer, pull.status].filter(Boolean).join(': ') : undefined),
          ...(stage === 'pulling' && pull ? transferState(previous, pull) : {})
        }));
      });
      return await bridge.createContainer(options);
    } catch (error) {
      return { error: errorMessage(error) };
    } finally {
      unsubscribe?.();
      if (mountedRef.current) setOperation({ message: message('refreshingOperation') });
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  async function runImage(id: string, name: string): Promise<ColimaResult<void>> {
    if (busyRef.current || externalBusyRef.current) return { error: message('errorBusy') };
    requestRef.current++;
    busyRef.current = true;
    setBusy(true);
    setOperation({ message: message('runningImage') });
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      return await bridge.runImage(id, name);
    } catch (error) {
      return { error: errorMessage(error) };
    } finally {
      if (mountedRef.current) setOperation({ message: message('refreshingOperation') });
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  async function transferImage(options: { kind: 'push'; target: ImageTarget } |
    { kind: 'hub' | 'public'; repository: string; tag: string }): Promise<ColimaResult<void>> {
    if (busyRef.current || externalBusyRef.current) return { error: message('errorBusy') };
    requestRef.current++;
    busyRef.current = true;
    setBusy(true);
    const label = message(options.kind === 'push' ? 'pushingImage' : 'pullingImage');
    setOperation({ message: label });
    let unsubscribe: (() => void) | undefined;
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      const onProgress = (transfer: ImageTransferProgress) => {
        if (mountedRef.current) setOperation((previous) => ({
          message: label, ...transferState(previous, transfer),
          lines: appendLine(previous?.lines, [transfer.layer, transfer.status].filter(Boolean).join(': '))
        }));
      };
      if (options.kind === 'push') {
        unsubscribe = bridge.onImagePushProgress(onProgress);
        return await bridge.pushImage(options.target);
      }
      const { repository, tag } = options;
      unsubscribe = options.kind === 'hub' ? bridge.onHubPullProgress(onProgress) : bridge.onPublicHubPullProgress(onProgress);
      return options.kind === 'hub' ? await bridge.pullMyHubImage(repository, tag) : await bridge.pullPublicHubImage(repository, tag);
    } catch (error) {
      return { error: errorMessage(error) };
    } finally {
      unsubscribe?.();
      if (mountedRef.current) setOperation({ message: message('refreshingOperation') });
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) { setBusy(false); setOperation(null); }
    }
  }

  function pullHubImage(repository: string, tag: string): Promise<ColimaResult<void>> {
    return transferImage({ kind: 'hub', repository, tag });
  }

  function pullPublicHubImage(repository: string, tag: string): Promise<ColimaResult<void>> {
    return transferImage({ kind: 'public', repository, tag });
  }

  function refreshFromUser() {
    setActionError(null);
    setNotice(null);
    void refresh();
  }

  async function openInstallGuide() {
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      await bridge.openInstallGuide();
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof LocalizedError
          ? error.localizedMessage
          : message('errorGuide', { detail: errorDetail(error) }));
      }
    }
  }

  async function openProjectRepository() {
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      await bridge.openProjectRepository();
    } catch (error) {
      if (mountedRef.current) setActionError(errorMessage(error));
    }
  }

  async function openColimaGuide(guide: ColimaGuide) {
    setGuideError(null);
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      await bridge.openColimaGuide(guide);
    } catch (error) {
      if (mountedRef.current) {
        setGuideError(error instanceof LocalizedError
          ? error.localizedMessage
          : message('errorOpenColimaGuide', { detail: errorDetail(error) }));
      }
    }
  }

  const install = colimaOperation?.action === 'create' ? colimaOperation.install : undefined;
  return {
    locale: language.locale,
    theme: theme.value,
    snapshot,
    activeProfile,
    socketPath,
    components,
    runtimeVersion,
    componentsError,
    containers,
    containerError,
    metrics,
    metricsError,
    loadError,
    guideError,
    preferenceErrors: [language.error, menuError, theme.error, themeError].filter((error) => error !== null),
    errors: [loadError, containerError, metricsError, actionError, operationError, language.error, menuError, theme.error, themeError].filter((error) => error !== null),
    notice,
    installNotice,
    installError,
    installing,
    busy: operationBusy,
    operation: colimaOperation ? {
      message: install ? message(installStageKeys[install.stage])
        : colimaOperation.action === 'quit' ? message('stoppingOnQuit')
        : message(operationKey(colimaOperation.action), { name: colimaOperation.profile }),
      detail: colimaOperation.action === 'quit' && colimaOperation.profile
        ? [colimaOperation.profile, colimaOperation.detail].filter(Boolean).join(': ') : colimaOperation.detail,
      lines: colimaState.lines,
      ...(install?.current !== undefined && install.total !== undefined
        ? { download: { current: install.current, total: install.total } } : {})
    } : operation ?? (colimaRefreshing ? { message: message('refreshingOperation') } : null),
    search,
    changeLanguage,
    changeTheme,
    setSearch,
    perform,
    selectProfile,
    installColima,
    refreshComponents,
    performContainers,
    loadContainerImage,
    createContainer,
    runImage,
    pushImage: (target: ImageTarget) => transferImage({ kind: 'push', target }),
    pullHubImage,
    pullPublicHubImage,
    refresh: refreshFromUser,
    openInstallGuide,
    openProjectRepository,
    openColimaGuide
  };
}
