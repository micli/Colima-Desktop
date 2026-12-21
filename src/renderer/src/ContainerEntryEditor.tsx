// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useState } from 'react';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { LocalizedMessage } from '../../types';
import { dialogKeys } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

export type PortRow = { key: number; hostIp: string; hostPort: string; containerPort: string; protocol: 'tcp' | 'udp' };
export type EnvironmentRow = { key: number; name: string; value: string };
export type ContainerEntry =
  | { kind: 'port'; editing: boolean; row: PortRow }
  | { kind: 'environment'; editing: boolean; row: EnvironmentRow };

interface Props {
  t: Translate;
  entry: ContainerEntry;
  saving: boolean;
  error: LocalizedMessage | null;
  onClose(): void;
  onSave(entry: ContainerEntry): void;
}

export function ContainerEntryEditor({ t, entry, saving, error, onClose, onSave }: Props) {
  const [draft, setDraft] = useState(entry);
  const close = () => { if (!saving) onClose(); };
  const title = draft.kind === 'port'
    ? draft.editing ? 'editPortTitle' : 'addPort'
    : draft.editing ? 'editEnvironmentTitle' : 'addEnvironment';

  return <div className="dialog-backdrop entry-dialog-backdrop" onKeyDown={(event) => dialogKeys(event, close)}>
    <div className="confirm-dialog entry-editor" role="dialog" aria-modal="true" aria-labelledby="entry-editor-title">
      <form onSubmit={(event) => { event.preventDefault(); onSave(draft); }}>
        <h2 id="entry-editor-title">{t(title)}</h2>
        <fieldset className="entry-editor-fields" disabled={saving}>
          {draft.kind === 'port' ? <>
            <label className="create-label">{t('hostAddress')}<input id="entry-port-ip" autoFocus required value={draft.row.hostIp}
              onChange={(event) => setDraft({ ...draft, row: { ...draft.row, hostIp: event.currentTarget.value } })} /></label>
            <label className="create-label">{t('hostPort')}<input id="entry-port-host" type="number" min="1" max="65535" value={draft.row.hostPort}
              onChange={(event) => setDraft({ ...draft, row: { ...draft.row, hostPort: event.currentTarget.value } })} /></label>
            <label className="create-label">{t('containerPort')}<input id="entry-port-container" type="number" min="1" max="65535" required value={draft.row.containerPort}
              onChange={(event) => setDraft({ ...draft, row: { ...draft.row, containerPort: event.currentTarget.value } })} /></label>
            <label className="create-label">{t('protocol')}<select id="entry-port-protocol" value={draft.row.protocol} onChange={(event) => {
              const protocol = event.currentTarget.value;
              if (protocol === 'tcp' || protocol === 'udp') setDraft({ ...draft, row: { ...draft.row, protocol } });
            }}><option value="tcp">TCP</option><option value="udp">UDP</option></select></label>
            <small>{t('hostPortHint')}</small>
          </> : <>
            <label className="create-label">{t('environmentName')}<input id="entry-env-name" autoFocus required
              pattern="[a-zA-Z_][a-zA-Z0-9_]*" value={draft.row.name}
              onChange={(event) => setDraft({ ...draft, row: { ...draft.row, name: event.currentTarget.value } })} /></label>
            <label className="create-label">{t('environmentValue')}<input id="entry-env-value" value={draft.row.value}
              onChange={(event) => setDraft({ ...draft, row: { ...draft.row, value: event.currentTarget.value } })} /></label>
            <small>{t('environmentHint')}</small>
          </>}
        </fieldset>
        {error && <div className="create-error" role="alert">{t(error.key, error.parameters)}</div>}
        <div className="dialog-actions">
          <button type="button" className="button" disabled={saving} onClick={close}>{t('cancel')}</button>
          <button id="entry-editor-save" type="submit" className="button button-primary" disabled={saving}>{t('saveEntry')}</button>
        </div>
      </form>
    </div>
  </div>;
}
