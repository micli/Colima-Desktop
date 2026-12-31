// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { ContainerConfiguration, ContainerProperties as Properties, ContainerResourceChanges, ContainerResources, ContainerSummary, DesktopBridge, LocalizedMessage } from '../../types';
import { CreateContainer } from './CreateContainer';
import { dialogKeys, localizedError, tabListKeys, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Tab = 'image' | 'network' | 'mounts' | 'environment' | 'advanced' | 'resources';
type Draft = { cpuShares: string; memoryMiB: string };
type PendingVerification = { expected: ContainerResources; changes: ContainerResourceChanges; warnings: string[] };

const tabs: { id: Tab; label: TranslationKey }[] = [
  { id: 'image', label: 'containerImage' },
  { id: 'network', label: 'createNetworkTab' },
  { id: 'mounts', label: 'mountSettings' },
  { id: 'environment', label: 'environmentVariables' },
  { id: 'advanced', label: 'createAdvancedTab' },
  { id: 'resources', label: 'containerPropertiesResources' }
];
const mebibyte = 1024 ** 2;

function draftFrom(resources: ContainerResources): Draft {
  return { cpuShares: String(resources.cpuShares), memoryMiB: String(resources.memoryBytes / mebibyte) };
}

function parseDraft(draft: Draft): Pick<ContainerResources, 'cpuShares' | 'memoryBytes'> | null {
  if (!draft.cpuShares.trim() || !draft.memoryMiB.trim()) return null;
  const cpuShares = Number(draft.cpuShares);
  const memoryMiB = Number(draft.memoryMiB);
  const memoryBytes = Math.round(memoryMiB * mebibyte);
  if (!Number.isInteger(cpuShares) || (cpuShares !== 0 && (cpuShares < 2 || cpuShares > 262144)) ||
      !Number.isFinite(memoryMiB) || memoryMiB < 0 || !Number.isSafeInteger(memoryBytes) ||
      (memoryMiB > 0 && memoryBytes === 0)) return null;
  return { cpuShares, memoryBytes };
}

export function ContainerProperties({ container, bridge, t, busy, onRefresh, onClose }: {
  container: ContainerSummary;
  bridge: DesktopBridge;
  t: Translate;
  busy: boolean;
  onRefresh(): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<Tab>('image');
  const [details, setDetails] = useState<Properties | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [showEnvironment, setShowEnvironment] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [configuration, setConfiguration] = useState<ContainerConfiguration | null>(null);
  const mounted = useRef(false);
  const working = useRef(false);
  const loadRequest = useRef(0);
  const pendingVerification = useRef<PendingVerification | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (afterLoad?: (current: Properties) => void) => {
    const request = ++loadRequest.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    setWarnings([]);
    try {
      const current = unwrap(await bridge.containerProperties(container.id));
      if (mounted.current && request === loadRequest.current) {
        setDetails(current);
        setDraft(current.resources ? draftFrom(current.resources) : null);
        setNeedsReload(false);
        afterLoad?.(current);
      }
    } catch (reason) {
      if (mounted.current && request === loadRequest.current) {
        setError(localizedError(reason));
        setNeedsReload(true);
      }
    } finally {
      if (mounted.current && request === loadRequest.current) setLoading(false);
    }
  }, [bridge, container.id]);

  useEffect(() => {
    mounted.current = true;
    pendingVerification.current = null;
    void load();
    return () => { mounted.current = false; loadRequest.current++; };
  }, [load]);

  const parsed = draft ? parseDraft(draft) : null;
  const resources = details?.resources;
  const dirty = !!resources && !!draft && (parsed
    ? parsed.cpuShares !== resources.cpuShares || parsed.memoryBytes !== resources.memoryBytes
    : draft.cpuShares !== draftFrom(resources).cpuShares || draft.memoryMiB !== draftFrom(resources).memoryMiB);

  function close() {
    if (working.current || (dirty && !window.confirm(t('settingsDiscard')))) return;
    onClose();
  }

  function reload() {
    if (working.current || (dirty && !window.confirm(t('containerPropertiesReloadConfirm')))) return;
    void load((current) => {
      const pending = pendingVerification.current;
      if (!pending || !current.resources) return;
      pendingVerification.current = null;
      const unapplied: (keyof ContainerResourceChanges)[] = [];
      if (pending.changes.cpuShares !== undefined && pending.changes.cpuShares !== current.resources.cpuShares) unapplied.push('cpuShares');
      if (pending.changes.memoryBytes !== undefined && pending.changes.memoryBytes !== current.resources.memoryBytes) unapplied.push('memoryBytes');
      reportUpdate(pending.expected, pending.changes, current.resources, unapplied, pending.warnings);
    });
  }

  function reportUpdate(expected: ContainerResources, changes: ContainerResourceChanges, current: ContainerResources,
    unapplied: (keyof ContainerResourceChanges)[], originalWarnings: string[]) {
    const additionalWarnings = [...originalWarnings];
    if (changes.memoryBytes !== undefined && current.memorySwapBytes !== expected.memorySwapBytes) {
      additionalWarnings.push(t('containerPropertiesSwapChanged'));
    }
    if ((changes.cpuShares === undefined && current.cpuShares !== expected.cpuShares) ||
        (changes.memoryBytes === undefined && (current.memoryBytes !== expected.memoryBytes ||
          current.memorySwapBytes !== expected.memorySwapBytes))) {
      additionalWarnings.push(t('containerPropertiesConcurrentChange'));
    }
    setWarnings(additionalWarnings);
    if (unapplied.length) {
      const fields = unapplied.map((field) => t(field === 'cpuShares' ? 'containerPropertiesCpuShares' : 'containerPropertiesMemory')).join(', ');
      setError({ key: 'containerPropertiesUnapplied', parameters: { fields } });
    } else {
      setNotice('containerPropertiesSaved');
    }
    if ((changes.cpuShares !== undefined && current.cpuShares !== expected.cpuShares) ||
        (changes.memoryBytes !== undefined && (current.memoryBytes !== expected.memoryBytes ||
          current.memorySwapBytes !== expected.memorySwapBytes))) {
      setConfirmRestart(true);
    }
  }

  async function save() {
    if (!details || !resources || !draft || !dirty || working.current || busy || needsReload) return;
    const next = parseDraft(draft);
    if (!next) {
      setError({ key: 'containerPropertiesInvalidResource', parameters: {} });
      return;
    }
    const expected = resources;
    const changes: ContainerResourceChanges = {};
    if (next.cpuShares !== expected.cpuShares) changes.cpuShares = next.cpuShares;
    if (next.memoryBytes !== expected.memoryBytes) changes.memoryBytes = next.memoryBytes;
    working.current = true;
    setSaving(true);
    setError(null);
    setNotice(null);
    setWarnings([]);
    try {
      const result = unwrap(await bridge.updateContainerResources(container.id, expected, changes));
      if (!mounted.current) return;
      setWarnings(result.warnings);
      if (result.status === 'unverified') {
        pendingVerification.current = { expected, changes, warnings: result.warnings };
        setNeedsReload(true);
        setError({ key: 'containerPropertiesUnverified', parameters: { detail: result.detail } });
        return;
      }
      setDetails({ ...details, resources: result.resources });
      setDraft(draftFrom(result.resources));
      reportUpdate(expected, changes, result.resources, result.unapplied, result.warnings);
    } catch (reason) {
      if (mounted.current) {
        setNeedsReload(true);
        const problem = localizedError(reason);
        setError(problem.key === 'errorContainerResources' ? problem : {
          key: 'errorContainerResources', parameters: { detail: t(problem.key, problem.parameters) }
        });
      }
    } finally {
      working.current = false;
      if (mounted.current) {
        setSaving(false);
        onRefresh();
      }
    }
  }

  function deferRestart() {
    setConfirmRestart(false);
    window.requestAnimationFrame(() => closeButton.current?.focus());
  }

  async function restart() {
    if (working.current || busy) return;
    setConfirmRestart(false);
    working.current = true;
    setSaving(true);
    try {
      unwrap(await bridge.performContainer('restart', container.id));
      if (mounted.current) {
        if (error?.key !== 'containerPropertiesUnapplied') setError(null);
        setNotice('containerPropertiesRestarted');
      }
    } catch (reason) {
      if (mounted.current) {
        const problem = localizedError(reason);
        const previous = error?.key === 'containerPropertiesUnapplied' ? `${t(error.key, error.parameters)} ` : '';
        setError({ key: 'containerPropertiesRestartFailed', parameters: { detail: `${previous}${t(problem.key, problem.parameters)}` } });
      }
    } finally {
      working.current = false;
      if (mounted.current) {
        setSaving(false);
        onRefresh();
        window.requestAnimationFrame(() => closeButton.current?.focus());
      }
    }
  }

  const disabled = busy || saving || loading;
  const visibleTabs = tabs.filter((item) => resources || item.id !== 'resources');
  async function openEditor() {
    if (working.current || busy || (dirty && !window.confirm(t('settingsDiscard')))) return;
    working.current = true;
    setSaving(true);
    setError(null);
    try {
      const initial = unwrap(await bridge.containerConfiguration(container.id));
      if (mounted.current) setConfiguration(initial);
    } catch (reason) {
      if (mounted.current) setError(localizedError(reason));
    } finally {
      working.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  if (configuration) return <CreateContainer t={t} bridge={bridge} busy={busy} socketPath={null}
    editing={{ initial: configuration, apply: (next) => bridge.reconfigureContainer(container.id, next), onApplied: () => {
      onRefresh();
      onClose();
    } }} onClose={() => {
      setConfiguration(null);
      window.requestAnimationFrame(() => document.getElementById('properties-edit-configuration')?.focus());
    }} />;
  return <>
    <div className="dialog-backdrop" inert={confirmRestart} onKeyDown={(event) => dialogKeys(event, close)}>
      <div className="confirm-dialog create-container-dialog container-properties-dialog" role="dialog" aria-modal="true" aria-labelledby="container-properties-title">
        <form noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <h2 id="container-properties-title">{t('containerPropertiesTitle', { name: container.name })}</h2>
          {details && <p>{t(resources ? 'containerPropertiesDescription' : 'containerPropertiesReadOnly')}</p>}
          {resources && (container.project || container.namespace && container.namespace !== 'default') && <div className="create-warning container-properties-managed">{t('containerPropertiesManaged')}</div>}
          {details && <>
            <div className="image-tabs create-tabs" role="tablist" aria-label={t('containerPropertiesTitle', { name: container.name })} onKeyDown={tabListKeys}>
              {visibleTabs.map((item) => <button key={item.id} id={`properties-tab-${item.id}`} type="button" role="tab"
                className={`image-tab${tab === item.id ? ' active' : ''}`} aria-selected={tab === item.id}
                aria-controls={`properties-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1}
                disabled={disabled} onClick={() => setTab(item.id)}>{t(item.label)}</button>)}
            </div>
            <div className="create-tab-panel" id={`properties-panel-${tab}`} role="tabpanel" aria-labelledby={`properties-tab-${tab}`}>
              {tab === 'image' && <dl className="image-details">
                <dt>{t('containerImage')}</dt><dd>{container.image || details.image || '—'}</dd>
                <dt>{t('containerPropertiesConfiguredImage')}</dt><dd>{details.image || '—'}</dd>
                <dt>{t('imageId')}</dt><dd>{details.imageId || '—'}</dd>
                {!!container.imageAliases.length && <><dt>{t('imageTags')}</dt><dd>{container.imageAliases.join(', ')}</dd></>}
              </dl>}
              {tab === 'network' && <div className="container-properties-section">
                <dl className="image-details"><dt>{t('containerPropertiesNetworkMode')}</dt><dd>{details.networkMode || '—'}</dd></dl>
                {details.publishAllPorts && <p>{t('containerPropertiesPublishAll')}</p>}
                <h3>{t('containerPropertiesNetworks')}</h3>
                {details.networks.length ? <ul>{details.networks.map((network) =>
                  <li key={network.name}>{network.name}{network.addresses.length ? ` — ${network.addresses.join(', ')}` : ''}</li>)}</ul>
                  : <p>{t('containerPropertiesNoNetworks')}</p>}
                <h3>{t('portMappings')}</h3>
                <div className="create-entry-table container-properties-table"><table>
                  <thead><tr><th>{t('containerPort')}</th><th>{t('hostAddress')}</th><th>{t('hostPort')}</th></tr></thead>
                  <tbody>{details.ports.length ? details.ports.flatMap((port) =>
                    (port.bindings.length ? port.bindings : [null]).map((binding, index) => <tr key={`${port.port}-${index}`}>
                      <td>{port.port}</td><td>{binding?.hostIp || '—'}</td><td>{binding ? binding.hostPort || t('automaticPort') : '—'}</td>
                    </tr>)) : <tr><td className="empty-state" colSpan={3}>{t('noPortMappings')}</td></tr>}</tbody>
                </table></div>
              </div>}
              {tab === 'mounts' && <div className="create-entry-table container-properties-table"><table>
                <thead><tr><th>{t('mountType')}</th><th>{t('mountSource')}</th><th>{t('mountTarget')}</th><th>{t('bindMountAccess')}</th></tr></thead>
                <tbody>{details.mounts.length ? details.mounts.map((mount, index) => <tr key={`${mount.destination}-${index}`}>
                  <td>{mount.type === 'bind' ? t('bindMount') : mount.type === 'volume' ? t('namedVolume') : mount.type}</td>
                  <td>{mount.name ? `${mount.name} (${mount.source})` : mount.source || '—'}</td>
                  <td>{mount.destination}</td><td>{t(mount.readOnly ? 'mountReadOnly' : 'bindMountReadWrite')}</td>
                </tr>) : <tr><td className="empty-state" colSpan={4}>{t('containerPropertiesNoMounts')}</td></tr>}</tbody>
              </table></div>}
              {tab === 'environment' && <div className="container-properties-section">
                <p>{t('containerPropertiesEnvironmentHint')}</p>
                <button type="button" className="button" onClick={() => setShowEnvironment(!showEnvironment)}>
                  {t(showEnvironment ? 'containerPropertiesHideEnvironment' : 'containerPropertiesShowEnvironment')}
                </button>
                <div className="create-entry-table container-properties-table"><table>
                  <thead><tr><th>{t('environmentName')}</th><th>{t('environmentValue')}</th></tr></thead>
                  <tbody>{details.environment.length ? details.environment.map((entry, index) => {
                    const separator = entry.indexOf('=');
                    const name = separator < 0 ? entry : entry.slice(0, separator);
                    const value = separator < 0 ? '' : entry.slice(separator + 1);
                    return <tr key={`${name}-${index}`}><td>{name}</td>
                      <td><code>{separator < 0 ? '—' : showEnvironment ? value || t('emptyEnvironmentValue') : '••••••'}</code></td></tr>;
                  }) : <tr><td className="empty-state" colSpan={2}>{t('noEnvironment')}</td></tr>}</tbody>
                </table></div>
              </div>}
              {tab === 'advanced' && <div className="container-properties-section">
                <dl className="image-details"><dt>{t('containerPropertiesWorkingDirectory')}</dt><dd>{details.workingDirectory || '—'}</dd></dl>
                <h3>{t('containerPropertiesEntrypoint')}</h3><pre className="container-properties-code"><code>{JSON.stringify(details.entrypoint, null, 2)}</code></pre>
                <h3>{t('containerPropertiesCommand')}</h3><pre className="container-properties-code"><code>{JSON.stringify(details.command, null, 2)}</code></pre>
              </div>}
              {tab === 'resources' && draft && resources && <fieldset className="create-section" disabled={disabled || needsReload}>
                <legend>{t('containerPropertiesResources')}</legend>
                <label className="create-label">{t('containerPropertiesCpuShares')}<input id="properties-cpu-shares" type="number" min="0" step="1"
                  value={draft.cpuShares} onChange={(event) => { setDraft({ ...draft, cpuShares: event.currentTarget.value }); setError(null); setNotice(null); }} /></label>
                <label className="create-label">{t('containerPropertiesMemory')}<input id="properties-memory" type="number" min="0" step="any"
                  value={draft.memoryMiB} onChange={(event) => { setDraft({ ...draft, memoryMiB: event.currentTarget.value }); setError(null); setNotice(null); }} /></label>
                <label className="create-label">{t('containerPropertiesMemorySwap')}<input readOnly
                  value={resources.memorySwapBytes > 0 ? String(resources.memorySwapBytes / mebibyte) : String(resources.memorySwapBytes)} /></label>
                <small>{t('containerPropertiesResourceHint')}</small>
              </fieldset>}
            </div>
            {visibleTabs.filter((item) => item.id !== tab).map((item) =>
              <div key={item.id} id={`properties-panel-${item.id}`} role="tabpanel" aria-labelledby={`properties-tab-${item.id}`} hidden />)}
          </>}
          {loading && <div className="create-progress" role="status">{t('containerPropertiesLoading')}</div>}
          {notice && <div className="create-progress" role="status">{t(notice)}</div>}
          {error && <div className="create-error" role="alert">{t(error.key, error.parameters)}</div>}
          {!!warnings.length && <div className="create-error" role="alert">{t('containerPropertiesWarnings', { detail: warnings.join('; ') })}</div>}
          <div className="dialog-actions">
            {(needsReload || !details && !loading) && <button id="properties-reload" type="button" className="button" disabled={disabled} onClick={reload}>{t('containerPropertiesReload')}</button>}
            <button ref={closeButton} type="button" className={!needsReload && !details && loading ? 'button button-primary' : 'button'} autoFocus disabled={saving} onClick={close}>{t('close')}</button>
            {details && <button id="properties-edit-configuration" type="button" className="button" disabled={disabled || needsReload}
              onClick={() => void openEditor()}>{t('editContainerConfiguration')}</button>}
            {resources && <button id="properties-save" type="submit" className="button button-primary" disabled={disabled || needsReload || !dirty}>{t('saveEntry')}</button>}
          </div>
        </form>
      </div>
    </div>
    {confirmRestart && <div className="dialog-backdrop entry-dialog-backdrop" onKeyDown={(event) => dialogKeys(event, deferRestart)}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="properties-restart-title" aria-describedby="properties-restart-description">
        <h2 id="properties-restart-title">{t('containerPropertiesRestartTitle')}</h2>
        <p id="properties-restart-description">{t('containerPropertiesRestartDescription')}</p>
        {error && <div className="create-error" role="alert">{t(error.key, error.parameters)}</div>}
        {!!warnings.length && <div className="create-error" role="alert">{t('containerPropertiesWarnings', { detail: warnings.join('; ') })}</div>}
        <div className="dialog-actions">
          <button type="button" className="button" autoFocus onClick={deferRestart}>{t('containerPropertiesRestartLater')}</button>
          <button id="properties-restart-now" type="button" className="button button-primary" disabled={busy} onClick={() => void restart()}>{t('containerPropertiesRestartNow')}</button>
        </div>
      </div>
    </div>}
  </>;
}
