// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { firstContainerLogCursor } from '../../containerLogs';
import { errorDetail } from '../../errors';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { ContainerLogPage, ContainerSummary, DesktopBridge, LocalizedMessage } from '../../types';
import { dialogKeys, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
const liveCharacterLimit = 2_000_000;
let nextSessionId = 0;

export function ContainerLogs({ container, bridge, t, onClose }: {
  container: ContainerSummary;
  bridge: DesktopBridge;
  t: Translate;
  onClose(): void;
}) {
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<'connecting' | 'live' | 'ended' | 'error'>('connecting');
  const [liveText, setLiveText] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [history, setHistory] = useState<ContainerLogPage | null>(null);
  const [noEarlier, setNoEarlier] = useState(false);
  const [loading, setLoading] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [error, setError] = useState<LocalizedMessage>();
  const liveBuffer = useRef('');
  const sessionId = useRef(0);
  const viewport = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const id = ++nextSessionId;
    sessionId.current = id;
    liveBuffer.current = '';
    setLiveText('');
    setTruncated(false);
    setHistory(null);
    setNoEarlier(false);
    setLoading(false);
    setError(undefined);
    setStatus('connecting');
    let active = true;
    let ended = false;
    let frame = 0;
    function report(problem: unknown) {
      if (active) {
        setError(localizedError(problem));
        setStatus('error');
      }
    }
    const unsubscribe = bridge.onContainerLogEvent((event) => {
      if (!active || event.id !== id) return;
      if (event.type === 'data') {
        setStatus('live');
        let text = liveBuffer.current + event.data;
        if (text.length > liveCharacterLimit) {
          let start = text.length - liveCharacterLimit;
          const newline = text.indexOf('\n', start);
          if (newline >= 0 && newline < start + 8192) start = newline + 1;
          if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++;
          text = text.slice(start);
          setTruncated(true);
        }
        liveBuffer.current = text;
        setLiveText(text);
        frame = window.requestAnimationFrame(() => {
          if (active) void bridge.resumeContainerLogs(id).then(unwrap).catch(report);
        });
      } else if (event.type === 'end') {
        ended = true;
        setStatus('ended');
      } else {
        ended = true;
        setStatus('error');
        setError({ key: 'errorContainerLogs', parameters: { detail: event.detail } });
      }
    });
    void bridge.startContainerLogs(id, container.id).then(unwrap).then(() => {
      if (active && !ended) setStatus('live');
    }).catch(report);
    return () => {
      active = false;
      if (sessionId.current === id) sessionId.current = 0;
      unsubscribe();
      window.cancelAnimationFrame(frame);
      void bridge.closeContainerLogs(id).then(unwrap).catch((problem: unknown) => console.error('Unable to close container logs:', problem));
    };
  }, [bridge, container.id, generation]);

  useLayoutEffect(() => {
    if (viewport.current && !history && autoScroll) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [liveText, history, autoScroll]);

  async function loadEarlier() {
    const id = sessionId.current;
    setError(undefined);
    let cursor = history?.cursor ?? null;
    if (!history) {
      try {
        cursor = firstContainerLogCursor(liveBuffer.current);
      } catch (problem) {
        setError({ key: 'errorContainerLogs', parameters: { detail: errorDetail(problem) } });
        return;
      }
    }
    if (!cursor) {
      setNoEarlier(true);
      return;
    }
    setLoading(true);
    try {
      const page = unwrap(await bridge.previousContainerLogs(id, cursor));
      if (id !== sessionId.current) return;
      if (page.text) {
        setHistory(page);
        if (viewport.current) viewport.current.scrollTop = 0;
      }
      setNoEarlier(!page.hasMore);
    } catch (problem) {
      if (id === sessionId.current) setError(localizedError(problem));
    } finally {
      if (id === sessionId.current) setLoading(false);
    }
  }

  return <div className="dialog-backdrop" onKeyDown={(event) => dialogKeys(event, onClose)}>
    <div className="confirm-dialog container-logs-dialog" role="dialog" aria-modal="true" aria-labelledby="container-logs-title" aria-describedby="container-logs-description">
      <h2 id="container-logs-title">{t('containerLogsTitle', { name: container.name })}</h2>
      <p id="container-logs-description">{t('containerLogsDescription')}</p>
      <div className="container-logs-toolbar">
        <button type="button" className="button" disabled={loading || noEarlier || status === 'connecting' || !liveText}
          onClick={() => void loadEarlier()}>{t(loading ? 'containerLogsLoadingEarlier' : 'containerLogsEarlier')}</button>
        {history && <button type="button" className="button" disabled={loading} onClick={() => {
          setHistory(null);
          setNoEarlier(false);
          setAutoScroll(true);
        }}>{t('containerLogsReturnLive')}</button>}
        {!history && <label><input type="checkbox" checked={autoScroll} onChange={(event) => setAutoScroll(event.currentTarget.checked)} /> {t('containerLogsAutoScroll')}</label>}
        {(status === 'ended' || status === 'error') && <button type="button" className="button" onClick={() => setGeneration((value) => value + 1)}>{t('containerLogsReconnect')}</button>}
      </div>
      <div className="container-logs-status" role="status">
        {history ? t('containerLogsHistory') : status === 'connecting' ? t('containerLogsConnecting') : status === 'ended' ? t('containerLogsEnded') : status === 'live' ? t('containerLogsLive') : ''}
        {noEarlier && <span> {t('containerLogsNoEarlier')}</span>}
        {!history && truncated && <span> {t('containerLogsTruncated')}</span>}
      </div>
      {error && <div className="create-error" role="alert">{t(error.key, error.parameters)}</div>}
      <pre ref={viewport} className="container-logs-output" tabIndex={0} aria-label={t('containerLogsTitle', { name: container.name })}
        onScroll={(event) => {
          if (history) return;
          const element = event.currentTarget;
          if (element.scrollHeight - element.scrollTop - element.clientHeight > 8) setAutoScroll(false);
        }}>{history ? history.text : liveText || (status === 'connecting' ? '' : t('containerLogsEmpty'))}</pre>
      <div className="dialog-actions"><button type="button" className="button button-primary" autoFocus onClick={onClose}>{t('close')}</button></div>
    </div>
  </div>;
}
