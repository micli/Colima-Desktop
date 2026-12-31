// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { translate } from '../../i18n';
import { baseColimaRuntime, colimaRuntimes, defaultProfileCpu, defaultProfileDisk, defaultProfileMemory, isCreatableColimaRuntime, isIncusRuntime, managementRuntime, maximumProfileDisk, normalizeCreateResources, usableProfileName, validProfileName } from '../../colimaProfiles';
import type { HostCapacity } from '../../colimaProfiles';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaInstance, ImageTransferProgress, LocalizedMessage, ProfileCreateDefaults } from '../../types';
import { AboutDialog } from './AboutDialog';
import { Builds } from './Builds';
import { Containers } from './Containers';
import { Images } from './Images';
import { HubAccount } from './HubAccount';
import { Settings } from './Settings';
import { TerminalPanel, useTerminalPanel } from './TerminalPanel';
import { Volumes } from './Volumes';
import { Icon } from './icons';
import { useDesktop } from './useDesktop';
import { formatBytes } from './format';
import { dialogKeys, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

const gettingStartedGuides = [
  { id: 'profiles', title: 'guideProfiles', description: 'guideProfilesDescription', icon: 'brand' },
  { id: 'configuration', title: 'guideConfiguration', description: 'guideConfigurationDescription', icon: 'settings' },
  { id: 'runtimes', title: 'guideRuntimes', description: 'guideRuntimesDescription', icon: 'layers' },
  { id: 'faq', title: 'guideFaq', description: 'guideFaqDescription', icon: 'wrench' }
] as const;

function bytes(value: unknown, locale: Locale): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  if (value === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.max(0, Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1));
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value / 1024 ** unit)} ${units[unit]}`;
}

function finiteResource(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function accountInitial(account: string): string {
  const first = [...account.trim()][0];
  return first ? first.toLocaleUpperCase() : '?';
}

function sumField(instances: ColimaInstance[], field: 'cpus' | 'memory' | 'disk'): number | null {
  let total = 0;
  for (const instance of instances) {
    const value = finiteResource(instance[field]);
    if (value === null) return null;
    total += value;
  }
  return total;
}

function compared(used: number | null, host: number | null, format: (value: number) => string = String): string {
  if (used === null) return '—';
  return `${format(used)} / ${host === null ? '—' : format(host)}`;
}

const activityStatuses = [
  ['Stopped', 'overviewStopped'],
  ['Broken', 'overviewBroken'],
  ['Starting', 'overviewStarting'],
  ['Stopping', 'overviewStopping']
] as const satisfies ReadonlyArray<readonly [string, TranslationKey]>;

function activityDetail(instances: ColimaInstance[], t: Translate, locale: Locale): string {
  if (instances.length === 0) return t('overviewNoInstances');
  const notes = activityStatuses.flatMap(([status, key]) => {
    const count = instances.filter((item) => item.status === status).length;
    return count > 0 ? [t(key, { count })] : [];
  });
  const known = new Set<string>(['Running', ...activityStatuses.map(([status]) => status)]);
  const other = instances.filter((item) => typeof item.status !== 'string' || !known.has(item.status)).length;
  if (other > 0) notes.push(t('overviewOther', { count: other }));
  if (notes.length === 0) return t('overviewAllRunning');
  return new Intl.ListFormat(locale, { type: 'conjunction', style: 'narrow' }).format(notes);
}

function statusText(status: unknown, t: Translate): string {
  switch (status) {
    case 'Running': return t('running');
    case 'Stopped': return t('stopped');
    case 'Starting': return t('statusStarting');
    case 'Stopping': return t('statusStopping');
    case 'Broken': return t('statusBroken');
    case 'Unknown': return t('unknown');
    default: return typeof status === 'string' && status ? status : t('unknown');
  }
}

function BrandLogo({ className }: { className: string }) {
  return <span className={`brand-logo ${className}`} aria-hidden="true" />;
}

function OperationOverlay({ operation, locale, t }: {
  operation: { message: LocalizedMessage; detail?: string; transfer?: ImageTransferProgress;
    transferMeasurement?: { layer: string; current: number; total: number }; download?: { current: number; total: number }; lines?: string[] };
  locale: Locale;
  t: Translate;
}) {
  const [seconds, setSeconds] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.focus();
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => {
      window.clearInterval(timer);
      window.requestAnimationFrame(() => { if (previous?.isConnected) previous.focus(); });
    };
  }, []);
  const log = (operation.lines ?? (operation.detail ? [operation.detail] : [])).join('\n');
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const { transfer, transferMeasurement } = operation;
  const current = operation.download?.current ?? transferMeasurement?.current;
  const total = operation.download?.total ?? transferMeasurement?.total;
  const measured = current !== undefined && total !== undefined && Number.isFinite(current) &&
    Number.isFinite(total) && current >= 0 && total > 0 && current <= total;
  useLayoutEffect(() => {
    const element = output.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [log, measured]);
  const label = t(operation.message.key, operation.message.parameters);
  return <div className="operation-backdrop">
    <div ref={dialog} className="operation-dialog" role="dialog" aria-modal="true" aria-labelledby="operation-title" tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.preventDefault();
        if (event.key === 'Tab') {
          event.preventDefault();
          if (document.activeElement === output.current) dialog.current?.focus();
          else output.current?.focus();
        }
      }}>
      <div className="operation-heading"><span className="operation-spinner" aria-hidden="true" /><h2 id="operation-title" aria-live="polite">{label}</h2></div>
      <p>{t('waitingOperation')}</p>
      {(measured || operation.message.key === 'pullingImage' || operation.message.key === 'pushingImage') &&
        <progress className="operation-bar" aria-label={transferMeasurement && measured ? t('pullLayer', { layer: transferMeasurement.layer }) : label}
          value={measured ? current : undefined} max={measured ? total : undefined} />}
      {transfer && <div className="operation-detail" role="status">
        {transfer.layer && <strong>{t('pullLayer', { layer: transfer.layer })} · </strong>}{transfer.status}
        {transferMeasurement && measured && <> · {formatBytes(current, locale)} / {formatBytes(total, locale)}</>}
      </div>}
      {operation.download && measured && <div className="operation-detail">{formatBytes(current, locale)} / {formatBytes(total, locale)}</div>}
      <textarea ref={output} className="operation-output" aria-label={t('operationOutput')} readOnly value={log} />
      <div className="operation-elapsed">{t('elapsedOperation', { time })}</div>
    </div>
  </div>;
}

export function App() {
  const desktop = useDesktop(window.desktop);
  const { locale, snapshot, components, componentsError, containers, containerError, metrics, metricsError, loadError, errors, notice, installNotice, installError, installing, busy, search } = desktop;
  const [page, setPage] = useState<'instances' | 'containers' | 'images' | 'volumes' | 'builds'>('instances');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [hubOpen, setHubOpen] = useState(false);
  const [instanceDialog, setInstanceDialog] = useState<{ kind: 'create' } | { kind: 'delete'; name: string } | null>(null);
  const [scopeLocked, setScopeLocked] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profileRuntime, setProfileRuntime] = useState('docker');
  const [profileCpu, setProfileCpu] = useState(String(defaultProfileCpu));
  const [profileMemory, setProfileMemory] = useState(String(defaultProfileMemory));
  const [profileDisk, setProfileDisk] = useState(String(defaultProfileDisk));
  const [createDefaults, setCreateDefaults] = useState<ProfileCreateDefaults>({
    cpu: defaultProfileCpu,
    memory: defaultProfileMemory,
    disk: defaultProfileDisk,
    hostCpus: Math.max(defaultProfileCpu, navigator.hardwareConcurrency || defaultProfileCpu),
    hostMemory: defaultProfileMemory
  });
  const [hostCapacity, setHostCapacity] = useState<HostCapacity | null>(null);
  const resourcesEdited = useRef(false);
  const instanceTrigger = useRef<HTMLElement | null>(null);
  const [hubAccount, setHubAccount] = useState<string | null>(null);
  const [hubAccountError, setHubAccountError] = useState<LocalizedMessage | null>(null);
  const hubAccountRevision = useRef(0);
  const [volumesVisited, setVolumesVisited] = useState(false);
  const [requestedContainerId, setRequestedContainerId] = useState<string | null>(null);
  const [requestedImage, setRequestedImage] = useState<{ profile: string; reference: string } | null>(null);
  const contentRef = useRef<HTMLElement>(null);
  const terminalToggle = useRef<HTMLButtonElement>(null);
  const terminal = useTerminalPanel(desktop.activeProfile);
  useEffect(() => {
    if (!window.desktop) return;
    let active = true;
    void window.desktop.createProfileDefaults().then((result) => {
      if (!active) return;
      const defaults = unwrap(result);
      setCreateDefaults(defaults);
      setHostCapacity({ hostCpus: defaults.hostCpus, hostMemory: defaults.hostMemory });
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (instanceDialog?.kind !== 'create' || resourcesEdited.current) return;
    setProfileCpu(String(createDefaults.cpu));
    setProfileMemory(String(createDefaults.memory));
    setProfileDisk(String(createDefaults.disk));
  }, [instanceDialog, createDefaults]);
  useEffect(() => {
    if (!window.desktop) return;
    const removeSettings = window.desktop.onOpenSettings(() => {
      setAboutOpen(false);
      setSettingsOpen(true);
    });
    const removeAbout = window.desktop.onOpenAbout(() => setAboutOpen(true));
    return () => { removeSettings(); removeAbout(); };
  }, []);
  useEffect(() => {
    if (!window.desktop) return;
    let active = true;
    const revision = hubAccountRevision.current;
    void window.desktop.hubAccount().then((result) => {
      if (active && revision === hubAccountRevision.current) setHubAccount(unwrap(result));
    }).catch((error: unknown) => {
      if (active && revision === hubAccountRevision.current) setHubAccountError(localizedError(error));
    });
    return () => { active = false; };
  }, []);
  const t: Translate = (key, parameters) => translate(locale, key, parameters);
  const instances = snapshot?.instances ?? null;
  const runningInstances = instances?.filter((item) => item.status === 'Running') ?? null;
  const running = runningInstances?.length ?? null;
  const selectedInstance = instances?.find((item) => item.name === desktop.activeProfile);
  const canStopSelected = selectedInstance?.status === 'Running';
  const reportedRuntime = selectedInstance?.runtime;
  const selectedRuntime = baseColimaRuntime(reportedRuntime) ?? (typeof reportedRuntime === 'string' ? reportedRuntime : '');
  const runtime = selectedInstance ? managementRuntime(reportedRuntime) : null;
  const canStartSelected = !!selectedInstance && selectedInstance.status === 'Stopped' && !isIncusRuntime(reportedRuntime);
  const missingInstance = !!instances && !selectedInstance;
  const resourceAvailable = !!canStopSelected && !!runtime && (runtime !== 'docker' || !!desktop.socketPath);
  const dockerAvailable = resourceAvailable && runtime === 'docker';
  const volumesAvailable = resourceAvailable && (runtime === 'docker' || runtime === 'containerd');
  const containerd = runtime === 'containerd';
  const buildArchitecture = selectedInstance?.arch === 'aarch64' || selectedInstance?.arch === 'arm64' ? 'arm64' :
    selectedInstance?.arch === 'x86_64' || selectedInstance?.arch === 'amd64' ? 'amd64' : '';
  const selectedStatus = loadError ? t('statusUnavailable') : !instances ? t('loadingStatus') :
    selectedInstance ? statusText(selectedInstance.status, t) : t('overviewNoInstances');
  const currentInstanceName = selectedInstance?.name ?? (instances ? t('overviewNoInstances') : '—');
  const runtimeLabel = typeof reportedRuntime === 'string' && reportedRuntime ? reportedRuntime : '';
  const currentDetail = selectedInstance ? (runtimeLabel ? `${runtimeLabel} · ${selectedStatus}` : selectedStatus) : instances ? '—' : selectedStatus;
  const runningCpu = runningInstances ? sumField(runningInstances, 'cpus') : null;
  const runningMemory = runningInstances ? sumField(runningInstances, 'memory') : null;
  const allocatedDisk = instances ? sumField(instances, 'disk') : null;
  const hostMemoryBytes = hostCapacity ? hostCapacity.hostMemory * 1024 ** 3 : null;
  const diskDetail = !instances ? '—' : instances.length === 0 ? t('overviewNoDisk')
    : t('diskAllocated', { size: allocatedDisk === null ? '—' : bytes(allocatedDisk, locale) });
  const componentEntries = !components ? [] : containerd ? [['Colima', components.colima]] as const
    : [['Colima', components.colima], ['Buildx', components.buildx]] as const;
  const runtimeVersion = canStopSelected && desktop.runtimeVersion?.profile === desktop.activeProfile && desktop.runtimeVersion.runtime === runtime
    ? desktop.runtimeVersion.result : undefined;
  const missingComponent = componentEntries.some(([, component]) => component.status === 'missing');
  const componentErrors = componentEntries.filter(([, component]) => component.status === 'error');
  const query = search.trim().toLocaleLowerCase();
  const filtered = instances?.filter((item) => item.name.toLocaleLowerCase().includes(query)) ?? [];
  const profileExists = !!instances?.some((item) => item.name === profileName);
  const canUseRuntime = isCreatableColimaRuntime(profileRuntime);
  const hostLimits: HostCapacity = { hostCpus: createDefaults.hostCpus, hostMemory: createDefaults.hostMemory };
  const profileResources = normalizeCreateResources({
    cpu: Number(profileCpu), memory: Number(profileMemory), disk: Number(profileDisk)
  }, hostLimits);
  const canCreateInstance = !!instances || components?.colima.status === 'installed' || components?.colima.status === 'missing';
  const blocked = busy || scopeLocked;

  function closeInstanceDialog() {
    setInstanceDialog(null);
    window.requestAnimationFrame(() => { if (instanceTrigger.current?.isConnected) instanceTrigger.current.focus(); });
  }

  function navigate(nextPage: 'instances' | 'containers' | 'images' | 'volumes' | 'builds') {
    if (nextPage === 'volumes') setVolumesVisited(true);
    if (nextPage !== 'images') setRequestedImage(null);
    setPage(nextPage);
    contentRef.current?.scrollTo({ top: 0 });
  }

  function openContainer(id: string) {
    setRequestedContainerId(id);
    navigate('containers');
  }

  function openImage(reference: string) {
    setRequestedImage({ profile: desktop.activeProfile, reference });
    navigate('images');
  }

  return (
    <>
      <div className="app-content" inert={blocked || instanceDialog !== null}>
      <header className="topbar">
        <div className="brand">
          <BrandLogo className="header-logo" />
          <span>Colima<span className="brand-light"> Desktop</span></span>
          <span className="preview-badge">{t('preview')}</span>
        </div>
        <div className="topbar-right">
          <div className="topbar-controls">
            <span className="topbar-status" role="status"><span className={`status-dot${canStopSelected ? ' running' : loadError ? ' error' : ''}`} />
              {t('activeInstance')}: <span className="topbar-profile" title={selectedInstance ? `${selectedInstance.name}${selectedRuntime ? ` (${selectedRuntime})` : ''}` : currentInstanceName}>
                <span className="topbar-profile-name">{currentInstanceName}</span>
                {selectedRuntime && <span className="topbar-profile-runtime"> ({selectedRuntime})</span>}
              </span>{selectedInstance || !instances ? ` · ${selectedStatus}` : ''}</span>
          </div>
          <button id="open-settings" type="button" className="topbar-button topbar-settings" aria-label={t('settings')} title={t('settings')} onClick={() => setSettingsOpen(true)}><Icon name="settings" /></button>
          <button id="open-hub-account" className={`avatar${hubAccount ? ' signed-in' : ''}`} type="button"
            aria-label={hubAccount ? t('hubSignedIn', { name: hubAccount }) : t('hubSignIn')}
            title={hubAccount ? t('hubSignedIn', { name: hubAccount }) : t('hubSignIn')}
            aria-haspopup="dialog" onClick={() => setHubOpen(true)}>
            {hubAccount ? <span className="avatar-initial" aria-hidden="true">{accountInitial(hubAccount)}</span> : <Icon name="user" />}
            {hubAccount && <span className="avatar-presence" aria-hidden="true" />}
          </button>
        </div>
      </header>

      <div className="app-layout" hidden={settingsOpen}>
        <aside className="sidebar">
          <div className="sidebar-section">{t('workspace')}</div>
          <nav aria-label={t('navigation')}>
            <button id="nav-instances" className={`nav-item${page === 'instances' ? ' active' : ''}`} type="button" aria-current={page === 'instances' ? 'page' : undefined} onClick={() => navigate('instances')}><Icon name="grid" /><span>{t('instances')}</span></button>
            <button id="nav-containers" className={`nav-item${page === 'containers' ? ' active' : ''}`} type="button" aria-current={page === 'containers' ? 'page' : undefined} onClick={() => navigate('containers')}><Icon name="box" /><span>{t('containers')}</span></button>
            <button id="nav-images" className={`nav-item${page === 'images' ? ' active' : ''}`} type="button" aria-current={page === 'images' ? 'page' : undefined} onClick={() => navigate('images')}><Icon name="layers" /><span>{t('images')}</span></button>
            <button id="nav-volumes" className={`nav-item${page === 'volumes' ? ' active' : ''}`} type="button" aria-current={page === 'volumes' ? 'page' : undefined} onClick={() => navigate('volumes')}><Icon name="disk" /><span>{t('volumes')}</span></button>
            <button id="nav-builds" className={`nav-item${page === 'builds' ? ' active' : ''}`} type="button" aria-current={page === 'builds' ? 'page' : undefined} onClick={() => navigate('builds')}><Icon name="wrench" /><span>{t('builds')}</span></button>
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-card">
              <div className="sidebar-card-icon"><BrandLogo className="brand-symbol" /></div>
              <strong>{t('poweredBy')}</strong>
              <p>{t('sidebarDescription')}</p>
              {components ? <dl className="sidebar-components" aria-label={t('componentVersions')}>
                {componentEntries.map(([name, component]) => <div key={name}>
                  <dt>{name}</dt>
                  <dd><span className={`status-dot ${component.status === 'installed' ? 'running' : 'error'}`} aria-hidden="true" />
                    {component.status === 'installed' ? component.version : t(component.status === 'missing' ? 'componentMissing' : 'componentUnavailable')}
                  </dd>
                </div>)}
                {containerd && <div>
                  <dt>containerd</dt>
                  <dd><span className={`status-dot${runtimeVersion?.value ? ' running' : runtimeVersion?.error ? ' error' : ''}`} aria-hidden="true" />
                    {runtimeVersion?.value ?? (runtimeVersion?.error ? t('componentUnavailable') : canStopSelected ? t('loadingStatus') : selectedStatus)}
                  </dd>
                </div>}
              </dl> : !componentsError && <p className="sidebar-install-message" role="status">{t('componentChecking')}</p>}
              {missingComponent && <button id="install-colima" className="button button-primary sidebar-install" type="button" disabled={busy} aria-busy={installing} onClick={() => void desktop.installColima()}><Icon name="download" /><span>{t(installing ? 'installingShort' : 'installLatestColima')}</span></button>}
              {componentErrors.map(([name, component]) => component.status === 'error' &&
                <p key={name} className="sidebar-install-message sidebar-install-error" role="alert">{name}: {t(component.error.key, component.error.parameters)}</p>)}
              {runtimeVersion?.error && <p className="sidebar-install-message sidebar-install-error" role="alert">
                {t(runtimeVersion.error.key, runtimeVersion.error.parameters)}
              </p>}
              {componentsError && <p className="sidebar-install-message sidebar-install-error" role="alert">{t(componentsError.key, componentsError.parameters)}</p>}
              {(componentsError || componentErrors.length > 0 || runtimeVersion?.error) &&
                <button className="text-button guide-button" type="button" disabled={busy}
                  onClick={() => runtimeVersion?.error ? desktop.refresh() : void desktop.refreshComponents()}>{t('componentRetry')}</button>}
              {installNotice && <p className="sidebar-install-message" role="status">{t(installNotice.key, installNotice.parameters)}</p>}
              {installError && <p className="sidebar-install-message sidebar-install-error" role="alert">{t(installError.key, installError.parameters)}</p>}
              {components?.colima.status !== 'installed' &&
                <button className="text-button guide-button" type="button" onClick={() => void desktop.openInstallGuide()}><span>{t('installGuide')}</span><Icon name="arrow" /></button>}
            </div>
            <div className="sidebar-version">COLIMA DESKTOP <span>{__ABOUT_INFO__.version}</span></div>
            <button id="open-about" className="button button-primary sidebar-about" type="button" aria-haspopup="dialog" onClick={() => setAboutOpen(true)}>{t('menuAbout')}</button>
          </div>
        </aside>

        <main className="main-content" ref={contentRef}>
          <div className="content-wrap">
            <div className="main-notice-slot">
              <div id="error" className="notice notice-error" role="alert" hidden={errors.length === 0}>
                <span id="error-text">{errors.map((error) => t(error.key, error.parameters)).join(' ')}</span>
                <button className="text-button guide-button" type="button" onClick={() => void desktop.openInstallGuide()}><span>{t('viewInstallGuide')}</span><Icon name="external" /></button>
              </div>
              <div id="notice" className="notice" role="status" hidden={!notice}>{notice ? t(notice.key, notice.parameters) : ''}</div>
            </div>
            <div hidden={page !== 'instances'}>
            <section className="page-heading">
              <div>
                <div className="eyebrow"><span>{t('workspace')}</span><span className="separator">/</span><span>{t('instances')}</span></div>
                <h1>{t('instances')}</h1>
                <p>{t('pageDescription')}</p>
              </div>
              <div className="instance-heading-actions">
                <button id="create-instance" className="button button-primary" type="button" disabled={!canCreateInstance || busy} onClick={(event) => {
                  instanceTrigger.current = event.currentTarget;
                  resourcesEdited.current = false;
                  setProfileName('');
                  setProfileRuntime('docker');
                  setProfileCpu(String(createDefaults.cpu));
                  setProfileMemory(String(createDefaults.memory));
                  setProfileDisk(String(createDefaults.disk));
                  setInstanceDialog({ kind: 'create' });
                }}><Icon name="plus" />{t('createProfile')}</button>
              </div>
            </section>

            <p className="instance-scope-hint">{t('profileScopeHint')}</p>
            <section className="overview" aria-label={t('overview')}>
              <div className="metric">
                <div className="metric-icon blue"><Icon name="server" /></div>
                <div>
                  <span>{t('activeInstance')}</span>
                  <strong className="metric-name" title={currentInstanceName}>{currentInstanceName}</strong>
                  <small>{currentDetail}</small>
                </div>
              </div>
              <div className="metric">
                <div className="metric-icon green"><Icon name="play" /></div>
                <div>
                  <span>{t('instanceActivity')}</span>
                  <strong><span id="running-count">{running ?? '—'}</span> / <span id="total-count">{instances?.length ?? '—'}</span></strong>
                  <small>{instances ? activityDetail(instances, t, locale) : '—'}</small>
                </div>
              </div>
              <div className="metric">
                <div className="metric-icon violet"><Icon name="grid" /></div>
                <div>
                  <span>{t('instanceResources')}</span>
                  <strong className="metric-resources">
                    <span id="cpu-count">{t('resourceCpu', { value: compared(runningCpu, hostCapacity?.hostCpus ?? null) })}</span>
                    <span>{t('resourceMemory', { value: compared(runningMemory, hostMemoryBytes, (value) => bytes(value, locale)) })}</span>
                  </strong>
                  <small>{diskDetail}</small>
                </div>
              </div>
            </section>

            <section className="instances-section">
              <div className="section-heading">
                <div><h2>{t('allInstances')}</h2><p>{t('manageInstances')}</p></div>
                <div className="table-tools">
                  <label className="search"><Icon name="search" /><input id="search" type="search" placeholder={t('searchInstances')} aria-label={t('searchInstances')} value={search} onChange={(event) => desktop.setSearch(event.currentTarget.value)} /></label>
                  <button id="refresh" className="button button-icon" type="button" title={t('refreshInstances')} aria-label={t('refreshInstances')} onClick={desktop.refresh}><Icon name="refresh" /></button>
                </div>
              </div>
              <div className="table-container">
                <table>
                  <thead><tr><th>{t('name')}</th><th>{t('status')}</th><th>{t('architecture')}</th><th>CPU</th><th>{t('memory')}</th><th>{t('disk')}</th><th>{t('runtime')}</th><th className="actions-header">{t('actions')}</th></tr></thead>
                  <tbody id="instance-rows">
                    {!instances && <tr><td className="empty-state" colSpan={8}>{t(loadError ? 'loadFailed' : 'loadingStatus')}</td></tr>}
                    {instances && filtered.length === 0 && <tr><td className="empty-state" colSpan={8}>{t(query ? 'noMatches' : 'noInstances')}</td></tr>}
                    {filtered.map((instance) => {
                      const action = instance.status === 'Running' ? 'stop' : instance.status === 'Stopped' ? 'start' : null;
                      const startBlocked = action === 'start' && isIncusRuntime(instance.runtime);
                      const canDelete = instance.status === 'Stopped' || instance.status === 'Broken';
                      return (
                        <tr key={instance.name}>
                          <td className="instance-name">{instance.name}</td>
                          <td><span className="status"><span className={`status-dot${instance.status === 'Running' ? ' running' : ''}`} />{statusText(instance.status, t)}</span></td>
                          <td>{typeof instance.arch === 'string' && instance.arch || '—'}</td>
                          <td>{typeof instance.cpus === 'number' && Number.isFinite(instance.cpus) ? String(instance.cpus) : '—'}</td>
                          <td>{bytes(instance.memory, locale)}</td>
                          <td>{bytes(instance.disk, locale)}</td>
                          <td>{typeof instance.runtime === 'string' && instance.runtime || '—'}</td>
                          <td><div className="instance-row-actions">
                            {action && <button className="row-action" type="button" aria-label={t('actionLabel', { action: t(action), name: instance.name })}
                              disabled={busy || startBlocked} title={startBlocked ? t('errorRuntimeUnsupported') : undefined}
                              onClick={() => void desktop.perform(action, instance.name)}>{t(action)}</button>}
                            <button className="row-action" type="button" disabled={busy || !usableProfileName(instance.name) || instance.name === desktop.activeProfile}
                              aria-label={t('actionLabel', { action: t(instance.name === desktop.activeProfile ? 'profileActive' : 'profileUse'), name: instance.name })}
                              onClick={() => void desktop.selectProfile(instance.name)}>{t(instance.name === desktop.activeProfile ? 'profileActive' : 'profileUse')}</button>
                            <button className="row-action danger" type="button" disabled={busy || !canDelete || !usableProfileName(instance.name)}
                              title={t(canDelete ? 'deleteProfile' : 'profileStopBeforeDelete')}
                              aria-label={t('actionLabel', { action: t('deleteProfile'), name: instance.name })}
                              onClick={(event) => { instanceTrigger.current = event.currentTarget; setInstanceDialog({ kind: 'delete', name: instance.name }); }}><Icon name="trash" /></button>
                          </div></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="table-footer instance-table-footer" id="table-count">
                <span>{instances ? t('shownCount', { shown: filtered.length, total: instances.length }) : t(loadError ? 'instancesUnavailable' : 'loadingInstances')}</span>
              </div>
            </section>

            <section className="getting-started">
              <div className="section-heading"><div><h2>{t('gettingStarted')}</h2><p>{t('gettingStartedDescription')}</p></div></div>
              {desktop.guideError && <div className="notice notice-error" role="alert">{t(desktop.guideError.key, desktop.guideError.parameters)}</div>}
              <div className="guide-grid">
                {gettingStartedGuides.map((guide) => <div className="guide-card" key={guide.id}>
                  <div className={`guide-icon${guide.id === 'configuration' ? ' teal' : ''}`}>
                    {guide.icon === 'brand' ? <BrandLogo className="brand-symbol" /> : <Icon name={guide.icon} />}
                  </div>
                  <div className="guide-content"><strong>{t(guide.title)}</strong><p>{t(guide.description)}</p>
                    <button id={`guide-${guide.id}`} className="text-button guide-button" type="button"
                      aria-label={t('guideOpenLabel', { name: t(guide.title) })} onClick={() => void desktop.openColimaGuide(guide.id)}>
                      <span>{t('guideOpen')}</span><Icon name="external" />
                    </button>
                  </div>
                </div>)}
              </div>
            </section>
            </div>
            <div hidden={page !== 'containers'}>
              <Containers key={desktop.activeProfile} t={t} locale={locale} containers={containers} metrics={metrics} metricsFailed={!!metricsError} visible={page === 'containers' && !settingsOpen}
                loading={!instances && !loadError || resourceAvailable && !containers && !containerError}
                unavailable={!containers && (!!loadError || !!containerError) || !!instances && !resourceAvailable && !canStartSelected}
                stopped={!!instances && !canStopSelected && canStartSelected} missing={missingInstance} busy={busy} refresh={desktop.refresh}
                socketPath={dockerAvailable ? desktop.socketPath : null} containerdProfile={containerd ? desktop.activeProfile : undefined}
                requestedContainerId={requestedContainerId} onRequestedContainerHandled={() => setRequestedContainerId(null)}
                perform={desktop.performContainers} loadImage={desktop.loadContainerImage} bridge={window.desktop} create={desktop.createContainer}
                openShell={resourceAvailable && window.desktop && terminal.canAdd ? terminal.add : undefined} />
            </div>
            {page === 'images' && <Images key={desktop.activeProfile} t={t} locale={locale} bridge={window.desktop} available={resourceAvailable} containerd={containerd}
              requestedImageReference={requestedImage?.profile === desktop.activeProfile ? requestedImage.reference : null}
              onRequestedImageHandled={() => setRequestedImage(null)}
              loading={!instances && !loadError} stopped={!!instances && !canStopSelected && canStartSelected} missing={missingInstance}
              busy={busy} onScopeLock={setScopeLocked} create={desktop.createContainer} pushImage={desktop.pushImage} hubAccount={hubAccount}
              socketPath={dockerAvailable ? desktop.socketPath : null} containerdProfile={containerd ? desktop.activeProfile : undefined}
              onHubSignIn={() => setHubOpen(true)} pullHubImage={desktop.pullHubImage} pullPublicHubImage={desktop.pullPublicHubImage} />}
            {volumesVisited && <div hidden={page !== 'volumes'}><Volumes key={desktop.activeProfile} t={t} locale={locale} bridge={window.desktop} available={volumesAvailable}
              containerd={containerd} visible={page === 'volumes'} loading={!instances && !loadError} stopped={!!instances && !canStopSelected && canStartSelected} missing={missingInstance} busy={busy}
              onScopeLock={setScopeLocked} onOpenContainer={openContainer} /></div>}
            {page === 'builds' && <Builds key={desktop.activeProfile} t={t} locale={locale} bridge={window.desktop} profile={desktop.activeProfile} visible={!settingsOpen}
              runtime={runtime} available={resourceAvailable} missing={missingInstance} architecture={buildArchitecture} onOpenImage={openImage} />}
          </div>
        </main>
      </div>

      {settingsOpen && <Settings t={t} locale={locale} theme={desktop.theme} bridge={window.desktop} busy={busy}
        preferenceErrors={desktop.preferenceErrors} installNotice={installNotice} installError={installError} installing={installing} onInstall={desktop.installColima}
        onLanguage={desktop.changeLanguage} onTheme={desktop.changeTheme}
        onClose={() => setSettingsOpen(false)} />}

      {window.desktop && <TerminalPanel panel={terminal} bridge={window.desktop} t={t} visible={terminal.open && !settingsOpen} hide={() => {
        terminal.toggle();
        terminalToggle.current?.focus();
      }} />}
      <footer className="statusbar">
        <div><span id="status-dot" className={`status-dot${loadError ? ' error' : running ? ' running' : ''}`} /><span id="footer-status">{loadError ? t('statusUnavailable') : instances ? t('runningCount', { count: running ?? 0 }) : t('connecting')}</span></div>
        <div className="statusbar-right">
          <span id="footer-version">{snapshot?.version || `Colima Desktop · ${t('preview')}`}</span>
          <button id="terminal-toggle" ref={terminalToggle} type="button" className="terminal-button" aria-expanded={terminal.open && !settingsOpen}
            aria-controls="terminal-panel" disabled={!window.desktop || settingsOpen} onClick={terminal.toggle}><Icon name="terminal" />{t('terminal')}</button>
        </div>
      </footer>
      </div>
      {instanceDialog && <div className="dialog-backdrop" inert={blocked} onKeyDown={(event) => dialogKeys(event, closeInstanceDialog)}>
        <div className={`confirm-dialog${instanceDialog.kind === 'create' ? ' instance-dialog' : ''}`} role={instanceDialog.kind === 'delete' ? 'alertdialog' : 'dialog'} aria-modal="true"
          aria-labelledby="instance-dialog-title" aria-describedby="instance-dialog-description">
          {instanceDialog.kind === 'create' ? <form onSubmit={(event) => {
            event.preventDefault();
            if (!validProfileName(profileName) || profileExists || !isCreatableColimaRuntime(profileRuntime) || !canUseRuntime || !profileResources) return;
            closeInstanceDialog();
            void desktop.perform('create', profileName, profileRuntime, profileResources);
          }}>
            <h2 id="instance-dialog-title">{t('createProfile')}</h2>
            <p id="instance-dialog-description">{t('createProfileDescription')}</p>
            <label className="settings-field"><span>{t('name')}</span>
              <input autoFocus value={profileName} maxLength={52} aria-describedby="profile-name-hint" onChange={(event) => setProfileName(event.currentTarget.value)} />
              <small id="profile-name-hint">{t('profileNameHint')}</small>
            </label>
            <label className="settings-field"><span>{t('runtime')}</span>
              <select id="profile-runtime" value={profileRuntime} aria-describedby="profile-runtime-hint" onChange={(event) => setProfileRuntime(event.currentTarget.value)}>
                {colimaRuntimes.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
              <small id="profile-runtime-hint">{t('profileRuntimeHint')}</small>
            </label>
            <div className="instance-resources">
              <label className="settings-field"><span>{t('settingsCpu')}</span>
                <input id="profile-cpu" type="number" min="1" max={hostLimits.hostCpus} step="1" value={profileCpu} aria-describedby="profile-resources-hint"
                  onChange={(event) => { resourcesEdited.current = true; setProfileCpu(event.currentTarget.value); }} />
              </label>
              <label className="settings-field"><span>{t('settingsMemory')}</span>
                <input id="profile-memory" type="number" min="1" max={hostLimits.hostMemory} step="0.5" value={profileMemory} aria-describedby="profile-resources-hint"
                  onChange={(event) => { resourcesEdited.current = true; setProfileMemory(event.currentTarget.value); }} />
              </label>
              <label className="settings-field"><span>{t('settingsDisk')}</span>
                <input id="profile-disk" type="number" min="1" max={maximumProfileDisk} step="1" value={profileDisk} aria-describedby="profile-resources-hint"
                  onChange={(event) => { resourcesEdited.current = true; setProfileDisk(event.currentTarget.value); }} />
              </label>
            </div>
            <small id="profile-resources-hint" className="settings-hint instance-resources-hint">{t('profileResourcesHint')}</small>
            {profileName && (!validProfileName(profileName) || profileExists) && <p role="alert">{t(profileExists ? 'profileExisting' : 'profileNameInvalid')}</p>}
            {!profileResources && <p role="alert">{t('profileResourcesInvalid')}</p>}
            <div className="dialog-actions"><button type="button" className="button" onClick={closeInstanceDialog}>{t('cancel')}</button>
              <button type="submit" className="button button-primary" disabled={!validProfileName(profileName) || profileExists || !canUseRuntime || !profileResources}>{t('createAndStart')}</button></div>
          </form> : <>
            <h2 id="instance-dialog-title">{t('deleteProfile')}</h2>
            <p id="instance-dialog-description">{t('profileDeleteWarning', { name: instanceDialog.name })}</p>
            <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeInstanceDialog}>{t('cancel')}</button>
              <button type="button" className="button button-danger" onClick={() => {
                const name = instanceDialog.name;
                closeInstanceDialog();
                void desktop.perform('delete', name);
              }}>{t('deleteProfile')}</button></div>
          </>}
        </div>
      </div>}
      {aboutOpen && !blocked && <AboutDialog t={t} onOpenRepository={() => void desktop.openProjectRepository()} onClose={() => setAboutOpen(false)} />}
      {hubOpen && !blocked && <HubAccount t={t} bridge={window.desktop} account={hubAccount} accountError={hubAccountError} useToken={containerd}
        onAccount={(account) => { hubAccountRevision.current++; setHubAccount(account); setHubAccountError(null); }} onClose={() => setHubOpen(false)} />}
      {blocked && <OperationOverlay operation={desktop.operation ?? { message: { key: 'operationInProgress', parameters: {} } }} locale={locale} t={t} />}
    </>
  );
}
