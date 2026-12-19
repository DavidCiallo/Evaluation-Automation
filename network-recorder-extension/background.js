const DEBUGGER_PROTOCOL_VERSION = '1.3';
const OFFSCREEN_PATH = 'offscreen.html';

const state = {
  isRecording: false,
  startedAt: null,
  scope: 'active', // 'active' | 'all'
  filter: 'all', // 'all' | 'xhr_fetch'
  format: 'json', // 'json' | 'har'
  attachedTabs: new Set(),
  // key: `${tabId}:${requestId}` -> current active record object
  activeRequests: new Map(),
  // ordered list of all captured records (including redirect hops)
  records: [],
  // pending async CDP body fetches
  pendingFetches: new Set(),
  lastExport: null,
  lastError: null
};

function isAttachableUrl(url) {
  return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
}

function shouldCaptureType(resourceType) {
  if (state.filter === 'xhr_fetch') {
    return resourceType === 'XHR' || resourceType === 'Fetch';
  }
  return true;
}

function makeKey(tabId, requestId) {
  return `${tabId}:${requestId}`;
}

function updateBadge() {
  if (!state.isRecording) {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
    return;
  }
  const count = state.records.length;
  const text = count > 999 ? '999+' : count > 0 ? String(count) : 'REC';
  chrome.action.setBadgeBackgroundColor({ color: '#dc2626' }).catch(() => {});
  chrome.action.setBadgeText({ text }).catch(() => {});
}

function sendCommand(tabId, method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

function attachToTab(tabId) {
  if (state.attachedTabs.has(tabId)) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION, async () => {
      if (chrome.runtime.lastError) {
        resolve(false);
        return;
      }
      state.attachedTabs.add(tabId);
      try {
        await sendCommand(tabId, 'Network.enable', {
          maxTotalBufferSize: 100 * 1024 * 1024,
          maxResourceBufferSize: 20 * 1024 * 1024,
          maxPostDataSize: 20 * 1024 * 1024
        });
        resolve(true);
      } catch (_err) {
        state.attachedTabs.delete(tabId);
        chrome.debugger.detach({ tabId }, () => {});
        resolve(false);
      }
    });
  });
}

function detachFromTab(tabId) {
  if (!state.attachedTabs.has(tabId)) {
    return Promise.resolve();
  }
  state.attachedTabs.delete(tabId);
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      // Ignore detach errors (e.g. tab already closed)
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function trackPending(promise) {
  state.pendingFetches.add(promise);
  promise.finally(() => {
    state.pendingFetches.delete(promise);
  });
  return promise;
}

function normalizeHeaders(headersObj) {
  if (!headersObj || typeof headersObj !== 'object') return {};
  return { ...headersObj };
}

function mergeHeaders(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  return { ...base, ...extra };
}

function handleDebuggerEvent(source, method, params) {
  if (!state.isRecording || !source.tabId) return;
  const tabId = source.tabId;

  if (method === 'Network.requestWillBeSent') {
    const resourceType = params.type || 'Other';
    if (!shouldCaptureType(resourceType)) {
      return;
    }

    const key = makeKey(tabId, params.requestId);

    // If this is a redirect, finalize the previous hop with redirectResponse
    if (params.redirectResponse && state.activeRequests.has(key)) {
      const prev = state.activeRequests.get(key);
      prev.response = {
        status: params.redirectResponse.status,
        statusText: params.redirectResponse.statusText,
        headers: normalizeHeaders(params.redirectResponse.headers),
        mimeType: params.redirectResponse.mimeType || '',
        protocol: params.redirectResponse.protocol || '',
        fromDiskCache: Boolean(params.redirectResponse.fromDiskCache),
        fromServiceWorker: Boolean(params.redirectResponse.fromServiceWorker),
        timing: params.redirectResponse.timing || null,
        body: null,
        base64Encoded: false,
        redirectedTo: params.request?.url || null
      };
      prev.status = 'redirected';
      prev.finishedAt = new Date().toISOString();
      if (typeof prev._startTimestamp === 'number' && typeof params.timestamp === 'number') {
        prev.durationMs = Math.max(0, Math.round((params.timestamp - prev._startTimestamp) * 1000));
      }
    }

    const req = params.request || {};
    const record = {
      index: state.records.length + 1,
      tabId,
      requestId: params.requestId,
      frameId: params.frameId || null,
      documentURL: params.documentURL || null,
      resourceType,
      startedAt: params.wallTime
        ? new Date(params.wallTime * 1000).toISOString()
        : new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      status: 'pending',
      initiator: params.initiator
        ? {
            type: params.initiator.type || null,
            url: params.initiator.url || null,
            lineNumber: params.initiator.lineNumber ?? null
          }
        : null,
      request: {
        url: req.url || '',
        method: req.method || 'GET',
        headers: normalizeHeaders(req.headers),
        postData: typeof req.postData === 'string' ? req.postData : null,
        hasPostData: Boolean(req.hasPostData)
      },
      response: null,
      error: null,
      _startTimestamp: typeof params.timestamp === 'number' ? params.timestamp : null
    };

    state.records.push(record);
    state.activeRequests.set(key, record);
    updateBadge();

    // Fetch full postData if Chrome indicated it was truncated or omitted
    if (req.hasPostData && (typeof req.postData !== 'string' || req.postData.length === 0)) {
      trackPending(
        sendCommand(tabId, 'Network.getRequestPostData', { requestId: params.requestId })
          .then((res) => {
            if (res && typeof res.postData === 'string') {
              record.request.postData = res.postData;
            }
          })
          .catch(() => {
            // Post data may be unavailable for certain requests
          })
      );
    }
    return;
  }

  if (method === 'Network.requestWillBeSentExtraInfo') {
    const key = makeKey(tabId, params.requestId);
    const record = state.activeRequests.get(key);
    if (record && params.headers) {
      record.request.headers = mergeHeaders(record.request.headers, params.headers);
    }
    return;
  }

  if (method === 'Network.responseReceived') {
    const key = makeKey(tabId, params.requestId);
    const record = state.activeRequests.get(key);
    if (!record) return;

    const resp = params.response || {};
    record.response = {
      status: resp.status,
      statusText: resp.statusText || '',
      headers: mergeHeaders(record.response?.headers || {}, resp.headers),
      mimeType: resp.mimeType || '',
      protocol: resp.protocol || '',
      remoteIPAddress: resp.remoteIPAddress || null,
      remotePort: resp.remotePort ?? null,
      fromDiskCache: Boolean(resp.fromDiskCache),
      fromServiceWorker: Boolean(resp.fromServiceWorker),
      timing: resp.timing || null,
      encodedDataLength: resp.encodedDataLength ?? null,
      body: null,
      base64Encoded: false,
      bodyError: null
    };
    return;
  }

  if (method === 'Network.responseReceivedExtraInfo') {
    const key = makeKey(tabId, params.requestId);
    const record = state.activeRequests.get(key);
    if (record && params.headers) {
      if (!record.response) {
        record.response = {
          status: params.statusCode ?? null,
          statusText: '',
          headers: normalizeHeaders(params.headers),
          mimeType: '',
          protocol: '',
          body: null,
          base64Encoded: false,
          bodyError: null
        };
      } else {
        record.response.headers = mergeHeaders(record.response.headers, params.headers);
      }
    }
    return;
  }

  if (method === 'Network.loadingFinished') {
    const key = makeKey(tabId, params.requestId);
    const record = state.activeRequests.get(key);
    if (!record) return;

    record.status = 'completed';
    record.finishedAt = new Date().toISOString();
    if (typeof record._startTimestamp === 'number' && typeof params.timestamp === 'number') {
      record.durationMs = Math.max(0, Math.round((params.timestamp - record._startTimestamp) * 1000));
    }
    if (record.response && typeof params.encodedDataLength === 'number') {
      record.response.encodedDataLength = params.encodedDataLength;
    }

    const requestId = params.requestId;
    trackPending(
      sendCommand(tabId, 'Network.getResponseBody', { requestId })
        .then((res) => {
          if (!record.response) {
            record.response = {
              status: null,
              statusText: '',
              headers: {},
              mimeType: '',
              protocol: '',
              body: null,
              base64Encoded: false,
              bodyError: null
            };
          }
          record.response.body = res?.body ?? '';
          record.response.base64Encoded = Boolean(res?.base64Encoded);
        })
        .catch((err) => {
          if (record.response) {
            record.response.bodyError = err?.message || 'Unable to read response body';
          }
        })
    );
    return;
  }

  if (method === 'Network.loadingFailed') {
    const key = makeKey(tabId, params.requestId);
    const record = state.activeRequests.get(key);
    if (!record) return;

    record.status = params.canceled ? 'canceled' : 'failed';
    record.finishedAt = new Date().toISOString();
    if (typeof record._startTimestamp === 'number' && typeof params.timestamp === 'number') {
      record.durationMs = Math.max(0, Math.round((params.timestamp - record._startTimestamp) * 1000));
    }
    record.error = {
      errorText: params.errorText || 'Request failed',
      canceled: Boolean(params.canceled),
      blockedReason: params.blockedReason || null
    };
  }
}

function handleDebuggerDetach(source, _reason) {
  if (!source.tabId) return;
  state.attachedTabs.delete(source.tabId);

  // If user manually closed the debugger banner or tab and no attached tabs remain while recording
  if (state.isRecording && state.scope === 'active' && state.attachedTabs.size === 0) {
    stopRecordingAndExport({ autoTriggered: true }).catch(() => {});
  }
}

function handleTabUpdated(tabId, changeInfo, tab) {
  if (!state.isRecording || state.scope !== 'all') return;
  const url = changeInfo.url || tab?.url;
  if (isAttachableUrl(url) && !state.attachedTabs.has(tabId)) {
    attachToTab(tabId).catch(() => {});
  }
}

chrome.debugger.onEvent.addListener(handleDebuggerEvent);
chrome.debugger.onDetach.addListener(handleDebuggerDetach);
chrome.tabs.onUpdated.addListener(handleTabUpdated);

function cleanRecordsForJson() {
  return state.records.map((rec) => {
    const { _startTimestamp, ...clean } = rec;
    return clean;
  });
}

function headersObjToHarArray(headersObj) {
  if (!headersObj || typeof headersObj !== 'object') return [];
  return Object.entries(headersObj).map(([name, value]) => ({
    name,
    value: String(value ?? '')
  }));
}

function parseQueryString(urlStr) {
  try {
    const u = new URL(urlStr);
    const out = [];
    u.searchParams.forEach((value, name) => {
      out.push({ name, value });
    });
    return out;
  } catch {
    return [];
  }
}

function buildHarPayload(stoppedAt) {
  const entries = state.records.map((rec) => {
    const reqHeaders = headersObjToHarArray(rec.request.headers);
    const respHeaders = headersObjToHarArray(rec.response?.headers);
    const contentTypeHeader =
      rec.request.headers['Content-Type'] ||
      rec.request.headers['content-type'] ||
      '';

    const harRequest = {
      method: rec.request.method || 'GET',
      url: rec.request.url || '',
      httpVersion: rec.response?.protocol || 'HTTP/1.1',
      cookies: [],
      headers: reqHeaders,
      queryString: parseQueryString(rec.request.url),
      headersSize: -1,
      bodySize: rec.request.postData ? rec.request.postData.length : 0
    };

    if (rec.request.postData !== null) {
      harRequest.postData = {
        mimeType: contentTypeHeader,
        text: rec.request.postData
      };
    }

    const bodyText = rec.response?.body ?? '';
    const harResponse = {
      status: rec.response?.status ?? 0,
      statusText: rec.response?.statusText ?? (rec.error?.errorText || ''),
      httpVersion: rec.response?.protocol || 'HTTP/1.1',
      cookies: [],
      headers: respHeaders,
      content: {
        size: bodyText.length,
        mimeType: rec.response?.mimeType || '',
        text: bodyText,
        ...(rec.response?.base64Encoded ? { encoding: 'base64' } : {})
      },
      redirectURL: rec.response?.redirectedTo || '',
      headersSize: -1,
      bodySize: rec.response?.encodedDataLength ?? bodyText.length
    };

    return {
      startedDateTime: rec.startedAt,
      time: rec.durationMs ?? 0,
      request: harRequest,
      response: harResponse,
      cache: {},
      timings: {
        send: -1,
        wait: rec.durationMs ?? 0,
        receive: -1
      },
      _resourceType: rec.resourceType,
      _tabId: rec.tabId,
      _status: rec.status
    };
  });

  return {
    log: {
      version: '1.2',
      creator: {
        name: 'Network Request Recorder',
        version: '1.0.0'
      },
      comment: `Recorded from ${state.startedAt} to ${stoppedAt}`,
      entries
    }
  };
}

function formatTimestampForFilename(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

async function ensureOffscreenDocument() {
  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
    });
    if (existing.length > 0) return;
  }
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['BLOBS'],
      justification: 'Create Blob URL to export recorded network requests as a local file'
    });
  } catch (err) {
    // Ignore if already created
    if (!String(err?.message || err).includes('Only a single offscreen')) {
      throw err;
    }
  }
}

async function downloadTextFile(content, filename, mimeType) {
  let blobUrl = null;
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'CREATE_BLOB_URL',
      content,
      mimeType
    });
    if (res?.ok && res.url) {
      blobUrl = res.url;
    }
  } catch {
    blobUrl = null;
  }

  const downloadUrl =
    blobUrl || `data:${mimeType};charset=utf-8,${encodeURIComponent(content)}`;

  const downloadId = await new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url: downloadUrl,
        filename,
        saveAs: false,
        conflictAction: 'uniquify'
      },
      (id) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(id);
        }
      }
    );
  });

  if (blobUrl) {
    // Revoke after a short delay to ensure Chrome has read the blob
    setTimeout(() => {
      chrome.runtime
        .sendMessage({
          target: 'offscreen',
          type: 'REVOKE_BLOB_URL',
          url: blobUrl
        })
        .catch(() => {});
    }, 60_000);
  }

  return downloadId;
}

async function startRecording({ scope = 'active', filter = 'all', format = 'json' } = {}) {
  if (state.isRecording) {
    return { ok: true, alreadyRecording: true, status: getPublicStatus() };
  }

  state.scope = scope;
  state.filter = filter;
  state.format = format;
  state.records = [];
  state.activeRequests.clear();
  state.pendingFetches.clear();
  state.lastError = null;
  state.startedAt = new Date().toISOString();

  let targetTabs = [];
  if (scope === 'all') {
    const allTabs = await chrome.tabs.query({});
    targetTabs = allTabs.filter((t) => t.id && isAttachableUrl(t.url));
  } else {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!activeTab?.id) {
      throw new Error('未找到当前活动标签页');
    }
    if (!isAttachableUrl(activeTab.url)) {
      throw new Error('无法录制内置页面（如 chrome:// 或新标签页），请先打开一个 http/https 网页');
    }
    targetTabs = [activeTab];
  }

  if (targetTabs.length === 0) {
    throw new Error('没有可录制的 http/https 标签页，请先打开一个网页');
  }

  state.isRecording = true;

  const results = await Promise.all(targetTabs.map((t) => attachToTab(t.id)));
  const attachedCount = results.filter(Boolean).length;

  if (attachedCount === 0) {
    state.isRecording = false;
    state.startedAt = null;
    throw new Error('附加调试器失败（可能该页面已打开 DevTools 或受浏览器限制）');
  }

  updateBadge();
  return { ok: true, attachedCount, status: getPublicStatus() };
}

async function stopRecordingAndExport({ autoTriggered = false } = {}) {
  if (!state.isRecording) {
    return { ok: false, error: '当前未在录制中', status: getPublicStatus() };
  }

  state.isRecording = false;
  const stoppedAt = new Date().toISOString();

  // Wait up to 3 seconds for in-flight getResponseBody / getRequestPostData calls
  if (state.pendingFetches.size > 0) {
    await Promise.race([
      Promise.allSettled(Array.from(state.pendingFetches)),
      new Promise((r) => setTimeout(r, 3000))
    ]);
  }

  // Detach from all tabs
  const tabIds = Array.from(state.attachedTabs);
  await Promise.all(tabIds.map((id) => detachFromTab(id)));
  updateBadge();

  const totalRequests = state.records.length;
  if (totalRequests === 0 && autoTriggered) {
    return { ok: true, exported: false, totalRequests: 0, status: getPublicStatus() };
  }

  const stamp = formatTimestampForFilename(new Date());
  const isHar = state.format === 'har';
  const filename = isHar
    ? `network-recording-${stamp}.har`
    : `network-recording-${stamp}.json`;
  const mimeType = 'application/json';

  const payload = isHar
    ? buildHarPayload(stoppedAt)
    : {
        exportedAt: stoppedAt,
        startedAt: state.startedAt,
        stoppedAt,
        scope: state.scope,
        filter: state.filter,
        totalRequests,
        requests: cleanRecordsForJson()
      };

  const jsonText = JSON.stringify(payload, null, 2);

  try {
    const downloadId = await downloadTextFile(jsonText, filename, mimeType);
    state.lastExport = {
      filename,
      totalRequests,
      format: state.format,
      exportedAt: stoppedAt,
      downloadId
    };
    return {
      ok: true,
      exported: true,
      filename,
      totalRequests,
      downloadId,
      status: getPublicStatus()
    };
  } catch (err) {
    state.lastError = err?.message || String(err);
    return {
      ok: false,
      error: `下载导出失败：${state.lastError}`,
      status: getPublicStatus()
    };
  }
}

function getPublicStatus() {
  const recent = state.records.slice(-8).reverse().map((r) => ({
    index: r.index,
    method: r.request.method,
    url: r.request.url,
    status: r.response?.status ?? (r.status === 'failed' ? 'ERR' : '...'),
    resourceType: r.resourceType,
    durationMs: r.durationMs
  }));

  return {
    isRecording: state.isRecording,
    startedAt: state.startedAt,
    scope: state.scope,
    filter: state.filter,
    format: state.format,
    attachedTabCount: state.attachedTabs.size,
    requestCount: state.records.length,
    recent,
    lastExport: state.lastExport,
    lastError: state.lastError
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target === 'offscreen') return;

  if (message?.type === 'GET_STATUS') {
    sendResponse({ ok: true, status: getPublicStatus() });
    return;
  }

  if (message?.type === 'START_RECORDING') {
    startRecording(message.options)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message?.type === 'STOP_RECORDING') {
    stopRecordingAndExport()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
});
