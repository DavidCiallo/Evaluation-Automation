chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return;

  if (message.type === 'CREATE_BLOB_URL') {
    try {
      const blob = new Blob([message.content], {
        type: message.mimeType || 'application/json;charset=utf-8'
      });
      const url = URL.createObjectURL(blob);
      sendResponse({ ok: true, url });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
    return true;
  }

  if (message.type === 'REVOKE_BLOB_URL') {
    try {
      if (message.url) {
        URL.revokeObjectURL(message.url);
      }
      sendResponse({ ok: true });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
    return true;
  }
});
