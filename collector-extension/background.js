'use strict';

const CONSOLE_BASE = 'http://127.0.0.1:62280';

function focusConsoleTab() {
  chrome.tabs.query({ url: ['http://127.0.0.1:62280/*', 'http://localhost:62280/*'] }, (tabs) => {
    const target = tabs && tabs[0];
    if (target && target.id !== undefined) {
      chrome.tabs.update(target.id, { active: true });
      if (target.windowId !== undefined) {
        chrome.windows.update(target.windowId, { focused: true });
      }
    }
  });
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    const data = await resp.json().catch(() => ({}));
    return { resp, data };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'FOCUS_CONSOLE_TAB') {
    focusConsoleTab();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CLOSE_SELF_TAB') {
    if (sender?.tab?.id !== undefined) {
      chrome.tabs.remove(sender.tab.id, () => {
        void chrome.runtime.lastError;
      });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CHECK_CATEGORY_IN_CONSOLE') {
    const p = msg.payload || {};
    const pathStr = Array.isArray(p.categoryPath) ? p.categoryPath.join('›') : String(p.categoryPath || '');
    const qs = new URLSearchParams({
      categoryPath: pathStr,
      browseNodeId: String(p.browseNodeId || '')
    });
    fetchJsonWithTimeout(`${CONSOLE_BASE}/api/subcategories/check?${qs.toString()}`, {}, 5000)
      .then(({ data }) => sendResponse(data))
      .catch(() => sendResponse({ ok: false, exists: false }));
    return true;
  }

  if (msg.type !== 'PUSH_CATEGORY_TO_CONSOLE') return false;

  fetchJsonWithTimeout(
    `${CONSOLE_BASE}/api/subcategories/from-collector`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg.payload || {})
    },
    8000
  )
    .then(({ resp, data }) => {
      if (!resp.ok || !data.ok) {
        sendResponse({ ok: false, error: data.error || `总控台返回 HTTP ${resp.status}` });
        return;
      }
      if (msg.payload?.autoCloseTab && sender?.tab?.id !== undefined) {
        chrome.tabs.remove(sender.tab.id, () => {
          void chrome.runtime.lastError;
        });
      } else {
        focusConsoleTab();
      }
      sendResponse(data);
    })
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err?.name === 'AbortError'
          ? '连接本地总控台超时，请确认 127.0.0.1:62280 正在运行'
          : '无法连接本地自动上架总控台，请确认已启动 http://127.0.0.1:62280/'
      });
    });

  return true;
});
