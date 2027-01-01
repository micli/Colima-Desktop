// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import logoUrl from '../../assets/icon.png';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import { userManualUrls, type UserManualLanguage } from '../../userManuals';
import { tabListKeys } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
const tabs = [
  { id: 'basic', label: 'aboutBasicInfo' },
  { id: 'libraries', label: 'aboutLibraries' },
  { id: 'privacy', label: 'aboutPrivacy' }
] as const;
type Tab = typeof tabs[number]['id'];

const manuals = [
  { language: 'en', label: 'aboutManualEnglish' },
  { language: 'zh-CN', label: 'aboutManualChinese' }
] as const satisfies readonly { language: UserManualLanguage; label: TranslationKey }[];

export function AboutDialog({ t, onOpenRepository, onOpenUserManual, onClose }: {
  t: Translate;
  onOpenRepository(): void;
  onOpenUserManual(language: UserManualLanguage): void;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>('basic');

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
      <h2 id="about-title">{t('menuAbout')}</h2>
    </header>
    <div className="image-tabs about-tabs" role="tablist" aria-labelledby="about-title" onKeyDown={tabListKeys}>
      {tabs.map(({ id, label }) => <button key={id} id={`about-tab-${id}`} type="button" role="tab"
        className={`image-tab${tab === id ? ' active' : ''}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        aria-controls={`about-panel-${id}`} onClick={() => setTab(id)}>{t(label)}</button>)}
    </div>
    <section className="about-content" id="about-panel-basic" role="tabpanel" aria-labelledby="about-tab-basic" tabIndex={0} hidden={tab !== 'basic'}>
      <p><strong>{t('aboutVersion', { version: __ABOUT_INFO__.version })}</strong></p>
      <p>{t('aboutSummary')}</p>
      <p>{t('aboutRelationship')}</p>
      <h3>{t('aboutHighlights')}</h3>
      <ul className="about-highlights">
        <li>{t('aboutBuiltWith')}</li>
        <li>{t('aboutInstall')}</li>
        <li>{t('aboutInstances')}</li>
        <li>{t('aboutDailyUse')}</li>
        <li>{t('aboutLocal')}</li>
      </ul>
      <p>{t('aboutLicense')}</p>
      <p><a className="about-repository-link" href="https://github.com/micli/Colima-Desktop"
        onClick={(event) => { event.preventDefault(); onOpenRepository(); }}>https://github.com/micli/Colima-Desktop</a></p>
      <h3>{t('aboutManuals')}</h3>
      <ul className="about-highlights">
        {manuals.map(({ language, label }) => <li key={language}>
          <a className="about-repository-link" href={userManualUrls[language]}
            onClick={(event) => { event.preventDefault(); onOpenUserManual(language); }}>{t(label)}</a>
        </li>)}
      </ul>
      <p>{__ABOUT_INFO__.copyright}</p>
    </section>
    <section className="about-content" id="about-panel-libraries" role="tabpanel" aria-labelledby="about-tab-libraries" tabIndex={0} hidden={tab !== 'libraries'}>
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
    <section className="about-content" id="about-panel-privacy" role="tabpanel" aria-labelledby="about-tab-privacy" tabIndex={0} hidden={tab !== 'privacy'}>
      <ul className="about-privacy-list">
        <li>{t('aboutPrivacyLocal')}</li>
        <li>{t('aboutPrivacyNetwork')}</li>
        <li>{t('aboutPrivacyTelemetry')}</li>
        <li>{t('aboutPrivacySensitive')}</li>
      </ul>
    </section>
    <footer className="dialog-actions about-footer">
      <button className="button button-primary" type="button" onClick={onClose}>{t('close')}</button>
    </footer>
  </dialog>;
}
