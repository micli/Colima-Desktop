// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, DesktopBridge, LocalizedMessage } from '../../types';
import { HubImageSelector, useHubImageSelection } from './HubImageSelector';
import { dialogKeys, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

export function PullImage({ t, bridge, busy, pullImage, onClose, onPulled }: {
  t: Translate;
  bridge: DesktopBridge | undefined;
  busy: boolean;
  pullImage(repository: string, tag: string): Promise<ColimaResult<void>>;
  onClose(): void;
  onPulled(image: { repository: string; tag: string }): void;
}) {
  const selection = useHubImageSelection(bridge);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const alive = useRef(true);
  const workingRef = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function submit() {
    if (busy || workingRef.current) return;
    if (!selection.image) {
      setError({ key: 'invalidCreateImage', parameters: {} });
      return;
    }
    const image = selection.image;
    workingRef.current = true;
    setWorking(true);
    setError(null);
    try {
      unwrap(await pullImage(image.repository, image.tag));
      if (alive.current) onPulled(image);
    } catch (reason) {
      if (alive.current) setError(localizedError(reason));
    } finally {
      workingRef.current = false;
      if (alive.current) setWorking(false);
    }
  }

  const disabled = busy || working;
  const close = () => { if (!workingRef.current && !busy) onClose(); };
  return <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, close)}>
    <div className="confirm-dialog pull-image-dialog" role="dialog" aria-modal="true" aria-labelledby="pull-image-title">
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <h2 id="pull-image-title">{t('pullImage')}</h2>
        <p>{t('pullImageDescription')}</p>
        <div className="pull-image-content">
          <fieldset className="create-section" disabled={disabled}>
            <legend>{t('sourceHub')}</legend>
            <HubImageSelector t={t} selection={selection} idPrefix="pull-hub" autoFocus />
          </fieldset>
          {error && <div className="create-error" role="alert">{t(error.key, error.parameters)}</div>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="button" disabled={disabled} onClick={close}>{t('cancel')}</button>
          <button id="pull-image-submit" type="submit" className="button button-primary" disabled={disabled || !selection.image}>{t('pullImage')}</button>
        </div>
      </form>
    </div>
  </div>;
}
