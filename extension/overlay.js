// Injected on demand. Shows a Firefox-style capture overlay.
(() => {
  if (window.__fpsCleanup) window.__fpsCleanup();

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: system-ui, sans-serif; }
      #cap { position: fixed; inset: 0; cursor: crosshair; background: rgba(0,0,0,.55); }
      #sel { position: fixed; display: none; outline: 2px dashed #fff; box-shadow: 0 0 0 100vmax rgba(0,0,0,.55); pointer-events: none; }
      #hint { position: fixed; top: 45%; left: 0; right: 0; text-align: center; color: #fff; font-size: 20px; pointer-events: none; text-shadow: 0 1px 4px #000; }
      #top { position: fixed; top: 14px; right: 18px; display: flex; gap: 8px; }
      #bar { position: fixed; display: none; gap: 8px; }
      button { border: 0; border-radius: 6px; padding: 9px 16px; font-size: 14px; cursor: pointer; background: #fff; color: #111; box-shadow: 0 1px 4px rgba(0,0,0,.4); }
      button:hover { background: #e8e8ee; }
      button.primary { background: #0060df; color: #fff; }
      button.primary:hover { background: #0250bb; }
    </style>
    <div id="cap"></div>
    <div id="sel"></div>
    <div id="hint">Click and drag to select an area</div>
    <div id="top">
      <button id="visible">Save visible</button>
      <button id="full" class="primary">Save full page</button>
      <button id="cancel">✕</button>
    </div>
    <div id="bar">
      <button id="cancel2">Cancel</button>
      <button id="copy">Copy</button>
      <button id="dl" class="primary">Download</button>
    </div>`;
  document.documentElement.appendChild(host);

  const $ = (id) => root.getElementById(id);
  const cap = $('cap'), selEl = $('sel'), hint = $('hint'), bar = $('bar');
  let sel = null, start = null;

  function cleanup() {
    host.remove();
    document.removeEventListener('keydown', onKey, true);
    delete window.__fpsCleanup;
  }
  window.__fpsCleanup = cleanup;

  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); cleanup(); } }
  document.addEventListener('keydown', onKey, true);

  function drawSel() {
    selEl.style.display = 'block';
    selEl.style.left = sel.x + 'px'; selEl.style.top = sel.y + 'px';
    selEl.style.width = sel.w + 'px'; selEl.style.height = sel.h + 'px';
  }

  cap.addEventListener('pointerdown', (e) => {
    start = { x: e.clientX, y: e.clientY };
    sel = { x: e.clientX, y: e.clientY, w: 0, h: 0 };
    bar.style.display = 'none';
    hint.style.display = 'none';
    cap.style.background = 'transparent'; // selection box provides the dimming
    cap.setPointerCapture(e.pointerId);
    drawSel();
  });
  cap.addEventListener('pointermove', (e) => {
    if (!start) return;
    sel = {
      x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY),
      w: Math.abs(e.clientX - start.x), h: Math.abs(e.clientY - start.y)
    };
    drawSel();
  });
  cap.addEventListener('pointerup', () => {
    start = null;
    if (!sel || sel.w < 5 || sel.h < 5) {
      sel = null; selEl.style.display = 'none';
      cap.style.background = 'rgba(0,0,0,.55)'; hint.style.display = 'block';
      return;
    }
    bar.style.display = 'flex';
    const bw = 250, bh = 44;
    let bx = Math.min(window.innerWidth - bw - 8, sel.x + sel.w - bw);
    let by = sel.y + sel.h + 10;
    if (by + bh > window.innerHeight) by = Math.max(8, sel.y + sel.h - bh - 10);
    bar.style.left = Math.max(8, bx) + 'px'; bar.style.top = by + 'px';
  });

  function toast(text, isError) {
    const t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = 'all:initial;position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
      'padding:10px 18px;border-radius:8px;font:14px system-ui,sans-serif;color:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4);' +
      'background:' + (isError ? '#c5221f' : '#1e7d32');
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 3000);
  }

  function dataUrlToBlob(url) {
    const bin = atob(url.split(',')[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'image/png' });
  }

  async function go(mode, action) {
    let rect = null;
    if (mode === 'region') {
      rect = { x: sel.x, y: sel.y, width: sel.w, height: sel.h };
    }
    host.style.display = 'none'; // keep the overlay out of the screenshot
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))));
    let res;
    try { res = await chrome.runtime.sendMessage({ type: 'shot', mode, rect, action, viewportWidth: window.innerWidth }); }
    catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
    cleanup();

    if (!res || !res.ok) return toast((res && res.error) || 'Screenshot failed', true);
    if (action === 'copy' && res.dataUrl) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': dataUrlToBlob(res.dataUrl) })]);
        return toast('Copied to clipboard');
      } catch (e) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(dataUrlToBlob(res.dataUrl));
        a.download = 'screenshot.png';
        a.click();
        return toast('Clipboard blocked on this page, downloaded instead');
      }
    }
    toast(res.note || 'Screenshot saved');
  }

  $('visible').onclick = () => go('visible', 'download');
  $('full').onclick = () => go('full', 'download');
  $('cancel').onclick = cleanup;
  $('cancel2').onclick = cleanup;
  $('copy').onclick = () => go('region', 'copy');
  $('dl').onclick = () => go('region', 'download');
})();
