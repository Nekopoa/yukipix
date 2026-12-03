// 1. loadBitmap
async function loadBitmap(file) {
    if (window.createImageBitmap) {
        try {
            return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (e) {
            // fall through
        }
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = async () => {
            URL.revokeObjectURL(url);
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            if (window.createImageBitmap) {
                try {
                    const bitmap = await createImageBitmap(canvas);
                    resolve(bitmap);
                } catch (e) {
                    resolve(canvas);
                }
            } else {
                resolve(canvas);
            }
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Failed to load image'));
        };
        img.src = url;
    });
}

// 2. canvasToBlobP
function canvasToBlobP(canvas, type, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('canvas.toBlob returned null'));
        }, type, quality);
    });
}

// 3. reencode
async function reencode(bitmap, type, quality, targetW, targetH) {
    const w = targetW ?? bitmap.width;
    const h = targetH ?? bitmap.height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (type === 'image/jpeg') {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    return canvasToBlobP(canvas, type, quality);
}

// 4. compressToTarget
async function compressToTarget(bitmap, targetBytes, type) {
    let bestBlob = null;
    let bestQuality = 0;
    let bestW = bitmap.width;
    let bestH = bitmap.height;
    let low = 0.3, high = 0.98;
    for (let i = 0; i < 6; i++) {
        const mid = (low + high) / 2;
        const blob = await reencode(bitmap, type, mid);
        if (blob.size <= targetBytes) {
            bestBlob = blob;
            bestQuality = mid;
            low = mid;
        } else {
            high = mid;
        }
        if (!bestBlob || blob.size < bestBlob.size) {
            // track smallest anyway
            if (!bestBlob || blob.size < bestBlob.size) {
                // keep smallest as fallback
            }
        }
    }
    if (bestBlob) return { blob: bestBlob, quality: bestQuality, width: bestW, height: bestH };
    // fallback: try smaller sizes at fixed quality 0.82
    const scales = [0.75, 0.5, 0.35];
    let lastBlob = null;
    let lastW = 0, lastH = 0;
    for (const scale of scales) {
        const w = Math.round(bitmap.width * scale);
        const h = Math.round(bitmap.height * scale);
        const blob = await reencode(bitmap, type, 0.82, w, h);
        lastBlob = blob;
        lastW = w;
        lastH = h;
        if (blob.size <= targetBytes) {
            return { blob, quality: 0.82, width: w, height: h };
        }
    }
    return { blob: lastBlob, quality: 0.82, width: lastW, height: lastH };
}

// 5. sliceBitmap
async function sliceBitmap(bitmap, pageH, overlap) {
    if (bitmap.height <= pageH) {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        return [await canvasToBlobP(canvas, 'image/png')];
    }
    const step = pageH - overlap;
    const blobs = [];
    for (let y = 0; y < bitmap.height; y += step) {
        const h = Math.min(pageH, bitmap.height - y);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, y, bitmap.width, h, 0, 0, bitmap.width, h);
        blobs.push(await canvasToBlobP(canvas, 'image/png'));
    }
    return blobs;
}

// 6. stitchBitmaps
async function stitchBitmaps(bitmaps, direction, opts) {
    if (!bitmaps.length) throw new Error('No bitmaps');
    const mode = (opts && opts.mode) || 'max';
    const align = (opts && opts.align) || 'start';
    let gap = Math.max(0, (opts && opts.gap) || 0);
    const bg = opts && opts.bg !== undefined ? opts.bg : '#fff';
    const off = (canvasLen, len) => align === 'center' ? Math.round((canvasLen - len) / 2) : (align === 'end' ? canvasLen - len : 0);
    if (direction === 'v') {
        const ws = bitmaps.map(b => b.width);
        const targetW = mode === 'min' ? Math.min(...ws) : Math.max(...ws);
        let scaled = bitmaps.map(b => {
            const w = mode === 'none' ? b.width : targetW;
            return { w: w, h: Math.round(b.height * (w / b.width)) };
        });
        let canvasW = mode === 'none' ? Math.max(...scaled.map(s => s.w)) : targetW;
        let totalH = scaled.reduce((a, s) => a + s.h, 0) + gap * (scaled.length - 1);
        if (totalH > 16000) {
            const f = 16000 / totalH;
            canvasW = Math.round(canvasW * f);
            gap = Math.round(gap * f);
            scaled = scaled.map(s => ({ w: Math.round(s.w * f), h: Math.round(s.h * f) }));
            totalH = scaled.reduce((a, s) => a + s.h, 0) + gap * (scaled.length - 1);
        }
        const canvas = document.createElement('canvas');
        canvas.width = canvasW;
        canvas.height = totalH;
        const ctx = canvas.getContext('2d');
        if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, canvasW, totalH); }
        let y = 0;
        for (let i = 0; i < bitmaps.length; i++) {
            const s = scaled[i];
            ctx.drawImage(bitmaps[i], 0, 0, bitmaps[i].width, bitmaps[i].height, off(canvasW, s.w), y, s.w, s.h);
            y += s.h + gap;
        }
        return canvasToBlobP(canvas, 'image/png');
    } else {
        const hs = bitmaps.map(b => b.height);
        const targetH = mode === 'min' ? Math.min(...hs) : Math.max(...hs);
        let scaled = bitmaps.map(b => {
            const h = mode === 'none' ? b.height : targetH;
            return { w: Math.round(b.width * (h / b.height)), h: h };
        });
        let canvasH = mode === 'none' ? Math.max(...scaled.map(s => s.h)) : targetH;
        let totalW = scaled.reduce((a, s) => a + s.w, 0) + gap * (scaled.length - 1);
        if (totalW > 16000) {
            const f = 16000 / totalW;
            canvasH = Math.round(canvasH * f);
            gap = Math.round(gap * f);
            scaled = scaled.map(s => ({ w: Math.round(s.w * f), h: Math.round(s.h * f) }));
            totalW = scaled.reduce((a, s) => a + s.w, 0) + gap * (scaled.length - 1);
        }
        const canvas = document.createElement('canvas');
        canvas.width = totalW;
        canvas.height = canvasH;
        const ctx = canvas.getContext('2d');
        if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, totalW, canvasH); }
        let x = 0;
        for (let i = 0; i < bitmaps.length; i++) {
            const s = scaled[i];
            ctx.drawImage(bitmaps[i], 0, 0, bitmaps[i].width, bitmaps[i].height, x, off(canvasH, s.h), s.w, s.h);
            x += s.w + gap;
        }
        return canvasToBlobP(canvas, 'image/png');
    }
}

function rowContentScores(bitmap) {
  const H = bitmap.height;
  const W = Math.min(bitmap.width, 160);
  const scores = new Float32Array(H);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, 0, 0, W, H);

  const data = ctx.getImageData(0, 0, W, H).data;

  for (let y = 0; y < H; y++) {
    let sum = 0;
    for (let x = 1; x < W; x++) {
      const idxCur = (y * W + x) * 4;
      const idxPrev = (y * W + (x - 1)) * 4;
      const gCur = 0.299 * data[idxCur] + 0.587 * data[idxCur + 1] + 0.114 * data[idxCur + 2];
      const gPrev = 0.299 * data[idxPrev] + 0.587 * data[idxPrev + 1] + 0.114 * data[idxPrev + 2];
      sum += Math.abs(gCur - gPrev);
    }
    scores[y] = W > 1 ? sum / (W - 1) : 0;
  }

  return scores;
}

function pickSmartCuts(scores, pageH) {
  const H = scores.length;
  const cuts = [];
  let start = 0;

  while (H - start > pageH) {
    const nominal = start + pageH;
    const lo = Math.floor(start + pageH * 0.55);
    const hi = Math.min(Math.floor(start + pageH * 1.2), H - Math.floor(pageH * 0.3));
    if (hi <= lo) break;

    let minScore = Infinity;
    let minY = lo;
    for (let y = lo; y < hi; y++) {
      if (scores[y] < minScore) {
        minScore = scores[y];
        minY = y;
      }
    }

    let allHigh = true;
    for (let y = lo; y < hi; y++) {
      if (scores[y] <= 12) {
        allHigh = false;
        break;
      }
    }

    const y = (minScore > 0 && allHigh) ? nominal : minY;
    cuts.push(y);
    start = y;
  }

  return cuts;
}

async function smartSliceBitmap(bitmap, pageH, overlap) {
  const scores = rowContentScores(bitmap);
  const cuts = pickSmartCuts(scores, pageH);

  const starts = [0, ...cuts.map(y => Math.max(0, y - overlap))];
  const ends = [...cuts, bitmap.height];

  const blobs = [];
  for (let i = 0; i < starts.length; i++) {
    const sy = starts[i];
    const sh = ends[i] - sy;
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, sy, bitmap.width, sh, 0, 0, bitmap.width, sh);
    blobs.push(await canvasToBlobP(canvas, 'image/png'));
  }

  return blobs;
}
// 7. canvasToBMPBlob — minimal 24-bit BMP encoder
function canvasToBMPBlob(canvas) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, w, h).data;
  const rowSize = Math.floor((24 * w + 31) / 32) * 4;
  const imgSize = rowSize * h;
  const fileSize = 54 + imgSize;
  const buf = new ArrayBuffer(fileSize);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x42; u8[1] = 0x4D;
  v.setUint32(2, fileSize, true);
  v.setUint32(10, 54, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, w, true);
  v.setInt32(22, h, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 24, true);
  v.setUint32(34, imgSize, true);
  let p = 54;
  for (let y = h - 1; y >= 0; y--) {
    const rowStart = p;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      u8[p++] = data[i + 2];
      u8[p++] = data[i + 1];
      u8[p++] = data[i];
    }
    p = rowStart + rowSize;
  }
  return new Blob([buf], { type: 'image/bmp' });
}

// 8. readExifSummary — camera make/model + capture time for JPEG files
async function readExifSummary(file) {
  try {
    if (!file || (file.type !== 'image/jpeg' && !/\.jpe?g$/i.test(file.name || ''))) return null;
    const buf = await file.slice(0, 131072).arrayBuffer();
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
        return parseExifTiff(v, off + 10);
      }
      if ((marker & 0xFF00) !== 0xFF00 || len < 2) break;
      off += 2 + len;
    }
    return null;
  } catch (e) { return null; }
}

function parseExifTiff(v, t0) {
  try {
    const le = v.getUint16(t0) === 0x4949;
    const u16 = (o) => v.getUint16(o, le);
    const u32 = (o) => v.getUint32(o, le);
    if (u16(t0 + 2) !== 42) return null;
    const readStr = (entryOff) => {
      const type = u16(entryOff + 2);
      const count = u32(entryOff + 4);
      if (type !== 2 || count === 0) return '';
      let p = count <= 4 ? entryOff + 8 : t0 + u32(entryOff + 8);
      let s = '';
      for (let i = 0; i < count && p + i < v.byteLength; i++) {
        const c = v.getUint8(p + i);
        if (c === 0) break;
        s += String.fromCharCode(c);
      }
      return s.trim();
    };
    const scanIfd = (ifdOff, wanted) => {
      const out = {};
      if (ifdOff <= 0 || t0 + ifdOff + 2 > v.byteLength) return out;
      const n = u16(t0 + ifdOff);
      for (let i = 0; i < n; i++) {
        const e = t0 + ifdOff + 2 + i * 12;
        if (e + 12 > v.byteLength) break;
        const tag = u16(e);
        if (wanted[tag] === 'str') out[tag] = readStr(e);
        else if (wanted[tag] === 'u32') out[tag] = u32(e + 8);
      }
      return out;
    };
    const ifd0 = scanIfd(u32(t0 + 4), { 0x010F: 'str', 0x0110: 'str', 0x0132: 'str', 0x8769: 'u32' });
    let when = ifd0[0x0132] || '';
    if (ifd0[0x8769]) {
      const ex = scanIfd(ifd0[0x8769], { 0x9003: 'str' });
      if (ex[0x9003]) when = ex[0x9003];
    }
    const cam = [ifd0[0x010F], ifd0[0x0110]].filter(Boolean).join(' ').trim();
    if (when) {
      const m = when.match(/^(\d{4}):(\d{2}):(\d{2})[ ](\d{2}:\d{2})/);
      if (m) when = m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4];
    }
    const parts = [cam, when].filter(Boolean);
    return parts.length ? parts.join(' · ') : null;
  } catch (e) { return null; }
}

// 9. transformBitmap — rotate 90/270 or flip a bitmap/canvas
async function transformBitmap(bmp, mode) {
  if (!mode || mode === 'none') return bmp;
  const swap = mode === 'rot90' || mode === 'rot270';
  const c = document.createElement('canvas');
  c.width = swap ? bmp.height : bmp.width;
  c.height = swap ? bmp.width : bmp.height;
  const ctx = c.getContext('2d');
  ctx.save();
  if (mode === 'rot90') { ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2); }
  else if (mode === 'rot270') { ctx.translate(0, c.height); ctx.rotate(-Math.PI / 2); }
  else if (mode === 'flipH') { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
  else if (mode === 'flipV') { ctx.translate(0, c.height); ctx.scale(1, -1); }
  ctx.drawImage(bmp, 0, 0);
  ctx.restore();
  try { return await createImageBitmap(c); } catch (e) { return c; }
}

// 10. watermarkCanvas — draw a text watermark over a bitmap, returns canvas
function watermarkCanvas(bmp, opts) {
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const fs = Math.max(12, Math.round(bmp.width * opts.sizePct / 100));
  ctx.font = 'bold ' + fs + 'px sans-serif';
  ctx.fillStyle = opts.color;
  ctx.globalAlpha = opts.opacity;
  const pad = fs * 0.8;
  if (opts.pos === 'tile') {
    ctx.save();
    ctx.translate(bmp.width / 2, bmp.height / 2);
    ctx.rotate(-Math.PI / 7);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const stepX = Math.max(40, ctx.measureText(opts.text).width + fs * 3);
    const stepY = fs * 5;
    const diag = Math.sqrt(bmp.width * bmp.width + bmp.height * bmp.height);
    for (let y = -diag / 2; y <= diag / 2; y += stepY) {
      for (let x = -diag / 2; x <= diag / 2; x += stepX) {
        ctx.fillText(opts.text, x, y);
      }
    }
    ctx.restore();
  } else {
    ctx.textBaseline = 'middle';
    let x, y;
    if (opts.pos === 'br') { ctx.textAlign = 'right'; x = bmp.width - pad; y = bmp.height - pad; }
    else if (opts.pos === 'tl') { ctx.textAlign = 'left'; x = pad; y = pad; }
    else { ctx.textAlign = 'center'; x = bmp.width / 2; y = bmp.height / 2; }
    ctx.fillText(opts.text, x, y);
  }
  ctx.globalAlpha = 1;
  return c;
}

// 11. redactRegion — mosaic or blur a rectangle on a canvas context (source px)
function redactRegion(ctx, x, y, w, h, mode, strength) {
  x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y));
  w = Math.round(w); h = Math.round(h);
  if (w < 2 || h < 2) return;
  const t = document.createElement('canvas');
  if (mode === 'mosaic') {
    const block = Math.max(4, strength);
    t.width = Math.max(1, Math.round(w / block));
    t.height = Math.max(1, Math.round(h / block));
    t.getContext('2d').drawImage(ctx.canvas, x, y, w, h, 0, 0, t.width, t.height);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(t, 0, 0, t.width, t.height, x, y, w, h);
    ctx.restore();
  } else {
    t.width = w; t.height = h;
    t.getContext('2d').drawImage(ctx.canvas, x, y, w, h, 0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.filter = 'blur(' + Math.max(2, Math.round(strength / 2)) + 'px)';
    ctx.drawImage(t, x, y);
    ctx.restore();
  }
}
