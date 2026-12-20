import { translate } from '../i18n';
import type { Locale, TranslationKey, TranslationParameters } from '../i18n';
import type { ColimaInstance } from '../types';
import { Icon, IconDefinitions } from './icons';
import { useDesktop } from './useDesktop';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

const futureNavigation = [
  { key: 'containers', icon: 'box' },
  { key: 'images', icon: 'layers' },
  { key: 'volumes', icon: 'disk' }
] as const;

function bytes(value: unknown, locale: Locale): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  if (value === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.max(0, Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1));
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value / 1024 ** unit)} ${units[unit]}`;
}

function cpuTotal(instances: ColimaInstance[] | null): string {
  if (!instances) return '—';
  let total = 0;
  for (const instance of instances) {
    if (typeof instance.cpus !== 'number' || !Number.isFinite(instance.cpus)) return '—';
    total += instance.cpus;
  }
  return String(total);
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

export function App() {
  const desktop = useDesktop(window.desktop);
  const { locale, snapshot, loadError, errors, notice, busy, search } = desktop;
  const t: Translate = (key, parameters) => translate(locale, key, parameters);
  const instances = snapshot?.instances ?? null;
  const running = instances?.filter((item) => item.status === 'Running').length ?? null;
  const defaultInstance = instances?.find((item) => item.name === 'default');
  const canStartDefault = instances !== null && (!defaultInstance || defaultInstance.status === 'Stopped');
  const query = search.trim().toLocaleLowerCase();
  const filtered = instances?.filter((item) => item.name.toLocaleLowerCase().includes(query)) ?? [];

  return (
    <>
      <IconDefinitions />
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><span /><span /><span /></span>
          <span>colima<span className="brand-light"> desktop</span></span>
          <span className="preview-badge">{t('preview')}</span>
        </div>
        <div className="topbar-right">
          <span className="topbar-label">{t('slogan')}</span>
          <label className="language-picker"><span>{t('language')}</span>
            <select id="language" aria-label={t('language')} value={locale} onChange={(event) => desktop.changeLanguage(event.currentTarget.value)}>
              <option value="zh-CN">简体中文</option>
              <option value="zh-TW">繁體中文</option>
              <option value="en-US">English (US)</option>
            </select>
          </label>
          <span className="avatar" aria-label="Colima Desktop">C</span>
        </div>
      </header>

      <div className="app-layout">
        <aside className="sidebar">
          <div className="sidebar-section">{t('workspace')}</div>
          <nav aria-label={t('navigation')}>
            <button className="nav-item active" type="button" aria-current="page"><Icon name="grid" /><span>{t('instances')}</span></button>
            {futureNavigation.map((item) => (
              <button className="nav-item" type="button" disabled key={item.key}>
                <Icon name={item.icon} /><span>{t(item.key)}</span><small>{t('comingSoon')}</small>
              </button>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-card">
              <div className="sidebar-card-icon"><Icon name="server" /></div>
              <strong>{t('poweredBy')}</strong>
              <p>{t('sidebarDescription')}</p>
              <button className="text-button guide-button" type="button" onClick={() => void desktop.openInstallGuide()}><span>{t('installGuide')}</span><Icon name="arrow" /></button>
            </div>
            <div className="sidebar-version">COLIMA DESKTOP <span>0.1.0</span></div>
          </div>
        </aside>

        <main className="main-content">
          <div className="content-wrap">
            <section className="page-heading">
              <div>
                <div className="eyebrow"><span>{t('workspace')}</span><span className="separator">/</span><span>{t('instances')}</span></div>
                <h1>{t('instances')}</h1>
                <p>{t('pageDescription')}</p>
              </div>
              <button id="start-default" className="button button-primary" type="button" disabled={!canStartDefault || busy} onClick={() => void desktop.perform('start', 'default')}>
                <Icon name="play" /><span>{t(busy ? 'operationInProgress' : 'startDefault')}</span>
              </button>
            </section>

            <div id="notice" className="notice" role="status" hidden={!notice}>{notice ? t(notice.key, notice.parameters) : ''}</div>
            <div id="error" className="notice notice-error" role="alert" hidden={errors.length === 0}>
              <span id="error-text">{errors.map((error) => t(error.key, error.parameters)).join(' ')}</span>
              <button className="text-button guide-button" type="button" onClick={() => void desktop.openInstallGuide()}><span>{t('viewInstallGuide')}</span><Icon name="external" /></button>
            </div>

            <section className="overview" aria-label={t('overview')}>
              <div className="metric"><div className="metric-icon blue"><Icon name="server" /></div><div><span>{t('totalInstances')}</span><strong id="total-count">{instances?.length ?? '—'}</strong><small>{t('colimaInstances')}</small></div></div>
              <div className="metric"><div className="metric-icon green"><Icon name="play" /></div><div><span>{t('running')}</span><strong id="running-count">{running ?? '—'}</strong><small>{t('activeEnvironments')}</small></div></div>
              <div className="metric"><div className="metric-icon violet"><Icon name="grid" /></div><div><span>{t('cpuConfiguration')}</span><strong id="cpu-count">{cpuTotal(instances)}</strong><small>{t('allocatedCpus')}</small></div></div>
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
                  <thead><tr><th>{t('name')}</th><th>{t('status')}</th><th>{t('architecture')}</th><th>CPU</th><th>{t('memory')}</th><th>{t('disk')}</th><th>{t('runtime')}</th><th>{t('actions')}</th></tr></thead>
                  <tbody id="instance-rows">
                    {!instances && <tr><td className="empty-state" colSpan={8}>{t(loadError ? 'loadFailed' : 'loadingStatus')}</td></tr>}
                    {instances && filtered.length === 0 && <tr><td className="empty-state" colSpan={8}>{t(query ? 'noMatches' : 'noInstances')}</td></tr>}
                    {filtered.map((instance) => {
                      const action = instance.status === 'Running' ? 'stop' : instance.status === 'Stopped' ? 'start' : null;
                      return (
                        <tr key={instance.name}>
                          <td className="instance-name">{instance.name}</td>
                          <td><span className="status"><span className={`status-dot${instance.status === 'Running' ? ' running' : ''}`} />{statusText(instance.status, t)}</span></td>
                          <td>{typeof instance.arch === 'string' && instance.arch || '—'}</td>
                          <td>{typeof instance.cpus === 'number' && Number.isFinite(instance.cpus) ? String(instance.cpus) : '—'}</td>
                          <td>{bytes(instance.memory, locale)}</td>
                          <td>{bytes(instance.disk, locale)}</td>
                          <td>{typeof instance.runtime === 'string' && instance.runtime || '—'}</td>
                          <td>{action ? (
                            <button className="row-action" type="button" aria-label={t('actionLabel', { action: t(action), name: instance.name })} disabled={busy} onClick={() => void desktop.perform(action, instance.name)}>{t(action)}</button>
                          ) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="table-footer" id="table-count">
                {instances ? t('shownCount', { shown: filtered.length, total: instances.length }) : t(loadError ? 'instancesUnavailable' : 'loadingInstances')}
              </div>
            </section>

            <section className="getting-started">
              <div className="section-heading"><div><h2>{t('gettingStarted')}</h2><p>{t('gettingStartedDescription')}</p></div></div>
              <div className="guide-grid">
                <div className="guide-card"><div className="guide-icon"><Icon name="server" /></div><div><strong>{t('installColima')}</strong><p>{t('installColimaDescription')}</p><button className="text-button guide-button" type="button" onClick={() => void desktop.openInstallGuide()}><span>{t('viewInstallGuide')}</span><Icon name="arrow" /></button></div></div>
                <div className="guide-card"><div className="guide-icon teal"><Icon name="box" /></div><div><strong>{t('ready')}</strong><p>{t('readyDescription')}</p><span className="guide-hint">{t('supportedRuntimes')}</span></div></div>
              </div>
            </section>
          </div>
        </main>
      </div>

      <footer className="statusbar">
        <div><span id="status-dot" className={`status-dot${loadError ? ' error' : running ? ' running' : ''}`} /><span id="footer-status">{loadError ? t('statusUnavailable') : instances ? t('runningCount', { count: running ?? 0 }) : t('connecting')}</span></div>
        <div id="footer-version">{snapshot?.version || `Colima Desktop · ${t('preview')}`}</div>
      </footer>
    </>
  );
}
