'use strict';

/**
 * 紫鸟私有扩展 Background Service Worker (v1.2.0 零网络磁盘直通 + 本地办公实时提醒版)
 * 负责在当前紫鸟店铺窗口中打开或聚焦 runner.html 独立上架控制台页签，
 * 并驱动 Windows 原生桌面通知点击回跳与扩展图标角标状态提示（全程 0 网络请求）。
 */
const notifTargets = new Map();

chrome.notifications?.onClicked?.addListener((notifId) => {
  const target = notifTargets.get(notifId);
  notifTargets.delete(notifId);
  if (target?.windowId) {
    chrome.windows.update(target.windowId, { focused: true }).catch(() => {});
  }
  if (target?.tabId) {
    chrome.tabs.update(target.tabId, { active: true }).catch(() => {});
  }
  chrome.notifications.clear(notifId).catch(() => {});
});

chrome.notifications?.onClosed?.addListener((notifId) => {
  notifTargets.delete(notifId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  const type = message?.type;
  if (!['OPEN_RUNNER_TAB', 'SHOW_RUN_NOTIFICATION', 'SET_RUN_BADGE'].includes(type)) return;
  (async () => {
    try {
      if (type === 'OPEN_RUNNER_TAB') {
        const runnerUrl = chrome.runtime.getURL('runner.html');
        const tabs = await chrome.tabs.query({ currentWindow: true });
        const existing = tabs.find((t) => String(t.url || '').startsWith(runnerUrl));
        if (existing) {
          await chrome.tabs.update(existing.id, { active: true });
          sendResponse({ ok: true, tabId: existing.id });
        } else {
          const created = await chrome.tabs.create({ url: runnerUrl, active: true });
          sendResponse({ ok: true, tabId: created.id });
        }
        return;
      }

      if (type === 'SHOW_RUN_NOTIFICATION') {
        if (!chrome.notifications?.create) {
          sendResponse({ ok: false, error: '当前浏览器不支持桌面通知 API' });
          return;
        }
        const notifId = `amz_run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const isError = Boolean(message.isError);
        const tabId = message.tabId || sender.tab?.id || null;
        const windowId = message.windowId || sender.tab?.windowId || null;
        if (tabId || windowId) {
          notifTargets.set(notifId, { tabId, windowId });
        }
        await chrome.notifications.create(notifId, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
          title: String(message.title || '紫鸟 AMZ 自动上架提醒'),
          message: String(message.message || ''),
          priority: isError ? 2 : 1,
          requireInteraction: isError
        });
        sendResponse({ ok: true, notificationId: notifId });
        return;
      }

      if (type === 'SET_RUN_BADGE') {
        try {
          await chrome.action.setBadgeText({ text: String(message.text || '') });
          if (message.color) {
            await chrome.action.setBadgeBackgroundColor({ color: String(message.color) });
          }
          if (message.title) {
            await chrome.action.setTitle({ title: String(message.title) });
          }
        } catch {}
        sendResponse({ ok: true });
        return;
      }

      sendResponse({ ok: false, error: '未知指令' });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
  })();
  return true;
});
