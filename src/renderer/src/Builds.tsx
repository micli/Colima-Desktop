// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { BuildHistorySnapshot, BuildRecord, DesktopBridge, LocalizedMessage } from '../../types';
import { relativeTime } from './format';
import { Icon } from './icons';
import { BridgeError, dialogKeys, localizedError, unwrap, useDismissableDetails } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'name' | 'id' | 'builder' | 'duration' | 'created' | 'author';
type BuildFilter = 'all' | 'completed' | 'failed';
type Dialog = 'delete' | 'builders';

const columns: { id: Column; label: TranslationKey }[] = [
  { id: 'name', label: 'buildName' },
  { id: 'id', label: 'buildId' },
  { id: 'builder', label: 'buildBuilder' },
  { id: 'duration', label: 'buildDuration' },
  { id: 'created', label: 'buildCreated' },
  { id: 'author', label: 'buildAuthor' }
];

interface Props {
  t: Translate;
  locale: Locale;
  bridge: DesktopBridge | undefined;
}

function createdTime(record: BuildRecord, locale: Locale): string {
  const timestamp = Date.parse(record.createdAt);
  return Number.isFinite(timestamp) ? relativeTime(timestamp, locale) : record.createdAt || '—';
}

export function Builds({ t, locale, bridge }: Props) {
  const columnPicker = useDismissableDetails();
  const [snapshot, setSnapshot] = useState<BuildHistorySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [query, setQuery] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [filter, setFilter] = useState<BuildFilter>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [visibleColumns, setVisibleColumns] = useState<Column[]>(columns.map((column) => column.id));
  const [tab, setTab] = useState<'history' | 'active'>('history');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [descending, setDescending] = useState(true);
  const active = useRef(true);
  const request = useRef(0);
  const workingRef = useRef(false);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listBuildHistory());
      if (active.current && current === request.current) {
        setSnapshot(result);
        setLoadError(null);
      }
    } catch (error) {
      if (active.current && current === request.current) {
        setSnapshot(null);
        setLoadError(localizedError(error));
      }
    } finally {
      if (current === request.current && active.current) setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
      request.current++;
    };
  }, [refresh]);

  const search = query.trim().toLocaleLowerCase();
  const filtered = (snapshot?.builds ?? [])
    .filter((record) => !onlyMine || record.author !== 'N/A')
    .filter((record) => filter === 'all' || (filter === 'completed') === (record.status.toLocaleLowerCase() === 'completed'))
    .filter((record) => !search || [record.name, record.id, record.builder, record.author]
      .some((value) => value.toLocaleLowerCase().includes(search)))
    .sort((left, right) => (Date.parse(left.createdAt) - Date.parse(right.createdAt)) * (descending ? -1 : 1));
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const selectedVisible = visible.filter((record) => selected.includes(record.id));
  const busy = loading || working;

  useEffect(() => {
    const visibleIds = new Set((snapshot?.builds ?? [])
      .filter((record) => !onlyMine || record.author !== 'N/A')
      .filter((record) => filter === 'all' || (filter === 'completed') === (record.status.toLocaleLowerCase() === 'completed'))
      .filter((record) => !search || [record.name, record.id, record.builder, record.author]
        .some((value) => value.toLocaleLowerCase().includes(search)))
      .map((record) => record.id));
    setSelected((previous) => previous.filter((id) => visibleIds.has(id)));
  }, [snapshot, onlyMine, filter, search]);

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
    if (!bridge || workingRef.current || selected.length === 0) return;
    workingRef.current = true;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    setDialog(null);
    try {
      unwrap(await bridge.removeBuilds(selected));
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

  async function importBuilds() {
    if (!bridge || workingRef.current || busy) return;
    workingRef.current = true;
    setWorking(true);
    setActionError(null);
    setNotice(null);
    try {
      const imported = unwrap(await bridge.importBuild());
      if (imported) {
        setNotice({ key: 'buildImportComplete', parameters: {} });
        await refresh();
      }
    } catch (error) {
      if (active.current) setActionError(localizedError(error));
    } finally {
      workingRef.current = false;
      if (active.current) setWorking(false);
    }
  }

  async function useBuilder(name: string) {
    if (!bridge || workingRef.current || name === snapshot?.selectedBuilder) return;
    workingRef.current = true;
    setWorking(true);
    setActionError(null);
    try {
      unwrap(await bridge.useBuildBuilder(name));
      setDialog(null);
      await refresh();
    } catch (error) {
      setActionError(localizedError(error));
    } finally {
      workingRef.current = false;
      if (active.current) setWorking(false);
    }
  }

  return <section id="builds" className="instances-section builds-section">
    <div className="section-heading builds-heading">
      <div><h1>{t('builds')}</h1><p>{t('buildScopeHint')}</p></div>
      <div className="build-heading-actions">
        <div className="build-selected-builder"><strong>{t('selectedBuilder')}</strong><span>{snapshot?.selectedBuilder ?? '—'}</span></div>
        <button className="button button-primary" type="button" disabled={busy} onClick={() => void importBuilds()}><Icon name="download" />{t('importBuilds')}</button>
        <button className="button button-primary" type="button" disabled={!snapshot?.builders.length || busy} onClick={() => setDialog('builders')}><Icon name="settings" />{t('builderSettings')}</button>
      </div>
    </div>

    {notice && <div className="notice" role="status">{t(notice.key, notice.parameters)}</div>}
    {loadError && <div className="notice notice-error" role="alert">{t(loadError.key, loadError.parameters)}</div>}
    {actionError && <div className="notice notice-error" role="alert">{t(actionError.key, actionError.parameters)}</div>}
    <div className="build-history-banner">
      <div><Icon name="layers" /></div>
      <p>{t('buildHistory')} · {snapshot?.selectedBuilder ?? '—'}</p>
    </div>

    <div className="image-tabs build-tabs" role="tablist" aria-label={t('builds')}>
      <button className={`image-tab${tab === 'history' ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>{t('buildHistory')}</button>
      <button className={`image-tab${tab === 'active' ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 'active'} onClick={() => setTab('active')}>{t('activeBuilds')}</button>
    </div>

    {tab === 'history' ? <>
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
        <label className="build-mine-toggle"><input type="checkbox" checked={onlyMine} onChange={(event) => {
          setOnlyMine(event.currentTarget.checked);
          setPage(0);
        }} /><span>{t('showOnlyMyBuilds')}</span></label>
      </div>

      {selected.length > 0 && <div className="bulk-actions">
        <span>{t('selectedBuilds', { count: selected.length })}</span>
        <button className="row-action danger" type="button" disabled={busy} onClick={() => setDialog('delete')}>{t('deleteBuilds')}</button>
      </div>}
      <div className="table-container build-table">
        <table>
          <thead><tr>
            <th><input type="checkbox" aria-label={t('selectAllBuilds')} checked={visible.length > 0 && selectedVisible.length === visible.length}
              ref={(input) => { if (input) input.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visible.length; }}
              disabled={busy || visible.length === 0} onChange={(event) => setChecked(visible, event.currentTarget.checked)} /></th>
            <th aria-label={t('buildStatus')}></th>
            {columns.filter((column) => visibleColumns.includes(column.id)).map((column) => <th key={column.id}>{t(column.label)}</th>)}
            <th>{t('actions')}</th>
          </tr></thead>
          <tbody>
            {loading && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>{t('buildHistoryLoading')}</td></tr>}
            {!loading && loadError && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>{t('buildHistoryUnavailable')}</td></tr>}
            {!loading && !loadError && !!snapshot?.builds.length && filtered.length === 0 && <tr><td className="empty-state" colSpan={visibleColumns.length + 3}>
              {t('noBuildMatches')}
            </td></tr>}
            {!loading && visible.map((record) => <tr key={record.id}>
              <td><input type="checkbox" aria-label={t('selectBuild', { name: record.name })} checked={selected.includes(record.id)} disabled={busy}
                onChange={(event) => setChecked([record], event.currentTarget.checked)} /></td>
              <td><span className={`build-status-icon${record.status.toLocaleLowerCase() === 'completed' ? ' success' : ' failed'}`} role="img" aria-label={`${t('buildStatus')}: ${record.status}`}>
                <Icon name={record.status.toLocaleLowerCase() === 'completed' ? 'check' : 'close'} />
              </span></td>
              {visibleColumns.includes('name') && <td className="instance-name">{record.name}</td>}
              {visibleColumns.includes('id') && <td className="font-mono">{record.id.slice(0, 8)}</td>}
              {visibleColumns.includes('builder') && <td><span className="build-builder-label">{record.builder}</span></td>}
              {visibleColumns.includes('duration') && <td>{record.duration}</td>}
              {visibleColumns.includes('created') && <td>{createdTime(record, locale)}</td>}
              {visibleColumns.includes('author') && <td>{record.author}</td>}
              <td><button className="row-action danger build-delete-action" type="button" title={t('deleteBuilds')} aria-label={t('actionLabel', { action: t('deleteBuilds'), name: record.name })}
                disabled={busy} onClick={() => { setSelected([record.id]); setDialog('delete'); }}><Icon name="trash" /></button></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="build-pagination">
        <div>{snapshot && !loading ? t('shownBuilds', { shown: filtered.length, total: snapshot.builds.length }) : ''}</div>
        <label><span>{t('buildPageSize')}</span><select value={pageSize} onChange={(event) => {
          setPageSize(Number(event.currentTarget.value));
          setPage(0);
        }}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label>
        <span>{filtered.length ? `${currentPage * pageSize + 1}–${Math.min((currentPage + 1) * pageSize, filtered.length)} / ${filtered.length}` : '0 / 0'}</span>
        <button className="button button-icon" type="button" aria-label={t('previousPage')} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><Icon name="chevronLeft" /></button>
        <button className="button button-icon" type="button" aria-label={t('nextPage')} disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}><Icon name="chevronRight" /></button>
      </div>
    </> : <div className="build-empty-state"><span className="build-empty-icon"><Icon name="layers" /></span><p>{t('noActiveBuilds')}</p></div>}

    {dialog && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeDialog)}>
      <div className="confirm-dialog" role={dialog === 'delete' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="build-dialog-title">
        {dialog === 'delete' && <>
          <h2 id="build-dialog-title">{t('deleteBuilds')}</h2>
          <p>{t('confirmDeleteBuilds', { count: selected.length })}</p>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('cancel')}</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void removeBuilds()}>{t('deleteBuilds')}</button></div>
        </>}
        {dialog === 'builders' && <>
          <h2 id="build-dialog-title">{t('availableBuilders')}</h2>
          <div className="build-builder-list">{snapshot?.builders.map((builder) => <div className="build-builder-option" key={builder.name}>
            <div><strong>{builder.name}</strong><small>{t('builderDriver', { driver: builder.driver })}</small></div>
            {builder.selected ? <span className="build-current-builder">{t('selectedBuilder')}</span> :
              <button type="button" className="row-action" disabled={busy} onClick={() => void useBuilder(builder.name)}>{t('useBuilder')}</button>}
          </div>)}</div>
          <div className="dialog-actions"><button type="button" className="button" autoFocus onClick={closeDialog}>{t('close')}</button></div>
        </>}
      </div>
    </div>}
  </section>;
}
