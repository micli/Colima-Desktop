// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
export function stopOnQuitEnabled(read: () => boolean): boolean {
  try {
    return read();
  } catch (error) {
    console.error('Unable to read the stop-on-quit preference; quitting without stopping instances:', error);
    return false;
  }
}

export function createQuitHandler(options: {
  enabled(): boolean;
  busy(): boolean;
  busyError(): Error;
  setBusy(value: boolean): void;
  stopAll(): Promise<void>;
  showError(error: unknown): void;
  quit(): void;
}) {
  let stopping = false;
  let finished = false;

  function handle(event: { preventDefault(): void }): boolean {
    if (finished) return false;
    if (stopping) {
      event.preventDefault();
      return true;
    }
    try {
      if (!options.enabled()) return false;
      if (options.busy()) throw options.busyError();
    } catch (error) {
      event.preventDefault();
      options.showError(error);
      return true;
    }
    event.preventDefault();
    stopping = true;
    options.setBusy(true);
    void options.stopAll().then(() => {
      finished = true;
      options.quit();
    }).catch((error: unknown) => {
      stopping = false;
      options.setBusy(false);
      options.showError(error);
    });
    return true;
  }

  return { handle, isStopping: () => stopping && !finished };
}
