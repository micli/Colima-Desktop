// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { DesktopBridge, LocalizedMessage } from '../../types';
import { BridgeError, localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;

export function HubAccount({ t, bridge, account, accountError, onAccount, onClose }: {
  t: Translate;
  bridge: DesktopBridge | undefined;
  account: string | null;
  accountError: LocalizedMessage | null;
  onAccount(account: string | null): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<LocalizedMessage | null>(accountError);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      if (element.open) element.close();
      window.requestAnimationFrame(() => {
        if (previous?.isConnected) previous.focus();
        else document.querySelector<HTMLButtonElement>('#open-hub-account')?.focus();
      });
    };
  }, []);

  useEffect(() => {
    if (!bridge) return;
    const unsubscribe = bridge.onHubLoginEvent((event) => {
      if (event.type === 'code') setCode(event.code);
      else if (event.type === 'complete') {
        onAccount(event.account);
        onClose();
      } else {
        setWaiting(false);
        setCode('');
        setError(event.error);
      }
    });
    return () => {
      unsubscribe();
      void bridge.cancelHubLogin().then((result) => {
        if (result.error) console.error('Unable to cancel Docker Hub login:', result.error.key);
      }).catch((error: unknown) => console.error('Unable to cancel Docker Hub login:', error));
    };
  }, [bridge]);

  async function submit(signOut: boolean) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      if (!bridge) throw new BridgeError({ key: 'errorBridge', parameters: {} });
      if (signOut) {
        unwrap(await bridge.hubLogout());
        onAccount(null);
        onClose();
      } else {
        setWaiting(true);
        setCode('');
        unwrap(await bridge.startHubLogin());
      }
    } catch (reason) {
      setWaiting(false);
      setError(localizedError(reason));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  return <dialog ref={dialog} className="confirm-dialog hub-account-dialog" aria-modal="true" aria-labelledby="hub-account-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <h2 id="hub-account-title">{t('hubAccount')}</h2>
    {error && <div className="notice notice-error hub-dialog-error" role="alert">{t(error.key, error.parameters)}</div>}
    {account ? <>
      <p>{t('hubSignedIn', { name: account })}</p>
      <div className="dialog-actions">
        <button type="button" className="button" disabled={pending} onClick={onClose}>{t('close')}</button>
        <button type="button" className="button" disabled={pending} onClick={() => void submit(true)}>{t('hubSignOut')}</button>
      </div>
    </> : <>
      <p>{t('hubLoginHint')}</p>
      <p>{t('hubLoginTokenNotice')}</p>
      {waiting && <div role="status" className="hub-login-status">
        <p>{t(code ? 'hubLoginWaiting' : 'hubLoginStarting')}</p>
        {code && <p>{t('hubLoginCode', { code })}</p>}
      </div>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>{t('cancel')}</button>
        <button type="button" className="button button-primary" disabled={pending || waiting} onClick={() => void submit(false)}>{t('hubSignIn')}</button>
      </div>
    </>}
  </dialog>;
}
