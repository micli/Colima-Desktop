import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorDetail } from '../errors';
import { resolveLocale } from '../i18n';
import type { Locale, TranslationKey, TranslationParameters } from '../i18n';
import type { ColimaAction, ColimaResult, ColimaSnapshot, DesktopBridge, LocalizedMessage } from '../types';

const languageStorageKey = 'colima-desktop-language';

function message(key: TranslationKey, parameters: TranslationParameters = {}): LocalizedMessage {
  return { key, parameters };
}

class LocalizedError extends Error {
  constructor(readonly localizedMessage: LocalizedMessage) {
    super(localizedMessage.key);
  }
}

function errorMessage(error: unknown): LocalizedMessage {
  return error instanceof LocalizedError
    ? error.localizedMessage
    : message('errorUnexpected', { detail: errorDetail(error) });
}

function unwrap<T>(result: ColimaResult<T>): T {
  if (result.error) throw new LocalizedError(result.error);
  return result.value;
}

function initialLanguage(): { locale: Locale; error: LocalizedMessage | null } {
  try {
    const saved = window.localStorage.getItem(languageStorageKey);
    return { locale: resolveLocale(saved || navigator.language), error: null };
  } catch (error) {
    return {
      locale: resolveLocale(navigator.language),
      error: message('errorPreference', { detail: errorDetail(error) })
    };
  }
}

export function useDesktop(bridge: DesktopBridge | undefined) {
  const [language, setLanguage] = useState(initialLanguage);
  const [snapshot, setSnapshot] = useState<ColimaSnapshot | null>(null);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [actionError, setActionError] = useState<LocalizedMessage | null>(null);
  const [menuError, setMenuError] = useState<LocalizedMessage | null>(null);
  const [notice, setNotice] = useState<LocalizedMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      const current = unwrap(await bridge.snapshot());
      if (!mountedRef.current || request !== requestRef.current) return;
      setSnapshot(current);
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || request !== requestRef.current) return;
      setSnapshot(null);
      setLoadError(errorMessage(error));
    }
  }, [bridge]);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      if (!busyRef.current) void refresh();
    }, 30_000);
    return () => {
      mountedRef.current = false;
      requestRef.current++;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useLayoutEffect(() => {
    document.documentElement.lang = language.locale;
  }, [language.locale]);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.setLocale(language.locale).then(() => {
      if (active) setMenuError(null);
    }).catch((error: unknown) => {
      if (active) setMenuError(message('errorMenu', { detail: errorDetail(error) }));
    });
    return () => { active = false; };
  }, [bridge, language.locale]);

  function changeLanguage(value: string) {
    const locale = resolveLocale(value);
    try {
      window.localStorage.setItem(languageStorageKey, locale);
      setLanguage({ locale, error: null });
    } catch (error) {
      setLanguage({ locale, error: message('errorPreference', { detail: errorDetail(error) }) });
    }
  }

  async function perform(action: ColimaAction, profile: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    setNotice(message(action === 'start' ? 'starting' : 'stopping', { name: profile }));
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      unwrap(await bridge.perform(action, profile));
      if (mountedRef.current) setNotice(message(action === 'start' ? 'started' : 'stoppedNotice', { name: profile }));
    } catch (error) {
      if (mountedRef.current) {
        setNotice(null);
        setActionError(errorMessage(error));
      }
    } finally {
      await refresh();
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  function refreshFromUser() {
    setActionError(null);
    setNotice(null);
    void refresh();
  }

  async function openInstallGuide() {
    try {
      if (!bridge) throw new LocalizedError(message('errorBridge'));
      await bridge.openInstallGuide();
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof LocalizedError
          ? error.localizedMessage
          : message('errorGuide', { detail: errorDetail(error) }));
      }
    }
  }

  return {
    locale: language.locale,
    snapshot,
    loadError,
    errors: [loadError, actionError, language.error, menuError].filter((error) => error !== null),
    notice,
    busy,
    search,
    changeLanguage,
    setSearch,
    perform,
    refresh: refreshFromUser,
    openInstallGuide
  };
}
