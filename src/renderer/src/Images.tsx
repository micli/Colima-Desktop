// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, ContainerCreateRequest, ContainerCreateResult, ContainerCreateStage, ContainerImage, DesktopBridge, ImageHistoryEntry, ImageSummary, ImageTarget, LocalizedMessage } from '../../types';
import { taggedImageReference } from '../../imageReferences';
import { formatBytes, relativeTime } from './format';
import { filterImages, imageKey, imageName, imageTotals } from './imageUtils';
import type { ImageFilter } from './imageUtils';
import { Icon } from './icons';
import { applyRefreshResult, showLoadingPlaceholder } from './quietRefresh';
import { BridgeError, dialogKeys, localizedError, tabListKeys, unwrap, useDismissableDetails } from './uiUtils';
import { MyHub } from './MyHub';
import { PullImage } from './PullImage';
import { CreateContainer } from './CreateContainer';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'tag' | 'id' | 'created' | 'size';
type Dialog =
  | { kind: 'run' | 'delete' | 'tag' | 'push'; image: ImageSummary }
  | { kind: 'details'; image: ImageSummary; details: ContainerImage | null; history: ImageHistoryEntry[] | null; historyError: LocalizedMessage | null };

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
  containerd: boolean;
  loading: boolean;
  stopped: boolean;
  missing: boolean;
  busy: boolean;
  onScopeLock(locked: boolean): void;
  socketPath: string | null;
  containerdProfile?: string;
  create(options: ContainerCreateRequest, progress: (stage: ContainerCreateStage) => void): Promise<ColimaResult<ContainerCreateResult>>;
  pushImage(target: ImageTarget): Promise<ColimaResult<void>>;
  hubAccount: string | null;
  onHubSignIn(): void;
  pullHubImage(repository: string, tag: string): Promise<ColimaResult<void>>;
  pullPublicHubImage(repository: string, tag: string): Promise<ColimaResult<void>>;
  requestedImageReference: string | null;
  onRequestedImageHandled(): void;
}

export function Images({ t, locale, bridge, available, containerd, loading, stopped, missing, busy, onScopeLock, socketPath, containerdProfile, create, pushImage, hubAccount, onHubSignIn, pullHubImage, pullPublicHubImage, requestedImageReference, onRequestedImageHandled }: Props) {
  const columnPicker = useDismissableDetails();
  const [images, setImages] = useState<ImageSummary[] | null>(null);
  const [loadingImages, setLoadingImages] = useState(false);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const [working, setWorking] = useState(false);
  const [query, setQuery] = useState(requestedImageReference ?? '');
  const [targetReference, setTargetReference] = useState(requestedImageReference);
  const [tab, setTab] = useState<'local' | 'hub'>('local');
  const [filter, setFilter] = useState<ImageFilter>('all');
  const [visibleColumns, setVisibleColumns] = useState<Column[]>(columns.map((column) => column.id));
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [newTag, setNewTag] = useState('');
  const mounted = useRef(false);
  const active = useRef(false);
  const imagesRef = useRef<ImageSummary[] | null>(null);
  const request = useRef(0);
  const detailsRequest = useRef(0);
  const workingRef = useRef(false);
  const refreshing = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const pullButton = useRef<HTMLButtonElement>(null);
  const targetRow = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    refreshing.current = true;
    if (showLoadingPlaceholder(imagesRef.current !== null, true)) setLoadingImages(true);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listImages());
      if (!active.current || current !== request.current) return;
      imagesRef.current = result;
      setImages(result);
      setLoadError(null);
      setLastRefresh(Date.now());
    } catch (error) {
      if (!active.current || current !== request.current) return;
      const retained = applyRefreshResult(imagesRef.current, null, true);
      imagesRef.current = retained;
      setImages(retained);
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
      imagesRef.current = null;
      setImages(null);
      setLoadError(null);
      setLastRefresh(null);
      setDialog(null);
      setPullOpen(false);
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

  useEffect(() => {
    if (!requestedImageReference || !images || loadingImages) return;
    targetRow.current?.scrollIntoView({ block: 'nearest' });
    targetRow.current?.focus({ preventScroll: true });
    onRequestedImageHandled();
  }, [requestedImageReference, images, loadingImages, onRequestedImageHandled]);

  const all = available ? images ?? [] : [];
  const filtered = filterImages(all, query, filter).filter((image) => !targetReference || image.reference === targetReference);
  const totals = imageTotals(all);
  const disabled = busy || working || showLoadingPlaceholder(images !== null, loadingImages) || !available;
  const tagDestination = dialog?.kind === 'tag' ? taggedImageReference(newTag.trim()) : null;
  const pushDestination = dialog?.kind === 'push' ? taggedImageReference(newTag.trim()) : null;

  function closeDialog() {
    detailsRequest.current++;
    setDialog(null);
    window.requestAnimationFrame(() => returnFocus.current?.focus());
  }

  function closePull() {
    setPullOpen(false);
    window.requestAnimationFrame(() => pullButton.current?.focus());
  }

  function openDialog(next: Dialog, target: HTMLElement) {
    returnFocus.current = target;
    setActionError(null);
    if (next.kind === 'run') setNotice(null);
    if (next.kind === 'tag') setNewTag('');
    if (next.kind === 'push') setNewTag(next.image.reference ?? '');
    setDialog(next);
  }

  async function showDetails(image: ImageSummary, target: HTMLElement) {
    openDialog({ kind: 'details', image, details: null, history: null, historyError: null }, target);
    const current = ++detailsRequest.current;
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      void (async () => {
        try {
          const history = unwrap(await bridge.imageHistory(image.id));
          if (active.current && current === detailsRequest.current) {
            setDialog((previous) => previous?.kind === 'details' ? { ...previous, history } : previous);
          }
        } catch (error) {
          if (active.current && current === detailsRequest.current) {
            setDialog((previous) => previous?.kind === 'details' ? { ...previous, historyError: localizedError(error) } : previous);
          }
        }
      })();
      const details = unwrap(await bridge.inspectImage(image.id));
      if (active.current && current === detailsRequest.current) {
        setDialog((previous) => previous?.kind === 'details' ? { ...previous, details } : previous);
      }
    } catch (error) {
      if (active.current && current === detailsRequest.current) {
        closeDialog();
        setActionError(localizedError(error));
      }
    }
  }

  async function deleteImage(image: ImageSummary) {
    if (workingRef.current || busy) return;
    workingRef.current = true;
    onScopeLock(true);
    request.current++;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    closeDialog();
    let completed = false;
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      unwrap(await bridge.removeImage({ id: image.id, reference: image.reference }));
      completed = true;
    } catch (error) {
      if (active.current) setActionError(localizedError(error));
    } finally {
      if (active.current && completed) setNotice({ key: 'imageDeleteComplete', parameters: {} });
      if (active.current) await refresh();
      workingRef.current = false;
      if (mounted.current) setWorking(false);
      onScopeLock(false);
    }
  }

  async function changeTag(kind: 'tag' | 'push', image: ImageSummary, destination: string) {
    if (workingRef.current || busy) return;
    workingRef.current = true;
    onScopeLock(true);
    request.current++;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    closeDialog();
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      unwrap(await bridge.tagImage(image.id, destination));
      if (kind === 'push') unwrap(await pushImage({ id: image.id, reference: destination }));
      if (active.current) setNotice({ key: kind === 'tag' ? 'imageTagComplete' : 'imagePushComplete', parameters: { image: destination } });
    } catch (error) {
      if (active.current) setActionError(localizedError(error));
    } finally {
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
      <button id="pull-image" ref={pullButton} className="button button-primary" type="button" disabled={busy || working || !available}
        onClick={() => { setNotice(null); setActionError(null); setPullOpen(true); }}><Icon name="download" /><span>{t('pullImage')}</span></button>
    </div>
    {containerd && <p className="instance-scope-hint">{t('containerdNamespaceHint')}</p>}
    <div className="image-tabs" role="tablist" aria-label={t('images')} onKeyDown={tabListKeys}>
      <button id="local-images-tab" role="tab" aria-selected={tab === 'local'} aria-controls="local-images-panel" tabIndex={tab === 'local' ? 0 : -1}
        className={`image-tab${tab === 'local' ? ' active' : ''}`} type="button" onClick={() => setTab('local')}>{t('localImages')}</button>
      <button id="my-hub-tab" role="tab" aria-selected={tab === 'hub'} aria-controls="my-hub-panel" tabIndex={tab === 'hub' ? 0 : -1}
        className={`image-tab${tab === 'hub' ? ' active' : ''}`} type="button" onClick={() => setTab('hub')}>{t('myHub')}</button>
    </div>
    <div id="local-images-panel" role="tabpanel" aria-labelledby="local-images-tab" hidden={tab !== 'local'}>
    <div className="message-slot">
      {loadError && <div className="notice notice-error" role="alert">{t(loadError.key, loadError.parameters)}</div>}
      {actionError && <div className="notice notice-error" role="alert">{t(actionError.key, actionError.parameters)}</div>}
      {notice && <div className="notice" role="status">{t(notice.key, notice.parameters)}</div>}
    </div>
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
      <label className="search"><Icon name="search" /><input id="image-search" type="search" placeholder={t('searchImages')} aria-label={t('searchImages')} value={query} onChange={(event) => {
        setQuery(event.currentTarget.value);
        setTargetReference(null);
      }} /></label>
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
    <div className="table-container container-table"><table>
      <thead><tr>
        <th>{t('name')}</th>
        {columns.filter((column) => visibleColumns.includes(column.id)).map((column) => <th key={column.id}>{t(column.label)}</th>)}
        <th className="actions-header">{t('actions')}</th>
      </tr></thead>
      <tbody id="image-rows">
        {(!available || !images || !filtered.length) && <tr><td className="empty-state" colSpan={visibleColumns.length + 2}>
          {t(loading || available && !images && !loadError ? 'loadingImages' : missing ? 'noInstances' : stopped ? 'imagesStopped' : !available || loadError ? 'imagesUnavailable' : all.length || targetReference ? 'noImageMatches' : 'noImages')}
        </td></tr>}
        {filtered.map((image) => {
          const parts = imageName(image.reference);
          const label = imageLabel(image);
          return <tr key={imageKey(image)} ref={image.reference === targetReference ? targetRow : undefined}
            tabIndex={image.reference === targetReference ? -1 : undefined}
            className={image.reference === targetReference ? 'image-target-row' : undefined}>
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
              <button className="row-action image-action" type="button" disabled={disabled} aria-label={t('actionLabel', { action: t('tagImage'), name: label })} title={t('tagImage')}
                onClick={(event) => openDialog({ kind: 'tag', image }, event.currentTarget)}><Icon name="tag" /></button>
              <button className="row-action image-action" type="button" disabled={disabled} aria-label={t('actionLabel', { action: t('pushImage'), name: label })}
                title={t('pushImage')}
                onClick={(event) => openDialog({ kind: 'push', image }, event.currentTarget)}><Icon name="upload" /></button>
              <button className="row-action danger image-action" type="button" disabled={disabled} aria-label={t('actionLabel', { action: t('deleteImage'), name: label })} title={t('deleteImage')}
                onClick={(event) => openDialog({ kind: 'delete', image }, event.currentTarget)}><Icon name="trash" /></button>
            </div></td>
          </tr>;
        })}
      </tbody>
    </table></div>
    <div className="table-footer">{images && available ? t('shownImages', { shown: filtered.length, total: all.length }) : ''}</div>
    {dialog?.kind === 'run' && <CreateContainer t={t} bridge={bridge} busy={busy} selectedImage={dialog.image}
      socketPath={socketPath} containerdProfile={containerdProfile} create={create} onClose={closeDialog} onCreated={(result) => {
        setNotice({ key: result.started ? 'imageRunComplete' : 'createdContainer', parameters: { id: result.id.slice(0, 12) } });
        closeDialog();
        void refresh();
      }} />}
    {dialog && dialog.kind !== 'run' && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeDialog)}>
      <div className={`confirm-dialog${dialog.kind === 'details' ? ' image-details-dialog' : ''}`} role={dialog.kind === 'delete' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="image-dialog-title">
        {dialog.kind === 'delete' && <>
          <h2 id="image-dialog-title">{t('deleteImage')}</h2>
          <p>{t('confirmDeleteImage')}</p>
          <ul><li>{imageLabel(dialog.image)}</li></ul>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('cancel')}</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void deleteImage(dialog.image)}>{t('deleteImage')}</button></div>
        </>}
        {dialog.kind === 'tag' && <form onSubmit={(event) => {
          event.preventDefault();
          if (tagDestination) void changeTag('tag', dialog.image, tagDestination.reference);
        }}>
          <h2 id="image-dialog-title">{t('tagImage')}: {imageLabel(dialog.image)}</h2>
          <p>{t('imageTagDescription')}</p>
          <label className="image-form-label">{t('imageTagDestination')}
            <input id="image-tag-destination" autoFocus required value={newTag} maxLength={512} placeholder="registry.example.com/team/app:v2"
              aria-invalid={!!newTag.trim() && !tagDestination} onChange={(event) => setNewTag(event.currentTarget.value)} />
          </label>
          {newTag.trim() && !tagDestination && <p className="create-error" role="status">{t('invalidImageReference')}</p>}
          <div className="dialog-actions"><button type="button" className="button" onClick={closeDialog}>{t('cancel')}</button>
            <button id="image-tag-submit" type="submit" className="button button-primary" disabled={busy || !tagDestination}>{t('tagImage')}</button></div>
        </form>}
        {dialog.kind === 'push' && <form onSubmit={(event) => {
          event.preventDefault();
          if (pushDestination) void changeTag('push', dialog.image, pushDestination.reference);
        }}>
          <h2 id="image-dialog-title">{t('pushImage')}: {imageLabel(dialog.image)}</h2>
          <p>{t('imagePushDescription')}</p>
          <label className="image-form-label">{t('imageTagDestination')}
            <input id="image-push-destination" autoFocus required value={newTag} maxLength={512} placeholder="team/app:latest"
              aria-invalid={!!newTag.trim() && !pushDestination} onChange={(event) => setNewTag(event.currentTarget.value)} />
          </label>
          {newTag.trim() && !pushDestination && <p className="create-error" role="status">{t('invalidImageReference')}</p>}
          {pushDestination && <p className="font-mono">{pushDestination.reference}</p>}
          {pushDestination && <p>{t(pushDestination.dockerHub && hubAccount ? 'imagePushHubAuth' : 'imagePushCliAuth', { account: hubAccount ?? '' })}</p>}
          <div className="dialog-actions"><button type="button" className="button" onClick={closeDialog}>{t('cancel')}</button>
            <button id="image-push-submit" type="submit" className="button button-primary" disabled={busy || !pushDestination}>{t('pushImage')}</button></div>
        </form>}
        {dialog.kind === 'details' && <>
          <h2 id="image-dialog-title">{t('imageDetails')}: {imageLabel(dialog.image)}</h2>
          {dialog.details ? <dl className="image-details">
            <dt>{t('imageId')}</dt><dd>{dialog.details.id}</dd>
            <dt>{t('imageTags')}</dt><dd>{dialog.details.tags.join(', ') || '—'}</dd>
            <dt>{t('imageCreated')}</dt><dd>{dialog.details.created || '—'}</dd>
            <dt>{t('imagePlatform')}</dt><dd>{dialog.details.os}/{dialog.details.architecture}</dd>
            <dt>{t('imageSize')}</dt><dd>{formatBytes(dialog.details.size, locale)}</dd>
          </dl> : <p>{t('loadingImage')}</p>}
          <section className="image-history" aria-labelledby="image-history-title">
            <h3 id="image-history-title">{t('imageHistory')}</h3>
            <p>{t('imageHistoryDescription')}</p>
            {dialog.historyError ? <p className="notice notice-error" role="alert">{t(dialog.historyError.key, dialog.historyError.parameters)}</p>
              : dialog.history === null ? <p role="status">{t('loadingImageHistory')}</p>
              : dialog.history.length === 0 ? <p>{t('noImageHistory')}</p>
              : <ol className="image-history-list">{dialog.history.map((entry, index) => <li key={index}>
                <div>{entry.created ? relativeTime(entry.created * 1000, locale) : '—'} · {formatBytes(entry.size, locale)}</div>
                <pre>{entry.createdBy || '—'}</pre>
              </li>)}</ol>}
          </section>
          <div className="dialog-actions"><button type="button" className="button button-primary" autoFocus onClick={closeDialog}>{t('close')}</button></div>
        </>}
      </div>
    </div>}
    </div>
    <div id="my-hub-panel" role="tabpanel" aria-labelledby="my-hub-tab" hidden={tab !== 'hub'}>
      {tab === 'hub' && <MyHub key={hubAccount ?? 'signed-out'} t={t} locale={locale} bridge={bridge} account={hubAccount}
        available={available} busy={busy} onSignIn={onHubSignIn} pullImage={pullHubImage} onPulled={() => void refresh()} />}
    </div>
    {pullOpen && <PullImage t={t} bridge={bridge} busy={busy} pullImage={pullPublicHubImage} onClose={closePull}
      onPulled={(image) => {
        setTab('local');
        setNotice({ key: 'hubPullComplete', parameters: { image: `${image.repository}:${image.tag}` } });
        closePull();
        void refresh();
      }} />}
  </section>;
}
