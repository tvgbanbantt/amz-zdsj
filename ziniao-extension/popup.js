'use strict';

(async () => {
  const data = await chrome.storage.local.get(['boundStoreName']);
  if (data.boundStoreName) {
    document.getElementById('boundStoreText').textContent = data.boundStoreName;
  }

  document.getElementById('openRunnerBtn').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'OPEN_RUNNER_TAB' });
    window.close();
  });
})();
