'use strict';

/**
 * 第二棒驱动：亚马逊后台 Image Manager (图片管理器) 按颜色组 DataTransfer 内存图片流注入与 ASIN 回抓驱动
 */
(() => {
  if (window.__AMZ_IMG_DRIVER_INSTALLED__) return;
  window.__AMZ_IMG_DRIVER_INSTALLED__ = true;
  function base64ToFile(base64, fileName, mimeType) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new File([bytes], fileName, { type: mimeType || 'image/jpeg', lastModified: Date.now() });
  }

  function injectFilesIntoInput(fileInputEl, files) {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    fileInputEl.files = dt.files;
    fileInputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    fileInputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  async function runStage2Images(parentSku, colorGroups, dryRunOnly = false) {
    const dom = window.AMZ_KATANA_DOM;
    const guard = dom.detectAuthOrCaptchaBlock();
    if (guard.blocked) {
      return { ok: false, blockedByAuthOrCaptcha: true, blockReason: guard.reason };
    }

    const childAsins = {};
    let parentAsin = '';

    for (const group of (colorGroups || [])) {
      if (!group.filesPayload || !group.filesPayload.length) continue;

      // 1. 在 Image Manager 搜索框按该颜色的代表子体 SKU 检索
      const searchFilled = await dom.fillKatanaInput(
        ["kat-input[placeholder*='ASIN']", "kat-input[placeholder*='SKU']", "input[type='search']", "input[placeholder*='Search']"],
        group.representativeSku
      );
      if (searchFilled) {
        const searchBtn = dom.queryDeep(["kat-button[label*='Search']", "button[type='submit']"]);
        if (searchBtn) searchBtn.click();
        await dom.sleep(2000);
      }

      // 2. 尝试提取页面结果卡片上亚马逊已分配的 B0... ASIN
      const pageText = document.body?.innerText || '';
      const asinMatch = /\b(B0[A-Z0-9]{8})\b/.exec(pageText);
      if (asinMatch) {
        if (!parentAsin) parentAsin = asinMatch[1];
        for (const sku of (group.allColorSkus || [group.representativeSku])) {
          childAsins[sku] = asinMatch[1];
        }
      }

      if (dryRunOnly) continue;

      // 3. 将已剥离 EXIF 并哈希微扰过的图片二进制构造为内存 File 注入上传槽位
      const fileObjs = group.filesPayload.map((fp) => base64ToFile(fp.base64, fp.fileName, fp.mimeType));
      const fileInputs = dom.queryAllDeep('input[type="file"]');

      if (fileInputs.length >= fileObjs.length) {
        // 按槽位 (MAIN, PT01..PT07) 一对一注入
        for (let i = 0; i < fileObjs.length; i++) {
          injectFilesIntoInput(fileInputs[i], [fileObjs[i]]);
          await dom.humanJitter(240, 480);
        }
      } else if (fileInputs.length > 0) {
        // 单一批量多文件上传框
        injectFilesIntoInput(fileInputs[0], fileObjs);
        await dom.sleep(1500);
      }

      const submitUploadBtn = dom.queryDeep(["kat-button[label*='Submit']", "kat-button[label*='Save']", "button[type='submit']"]);
      if (submitUploadBtn) {
        submitUploadBtn.click();
        await dom.sleep(2200);
      }
    }

    return {
      ok: true,
      parentAsin,
      childAsins
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'AMZ_RUN_STAGE2_IMAGES') {
      (async () => {
        try {
          const res = await runStage2Images(message.parentSku, message.colorGroups, message.dryRunOnly);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message });
        }
      })();
      return true;
    }
  });
})();
