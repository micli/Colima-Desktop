// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import { terminalSessionLimit } from '../../types';
import type { ColimaResult, ContainerSummary, DesktopBridge, LocalizedMessage, TerminalTarget } from '../../types';
import { Icon } from './icons';
import { localizedError, unwrap } from './uiUtils';

type Translate = (key: TranslationKey, parameters?: TranslationParameters) => string;
type Session = { id: number; target: TerminalTarget; name?: string };

export function useTerminalPanel(profile: string) {
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<number>();
  const nextId = useRef(0);
  const canAdd = sessions.length < terminalSessionLimit;

  function add(container?: ContainerSummary) {
    const id = ++nextId.current;
    const target: TerminalTarget = container ? { kind: 'container', containerId: container.id, profile } : { kind: 'local' };
    setSessions((previous) => [...previous, { id, target, name: container?.name }]);
    setActive(id);
    setOpen(true);
  }

  function toggle() {
    if (!open && !sessions.length) add();
    else setOpen(!open);
  }

  function close(id: number) {
    const index = sessions.findIndex((session) => session.id === id);
    setSessions((previous) => previous.filter((session) => session.id !== id));
    if (active === id) setActive((sessions[index + 1] ?? sessions[index - 1])?.id);
  }

  return { open, sessions, active, canAdd, add, toggle, close, select: setActive };
}

function TerminalSession({ session, visible, bridge, t, label }: {
  session: Session;
  visible: boolean;
  bridge: DesktopBridge;
  t: Translate;
  label: string;
}) {
  const { id, target } = session;
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useRef<{ terminal: Terminal; search: SearchAddon }>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<LocalizedMessage>();
  const [exit, setExit] = useState<{ exitCode: number; signal?: number }>();
  const [selected, setSelected] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [noMatches, setNoMatches] = useState(false);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: 'Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      scrollback: 5000
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(search);
    terminal.parser.registerOscHandler(8, () => true);
    terminal.open(element);
    controls.current = { terminal, search };

    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    function updateTheme() {
      terminal.options.theme = colorScheme.matches
        ? { background: '#181d27', foreground: '#e0e6f1', cursor: '#e0e6f1', selectionBackground: '#324b79' }
        : { background: '#ffffff', foreground: '#242d3e', cursor: '#242d3e', selectionBackground: '#c9dcff',
          black: '#242d3e', white: '#516077', yellow: '#846000', brightWhite: '#242d3e', brightYellow: '#846000' };
    }
    updateTheme();
    colorScheme.addEventListener('change', updateTheme);

    function fitVisible() {
      if (element && element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    }
    fitVisible();
    const observer = new ResizeObserver(fitVisible);
    observer.observe(element);

    let live = true;
    let running = false;
    let exited = false;
    function report(error: unknown) {
      if (live) setError(localizedError(error));
    }
    function send(operation: Promise<ColimaResult<void>>) {
      void operation.then(unwrap).catch(report);
    }
    terminal.onResize((size) => {
      if (running) send(bridge.resizeTerminal(id, size));
    });
    terminal.onSelectionChange(() => setSelected(terminal.hasSelection()));
    terminal.attachCustomKeyEventHandler((event) => {
      const modifier = bridge.platform === 'darwin' ? event.metaKey : event.ctrlKey && event.shiftKey;
      if (event.type === 'keydown' && modifier && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setSearchOpen(true);
        searchInput.current?.focus();
        return false;
      }
      if (modifier && event.key.toLowerCase() === 'c' && terminal.hasSelection()) {
        if (event.type === 'keydown') {
          event.preventDefault();
          void navigator.clipboard.writeText(terminal.getSelection()).catch(report);
        }
        return false;
      }
      return true;
    });
    const unsubscribe = bridge.onTerminalEvent((event) => {
      if (event.id !== id) return;
      if (event.type === 'output') {
        terminal.write(event.data, () => {
          if (live && !exited) send(bridge.resumeTerminal(id));
        });
      } else {
        exited = true;
        running = false;
        terminal.options.disableStdin = true;
        setExit(event);
      }
    });
    const starting = bridge.startTerminal(id, target, { cols: terminal.cols, rows: terminal.rows }).then(unwrap);
    void starting.then(() => {
      if (!live || exited) return;
      running = true;
      send(bridge.resizeTerminal(id, { cols: terminal.cols, rows: terminal.rows }));
    }).catch(report);
    terminal.onData((data) => {
      void starting.then(() => {
        if (!live || !running) return;
        for (let offset = 0; offset < data.length;) {
          let end = Math.min(offset + 64 * 1024, data.length);
          // Keep UTF-16 surrogate pairs together when sending large pastes.
          if (end < data.length && data.charCodeAt(end - 1) >= 0xd800 && data.charCodeAt(end - 1) <= 0xdbff) end--;
          send(bridge.writeTerminal(id, data.slice(offset, end)));
          offset = end;
        }
      }, report);
    });

    return () => {
      live = false;
      unsubscribe();
      observer.disconnect();
      colorScheme.removeEventListener('change', updateTheme);
      terminal.dispose();
      controls.current = null;
      void starting.then(
        () => bridge.closeTerminal(id).then(unwrap).catch((error: unknown) => console.error('Unable to close terminal:', error)),
        () => {} // A failed launch did not create a session.
      );
    };
  }, [bridge, id, target]);

  useEffect(() => {
    if (visible) (searchInput.current ?? controls.current?.terminal)?.focus();
  }, [visible]);

  useEffect(() => {
    if (controls.current?.terminal.textarea) controls.current.terminal.textarea.setAttribute('aria-label', label);
  }, [label]);

  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);

  function find(previous: boolean) {
    const addon = controls.current?.search;
    const query = searchInput.current?.value ?? '';
    setNoMatches(!!query && (previous ? !addon?.findPrevious(query) : !addon?.findNext(query)));
  }

  function closeSearch() {
    setSearchOpen(false);
    setNoMatches(false);
    controls.current?.search.clearDecorations();
    controls.current?.terminal.clearSelection();
    controls.current?.terminal.focus();
  }

  return <div id={`terminal-session-${id}`} className="terminal-session" hidden={!visible} role="group" aria-label={label}>
    {error && <p className="terminal-error" role="alert">{t(error.key, error.parameters)}</p>}
    {exit && <p className="terminal-exit" role="status">{exit.signal ? t('terminalSignal', { signal: exit.signal })
      : target.kind === 'container' && exit.exitCode !== 0 ? t('terminalContainerExit', { code: exit.exitCode })
      : t('terminalExit', { code: exit.exitCode })}</p>}
    <div className="terminal-body">
      <div className="terminal-viewport" ref={viewport} />
      <div className="terminal-tools">
        <button type="button" className="terminal-button" title={t('terminalSearch')} aria-label={t('terminalSearch')} aria-expanded={searchOpen}
          onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}><Icon name="search" /></button>
        <button type="button" className="terminal-button" title={t('terminalCopy')} aria-label={t('terminalCopy')} disabled={!selected} onClick={() => {
          const selection = controls.current?.terminal.getSelection();
          if (selection) void navigator.clipboard.writeText(selection).catch((error: unknown) => setError(localizedError(error)));
        }}><Icon name="copy" /></button>
        <button type="button" className="terminal-button" title={t('terminalClear')} aria-label={t('terminalClear')} onClick={() => {
          controls.current?.terminal.clear();
          controls.current?.terminal.focus();
        }}><Icon name="trash" /></button>
      </div>
      {searchOpen && <form className="terminal-search" onSubmit={(event) => { event.preventDefault(); find(false); }} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); closeSearch(); }
        if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); find(true); }
      }}>
        <input ref={searchInput} type="search" aria-label={t('terminalSearch')} placeholder={t('terminalSearch')} onChange={() => find(false)} />
        {noMatches && <span role="status">{t('terminalNoMatches')}</span>}
        <button type="button" className="terminal-button" aria-label={t('terminalPrevious')} title={t('terminalPrevious')} onClick={() => find(true)}><Icon name="sortAscending" /></button>
        <button type="submit" className="terminal-button" aria-label={t('terminalNext')} title={t('terminalNext')}><Icon name="sortDescending" /></button>
        <button type="button" className="terminal-button" aria-label={t('close')} title={t('close')} onClick={closeSearch}><Icon name="close" /></button>
      </form>}
    </div>
  </div>;
}

export function TerminalPanel({ panel, bridge, visible, t, hide }: {
  panel: ReturnType<typeof useTerminalPanel>;
  bridge: DesktopBridge;
  visible: boolean;
  t: Translate;
  hide(): void;
}) {
  const label = (session: Session) => session.target.kind === 'container'
    ? t('terminalContainerProfile', { name: session.name ?? session.target.containerId, profile: session.target.profile })
    : t('terminalLocal');

  return <section id="terminal-panel" className="terminal-panel" hidden={!visible} aria-labelledby="terminal-heading">
    <div className="terminal-header">
      <h2 id="terminal-heading"><Icon name="terminal" />{t('terminal')}</h2>
      <button type="button" className="terminal-button" disabled={!panel.canAdd} aria-label={t('terminalNew')} title={t('terminalNew')} onClick={() => panel.add()}><Icon name="plus" /></button>
      <button type="button" className="terminal-button" aria-label={t('terminalHide')} title={t('terminalHide')} onClick={hide}><Icon name="chevronDown" /></button>
    </div>
    <div className="terminal-workspace">
      {panel.sessions.map((session) => <TerminalSession key={session.id} session={session} visible={visible && panel.active === session.id}
        bridge={bridge} t={t} label={label(session)} />)}
      {!panel.sessions.length && <p className="terminal-empty">{t('terminalEmpty')}</p>}
      {!!panel.sessions.length && <ul className="terminal-sessions" aria-label={t('terminalSessions')}>
        {panel.sessions.map((session) => <li key={session.id}>
          <button type="button" className="terminal-session-name" aria-controls={`terminal-session-${session.id}`} aria-pressed={panel.active === session.id} title={label(session)}
            onClick={() => panel.select(session.id)}>{label(session)} <small>#{session.id}</small></button>
          <button type="button" className="terminal-button" aria-label={t('terminalClose', { name: label(session), id: session.id })} title={t('close')}
            onClick={() => panel.close(session.id)}><Icon name="close" /></button>
        </li>)}
      </ul>}
    </div>
  </section>;
}
