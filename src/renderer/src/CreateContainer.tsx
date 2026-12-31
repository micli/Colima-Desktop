// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import { containerCreateCommand, ContainerCreationError, validateContainerCreate, validateContainerEnvironment } from '../../containerCreation';
import { validateContainerConfiguration } from '../../containerConfiguration';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, ContainerConfiguration, ContainerCreateRequest, ContainerCreateResult, ContainerCreateStage, DesktopBridge, ImageSummary, LocalizedMessage } from '../../types';
import { BridgeError, dialogKeys, localizedError, tabListKeys, unwrap } from './uiUtils';
import { ContainerEntryEditor } from './ContainerEntryEditor';
import type { ContainerEntry, EnvironmentRow, PortRow } from './ContainerEntryEditor';
import { Icon } from './icons';
import { HubImageSelector, useHubImageSelection } from './HubImageSelector';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Mount = { key: number; type: 'volume' | 'bind'; source: string; target: string; readOnly: boolean };
type CreateTab = 'image' | 'network' | 'mounts' | 'environment' | 'advanced' | 'preview';

const createTabs: { id: CreateTab; label: TranslationKey }[] = [
  { id: 'image', label: 'containerImage' },
  { id: 'network', label: 'createNetworkTab' },
  { id: 'mounts', label: 'mountSettings' },
  { id: 'environment', label: 'environmentVariables' },
  { id: 'advanced', label: 'createAdvancedTab' },
  { id: 'preview', label: 'createCommandTab' }
];

interface CommonProps {
  t: Translate;
  bridge: DesktopBridge | undefined;
  busy: boolean;
  socketPath: string | null;
  containerdProfile?: string;
  selectedImage?: ImageSummary;
  onClose(): void;
}

type Props = CommonProps & ({
  editing: {
    initial: ContainerConfiguration;
    apply(configuration: ContainerConfiguration): Promise<ColimaResult<void>>;
    onApplied(): void;
  };
  create?: never;
  onCreated?: never;
} | {
  editing?: undefined;
  create(options: ContainerCreateRequest, progress: (stage: ContainerCreateStage) => void): Promise<ColimaResult<ContainerCreateResult>>;
  onCreated(result: ContainerCreateResult): void;
});

function messageFromError(error: unknown): LocalizedMessage {
  return error instanceof ContainerCreationError ? { key: error.key, parameters: {} } : localizedError(error);
}

function portBinding(port: PortRow): ContainerCreateRequest['ports'][number] {
  return {
    hostIp: port.hostIp.trim(),
    hostPort: port.hostPort === '' ? null : Number(port.hostPort),
    containerPort: Number(port.containerPort),
    protocol: port.protocol
  };
}

export function CreateContainer({ t, bridge, busy, socketPath, containerdProfile, selectedImage, editing, create, onClose, onCreated }: Props) {
  const initial = editing?.initial;
  const [activeTab, setActiveTab] = useState<CreateTab>('image');
  const [source, setSource] = useState<'local' | 'hub'>('local');
  const hub = useHubImageSelection(bridge);
  const [images, setImages] = useState<ImageSummary[] | null>(null);
  const [imageIndex, setImageIndex] = useState('');
  const [imageError, setImageError] = useState<LocalizedMessage | null>(null);
  const [loadingImages, setLoadingImages] = useState(false);
  const [name, setName] = useState(initial?.name ?? '');
  const [start, setStart] = useState(initial?.start ?? true);
  const [ports, setPorts] = useState<PortRow[]>(() => initial?.ports.map((port, key) => ({
    ...port, key, hostPort: port.hostPort === null ? '' : String(port.hostPort), containerPort: String(port.containerPort)
  })) ?? []);
  const [mounts, setMounts] = useState<Mount[]>(() => initial?.mounts.map((mount, key) => ({ ...mount, key })) ?? []);
  const [environment, setEnvironment] = useState<EnvironmentRow[]>(() => initial?.environment.map((value, key) => {
    const separator = value.indexOf('=');
    return { key, name: value.slice(0, separator), value: value.slice(separator + 1) };
  }) ?? []);
  const [entry, setEntry] = useState<ContainerEntry | null>(null);
  const [entryError, setEntryError] = useState<LocalizedMessage | null>(null);
  const [entrySaving, setEntrySaving] = useState(false);
  const [command, setCommand] = useState(initial ? JSON.stringify(initial.command, null, 2) : '');
  const [entrypoint, setEntrypoint] = useState(JSON.stringify(initial?.entrypoint ?? [], null, 2));
  const [networkMode, setNetworkMode] = useState(initial?.networkMode ?? 'bridge');
  const [publishAllPorts, setPublishAllPorts] = useState(initial?.publishAllPorts ?? false);
  const [workingDirectory, setWorkingDirectory] = useState(initial?.workingDirectory ?? '');
  const [working, setWorking] = useState(false);
  const [stage, setStage] = useState<ContainerCreateStage | null>(null);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const [copyError, setCopyError] = useState<LocalizedMessage | null>(null);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const alive = useRef(true);
  const nextKey = useRef(Math.max(ports.length, mounts.length, environment.length));
  const workingRef = useRef(false);
  const entrySavingRef = useRef(false);
  const entryTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    alive.current = true;
    if (!selectedImage && !initial) void loadImages();
    return () => { alive.current = false; };
  }, [bridge, selectedImage, initial]);

  async function loadImages() {
    setLoadingImages(true);
    setImageError(null);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const current = unwrap(await bridge.listImages());
      if (alive.current) {
        setImages(current);
        setImageIndex('');
      }
    } catch (reason) {
      if (alive.current) {
        setImages(null);
        setImageError(localizedError(reason));
      }
    } finally {
      if (alive.current) setLoadingImages(false);
    }
  }

  function openEntry(next: ContainerEntry, trigger: HTMLElement) {
    entryTrigger.current = trigger;
    setEntryError(null);
    setEntry(next);
  }

  function closeEntry() {
    setEntry(null);
    setEntryError(null);
    window.requestAnimationFrame(() => entryTrigger.current?.focus());
  }

  async function saveEntry(next: ContainerEntry) {
    if (entrySavingRef.current) return;
    entrySavingRef.current = true;
    setEntrySaving(true);
    setEntryError(null);
    try {
      if (next.kind === 'port') {
        if (next.editing && !ports.some((port) => port.key === next.row.key)) throw new Error('Port mapping no longer exists');
        const updated = next.editing ? ports.map((port) => port.key === next.row.key ? next.row : port) : [...ports, next.row];
        if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
        unwrap(await bridge.validateContainerPorts(updated.map(portBinding)));
        const binding = portBinding(next.row);
        if (alive.current) setPorts(updated.map((port) => port.key === next.row.key ? {
          ...port, hostIp: binding.hostIp, hostPort: binding.hostPort === null ? '' : String(binding.hostPort),
          containerPort: String(binding.containerPort)
        } : port));
      } else {
        if (next.editing && !environment.some((item) => item.key === next.row.key)) throw new Error('Environment variable no longer exists');
        const updated = next.editing ? environment.map((item) => item.key === next.row.key ? next.row : item) : [...environment, next.row];
        validateContainerEnvironment(updated.map((item) => `${item.name}=${item.value}`));
        if (alive.current) setEnvironment(updated);
      }
      if (alive.current) closeEntry();
    } catch (reason) {
      if (alive.current) setEntryError(messageFromError(reason));
    } finally {
      entrySavingRef.current = false;
      if (alive.current) setEntrySaving(false);
    }
  }

  function createRequest(): ContainerCreateRequest {
    if (source === 'hub' && !hub.image) throw new ContainerCreationError('invalidCreateImage');
    const selectedLocal = selectedImage ?? (imageIndex === '' ? undefined : images?.[Number(imageIndex)]);
    const image = initial ? { source: 'local' as const, id: initial.imageId } : source === 'local' && selectedLocal
      ? { source: 'local' as const, id: selectedLocal.id }
      : source === 'hub' && hub.image
        ? { source: 'hub' as const, ...hub.image }
        : null;
    return validateContainerCreate({
      image, name: name.trim(), start,
      ports: ports.map(portBinding),
      environment: environment.map((item) => `${item.name}=${item.value}`),
      mounts: mounts.map(({ type, source: mountSource, target, readOnly }) => ({
        type, source: mountSource.trim(), target: target.trim(), readOnly
      })),
      command: initial ? jsonArguments(command) : command.split(/\r?\n/).filter((line) => line.length > 0)
    });
  }

  function jsonArguments(text: string): string[] {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new ContainerCreationError('invalidContainerCommand'); }
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) throw new ContainerCreationError('invalidContainerCommand');
    return parsed;
  }

  function configurationRequest(): ContainerConfiguration {
    const entrypointArgs = jsonArguments(entrypoint);
    return validateContainerConfiguration({
      ...initial, ...createRequest(), image: initial?.image, entrypoint: entrypointArgs, networkMode, publishAllPorts, workingDirectory
    });
  }

  let preview = '';
  let previewError: ContainerCreationError | null = null;
  try {
    if (socketPath || containerdProfile) preview = containerCreateCommand(createRequest(), socketPath ?? undefined, containerdProfile);
  } catch (reason) {
    if (!(reason instanceof ContainerCreationError)) throw reason;
    previewError = reason;
  }

  async function chooseMountPath(key: number) {
    if (!bridge) return;
    setError(null);
    try {
      const selected = unwrap(await bridge.chooseDirectory());
      if (!alive.current || !selected) return;
      setMounts((current) => current.map((item) => item.key === key ? { ...item, type: 'bind', source: selected } : item));
    } catch (reason) {
      if (alive.current) setError(messageFromError(reason));
    }
  }

  async function copyCommand() {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(preview);
      if (alive.current) setCopiedCommand(preview);
    } catch (reason) {
      if (alive.current) setCopyError(localizedError(reason));
    }
  }

  async function submit() {
    if (workingRef.current || busy) return;
    setError(null);
    try {
      workingRef.current = true;
      setWorking(true);
      setStage(source === 'hub' ? 'pulling' : 'creating');
      if (editing) {
        unwrap(await editing.apply(configurationRequest()));
        if (alive.current) editing.onApplied();
      } else if (create && onCreated) {
        const result = unwrap(await create(createRequest(), (next) => { if (alive.current) setStage(next); }));
        if (alive.current) onCreated(result);
      } else {
        throw new BridgeError({ key: 'errorBridge', parameters: {} });
      }
    } catch (reason) {
      if (alive.current) {
        setError(messageFromError(reason));
        if (reason instanceof ContainerCreationError) {
          if (reason.key === 'invalidContainerMount') setActiveTab('mounts');
          else if (reason.key === 'invalidContainerPort') setActiveTab('network');
          else if (reason.key === 'invalidContainerEnv') setActiveTab('environment');
          else if (reason.key === 'invalidContainerCommand') setActiveTab('advanced');
          else setActiveTab('image');
        }
      }
    } finally {
      workingRef.current = false;
      if (alive.current) {
        setWorking(false);
        setStage(null);
      }
    }
  }

  const disabled = busy || working;
  const close = () => { if (!workingRef.current) onClose(); };
  const stageKey = stage === 'pulling' ? 'pullingImage' : stage === 'starting' ? 'startingContainer' : 'creatingContainer';
  const selectTab = (tab: CreateTab) => {
    setActiveTab(tab);
    setError(null);
    setCopyError(null);
  };
  const visibleTabs = createTabs.filter((tab) => !editing || tab.id !== 'preview');

  return <>
  <div className="dialog-backdrop" inert={entry !== null} onKeyDown={(event) => dialogKeys(event, close)}>
    <div className="confirm-dialog create-container-dialog" role="dialog" aria-modal="true" aria-labelledby="create-container-title">
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <h2 id="create-container-title">{editing ? t('editContainerConfiguration') : selectedImage
          ? `${t('runImageTitle')}: ${selectedImage.reference ?? selectedImage.id.slice(0, 19)}` : t('createContainer')}</h2>
        <p>{t(editing ? 'containerConfigurationDescription' : selectedImage ? 'runImageDescription' : 'createContainerDescription')}</p>
        <div className="image-tabs create-tabs" role="tablist" aria-label={t('createContainer')} onKeyDown={tabListKeys}>
          {visibleTabs.map((tab) => <button key={tab.id} id={`create-tab-${tab.id}`} type="button" role="tab"
            className={`image-tab${activeTab === tab.id ? ' active' : ''}`} aria-selected={activeTab === tab.id}
            aria-controls={`create-panel-${tab.id}`} tabIndex={activeTab === tab.id ? 0 : -1} disabled={disabled}
            autoFocus={tab.id === 'image'} onClick={() => selectTab(tab.id)}>{t(tab.label)}</button>)}
        </div>
        <div className="create-tab-panel" id={`create-panel-${activeTab}`} role="tabpanel" aria-labelledby={`create-tab-${activeTab}`}>
        {activeTab === 'image' && <>
        <fieldset className="create-section" disabled={disabled}>
          <legend>{t('chooseImage')}</legend>
          {!selectedImage && !editing && <div className="create-source">
            <label><input type="radio" name="image-source" checked={source === 'local'} onChange={() => setSource('local')} />{t('sourceLocal')}</label>
            <label><input type="radio" name="image-source" checked={source === 'hub'} onChange={() => setSource('hub')} />{t('sourceHub')}</label>
          </div>}
          {initial || selectedImage ? <label className="create-label">{t('containerImage')}
            <input id="create-local-image" readOnly value={initial?.image || initial?.imageId || selectedImage?.reference || selectedImage?.id} />
          </label> : source === 'local' ? <>
            <label className="create-label">{t('chooseImage')}
              <select id="create-local-image" value={imageIndex} disabled={loadingImages || !images?.length} onChange={(event) => setImageIndex(event.currentTarget.value)}>
                <option value="">{t(loadingImages ? 'loadingImages' : images?.length ? 'chooseImage' : 'noImages')}</option>
                {images?.map((image, index) => <option key={`${image.id}\0${image.reference ?? ''}`} value={String(index)}>{image.reference ?? image.id.slice(0, 19)}</option>)}
              </select>
            </label>
            {imageError && <div className="create-error" role="alert">{t(imageError.key, imageError.parameters)}
              <button type="button" className="text-button" onClick={() => void loadImages()}>{t('refreshImages')}</button></div>}
          </> : <HubImageSelector t={t} selection={hub} />}
          <label className="create-label">{t('containerNameOptional')}<input id="create-container-name" value={name} maxLength={128}
            pattern={'[a-zA-Z0-9][a-zA-Z0-9_.\\-]*'} onChange={(event) => setName(event.currentTarget.value)} /></label>
          <label className="create-checkbox"><input id="create-start" type="checkbox" checked={start} onChange={(event) => setStart(event.currentTarget.checked)} />{t('startAfterCreate')}</label>
        </fieldset>
        {!editing && <p className="create-warning">{t('hubWarning')}</p>}
        </>}
        {activeTab === 'network' && <fieldset className="create-section" disabled={disabled}>
          <legend>{t('createNetworkTab')}</legend>
          {editing && <>
            <label className="create-label">{t('containerPropertiesNetworkMode')}<input id="create-network-mode" required
              value={networkMode} onChange={(event) => setNetworkMode(event.currentTarget.value)} /></label>
            <label className="create-checkbox"><input id="create-publish-all" type="checkbox" checked={publishAllPorts}
              onChange={(event) => setPublishAllPorts(event.currentTarget.checked)} />{t('containerPropertiesPublishAll')}</label>
          </>}
          <div className="create-subheading"><strong>{t('portMappings')}</strong><button id="add-container-port" type="button" className="text-button"
            onClick={(event) => openEntry({ kind: 'port', editing: false, row: { key: nextKey.current++, hostIp: '127.0.0.1', hostPort: '', containerPort: '', protocol: 'tcp' } }, event.currentTarget)}>{t('addPort')}</button></div>
          <small>{t('hostPortHint')}</small>
          <div className="create-entry-table"><table>
            <thead><tr><th>{t('hostAddress')}</th><th>{t('hostPort')}</th><th>{t('containerPort')}</th><th>{t('protocol')}</th><th className="actions-header">{t('actions')}</th></tr></thead>
            <tbody id="create-port-rows">
              {!ports.length && <tr><td className="empty-state" colSpan={5}>{t('noPortMappings')}</td></tr>}
              {ports.map((port, index) => <tr key={port.key}>
                <td title={port.hostIp}>{port.hostIp}</td><td>{port.hostPort || t('automaticPort')}</td><td>{port.containerPort}</td><td>{port.protocol.toUpperCase()}</td>
                <td><div className="container-actions">
                  <button type="button" className="row-action container-action-icon" aria-label={t('editPort', { number: index + 1 })} title={t('editPort', { number: index + 1 })}
                    onClick={(event) => openEntry({ kind: 'port', editing: true, row: port }, event.currentTarget)}><Icon name="edit" /></button>
                  <button type="button" className="row-action danger container-action-icon" aria-label={t('removePort', { number: index + 1 })} title={t('removePort', { number: index + 1 })}
                    onClick={() => setPorts(ports.filter((item) => item.key !== port.key))}><Icon name="trash" /></button>
                </div></td>
              </tr>)}
            </tbody>
          </table></div>
        </fieldset>}
        {activeTab === 'environment' && <fieldset className="create-section" disabled={disabled}>
          <legend>{t('environmentVariables')}</legend>
          <div className="create-subheading"><strong>{t('environmentVariables')}</strong><button id="add-container-environment" type="button" className="text-button"
            onClick={(event) => openEntry({ kind: 'environment', editing: false, row: { key: nextKey.current++, name: '', value: '' } }, event.currentTarget)}>{t('addEnvironment')}</button></div>
          <small>{t('environmentHint')}</small>
          <div className="create-entry-table"><table>
            <thead><tr><th>{t('environmentName')}</th><th>{t('environmentValue')}</th><th className="actions-header">{t('actions')}</th></tr></thead>
            <tbody id="create-environment-rows">
              {!environment.length && <tr><td className="empty-state" colSpan={3}>{t('noEnvironment')}</td></tr>}
              {environment.map((item) => <tr key={item.key}>
                <td title={item.name}>{item.name}</td><td>{item.value || t('emptyEnvironmentValue')}</td>
                <td><div className="container-actions">
                  <button type="button" className="row-action container-action-icon" aria-label={t('editEnvironment', { name: item.name })} title={t('editEnvironment', { name: item.name })}
                    onClick={(event) => openEntry({ kind: 'environment', editing: true, row: item }, event.currentTarget)}><Icon name="edit" /></button>
                  <button type="button" className="row-action danger container-action-icon" aria-label={t('removeEnvironment', { name: item.name })} title={t('removeEnvironment', { name: item.name })}
                    onClick={() => setEnvironment(environment.filter((row) => row.key !== item.key))}><Icon name="trash" /></button>
                </div></td>
              </tr>)}
            </tbody>
          </table></div>
        </fieldset>}
        {activeTab === 'mounts' && <fieldset className="create-section" disabled={disabled}>
          <legend>{t('mountSettings')}</legend>
          <div className="create-subheading"><strong>{t('mountSettings')}</strong><button id="add-container-mount" type="button" className="text-button"
            onClick={() => setMounts([...mounts, { key: nextKey.current++, type: 'bind', source: '', target: '', readOnly: false }])}>{t('addMount')}</button></div>
          <small>{t('mountHint')}</small>
          {mounts.map((mount, index) => <div className="create-mount-row" key={mount.key}>
            <label>{t('mountType')}<select value={mount.type} onChange={(event) => {
              const type = event.currentTarget.value;
              if (type === 'volume' || type === 'bind') setMounts(mounts.map((item) => item.key === mount.key ? { ...item, type } : item));
            }}><option value="volume">{t('namedVolume')}</option><option value="bind">{t('bindMount')}</option></select></label>
            <div className="mount-source-field">
              <label>{t('mountSourcePath')}<input required value={mount.source} onChange={(event) => setMounts(mounts.map((item) => item.key === mount.key ? { ...item, source: event.currentTarget.value } : item))} /></label>
              <button type="button" className="button button-icon" aria-label={t('chooseMountPath')} title={t('chooseMountPath')}
                disabled={!bridge} onClick={() => void chooseMountPath(mount.key)}><Icon name="folder" /></button>
            </div>
            <label>{t('mountTarget')}<input required value={mount.target} onChange={(event) => setMounts(mounts.map((item) => item.key === mount.key ? { ...item, target: event.currentTarget.value } : item))} /></label>
            <label className="create-checkbox"><input type="checkbox" checked={mount.readOnly} onChange={(event) => setMounts(mounts.map((item) => item.key === mount.key ? { ...item, readOnly: event.currentTarget.checked } : item))} />{t('mountReadOnly')}</label>
            <button type="button" className="row-action danger" aria-label={t('removeMount', { number: index + 1 })} onClick={() => setMounts(mounts.filter((item) => item.key !== mount.key))}>×</button>
          </div>)}
        </fieldset>}
        {activeTab === 'advanced' && <fieldset className="create-section" disabled={disabled}>
          <legend>{t('createAdvancedTab')}</legend>
          <label className="create-label">{t('commandOverride')}<textarea id="create-command" rows={2} value={command} onChange={(event) => setCommand(event.currentTarget.value)} /></label>
          <small>{t(editing ? 'containerArgumentsJsonHint' : 'commandHint')}</small>
          {editing && <>
            <label className="create-label">{t('containerPropertiesEntrypoint')}<textarea id="create-entrypoint" rows={3}
              value={entrypoint} onChange={(event) => setEntrypoint(event.currentTarget.value)} /></label>
            <label className="create-label">{t('containerPropertiesWorkingDirectory')}<input id="create-working-directory"
              value={workingDirectory} onChange={(event) => setWorkingDirectory(event.currentTarget.value)} /></label>
          </>}
        </fieldset>}
        {activeTab === 'preview' && <div className="create-command-preview">
          <p>{t('createCommandDescription')}</p>
          {previewError ? <div className="create-error" role="status">{t(previewError.key)}</div> : <>
            <div className="create-command-toolbar">
              <strong>{t('createCommandTab')}</strong>
              <button id="copy-create-command" type="button" className="button" disabled={disabled}
                onClick={() => void copyCommand()}>{t(copiedCommand === preview ? 'createCommandCopied' : 'createCommandCopy')}</button>
            </div>
            <pre id="create-command-preview"><code>{preview}</code></pre>
            {copiedCommand === preview && <small role="status">{t('createCommandCopied')}</small>}
          </>}
          {copyError && <div className="create-error" role="alert">{t(copyError.key, copyError.parameters)}</div>}
        </div>}
        </div>
        {visibleTabs.filter((tab) => tab.id !== activeTab).map((tab) =>
          <div key={tab.id} id={`create-panel-${tab.id}`} role="tabpanel" aria-labelledby={`create-tab-${tab.id}`} hidden />)}
        {stage && <div className="create-progress" role="status">{t(stageKey)}</div>}
        {error && <div className="create-error" role="alert">{t(error.key, error.parameters)}</div>}
        <div className="dialog-actions">
          <button type="button" className="button" disabled={disabled} onClick={close}>{t('cancel')}</button>
          <button id="create-container-submit" type="submit" className="button button-primary"
            disabled={disabled || (!editing && (source === 'local' ? !selectedImage && imageIndex === '' : !hub.image))}>
            {t(editing ? 'applyContainerConfiguration' : selectedImage && start ? 'runImage' : 'createContainer')}
          </button>
        </div>
      </form>
    </div>
  </div>
  {entry && <ContainerEntryEditor key={`${entry.kind}-${entry.row.key}`} t={t} entry={entry} saving={entrySaving} error={entryError}
    onClose={() => { if (!entrySavingRef.current) closeEntry(); }} onSave={(next) => void saveEntry(next)} />}
  </>;
}
