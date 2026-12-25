// Screenshots via the DevTools protocol (viewport captures) + scroll-and-stitch for full pages.

const MAX_PART_DEVICE_PX = 32766;   // max height of one output image
const MAX_AREA = 200e6;             // max pixels of one output image
const MAX_STEPS = 150;              // safety cap for infinite-scroll pages

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() =>
    chrome.contextMenus.create({ id: 'fps-shot', title: 'Take a screenshot', contexts: ['all'] }));
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'fps-shot' && tab) startOverlay(tab);
});
chrome.action.onClicked.addListener((tab) => startOverlay(tab));

async function startOverlay(tab) {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['overlay.js'] });
  } catch (e) {
    chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
    chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#c5221f' });
    setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: '' }), 3000);
  }
}

// ---------- Helpers ----------

const send = (target, method, params) => chrome.debugger.sendCommand(target, method, params);

const b64ToBitmap = async (b64) => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
};

async function blobToDataUrl(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return 'data:image/png;base64,' + btoa(bin);
}

async function evalPage(target, fn, args = []) {
  const r = await send(target, 'Runtime.evaluate', {
    expression: `(${fn})(${args.map((a) => JSON.stringify(a)).join(',')})`,
    returnByValue: true, awaitPromise: true
  });
  if (r.exceptionDetails) throw new Error('Page script failed');
  return r.result.value;
}

const viewportShot = async (target) =>
  b64ToBitmap((await send(target, 'Page.captureScreenshot', { format: 'png', fromSurface: true })).data);

// ---------- Functions that run inside the page ----------

function pagePrepare() {
  const root = document.scrollingElement || document.documentElement;
  let el = root;
  if (root.scrollHeight - window.innerHeight <= 5) {
    // Page itself doesn't scroll: use the biggest inner scroll container.
    let best = null, bestArea = 0;
    for (const e of document.querySelectorAll('*')) {
      if (e.scrollHeight - e.clientHeight <= 5) continue;
      const oy = getComputedStyle(e).overflowY;
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const area = e.clientWidth * e.clientHeight;
      if (area > bestArea) { best = e; bestArea = area; }
    }
    if (best) el = best;
  }
  const isRoot = el === root;
  const s = document.createElement('style');
  s.textContent = 'html,body,*{scroll-behavior:auto !important;scrollbar-width:none !important}' +
    '*::-webkit-scrollbar{display:none !important}';
  document.documentElement.appendChild(s);
  window.__fps = { el, isRoot, origTop: el.scrollTop, styleSheet: s };

  let rect;
  if (isRoot) {
    rect = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  } else {
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left), y = Math.max(0, r.top);
    const x2 = Math.min(window.innerWidth, r.right), y2 = Math.min(window.innerHeight, r.bottom);
    rect = { x, y, w: Math.min(x2 - x, el.clientWidth), h: y2 - y };
  }
  return { rect, innerWidth: window.innerWidth };
}

// Scrolls and reports the real position plus the current maximum scroll
// (the max can change once a sticky header engages).
function pageScrollTo(y) {
  const f = window.__fps;
  if (f.isRoot) window.scrollTo(window.scrollX, y); else f.el.scrollTop = y;
  return new Promise((res) => requestAnimationFrame(() =>
    requestAnimationFrame(() => setTimeout(() => {
      const ch = f.isRoot ? window.innerHeight : f.el.clientHeight;
      res({ top: f.el.scrollTop, max: Math.max(0, f.el.scrollHeight - ch) });
    }, 300))));
}

function pageRestore() {
  const f = window.__fps;
  if (!f) return;
  f.styleSheet.remove();
  if (f.isRoot) window.scrollTo(window.scrollX, f.origTop); else f.el.scrollTop = f.origTop;
  delete window.__fps;
}

// ---------- Full page: scroll + stitch with pixel alignment ----------

const COL_STEP = 3; // sample every 3rd column when comparing

function lumaOf(bmp, sx, sy, sw, sh) {
  const c = new OffscreenCanvas(sw, sh);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  const d = ctx.getImageData(0, 0, sw, sh).data;
  const cols = Math.floor(sw / COL_STEP);
  const out = new Uint8Array(cols * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < cols; x++) {
      const i = (y * sw + x * COL_STEP) * 4;
      out[y * cols + x] = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
    }
  }
  return { data: out, cols };
}

// Rows at the top/bottom identical in two frames at different scroll positions = fixed header/footer.
function detectFixedRows(la, lb, sh) {
  const cols = la.cols;
  const maxBad = Math.max(2, Math.floor(cols * 0.004));
  const rowSame = (y) => {
    let bad = 0;
    const o = y * cols;
    for (let x = 0; x < cols; x++) {
      if (Math.abs(la.data[o + x] - lb.data[o + x]) > 10 && ++bad > maxBad) return false;
    }
    return true;
  };
  let top = 0;
  while (top < sh * 0.5 && rowSame(top)) top++;
  let bottom = 0;
  while (bottom < sh * 0.5 && rowSame(sh - 1 - bottom)) bottom++;
  return { top, bottom };
}

// Find how many device px frame B is shifted down relative to frame A (A_row = B_row + d).
function findShift(la, lb, sh, fixTop, fixBottom, d0) {
  const cols = la.cols;
  const contentEnd = sh - fixBottom;
  let best = d0, bestCost = Infinity;
  const lo = Math.max(1, d0 - 140), hi = d0 + 140;
  for (let d = lo; d <= hi; d++) {
    const L = Math.min(110, contentEnd - fixTop - d);
    if (L < 24) continue;
    let sum = 0;
    for (let y = 0; y < L; y++) {
      const ob = (fixTop + y) * cols, oa = (fixTop + y + d) * cols;
      for (let x = 0; x < cols; x += 2) sum += Math.abs(la.data[oa + x] - lb.data[ob + x]);
    }
    const cost = sum / (L * Math.ceil(cols / 2)) + 0.02 * Math.abs(d - d0);
    if (cost < bestCost) { bestCost = cost; best = d; }
  }
  return bestCost < 25 ? best : d0;
}

async function fullPage(target) {
  // Chrome's debugging bar shrinks the window just after attach; wait before measuring.
  await new Promise((r) => setTimeout(r, 700));
  const info = await evalPage(target, pagePrepare);
  const { rect } = info;
  const viewH = rect.h;
  const grab = async (y) => {
    const r = await evalPage(target, pageScrollTo, [y]);
    return { scrollTop: r.top, max: r.max, bmp: await viewportShot(target) };
  };

  const shots = [];
  try {
    const first = await grab(0);
    shots.push(first);
    const scale = first.bmp.width / info.innerWidth;
    const sx = Math.round(rect.x * scale), sy = Math.round(rect.y * scale);
    const sw = Math.round(rect.w * scale), sh = Math.round(viewH * scale);
    first.luma = lumaOf(first.bmp, sx, sy, sw, sh);
    let fixTop = 0, fixBottom = 0;

    if (first.max > 0) {
      // Two already-scrolled frames, so a sticky header is stuck in both.
      const p2Y = Math.min(first.max, Math.round(viewH * 0.66));
      const p1 = await grab(Math.round(p2Y / 2));
      const p2 = await grab(p2Y);
      if (p1.scrollTop !== p2.scrollTop) {
        const d = detectFixedRows(lumaOf(p1.bmp, sx, sy, sw, sh), lumaOf(p2.bmp, sx, sy, sw, sh), sh);
        fixTop = d.top; fixBottom = d.bottom;
        // A fixed header usually casts a soft shadow onto the content below it; that
        // shadow never matches exactly between frames, so trim it away as well.
        if (fixTop > 0) fixTop += Math.round(16 * scale);
      }
      p1.bmp.close(); p2.bmp.close();

      // Steps of ~75% of the usable height, so consecutive frames overlap and can be matched.
      const stepCss = Math.max(40, 0.75 * (sh - fixTop - fixBottom) / scale);
      let cur = first.scrollTop, maxS = first.max;
      while (shots.length < MAX_STEPS && cur < maxS - 1) {
        const s = await grab(Math.min(maxS, cur + stepCss));
        if (s.scrollTop <= cur) { s.bmp.close(); break; }
        s.luma = lumaOf(s.bmp, sx, sy, sw, sh);
        shots.push(s);
        cur = s.scrollTop; maxS = s.max;
      }
    }

    // Place every frame by matching it against the previous one.
    shots[0].Y = 0;
    for (let i = 1; i < shots.length; i++) {
      const d0 = Math.max(1, Math.round((shots[i].scrollTop - shots[i - 1].scrollTop) * scale));
      const d = findShift(shots[i - 1].luma, shots[i].luma, sh, fixTop, fixBottom, d0);
      shots[i].Y = shots[i - 1].Y + d;
    }
    const last = shots.length - 1;
    const totalH = shots[last].Y + sh;
    shots.forEach((s, i) => {
      s.src0 = i === 0 ? 0 : fixTop;
      s.src1 = i === last ? sh : sh - fixBottom;
    });

    const partH = Math.max(1000, Math.min(MAX_PART_DEVICE_PX, Math.floor(MAX_AREA / sw)));
    const urls = [];
    for (let p = 0; p * partH < totalH; p++) {
      const y0 = p * partH, y1 = Math.min(totalH, y0 + partH);
      const canvas = new OffscreenCanvas(sw, y1 - y0);
      const ctx = canvas.getContext('2d');
      for (const s of shots) { // later frames overwrite the overlap
        const h = s.src1 - s.src0, dy = s.Y + s.src0;
        if (h <= 0 || dy + h <= y0 || dy >= y1) continue;
        ctx.drawImage(s.bmp, sx, sy + s.src0, sw, h, 0, dy - y0, sw, h);
      }
      urls.push(await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' })));
    }
    shots.forEach((s) => s.bmp.close());
    return urls;
  } finally {
    await evalPage(target, pageRestore).catch(() => {});
  }
}

// ---------- Entry point ----------

async function handleShot(tab, msg) {
  const target = { tabId: tab.id };
  await chrome.debugger.attach(target, '1.3');
  let urls;
  try {
    if (msg.mode === 'full') {
      urls = await fullPage(target);
    } else {
      const bmp = await viewportShot(target);
      if (msg.mode === 'region') {
        // msg.rect is in viewport CSS px; scale to device px and crop.
        const scale = bmp.width / msg.viewportWidth;
        const x = Math.round(msg.rect.x * scale), y = Math.round(msg.rect.y * scale);
        const w = Math.max(1, Math.round(msg.rect.width * scale)), h = Math.max(1, Math.round(msg.rect.height * scale));
        const canvas = new OffscreenCanvas(w, h);
        canvas.getContext('2d').drawImage(bmp, x, y, w, h, 0, 0, w, h);
        urls = [await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' }))];
      } else {
        const canvas = new OffscreenCanvas(bmp.width, bmp.height);
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        urls = [await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' }))];
      }
      bmp.close();
    }
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }

  if (msg.action === 'copy' && urls.length === 1) return { ok: true, dataUrl: urls[0] };

  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const title = (tab.title || '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60).trim();
  for (let i = 0; i < urls.length; i++) {
    const name = `Screenshot ${stamp}${title ? ' ' + title : ''}${urls.length > 1 ? ` (part ${i + 1})` : ''}.png`;
    await chrome.downloads.download({ url: urls[i], filename: name, saveAs: false });
  }
  return { ok: true, note: urls.length > 1 ? `Saved ${urls.length} images (page is very tall)` : 'Screenshot saved' };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'shot' || !sender.tab) return;
  handleShot(sender.tab, msg)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
  return true;
});
