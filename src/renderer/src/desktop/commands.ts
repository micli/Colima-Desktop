// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { errorDetail } from '../../../errors';
import type { ColimaGuide, ColimaOperationArgs, ColimaResult, ContainerAction, ContainerCreateRequest, ContainerCreateResult, ContainerCreateStage, ContainerSummary, ImageTarget, ImageTransferProgress } from '../../../types';
import type { UserManualLanguage } from '../../../userManuals';
import type { DesktopControls } from './useInstanceSession';
import { appendLine, errorMessage, installStageKeys, LocalizedError, message, operationKey, transferState, unwrap } from './model';

/**
 * User-initiated mutations. Each command takes the busy gate, tells the bridge
 * to do one thing, then refreshes the session. They do not own snapshot state;
 * the session hook does. A command that starts while another command or a
 * main-process operation is running returns without sending a second request.
 */
export function createDesktopCommands(controls: DesktopControls) {
  const {
    bridge, busyRef, externalBusyRef, mountedRef, requestRef, componentsRequestRef,
    activeProfileRef, socketPathRef, setActiveProfile, setSocketPath, setContainers,
    setMetrics, setContainerError, setMetricsError, setActionError, setGuideError,
    setInstallError, setInstallNotice, setInstalling, setNotice, setBusy, setOperation,
    refresh, refreshComponents
  } = controls;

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
          ...(stage === 'pulling' && pull ? transferState(pull) : {})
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
          message: label, ...transferState(transfer),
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

  async function openUserManual(language: UserManualLanguage) {
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      await bridge.openUserManual(language);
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

  return {
    perform,
    selectProfile,
    installColima,
    performContainers,
    loadContainerImage,
    createContainer,
    runImage,
    pushImage: (target: ImageTarget) => transferImage({ kind: 'push', target }),
    pullHubImage: (repository: string, tag: string) => transferImage({ kind: 'hub', repository, tag }),
    pullPublicHubImage: (repository: string, tag: string) => transferImage({ kind: 'public', repository, tag }),
    refresh: () => {
      setActionError(null);
      setNotice(null);
      void refresh();
    },
    openInstallGuide,
    openProjectRepository,
    openUserManual,
    openColimaGuide
  };
}
