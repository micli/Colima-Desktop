// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useLayoutEffect, useState } from 'react';
import { errorDetail } from '../../../errors';
import { resolveLocale } from '../../../i18n';
import type { DesktopBridge, DesktopTheme, LocalizedMessage } from '../../../types';
import { initialLanguage, initialTheme, languageStorageKey, message, themeStorageKey } from './model';

/**
 * Language and theme. Both are stored in the renderer and then pushed to the
 * main process so the native menu and window theme follow the same choice.
 * A storage failure still applies the choice for this session and surfaces a
 * preference error instead of blocking the rest of the desktop.
 */
export function usePreferences(bridge: DesktopBridge | undefined) {
  const [language, setLanguage] = useState(initialLanguage);
  const [theme, setTheme] = useState(initialTheme);
  const [themeError, setThemeError] = useState<LocalizedMessage | null>(null);
  const [menuError, setMenuError] = useState<LocalizedMessage | null>(null);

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

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.setTheme(theme.value).then(() => {
      if (active) setThemeError(null);
    }).catch((error: unknown) => {
      if (active) setThemeError(message('errorThemePreference', { detail: errorDetail(error) }));
    });
    return () => { active = false; };
  }, [bridge, theme.value]);

  function changeLanguage(value: string) {
    const locale = resolveLocale(value);
    try {
      window.localStorage.setItem(languageStorageKey, locale);
      setLanguage({ locale, error: null });
    } catch (error) {
      setLanguage({ locale, error: message('errorPreference', { detail: errorDetail(error) }) });
    }
  }

  function changeTheme(value: DesktopTheme) {
    try {
      window.localStorage.setItem(themeStorageKey, value);
      setTheme({ value, error: null });
    } catch (error) {
      setTheme({ value, error: message('errorThemePreference', { detail: errorDetail(error) }) });
    }
  }

  return {
    locale: language.locale,
    theme: theme.value,
    languageError: language.error,
    menuError,
    themeError,
    savedThemeError: theme.error,
    changeLanguage,
    changeTheme
  };
}
