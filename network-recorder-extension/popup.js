const statusDot = document.getElementById('statusDot');
const timerEl = document.getElementById('timer');
const requestCountEl = document.getElementById('requestCount');
const tabCountEl = document.getElementById('tabCount');
const scopeSelect = document.getElementById('scopeSelect');
const filterSelect = document.getElementById('filterSelect');
const formatSelect = document.getElementById('formatSelect');
const toggleBtn = document.getElementById('toggleBtn');
const messageBox = document.getElementById('messageBox');
const recentSection = document.getElementById('recentSection');
const recentList = document.getElementById('recentList');

let currentStatus = null;
let pollInterval = null;

function showMessage(text, type = 'info') {
  if (!text) {
    messageBox.className = 'message hidden';
    messageBox.textContent = '';
    return;
  }
  messageBox.className = `message ${type}`;
  messageBox.textContent = text;
}

function formatElapsed(startedAt) {
  if (!startedAt) return '00:00';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function renderStatus(status) {
  currentStatus = status;
  const recording = Boolean(status.isRecording);

  statusDot.classList.toggle('recording', recording);
  timerEl.textContent = recording ? formatElapsed(status.startedAt) : '00:00';
  requestCountEl.textContent = String(status.requestCount ?? 0);
  tabCountEl.textContent = String(status.attachedTabCount ?? 0);

  scopeSelect.disabled = recording;
  filterSelect.disabled = recording;
  formatSelect.disabled = recording;

  if (recording) {
    scopeSelect.value = status.scope || 'active';
    filterSelect.value = status.filter || 'all';
    formatSelect.value = status.format || 'json';
    toggleBtn.textContent = '停止录制并自动导出';
    toggleBtn.className = 'btn btn-stop';
  } else {
    toggleBtn.textContent = '开始录制';
    toggleBtn.className = 'btn btn-start';
  }

  const recent = Array.isArray(status.recent) ? status.recent : [];
  if (recent.length > 0) {
    recentSection.classList.remove('hidden');
    recentList.innerHTML = '';
    for (const item of recent) {
      const li = document.createElement('li');
      li.className = 'recent-item';

      const methodSpan = document.createElement('span');
      methodSpan.className = 'method';
      methodSpan.textContent = item.method;

      const codeSpan = document.createElement('span');
      const codeNum = Number(item.status);
      let codeClass = 'code';
      if (codeNum >= 200 && codeNum < 400) codeClass += ' ok';
      else if (codeNum >= 400 || item.status === 'ERR') codeClass += ' err';
      codeSpan.className = codeClass;
      codeSpan.textContent = String(item.status);

      const urlSpan = document.createElement('span');
      urlSpan.className = 'url';
      urlSpan.title = item.url;
      urlSpan.textContent = item.url;

      li.appendChild(methodSpan);
      li.appendChild(codeSpan);
      li.appendChild(urlSpan);
      recentList.appendChild(li);
    }
  } else {
    recentSection.classList.add('hidden');
  }
}

async function loadSavedPrefs() {
  try {
    const saved = await chrome.storage.local.get(['scope', 'filter', 'format']);
    if (saved.scope) scopeSelect.value = saved.scope;
    if (saved.filter) filterSelect.value = saved.filter;
    if (saved.format) formatSelect.value = saved.format;
  } catch {
    // ignore
  }
}

function savePrefs() {
  chrome.storage.local
    .set({
      scope: scopeSelect.value,
      filter: filterSelect.value,
      format: formatSelect.value
    })
    .catch(() => {});
}

scopeSelect.addEventListener('change', savePrefs);
filterSelect.addEventListener('change', savePrefs);
formatSelect.addEventListener('change', savePrefs);

async function fetchStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    if (res?.ok && res.status) {
      renderStatus(res.status);
    }
  } catch (err) {
    showMessage(err?.message || '无法连接后台服务', 'error');
  }
}

toggleBtn.addEventListener('click', async () => {
  toggleBtn.disabled = true;
  showMessage('');

  try {
    if (!currentStatus?.isRecording) {
      savePrefs();
      const res = await chrome.runtime.sendMessage({
        type: 'START_RECORDING',
        options: {
          scope: scopeSelect.value,
          filter: filterSelect.value,
          format: formatSelect.value
        }
      });
      if (!res?.ok) {
        showMessage(res?.error || '开始录制失败', 'error');
      } else {
        renderStatus(res.status);
        showMessage(`已开始录制（监听 ${res.attachedCount} 个标签页）`, 'info');
      }
    } else {
      toggleBtn.textContent = '正在导出...';
      const res = await chrome.runtime.sendMessage({ type: 'STOP_RECORDING' });
      if (!res?.ok) {
        showMessage(res?.error || '停止导出失败', 'error');
      } else {
        renderStatus(res.status);
        showMessage(
          `已停止并自动下载：${res.filename}（共 ${res.totalRequests} 条请求）`,
          'info'
        );
      }
    }
  } catch (err) {
    showMessage(err?.message || '操作失败', 'error');
  } finally {
    toggleBtn.disabled = false;
  }
});

(async function init() {
  await loadSavedPrefs();
  await fetchStatus();
  if (currentStatus && !currentStatus.isRecording && currentStatus.lastExport) {
    const { filename, totalRequests } = currentStatus.lastExport;
    showMessage(`上次导出：${filename}（共 ${totalRequests} 条）`, 'info');
  }
  pollInterval = setInterval(fetchStatus, 1000);
})();

window.addEventListener('unload', () => {
  if (pollInterval) clearInterval(pollInterval);
});
