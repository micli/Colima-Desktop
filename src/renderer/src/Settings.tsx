// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import { registryMirrorLimit, validRegistryMirror } from '../../registryMirrors';
import type { BuildBuilderSelection, ColimaSettings, ColimaSettingsChanges, DesktopBridge, DesktopTheme, LocalizedMessage, ModelRunner } from '../../types';
import { Icon } from './icons';
import { BridgeError, dialogKeys, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Section = 'general' | 'resources' | 'engine' | 'builders' | 'ai' | 'kubernetes' | 'updates';
type ResourceTab = 'allocation' | 'mounts' | 'network';
type Draft = { cpu: string; memory: string; disk: string; kubernetes: boolean; docker: string; mirrors: string[]; mounts: string; dns: string; modelRunner: ModelRunner | null };

const sections: { id: Section; label: TranslationKey; icon: Parameters<typeof Icon>[0]['name']; keywords?: TranslationKey[] }[] = [
  { id: 'general', label: 'settingsGeneral', icon: 'settings', keywords: ['language', 'settingsTheme', 'settingsStopOnQuit'] },
  { id: 'resources', label: 'settingsResources', icon: 'server', keywords: ['settingsCpu', 'settingsMemory', 'settingsDisk', 'settingsFileSharing', 'settingsNetwork', 'settingsDns'] },
  { id: 'engine', label: 'settingsEngine', icon: 'box', keywords: ['settingsMirrors'] },
  { id: 'builders', label: 'settingsBuilders', icon: 'wrench' },
  { id: 'ai', label: 'settingsAi', icon: 'grid' },
  { id: 'kubernetes', label: 'settingsKubernetes', icon: 'grid' },
  { id: 'updates', label: 'settingsUpdates', icon: 'refresh' }
];

const engineExample = JSON.stringify({
  'log-driver': 'json-file',
  'log-opts': { 'max-size': '20m', 'max-file': '5' }
}, null, 2);

function sectionAvailable(section: Section, settings: ColimaSettings | null): boolean {
  if (section === 'ai') return !!settings?.modelRunner;
  if (settings && (section === 'engine' || section === 'builders')) return settings.runtime === 'docker';
  if (settings && section === 'kubernetes') return settings.runtime === 'docker' || settings.runtime === 'containerd';
  return true;
}

function draftFrom(settings: ColimaSettings): Draft {
  return {
    cpu: String(settings.cpu), memory: String(settings.memory), disk: String(settings.disk),
    kubernetes: settings.kubernetes, docker: settings.docker, mirrors: settings.registryMirrors?.slice() ?? [],
    mounts: settings.mounts, dns: settings.dns.join('\n'),
    modelRunner: settings.modelRunner
  };
}

function changesFrom(settings: ColimaSettings, draft: Draft): ColimaSettingsChanges {
  const original = draftFrom(settings);
  const changes: ColimaSettingsChanges = {};
  if (draft.cpu !== original.cpu) changes.cpu = Number(draft.cpu);
  if (draft.memory !== original.memory) changes.memory = Number(draft.memory);
  if (draft.disk !== original.disk) changes.disk = Number(draft.disk);
  if (draft.kubernetes !== original.kubernetes) changes.kubernetes = draft.kubernetes;
  if (draft.docker !== original.docker) changes.docker = draft.docker;
  if (draft.mirrors.length !== original.mirrors.length || draft.mirrors.some((mirror, index) => mirror !== original.mirrors[index])) {
    changes.registryMirrors = draft.mirrors;
  }
  if (draft.mounts !== original.mounts) changes.mounts = draft.mounts;
  if (draft.dns !== original.dns) changes.dns = draft.dns.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (draft.modelRunner !== original.modelRunner && draft.modelRunner !== null) changes.modelRunner = draft.modelRunner;
  return changes;
}

function MirrorDialog({ t, count, onAdd, onClose }: {
  t: Translate;
  count: number;
  onAdd(value: string): void;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      window.requestAnimationFrame(() => { if (previous?.isConnected) previous.focus(); });
    };
  }, []);

  function submit() {
    const url = value.trim();
    if (!validRegistryMirror(url)) {
      setError('settingsMirrorUrlInvalid');
      return;
    }
    if (count >= registryMirrorLimit) {
      setError('settingsMirrorLimit');
      return;
    }
    onAdd(url);
  }

  return <dialog ref={dialogRef} className="confirm-dialog settings-mirror-dialog" aria-modal="true" aria-labelledby="settings-mirror-dialog-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div onKeyDown={(event) => { if (event.key === 'Tab') dialogKeys(event, onClose); }}>
    <form noValidate onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <h2 id="settings-mirror-dialog-title">{t('settingsMirrorAddTitle')}</h2>
      <label className="create-label">{t('settingsMirrorUrl')}
        <input id="settings-mirror-url" type="url" autoFocus spellCheck={false} value={value}
          placeholder="https://mirror.example" aria-invalid={error === 'settingsMirrorUrlInvalid' || undefined}
          aria-describedby={error ? 'settings-mirror-error' : undefined}
          onChange={(event) => { setValue(event.currentTarget.value); setError(null); }} />
      </label>
      {error && <p id="settings-mirror-error" className="notice notice-error" role="alert">{t(error)}</p>}
      <div className="dialog-actions">
        <button id="settings-mirror-cancel" type="button" className="button" onClick={onClose}>{t('cancel')}</button>
        <button id="settings-mirror-confirm" type="submit" className="button button-primary">{t('settingsMirrorAdd')}</button>
      </div>
    </form>
    </div>
  </dialog>;
}

interface Props {
  t: Translate;
  locale: Locale;
  theme: DesktopTheme;
  bridge: DesktopBridge | undefined;
  busy: boolean;
  preferenceErrors: LocalizedMessage[];
  installNotice: LocalizedMessage | null;
  installError: LocalizedMessage | null;
  installing: boolean;
  onInstall(): Promise<void>;
  onLanguage(value: string): void;
  onTheme(value: DesktopTheme): void;
  onClose(): void;
}

export function Settings({ t, locale, theme, bridge, busy, preferenceErrors, installNotice, installError, installing, onInstall, onLanguage, onTheme, onClose }: Props) {
  const [section, setSection] = useState<Section>('general');
  const [resourceTab, setResourceTab] = useState<ResourceTab>('allocation');
  const [query, setQuery] = useState('');
  const [settings, setSettings] = useState<ColimaSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const [docsError, setDocsError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState(false);
  const [builderSelection, setBuilderSelection] = useState<BuildBuilderSelection | null>(null);
  const [builderError, setBuilderError] = useState<LocalizedMessage | null>(null);
  const [builderLoading, setBuilderLoading] = useState(false);
  const [loginAtStartup, setLoginAtStartup] = useState<boolean | null>(null);
  const [loginLoading, setLoginLoading] = useState(true);
  const [loginError, setLoginError] = useState<LocalizedMessage | null>(null);
  const [stopOnQuit, setStopOnQuit] = useState<boolean | null>(null);
  const [stopLoading, setStopLoading] = useState(true);
  const [stopError, setStopError] = useState<LocalizedMessage | null>(null);
  const [mirrorDialogOpen, setMirrorDialogOpen] = useState(false);
  const [mirrorSelection, setMirrorSelection] = useState<number | null>(null);
  const mounted = useRef(true);
  const workingRef = useRef(false);
  const dirty = !!settings && !!draft && Object.keys(changesFrom(settings, draft)).length > 0;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMirrorSelection(null);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const current = unwrap(await bridge.getColimaSettings());
      if (mounted.current) {
        setSettings(current);
        setDraft(current ? draftFrom(current) : null);
      }
    } catch (reason) {
      if (mounted.current) {
        setSettings(null);
        setDraft(null);
        setError(localizedError(reason));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    mounted.current = true;
    void load();
    if (bridge) {
      void bridge.getLoginAtStartup().then((result) => {
        const value = unwrap(result);
        if (mounted.current) setLoginAtStartup(value);
      }).catch((reason: unknown) => {
        if (mounted.current) setLoginError(localizedError(reason));
      }).finally(() => {
        if (mounted.current) setLoginLoading(false);
      });
      void bridge.getStopOnQuit().then((result) => {
        const value = unwrap(result);
        if (mounted.current) setStopOnQuit(value);
      }).catch((reason: unknown) => {
        if (mounted.current) setStopError(localizedError(reason));
      }).finally(() => {
        if (mounted.current) setStopLoading(false);
      });
    } else {
      setLoginError({ key: 'errorBridge', parameters: {} });
      setLoginLoading(false);
      setStopError({ key: 'errorBridge', parameters: {} });
      setStopLoading(false);
    }
    return () => { mounted.current = false; };
  }, [bridge, load]);

  const loadBuilders = useCallback(async () => {
    setBuilderLoading(true);
    setBuilderError(null);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listBuilders());
      if (mounted.current) setBuilderSelection(result);
    } catch (reason) {
      if (mounted.current) {
        setBuilderSelection(null);
        setBuilderError(localizedError(reason));
      }
    } finally {
      if (mounted.current) setBuilderLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (section === 'builders') void loadBuilders();
  }, [section, loadBuilders]);

  useEffect(() => {
    if (!sectionAvailable(section, settings)) setSection('general');
  }, [section, settings]);

  function close() {
    if (workingRef.current || (dirty && !window.confirm(t('settingsDiscard')))) return;
    onClose();
  }

  function update(patch: Partial<Draft>) {
    setDraft((current) => current ? { ...current, ...patch } : current);
    setNotice(false);
    setError(null);
  }

  async function apply() {
    if (!bridge || !settings || !draft || !dirty || workingRef.current || busy) return;
    workingRef.current = true;
    setWorking(true);
    setError(null);
    try {
      const current = unwrap(await bridge.saveColimaSettings(settings.revision, changesFrom(settings, draft)));
      if (mounted.current) {
        setSettings(current);
        setDraft(draftFrom(current));
        setMirrorSelection(null);
        setNotice(true);
      }
    } catch (reason) {
      if (mounted.current) setError(localizedError(reason));
    } finally {
      workingRef.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  function addMirror(value: string) {
    if (!draft || working) return;
    update({ mirrors: [...draft.mirrors, value] });
    setMirrorSelection(draft.mirrors.length);
    setMirrorDialogOpen(false);
  }

  function removeMirror() {
    if (!draft || mirrorSelection === null) return;
    const mirrors = draft.mirrors.filter((_mirror, index) => index !== mirrorSelection);
    update({ mirrors });
    setMirrorSelection(mirrors.length ? Math.min(mirrorSelection, mirrors.length - 1) : null);
  }

  function moveMirror(offset: -1 | 1) {
    if (!draft || mirrorSelection === null) return;
    const next = mirrorSelection + offset;
    const mirrors = draft.mirrors.slice();
    const current = mirrors[mirrorSelection];
    const adjacent = mirrors[next];
    if (current === undefined || adjacent === undefined) return;
    mirrors[mirrorSelection] = adjacent;
    mirrors[next] = current;
    update({ mirrors });
    setMirrorSelection(next);
  }

  async function selectBuilder(name: string | null) {
    if (!bridge || workingRef.current || busy) return;
    workingRef.current = true;
    setWorking(true);
    setBuilderError(null);
    try {
      unwrap(await bridge.setBuildBuilder(name));
      await loadBuilders();
    } catch (reason) {
      if (mounted.current) setBuilderError(localizedError(reason));
    } finally {
      workingRef.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  async function changeLogin(enabled: boolean) {
    if (!bridge || loginLoading) return;
    setLoginLoading(true);
    setLoginError(null);
    try {
      const actual = unwrap(await bridge.setLoginAtStartup(enabled));
      if (mounted.current) setLoginAtStartup(actual);
    } catch (reason) {
      if (mounted.current) setLoginError(localizedError(reason));
    } finally {
      if (mounted.current) setLoginLoading(false);
    }
  }

  async function changeStopOnQuit(enabled: boolean) {
    if (!bridge || stopLoading) return;
    setStopLoading(true);
    setStopError(null);
    try {
      const actual = unwrap(await bridge.setStopOnQuit(enabled));
      if (mounted.current) setStopOnQuit(actual);
    } catch (reason) {
      if (mounted.current) setStopError(localizedError(reason));
    } finally {
      if (mounted.current) setStopLoading(false);
    }
  }

  async function openEngineDocs() {
    setDocsError(null);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      await bridge.openDockerEngineDocs();
    } catch (reason) {
      if (mounted.current) setDocsError(localizedError(reason));
    }
  }

  const search = query.trim().toLocaleLowerCase();
  const visibleSections = sections.filter((item) => sectionAvailable(item.id, settings) &&
    [item.label, ...(item.keywords ?? [])].some((key) => t(key).toLocaleLowerCase().includes(search)));
  const profileSection = section === 'resources' || section === 'engine' || section === 'kubernetes' || section === 'ai';
  const resourceTabs: { id: ResourceTab; label: TranslationKey }[] = [
    { id: 'allocation', label: 'settingsResourceAdvanced' }, { id: 'mounts', label: 'settingsFileSharing' },
    { id: 'network', label: 'settingsNetwork' }
  ];

  return <section className="settings-page" aria-label={t('settings')}>
    <header className="settings-heading">
      <h1>{t('settings')}</h1>
      <button id="settings-close" type="button" className="button button-icon" aria-label={t('close')} disabled={working} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="settings-body">
      <nav className="settings-navigation" aria-label={t('settings')}>
        <label className="search settings-search"><Icon name="search" /><input type="search" placeholder={t('settingsSearch')} aria-label={t('settingsSearch')} value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
        {visibleSections.map((item) => <button key={item.id} type="button" id={`settings-nav-${item.id}`} className={`nav-item${section === item.id ? ' active' : ''}`} aria-current={section === item.id ? 'page' : undefined} onClick={() => {
          setSection(item.id);
          if (item.id === 'resources' && search) {
            if (t('settingsFileSharing').toLocaleLowerCase().includes(search)) setResourceTab('mounts');
            else if ([t('settingsNetwork'), t('settingsDns')].some((value) => value.toLocaleLowerCase().includes(search))) setResourceTab('network');
            else setResourceTab('allocation');
          }
        }}><Icon name={item.icon} />{t(item.label)}</button>)}
        {!visibleSections.length && <p className="settings-hint">{t('settingsNoMatches')}</p>}
      </nav>
      <div className="settings-content">
        {preferenceErrors.map((item, index) => <div key={index} className="notice notice-error" role="alert">{t(item.key, item.parameters)}</div>)}
        {notice && <div className="notice" role="status">{t('settingsSaved')}</div>}
        {error && <div className="notice notice-error" role="alert">{t(error.key, error.parameters)} <button type="button" className="text-button" onClick={() => {
          if (!dirty || window.confirm(t('settingsDiscard'))) void load();
        }}>{t('settingsReload')}</button></div>}
        <h2 className="settings-title">{t(sections.find((item) => item.id === section)?.label ?? 'settings')}</h2>
        {section === 'general' && <div className="settings-group">
          <p className="settings-hint">{t('settingsGeneralHint')}</p>
          {loginError && <div className="notice notice-error" role="alert">{t(loginError.key, loginError.parameters)}</div>}
          {loginAtStartup !== null && <label className="settings-checkbox"><input type="checkbox" checked={loginAtStartup} disabled={loginLoading} onChange={(event) => void changeLogin(event.currentTarget.checked)} />{t('settingsLogin')}</label>}
          {stopError && <div className="notice notice-error" role="alert">{t(stopError.key, stopError.parameters)}</div>}
          {stopOnQuit !== null && <label className="settings-checkbox"><input id="settings-stop-on-quit" type="checkbox" checked={stopOnQuit} disabled={stopLoading} onChange={(event) => void changeStopOnQuit(event.currentTarget.checked)} />{t('settingsStopOnQuit')}</label>}
          <label className="settings-field"><span>{t('language')}</span>
            <select id="language" aria-label={t('language')} value={locale} onChange={(event) => onLanguage(event.currentTarget.value)}>
              <option value="zh-CN">简体中文</option><option value="zh-TW">繁體中文</option><option value="en-US">English (US)</option>
              <option value="fr-FR">Français</option><option value="es-ES">Español</option>
            </select>
          </label>
          <fieldset className="settings-theme"><legend>{t('settingsTheme')}</legend>
            {(['light', 'dark', 'system'] as const).map((value) => <label key={value}><input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />{t(value === 'light' ? 'settingsThemeLight' : value === 'dark' ? 'settingsThemeDark' : 'settingsThemeSystem')}</label>)}
          </fieldset>
        </div>}
        {section === 'resources' && <div className="image-tabs settings-tabs" role="tablist" aria-label={t('settingsResources')}>
          {resourceTabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={resourceTab === tab.id} className={`image-tab${resourceTab === tab.id ? ' active' : ''}`} onClick={() => setResourceTab(tab.id)}>{t(tab.label)}</button>)}
        </div>}
        {profileSection && <p className="settings-hint">{t('settingsProfileHint')}</p>}
        {profileSection && loading && <p className="settings-hint" role="status">{t('settingsLoading')}</p>}
        {profileSection && !loading && !error && !settings && <p className="settings-hint">{t('settingsNoProfile')}</p>}
        {settings && draft && section === 'resources' && resourceTab === 'allocation' && <div className="settings-group settings-numbers">
          <label className="settings-field"><span>{t('settingsCpu')}</span><input type="number" min="1" max={Math.max(settings.hostCpus, settings.cpu)} step="1" value={draft.cpu} onChange={(event) => update({ cpu: event.currentTarget.value })} /></label>
          <label className="settings-field"><span>{t('settingsMemory')}</span><input type="number" min="1" max={Math.max(settings.hostMemory, settings.memory)} step="0.5" value={draft.memory} onChange={(event) => update({ memory: event.currentTarget.value })} /></label>
          <label className="settings-field"><span>{t('settingsDisk')}</span><input type="number" min={settings.disk} step="1" value={draft.disk} onChange={(event) => update({ disk: event.currentTarget.value })} /><small>{t('settingsDiskHint')}</small></label>
        </div>}
        {settings && draft && section === 'resources' && resourceTab === 'mounts' && <label className="settings-field settings-editor"><span>{t('settingsFileSharing')}</span><small>{t('settingsMountsHint')}</small><textarea spellCheck={false} value={draft.mounts} onChange={(event) => update({ mounts: event.currentTarget.value })} /></label>}
        {settings && draft && section === 'resources' && resourceTab === 'network' && <label className="settings-field settings-editor"><span>{t('settingsDns')}</span><small>{t('settingsDnsHint')}</small><textarea value={draft.dns} onChange={(event) => update({ dns: event.currentTarget.value })} /></label>}
        {section === 'engine' && <>
          <p className="settings-hint">{t('settingsEngineIntro')}</p>
          <button id="engine-docs" className="text-button guide-button settings-engine-docs" type="button" onClick={() => void openEngineDocs()}>{t('settingsEngineDocs')}<Icon name="external" /></button>
          {docsError && <div className="notice notice-error" role="alert">{t(docsError.key, docsError.parameters)}</div>}
          {settings && draft && settings.runtime === 'docker' && <label className="settings-field settings-editor"><span>{t('settingsEngine')}</span><small>{t('settingsEngineHint')}</small><textarea spellCheck={false} value={draft.docker} onChange={(event) => update({ docker: event.currentTarget.value })} /></label>}
          <section className="settings-engine-example" aria-labelledby="engine-example-title">
            <h3 id="engine-example-title">{t('settingsEngineExampleTitle')}</h3>
            <p>{t('settingsEngineExampleIntro')}</p>
            <pre><code>{engineExample}</code></pre>
            <p>{t('settingsEngineExampleDetail')}</p>
          </section>
          {settings && draft && settings.runtime === 'docker' && (settings.registryMirrors === null
            ? <p className="notice notice-error" role="alert">{t('settingsMirrorsInvalid')}</p>
            : <section className="settings-mirrors" aria-labelledby="settings-mirrors-title">
              <h3 id="settings-mirrors-title">{t('settingsMirrors')}</h3>
              <p className="settings-hint">{t('settingsMirrorsHint')}</p>
              <div className="settings-mirrors-layout">
                <div className="settings-mirrors-main">
                  <div className="settings-mirrors-list" role="radiogroup" aria-labelledby="settings-mirrors-title">
                    {draft.mirrors.length ? draft.mirrors.map((mirror, index) =>
                      <label key={index} className={`settings-mirror-option${mirrorSelection === index ? ' selected' : ''}`}>
                        <input type="radio" name="registry-mirror" checked={mirrorSelection === index} disabled={working} onChange={() => setMirrorSelection(index)} />
                        <span title={mirror}>{mirror}</span>
                      </label>) : <p className="settings-hint">{t('settingsMirrorsEmpty')}</p>}
                  </div>
                </div>
                <div className="settings-mirrors-actions">
                  <button id="settings-mirror-add" type="button" className="button" disabled={working} aria-haspopup="dialog" onClick={() => setMirrorDialogOpen(true)}><Icon name="plus" />{t('settingsMirrorAdd')}</button>
                  <button id="settings-mirror-remove" type="button" className="button" disabled={working || mirrorSelection === null} onClick={removeMirror}><Icon name="trash" />{t('settingsMirrorRemove')}</button>
                  <button id="settings-mirror-up" type="button" className="button" disabled={working || mirrorSelection === null || mirrorSelection === 0} onClick={() => moveMirror(-1)}><Icon name="sortAscending" />{t('settingsMirrorUp')}</button>
                  <button id="settings-mirror-down" type="button" className="button" disabled={working || mirrorSelection === null || mirrorSelection >= draft.mirrors.length - 1} onClick={() => moveMirror(1)}><Icon name="sortDescending" />{t('settingsMirrorDown')}</button>
                </div>
              </div>
            </section>)}
        </>}
        {settings && draft && section === 'kubernetes' && (settings.runtime === 'docker' || settings.runtime === 'containerd') &&
          <div className="settings-group"><label className="settings-checkbox"><input type="checkbox" checked={draft.kubernetes} onChange={(event) => update({ kubernetes: event.currentTarget.checked })} />{t('settingsKubernetes')}</label><p className="settings-hint">{t('settingsKubernetesHint')}</p></div>}
        {settings && draft?.modelRunner && section === 'ai' &&
          <label className="settings-field"><span>{t('settingsModelRunner')}</span><small>{t('settingsModelHint')}</small><select value={draft.modelRunner} onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === 'docker' || value === 'ramalama') update({ modelRunner: value });
          }}><option value="docker">Docker Model Runner</option><option value="ramalama">Ramalama</option></select></label>}
        {section === 'builders' && <div className="settings-group">
          <p className="settings-hint">{t('settingsBuilderHint')}</p>
          {builderError && <div className="notice notice-error" role="alert">{t(builderError.key, builderError.parameters)} <button type="button" className="text-button" onClick={() => void loadBuilders()}>{t('settingsReload')}</button></div>}
          {builderLoading && <p className="settings-hint" role="status">{t('settingsLoading')}</p>}
          {builderSelection && <>
            {!builderSelection.builders.length && <p className="settings-hint">{t('settingsNoBuilders')}</p>}
            {builderSelection.preferredBuilder && builderSelection.preferredBuilder !== builderSelection.selectedBuilder &&
              <div className="notice" role="status">{t('buildBuilderPreferenceUnavailable', { name: builderSelection.preferredBuilder })}</div>}
            <div className="build-builder-list">
              <div className="build-builder-option">
                <strong>{t('settingsAutomaticBuilder')}</strong>
                {builderSelection.preferredBuilder === null
                  ? <span className="build-current-builder">{t('settingsCurrentBuilder')}</span>
                  : <button type="button" className="button" disabled={working || busy || builderLoading}
                    onClick={() => void selectBuilder(null)}>{t('settingsUseBuilder')}</button>}
              </div>
              {builderSelection.builders.map((builder) => <div key={builder.name} className="build-builder-option">
                <div><strong>{builder.name}</strong><small>{t('builderDriver', { driver: builder.driver })}</small></div>
                {builder.selected
                  ? <span className="build-current-builder">{t('settingsCurrentBuilder')}</span>
                  : <button type="button" className="button" disabled={working || busy || builderLoading}
                    onClick={() => void selectBuilder(builder.name)}>{t('settingsUseBuilder')}</button>}
              </div>)}
            </div>
          </>}
        </div>}
        {section === 'updates' && <div className="settings-group">
          <p className="settings-hint">{t('settingsUpdateHint')}</p>
          <div><button type="button" className="button button-primary" disabled={busy} aria-busy={installing} onClick={() => void onInstall()}><Icon name="download" />{t(installing ? 'installingShort' : 'installLatestColima')}</button></div>
          {installNotice && <div className="notice" role="status">{t(installNotice.key, installNotice.parameters)}</div>}
          {installError && <div className="notice notice-error" role="alert">{t(installError.key, installError.parameters)}</div>}
        </div>}
      </div>
    </div>
    <footer className="settings-footer">
      {dirty && <span>{t('settingsUnsaved')}</span>}
      <button type="button" className="button" disabled={working} onClick={close}>{t('close')}</button>
      {section !== 'general' && <button id="settings-apply" type="button" className="button button-primary" disabled={!dirty || working || busy || loading} onClick={() => void apply()}>{t(working ? 'settingsApplying' : 'settingsApply')}</button>}
    </footer>
    {mirrorDialogOpen && draft && <MirrorDialog t={t} count={draft.mirrors.length} onAdd={addMirror} onClose={() => setMirrorDialogOpen(false)} />}
  </section>;
}
