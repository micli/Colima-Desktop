// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { DesktopBridge, LocalizedMessage, VolumeSnapshot, VolumeSummary } from '../../types';
import { formatBytes, relativeTime } from './format';
import { Icon } from './icons';
import { BridgeError, dialogKeys, localizedError, unwrap, useDismissableDetails } from './uiUtils';
import { filterVolumes } from './volumeUtils';
import type { VolumeFilter } from './volumeUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'created' | 'size' | 'driver';
type Dialog = { kind: 'clone'; volume: VolumeSummary } | { kind: 'delete'; volumes: VolumeSummary[] };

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
  visible: boolean;
  loading: boolean;
  stopped: boolean;
  busy: boolean;
  onScopeLock(locked: boolean): void;
}

export function Volumes({ t, locale, bridge, available, visible, loading, stopped, busy, onScopeLock }: Props) {
  const columnPicker = useDismissableDetails();
  const [snapshot, setSnapshot] = useState<VolumeSnapshot | null>(null);
  const [sizes, setSizes] = useState<Record<string, number | null> | null>(null);
  const [loadingVolumes, setLoadingVolumes] = useState(false);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [sizeError, setSizeError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [working, setWorking] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<VolumeFilter>('all');
  const [ascending, setAscending] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [visibleColumns, setVisibleColumns] = useState<Column[]>(['created', 'size']);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [destination, setDestination] = useState('');
  const mounted = useRef(false);
  const active = useRef(false);
  const request = useRef(0);
  const refreshing = useRef(false);
  const workingRef = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const volumeNames = useRef<string[] | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async (includeSizes = true) => {
    const current = ++request.current;
    refreshing.current = true;
    setLoadingVolumes(true);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listVolumes());
      if (!active.current || current !== request.current) return;
      setSnapshot(result);
      setLoadError(null);
      setLoadingVolumes(false);
      const names = result.volumes.map((volume) => volume.name).sort();
      const changed = !volumeNames.current || names.length !== volumeNames.current.length ||
        names.some((name, index) => name !== volumeNames.current?.[index]);
      volumeNames.current = names;
      if (!includeSizes && !changed) return;
      setSizes(null);
      try {
        const usage = unwrap(await bridge.volumeSizes());
        if (!active.current || current !== request.current) return;
        setSizes(usage);
        setSizeError(null);
      } catch (error) {
        if (active.current && current === request.current) setSizeError(localizedError(error));
      }
    } catch (error) {
      if (active.current && current === request.current) {
        setSnapshot(null);
        setLoadError(localizedError(error));
        setSizeError(null);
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
  const filtered = filterVolumes(all, query, filter, ascending);
  const chosen = filtered.filter((volume) => selected.includes(volume.name));
  const disabled = busy || working || loadingVolumes || !available;

  useEffect(() => {
    const visible = new Set(filterVolumes(snapshot?.volumes ?? [], query, filter, ascending).map((volume) => volume.name));
    setSelected((previous) => previous.filter((name) => visible.has(name)));
  }, [snapshot, query, filter, ascending]);

  function closeDialog() {
    setDialog(null);
    window.requestAnimationFrame(() => returnFocus.current?.focus());
  }

  function openDialog(next: Dialog, target: HTMLElement) {
    returnFocus.current = target;
    setActionError(null);
    if (next.kind === 'clone') setDestination(`${next.volume.name.slice(0, 250)}-copy`);
    setDialog(next);
  }

  function setChecked(targets: VolumeSummary[], checked: boolean) {
    const names = new Set(targets.map((volume) => volume.name));
    setSelected((previous) => checked
      ? [...new Set([...previous, ...names])]
      : previous.filter((name) => !names.has(name)));
  }

  async function perform(action: Dialog) {
    if (workingRef.current || busy) return;
    workingRef.current = true;
    onScopeLock(true);
    request.current++;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    closeDialog();
    let completed = 0;
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      if (action.kind === 'clone') {
        unwrap(await bridge.cloneVolume(action.volume.name, destination.trim()));
        if (mounted.current) setNotice({ key: 'volumeCloneComplete', parameters: { name: destination.trim() } });
      } else {
        for (const volume of action.volumes) {
          unwrap(await bridge.removeVolume(volume.name));
          completed++;
          if (mounted.current) setSelected((previous) => previous.filter((name) => name !== volume.name));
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

  return <section id="volumes" className="instances-section">
    <div className="section-heading">
      <div><h1>{t('volumes')}</h1><p>{t('volumesDescription')}</p></div>
      <button id="refresh-volumes" className="button button-icon" type="button" title={t('refreshVolumes')} aria-label={t('refreshVolumes')} disabled={disabled}
        onClick={() => { setActionError(null); setNotice(null); void refresh(); }}><Icon name="refresh" /></button>
    </div>
    {notice && <div className="notice" role="status">{t(notice.key, notice.parameters)}</div>}
    {working && <div className="notice" role="status">{t('operationInProgress')}</div>}
    {loadError && <div className="notice notice-error" role="alert">{t(loadError.key, loadError.parameters)}</div>}
    {sizeError && <div className="notice notice-error" role="alert">{t(sizeError.key, sizeError.parameters)}</div>}
    {actionError && <div className="notice notice-error" role="alert">{t(actionError.key, actionError.parameters)}</div>}
    {!!snapshot?.warnings.length && <div className="notice notice-error" role="alert">{t('volumeWarnings', { detail: snapshot.warnings.join('; ') })}</div>}
    <h2 className="volume-list-heading">{t('namedVolumesHeading')}</h2>
    <div className="container-tools">
      <label className="search"><Icon name="search" /><input id="volume-search" type="search" placeholder={t('searchVolumes')} aria-label={t('searchVolumes')} value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      <label className="namespace-picker"><span>{t('volumeFilter')}</span><select id="volume-filter" value={filter} onChange={(event) => {
        const value = event.currentTarget.value;
        if (value === 'all' || value === 'used' || value === 'unused') setFilter(value);
      }}>
        <option value="all">{t('allVolumes')}</option><option value="used">{t('volumeInUse')}</option><option value="unused">{t('volumeUnused')}</option>
      </select></label>
      <details ref={columnPicker} className="column-picker"><summary className="button">{t('columns')}</summary><div className="popup-menu">
        {columns.map((column) => <label key={column.id}><input type="checkbox" checked={visibleColumns.includes(column.id)} onChange={(event) => setVisibleColumns(event.currentTarget.checked ? [...visibleColumns, column.id] : visibleColumns.filter((id) => id !== column.id))} />{t(column.label)}</label>)}
      </div></details>
      {chosen.length > 0 && <button className="button button-danger volume-bulk-delete" type="button" disabled={disabled} onClick={(event) => openDialog({ kind: 'delete', volumes: chosen }, event.currentTarget)}>{t('deleteVolume')}</button>}
    </div>
    {chosen.length > 0 && <div className="bulk-actions">{t('selectedVolumes', { count: chosen.length })}</div>}
    <div className="table-container container-table"><table>
      <thead><tr>
        <th><input type="checkbox" aria-label={t('selectAllVolumes')} checked={filtered.length > 0 && chosen.length === filtered.length}
          ref={(input) => { if (input) input.indeterminate = chosen.length > 0 && chosen.length < filtered.length; }} disabled={disabled || !filtered.length}
          onChange={(event) => setChecked(filtered, event.currentTarget.checked)} /></th>
        <th aria-sort={ascending ? 'ascending' : 'descending'}><button className="volume-sort" type="button" aria-label={t('sortVolumeName')} onClick={() => setAscending(!ascending)}>{t('name')} {ascending ? '↑' : '↓'}</button></th>
        {columns.filter((column) => visibleColumns.includes(column.id)).map((column) => <th key={column.id}>{t(column.label)}</th>)}
        <th>{t('actions')}</th>
      </tr></thead>
      <tbody id="volume-rows">
        {(!available || !snapshot || !filtered.length) && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>
          {t(loading || available && !snapshot && !loadError ? 'loadingVolumes' : stopped ? 'volumesStopped' : !available || loadError ? 'volumesUnavailable' : all.length ? 'noVolumeMatches' : 'noVolumes')}
        </td></tr>}
        {filtered.map((volume) => {
          const size = sizes && Object.hasOwn(sizes, volume.name) ? sizes[volume.name] : null;
          return <tr key={volume.name}>
          <td><input type="checkbox" aria-label={t('selectVolume', { name: volume.name })} checked={selected.includes(volume.name)} disabled={disabled} onChange={(event) => setChecked([volume], event.currentTarget.checked)} /></td>
          <td className="instance-name"><span className={`status-dot image-status${volume.inUse ? ' running' : ''}`} role="img" aria-label={t(volume.inUse ? 'volumeInUse' : 'volumeUnused')} />{volume.name}</td>
          {visibleColumns.includes('created') && <td title={volume.created ?? undefined}>{relativeTime(volume.created, locale)}</td>}
          {visibleColumns.includes('size') && <td>{size == null ? '—' : formatBytes(size, locale)}</td>}
          {visibleColumns.includes('driver') && <td>{volume.driver}</td>}
          <td><div className="container-actions">
            <button className="row-action image-action" type="button" disabled={disabled || volume.active}
              aria-label={t('actionLabel', { action: t('cloneVolume'), name: volume.name })} title={t(volume.active ? 'volumeActive' : 'cloneVolume')}
              onClick={(event) => openDialog({ kind: 'clone', volume }, event.currentTarget)}><Icon name="copy" /></button>
            <button className="row-action danger image-action" type="button" disabled={disabled}
              aria-label={t('actionLabel', { action: t('deleteVolume'), name: volume.name })} title={t('deleteVolume')}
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
      <div className="table-container"><table>
        <thead><tr><th>{t('bindMount')}</th><th>{t('bindMountContainer')}</th><th>{t('mountTarget')}</th><th>{t('bindMountAccess')}</th></tr></thead>
        <tbody id="bind-mount-rows">
          {(!available || !snapshot || !hostMounts.length) && <tr><td className="empty-state" colSpan={4}>
            {t(loading || available && !snapshot && !loadError ? 'loadingVolumes' : stopped ? 'volumesStopped' : !available || loadError ? 'volumesUnavailable' : 'noBindMounts')}
          </td></tr>}
          {hostMounts.map((mount) => <tr key={`${mount.containerId}\0${mount.source}\0${mount.destination}`}>
            <td title={mount.source}>{mount.source}</td>
            <td title={mount.containerId}>{mount.containerName} <small className="volume-bind-container-id">{mount.containerId.slice(0, 12)}</small></td>
            <td title={mount.destination}>{mount.destination}</td>
            <td>{t(mount.readOnly ? 'mountReadOnly' : 'bindMountReadWrite')}</td>
          </tr>)}
        </tbody>
      </table></div>
    </div>
    {dialog && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeDialog)}>
      <div className="confirm-dialog" role={dialog.kind === 'delete' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="volume-dialog-title">
        {dialog.kind === 'clone' && <form onSubmit={(event) => { event.preventDefault(); void perform(dialog); }}>
          <h2 id="volume-dialog-title">{t('cloneVolumeTitle')}: {dialog.volume.name}</h2>
          <p>{t('cloneVolumeDescription')}</p>
          <label className="image-form-label">{t('cloneVolumeName')}
            <input autoFocus required maxLength={255} value={destination} onChange={(event) => setDestination(event.currentTarget.value)} pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]*" />
          </label>
          <div className="dialog-actions"><button type="button" className="button" onClick={closeDialog}>{t('cancel')}</button>
            <button type="submit" className="button button-primary" disabled={busy}>{t('cloneVolume')}</button></div>
        </form>}
        {dialog.kind === 'delete' && <>
          <h2 id="volume-dialog-title">{t('deleteVolume')}</h2>
          <p>{t('confirmDeleteVolumes', { count: dialog.volumes.length })}</p>
          <ul>{dialog.volumes.map((volume) => <li key={volume.name}>{volume.name}</li>)}</ul>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('cancel')}</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void perform(dialog)}>{t('deleteVolume')}</button></div>
        </>}
      </div>
    </div>}
  </section>;
}
