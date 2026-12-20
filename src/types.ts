import type { Locale, TranslationKey, TranslationParameters } from './i18n';

export interface LocalizedMessage {
  key: TranslationKey;
  parameters: TranslationParameters;
}

export interface ColimaInstance {
  name: string;
  status?: unknown;
  arch?: unknown;
  cpus?: unknown;
  memory?: unknown;
  disk?: unknown;
  runtime?: unknown;
}

export interface ColimaSnapshot {
  instances: ColimaInstance[];
  version: string;
}

export type ColimaAction = 'start' | 'stop';

export type ColimaResult<T> =
  | { value: T; error?: never }
  | { value?: never; error: LocalizedMessage };

export interface DesktopBridge {
  platform: string;
  snapshot(): Promise<ColimaResult<ColimaSnapshot>>;
  perform(action: ColimaAction, profile: string): Promise<ColimaResult<void>>;
  setLocale(locale: Locale): Promise<void>;
  openInstallGuide(): Promise<void>;
}
