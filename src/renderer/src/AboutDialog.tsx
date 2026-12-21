// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef } from 'react';
import logoUrl from '../../assets/icon.png';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import { Icon } from './icons';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

export function AboutDialog({ t, onClose }: { t: Translate; onClose(): void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);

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

  return <dialog ref={dialogRef} className="about-dialog" aria-modal="true" aria-labelledby="about-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="about-header">
      <img className="about-logo" src={logoUrl} alt="" />
      <div>
        <h2 id="about-title">{t('menuAbout')}</h2>
        <p>{t('aboutVersion', { version: __ABOUT_INFO__.version })}</p>
      </div>
      <button className="button button-icon" type="button" onClick={onClose} aria-label={t('close')} title={t('close')} autoFocus><Icon name="close" /></button>
    </header>
    <div className="about-content" tabIndex={0}>
      <section>
        <p>{__ABOUT_INFO__.copyright}</p>
        <p>{t('aboutLicense')}</p>
      </section>
      <section>
        <h3>{t('aboutLibraries')}</h3>
        <p>{t('aboutLibrariesDescription')}</p>
        <div className="about-table">
          <table aria-label={t('aboutLibraries')}>
            <thead><tr><th>{t('aboutLibrary')}</th><th>{t('aboutLibraryVersion')}</th><th>{t('aboutLibraryLicense')}</th></tr></thead>
            <tbody>{__ABOUT_INFO__.libraries.map((library) => <tr key={library.name}>
              <td>{library.name}</td><td>{library.version}</td><td>{library.license}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>
      <section>
        <h3>{t('aboutPrivacy')}</h3>
        <p>{t('aboutPrivacyLocal')}</p>
        <p>{t('aboutPrivacyNetwork')}</p>
        <p>{t('aboutPrivacyTelemetry')}</p>
        <p>{t('aboutPrivacySensitive')}</p>
      </section>
    </div>
  </dialog>;
}
