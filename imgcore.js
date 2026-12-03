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