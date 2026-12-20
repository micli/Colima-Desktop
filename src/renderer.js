const desktopBridge = window.desktop;
const { resolveLocale, translate } = window.i18n;
const languageStorageKey = 'colima-desktop-language';
let savedLocale;
let preferenceError = null;

try {
  savedLocale = window.localStorage.getItem(languageStorageKey);
} catch (error) {
  preferenceError = { key: 'errorPreference', parameters: { detail: error.message } };
}

const state = {
  locale: resolveLocale(savedLocale || navigator.language),
  instances: null,
  version: '',
  loadError: null,
  actionError: null,
  preferenceError,
  menuError: null,
  notice: null,
  busy: false,
  request: 0
};

const elements = {
  language: document.querySelector('#language'),
  rows: document.querySelector('#instance-rows'),
  total: document.querySelector('#total-count'),
  running: document.querySelector('#running-count'),
  cpu: document.querySelector('#cpu-count'),
  search: document.querySelector('#search'),
  refresh: document.querySelector('#refresh'),
  startDefault: document.querySelector('#start-default'),
  count: document.querySelector('#table-count'),
  notice: document.querySelector('#notice'),
  error: document.querySelector('#error'),
  errorText: document.querySelector('#error-text'),
  footerStatus: document.querySelector('#footer-status'),
  footerVersion: document.querySelector('#footer-version'),
  statusDot: document.querySelector('#status-dot')
};

if (desktopBridge) document.body.dataset.platform = desktopBridge.platform;

class LocalizedError extends Error {
  constructor(message) {
    super(message.key);
    this.localizedMessage = message;
  }
}

function message(key, parameters = {}) {
  return { key, parameters };
}

function t(key, parameters) {
  return translate(state.locale, key, parameters);
}

function renderMessage(value) {
  return t(value.key, value.parameters);
}

function errorMessage(error) {
  if (error instanceof LocalizedError) return error.localizedMessage;
  return message('errorUnexpected', { detail: error.message || String(error) });
}

function unwrap(result) {
  if (result.error) throw new LocalizedError(result.error);
  return result.value;
}

function bytes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  if (value === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${new Intl.NumberFormat(state.locale, { maximumFractionDigits: 1 }).format(value / 1024 ** unit)} ${units[unit]}`;
}

function cell(row, value, className) {
  const item = document.createElement('td');
  item.textContent = value;
  if (className) item.className = className;
  row.append(item);
  return item;
}

function emptyRow(text) {
  const row = document.createElement('tr');
  const item = cell(row, text, 'empty-state');
  item.colSpan = 8;
  elements.rows.append(row);
}

function render() {
  document.documentElement.lang = state.locale;
  elements.language.value = state.locale;
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  for (const attribute of ['aria-label', 'placeholder', 'title']) {
    document.querySelectorAll(`[data-i18n-${attribute}]`).forEach((element) => {
      element.setAttribute(attribute, t(element.getAttribute(`data-i18n-${attribute}`)));
    });
  }

  const instances = state.instances;
  const running = instances ? instances.filter((item) => item.status === 'Running').length : null;
  const defaultInstance = instances && instances.find((item) => item.name === 'default');
  const defaultCanStart = !defaultInstance || defaultInstance.status === 'Stopped';
  const errors = [state.loadError, state.actionError, state.preferenceError, state.menuError].filter(Boolean);

  elements.total.textContent = instances ? String(instances.length) : '—';
  elements.running.textContent = running === null ? '—' : String(running);
  elements.cpu.textContent = instances && instances.every((item) => typeof item.cpus === 'number' && Number.isFinite(item.cpus))
    ? String(instances.reduce((sum, item) => sum + item.cpus, 0))
    : '—';
  elements.startDefault.disabled = !instances || !defaultCanStart || state.busy;
  elements.startDefault.querySelector('span').textContent = t(state.busy ? 'operationInProgress' : 'startDefault');
  elements.notice.hidden = !state.notice;
  elements.notice.textContent = state.notice ? renderMessage(state.notice) : '';
  elements.error.hidden = errors.length === 0;
  elements.errorText.textContent = errors.map(renderMessage).join(' ');
  elements.footerStatus.textContent = state.loadError
    ? t('statusUnavailable')
    : instances ? t('runningCount', { count: running }) : t('connecting');
  elements.statusDot.className = `status-dot${state.loadError ? ' error' : running ? ' running' : ''}`;
  elements.footerVersion.textContent = state.version || `Colima Desktop · ${t('preview')}`;

  elements.rows.replaceChildren();
  if (!instances) {
    emptyRow(t(state.loadError ? 'loadFailed' : 'loadingStatus'));
    elements.count.textContent = t(state.loadError ? 'instancesUnavailable' : 'loadingInstances');
    return;
  }

  const query = elements.search.value.trim().toLocaleLowerCase();
  const filtered = instances.filter((item) => item.name.toLocaleLowerCase().includes(query));
  if (filtered.length === 0) {
    emptyRow(t(query ? 'noMatches' : 'noInstances'));
  }

  for (const instance of filtered) {
    const row = document.createElement('tr');
    cell(row, instance.name, 'instance-name');
    const status = cell(row, '');
    const statusLabel = document.createElement('span');
    statusLabel.className = 'status';
    const dot = document.createElement('span');
    dot.className = `status-dot${instance.status === 'Running' ? ' running' : ''}`;
    const statusKeys = {
      Running: 'running', Stopped: 'stopped', Starting: 'statusStarting',
      Stopping: 'statusStopping', Broken: 'statusBroken', Unknown: 'unknown'
    };
    statusLabel.append(dot, document.createTextNode(
      Object.hasOwn(statusKeys, instance.status) ? t(statusKeys[instance.status]) : instance.status || t('unknown')
    ));
    status.append(statusLabel);
    cell(row, typeof instance.arch === 'string' && instance.arch || '—');
    cell(row, typeof instance.cpus === 'number' && Number.isFinite(instance.cpus) ? String(instance.cpus) : '—');
    cell(row, bytes(instance.memory));
    cell(row, bytes(instance.disk));
    cell(row, typeof instance.runtime === 'string' && instance.runtime || '—');
    const actions = cell(row, '');
    if (instance.status === 'Running' || instance.status === 'Stopped') {
      const action = instance.status === 'Running' ? 'stop' : 'start';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'row-action';
      button.textContent = t(action);
      button.setAttribute('aria-label', t('actionLabel', { action: t(action), name: instance.name }));
      button.disabled = state.busy;
      button.addEventListener('click', () => perform(action, instance.name));
      actions.append(button);
    } else {
      actions.textContent = '—';
    }
    elements.rows.append(row);
  }
  elements.count.textContent = t('shownCount', { shown: filtered.length, total: instances.length });
}

async function refresh() {
  const request = ++state.request;
  try {
    if (!desktopBridge) throw new LocalizedError(message('errorBridge'));
    const snapshot = unwrap(await desktopBridge.snapshot());
    if (request !== state.request) return;
    state.instances = snapshot.instances;
    state.version = snapshot.version;
    state.loadError = null;
  } catch (error) {
    if (request !== state.request) return;
    state.instances = null;
    state.version = '';
    state.loadError = errorMessage(error);
  }
  render();
}

async function perform(action, profile) {
  if (state.busy) return;
  state.busy = true;
  state.actionError = null;
  state.notice = message(action === 'start' ? 'starting' : 'stopping', { name: profile });
  render();
  try {
    unwrap(await desktopBridge.perform(action, profile));
    state.notice = message(action === 'start' ? 'started' : 'stoppedNotice', { name: profile });
  } catch (error) {
    state.notice = null;
    state.actionError = errorMessage(error);
  }
  await refresh();
  state.busy = false;
  render();
}

async function updateMenu() {
  if (!desktopBridge) return;
  const locale = state.locale;
  try {
    await desktopBridge.setLocale(locale);
    if (locale === state.locale) state.menuError = null;
  } catch (error) {
    if (locale === state.locale) state.menuError = message('errorMenu', { detail: error.message });
  }
  render();
}

elements.language.addEventListener('change', () => {
  state.locale = resolveLocale(elements.language.value);
  try {
    window.localStorage.setItem(languageStorageKey, state.locale);
    state.preferenceError = null;
  } catch (error) {
    state.preferenceError = message('errorPreference', { detail: error.message });
  }
  render();
  updateMenu();
});
elements.search.addEventListener('input', render);
elements.refresh.addEventListener('click', () => {
  state.actionError = null;
  state.notice = null;
  refresh();
});
elements.startDefault.addEventListener('click', () => perform('start', 'default'));
document.querySelectorAll('.guide-button').forEach((button) => {
  button.addEventListener('click', async () => {
    try {
      if (!desktopBridge) throw new LocalizedError(message('errorBridge'));
      await desktopBridge.openInstallGuide();
    } catch (error) {
      state.actionError = error instanceof LocalizedError
        ? error.localizedMessage
        : message('errorGuide', { detail: error.message });
      render();
    }
  });
});

render();
updateMenu();
refresh();
setInterval(() => {
  if (!state.busy) refresh();
}, 30_000);
