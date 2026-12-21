// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, ContainerImage, DesktopBridge, ImageSummary, LocalizedMessage } from '../../types';
import { formatBytes, relativeTime } from './format';
import { filterImages, imageKey, imageName, imageTotals } from './imageUtils';
import type { ImageFilter } from './imageUtils';
import { Icon } from './icons';
import { BridgeError, dialogKeys, localizedError, tabListKeys, unwrap, useDismissableDetails } from './uiUtils';
import { MyHub } from './MyHub';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'tag' | 'id' | 'created' | 'size';
type Dialog =
  | { kind: 'run'; image: ImageSummary }
  | { kind: 'delete'; images: ImageSummary[] }
  | { kind: 'details'; image: ImageSummary; details: ContainerImage | null };

const columns: { id: Column; label: TranslationKey }[] = [
  { id: 'tag', label: 'imageTag' },
  { id: 'id', label: 'imageId' },
  { id: 'created', label: 'imageCreated' },
  { id: 'size', label: 'imageSize' }
];

interface Props {
  t: Translate;
  locale: Locale;
  bridge: DesktopBridge | undefined;
  available: boolean;
  loading: boolean;
  stopped: boolean;
  busy: boolean;
  onScopeLock(locked: boolean): void;
  runImage(id: string, name: string): Promise<ColimaResult<void>>;
  onContainerChanged(): void;
  hubAccount: string | null;
  onHubSignIn(): void;
  pullHubImage(repository: string, tag: string): Promise<ColimaResult<void>>;
}

export function Images({ t, locale, bridge, available, loading, stopped, busy, onScopeLock, runImage: runSelectedImage, onContainerChanged, hubAccount, onHubSignIn, pullHubImage }: Props) {
  const columnPicker = useDismissableDetails();
  const [images, setImages] = useState<ImageSummary[] | null>(null);
  const [loadingImages, setLoadingImages] = useState(false);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const [working, setWorking] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'local' | 'hub'>('local');
  const [filter, setFilter] = useState<ImageFilter>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [visibleColumns, setVisibleColumns] = useState<Column[]>(columns.map((column) => column.id));
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [containerName, setContainerName] = useState('');
  const mounted = useRef(false);
  const active = useRef(false);
  const request = useRef(0);
  const detailsRequest = useRef(0);
  const workingRef = useRef(false);
  const refreshing = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    refreshing.current = true;
    setLoadingImages(true);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listImages());
      if (!active.current || current !== request.current) return;
      setImages(result);
      setLoadError(null);
      setLastRefresh(Date.now());
    } catch (error) {
      if (!active.current || current !== request.current) return;
      setImages(null);
      setLoadError(localizedError(error));
    } finally {
      if (current === request.current) {
        refreshing.current = false;
        if (active.current) setLoadingImages(false);
      }
    }
  }, [bridge]);

  useEffect(() => {
    active.current = available;
    if (!available) {
      setImages(null);
      setLoadError(null);
      setLastRefresh(null);
      setSelected([]);
      setDialog(null);
      return;
    }
    void refresh();
    const timer = window.setInterval(() => {
      if (!workingRef.current && !refreshing.current) void refresh();
    }, 30_000);
    return () => {
      active.current = false;
      request.current++;
      detailsRequest.current++;
      refreshing.current = false;
      window.clearInterval(timer);
    };
  }, [available, refresh]);

  const all = available ? images ?? [] : [];
  const filtered = filterImages(all, query, filter);
  const chosen = filtered.filter((image) => selected.includes(imageKey(image)));
  const totals = imageTotals(all);
  const disabled = busy || working || loadingImages || !available;

  useEffect(() => {
    const visible = new Set(filterImages(images ?? [], query, filter).map(imageKey));
    setSelected((previous) => previous.filter((key) => visible.has(key)));
  }, [images, query, filter]);

  function closeDialog() {
    detailsRequest.current++;
    setDialog(null);
    window.requestAnimationFrame(() => returnFocus.current?.focus());
  }

  function openDialog(next: Dialog, target: HTMLElement) {
    returnFocus.current = target;
    setActionError(null);
    setContainerName('');
    setDialog(next);
  }

  function setChecked(targets: ImageSummary[], checked: boolean) {
    const keys = new Set(targets.map(imageKey));
    setSelected((previous) => checked
      ? [...new Set([...previous, ...keys])]
      : previous.filter((key) => !keys.has(key)));
  }

  async function showDetails(image: ImageSummary, target: HTMLElement) {
    openDialog({ kind: 'details', image, details: null }, target);
    const current = ++detailsRequest.current;
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const details = unwrap(await bridge.inspectImage(image.id));
      if (active.current && current === detailsRequest.current) setDialog({ kind: 'details', image, details });
    } catch (error) {
      if (active.current && current === detailsRequest.current) {
        closeDialog();
        setActionError(localizedError(error));
      }
    }
  }

  async function runImage(image: ImageSummary) {
    if (workingRef.current || busy) return;
    workingRef.current = true;
    request.current++;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    closeDialog();
    try {
      unwrap(await runSelectedImage(image.id, containerName.trim()));
      if (active.current) setNotice({ key: 'imageRunComplete', parameters: {} });
    } catch (error) {
      if (active.current) setActionError(localizedError(error));
    } finally {
      onContainerChanged();
      if (active.current) await refresh();
      workingRef.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  async function deleteImages(targets: ImageSummary[]) {
    if (workingRef.current || busy || !targets.length) return;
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
      for (const image of targets) {
        unwrap(await bridge.removeImage({ id: image.id, reference: image.reference }));
        completed++;
        if (active.current) setSelected((previous) => previous.filter((key) => key !== imageKey(image)));
      }
    } catch (error) {
      if (active.current) setActionError(localizedError(error));
    } finally {
      if (active.current && completed) setNotice({ key: 'imageDeleteComplete', parameters: { count: completed } });
      if (active.current) await refresh();
      workingRef.current = false;
      if (mounted.current) setWorking(false);
      onScopeLock(false);
    }
  }

  const imageLabel = (image: ImageSummary) => image.reference ?? image.id.slice(7, 19);
  return <section id="images" className="instances-section">
    <div className="section-heading">
      <div><h1>{t('images')}</h1><p>{t('imagesDescription')}</p></div>
    </div>
    <div className="image-tabs" role="tablist" aria-label={t('images')} onKeyDown={tabListKeys}>
      <button id="local-images-tab" role="tab" aria-selected={tab === 'local'} aria-controls="local-images-panel" tabIndex={tab === 'local' ? 0 : -1}
        className={`image-tab${tab === 'local' ? ' active' : ''}`} type="button" onClick={() => setTab('local')}>{t('localImages')}</button>
      <button id="my-hub-tab" role="tab" aria-selected={tab === 'hub'} aria-controls="my-hub-panel" tabIndex={tab === 'hub' ? 0 : -1}
        className={`image-tab${tab === 'hub' ? ' active' : ''}`} type="button" onClick={() => setTab('hub')}>{t('myHub')}</button>
    </div>
    <div id="local-images-panel" role="tabpanel" aria-labelledby="local-images-tab" hidden={tab !== 'local'}>
    {notice && <div className="notice" role="status">{t(notice.key, notice.parameters)}</div>}
    {loadError && <div className="notice notice-error" role="alert">{t(loadError.key, loadError.parameters)}</div>}
    {actionError && <div className="notice notice-error" role="alert">{t(actionError.key, actionError.parameters)}</div>}
    <div className="image-overview">
      <div>
        <span>{t('imageStorage')}</span>
        {images && available && <div className="image-usage" role="meter" aria-label={t('imageStorage')} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={totals.total > 0 ? Math.round(totals.used / totals.total * 100) : 0}>
          <span style={{ width: `${totals.total > 0 ? totals.used / totals.total * 100 : 0}%` }} />
        </div>}
        <strong>{images && available ? t('imageStorageUsed', { used: formatBytes(totals.used, locale), total: formatBytes(totals.total, locale) }) : '—'}</strong>
        <small>{images && available ? t('imageCount', { count: totals.count }) : ''}</small>
      </div>
      <div className="image-refresh">
        {lastRefresh !== null && <span>{t('imageLastRefresh', { time: relativeTime(lastRefresh, locale) })}</span>}
        <button id="refresh-images" className="button button-icon" type="button" title={t('refreshImages')} aria-label={t('refreshImages')} disabled={disabled}
          onClick={() => { setActionError(null); setNotice(null); void refresh(); }}><Icon name="refresh" /></button>
      </div>
    </div>
    <div className="container-tools">
      <label className="search"><Icon name="search" /><input id="image-search" type="search" placeholder={t('searchImages')} aria-label={t('searchImages')} value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      <label className="namespace-picker"><span>{t('imageFilter')}</span><select id="image-filter" value={filter} onChange={(event) => {
        const value = event.currentTarget.value;
        if (value === 'all' || value === 'used' || value === 'unused') setFilter(value);
      }}>
        <option value="all">{t('allImages')}</option><option value="used">{t('imageInUse')}</option><option value="unused">{t('imageUnused')}</option>
      </select></label>
      <details ref={columnPicker} className="column-picker"><summary className="button">{t('columns')}</summary><div className="popup-menu">
        {columns.map((column) => <label key={column.id}><input type="checkbox" checked={visibleColumns.includes(column.id)} onChange={(event) => setVisibleColumns(event.currentTarget.checked ? [...visibleColumns, column.id] : visibleColumns.filter((id) => id !== column.id))} />{t(column.label)}</label>)}
      </div></details>
    </div>
    {chosen.length > 0 && <div className="bulk-actions"><span>{t('selectedImages', { count: chosen.length })}</span>
      <button className="row-action danger" type="button" disabled={disabled} onClick={(event) => openDialog({ kind: 'delete', images: chosen }, event.currentTarget)}>{t('deleteImage')}</button>
    </div>}
    <div className="table-container container-table"><table>
      <thead><tr>
        <th><input type="checkbox" aria-label={t('selectAllImages')} checked={filtered.length > 0 && chosen.length === filtered.length}
          ref={(input) => { if (input) input.indeterminate = chosen.length > 0 && chosen.length < filtered.length; }} disabled={disabled || !filtered.length}
          onChange={(event) => setChecked(filtered, event.currentTarget.checked)} /></th>
        <th>{t('name')}</th>
        {columns.filter((column) => visibleColumns.includes(column.id)).map((column) => <th key={column.id}>{t(column.label)}</th>)}
        <th>{t('actions')}</th>
      </tr></thead>
      <tbody id="image-rows">
        {(!available || !images || !filtered.length) && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>
          {t(loading || available && !images && !loadError ? 'loadingImages' : stopped ? 'imagesStopped' : !available || loadError ? 'imagesUnavailable' : all.length ? 'noImageMatches' : 'noImages')}
        </td></tr>}
        {filtered.map((image) => {
          const parts = imageName(image.reference);
          const label = imageLabel(image);
          return <tr key={imageKey(image)}>
            <td><input type="checkbox" aria-label={t('selectImage', { name: label })} checked={selected.includes(imageKey(image))} disabled={disabled} onChange={(event) => setChecked([image], event.currentTarget.checked)} /></td>
            <td className="instance-name"><span className={`status-dot image-status${image.inUse ? ' running' : ''}`} role="img" aria-label={t(image.inUse ? 'imageInUse' : 'imageUnused')} />{parts.name ?? t('imageUntagged')}</td>
            {visibleColumns.includes('tag') && <td>{parts.tag ?? t('imageUntagged')}</td>}
            {visibleColumns.includes('id') && <td className="font-mono">{image.id.replace(/^sha256:/, '').slice(0, 12)}</td>}
            {visibleColumns.includes('created') && <td>{relativeTime(image.created * 1000, locale)}</td>}
            {visibleColumns.includes('size') && <td>{formatBytes(image.size, locale)}</td>}
            <td><div className="container-actions">
              <button className="row-action image-action" type="button" disabled={disabled} aria-label={t('actionLabel', { action: t('runImage'), name: label })} title={t('runImage')}
                onClick={(event) => openDialog({ kind: 'run', image }, event.currentTarget)}><Icon name="play" /></button>
              <button className="row-action" type="button" disabled={disabled} aria-label={t('actionLabel', { action: t('imageDetails'), name: label })}
                onClick={(event) => void showDetails(image, event.currentTarget)}>{t('imageDetails')}</button>
              <button className="row-action danger image-action" type="button" disabled={disabled} aria-label={t('actionLabel', { action: t('deleteImage'), name: label })} title={t('deleteImage')}
                onClick={(event) => openDialog({ kind: 'delete', images: [image] }, event.currentTarget)}><Icon name="trash" /></button>
            </div></td>
          </tr>;
        })}
      </tbody>
    </table></div>
    <div className="table-footer">{images && available ? t('shownImages', { shown: filtered.length, total: all.length }) : ''}</div>
    {dialog && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeDialog)}>
      <div className="confirm-dialog" role={dialog.kind === 'delete' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="image-dialog-title">
        {dialog.kind === 'run' && <form onSubmit={(event) => { event.preventDefault(); void runImage(dialog.image); }}>
          <h2 id="image-dialog-title">{t('runImageTitle')}: {imageLabel(dialog.image)}</h2>
          <p>{t('runImageDescription')}</p>
          <label className="image-form-label">{t('containerNameOptional')}
            <input autoFocus value={containerName} onChange={(event) => setContainerName(event.currentTarget.value)} pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]*" />
          </label>
          <div className="dialog-actions"><button type="button" className="button" onClick={closeDialog}>{t('cancel')}</button>
            <button type="submit" className="button button-primary" disabled={busy}>{t('runImage')}</button></div>
        </form>}
        {dialog.kind === 'delete' && <>
          <h2 id="image-dialog-title">{t('deleteImage')}</h2>
          <p>{t('confirmDeleteImages', { count: dialog.images.length })}</p>
          <ul>{dialog.images.map((image) => <li key={imageKey(image)}>{imageLabel(image)}</li>)}</ul>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('cancel')}</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void deleteImages(dialog.images)}>{t('deleteImage')}</button></div>
        </>}
        {dialog.kind === 'details' && <>
          <h2 id="image-dialog-title">{t('imageDetails')}: {imageLabel(dialog.image)}</h2>
          {dialog.details ? <dl className="image-details">
            <dt>{t('imageId')}</dt><dd>{dialog.details.id}</dd>
            <dt>{t('imageTags')}</dt><dd>{dialog.details.tags.join(', ') || '—'}</dd>
            <dt>{t('imageCreated')}</dt><dd>{dialog.details.created || '—'}</dd>
            <dt>{t('imagePlatform')}</dt><dd>{dialog.details.os}/{dialog.details.architecture}</dd>
            <dt>{t('imageSize')}</dt><dd>{formatBytes(dialog.details.size, locale)}</dd>
          </dl> : <p>{t('loadingImage')}</p>}
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('close')}</button></div>
        </>}
      </div>
    </div>}
    </div>
    <div id="my-hub-panel" role="tabpanel" aria-labelledby="my-hub-tab" hidden={tab !== 'hub'}>
      {tab === 'hub' && <MyHub key={hubAccount ?? 'signed-out'} t={t} locale={locale} bridge={bridge} account={hubAccount}
        available={available} busy={busy} onSignIn={onHubSignIn} pullImage={pullHubImage} onPulled={() => void refresh()} />}
    </div>
  </section>;
}
