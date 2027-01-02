// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, ContainerAction, ContainerCreateRequest, ContainerCreateResult, ContainerCreateStage, ContainerImage, ContainerMetrics, ContainerSummary, DesktopBridge } from '../../types';
import { CreateContainer } from './CreateContainer';
import { ContainerLogs } from './ContainerLogs';
import { ContainerProperties } from './ContainerProperties';
import { eligibleContainers, filterContainers, groupContainers } from './containerUtils';
import { formatBytes, relativeTime } from './format';
import { Icon } from './icons';
import { useDismissableDetails } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Column = 'id' | 'image' | 'status' | 'ports' | 'cpu' | 'started' | 'namespace';
type TableColumn = Column | 'name' | 'actions';
type Sample = { cpu: number; memory: number };
type ActionMenu = { key: string; anchor: HTMLButtonElement; targets: string[]; containerId?: string };

const columnKeys: { id: Column; label: TranslationKey; heading?: TranslationKey }[] = [
  { id: 'id', label: 'containerId', heading: 'containerColumnId' }, { id: 'image', label: 'containerImage' },
  { id: 'status', label: 'status' }, { id: 'ports', label: 'containerPorts' },
  { id: 'cpu', label: 'containerCpu', heading: 'containerColumnCpu' }, { id: 'started', label: 'lastStarted', heading: 'containerColumnStarted' },
  { id: 'namespace', label: 'namespace', heading: 'containerColumnNamespace' }
];

const defaultWidths: Record<TableColumn, number> = {
  name: 136, id: 110, image: 164, status: 112,
  ports: 112, cpu: 76, started: 100, namespace: 112, actions: 134
};
const minimumWidths: Record<TableColumn, number> = {
  name: 70, id: 70, image: 80, status: 70,
  ports: 70, cpu: 70, started: 70, namespace: 70, actions: 124
};

function formatPorts(ports: ContainerSummary['ports']): string {
  return ports.map((port) => {
    const target = `${port.privatePort}/${port.protocol}`;
    if (!port.publicPort) return target;
    const ip = port.ip?.includes(':') ? `[${port.ip}]` : port.ip;
    return `${ip ? `${ip}:` : ''}${port.publicPort} → ${target}`;
  }).join(', ') || '—';
}

function containerCpu(container: ContainerSummary, metrics: ContainerMetrics | null): string {
  if (container.state !== 'running') return '0%';
  const cpu = metrics?.containers[container.id]?.cpu;
  return cpu == null ? '—' : `${cpu.toFixed(2)}%`;
}

function Chart({ values, max, label }: { values: number[]; max: number; label: string }) {
  const points = values.map((value, index) => {
    const x = values.length === 1 ? 0 : index * 300 / (values.length - 1);
    return `${x},${90 - Math.min(value / max, 1) * 80}`;
  }).join(' ');
  return <div className="container-chart"><svg viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label={label}><polyline points={points} /></svg></div>;
}

function dialogKeys(event: KeyboardEvent<HTMLDivElement>, close: () => void) {
  if (event.key === 'Escape') close();
  if (event.key !== 'Tab') return;
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
  const first = buttons[0];
  const last = buttons[buttons.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

interface Props {
  t: Translate;
  locale: Locale;
  containers: ContainerSummary[] | null;
  metrics: ContainerMetrics | null;
  metricsFailed: boolean;
  loading: boolean;
  unavailable: boolean;
  stopped: boolean;
  missing: boolean;
  busy: boolean;
  visible: boolean;
  refresh(): void;
  perform(action: ContainerAction, targets: ContainerSummary[]): Promise<void>;
  loadImage(id: string): Promise<ContainerImage | null>;
  bridge: DesktopBridge | undefined;
  socketPath: string | null;
  containerdProfile?: string;
  requestedContainerId?: string | null;
  onRequestedContainerHandled(): void;
  create(options: ContainerCreateRequest, progress: (stage: ContainerCreateStage) => void): Promise<ColimaResult<ContainerCreateResult>>;
  openShell?: (container: ContainerSummary) => void;
}

export function Containers({ t, locale, containers, metrics, metricsFailed, loading, unavailable, stopped, missing, busy, visible, refresh, perform, loadImage, bridge, socketPath, containerdProfile, requestedContainerId, onRequestedContainerHandled, create, openShell }: Props) {
  const [query, setQuery] = useState('');
  const [namespace, setNamespace] = useState('*');
  const [runningOnly, setRunningOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [columns, setColumns] = useState<Column[]>(columnKeys.map((column) => column.id));
  const [showCharts, setShowCharts] = useState(false);
  const [history, setHistory] = useState<Sample[]>([]);
  const [pendingDelete, setPendingDelete] = useState<ContainerSummary[] | null>(null);
  const [imageDetails, setImageDetails] = useState<{ name: string | null; image: ContainerImage | null } | null>(null);
  const imageRequest = useRef(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [logContainer, setLogContainer] = useState<ContainerSummary | null>(null);
  const logTrigger = useRef<HTMLButtonElement>(null);
  const [propertiesContainer, setPropertiesContainer] = useState<ContainerSummary | null>(null);
  const propertiesTrigger = useRef<HTMLButtonElement>(null);
  const handledContainerRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedContainerId || !containers || handledContainerRequest.current === requestedContainerId) return;
    handledContainerRequest.current = requestedContainerId;
    onRequestedContainerHandled();
    const match = containers.find((container) => container.id === requestedContainerId);
    if (match) {
      propertiesTrigger.current = null;
      setPropertiesContainer(match);
    }
  }, [requestedContainerId, containers, onRequestedContainerHandled]);
  const [menu, setMenu] = useState<ActionMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [created, setCreated] = useState<ContainerCreateResult | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const columnPicker = useDismissableDetails();
  const tableRef = useRef<HTMLTableElement>(null);
  const [widths, setWidths] = useState<Record<TableColumn, number> | null>(null);
  const resizeRef = useRef<{ column: TableColumn; pointerId: number; startX: number; startWidth: number } | null>(null);

  const all = containers ?? [];
  const namespaces = [...new Set(all.flatMap((container) => container.namespace ? [container.namespace] : []))].sort();
  const filtered = filterContainers(all, query, namespace, runningOnly);
  const groups = groupContainers(filtered);
  const visibleColumns: TableColumn[] = ['name', ...columnKeys.filter((column) => columns.includes(column.id)).map((column) => column.id), 'actions'];
  const currentWidths = widths ?? defaultWidths;
  const tableWidth = visibleColumns.reduce((sum, column) => sum + currentWidths[column], 0);
  const menuTargets = menu ? all.filter((container) => menu.targets.includes(container.id)) : [];
  const menuContainer = menu?.containerId ? menuTargets.find((container) => container.id === menu.containerId) : undefined;
  const samples = metrics ? Object.values(metrics.containers) : [];
  const cpu = metrics && samples.every((sample) => sample.cpu !== null)
    ? samples.reduce((sum, sample) => sum + (sample.cpu ?? 0), 0) : null;
  const memory = metrics && samples.every((sample) => sample.memory !== null)
    ? samples.reduce((sum, sample) => sum + (sample.memory ?? 0), 0) : null;

  useEffect(() => {
    if (cpu !== null && memory !== null) {
      setHistory((previous) => [...previous.slice(-29), { cpu, memory }]);
    }
  }, [metrics]);

  useEffect(() => {
    if (stopped) setHistory([]);
  }, [stopped]);

  useEffect(() => {
    if (!visible) setLogContainer(null);
  }, [visible]);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const popup = menuRef.current;
    const anchor = menu.anchor.getBoundingClientRect();
    const bounds = popup.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - 8));
    const top = anchor.bottom + bounds.height + 4 <= window.innerHeight - 8
      ? anchor.bottom + 4 : Math.max(8, anchor.top - bounds.height - 4);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
    popup.style.visibility = 'visible';
    (popup.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? popup).focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const anchor = menu.anchor;
    function dismissOutside(event: Event) {
      const path = event.composedPath();
      if (!path.includes(anchor) && (!menuRef.current || !path.includes(menuRef.current))) setMenu(null);
    }
    function dismissOnScroll(event: Event) {
      if (!menuRef.current || !event.composedPath().includes(menuRef.current)) setMenu(null);
    }
    function dismissOnWindowChange() { setMenu(null); }
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside, true);
    document.addEventListener('scroll', dismissOnScroll, true);
    window.addEventListener('resize', dismissOnWindowChange);
    window.addEventListener('blur', dismissOnWindowChange);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside, true);
      document.removeEventListener('scroll', dismissOnScroll, true);
      window.removeEventListener('resize', dismissOnWindowChange);
      window.removeEventListener('blur', dismissOnWindowChange);
    };
  }, [menu]);

  useEffect(() => {
    if (menu && (!visible || busy || !menu.anchor.isConnected || menuTargets.length !== menu.targets.length)) setMenu(null);
  }, [menu, containers, query, namespace, runningOnly, visible, busy]);

  async function run(action: ContainerAction, targets: ContainerSummary[]) {
    const eligible = eligibleContainers(targets, action);
    if (!eligible.length) return;
    if (action === 'remove') {
      setPendingDelete(eligible);
      return;
    }
    await perform(action, eligible);
  }

  async function showImage(container: ContainerSummary) {
    const request = ++imageRequest.current;
    setImageDetails({ name: container.image, image: null });
    const image = await loadImage(container.id);
    if (imageRequest.current !== request) return;
    setImageDetails(image ? { name: container.image, image } : null);
  }

  function closeImage() {
    imageRequest.current++;
    setImageDetails(null);
  }

  function closeCreate() {
    setCreateOpen(false);
    window.requestAnimationFrame(() => createButton.current?.focus());
  }

  function closeProperties() {
    setPropertiesContainer(null);
    window.requestAnimationFrame(() => {
      if (propertiesTrigger.current?.isConnected) propertiesTrigger.current.focus();
      else createButton.current?.focus();
    });
  }

  function measureWidths(): Record<TableColumn, number> {
    const measured = { ...defaultWidths, ...widths };
    for (const column of visibleColumns) {
      const header = tableRef.current?.querySelector<HTMLTableCellElement>(`th[data-column="${column}"]`);
      if (header) measured[column] = Math.round(header.getBoundingClientRect().width);
    }
    return measured;
  }

  function startResize(event: PointerEvent<HTMLButtonElement>, column: TableColumn) {
    if (event.button !== 0) return;
    event.preventDefault();
    const measured = measureWidths();
    resizeRef.current = { column, pointerId: event.pointerId, startX: event.clientX, startWidth: measured[column] };
    setWidths(measured);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveResize(event: PointerEvent<HTMLButtonElement>) {
    const active = resizeRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const width = Math.max(minimumWidths[active.column], Math.round(active.startWidth + event.clientX - active.startX));
    setWidths((previous) => previous ? { ...previous, [active.column]: width } : previous);
  }

  function resizeByKeyboard(event: KeyboardEvent<HTMLButtonElement>, column: TableColumn) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const measured = measureWidths();
    const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 50 : 10);
    setWidths({ ...measured, [column]: Math.max(minimumWidths[column], measured[column] + delta) });
  }

  function header(column: TableColumn, label: string, description = label) {
    const resizeLabel = t('resizeColumn', { column: description });
    return <th key={column} data-column={column} className={column === 'actions' ? 'actions-column actions-header' : undefined} title={description} aria-label={description !== label ? description : undefined}>{label}
      <button type="button" className="column-resizer" aria-label={resizeLabel} title={resizeLabel}
        onPointerDown={(event) => startResize(event, column)} onPointerMove={moveResize}
        onPointerUp={() => { resizeRef.current = null; }} onPointerCancel={() => { resizeRef.current = null; }}
        onLostPointerCapture={() => { resizeRef.current = null; }} onKeyDown={(event) => resizeByKeyboard(event, column)} />
    </th>;
  }

  function actionButtons(targets: ContainerSummary[], name: string, key: string, shellTarget?: ContainerSummary) {
    const primary: ContainerAction = eligibleContainers(targets, 'start').length ? 'start' :
      eligibleContainers(targets, 'unpause').length ? 'unpause' : 'stop';
    const primaryLabel = primary === 'unpause' ? 'unpause' : primary;
    return <div className="container-actions">
      <button className="row-action container-action-icon" type="button" disabled={busy || !eligibleContainers(targets, primary).length}
        aria-label={t('actionLabel', { action: t(primaryLabel), name })} title={t(primaryLabel)} onClick={() => void run(primary, targets)}><Icon name={primary === 'stop' ? 'stop' : 'play'} /></button>
      <button className="row-action container-action-icon action-menu" type="button" aria-label={t('moreActions', { name })}
        title={t('moreActions', { name })} aria-haspopup="menu" aria-expanded={menu?.key === key} disabled={busy}
        onClick={(event) => setMenu(menu?.key === key ? null : {
          key, anchor: event.currentTarget, targets: targets.map((target) => target.id), containerId: shellTarget?.id
        })}><Icon name="more" /></button>
      <button className="row-action danger container-action-icon" type="button" disabled={busy}
        aria-label={t('actionLabel', { action: t('deleteContainer'), name })} title={t('deleteContainer')}
        onClick={() => void run('remove', targets)}><Icon name="trash" /></button>
    </div>;
  }

  return <section id="containers" className="instances-section">
    <div className="section-heading">
      <div><h1>{t('containers')}</h1><p>{t('containerDescription')}</p></div>
      <div className="table-tools">
        <button id="create-container" ref={createButton} className="button button-primary" type="button" disabled={busy || loading || stopped || unavailable}
          onClick={() => { setCreated(null); setCreateOpen(true); }}>{t('createContainer')}</button>
        <button id="refresh-containers" className="button button-icon" type="button" title={t('refreshContainers')} aria-label={t('refreshContainers')} disabled={busy} onClick={refresh}><Icon name="refresh" /></button>
      </div>
    </div>
    {containerdProfile && <p className="instance-scope-hint">{t('containerdNamespaceHint')}</p>}
    <div className="message-slot">
      {created && <div className="notice" role="status">{t(created.started ? 'createdStartedContainer' : 'createdContainer', { id: created.id.slice(0, 12) })}</div>}
    </div>
    <div className="container-overview">
      <div><span>{t('containerCpu')}</span><strong>{cpu === null ? '—' : `${cpu.toFixed(2)}%`} / {metrics ? `${metrics.cpus * 100}%` : '—'}</strong>
        <small>{metrics ? t('cpuAvailable', { count: metrics.cpus }) : metricsFailed ? t('containersUnavailable') : ''}</small></div>
      <div><span>{t('containerMemory')}</span><strong>{memory === null ? '—' : formatBytes(memory, locale)} / {metrics ? formatBytes(metrics.memoryTotal, locale) : '—'}</strong></div>
      <button className="text-button" type="button" onClick={() => setShowCharts(!showCharts)}>{t(showCharts ? 'hideCharts' : 'showCharts')}</button>
    </div>
    {showCharts && <div className="container-charts">
      <div><span>{t('containerCpu')}</span><Chart values={history.map((sample) => sample.cpu)} max={(metrics?.cpus ?? 1) * 100} label={t('containerCpu')} /></div>
      <div><span>{t('containerMemory')}</span><Chart values={history.map((sample) => sample.memory)} max={metrics?.memoryTotal ?? 1} label={t('containerMemory')} /></div>
      <small>{t('chartDescription')}</small>
    </div>}
    <div className="container-tools">
      <label className="search"><Icon name="search" /><input id="container-search" type="search" placeholder={t('searchContainers')} aria-label={t('searchContainers')} value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      {!containerdProfile && <label className="namespace-picker"><span>{t('namespace')}</span><select id="container-namespace" aria-label={t('namespace')} value={namespace} onChange={(event) => setNamespace(event.currentTarget.value)}>
        <option value="*">{t('allNamespaces')}</option>
        <option value="#none">{t('noNamespace')}</option>
        {namespace !== '*' && namespace !== '#none' && !namespaces.includes(namespace) && <option value={namespace}>{namespace}</option>}
        {namespaces.map((item) => <option key={item} value={item}>{item}</option>)}
      </select></label>}
      <label className="running-filter"><input id="container-running-only" type="checkbox" checked={runningOnly} onChange={(event) => setRunningOnly(event.currentTarget.checked)} />{t('runningOnly')}</label>
      <details ref={columnPicker} className="column-picker"><summary className="button">{t('columns')}</summary><div className="popup-menu">
        {columnKeys.map((column) => <label key={column.id}><input type="checkbox" checked={columns.includes(column.id)} onChange={(event) => setColumns(event.currentTarget.checked ? [...columns, column.id] : columns.filter((id) => id !== column.id))} />
          {t(containerdProfile && column.id === 'namespace' ? 'containerColumnNamespace' : column.label)}</label>)}
      </div></details>
    </div>
    <div className="table-container container-table" role="region" aria-label={t('containers')} tabIndex={0}><table ref={tableRef} className="resizable-container-table"
      style={{ width: widths ? tableWidth : '100%', minWidth: widths ? undefined : tableWidth }}>
      <colgroup>{visibleColumns.map((column) => <col key={column} style={{ width: currentWidths[column] }} />)}</colgroup>
      <thead><tr>
        {header('name', t('name'))}
        {columnKeys.filter((column) => columns.includes(column.id)).map((column) => header(column.id, t(column.heading ?? column.label),
          t(containerdProfile && column.id === 'namespace' ? 'containerColumnNamespace' : column.label)))}
        {header('actions', t('actions'))}
      </tr></thead>
      <tbody id="container-rows">
        {((!containers && (loading || unavailable || stopped || missing)) || (!!containers && !filtered.length)) && <tr><td className="empty-state" colSpan={columns.length + 2}>{t(!containers && loading ? 'loadingContainers' : missing ? 'noInstances' : stopped ? 'containersStopped' : unavailable ? 'containersUnavailable' : all.length ? 'noContainerMatches' : 'noContainers')}</td></tr>}
        {groups.map((group) => <Fragment key={group.key}>
          {group.project && <tr className="project-row"><td><div className="project-content">
            <button className="project-toggle" type="button" aria-label={t('expandProject', { name: group.project })} aria-expanded={!collapsed.includes(group.key)} onClick={() => setCollapsed(collapsed.includes(group.key) ? collapsed.filter((key) => key !== group.key) : [...collapsed, group.key])}>{collapsed.includes(group.key) ? '▸' : '▾'}</button>
            <span className={`status-dot${group.containers.some((container) => container.state === 'running') ? ' running' : ''}`} /> <span className="instance-name">{group.project}</span><small>({group.containers.length})</small>
          </div></td>
            {columns.includes('id') && <td>—</td>}
            {columns.includes('image') && <td>—</td>}
            {columns.includes('status') && <td>{group.containers.filter((container) => container.state === 'running').length} / {group.containers.length}</td>}
            {columns.includes('ports') && <td>—</td>}
            {columns.includes('cpu') && <td>{group.containers.some((container) => container.state === 'running' && metrics?.containers[container.id]?.cpu == null)
              ? '—' : `${group.containers.reduce((sum, container) => sum + (container.state === 'running' ? metrics?.containers[container.id]?.cpu ?? 0 : 0), 0).toFixed(2)}%`}</td>}
            {columns.includes('started') && <td>{relativeTime(group.containers.reduce<string | null>((latest, container) => container.startedAt && (!latest || Date.parse(container.startedAt) > Date.parse(latest)) ? container.startedAt : latest, null), locale)}</td>}
            {columns.includes('namespace') && <td>{group.namespace || '—'}</td>}
            <td className="actions-column">{actionButtons(group.containers, group.project, `project:${group.key}`)}</td>
          </tr>}
          {(!group.project || !collapsed.includes(group.key)) && group.containers.map((container) => <tr key={container.id}>
            <td className={`instance-name${group.project ? ' grouped-container' : ''}`}><button type="button" className="text-button container-name-link"
              title={container.name} aria-label={t('containerPropertiesTitle', { name: container.name })} disabled={!bridge || busy}
              onClick={(event) => { propertiesTrigger.current = event.currentTarget; setPropertiesContainer(container); }}>{container.name}</button></td>
            {columns.includes('id') && <td className="font-mono">{container.id.slice(0, 12)}</td>}
            {columns.includes('image') && <td><button className="text-button image-link" type="button"
              title={[container.image ?? t('imageUntagged'), ...container.imageAliases.filter((tag) => tag !== container.image)].join('\n')}
              onClick={() => void showImage(container)}>{container.image ?? t('imageUntagged')}{container.imageAliases.length > 1 ? ` (+${container.imageAliases.length - 1})` : ''}</button></td>}
            {columns.includes('status') && <td title={container.status}><span className="status"><span className={`status-dot${container.state === 'running' ? ' running' : ''}`} />{container.status}</span></td>}
            {columns.includes('ports') && <td title={formatPorts(container.ports)}>{formatPorts(container.ports)}</td>}
            {columns.includes('cpu') && <td>{containerCpu(container, metrics)}</td>}
            {columns.includes('started') && <td title={container.startedAt ?? undefined}>{relativeTime(container.startedAt, locale)}</td>}
            {columns.includes('namespace') && <td>{container.namespace || '—'}</td>}
            <td className="actions-column">{actionButtons([container], container.name, `container:${container.id}`, container)}</td>
          </tr>)}
        </Fragment>)}
      </tbody>
    </table></div>
    <div className="table-footer">{containers ? t('shownContainers', { shown: filtered.length, total: containers.length }) : ''}</div>
    {menu && createPortal(<div ref={menuRef} className="container-action-popup" role="menu" tabIndex={-1} aria-label={menu.anchor.getAttribute('aria-label') ?? undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setMenu(null);
          menu.anchor.focus();
          return;
        }
        if (event.key === 'Tab') {
          setMenu(null);
          menu.anchor.focus();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        if (!items.length) return;
        const index = items.findIndex((item) => item === document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      {(['start', 'stop', 'restart', 'pause', 'unpause'] as const).map((action) => <button key={action} type="button" role="menuitem"
        data-action={action} disabled={busy || !eligibleContainers(menuTargets, action).length} onClick={() => {
          setMenu(null);
          menu.anchor.focus();
          void run(action, menuTargets);
        }}>{t(action)}</button>)}
      {menuContainer && <button type="button" role="menuitem" data-action="shell" disabled={!openShell || menuContainer.state !== 'running'}
        onClick={() => { setMenu(null); openShell?.(menuContainer); }}>{t('terminalOpenShell')}</button>}
      {menuContainer && <button type="button" role="menuitem" data-action="logs" disabled={!bridge}
        onClick={() => { logTrigger.current = menu.anchor; setMenu(null); setLogContainer(menuContainer); }}>{t('containerViewLogs')}</button>}
    </div>, document.body)}
    {pendingDelete && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, () => setPendingDelete(null))}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-description">
        <h2 id="delete-title">{t('deleteContainer')}</h2>
        <p id="delete-description">{t('confirmDeleteContainers', { count: pendingDelete.length })}</p>
        <ul>{pendingDelete.map((container) => <li key={container.id}>{container.name} ({container.id.slice(0, 12)})</li>)}</ul>
        <div className="dialog-actions">
          <button type="button" className="button" autoFocus onClick={() => setPendingDelete(null)}>{t('cancel')}</button>
          <button type="button" className="button button-danger" disabled={busy} onClick={() => {
            const targets = pendingDelete;
            setPendingDelete(null);
            void perform('remove', targets);
          }}>{t('deleteContainer')}</button>
        </div>
      </div>
    </div>}
    {imageDetails && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, closeImage)}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="image-title">
        <h2 id="image-title">{t('imageDetails')}: {imageDetails.name ?? t('imageUntagged')}</h2>
        {imageDetails.image ? <dl className="image-details">
          <dt>{t('imageId')}</dt><dd>{imageDetails.image.id}</dd>
          <dt>{t('imageTags')}</dt><dd>{imageDetails.image.tags.join(', ') || '—'}</dd>
          <dt>{t('imageCreated')}</dt><dd>{imageDetails.image.created || '—'}</dd>
          <dt>{t('imagePlatform')}</dt><dd>{imageDetails.image.os}/{imageDetails.image.architecture}</dd>
          <dt>{t('imageSize')}</dt><dd>{formatBytes(imageDetails.image.size, locale)}</dd>
        </dl> : <p>{t('loadingImage')}</p>}
        <div className="dialog-actions"><button type="button" className="button button-primary" autoFocus onClick={closeImage}>{t('close')}</button></div>
      </div>
    </div>}
    {logContainer && bridge && <ContainerLogs container={logContainer} bridge={bridge} t={t} onClose={() => {
      setLogContainer(null);
      window.requestAnimationFrame(() => logTrigger.current?.focus());
    }} />}
    {propertiesContainer && bridge && <ContainerProperties container={propertiesContainer} bridge={bridge} t={t} busy={busy}
      onRefresh={refresh} onClose={closeProperties} />}
    {createOpen && <CreateContainer t={t} bridge={bridge} busy={busy} socketPath={socketPath} containerdProfile={containerdProfile} create={create} onClose={closeCreate} onCreated={(result) => {
      setCreated(result);
      setNamespace('*');
      setRunningOnly(false);
      setQuery('');
      closeCreate();
    }} />}
  </section>;
}
