// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot

/** Published user manuals. The renderer may display these URLs, but only the main process opens them. */
export const userManualLanguages = ['en', 'zh-CN'] as const;
export type UserManualLanguage = (typeof userManualLanguages)[number];

export const userManualUrls: Record<UserManualLanguage, string> = {
  en: 'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.md',
  'zh-CN': 'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.zh-CN.md'
};

export function isUserManualLanguage(value: unknown): value is UserManualLanguage {
  return userManualLanguages.some((language) => language === value);
}
