// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreatableColimaRuntime } from '../../colimaProfiles';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { BuildArchitecture, BuildHistorySnapshot, BuildRecord, DesktopBridge, LocalizedMessage } from '../../types';
import { DockerfileBuild } from './DockerfileBuild';
import { relativeTime } from './format';
import { Icon } from './icons';
import { imageName } from './imageUtils';
import { applyRefreshResult, showLoadingPlaceholder } from './quietRefresh';
import { BridgeError, dialogKeys, localizedError, unwrap, useDismissableDetails } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'image' | 'tag' | 'name' | 'id' | 'builder' | 'duration' | 'created';
type BuildFilter = 'all' | 'completed' | 'failed';
type Dialog = 'delete' | 'build';

const startupRetryDelay = 2_000;
const engineCheckDelay = 30_000;

const columns: { id: Column; label: TranslationKey }[] = [
  { id: 'image', label: 'buildImageName' },
  { id: 'tag', label: 'imageTag' },
  { id: 'name', label: 'buildName' },
  { id: 'id', label: 'buildId' },
  { id: 'builder', label: 'buildBuilder' },
  { id: 'duration', label: 'buildDuration' },
  { id: 'created', label: 'buildCreated' }
];

interface Props {
  t: Translate;
  locale: Locale;
  bridge: DesktopBridge | undefined;
  profile: string;
  visible: boolean;
  runtime: CreatableColimaRuntime | null;
  available: boolean;
  missing: boolean;
  architecture: BuildArchitecture | '';
  onOpenImage(reference: string): void;
}

function createdTime(record: BuildRecord, locale: Locale): string {
  const timestamp = Date.parse(record.createdAt);
  return Number.isFinite(timestamp) ? relativeTime(timestamp, locale) : record.createdAt || '—';
}

function matchesSearch(record: BuildRecord, search: string): boolean {
  return !search || [record.name, ...record.imageReferences, record.id, record.builder]
    .some((value) => value.toLocaleLowerCase().includes(search));
}

function imageLink(reference: string, label: string, onOpenImage: (reference: string) => void) {
  return <a className="text-button build-image-link" href="#images" title={reference} aria-label={reference}
    onClick={(event) => { event.preventDefault(); onOpenImage(reference); }}>{label}</a>;
}

function imageCells(record: BuildRecord, part: 'name' | 'tag', onOpenImage: (reference: string) => void) {
  if (!record.imageReferences.length) return '—';
  return record.imageReferences.map((reference) => {
    const value = imageName(reference)[part];
    return <span className="build-image-value" key={reference} title={value ?? undefined}>
      {part === 'name' && value && record.status.toLocaleLowerCase() === 'completed'
        ? imageLink(reference, value, onOpenImage) : value ?? '—'}
    </span>;
  });
}

export function Builds({ t, locale, bridge, profile, visible: pageVisible, runtime, available, missing, architecture, onOpenImage }: Props) {
  const columnPicker = useDismissableDetails();
  const [snapshot, setSnapshot] = useState<BuildHistorySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [engine, setEngine] = useState<{ profile: string; error: LocalizedMessage | null } | null>(null);
  const [engineRequest, setEngineRequest] = useState(0);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<BuildFilter>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [visibleColumns, setVisibleColumns] = useState<Column[]>(columns.filter(({ id }) => id !== 'name').map(({ id }) => id));
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [descending, setDescending] = useState(true);
  const active = useRef(true);
  const request = useRef(0);
  const snapshotRef = useRef<BuildHistorySnapshot | null>(null);
  const workingRef = useRef(false);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    if (showLoadingPlaceholder(snapshotRef.current !== null, true)) setLoading(true);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listBuildHistory());
      if (active.current && current === request.current) {
        snapshotRef.current = result;
        setSnapshot(result);
        setLoadError(result.historyError ?? null);
      }
    } catch (error) {
      if (active.current && current === request.current) {
        const retained = applyRefreshResult(snapshotRef.current, null, true);
        snapshotRef.current = retained;
        setSnapshot(retained);
        setLoadError(localizedError(error));
      }
    } finally {
      if (current === request.current && active.current) setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      request.current++;
    };
  }, []);

  useEffect(() => {
    if (!pageVisible || !runtime || !available) return;
    void refresh();
    return () => { request.current++; };
  }, [refresh, available, runtime, pageVisible]);

  useEffect(() => {
    if (available) return;
    snapshotRef.current = null;
    setSnapshot(null);
    setLoadError(null);
    setLoading(false);
  }, [available]);

  useEffect(() => {
    if (!bridge || !available || !pageVisible) {
      setEngine(null);
      return;
    }
    let current = true;
    let timer: number | undefined;
    const check = async () => {
      let delay = startupRetryDelay;
      try {
        unwrap(await bridge.checkBuildEngine());
        delay = engineCheckDelay;
        if (current) setEngine({ profile, error: null });
      } catch (error) {
        if (current) setEngine({ profile, error: localizedError(error) });
      } finally {
        if (current) timer = window.setTimeout(() => void check(), delay);
      }
    };
    void check();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [bridge, available, engineRequest, pageVisible, profile]);

  const search = query.trim().toLocaleLowerCase();
  const filtered = (snapshot?.builds ?? [])
    .filter((record) => filter === 'all' || (filter === 'completed') === (record.status.toLocaleLowerCase() === 'completed'))
    .filter((record) => matchesSearch(record, search))
    .sort((left, right) => (Date.parse(left.createdAt) - Date.parse(right.createdAt)) * (descending ? -1 : 1));
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const selectedVisible = visible.filter((record) => selected.includes(record.id));
  const showLoading = showLoadingPlaceholder(!!snapshot, loading);
  const busy = showLoading || working;
  const engineStatus = engine?.profile === profile ? engine : null;
  const engineReady = available && !!engineStatus && !engineStatus.error;
  const selectedBuilder = snapshot?.selectedBuilder ?? null;
  const builderReady = !!selectedBuilder;
  const noticeText = notice ? t(notice.key, notice.parameters) : '';
  const loadedImage = notice?.key === 'buildImageLoaded' ? notice.parameters.image : null;
  const imageOffset = typeof loadedImage === 'string' ? noticeText.indexOf(loadedImage) : -1;

  useEffect(() => {
    if (!pageVisible || !engineReady || builderReady) return;
    let current = true;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (!current) return;
        if (workingRef.current) {
          schedule();
          return;
        }
        void refresh().finally(() => { if (current) schedule(); });
      }, startupRetryDelay);
    };
    schedule();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [engineReady, builderReady, pageVisible, refresh]);

  useEffect(() => {
    const visibleIds = new Set((snapshot?.builds ?? [])
      .filter((record) => filter === 'all' || (filter === 'completed') === (record.status.toLocaleLowerCase() === 'completed'))
      .filter((record) => matchesSearch(record, search))
      .map((record) => record.id));
    setSelected((previous) => previous.filter((id) => visibleIds.has(id)));
  }, [snapshot, filter, search]);

  function closeDialog() {
    setDialog(null);
  }

  function setChecked(records: BuildRecord[], checked: boolean) {
    const ids = new Set(records.map((record) => record.id));
    setSelected((previous) => checked
      ? [...new Set([...previous, ...ids])]
      : previous.filter((id) => !ids.has(id)));
  }

  async function removeBuilds() {
    if (!bridge || !selectedBuilder || workingRef.current || selected.length === 0) return;
    workingRef.current = true;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    setDialog(null);
    try {
      unwrap(await bridge.removeBuilds(selectedBuilder, selected));
      setSelected([]);
      setNotice({ key: 'buildDeleteComplete', parameters: { count: selected.length } });
      await refresh();
    } catch (error) {
      setActionError(localizedError(error));
    } finally {
      workingRef.current = false;
      if (active.current) setWorking(false);
    }
  }

  function buildCompleted(image: string) {
    setActionError(null);
    setNotice({ key: 'buildImageLoaded', parameters: { image } });
    setQuery('');
    setFilter('all');
    setSelected([]);
    setPage(0);
    setDescending(true);
    void refresh();
  }

  return <section id="builds" className="instances-section builds-section">
    <div className="section-heading builds-heading">
      <div><h1>{t('builds')}</h1><p>{t(runtime === 'containerd' ? 'containerdBuildScope' : 'buildScopeHint')}</p></div>
      <div className="build-heading-actions">
        <div className="build-selected-builder"><strong>{t('selectedBuilder')}</strong><span>{selectedBuilder ?? '—'}</span>
          <small>{t('activeInstance')}: {profile}</small></div>
        <button className="button button-primary" type="button" disabled={!bridge || working || !engineReady || !builderReady}
          onClick={() => setDialog('build')}><Icon name="plus" />{t('newBuild')}</button>
      </div>
    </div>

    <div className="message-slot">
      {available && engineStatus?.error && <div className="notice notice-error" role="alert">{t(engineStatus.error.key, engineStatus.error.parameters)}</div>}
      {loadError && <div className="notice notice-error" role="alert">{t(loadError.key, loadError.parameters)}</div>}
      {snapshot?.imageDetailsError && <div className="notice notice-error" role="alert">{t('errorBuildImageDetails', { detail: snapshot.imageDetailsError })}</div>}
      {actionError && <div className="notice notice-error" role="alert">{t(actionError.key, actionError.parameters)}</div>}
      {notice && <div className="notice" role="status">{typeof loadedImage === 'string' && imageOffset >= 0
        ? <>{noticeText.slice(0, imageOffset)}{imageLink(loadedImage, loadedImage, onOpenImage)}{noticeText.slice(imageOffset + loadedImage.length)}</>
        : noticeText}</div>}
      {missing ? <div className="notice" role="status">{t('noInstances')}</div> : !available && !showLoading && <div className="notice" role="status">{t(runtime === 'containerd' ? 'containerdBuildUnavailable' : 'buildLocalUnavailable')}</div>}
      {engineReady && !selectedBuilder && !showLoading && !loadError && <div className="notice" role="status">{t('settingsNoBuilders')}</div>}
      {snapshot?.preferredBuilder && snapshot.preferredBuilder !== selectedBuilder && engineReady &&
        <div className="notice" role="status">{t('buildBuilderPreferenceUnavailable', { name: snapshot.preferredBuilder })}</div>}
    </div>
    <div className="build-history-banner">
      <div><Icon name="layers" /></div>
      <p id="build-history-title">{t('buildHistory')} · {snapshot?.selectedBuilder ?? '—'}</p>
    </div>

    <section aria-labelledby="build-history-title">
      <div className="build-tools">
        <label className="search"><Icon name="search" /><input type="search" placeholder={t('searchBuilds')} aria-label={t('searchBuilds')} value={query} onChange={(event) => {
          setQuery(event.currentTarget.value);
          setPage(0);
        }} /></label>
        <details ref={columnPicker} className="column-picker build-column-picker">
          <summary className="button button-icon" aria-label={t('columns')} title={t('columns')}><Icon name="columns" /></summary>
          <div className="popup-menu">{columns.map((column) => <label key={column.id}>
            <input type="checkbox" checked={visibleColumns.includes(column.id)} onChange={(event) => setVisibleColumns(event.currentTarget.checked
              ? [...visibleColumns, column.id]
              : visibleColumns.filter((id) => id !== column.id))} />{t(column.label)}
          </label>)}</div>
        </details>
        <label className="namespace-picker build-filter"><Icon name="filter" /><select aria-label={t('buildFilter')} value={filter} onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === 'all' || value === 'completed' || value === 'failed') {
            setFilter(value);
            setPage(0);
          }
        }}>
          <option value="all">{t('allBuilds')}</option><option value="completed">{t('completedBuilds')}</option><option value="failed">{t('failedBuilds')}</option>
        </select></label>
        <button className="button button-icon build-sort" type="button" title={t('buildCreated')} aria-label={t('buildCreated')} onClick={() => setDescending((value) => !value)}>
          <Icon name={descending ? 'sortDescending' : 'sortAscending'} />
        </button>
        <button className="button button-icon" type="button" title={t('refreshBuildHistory')} aria-label={t('refreshBuildHistory')} disabled={!bridge || busy || !runtime}
          onClick={() => { setEngineRequest((previous) => previous + 1); void refresh(); }}><Icon name="refresh" /></button>
        {selected.length > 0 && <span className="selection-count">{t('selectedBuilds', { count: selected.length })}</span>}
        {selected.length > 0 && <button className="row-action danger" type="button" disabled={busy} onClick={() => setDialog('delete')}>{t('deleteBuilds')}</button>}
      </div>
      <div className="table-container build-table">
        <table>
          <thead><tr>
            <th><input type="checkbox" aria-label={t('selectAllBuilds')} checked={visible.length > 0 && selectedVisible.length === visible.length}
              ref={(input) => { if (input) input.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visible.length; }}
              disabled={busy || visible.length === 0} onChange={(event) => setChecked(visible, event.currentTarget.checked)} /></th>
            <th aria-label={t('buildStatus')}></th>
            {columns.filter((column) => visibleColumns.includes(column.id)).map((column) => <th key={column.id}>{t(column.label)}</th>)}
            <th className="actions-header">{t('actions')}</th>
          </tr></thead>
          <tbody>
            {showLoading && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>{t('buildHistoryLoading')}</td></tr>}
            {!showLoading && loadError && !snapshot?.builds.length && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>{t('buildHistoryUnavailable')}</td></tr>}
            {!showLoading && !loadError && selectedBuilder && snapshot?.builds.length === 0 && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>{t('noBuildHistory')}</td></tr>}
            {!showLoading && !loadError && !!snapshot?.builds.length && filtered.length === 0 && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>
              {t('noBuildMatches')}
            </td></tr>}
            {!showLoading && visible.map((record) => <tr key={record.id}>
              <td><input type="checkbox" aria-label={t('selectBuild', { name: record.name })} checked={selected.includes(record.id)} disabled={busy}
                onChange={(event) => setChecked([record], event.currentTarget.checked)} /></td>
              <td><span className={`build-status-icon${record.status.toLocaleLowerCase() === 'completed' ? ' success' : ' failed'}`} role="img" aria-label={`${t('buildStatus')}: ${record.status}`}>
                <Icon name={record.status.toLocaleLowerCase() === 'completed' ? 'check' : 'close'} />
              </span></td>
              {visibleColumns.includes('image') && <td className="instance-name">{imageCells(record, 'name', onOpenImage)}</td>}
              {visibleColumns.includes('tag') && <td>{imageCells(record, 'tag', onOpenImage)}</td>}
              {visibleColumns.includes('name') && <td>{record.name}</td>}
              {visibleColumns.includes('id') && <td className="font-mono">{record.id.slice(0, 8)}</td>}
              {visibleColumns.includes('builder') && <td><span className="build-builder-label">{record.builder}</span></td>}
              {visibleColumns.includes('duration') && <td>{record.duration}</td>}
              {visibleColumns.includes('created') && <td>{createdTime(record, locale)}</td>}
              <td><button className="row-action danger build-delete-action" type="button" title={t('deleteBuilds')} aria-label={t('actionLabel', { action: t('deleteBuilds'), name: record.name })}
                disabled={busy} onClick={() => { setSelected([record.id]); setDialog('delete'); }}><Icon name="trash" /></button></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="build-pagination">
        <div>{snapshot ? t('shownBuilds', { shown: filtered.length, total: snapshot.builds.length }) : ''}</div>
        <label><span>{t('buildPageSize')}</span><select value={pageSize} onChange={(event) => {
          setPageSize(Number(event.currentTarget.value));
          setPage(0);
        }}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label>
        <span>{filtered.length ? `${currentPage * pageSize + 1}–${Math.min((currentPage + 1) * pageSize, filtered.length)} / ${filtered.length}` : '0 / 0'}</span>
        <button className="button button-icon" type="button" aria-label={t('previousPage')} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><Icon name="chevronLeft" /></button>
        <button className="button button-icon" type="button" aria-label={t('nextPage')} disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}><Icon name="chevronRight" /></button>
      </div>
    </section>

    {dialog === 'build' && bridge && <DockerfileBuild t={t} bridge={bridge} builder={selectedBuilder ?? undefined}
      profile={profile} available={engineReady && builderReady} containerd={runtime === 'containerd'}
      initialArchitecture={architecture} onBuilt={buildCompleted} onClose={closeDialog} />}
    {dialog === 'delete' && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeDialog)}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="build-dialog-title">
          <h2 id="build-dialog-title">{t('deleteBuilds')}</h2>
          <p>{t('confirmDeleteBuilds', { count: selected.length })}</p>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('cancel')}</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void removeBuilds()}>{t('deleteBuilds')}</button></div>
      </div>
    </div>}
  </section>;
}
