const desktopBridge = window.desktop;
const state = {
  instances: null,
  version: '',
  loadError: '',
  actionError: '',
  notice: '',
  busy: false,
  request: 0
};

const elements = {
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

function bytes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  if (value === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${Number((value / 1024 ** unit).toFixed(1))} ${units[unit]}`;
}

function cell(row, value, className) {
  const item = document.createElement('td');
  item.textContent = value;
  if (className) item.className = className;
  row.append(item);
  return item;
}

function emptyRow(message) {
  const row = document.createElement('tr');
  const item = cell(row, message, 'empty-state');
  item.colSpan = 8;
  elements.rows.append(row);
}

function render() {
  const instances = state.instances;
  const running = instances ? instances.filter((item) => item.status === 'Running').length : null;
  const defaultInstance = instances && instances.find((item) => item.name === 'default');
  const defaultCanStart = !defaultInstance || defaultInstance.status === 'Stopped';
  const error = state.actionError || state.loadError;

  elements.total.textContent = instances ? String(instances.length) : '—';
  elements.running.textContent = running === null ? '—' : String(running);
  elements.cpu.textContent = instances && instances.every((item) => typeof item.cpus === 'number' && Number.isFinite(item.cpus))
    ? String(instances.reduce((sum, item) => sum + item.cpus, 0))
    : '—';
  elements.startDefault.disabled = !instances || !defaultCanStart || state.busy;
  elements.startDefault.querySelector('span').textContent = state.busy ? '操作进行中…' : '启动默认实例';
  elements.notice.hidden = !state.notice;
  elements.notice.textContent = state.notice;
  elements.error.hidden = !error;
  elements.errorText.textContent = error;
  elements.footerStatus.textContent = state.loadError ? 'Colima 状态不可用' : instances ? `${running} 个实例运行中` : '正在连接 Colima';
  elements.statusDot.className = `status-dot${state.loadError ? ' error' : running ? ' running' : ''}`;
  elements.footerVersion.textContent = state.version || 'Colima Desktop · Preview';

  elements.rows.replaceChildren();
  if (!instances) {
    emptyRow(error ? '无法读取实例，请解决上方问题后刷新。' : '正在读取 Colima 状态…');
    elements.count.textContent = error ? '实例列表不可用' : '正在读取实例';
    return;
  }

  const query = elements.search.value.trim().toLocaleLowerCase();
  const filtered = instances.filter((item) => item.name.toLocaleLowerCase().includes(query));
  if (filtered.length === 0) {
    emptyRow(query ? '没有找到匹配的实例。' : '还没有实例。启动默认实例以开始使用。');
  }

  for (const instance of filtered) {
    const row = document.createElement('tr');
    cell(row, instance.name, 'instance-name');
    const status = cell(row, '');
    const statusLabel = document.createElement('span');
    statusLabel.className = 'status';
    const dot = document.createElement('span');
    dot.className = `status-dot${instance.status === 'Running' ? ' running' : ''}`;
    statusLabel.append(dot, document.createTextNode(
      instance.status === 'Running' ? '运行中' : instance.status === 'Stopped' ? '已停止' : instance.status || '未知'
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
      button.textContent = action === 'start' ? '启动' : '停止';
      button.setAttribute('aria-label', `${button.textContent} ${instance.name}`);
      button.disabled = state.busy;
      button.addEventListener('click', () => perform(action, instance.name));
      actions.append(button);
    } else {
      actions.textContent = '—';
    }
    elements.rows.append(row);
  }
  elements.count.textContent = `显示 ${filtered.length} / ${instances.length} 个实例`;
}

async function refresh() {
  const request = ++state.request;
  try {
    if (!desktopBridge) throw new Error('桌面应用连接不可用，请通过 Electron 启动。');
    const snapshot = await desktopBridge.snapshot();
    if (request !== state.request) return;
    state.instances = snapshot.instances;
    state.version = snapshot.version;
    state.loadError = '';
  } catch (error) {
    if (request !== state.request) return;
    state.instances = null;
    state.version = '';
    state.loadError = error.message;
  }
  render();
}

async function perform(action, profile) {
  if (state.busy) return;
  state.busy = true;
  state.actionError = '';
  state.notice = `正在${action === 'start' ? '启动' : '停止'} ${profile}，这可能需要几分钟。`;
  render();
  try {
    await desktopBridge.perform(action, profile);
    state.notice = `${profile} 已${action === 'start' ? '启动' : '停止'}。`;
  } catch (error) {
    state.notice = '';
    state.actionError = error.message;
  }
  await refresh();
  state.busy = false;
  render();
}

elements.search.addEventListener('input', render);
elements.refresh.addEventListener('click', () => {
  state.actionError = '';
  state.notice = '';
  refresh();
});
elements.startDefault.addEventListener('click', () => perform('start', 'default'));
document.querySelectorAll('.guide-button').forEach((button) => {
  button.addEventListener('click', async () => {
    try {
      if (!desktopBridge) throw new Error('桌面应用连接不可用，请通过 Electron 启动。');
      await desktopBridge.openInstallGuide();
    } catch (error) {
      state.actionError = `无法打开安装指南：${error.message}`;
      render();
    }
  });
});

refresh();
setInterval(() => {
  if (!state.busy) refresh();
}, 30_000);
