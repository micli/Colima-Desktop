// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import { managementRuntime } from '../../../colimaProfiles';
import { applyRefreshResult } from '../quietRefresh';
import type { ColimaOperation, ColimaResult, ColimaSnapshot, ComponentSnapshot, ContainerMetrics, ContainerSummary, DesktopBridge, LocalizedMessage } from '../../../types';
import { appendLine, errorMessage, LocalizedError, message, noticeDuration, transientNotices, unwrap } from './model';
import type { OperationDisplay } from './model';

/**
 * The selected instance and the lists that belong to it.
 *
 * Refresh keeps the last successful container and metrics payloads until the
 * next payload arrives, so a poll does not blank the table. A failed refresh
 * keeps that payload and records the error. Profile selection is stored in
 * refs as well as state because an in-flight refresh must follow the profile
 * that was current when it started, not a switch that rendered afterward.
 */
export function useInstanceSession(bridge: DesktopBridge | undefined) {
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
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<OperationDisplay | null>(null);
  const [colimaState, setColimaState] = useState<{ current: ColimaOperation | null; lines: string[] }>({ current: null, lines: [] });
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
  const colimaOperation = colimaState.current;
  const operationBusy = busy || !!colimaOperation || colimaRefreshing;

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
    if (!notice || operationBusy || !transientNotices.has(notice.key)) return;
    const timer = window.setTimeout(() => setNotice((current) => current === notice ? null : current), noticeDuration);
    return () => window.clearTimeout(timer);
  }, [notice, operationBusy]);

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

  return {
    snapshot,
    components,
    runtimeVersion,
    componentsError,
    loadError,
    containers,
    containerError,
    metrics,
    metricsError,
    actionError,
    guideError,
    installError,
    installNotice,
    installing,
    notice,
    busy,
    operation,
    colimaOperation,
    colimaState,
    colimaRefreshing,
    operationError,
    search,
    activeProfile,
    socketPath,
    operationBusy,
    setSearch,
    controls: {
      bridge,
      busyRef,
      externalBusyRef,
      mountedRef,
      requestRef,
      componentsRequestRef,
      activeProfileRef,
      socketPathRef,
      setActiveProfile,
      setSocketPath,
      setContainers,
      setMetrics,
      setContainerError,
      setMetricsError,
      setActionError,
      setGuideError,
      setInstallError,
      setInstallNotice,
      setInstalling,
      setNotice,
      setBusy,
      setOperation,
      refresh,
      refreshComponents
    }
  };
}

export type DesktopControls = ReturnType<typeof useInstanceSession>['controls'];

