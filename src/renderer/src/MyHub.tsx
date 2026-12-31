// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import type { Locale, TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaResult, DesktopBridge, HubRepositoryPage, HubTagPage, LocalizedMessage } from '../../types';
import { relativeTime } from './format';
import { BridgeError, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

export function MyHub({ t, locale, bridge, account, available, busy, onSignIn, pullImage, onPulled }: {
  t: Translate;
  locale: Locale;
  bridge: DesktopBridge | undefined;
  account: string | null;
  available: boolean;
  busy: boolean;
  onSignIn(): void;
  pullImage(repository: string, tag: string): Promise<ColimaResult<void>>;
  onPulled(): void;
}) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [repository, setRepository] = useState<string | null>(null);
  const [tagPage, setTagPage] = useState(1);
  const [repositories, setRepositories] = useState<HubRepositoryPage | null>(null);
  const [tags, setTags] = useState<HubTagPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const pulling = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!account) return;
    let active = true;
    setLoading(true);
    setError(null);
    setRepositories(null);
    setTags(null);
    async function load() {
      try {
        if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
        if (repository) {
          const result = unwrap(await bridge.listMyHubTags(repository, tagPage));
          if (active) setTags(result);
        } else {
          const result = unwrap(await bridge.listMyHubRepositories(query, page));
          if (active) setRepositories(result);
        }
      } catch (reason) {
        if (active) setError(localizedError(reason));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [account, bridge, repository, query, page, tagPage, refresh]);

  async function pull(tag: string) {
    if (!repository || pulling.current || busy || !available) return;
    pulling.current = true;
    setError(null);
    setNotice(null);
    try {
      unwrap(await pullImage(repository, tag));
      if (mounted.current) {
        setNotice({ key: 'hubPullComplete', parameters: { image: `${repository}:${tag}` } });
        onPulled();
      }
    } catch (reason) {
      if (mounted.current) setError(localizedError(reason));
    } finally {
      pulling.current = false;
    }
  }

  if (!account) return <div className="hub-empty">
    <p>{t('hubLoginRequired')}</p>
    <button type="button" className="button button-primary" onClick={onSignIn}>{t('hubSignIn')}</button>
  </div>;

  const currentPage = repository ? tagPage : page;
  const hasMore = repository ? tags?.hasMore : repositories?.hasMore;
  return <div>
    <p className="hub-description">{t('hubPersonalNamespace')}</p>
    <div className="message-slot">
      {error && <div className="notice notice-error" role="alert">{t(error.key, error.parameters)}</div>}
      {notice && <div className="notice" role="status">{t(notice.key, notice.parameters)}</div>}
    </div>
    {!repository ? <form className="container-tools" onSubmit={(event) => {
      event.preventDefault();
      setPage(1);
      setQuery(input.trim());
      setNotice(null);
      setRefresh((value) => value + 1);
    }}>
      <label className="search"><input type="search" maxLength={128} placeholder={t('hubRepositorySearch')} aria-label={t('hubRepositorySearch')}
        value={input} onChange={(event) => setInput(event.currentTarget.value)} /></label>
      <button className="button" type="submit" disabled={loading || busy}>{t('hubSearchSubmit')}</button>
      <button className="button" type="button" disabled={loading || busy} onClick={() => setRefresh((value) => value + 1)}>{t('refreshImages')}</button>
    </form> : <div className="container-tools">
      <button className="button" type="button" disabled={busy} onClick={() => { setRepository(null); setTagPage(1); setNotice(null); }}>{t('hubBackRepositories')}</button>
      <strong>{repository}</strong>
      {!available && <span>{t('hubPullUnavailable')}</span>}
    </div>}
    <div className="table-container"><table>
      <thead><tr>
        <th>{t(repository ? 'imageTag' : 'name')}</th>
        <th>{t(repository ? 'hubLastUpdated' : 'status')}</th>
        {!repository && <th>{t('hubDescription')}</th>}
        <th className="actions-header">{t('actions')}</th>
      </tr></thead>
      <tbody>
        {loading && <tr><td className="empty-state" colSpan={repository ? 3 : 4}>{t(repository ? 'hubLoadingTags' : 'hubLoadingRepositories')}</td></tr>}
        {!loading && !error && (repository ? tags?.tags.length === 0 : repositories?.repositories.length === 0) &&
          <tr><td className="empty-state" colSpan={repository ? 3 : 4}>{t(repository ? 'hubNoTags' : 'hubNoRepositories')}</td></tr>}
        {!loading && !repository && repositories?.repositories.map((item) => <tr key={item.name}>
          <td className="instance-name">{item.name}</td><td>{t(item.private ? 'hubPrivate' : 'hubPublic')}</td>
          <td className="hub-repository-description">{item.description}</td>
          <td><button className="row-action" type="button" disabled={busy} onClick={() => { setRepository(item.name); setTagPage(1); setNotice(null); }}>{t('hubViewTags')}</button></td>
        </tr>)}
        {!loading && repository && tags?.tags.map((tag) => <tr key={tag.name}>
          <td className="instance-name">{tag.name}</td><td>{tag.lastUpdated ? relativeTime(Date.parse(tag.lastUpdated), locale) : '—'}</td>
          <td><button className="row-action" type="button" disabled={busy || !available} title={!available ? t('hubPullUnavailable') : undefined}
            aria-label={t('actionLabel', { action: t('hubPull'), name: `${repository}:${tag.name}` })}
            onClick={() => void pull(tag.name)}>{t('hubPull')}</button></td>
        </tr>)}
      </tbody>
    </table></div>
    <div className="hub-pagination">
      <button className="button" type="button" disabled={loading || busy || currentPage <= 1} onClick={() => repository ? setTagPage(currentPage - 1) : setPage(currentPage - 1)}>{t('hubPrevious')}</button>
      <span>{t('hubPage', { page: currentPage })}</span>
      <button className="button" type="button" disabled={loading || busy || !hasMore} onClick={() => repository ? setTagPage(currentPage + 1) : setPage(currentPage + 1)}>{t('hubNext')}</button>
    </div>
  </div>;
}
