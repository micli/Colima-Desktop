// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { buildArgumentLimit, buildArgumentNameLimit, buildArgumentValueLimit, validBuildArguments } from '../../buildArguments';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import { buildLogLimit } from '../../types';
import type { BuildArchitecture, BuildArgument, BuildMode, BuildSource, DesktopBridge, LocalizedMessage } from '../../types';
import { Icon } from './icons';
import { localizedError, tabListKeys, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Operation = BuildMode | 'choose';
const tabs = [
  { id: 'basic', label: 'buildBasicSettings' },
  { id: 'arguments', label: 'buildArguments' }
] as const;
type Tab = typeof tabs[number]['id'];

export function DockerfileBuild({ t, bridge, builder, profile, available, containerd, initialArchitecture, onClose, onBuilt }: {
  t: Translate;
  bridge: DesktopBridge;
  builder: string | undefined;
  profile: string;
  available: boolean;
  containerd: boolean;
  initialArchitecture: BuildArchitecture | '';
  onClose(): void;
  onBuilt(image: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const running = useRef<Operation | null>(null);
  const argumentId = useRef(0);
  const [tab, setTab] = useState<Tab>('basic');
  const [argumentsList, setArgumentsList] = useState<(BuildArgument & { id: number })[]>([]);
  const [showArgumentError, setShowArgumentError] = useState(false);
  const [showImageError, setShowImageError] = useState(false);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [architecture, setArchitecture] = useState(initialArchitecture);
  const [source, setSource] = useState<BuildSource | null>(null);
  const [image, setImage] = useState('');
  const [tag, setTag] = useState('latest');
  const [output, setOutput] = useState('');
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const [stopping, setStopping] = useState(false);
  const [complete, setComplete] = useState(false);
  const buildArgs = argumentsList.map(({ name, value }) => ({ name: name.trim(), value }));
  const validArguments = validBuildArguments(buildArgs);
  const missingImageField = !image.trim() ? 'dockerfile-build-image' : !tag.trim() ? 'dockerfile-build-tag' : null;

  // The name field lives in a panel that is hidden until this commit. Focusing
  // it from the click handler runs too early and the prompt never receives focus.
  useLayoutEffect(() => {
    if (!showImageError || tab !== 'basic' || !missingImageField) return;
    document.getElementById(missingImageField)?.focus();
  }, [showImageError, tab, missingImageField]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      if (element.open) element.close();
      window.requestAnimationFrame(() => { if (previous?.isConnected) previous.focus(); });
    };
  }, []);

  useEffect(() => bridge.onBuildOutput((text) => {
    if (running.current !== 'check' && running.current !== 'build') return;
    setOutput((previous) => (previous + text).slice(-buildLogLimit));
  }), [bridge]);

  useEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [output, error]);

  useEffect(() => {
    if (operation === 'check' || operation === 'build') log.current?.scrollIntoView({ block: 'nearest' });
  }, [operation]);

  function begin(next: Operation) {
    running.current = next;
    setOperation(next);
    setNotice(null);
    setError(null);
  }

  function end() {
    running.current = null;
    setOperation(null);
    setStopping(false);
  }

  function selectTab(next: Tab) {
    setTab(next);
    if (body.current) body.current.scrollTop = 0;
  }

  function addArgument() {
    if (argumentsList.length >= buildArgumentLimit) return;
    const id = ++argumentId.current;
    setArgumentsList((previous) => [...previous, { id, name: '', value: '' }]);
    window.requestAnimationFrame(() => document.getElementById(`build-argument-name-${id}`)?.focus());
  }

  function updateArgument(id: number, field: keyof BuildArgument, value: string) {
    setArgumentsList((previous) => previous.map((entry) => entry.id === id ? { ...entry, [field]: value } : entry));
  }

  async function choose() {
    if (running.current || complete) return;
    begin('choose');
    try {
      const selection = unwrap(await bridge.chooseDockerfile());
      if (selection) {
        setSource(selection);
        setOutput('');
      }
    } catch (reason) {
      setError(localizedError(reason));
    } finally {
      end();
    }
  }

  async function run(mode: BuildMode) {
    if (!source || !available || !builder || !architecture || running.current || complete || (containerd && mode === 'check')) return;
    if (mode === 'build' && missingImageField) {
      setShowImageError(true);
      selectTab('basic');
      return;
    }
    if (!validArguments) {
      setShowArgumentError(true);
      selectTab('arguments');
      document.getElementById('dockerfile-build-tab-arguments')?.focus();
      return;
    }
    begin(mode);
    setOutput('');
    follow.current = true;
    try {
      const result = unwrap(await bridge.runDockerfile(mode, { builder, architecture, image: image.trim(), tag: tag.trim(), buildArgs }));
      if (result === 'canceled') setNotice('buildCanceled');
      else if (mode === 'check') setNotice('buildCheckComplete');
      else {
        setComplete(true);
        setNotice('buildRunComplete');
        onBuilt(`${image.trim()}:${tag.trim()}`);
      }
    } catch (reason) {
      setError(localizedError(reason));
    } finally {
      end();
    }
  }

  async function cancel() {
    if (stopping || (running.current !== 'check' && running.current !== 'build')) return;
    setStopping(true);
    try {
      unwrap(await bridge.cancelDockerfile());
    } catch (reason) {
      setError(localizedError(reason));
      setStopping(false);
    }
  }

  function close() {
    if (!running.current) onClose();
  }

  const canRun = !!source && available && !!builder && !!architecture && !operation && !complete;
  const jobRunning = operation === 'check' || operation === 'build';
  return <dialog ref={dialog} className="confirm-dialog dockerfile-build-dialog" aria-labelledby="dockerfile-build-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <form noValidate onSubmit={(event) => { event.preventDefault(); void run('build'); }}>
      <header className="dockerfile-build-header">
        <h2 id="dockerfile-build-title">{t('newBuild')}</h2>
        <p>{t('buildLocalTarget', { builder: builder ?? '—', profile })}</p>
      </header>
      <div className="image-tabs dockerfile-build-tabs" role="tablist" aria-label={t('newBuild')} onKeyDown={tabListKeys}>
        {tabs.map(({ id, label }) => <button key={id} id={`dockerfile-build-tab-${id}`} type="button" role="tab"
          className={`image-tab${tab === id ? ' active' : ''}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
          aria-controls={`dockerfile-build-panel-${id}`} onClick={() => selectTab(id)}>{t(label)}</button>)}
      </div>
      <div className="dockerfile-build-body" ref={body}>
        <div className="dockerfile-build-settings" id="dockerfile-build-panel-basic" role="tabpanel"
          aria-labelledby="dockerfile-build-tab-basic" hidden={tab !== 'basic'}>
          {(!available || !builder) && <div className="notice" role="status">{t(containerd ? 'containerdBuildUnavailable' : 'buildLocalUnavailable')}</div>}
          <fieldset className="create-section" disabled={!!operation || complete}>
            <legend>Dockerfile</legend>
            <div className="dockerfile-build-picker">
              <div className="create-label"><input aria-label="Dockerfile" value={source?.dockerfile ?? ''} readOnly /></div>
              <button className="button" type="button" onClick={() => void choose()} autoFocus>{t('chooseDockerfile')}</button>
            </div>
            <label className="create-label">{t('buildContextDirectory')}<input value={source?.context ?? ''} readOnly /></label>
            <small id="dockerfile-context-hint">{t(containerd ? 'containerdBuildContextHint' : 'buildContextHint')}</small>
          </fieldset>
          <fieldset className="create-section" disabled={!!operation || complete}>
            <legend>{t('buildTargetSettings')}</legend>
            <div className="dockerfile-build-grid">
              <label className="create-label">{t('buildPlatform')}<input value="linux" readOnly /></label>
              <label className="create-label">{t('architecture')}<select required value={architecture} onChange={(event) => {
                const value = event.currentTarget.value;
                if (value === 'amd64' || value === 'arm64') {
                  setArchitecture(value);
                  setNotice(null);
                  setError(null);
                  setOutput('');
                }
              }}>
                <option value="" disabled>—</option>
                <option value="amd64">amd64 (x86_64)</option>
                <option value="arm64">arm64 (aarch64)</option>
              </select></label>
              <label className="create-label">{t('buildImageName')}<input id="dockerfile-build-image" required maxLength={255} value={image} placeholder="my-image"
                aria-invalid={showImageError && !image.trim()} aria-describedby={showImageError && !image.trim() ? 'dockerfile-build-image-error' : undefined}
                onChange={(event) => setImage(event.currentTarget.value)} /></label>
              <label className="create-label">{t('imageTag')}<input id="dockerfile-build-tag" required maxLength={128} value={tag}
                aria-invalid={showImageError && !tag.trim()} aria-describedby={showImageError && !tag.trim() ? 'dockerfile-build-image-error' : undefined}
                onChange={(event) => setTag(event.currentTarget.value)} /></label>
            </div>
            {showImageError && missingImageField && <div id="dockerfile-build-image-error" className="notice notice-error dockerfile-build-field-error"
              role="alert">{t('buildImageDetailsRequired')}</div>}
          </fieldset>
        </div>
        <div className="dockerfile-build-settings" id="dockerfile-build-panel-arguments" role="tabpanel"
          aria-labelledby="dockerfile-build-tab-arguments" hidden={tab !== 'arguments'}>
          <p id="dockerfile-build-arguments-hint">{t('buildArgumentsHint', { limit: buildArgumentLimit })}</p>
          <fieldset className="dockerfile-build-arguments" aria-label={t('buildArguments')} aria-describedby="dockerfile-build-arguments-hint"
            disabled={!!operation || complete}>
            {argumentsList.map(({ id, name, value }) => <div className="dockerfile-build-argument-row" key={id}>
              <label className="create-label">{t('buildArgumentName')}
                <input id={`build-argument-name-${id}`} value={name} maxLength={buildArgumentNameLimit} spellCheck={false}
                  placeholder={t('buildArgumentNamePlaceholder')} onChange={(event) => updateArgument(id, 'name', event.currentTarget.value)} />
              </label>
              <label className="create-label">{t('buildArgumentValue')}
                <input value={value} maxLength={buildArgumentValueLimit} spellCheck={false}
                  placeholder={t('buildArgumentValuePlaceholder')} onChange={(event) => updateArgument(id, 'value', event.currentTarget.value)} />
              </label>
              <button className="button button-icon" type="button" aria-label={t('removeBuildArgument')} title={t('removeBuildArgument')}
                onClick={() => setArgumentsList((previous) => previous.filter((entry) => entry.id !== id))}><Icon name="trash" /></button>
            </div>)}
            <button className="button dockerfile-build-add-argument" type="button" disabled={argumentsList.length >= buildArgumentLimit}
              onClick={addArgument}><Icon name="plus" />{t('addBuildArgument')}</button>
          </fieldset>
          {showArgumentError && !validArguments && <div className="notice notice-error dockerfile-build-field-error" role="alert">{t('invalidBuildArguments')}</div>}
        </div>
        <section className="dockerfile-build-output" aria-labelledby="dockerfile-build-output-title">
          <div className="dockerfile-build-output-heading">
            <strong id="dockerfile-build-output-title">{t('buildOutput')}</strong>
            {jobRunning && <span role="status">{t(stopping ? 'buildStopping' : operation === 'check' ? 'buildChecking' : 'buildRunning')}</span>}
            {notice && <span role="status">{t(notice)}</span>}
          </div>
          <div className="dockerfile-build-log" ref={log} tabIndex={0} onScroll={(event) => {
            const element = event.currentTarget;
            follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8;
          }}>
            {output && <pre>{output.length === buildLogLimit ? `${t('buildOutputTruncated')}\n` : ''}{output}</pre>}
            {error && <div className="notice notice-error" role="alert">{t(error.key, error.parameters)}</div>}
            {!jobRunning && !output && !error && !notice && <p>{t('buildOutputWaiting')}</p>}
          </div>
        </section>
      </div>
      <div className="dialog-actions">
        {jobRunning
          ? <button className="button" type="button" disabled={stopping} onClick={() => void cancel()}>{t('cancel')}</button>
          : <button className="button" type="button" disabled={!!operation} onClick={close}>{t('close')}</button>}
        {!containerd && <button className="button" type="button" disabled={!canRun} onClick={() => void run('check')}>{t('checkDockerfile')}</button>}
        <button className="button button-primary" type="submit" disabled={!canRun}>{t('buildImage')}</button>
      </div>
    </form>
  </dialog>;
}
