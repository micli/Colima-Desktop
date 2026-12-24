// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import { ContainerCreationError, validHubRepository, validImageTag, validateHubQuery } from '../../containerCreation';
import { mergeHubTags } from '../../hubTags';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { DesktopBridge, HubImage, HubTag, LocalizedMessage } from '../../types';
import { BridgeError, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type TagState = { repository: string; tags: HubTag[]; total: number; nextPage: number | null; latestAvailable: boolean };

export function useHubImageSelection(bridge: DesktopBridge | undefined) {
  const [manualHub, setManualHub] = useState(false);
  const [manualRepository, setManualRepository] = useState('');
  const [manualTag, setManualTag] = useState('latest');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HubImage[] | null>(null);
  const [selectedHub, setSelectedHub] = useState<HubImage | null>(null);
  const [tag, setTag] = useState('');
  const [tagState, setTagState] = useState<TagState | null>(null);
  const [loadingTags, setLoadingTags] = useState(false);
  const [tagError, setTagError] = useState<LocalizedMessage | null>(null);
  const [failedTagPage, setFailedTagPage] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<LocalizedMessage | null>(null);
  const alive = useRef(true);
  const tagRequest = useRef(0);
  const tagLoadingRef = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; tagRequest.current++; };
  }, [bridge]);

  function clearHubTags() {
    tagRequest.current++;
    tagLoadingRef.current = false;
    setTag('');
    setTagState(null);
    setLoadingTags(false);
    setTagError(null);
    setFailedTagPage(null);
  }

  async function searchHub() {
    if (searching) return;
    setSearchError(null);
    setResults(null);
    clearHubTags();
    setSelectedHub(null);
    try {
      const term = validateHubQuery(query);
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      setSearching(true);
      const found = unwrap(await bridge.searchHubImages(term));
      if (alive.current) setResults(found);
    } catch (reason) {
      if (alive.current) setSearchError(reason instanceof ContainerCreationError
        ? { key: reason.key, parameters: {} } : localizedError(reason));
    } finally {
      if (alive.current) setSearching(false);
    }
  }

  async function loadHubTags(repository: string, page: number, request: number) {
    if (tagLoadingRef.current) return;
    tagLoadingRef.current = true;
    setLoadingTags(true);
    setTagError(null);
    setFailedTagPage(null);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      const result = unwrap(await bridge.listHubTags(repository, page));
      if (!alive.current || request !== tagRequest.current) return;
      if (page === 1) {
        if (result.latestAvailable === null) throw new Error('Invalid Docker Hub latest tag status');
        const sorted = mergeHubTags([], result.tags);
        setTagState({
          repository, tags: sorted, total: result.total,
          nextPage: result.hasMore ? 2 : null, latestAvailable: result.latestAvailable
        });
        setTag(result.latestAvailable ? 'latest' : sorted.find((item) => item.name !== 'latest')?.name ?? 'latest');
      } else {
        setTagState((previous) => previous?.repository === repository ? {
          ...previous, tags: mergeHubTags(previous.tags, result.tags), total: result.total,
          nextPage: result.hasMore ? page + 1 : null,
          latestAvailable: previous.latestAvailable || result.tags.some((item) => item.name === 'latest')
        } : previous);
      }
    } catch (reason) {
      if (alive.current && request === tagRequest.current) {
        setTagError(localizedError(reason));
        setFailedTagPage(page);
      }
    } finally {
      if (alive.current && request === tagRequest.current) {
        tagLoadingRef.current = false;
        setLoadingTags(false);
      }
    }
  }

  function selectHubImage(image: HubImage) {
    clearHubTags();
    setSelectedHub(image);
    void loadHubTags(image.name, 1, tagRequest.current);
  }

  function updateQuery(value: string) {
    setQuery(value);
    clearHubTags();
    setSelectedHub(null);
    setResults(null);
  }

  const availableTag = !!selectedHub && tagState?.repository === selectedHub.name &&
    (tag === 'latest' ? tagState.latestAvailable : tagState.tags.some((item) => item.name === tag));
  const repository = manualRepository.trim();
  const manualImageTag = manualTag.trim();
  const image = manualHub
    ? validHubRepository(repository) && validImageTag(manualImageTag) ? { repository, tag: manualImageTag } : null
    : selectedHub && availableTag && !loadingTags && !searching ? { repository: selectedHub.name, tag: tag.trim() } : null;

  return {
    manualHub, setManualHub, manualRepository, setManualRepository, manualTag, setManualTag,
    query, updateQuery, results, selectedHub, selectHubImage, tag, setTag, tagState,
    loadingTags, tagError, failedTagPage, searching, searchError, searchHub,
    loadMore: (page: number) => selectedHub && void loadHubTags(selectedHub.name, page, tagRequest.current),
    image
  };
}

export function HubImageSelector({ t, selection, idPrefix = 'hub', autoFocus = false }: {
  t: Translate;
  selection: ReturnType<typeof useHubImageSelection>;
  idPrefix?: string;
  autoFocus?: boolean;
}) {
  const { manualHub, setManualHub, manualRepository, setManualRepository, manualTag, setManualTag,
    query, updateQuery, results, selectedHub, selectHubImage, tag, setTag, tagState,
    loadingTags, tagError, failedTagPage, searching, searchError, searchHub, loadMore } = selection;
  return <>
    <label className="create-checkbox"><input id={`${idPrefix}-manual`} type="checkbox" checked={manualHub} onChange={(event) => setManualHub(event.currentTarget.checked)} />{t('hubManual')}</label>
    {manualHub ? <>
      <small>{t('hubManualHint')}</small>
      <label className="create-label">{t('hubManualRepository')}<input id={`${idPrefix}-manual-repository`} value={manualRepository} onChange={(event) => setManualRepository(event.currentTarget.value)} /></label>
      <label className="create-label">{t('hubTag')}<input id={`${idPrefix}-manual-tag`} value={manualTag} onChange={(event) => setManualTag(event.currentTarget.value)} /></label>
    </> : <>
      <div className="create-search">
        <label className="create-label">{t('hubSearch')}<input id={`${idPrefix}-search`} type="search" value={query} disabled={searching} autoFocus={autoFocus}
          placeholder={t('hubSearchPlaceholder')} onChange={(event) => updateQuery(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void searchHub(); } }} /></label>
        <button id={`${idPrefix}-search-button`} type="button" className="button" disabled={searching || !query.trim()} onClick={() => void searchHub()}>{t(searching ? 'searchingHub' : 'hubSearch')}</button>
      </div>
      <small>{t('hubSearchPrivacy')}</small>
      {searchError && <div className="create-error" role="alert">{t(searchError.key, searchError.parameters)}</div>}
      {results && (results.length ? <div className="hub-results" role="radiogroup" aria-label={t('chooseImage')}>
        {results.map((image) => <label className="hub-result" key={image.name}>
          <input type="radio" name={`${idPrefix}-image`} value={image.name} checked={selectedHub?.name === image.name} onChange={() => selectHubImage(image)} />
          <span><strong>{image.name}</strong> {image.official && <small>{t('hubOfficial')}</small>}
            {image.stars !== null && <small> · {t('hubStars', { count: image.stars })}</small>}
            {image.description && <span>{image.description}</span>}</span>
        </label>)}
      </div> : <p>{t('hubNoResults')}</p>)}
      <label className="create-label">{t('hubTag')}
        <select id={`${idPrefix}-tag`} value={tag} disabled={!selectedHub || !tagState || loadingTags || (!tagState.latestAvailable && tagState.tags.length === 0)} onChange={(event) => setTag(event.currentTarget.value)}>
          {!tagState ? <option value="">{t(loadingTags ? 'hubTagsLoading' : 'hubTagSelectImage')}</option> : <>
            <option value="latest" disabled={!tagState.latestAvailable}>{tagState.latestAvailable ? 'latest' : t('hubLatestUnavailable')}</option>
            {tagState.tags.filter((item) => item.name !== 'latest').map((item) => <option key={item.name} value={item.name} title={item.lastUpdated ?? undefined}>{item.name}</option>)}
          </>}
        </select>
      </label>
      {tagState && <>
        <small>{t('hubTagsOrder')}</small>
        <small>{t('hubTagsCount', { loaded: tagState.tags.filter((item) => item.name !== 'latest').length + (tagState.latestAvailable ? 1 : 0), total: tagState.total })}</small>
        {!tagState.latestAvailable && !tagState.tags.length && <small>{t('hubTagsEmpty')}</small>}
        {tagState.nextPage && !tagError && <button type="button" className="text-button hub-tags-button" disabled={loadingTags}
          onClick={() => tagState.nextPage && loadMore(tagState.nextPage)}>{t(loadingTags ? 'hubTagsLoading' : 'hubTagsMore')}</button>}
      </>}
      {loadingTags && <small role="status">{t('hubTagsLoading')}</small>}
      {tagError && <div className="create-error" role="alert">{t(tagError.key, tagError.parameters)}
        {selectedHub && failedTagPage !== null && <button type="button" className="text-button" onClick={() => loadMore(failedTagPage)}>{t('hubTagsRetry')}</button>}
      </div>}
    </>}
  </>;
}
