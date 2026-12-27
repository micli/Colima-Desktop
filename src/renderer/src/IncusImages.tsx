// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, DesktopBridge, IncusImage, LocalizedMessage } from '../../types';
import { formatBytes } from './format';
import { Icon } from './icons';
import { BridgeError, dialogKeys, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Dialog = { kind: 'import' } | { kind: 'create' | 'remove'; image: IncusImage };

export function IncusImages({ t, locale, bridge, available, busy, onScopeLock, onContainerChanged }: {
  t: Translate;
  locale: Locale;
  bridge: DesktopBridge | undefined;
  available: boolean;
  busy: boolean;
  onScopeLock(locked: boolean): void;
  onContainerChanged(): void;
}) {
  const [images, setImages] = useState<IncusImage[] | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<TranslationKey>();
  const [source, setSource] = useState<IncusImage['kind']>('system');
  const [input, setInput] = useState('');
  const [start, setStart] = useState(true);
  const mounted = useRef(false);
  const request = useRef(0);
  const working = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const importButton = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(async () => {
    const next = ++request.current;
    setError(null);
    if (!available) {
      setImages(null);
      return;
    }
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const current = unwrap(await bridge.listIncusImages());
      if (mounted.current && next === request.current) setImages(current);
    } catch (reason) {
      if (mounted.current && next === request.current) setError(localizedError(reason));
    }
  }, [available, bridge]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; request.current++; };
  }, [refresh]);

  function open(next: Dialog, element: HTMLElement) {
    trigger.current = element;
    setInput('');
    setStart(true);
    setError(null);
    setNotice(undefined);
    setDialog(next);
  }

  function close() {
    setDialog(null);
    window.requestAnimationFrame(() => (trigger.current?.isConnected ? trigger.current : importButton.current)?.focus());
  }

  async function submit() {
    if (!dialog || !bridge || !available || busy || working.current) return;
    working.current = true;
    setError(null);
    onScopeLock(true);
    try {
      let result: ColimaResult<void>;
      if (dialog.kind === 'import') result = await bridge.importIncusImage(source, input.trim());
      else if (dialog.kind === 'create') result = await bridge.createIncusContainer(dialog.image.fingerprint, input.trim(), start);
      else result = await bridge.removeIncusImage(dialog.image.fingerprint);
      unwrap(result);
      if (!mounted.current) return;
      setNotice(dialog.kind === 'create' ? 'incusContainerCreated' : dialog.kind === 'import' ? 'incusImageImported' : 'imageDeleteComplete');
      close();
      if (dialog.kind === 'create') onContainerChanged();
      else await refresh();
    } catch (reason) {
      if (mounted.current) setError(localizedError(reason));
    } finally {
      working.current = false;
      onScopeLock(false);
    }
  }

  const imageName = (image: IncusImage) => image.aliases.join(', ') || image.description || image.fingerprint.slice(0, 12);
  return <section id="incus-images" className="instances-section">
    <div className="section-heading">
      <div><h1>{t('images')}</h1><p>{t('incusScopeHint')}</p></div>
      <div className="table-tools">
        <button ref={importButton} id="incus-import-image" type="button" className="button button-primary" disabled={!available || busy}
          onClick={(event) => open({ kind: 'import' }, event.currentTarget)}><Icon name="download" />{t('incusImportImage')}</button>
        <button type="button" className="button button-icon" aria-label={t('refreshImages')} disabled={!available || busy}
          onClick={() => void refresh()}><Icon name="refresh" /></button>
      </div>
    </div>
    {notice && <p className="notice" role="status">{t(notice)}</p>}
    {error && !dialog && <p className="notice notice-error" role="alert">{t(error.key, error.parameters)}</p>}
    <div className="table-container"><table>
      <thead><tr><th>{t('name')}</th><th>{t('imageId')}</th><th>{t('incusImageType')}</th><th>{t('architecture')}</th><th>{t('imageSize')}</th><th>{t('actions')}</th></tr></thead>
      <tbody>
        {!images?.length && <tr><td className="empty-state" colSpan={6}>
          {t(!available ? 'imagesStopped' : error ? 'imagesUnavailable' : images ? 'noImages' : 'loadingImages')}
        </td></tr>}
        {images?.map((image) => <tr key={image.fingerprint}>
          <td>{imageName(image)}</td><td className="font-mono" title={image.fingerprint}>{image.fingerprint.slice(0, 12)}</td>
          <td>{t(image.kind === 'oci' ? 'incusOciImage' : 'incusSystemImage')}</td>
          <td>{image.architecture}</td><td>{formatBytes(image.size, locale)}</td>
          <td><div className="instance-row-actions">
            <button type="button" className="row-action" disabled={!available || busy}
              onClick={(event) => open({ kind: 'create', image }, event.currentTarget)}>{t('createContainer')}</button>
            <button type="button" className="row-action danger" disabled={!available || busy}
              onClick={(event) => open({ kind: 'remove', image }, event.currentTarget)}>{t('deleteImage')}</button>
          </div></td>
        </tr>)}
      </tbody>
    </table></div>
    {dialog && <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, close)}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="incus-image-dialog-title">
        <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <h2 id="incus-image-dialog-title">{t(dialog.kind === 'import' ? 'incusImportImage' : dialog.kind === 'create' ? 'createContainer' : 'deleteImage')}</h2>
          {dialog.kind === 'import' ? <>
            <label className="settings-field"><span>{t('images')}</span>
              <select id="incus-image-source" value={source} disabled={busy} onChange={(event) => {
                const value = event.currentTarget.value;
                if (value === 'system' || value === 'oci') { setSource(value); setInput(''); }
              }}>
                <option value="system">{t('incusSystemImage')}</option>
                <option value="oci">{t('incusOciImage')}</option>
              </select>
            </label>
            <label className="settings-field"><span>{t('incusImageReference')}</span>
              <input id="incus-image-reference" autoFocus required disabled={busy} maxLength={255}
                placeholder={source === 'system' ? 'alpine/3.22' : 'alpine:3.22'} value={input} onChange={(event) => setInput(event.currentTarget.value)} />
            </label>
          </> : <>
            <p>{imageName(dialog.image)}</p>
            {dialog.kind === 'create' && <>
              <label className="settings-field"><span>{t('name')}</span>
                <input id="incus-container-name" autoFocus required disabled={busy} maxLength={63} pattern={String.raw`[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?`}
                  value={input} onChange={(event) => setInput(event.currentTarget.value)} />
              </label>
              <label className="create-checkbox"><input type="checkbox" checked={start} disabled={busy}
                onChange={(event) => setStart(event.currentTarget.checked)} />{t('start')}</label>
            </>}
          </>}
          {error && <p className="notice notice-error" role="alert">{t(error.key, error.parameters)}</p>}
          <div className="dialog-actions">
            <button type="button" className="button" disabled={busy} onClick={close}>{t('cancel')}</button>
            <button id="incus-image-submit" type="submit" className={`button ${dialog.kind === 'remove' ? 'button-danger' : 'button-primary'}`}
              disabled={!available || busy || dialog.kind !== 'remove' && !input.trim()}>
              {t(dialog.kind === 'import' ? 'incusImportImage' : dialog.kind === 'create' ? 'createContainer' : 'deleteImage')}
            </button>
          </div>
        </form>
      </div>
    </div>}
  </section>;
}
