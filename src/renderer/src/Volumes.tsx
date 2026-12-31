// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { DesktopBridge, LocalizedMessage, VolumeSizeReport, VolumeSnapshot, VolumeSummary } from '../../types';
import { composeProjectLabel, composeVolumeLabel } from '../../volumes';
import { formatBytes, relativeTime } from './format';
import { Icon } from './icons';
import { applyRefreshResult, showLoadingPlaceholder } from './quietRefresh';
import { BridgeError, dialogKeys, localizedError, unwrap, useDismissableDetails } from './uiUtils';
import { filterVolumes, volumeBytes } from './volumeUtils';
import type { VolumeFilter, VolumeSort } from './volumeUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'created' | 'size' | 'driver';
type Dialog =
  | { kind: 'clone'; volume: VolumeSummary }
  | { kind: 'delete'; volumes: VolumeSummary[] }
  | { kind: 'create' }
  | { kind: 'unused'; volumes: VolumeSummary[] }
  | { kind: 'details'; volume: VolumeSummary };

const columns: { id: Column; label: TranslationKey }[] = [
  { id: 'created', label: 'imageCreated' },
  { id: 'size', label: 'imageSize' },
  { id: 'driver', label: 'volumeDriver' }
];

interface Props {
  t: Translate;
  locale: Locale;
  bridge: DesktopBridge | undefined;
  available: boolean;
  containerd: boolean;
  visible: boolean;
  loading: boolean;
  stopped: boolean;
  missing: boolean;
  busy: boolean;
  onScopeLock(locked: boolean): void;
  onOpenContainer(id: string): void;
}

export function Volumes({ t, locale, bridge, available, containerd, visible, loading, stopped, missing, busy, onScopeLock, onOpenContainer }: Props) {
  const columnPicker = useDismissableDetails();
  const [snapshot, setSnapshot] = useState<VolumeSnapshot | null>(null);
  const [sizes, setSizes] = useState<VolumeSizeReport | null>(null);
  const [loadingVolumes, setLoadingVolumes] = useState(false);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [sizeError, setSizeError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [working, setWorking] = useState(false);
  const [query, setQuery] = useState('');
  const [mountQuery, setMountQuery] = useState('');
  const [filter, setFilter] = useState<VolumeFilter>('all');
  const [sort, setSort] = useState<VolumeSort>('name');
  const [ascending, setAscending] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [visibleColumns, setVisibleColumns] = useState<Column[]>(['created', 'size']);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [destination, setDestination] = useState('');
  const [createdName, setCreatedName] = useState('');
  const mounted = useRef(false);
  const active = useRef(false);
  const snapshotRef = useRef<VolumeSnapshot | null>(null);
  const sizesRef = useRef<VolumeSizeReport | null>(null);
  const request = useRef(0);
  const refreshing = useRef(false);
  const workingRef = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const volumeNames = useRef<string[] | null>(null);
  const docker = !containerd && snapshot?.runtime !== 'containerd';
  const optionalColumns = columns.filter((column) => docker || column.id === 'size');

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async (includeSizes = true) => {
    const current = ++request.current;
    refreshing.current = true;
    if (showLoadingPlaceholder(snapshotRef.current !== null, true)) setLoadingVolumes(true);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listVolumes());
      if (!active.current || current !== request.current) return;
      snapshotRef.current = result;
      setSnapshot(result);
      setLoadError(null);
      setLoadingVolumes(false);
      const names = result.volumes.map((volume) => volume.name).sort();
      const changed = !volumeNames.current || names.length !== volumeNames.current.length ||
        names.some((name, index) => name !== volumeNames.current?.[index]);
      volumeNames.current = names;
      if (!includeSizes && !changed) return;
      if (!sizesRef.current) {
        setSizes(null);
        setSizeError(null);
      }
      try {
        const usage = unwrap(await bridge.volumeSizes());
        if (!active.current || current !== request.current) return;
        sizesRef.current = usage;
        setSizes(usage);
        setSizeError(null);
      } catch (error) {
        if (active.current && current === request.current) {
          if (!sizesRef.current) setSizes(null);
          setSizeError(localizedError(error));
        }
      }
    } catch (error) {
      if (active.current && current === request.current) {
        const retained = applyRefreshResult(snapshotRef.current, null, true);
        snapshotRef.current = retained;
        setSnapshot(retained);
        setLoadError(localizedError(error));
      }
    } finally {
      if (current === request.current) {
        refreshing.current = false;
        if (active.current) setLoadingVolumes(false);
      }
    }
  }, [bridge]);

  useEffect(() => {
    active.current = available;
    if (!available) {
      snapshotRef.current = null;
      sizesRef.current = null;
      setSnapshot(null);
      setSizes(null);
      volumeNames.current = null;
      setLoadError(null);
      setSizeError(null);
      setSelected([]);
      setDialog(null);
      return;
    }
    return () => {
      active.current = false;
      request.current++;
      refreshing.current = false;
    };
  }, [available]);

  useEffect(() => {
    if (!available || !visible) return;
    if (!workingRef.current) void refresh();
    const timer = window.setInterval(() => {
      if (!workingRef.current && !refreshing.current) void refresh(false);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [available, visible, refresh]);

  const all = available ? snapshot?.volumes ?? [] : [];
  const hostMounts = available ? snapshot?.bindMounts ?? [] : [];
  const sizeMap = sizes?.available ? sizes.sizes : null;
  const filtered = filterVolumes(all, query, filter, sort, ascending, sizeMap);
  const chosen = filtered.filter((volume) => selected.includes(volume.name));
  const unused = all.filter((volume) => !volume.inUse);
  const disabled = busy || working || showLoadingPlaceholder(snapshot !== null, loadingVolumes) || !available;
  const shownColumns = optionalColumns.filter((column) => visibleColumns.includes(column.id));
  const shownColumnIds = new Set(shownColumns.map((column) => column.id));
  const mountSearch = mountQuery.trim().toLocaleLowerCase();
  const shownMounts = hostMounts.filter((mount) => !mountSearch ||
    [mount.source, mount.destination, mount.containerName, mount.containerState].some((value) => value.toLocaleLowerCase().includes(mountSearch)));
  const totals = volumeBytes(all, sizeMap);
  const reclaimable = volumeBytes(unused, sizeMap);

  useEffect(() => {
    const visibleNames = new Set(filterVolumes(snapshot?.volumes ?? [], query, filter, sort, ascending, sizes?.available ? sizes.sizes : null).map((volume) => volume.name));
    setSelected((previous) => previous.filter((name) => visibleNames.has(name)));
  }, [snapshot, query, filter, sort, ascending, sizes]);

  function closeDialog() {
    setDialog(null);
    window.requestAnimationFrame(() => returnFocus.current?.focus());
  }

  function openDialog(next: Dialog, target: HTMLElement) {
    returnFocus.current = target;
    setActionError(null);
    if (next.kind === 'clone') setDestination(`${next.volume.name.slice(0, 250)}-copy`);
    if (next.kind === 'create') setCreatedName('');
    setDialog(next);
  }

  function setChecked(targets: VolumeSummary[], checked: boolean) {
    const names = new Set(targets.map((volume) => volume.name));
    setSelected((previous) => checked
      ? [...new Set([...previous, ...names])]
      : previous.filter((name) => !names.has(name)));
  }

  function toggleSort(next: VolumeSort) {
    if (sort === next) setAscending(!ascending);
    else {
      setSort(next);
      setAscending(next === 'name');
    }
  }

  function openContainer(id: string) {
    closeDialog();
    onOpenContainer(id);
  }

  function sizeText(name: string): string {
    const known = sizes?.available && Object.hasOwn(sizes.sizes, name) ? sizes.sizes[name] : undefined;
    if (known != null) return formatBytes(known, locale);
    if (sizeError) return '—';
    if (!sizes) return t('volumeSizeCalculating');
    if (!sizes.available) return t('volumeSizeUnavailable');
    return '—';
  }

  async function perform(action: Exclude<Dialog, { kind: 'details' }>) {
    if (workingRef.current || busy) return;
    workingRef.current = true;
    onScopeLock(true);
    request.current++;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    const name = action.kind === 'create' ? createdName.trim() : action.kind === 'clone' ? destination.trim() : '';
    closeDialog();
    let completed = 0;
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      if (action.kind === 'clone') {
        unwrap(await bridge.cloneVolume(action.volume.name, name));
        if (mounted.current) setNotice({ key: 'volumeCloneComplete', parameters: { name } });
      } else if (action.kind === 'create') {
        unwrap(await bridge.createVolume(name));
        if (mounted.current) setNotice({ key: 'volumeCreateComplete', parameters: { name } });
      } else {
        for (const volume of action.volumes) {
          unwrap(await bridge.removeVolume(volume.name));
          completed++;
          if (mounted.current) setSelected((previous) => previous.filter((item) => item !== volume.name));
        }
      }
    } catch (error) {
      if (mounted.current) setActionError(localizedError(error));
    } finally {
      if (mounted.current && completed) setNotice({ key: 'volumeDeleteComplete', parameters: { count: completed } });
      if (active.current) await refresh();
      workingRef.current = false;
      if (mounted.current) setWorking(false);
      onScopeLock(false);
    }
  }

  const blockedSelection = chosen.some((volume) => volume.inUse);
  return <section id="volumes" className="instances-section">
    <div className="section-heading">
      <div><h1>{t('volumes')}</h1><p>{t('volumesDescription')}</p></div>
      <div className="section-actions">
        <button id="create-volume" className="button button-primary" type="button" disabled={disabled}
          onClick={(event) => openDialog({ kind: 'create' }, event.currentTarget)}><Icon name="plus" /><span>{t('createVolume')}</span></button>
        <button id="refresh-volumes" className="button button-icon" type="button" title={t('refreshVolumes')} aria-label={t('refreshVolumes')} disabled={disabled}
          onClick={() => { setActionError(null); setNotice(null); void refresh(); }}><Icon name="refresh" /></button>
      </div>
    </div>
    {containerd && <p className="instance-scope-hint">{t('containerdNamespaceHint')}</p>}
    <div className="message-slot">
      {loadError && <div className="notice notice-error" role="alert">{t(loadError.key, loadError.parameters)}</div>}
      {sizeError && <div className="notice notice-error" role="alert">{t(sizeError.key, sizeError.parameters)}</div>}
      {actionError && <div className="notice notice-error" role="alert">{t(actionError.key, actionError.parameters)}</div>}
      {!!snapshot?.warnings.length && <div className="notice notice-error" role="alert">{t('volumeWarnings', { detail: snapshot.warnings.join('; ') })}</div>}
      {notice && <div className="notice" role="status">{t(notice.key, notice.parameters)}</div>}
      {working && <div className="notice" role="status">{t('operationInProgress')}</div>}
    </div>
    {snapshot && available && <div className="image-overview">
      <div>
        <span>{t('volumeStorage')}</span>
        <strong>{!sizes && !sizeError ? t('volumeSizeCalculating') : !sizes?.available ? t('volumeSizeUnavailable') :
          t(totals.unknown ? 'volumeStoragePartial' : 'volumeStorageSummary', { used: formatBytes(totals.known, locale), count: all.length })}</strong>
        <small>{sizes?.available ? t(reclaimable.unknown ? 'volumeReclaimablePartial' : 'volumeReclaimable', { size: formatBytes(reclaimable.known, locale), count: unused.length }) : ''}</small>
      </div>
    </div>}
    <h2 className="volume-list-heading">{t('namedVolumesHeading')}</h2>
    <div className="container-tools">
      <label className="search"><Icon name="search" /><input id="volume-search" type="search" placeholder={t('searchVolumes')} aria-label={t('searchVolumes')} value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      <label className="namespace-picker"><span>{t('volumeFilter')}</span><select id="volume-filter" value={filter} onChange={(event) => {
        const value = event.currentTarget.value;
        if (value === 'all' || value === 'used' || value === 'unused') setFilter(value);
      }}>
        <option value="all">{t('allVolumes')}</option><option value="used">{t('volumeInUse')}</option><option value="unused">{t('volumeUnused')}</option>
      </select></label>
      {!!optionalColumns.length && <details ref={columnPicker} className="column-picker"><summary className="button">{t('columns')}</summary><div className="popup-menu">
        {optionalColumns.map((column) => <label key={column.id}><input type="checkbox" checked={visibleColumns.includes(column.id)} onChange={(event) => setVisibleColumns(event.currentTarget.checked ? [...visibleColumns, column.id] : visibleColumns.filter((id) => id !== column.id))} />{t(column.label)}</label>)}
      </div></details>}
      <button id="delete-unused-volumes" className="button" type="button" disabled={disabled || !unused.length}
        onClick={(event) => openDialog({ kind: 'unused', volumes: unused }, event.currentTarget)}>{t('deleteUnusedVolumes')}</button>
      {chosen.length > 0 && <span className="selection-count">{t('selectedVolumes', { count: chosen.length })}{blockedSelection ? ` — ${t('volumeDeleteBlocked')}` : ''}</span>}
      {chosen.length > 0 && <button className="button button-danger volume-bulk-delete" type="button" disabled={disabled || blockedSelection}
        title={blockedSelection ? t('volumeDeleteBlocked') : undefined}
        onClick={(event) => openDialog({ kind: 'delete', volumes: chosen }, event.currentTarget)}>{t('deleteVolume')}</button>}
    </div>
    <div className="table-container container-table"><table>
      <thead><tr>
        <th><input type="checkbox" aria-label={t('selectAllVolumes')} checked={filtered.length > 0 && chosen.length === filtered.length}
          ref={(input) => { if (input) input.indeterminate = chosen.length > 0 && chosen.length < filtered.length; }} disabled={disabled || !filtered.length}
          onChange={(event) => setChecked(filtered, event.currentTarget.checked)} /></th>
        <th aria-sort={sort === 'name' ? (ascending ? 'ascending' : 'descending') : 'none'}><button className="volume-sort" type="button" aria-label={t('sortVolumeName')} onClick={() => toggleSort('name')}>{t('name')} {sort === 'name' ? (ascending ? '↑' : '↓') : ''}</button></th>
        <th>{t('volumeContainers')}</th>
        {shownColumns.map((column) => column.id === 'size'
          ? <th key={column.id} aria-sort={sort === 'size' ? (ascending ? 'ascending' : 'descending') : 'none'}><button className="volume-sort" type="button" aria-label={t('sortVolumeSize')} onClick={() => toggleSort('size')}>{t(column.label)} {sort === 'size' ? (ascending ? '↑' : '↓') : ''}</button></th>
          : <th key={column.id}>{t(column.label)}</th>)}
        <th className="actions-header">{t('actions')}</th>
      </tr></thead>
      <tbody id="volume-rows">
        {(!available || !snapshot || !filtered.length) && <tr><td className="empty-state" colSpan={shownColumns.length + 4}>
          {t(loading || available && !snapshot && !loadError ? 'loadingVolumes' : missing ? 'noInstances' : stopped ? 'volumesStopped' : !available || loadError ? 'volumesUnavailable' : all.length ? 'noVolumeMatches' : 'noVolumes')}
        </td></tr>}
        {filtered.map((volume) => {
          const project = volume.labels[composeProjectLabel];
          const composeVolume = volume.labels[composeVolumeLabel];
          return <tr key={volume.name}>
          <td><input type="checkbox" aria-label={t('selectVolume', { name: volume.name })} checked={selected.includes(volume.name)} disabled={disabled} onChange={(event) => setChecked([volume], event.currentTarget.checked)} /></td>
          <td className="instance-name"><span className={`status-dot image-status${volume.inUse ? ' running' : ''}`} role="img" aria-label={t(volume.inUse ? 'volumeInUse' : 'volumeUnused')} />
            <button type="button" className="text-button volume-name" title={volume.name} onClick={(event) => openDialog({ kind: 'details', volume }, event.currentTarget)}>{volume.name}</button>
            {volume.anonymous && <small className="volume-badge">{t('volumeAnonymous')}</small>}
            {project && <small className="volume-badge" title={composeVolume || undefined}>{project}</small>}
          </td>
          <td className="volume-containers">{volume.containers.length ? volume.containers.map((container) => <button key={`${container.containerId}\0${container.destination}`} type="button" className="text-button"
            aria-label={t('containerPropertiesTitle', { name: container.containerName })} title={`${container.state} · ${container.destination}`}
            onClick={() => openContainer(container.containerId)}>{container.containerName}</button>) : t('volumeUnused')}</td>
          {shownColumnIds.has('created') && <td title={volume.created ?? undefined}>{relativeTime(volume.created, locale)}</td>}
          {shownColumnIds.has('size') && <td>{sizeText(volume.name)}</td>}
          {shownColumnIds.has('driver') && <td>{volume.driver || '—'}</td>}
          <td><div className="container-actions">
            {docker && <button className="row-action image-action" type="button" disabled={disabled || volume.active}
              aria-label={t('actionLabel', { action: t('cloneVolume'), name: volume.name })} title={t(volume.active ? 'volumeActive' : 'cloneVolume')}
              onClick={(event) => openDialog({ kind: 'clone', volume }, event.currentTarget)}><Icon name="copy" /></button>}
            <button className="row-action danger image-action" type="button" disabled={disabled || volume.inUse}
              aria-label={t('actionLabel', { action: t('deleteVolume'), name: volume.name })}
              title={volume.inUse ? t('volumeReferencedBy', { names: volume.containers.map((container) => container.containerName).join(', ') }) : t('deleteVolume')}
              onClick={(event) => openDialog({ kind: 'delete', volumes: [volume] }, event.currentTarget)}><Icon name="trash" /></button>
          </div></td>
        </tr>;
        })}
      </tbody>
    </table></div>
    <div className="table-footer">{snapshot && available ? t('shownVolumes', { shown: filtered.length, total: all.length }) : ''}</div>
    <div className="volume-bind-mounts">
      <h2>{t('bindMountsHeading')}</h2>
      <p>{t('bindMountsDescription')}</p>
      <label className="search"><Icon name="search" /><input id="bind-mount-search" type="search" placeholder={t('searchBindMounts')} aria-label={t('searchBindMounts')} value={mountQuery} onChange={(event) => setMountQuery(event.currentTarget.value)} /></label>
      <div className="table-container"><table>
        <thead><tr><th>{t('bindMount')}</th><th>{t('bindMountContainer')}</th><th>{t('bindMountState')}</th><th>{t('mountTarget')}</th><th>{t('bindMountAccess')}</th></tr></thead>
        <tbody id="bind-mount-rows">
          {(!available || !snapshot || !shownMounts.length) && <tr><td className="empty-state" colSpan={5}>
            {t(loading || available && !snapshot && !loadError ? 'loadingVolumes' : missing ? 'noInstances' : stopped ? 'volumesStopped' : !available || loadError ? 'volumesUnavailable' : hostMounts.length ? 'noBindMountMatches' : 'noBindMounts')}
          </td></tr>}
          {shownMounts.map((mount) => <tr key={`${mount.containerId}\0${mount.source}\0${mount.destination}`}>
            <td title={mount.source}>{mount.source}</td>
            <td><button type="button" className="text-button" aria-label={t('containerPropertiesTitle', { name: mount.containerName })}
              onClick={() => openContainer(mount.containerId)}>{mount.containerName}</button> <small className="volume-bind-container-id">{mount.containerId.slice(0, 12)}</small></td>
            <td>{mount.containerState || '—'}</td>
            <td title={mount.destination}>{mount.destination}</td>
            <td>{t(mount.readOnly ? 'mountReadOnly' : 'bindMountReadWrite')}</td>
          </tr>)}
        </tbody>
      </table></div>
    </div>
    {dialog && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeDialog)}>
      <div className="confirm-dialog" role={dialog.kind === 'delete' || dialog.kind === 'unused' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="volume-dialog-title">
        {dialog.kind === 'details' && <>
          <h2 id="volume-dialog-title">{t('volumeDetails')}: {dialog.volume.name}{dialog.volume.anonymous ? ` (${t('volumeAnonymous')})` : ''}</h2>
          <dl className="image-details">
            {dialog.volume.labels[composeProjectLabel] && <><dt>{t('volumeComposeProject')}</dt><dd>{dialog.volume.labels[composeProjectLabel]}{dialog.volume.labels[composeVolumeLabel] ? ` / ${dialog.volume.labels[composeVolumeLabel]}` : ''}</dd></>}
            {docker && <><dt>{t('imageCreated')}</dt><dd title={dialog.volume.created ?? undefined}>{relativeTime(dialog.volume.created, locale)}</dd></>}
            {docker && <><dt>{t('volumeDriver')}</dt><dd>{dialog.volume.driver || '—'}</dd></>}
            {docker && dialog.volume.scope && <><dt>{t('volumeScope')}</dt><dd>{dialog.volume.scope}</dd></>}
            <dt>{t('imageSize')}</dt><dd>{sizeText(dialog.volume.name)}</dd>
            <dt>{t('volumeMountpoint')}</dt><dd>{dialog.volume.mountpoint || '—'}</dd>
          </dl>
          <p>{t('volumeMountpointHint')}</p>
          <h3>{t('volumeContainers')}</h3>
          {dialog.volume.containers.length ? <ul>{dialog.volume.containers.map((container) => <li key={`${container.containerId}\0${container.destination}`}>
            <button type="button" className="text-button" onClick={() => openContainer(container.containerId)}>{container.containerName}</button>
            {' '}{container.state} · {container.destination} · {t(container.readOnly ? 'mountReadOnly' : 'bindMountReadWrite')}
          </li>)}</ul> : <p>{t('volumeUnused')}</p>}
          {docker && !!dialog.volume.options && !!Object.keys(dialog.volume.options).length && <>
            <h3>{t('volumeOptions')}</h3>
            <ul>{Object.entries(dialog.volume.options).map(([key, value]) => <li key={key}><code>{key}={value}</code></li>)}</ul>
          </>}
          <h3>{t('volumeLabels')}</h3>
          {Object.keys(dialog.volume.labels).length ? <ul>{Object.entries(dialog.volume.labels).map(([key, value]) => <li key={key}><code>{key}={value}</code></li>)}</ul> : <p>{t('volumeNoLabels')}</p>}
          <div className="dialog-actions"><button type="button" className="button button-primary" autoFocus onClick={closeDialog}>{t('close')}</button></div>
        </>}
        {dialog.kind === 'create' && <form onSubmit={(event) => { event.preventDefault(); void perform(dialog); }}>
          <h2 id="volume-dialog-title">{t('createVolumeTitle')}</h2>
          <label className="image-form-label">{t('createVolumeName')}
            <input autoFocus required maxLength={255} value={createdName} onChange={(event) => setCreatedName(event.currentTarget.value)} pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]*" />
          </label>
          <div className="dialog-actions"><button type="button" className="button" onClick={closeDialog}>{t('cancel')}</button>
            <button type="submit" className="button button-primary" disabled={busy}>{t('createVolume')}</button></div>
        </form>}
        {dialog.kind === 'clone' && <form onSubmit={(event) => { event.preventDefault(); void perform(dialog); }}>
          <h2 id="volume-dialog-title">{t('cloneVolumeTitle')}: {dialog.volume.name}</h2>
          <p>{t('cloneVolumeDescription')}</p>
          <label className="image-form-label">{t('cloneVolumeName')}
            <input autoFocus required maxLength={255} value={destination} onChange={(event) => setDestination(event.currentTarget.value)} pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]*" />
          </label>
          <div className="dialog-actions"><button type="button" className="button" onClick={closeDialog}>{t('cancel')}</button>
            <button type="submit" className="button button-primary" disabled={busy}>{t('cloneVolume')}</button></div>
        </form>}
        {(dialog.kind === 'delete' || dialog.kind === 'unused') && <>
          <h2 id="volume-dialog-title">{dialog.kind === 'unused' ? t('deleteUnusedVolumes') : t('deleteVolume')}</h2>
          <p>{t(dialog.kind === 'unused' ? 'confirmDeleteUnusedVolumes' : 'confirmDeleteVolumes', { count: dialog.volumes.length })}</p>
          {dialog.kind === 'unused' && sizes?.available && <p>{t(volumeBytes(dialog.volumes, sizeMap).unknown ? 'volumeReclaimablePartial' : 'volumeReclaimable', { size: formatBytes(volumeBytes(dialog.volumes, sizeMap).known, locale), count: dialog.volumes.length })}</p>}
          <ul>{dialog.volumes.map((volume) => <li key={volume.name}>{volume.name}</li>)}</ul>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('cancel')}</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void perform(dialog)}>{t('deleteVolume')}</button></div>
        </>}
      </div>
    </div>}
  </section>;
}
