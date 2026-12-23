/* Catalog & Archive: hidden, browser-local private catalog.
   Everything is stored in this browser's IndexedDB. Nothing is uploaded anywhere. */
(function () {
  'use strict';

  var DB_NAME = 'kaidagod_vault_v1';
  var DB_VERSION = 1;
  var PIN_KEY = 'kaidagod_vault_pin';
  var STARTER_ALBUMS = ['Ready to Post', 'Thong Archive', 'Warm-Up Clips', 'Toy Sets', 'AI vs Real'];
  var CUTS = ['Thong', 'G-String', 'Side-Tie G-String', 'Cheeky Brief', 'Low-Rise Bikini Brief'];
  var PATTERNS = ['Solid', 'Print', 'Lace / Mesh', 'Satin / Metallic'];
  var STATUSES = ['Raw', 'Edited', 'Ready to Post', 'Posted'];
  var PLATFORMS = ['RedGifs', 'X', 'xHamster', 'Pornhub', 'xVideos', 'Sheer', 'Fancentro', 'my.club', 'Patreon'];

  var state = {
    unlocked: false,
    albums: [],
    items: [],
    filters: { album: 'all', status: 'all', cut: 'all', face: 'all', toy: 'all', platform: 'all', q: '' },
    urls: new Map(),
    root: null,
    vaultTab: 'catalog'
  };

  /* ---------- tiny DOM helpers (text only, never innerHTML with user data) ---------- */
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.indexOf('on') === 0 && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }
  function uid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function toast(msg) {
    var old = document.querySelector('.v-toast'); if (old) old.remove();
    var t = h('div', { class: 'v-toast', role: 'status', text: msg });
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2200);
  }
  function fmtBytes(n) {
    if (!n) return '0 B';
    var u = ['B', 'KB', 'MB', 'GB'], i = Math.floor(Math.log(n) / Math.log(1024));
    return (n / Math.pow(1024, i)).toFixed(i ? 1 : 0) + ' ' + u[i];
  }

  /* ---------- IndexedDB ---------- */
  var dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('albums')) db.createObjectStore('albums', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return dbPromise;
  }
  function tx(stores, mode, fn) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(stores, mode);
        var result = fn(t);
        t.oncomplete = function () { resolve(result && result.value !== undefined ? result.value : result); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error); };
      });
    });
  }
  function reqP(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function getAll(store) { return openDB().then(function (db) { return reqP(db.transaction(store).objectStore(store).getAll()); }); }
  function put(store, val) { return tx(store, 'readwrite', function (t) { t.objectStore(store).put(val); }); }
  function del(store, key) { return tx(store, 'readwrite', function (t) { t.objectStore(store).delete(key); }); }
  function getMeta(key) { return openDB().then(function (db) { return reqP(db.transaction('meta').objectStore('meta').get(key)); }); }

  function loadAll() {
    return Promise.all([getAll('albums'), getAll('items'), getMeta('seeded')]).then(function (r) {
      var albums = r[0], seeded = r[2];
      if (!seeded) {
        var now = Date.now();
        var starters = STARTER_ALBUMS.map(function (name, i) { return { id: uid(), name: name, order: i, created: now + i }; });
        return tx(['albums', 'meta'], 'readwrite', function (t) {
          starters.forEach(function (a) { t.objectStore('albums').put(a); });
          t.objectStore('meta').put({ key: 'seeded', value: true });
        }).then(function () { state.albums = albums.concat(starters); state.items = r[1]; });
      }
      state.albums = albums; state.items = r[1];
    }).then(function () {
      state.albums.sort(function (a, b) { return (a.order - b.order) || (a.created - b.created); });
      state.items.sort(function (a, b) { return b.created - a.created; });
    });
  }

  /* ---------- object URLs ---------- */
  function urlFor(item, which) {
    var blob = which === 'thumb' ? (item.thumb || item.blob) : (item.blob || item.thumb);
    if (!blob) return null;
    var key = item.id + ':' + which + ':' + (item.updated || 0);
    if (state.urls.has(key)) return state.urls.get(key);
    var u = URL.createObjectURL(blob);
    state.urls.set(key, u);
    return u;
  }
  function dropUrls(id) {
    state.urls.forEach(function (u, k) { if (k.indexOf(id + ':') === 0) { URL.revokeObjectURL(u); state.urls.delete(k); } });
  }

  /* ---------- thumbnails ---------- */
  function canvasThumb(source, w, hgt) {
    var max = 480, scale = Math.min(1, max / Math.max(w, hgt));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(hgt * scale));
    c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
    return new Promise(function (res) { c.toBlob(function (b) { res(b); }, 'image/jpeg', 0.74); });
  }
  function imageThumb(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file).then(function (bmp) {
        return canvasThumb(bmp, bmp.width, bmp.height).then(function (t) { bmp.close && bmp.close(); return t; });
      }).catch(function () { return imageThumbEl(file); });
    }
    return imageThumbEl(file);
  }
  function imageThumbEl(file) {
    return new Promise(function (res) {
      var u = URL.createObjectURL(file), img = new Image();
      img.onload = function () { canvasThumb(img, img.naturalWidth, img.naturalHeight).then(function (t) { URL.revokeObjectURL(u); res(t); }); };
      img.onerror = function () { URL.revokeObjectURL(u); res(null); };
      img.src = u;
    });
  }
  function videoThumb(file) {
    return new Promise(function (res) {
      var u = URL.createObjectURL(file), v = document.createElement('video');
      var done = false;
      function finish(t) { if (done) return; done = true; URL.revokeObjectURL(u); res(t); }
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
      v.onloadeddata = function () { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 3); } catch (e) { finish(null); } };
      v.onseeked = function () { canvasThumb(v, v.videoWidth || 480, v.videoHeight || 640).then(finish); };
      v.onerror = function () { finish(null); };
      setTimeout(function () { finish(null); }, 8000);
      v.src = u;
    });
  }
  function makeThumb(file) {
    if (/^image\//.test(file.type)) return imageThumb(file);
    if (/^video\//.test(file.type)) return videoThumb(file);
    return Promise.resolve(null);
  }


  /* ---------- On-device analyzer (canvas + file metadata, fully offline) ---------- */
  var CROSS_PROMO = 'Warm-ups on RedGifs: kaithagodking | More at allmylinks.com/blkmalethonger8';
  var TOY_NOTE = 'Toy-only X posts → Gay Twitter or Femboy NSFW. Keep faceless for public posts.';
  var WARMUP_NOTE = '40–60s RedGifs warm-up ready';
  var VISION_ENDPOINT = 'https://kai-kings-google-ai-studio-git-455761433689.europe-west1.run.app/api/vault-vision'; // server-side Gemini Vision (Cloud Run, no key in the browser)
  var GEMINI_KEY = 'kaidagod_vault_gemini_key';
  var GEMINI_MODEL = 'gemini-2.5-flash';

  function getGeminiKey() { try { return (localStorage.getItem(GEMINI_KEY) || '').trim(); } catch (e) { return ''; } }

  function videoInfo(file) {
    return new Promise(function (res) {
      var u = URL.createObjectURL(file), v = document.createElement('video');
      var done = false;
      function finish(info) { if (done) return; done = true; URL.revokeObjectURL(u); res(info); }
      v.muted = true; v.preload = 'metadata'; v.playsInline = true; v.setAttribute('playsinline', '');
      v.onloadedmetadata = function () {
        var dd = v.duration;
        if (!isFinite(dd)) {
          v.ontimeupdate = function () { v.ontimeupdate = null; finish({ duration: isFinite(v.duration) ? v.duration : 0, width: v.videoWidth, height: v.videoHeight }); try { v.currentTime = 0; } catch (e) {} };
          try { v.currentTime = 1e7; } catch (e) { finish({ duration: 0, width: v.videoWidth, height: v.videoHeight }); }
          return;
        }
        finish({ duration: dd, width: v.videoWidth, height: v.videoHeight });
      };
      v.onerror = function () { finish({ duration: 0, width: 0, height: 0 }); };
      setTimeout(function () { finish({ duration: 0, width: 0, height: 0 }); }, 8000);
      v.src = u;
    });
  }
  function blobToImage(blob) {
    return new Promise(function (res) {
      if (!blob) return res(null);
      var u = URL.createObjectURL(blob), img = new Image();
      img.onload = function () { res({ img: img, url: u }); };
      img.onerror = function () { URL.revokeObjectURL(u); res(null); };
      img.src = u;
    });
  }
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, hh = 0, s = 0;
    if (max !== min) {
      var dd = max - min;
      s = l > 0.5 ? dd / (2 - max - min) : dd / (max + min);
      if (max === r) hh = (g - b) / dd + (g < b ? 6 : 0);
      else if (max === g) hh = (b - r) / dd + 2;
      else hh = (r - g) / dd + 4;
      hh *= 60;
    }
    return [hh, s, l];
  }
  function hueDist(a, b) { var dd = Math.abs(a - b) % 360; return dd > 180 ? 360 - dd : dd; }

  // Garment-focused pixel analysis. Skin tones, white/off-white shirts and neutral
  // backgrounds are filtered out; saturated garment colors are weighted by how far
  // they stand out from the surrounding skin/background.
  function isSkinTone(hu, sa, li, r, g, b) {
    if (!(r > g && g >= b - 8)) return false;           // skin is red > green >= blue
    if (hu < 2 || hu > 48) return false;
    if (li < 0.18 || li > 0.88) return false;
    // saturated orange/red fabric is more vivid than skin
    var maxSat = li > 0.6 ? 0.62 : 0.58;
    return sa <= maxSat;
  }
  function analyzePixels(blob) {
    return blobToImage(blob).then(function (o) {
      if (!o) return null;
      var N = 128, c = document.createElement('canvas');
      c.width = N; c.height = N;
      var ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(o.img, 0, 0, N, N);
      URL.revokeObjectURL(o.url);
      var d = ctx.getImageData(0, 0, N, N).data;
      var L = new Float32Array(N * N), CAT = new Uint8Array(N * N); // 0 neutral, 1 skin, 2 garment
      var buckets = {}, garmentTotal = 0, neutral = { black: 0, white: 0, silver: 0, cream: 0 }, allTotal = 0, skinTotal = 0;
      var bright = 0;
      for (var i = 0, p = 0; i < d.length; i += 4, p++) {
        var r = d[i], g = d[i + 1], b = d[i + 2];
        var hsl = rgb2hsl(r, g, b), hu = hsl[0], sa = hsl[1], li = hsl[2];
        L[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        var x = p % N, y = Math.floor(p / N);
        var dx = (x - N / 2) / (N / 2), dy = (y - N * 0.58) / (N / 2);
        var w = 1 + 0.9 * Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy));
        allTotal += w;
        // bright counted later, only on garment pixels
        if (sa < 0.18 || li < 0.06 || (li > 0.84 && sa < 0.30)) {
          CAT[p] = 0;
          if (li < 0.14) neutral.black += w;
          else if (li > 0.86) neutral.white += w;
          else if (li > 0.68) neutral.cream += w;
          else neutral.silver += w;
          continue;
        }
        if (isSkinTone(hu, sa, li, r, g, b)) { CAT[p] = 1; skinTotal += w; continue; }
        CAT[p] = 2;
        var vw = w * Math.min(1.4, 0.5 + sa);
        var key = Math.floor(hu / 10) % 36;
        var bk = buckets[key] || (buckets[key] = { w: 0, n: 0, h: 0, s: 0, l: 0, px: [] });
        bk.w += vw; bk.n += 1; bk.h += hu * vw; bk.s += sa * vw; bk.l += li * vw; bk.px.push(p);
        garmentTotal += vw;
      }
      // edges measured only inside garment pixels (plus their immediate neighbours)
      var edgeSum = 0, edgeCount = 0, fineEdges = 0, garmentPx = 0;
      for (var yy = 1; yy < N - 1; yy++) for (var xx = 1; xx < N - 1; xx++) {
        var idx = yy * N + xx;
        if (CAT[idx] !== 2) continue;
        garmentPx++;
        if (L[idx] > 235) bright++;
        var gx = L[idx + 1] - L[idx - 1], gy = L[idx + N] - L[idx - N];
        var m = Math.sqrt(gx * gx + gy * gy);
        edgeSum += m; edgeCount++;
        if (m > 34) fineEdges++;
      }
      var edgeMean = edgeCount ? edgeSum / edgeCount : 0, fineRatio = edgeCount ? fineEdges / edgeCount : 0;
      var list = Object.keys(buckets).map(function (k) { return buckets[k]; });
      var hueVariety = list.filter(function (bk) { return bk.w > garmentTotal * 0.08; }).length;
      var garmentShare = garmentTotal / Math.max(allTotal, 1);
      var sorted = list.slice().sort(function (a, b) { return b.w - a.w; });
      var top = sorted[0];
      var color;
      var neutralTop = Object.keys(neutral).sort(function (a, b) { return neutral[b] - neutral[a]; })[0];
      // a garment cluster only needs a small share of the frame (thongs are small)
      if (top && top.n >= N * N * 0.008 && garmentShare > 0.01) {
        var th = top.h / top.w, ts = top.s / top.w, tl = top.l / top.w;
        color = nameHue(th, ts, tl);
        var second = sorted.filter(function (bk) { return bk !== top && hueDist(bk.h / bk.w, th) > 40 && bk.w > top.w * 0.45; })[0];
        if (second) color = color + ' & ' + nameHue(second.h / second.w, second.s / second.w, second.l / second.w);
      } else {
        color = neutralTop;
      }
      var pattern;
      var brightRatio = garmentPx ? bright / garmentPx : 0;
      if (hueVariety >= 4 && garmentShare > 0.05) pattern = 'Print';
      else if (garmentPx > 40 && fineRatio > 0.22 && hueVariety <= 3) pattern = 'Lace / Mesh';
      else if (brightRatio > 0.02 && brightRatio < 0.2 && edgeMean < 20 && fineRatio < 0.1) pattern = 'Satin / Metallic';
      else pattern = 'Solid';
      return { color: color, pattern: pattern, stats: { garmentShare: garmentShare, hueVariety: hueVariety, edgeMean: edgeMean, fineRatio: fineRatio, brightRatio: brightRatio } };
    });
  }
  function nameHue(hu, s, l) {
    if (hu < 10 || hu >= 345) return l < 0.38 ? 'crimson red' : (l > 0.72 ? 'soft pink' : 'red');
    if (hu < 18) return l < 0.4 ? 'crimson red' : 'red';
    if (hu < 40) return l > 0.78 ? 'peach' : 'orange';
    if (hu < 48) return l < 0.55 ? 'gold' : 'yellow';
    if (hu < 68) return 'yellow';
    if (hu < 95) return 'lime green';
    if (hu < 150) return l > 0.7 ? 'mint' : 'emerald green';
    if (hu < 175) return 'mint';
    if (hu < 200) return 'sky blue';
    if (hu < 250) return l > 0.68 ? 'sky blue' : (l < 0.45 ? 'cobalt blue' : 'blue');
    if (hu < 290) return l > 0.72 ? 'lavender' : 'royal purple';
    return l > 0.72 ? 'soft pink' : 'hot pink';
  }

  function filenameHints(name) {
    var n = ' ' + (name || '').toLowerCase().replace(/[_\-\.]+/g, ' ') + ' ';
    var cut = null;
    if (/side ?tie/.test(n)) cut = 'Side-Tie G-String';
    else if (/g ?string|gstring/.test(n)) cut = 'G-String';
    else if (/cheeky/.test(n)) cut = 'Cheeky Brief';
    else if (/bikini/.test(n)) cut = 'Low-Rise Bikini Brief';
    else if (/thong/.test(n)) cut = 'Thong';
    var toy = /\b(toy|dildo|plug|wand)\b/.test(n);
    var ai = /\b(ai|gemini|grok|anime)\b/.test(n);
    var colors = ['hot pink', 'soft pink', 'pink', 'crimson red', 'red', 'lime green', 'emerald green', 'green', 'mint', 'cobalt blue', 'sky blue', 'blue', 'royal purple', 'purple', 'lavender', 'gold', 'yellow', 'coral', 'peach', 'black', 'white', 'cream', 'silver', 'orange', 'neon'];
    var color = null;
    colors.forEach(function (cn) { if (!color && new RegExp('\\b' + cn + '\\b').test(n)) color = cn; });
    return { cut: cut, toy: toy, ai: ai, color: color };
  }
  function fmtDur(s) { s = Math.round(s || 0); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function findAlbum(name) { var a = state.albums.filter(function (x) { return x.name.toLowerCase() === String(name).toLowerCase(); })[0]; return a ? a.id : null; }

  function detectFacesLocal(blob) {
    if (!blob || typeof window.FaceDetector !== 'function') return Promise.resolve(null);
    return blobToImage(blob).then(function (o) {
      if (!o) return null;
      var fd = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 3 });
      return fd.detect(o.img).then(function (faces) { URL.revokeObjectURL(o.url); return faces && faces.length > 0; }, function () { URL.revokeObjectURL(o.url); return null; });
    }).catch(function () { return null; });
  }

  function analyzeQueueItem(q) {
    var isVideo = q.kind === 'video';
    var src = q.thumb || (isVideo ? null : q.file);
    if (q.file && q.file.name) q._name = q.file.name;
    return Promise.all([analyzePixels(src), isVideo ? videoInfo(q.file) : Promise.resolve(null), detectFacesLocal(src)]).then(function (r) {
      var px = r[0] || { color: '', pattern: 'Solid' };
      var vi = r[1];
      var fh = filenameHints(q.file.name);
      var s = {
        kind: isVideo ? 'video' : 'photo',
        duration: vi ? vi.duration : 0,
        color: fh.color || px.color || '',
        pattern: px.pattern || 'Solid',
        cut: fh.cut || 'Thong',
        toy: fh.toy,
        ai: fh.ai,
        fileName: q.file && q.file.name || '',
        face: r[2] === true ? 'visible' : (r[2] === false ? 'faceless' : null)
      };
      s.warmup = isVideo && s.duration >= 25 && s.duration <= 70;
      s.platforms = s.warmup ? ['RedGifs', 'X', 'xHamster', 'Pornhub', 'xVideos'] : ['X', 'RedGifs', 'xHamster', 'Sheer'];
      var album = null;
      if (s.toy) album = findAlbum('Toy Sets');
      else if (s.ai) album = findAlbum('AI vs Real');
      else if (s.warmup) album = findAlbum('Warm-Up Clips');
      s.albumId = album;
      return s;
    });
  }

  function cap1(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function cutTag(cut) { return '#' + cut.replace(/[^A-Za-z]/g, ''); }
  function colorTag(color) { return color ? '#' + color.replace(/&/g, ' ').split(/\s+/).filter(Boolean).map(cap1).join('') : ''; }
  function patternWord(p) { return p === 'Lace / Mesh' ? 'lace' : p === 'Satin / Metallic' ? 'satin' : p === 'Print' ? 'print' : ''; }

  var TITLE_TEMPLATES = [
    function (d) { return cap1(d.color) + ' ' + d.cutLower + ' ' + (d.video ? 'warm-up' : 'tease') + ' — wait for the turn'; },
    function (d) { return cap1(d.color) + (d.pw ? ' ' + d.pw : '') + ' ' + d.cutLower + ' — slow reveal'; },
    function (d) { return cap1(d.color) + ' ' + (d.pw ? d.pw + ' ' : '') + d.cutLower + ' tease — locs down'; },
    function (d) { return 'Locs down, ' + d.color + ' ' + d.cutLower + ' out'; },
    function (d) { return 'Turn around: the ' + d.color + ' ' + d.cutLower + ' reveal'; },
    function (d) { return d.cut + ' check — ' + d.color + (d.pw ? ' ' + d.pw : '') + ', royal attitude'; },
    function (d) { return 'Pantyboy energy in ' + d.color + ' — ' + d.cutLower + ' edition'; },
    function (d) { return 'The ' + d.color + ' ' + d.cutLower + ' drop you waited for'; },
    function (d) { return 'Close-up: ' + d.color + (d.pw ? ' ' + d.pw : '') + ' ' + d.cutLower; },
    function (d) { return cap1(d.color) + ' ' + d.cutLower + ', booty out — rate the fit'; },
    function (d) { return 'Royal ' + d.color + ' ' + d.cutLower + ' — which angle wins?'; },
    function (d) { return 'Thong collector pull: ' + d.color + ' ' + d.cutLower; },
    function (d) { return 'Would you stop scrolling for ' + d.color + '? ' + d.cut + ' reveal'; },
    function (d) { return cap1(d.color) + ' ' + d.cutLower + (d.video ? ' on loop' : ' mirror shot') + ' — stay till the end'; }
  ];
  var CAPTION_TEMPLATES = [
    function (d) { return 'Pulled the ' + d.color + (d.pw ? ' ' + d.pw : '') + ' ' + d.cutLower + ' from the collection and had to show it off. Locs down, booty out, royal attitude. Which angle is your favorite?'; },
    function (d) { return cap1(d.color) + ' ' + d.cutLower + ' today. Slow turn, clean lines, no apologies. Tell me if this pair makes the rotation.'; },
    function (d) { return 'Thong collector check: ' + d.color + (d.pw ? ' ' + d.pw : '') + ' ' + d.cutLower + '. Pantyboy energy with a royal attitude. Drop a comment if you want the next pair.'; },
    function (d) { return 'New ' + d.cutLower + ' fit: ' + d.color + '. Wait for the turn at the end. Rate it from 1 to 10.'; },
    function (d) { return 'The ' + d.color + ' ' + d.cutLower + ' hits different from the back. Locs down, booty out. Save this one for later.'; },
    function (d) { return cap1((d.pw ? d.pw + ' ' : '') + d.cutLower) + ' in ' + d.color + ', straight from the archive. Confident, playful, and made to be looked at twice.'; }
  ];

  function describe(sel, kind, warmup) {
    var color = (sel.color || '').trim().toLowerCase() || 'bold';
    return { color: color, cut: sel.cut || 'Thong', cutLower: (sel.cut || 'Thong').toLowerCase(), pw: patternWord(sel.pattern), video: kind === 'video', warmup: warmup, toy: !!sel.toy };
  }
  function generateCopy(sel, kind, warmup, seed) {
    var d = describe(sel, kind, warmup);
    var ti = ((seed % TITLE_TEMPLATES.length) + TITLE_TEMPLATES.length) % TITLE_TEMPLATES.length;
    var ci = ((Math.floor(seed / 2)) % CAPTION_TEMPLATES.length + CAPTION_TEMPLATES.length) % CAPTION_TEMPLATES.length;
    var title = TITLE_TEMPLATES[ti](d);
    if (d.toy && seed % 2 === 0) title += ' — toy session';
    if (d.warmup && ti % 3 === 1 && title.indexOf('warm-up') < 0) title += ' — warm-up loop';
    var caption = CAPTION_TEMPLATES[ci](d);
    if (d.toy) caption += ' Toy session energy all the way through.';
    caption += '\n\n' + CROSS_PROMO;
    var tags = ['#GayBlack', '#Pantyboy', '#BlackMaleBooty', '#BootyBoys', '#BoysInThongs', cutTag(d.cut)];
    var ct = colorTag(sel.color); if (ct) tags.push(ct);
    if (sel.pattern === 'Lace / Mesh') tags.push('#Lace');
    else if (sel.pattern === 'Satin / Metallic') tags.push('#Satin');
    else if (sel.pattern === 'Print') tags.push('#Print');
    if (d.toy) tags.push('#ToyPlay');
    tags.push('#18Plus');
    return { title: title, caption: caption, tags: tags.join(' ') };
  }

  function blobToBase64(blob) {
    return blobToDataURL(blob).then(function (d) { return d.split(',')[1]; });
  }
  function geminiAnalyze(thumbBlob, hint) {
    var key = getGeminiKey();
    if (!key || !thumbBlob) return Promise.resolve(null);
    return blobToBase64(thumbBlob).then(function (b64) {
      var prompt = 'You help an adult content creator catalog his own photos and clips of himself wearing men\'s underwear. ' +
        'Look at this preview image and reply with ONLY a JSON object with these keys: ' +
        'title (short punchy teaser title), color (plain color name of the underwear, e.g. "hot pink"), ' +
        'cut (exactly one of: "Thong", "G-String", "Side-Tie G-String", "Cheeky Brief", "Low-Rise Bikini Brief"), ' +
        'pattern (exactly one of: "Solid", "Print", "Lace / Mesh", "Satin / Metallic"), ' +
        'faceVisible (boolean, true if the face is clearly visible), hasToy (boolean), ' +
        'album (one of: ' + state.albums.map(function (a) { return '"' + a.name + '"'; }).join(', ') + '), ' +
        'platforms (array from: ' + PLATFORMS.join(', ') + '), ' +
        'caption (playful confident plain-text caption, no emojis, ending with: ' + CROSS_PROMO + '), ' +
        'tags (space-separated hashtags), notes (short private note). ' +
        'Context: media type ' + hint.kind + (hint.duration ? ', duration ' + Math.round(hint.duration) + 's' : '') + '.';
      var ctrl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 20000);
      return fetch('https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: thumbBlob.type || 'image/jpeg', data: b64 } }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.8 }
        }),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) { clearTimeout(timer); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (j) {
          var txt = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0].text;
          if (!txt) throw new Error('empty response');
          var fence = String.fromCharCode(96, 96, 96);
          txt = txt.trim();
          if (txt.indexOf(fence) === 0) txt = txt.slice(fence.length).replace(/^json/, '').trim();
          if (txt.lastIndexOf(fence) === txt.length - fence.length && txt.length >= fence.length) txt = txt.slice(0, txt.length - fence.length).trim();
          return JSON.parse(txt);
        });
    }).catch(function () { return null; });
  }
  // Per-file face check across the whole batch. If ANY file shows a face, Face Check
  // flips to Face Visible (Private Only) and the pill names which photos.
  function checkBatchFaces(s, aiCall) {
    if (queueRef.length < 2) return Promise.resolve(s);
    var faces = [];
    var chain = Promise.resolve();
    queueRef.forEach(function (qq, i) {
      if (i === 0 && s.face) { if (s.face === 'visible') faces.push(i + 1); return; }
      chain = chain.then(function () {
        var src = qq.thumb || (qq.kind === 'image' ? qq.file : null);
        var local = function () { return detectFacesLocal(src).then(function (v) { if (v === true) faces.push(i + 1); }); };
        if (!aiCall) return local();
        return analyzeQueueItem(qq).then(function (hs) { return aiCall(src, hs); }).then(function (g) {
          if (g && !g.fallback && typeof g.faceVisible === 'boolean') { if (g.faceVisible) faces.push(i + 1); }
          else return local();
        }, local);
      });
    });
    return chain.then(function () {
      s.faceCount = queueRef.length;
      s.facePhotos = faces;
      if (faces.length) s.face = 'visible';
      return s;
    });
  }
  var queueRef = [];
  // Server-side Gemini Vision proxy (Cloud Run + Vertex AI). Only a small resized
  // preview JPEG is sent; nothing is stored. Returns null / {fallback:true} on any failure.
  function serverVisionAnalyze(thumbBlob, hint) {
    if (!VISION_ENDPOINT || !thumbBlob) return Promise.resolve(null);
    return blobToBase64(thumbBlob).then(function (b64) {
      var ctrl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 25000);
      return fetch(VISION_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: b64, mimeType: thumbBlob.type || 'image/jpeg', mediaType: hint.kind || 'photo', durationSec: hint.duration || 0, fileName: hint.fileName || '' }),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) { clearTimeout(timer); return r.json().catch(function () { return null; }); });
    }).catch(function () { return null; });
  }

  function mergeGemini(s, g) {
    if (!g || typeof g !== 'object') return s;
    if (typeof g.color === 'string' && g.color.trim()) s.color = g.color.trim().toLowerCase();
    if (CUTS.indexOf(g.cut) >= 0) s.cut = g.cut;
    if (PATTERNS.indexOf(g.pattern) >= 0) s.pattern = g.pattern;
    if (typeof g.faceVisible === 'boolean') s.face = g.faceVisible ? 'visible' : 'faceless';
    if (typeof g.hasToy === 'boolean' && g.hasToy) s.toy = true;
    if (typeof g.album === 'string') {
      // Only trust "AI vs Real" when the file name says it is AI art.
      var aiName = /\b(ai|gemini|grok|anime)\b/i.test(String(s.fileName || '').replace(/[_\-\.]+/g, ' '));
      if (!(g.album === 'AI vs Real' && !aiName && !s.ai)) { var a = findAlbum(g.album); if (a) s.albumId = a; }
    }
    if (Array.isArray(g.platforms)) { var p = g.platforms.filter(function (x) { return PLATFORMS.indexOf(x) >= 0; }); if (p.length) s.platforms = p; }
    if (typeof g.title === 'string' && g.title.trim()) s.title = g.title.trim();
    if (typeof g.caption === 'string' && g.caption.trim()) s.caption = g.caption.trim().indexOf('allmylinks.com/blkmalethonger8') >= 0 ? g.caption.trim() : g.caption.trim() + '\n\n' + CROSS_PROMO;
    if (typeof g.tags === 'string' && g.tags.trim()) s.tags = g.tags.trim();
    else if (Array.isArray(g.tags)) s.tags = g.tags.join(' ');
    if (typeof g.notes === 'string' && g.notes.trim()) s.geminiNotes = g.notes.trim();
    s.ai_used = true;
    return s;
  }

  /* ---------- PIN (optional, stored only in this browser) ---------- */
  function getPinRecord() { try { return JSON.parse(localStorage.getItem(PIN_KEY) || 'null'); } catch (e) { return null; } }
  function randomSalt() { var a = new Uint8Array(16); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function hashPin(pin, salt) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  function validPin(p) { return /^\d{4,8}$/.test(p); }

  /* ---------- unlock / lock ---------- */
  function setHash(on) {
    try {
      var url = location.pathname + location.search + (on ? '#vault' : '');
      history.replaceState(null, '', url);
    } catch (e) {}
  }
  function ensureRoot() {
    if (state.root) return state.root;
    state.root = h('div', { id: 'vaultRoot', role: 'region', 'aria-label': 'Catalog and Archive' });
    document.body.appendChild(state.root);
    return state.root;
  }
  function requestOpen() {
    if (state.unlocked) return;
    if (getPinRecord()) showPinGate();
    else unlock();
  }
  function unlock() {
    state.unlocked = true;
    ensureRoot();
    document.body.classList.add('vault-open');
    setHash(true);
    loadAll().then(renderVault).catch(function (e) {
      state.root.textContent = '';
      state.root.appendChild(h('div', { class: 'v-main' }, [h('p', { text: 'Could not open local storage in this browser: ' + (e && e.message || e) })]));
    });
  }
  function lock() {
    state.unlocked = false;
    closeOverlays();
    document.body.classList.remove('vault-open');
    if (state.root) { state.root.remove(); state.root = null; }
    state.urls.forEach(function (u) { URL.revokeObjectURL(u); });
    state.urls.clear();
    setHash(false);
    window.scrollTo(0, 0);
  }
  function showPinGate() {
    var root = ensureRoot();
    document.body.classList.add('vault-open');
    root.textContent = '';
    var input = h('input', { type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '8', autocomplete: 'off', 'aria-label': 'PIN', placeholder: '••••' });
    var err = h('div', { class: 'v-err' });
    function attempt() {
      var rec = getPinRecord();
      hashPin(input.value, rec.salt).then(function (hx) {
        if (hx === rec.hash) { unlock(); }
        else { err.textContent = 'Wrong PIN. Try again.'; input.value = ''; input.focus(); }
      });
    }
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') attempt(); });
    root.appendChild(h('div', { class: 'v-pin' }, [
      h('div', { class: 'v-pin-card' }, [
        crownSvg(),
        h('h2', { text: 'Catalog & Archive' }),
        h('div', { class: 'v-note', text: 'Enter your PIN to unlock.' }),
        input, err,
        h('div', { class: 'v-actions', style: 'justify-content:center' }, [
          h('button', { class: 'v-btn primary', type: 'button', onclick: attempt, text: 'Unlock' }),
          h('button', { class: 'v-btn', type: 'button', onclick: lock, text: 'Back to Public Hub' })
        ])
      ])
    ]));
    setTimeout(function () { input.focus(); }, 50);
  }
  function crownSvg() {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 64 64'); s.setAttribute('width', '52'); s.setAttribute('height', '52'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<path d="M10 44 L18 16 L32 31 L46 16 L54 44 Z" fill="none" stroke="#d4af37" stroke-width="2.4" stroke-linejoin="round"/><path d="M10 49 H54" stroke="#d4af37" stroke-width="2.4" stroke-linecap="round"/>';
    return s;
  }

  /* ---------- overlays ---------- */
  var overlays = [];
  function openSheet(title, bodyNodes, opts) {
    opts = opts || {};
    var ov = h('div', { class: 'v-overlay' });
    var sheet = h('div', { class: 'v-sheet' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    var close = function () { ov.remove(); overlays = overlays.filter(function (o) { return o !== ov; }); if (opts.onClose) opts.onClose(); };
    sheet.appendChild(h('div', { class: 'v-sheet-head' }, [
      h('h3', { text: title }),
      h('button', { class: 'v-x', type: 'button', 'aria-label': 'Close', onclick: close, text: '×' })
    ]));
    var footer = null;
    bodyNodes.forEach(function (n) {
      if (!n) return;
      if (n.classList && n.classList.contains('v-savebar')) { footer = n; return; }
      sheet.appendChild(n);
    });
    if (footer) sheet.appendChild(footer);
    ov.appendChild(sheet);
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.body.appendChild(ov);
    overlays.push(ov);
    return { close: close, sheet: sheet };
  }
  function closeOverlays() { overlays.forEach(function (o) { o.remove(); }); overlays = []; }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && overlays.length) { overlays[overlays.length - 1].remove(); overlays.pop(); } });

  /* ---------- form controls ---------- */
  function field(label, control) { return h('div', { class: 'v-field' }, [h('label', { text: label }), control]); }
  function textInput(value, placeholder, type) { return h('input', { type: type || 'text', value: value || '', placeholder: placeholder || '' }); }
  function textarea(value, placeholder) { var t = h('textarea', { placeholder: placeholder || '' }); t.value = value || ''; return t; }
  function selectEl(options, value) {
    var s = h('select');
    options.forEach(function (o) { var op = h('option', { value: o.value, text: o.label }); if (o.value === value) op.selected = true; s.appendChild(op); });
    return s;
  }
  function segmented(options, value, onChange, cls) {
    var wrap = h('div', { class: 'v-seg' + (cls ? ' ' + cls : '') });
    var current = value;
    options.forEach(function (o) {
      var b = h('button', { type: 'button', text: o.label, 'data-v': o.value, class: o.value === current ? 'on' + (o.tone ? ' ' + o.tone : '') : '' });
      b.addEventListener('click', function () {
        current = o.value;
        Array.prototype.forEach.call(wrap.children, function (c) { c.className = ''; });
        b.className = 'on' + (o.tone ? ' ' + o.tone : '');
        onChange(current);
      });
      wrap.appendChild(b);
    });
    return wrap;
  }
  function chipMulti(options, selected, onChange) {
    var wrap = h('div', { class: 'v-chips' });
    var set = selected.slice();
    options.forEach(function (o) {
      var b = h('button', { type: 'button', class: 'v-chip' + (set.indexOf(o) >= 0 ? ' on' : ''), text: o });
      b.addEventListener('click', function () {
        // Re-read from the DOM so programmatic updates (switching queued files) stay in sync.
        set = Array.prototype.filter.call(wrap.children, function (c) { return c.classList.contains('on'); }).map(function (c) { return c.textContent; });
        var i = set.indexOf(o); if (i >= 0) set.splice(i, 1); else set.push(o);
        b.classList.toggle('on', set.indexOf(o) >= 0);
        onChange(set.slice());
      });
      wrap.appendChild(b);
    });
    return wrap;
  }
  function albumOptions() { return state.albums.map(function (a) { return { value: a.id, label: a.name }; }); }
  function albumName(id) { var a = state.albums.filter(function (x) { return x.id === id; })[0]; return a ? a.name : 'No album'; }

  function defaults() {
    return { title: '', albumId: state.albums[0] ? state.albums[0].id : null, cut: 'Thong', color: '', pattern: 'Solid', face: 'faceless', toy: false, status: 'Raw', platforms: [], caption: '', tags: '', sourceLink: '', notes: '' };
  }

  /* shared metadata fields for add + edit. model is mutated in place. */
  function metaFields(model, opts) {
    opts = opts || {};
    var refs = opts.refs || {};
    var nodes = [];
    var title = null;
    if (!opts.noTitle) { title = textInput(model.title, 'Teaser title'); title.addEventListener('input', function () { model.title = title.value; }); if (!opts.hideTitle) nodes.push(field('Title / Teaser Title', title)); refs.title = title; }
    var album = selectEl(albumOptions(), model.albumId);
    album.addEventListener('change', function () { model.albumId = album.value; });
    var cut = selectEl(CUTS.map(function (c) { return { value: c, label: c }; }), model.cut || 'Thong');
    cut.addEventListener('change', function () { model.cut = cut.value; });
    nodes.push(h('div', { class: 'v-row2' }, [field('Album', album), field('Cut', cut)]));
    refs.album = album; refs.cut = cut;
    var color = textInput(model.color, 'e.g. black, red, lime green');
    color.addEventListener('input', function () { model.color = color.value; });
    var pattern = selectEl(PATTERNS.map(function (p) { return { value: p, label: p }; }), model.pattern || 'Solid');
    pattern.addEventListener('change', function () { model.pattern = pattern.value; });
    nodes.push(h('div', { class: 'v-row2' }, [field('Color', color), field('Pattern', pattern)]));
    refs.color = color; refs.pattern = pattern;
    var faceSeg = segmented([
      { value: 'faceless', label: 'Faceless (Public-Safe)', tone: 'safe' },
      { value: 'visible', label: 'Face Visible (Private Only)' , tone: 'visible' }
    ], model.face || 'faceless', function (v) { model.face = v; }, 'face');
    nodes.push(field('Face Check', faceSeg)); refs.face = faceSeg;
    var toySeg = segmented([
      { value: 'no', label: 'No Toy' }, { value: 'yes', label: 'With Toy' }
    ], model.toy ? 'yes' : 'no', function (v) { model.toy = v === 'yes'; });
    nodes.push(field('Toy', toySeg)); refs.toy = toySeg;
    var statusSeg = segmented(STATUSES.map(function (s) { return { value: s, label: s }; }), model.status || 'Raw', function (v) { model.status = v; });
    nodes.push(field('Status', statusSeg)); refs.status = statusSeg;
    var platChips = chipMulti(PLATFORMS, model.platforms || [], function (v) { model.platforms = v; });
    nodes.push(field('Target Platforms', platChips)); refs.platforms = platChips;
    var cap = textarea(model.caption, 'Draft caption or copy'); cap.addEventListener('input', function () { model.caption = cap.value; });
    nodes.push(field('Post Kit · Draft Caption / Copy', cap)); refs.caption = cap;
    var tags = textInput(model.tags, '#thong #pantyboy ...'); tags.addEventListener('input', function () { model.tags = tags.value; });
    nodes.push(field('Post Kit · Tags / Hashtags', tags)); refs.tags = tags;
    var src = textInput(model.sourceLink, 'Optional link to the source file', 'url'); src.addEventListener('input', function () { model.sourceLink = src.value; }); refs.source = src;
    nodes.push(field('Post Kit · Source Link (optional)', src));
    var notes = textarea(model.notes, 'Private notes'); notes.addEventListener('input', function () { model.notes = notes.value; });
    nodes.push(field('Post Kit · Private Notes', notes)); refs.notes = notes;
    return nodes;
  }
  function setSeg(seg, value) {
    if (!seg) return;
    Array.prototype.forEach.call(seg.children, function (b) {
      var on = b.getAttribute('data-v') === value;
      var tone = '';
      if (seg.classList.contains('face')) tone = value === 'visible' ? ' visible' : ' safe';
      b.className = on ? 'on' + tone : '';
    });
  }
  function syncRefs(refs, model) {
    if (refs.title) refs.title.value = model.title || '';
    if (refs.album && model.albumId) refs.album.value = model.albumId;
    if (refs.cut) refs.cut.value = model.cut || 'Thong';
    if (refs.color) refs.color.value = model.color || '';
    if (refs.pattern) refs.pattern.value = model.pattern || 'Solid';
    setSeg(refs.face, model.face || 'faceless');
    setSeg(refs.toy, model.toy ? 'yes' : 'no');
    setSeg(refs.status, model.status || 'Raw');
    if (refs.platforms) Array.prototype.forEach.call(refs.platforms.children, function (b) { b.classList.toggle('on', (model.platforms || []).indexOf(b.textContent) >= 0); });
    if (refs.caption) refs.caption.value = model.caption || '';
    if (refs.tags) refs.tags.value = model.tags || '';
    if (refs.notes) refs.notes.value = model.notes || '';
    if (refs.source) refs.source.value = model.sourceLink || '';
  }
  var META_KEYS = ['title', 'albumId', 'cut', 'color', 'pattern', 'face', 'toy', 'status', 'platforms', 'caption', 'tags', 'sourceLink', 'notes'];
  function copyMeta(from, to) {
    META_KEYS.forEach(function (k) { to[k] = k === 'platforms' ? (from[k] || []).slice() : from[k]; });
    return to;
  }

  /* ---------- Add Item ---------- */
  function openAdd() {
    var queue = []; // {file, thumb, title, kind, autoTitle}
    var linkMode = false;
    var model = defaults();
    var refs = {};
    var copySeed = Math.floor(Math.random() * 14);
    var lastSuggestion = null;
    var userAlbumPicked = false;
    if (state.filters.album !== 'all') { model.albumId = state.filters.album; userAlbumPicked = true; }

    var fileInput = h('input', { type: 'file', accept: 'image/*,video/*', multiple: true });
    var dropBtn = h('button', { class: 'v-btn primary', type: 'button', onclick: function () { fileInput.click(); }, text: 'Choose Photos / Videos' });
    var progress = h('div', { class: 'v-progress' });
    var drop = h('div', { class: 'v-drop' }, [
      h('p', { text: 'Choose photos or videos from this device, or drag and drop them here.' }),
      dropBtn,
      fileInput, progress
    ]);
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
    fileInput.addEventListener('change', function () { addFiles(fileInput.files); fileInput.value = ''; });

    var analyzeBtn = h('button', { class: 'v-btn v-analyze', type: 'button', text: '✨ Auto-Analyze & Pre-Fill' });
    var freshBtn = h('button', { class: 'v-btn v-analyze', type: 'button', text: '↻ Fresh Copy Idea' });
    var pill = h('div', { class: 'v-detect', hidden: true, role: 'status' });
    var analyzeBar = h('div', { class: 'v-analyze-bar', hidden: true }, [h('div', { class: 'v-detail-actions v-analyze-actions' }, [analyzeBtn, freshBtn]), pill]);

    var queueBox = h('div', { class: 'v-queue' });
    var selected = 0;
    var editLabel = h('div', { class: 'v-editlabel', hidden: true });
    function baseName(f) { return f.name.replace(/\.[^.]+$/, ''); }
    function sel() { return queue[selected] || null; }
    function noun(q) { return q && q.kind === 'video' ? 'Video' : 'Photo'; }
    // The form edits 'model'; every change is mirrored into the selected file's own meta.
    function flushModel() {
      var q = sel();
      if (q && !linkMode) copyMeta(model, q.meta);
    }
    function loadSelected() {
      var q = sel();
      if (q && !linkMode) { copyMeta(q.meta, model); model.platforms = (q.meta.platforms || []).slice(); }
      syncRefs(refs, model);
      updateEditLabel();
    }
    function updateEditLabel() {
      var q = sel();
      if (!q || linkMode || queue.length < 2) { editLabel.hidden = true; return; }
      editLabel.hidden = false;
      editLabel.textContent = 'Editing ' + noun(q) + ' ' + (selected + 1) + ' of ' + queue.length + ' (tap any photo above to switch)';
    }
    function selectFile(i) {
      if (i < 0 || i >= queue.length) return;
      flushModel();
      selected = i;
      loadSelected();
      renderQueue();
      updatePill();
    }
    function badgeText(q) {
      var m = q.meta;
      if (q.analyzing) return 'Analyzing…';
      if (!q.analyzed) return 'Not analyzed yet';
      var parts = [cap1(m.color || 'color unknown'), m.pattern, m.cut];
      parts.push(m.face === 'visible' ? 'Face Visible' : 'Faceless');
      if (m.toy) parts.push('With Toy');
      return (q.visionUsed ? 'Gemini · ' : 'On-device · ') + parts.join(' · ');
    }
    function updateCompact() {
      var has = queue.length > 0;
      drop.classList.toggle('compact', has);
      dropBtn.textContent = has ? '+ Add More Photos / Videos' : 'Choose Photos / Videos';
      analyzeBar.hidden = linkMode ? false : !has;
      saveBtn.textContent = queue.length > 1 && !linkMode ? 'Save ' + queue.length + ' Items' : 'Save Item';
      queueRef = queue;
      updateEditLabel();
    }
    function renderQueue() {
      updateCompact();
      queueBox.textContent = '';
      queue.forEach(function (q, i) {
        var thumb = q.thumb ? h('img', { src: URL.createObjectURL(q.thumb), alt: '' }) : h('div', { class: 'v-qph', text: q.kind === 'video' ? 'VIDEO' : 'FILE' });
        var t = h('input', { type: 'text', value: q.meta.title || '', placeholder: 'Teaser title' });
        t.addEventListener('input', function () { q.meta.title = t.value; q.autoTitle = false; if (i === selected) model.title = t.value; });
        t.addEventListener('focus', function () { if (i !== selected) selectFile(i); });
        var badge = h('div', { class: 'v-qbadge' + (q.meta.face === 'visible' && q.analyzed ? ' face' : ''), text: badgeText(q) });
        var main = h('div', { class: 'v-qmain' }, [t, badge]);
        var row = h('div', { class: 'v-qitem' + (i === selected ? ' active' : ''), 'data-i': String(i) }, [thumb, main, h('button', { type: 'button', 'aria-label': 'Remove', text: '×', onclick: function (e) {
          e.stopPropagation();
          flushModel();
          queue.splice(i, 1);
          if (selected > i || selected >= queue.length) selected = Math.max(0, selected - 1);
          loadSelected(); renderQueue(); updatePill();
        } })]);
        row.addEventListener('click', function (e) { if (e.target === t) return; if (i !== selected) selectFile(i); });
        queueBox.appendChild(row);
      });
    }
    function newQueueItem(f, thumb) {
      var meta = defaults();
      if (state.filters.album !== 'all') meta.albumId = state.filters.album;
      meta.title = baseName(f);
      return { file: f, thumb: thumb, meta: meta, autoTitle: true, analyzed: false, analyzing: false, visionUsed: false, suggestion: null, copySeed: Math.floor(Math.random() * 14), userAlbumPicked: state.filters.album !== 'all', kind: /^video\//.test(f.type) || /\.(mov|mp4)$/i.test(f.name) ? 'video' : 'image' };
    }
    function addFiles(files) {
      var list = Array.prototype.slice.call(files || []).filter(function (f) { return /^(image|video)\//.test(f.type) || /\.(heic|heif|mov|mp4|jpe?g|png|webp)$/i.test(f.name); });
      if (!list.length) return;
      flushModel();
      var firstNew = queue.length;
      var n = 0; progress.textContent = 'Preparing previews…';
      var chain = Promise.resolve();
      var added = [];
      list.forEach(function (f) {
        chain = chain.then(function () { return makeThumb(f); }).then(function (thumb) {
          var q = newQueueItem(f, thumb);
          queue.push(q); added.push(q);
          n++; progress.textContent = 'Preparing previews… ' + n + '/' + list.length;
        });
      });
      chain.then(function () {
        progress.textContent = '';
        if (firstNew === 0) selected = 0;
        loadSelected();
        renderQueue();
        return analyzeItems(added, false);
      });
    }

    function kindOf(q) { return q && q.kind === 'video' ? 'video' : 'photo'; }

    // Writes one file's own analysis into that file's own meta object.
    function applyToItem(q, s, overwrite) {
      var m = q.meta;
      function put(key, val) {
        if (val === null || val === undefined || val === '') return;
        var cur = m[key];
        var isDefault = (key === 'cut' && cur === 'Thong') || (key === 'pattern' && cur === 'Solid') || (key === 'face' && cur === 'faceless');
        var blank = cur === '' || cur === null || (Array.isArray(cur) && !cur.length);
        if (overwrite || blank || isDefault) m[key] = val;
      }
      put('cut', s.cut);
      put('color', s.color);
      put('pattern', s.pattern);
      if (s.face) put('face', s.face);
      if (s.toy && (overwrite || !m.toy)) m.toy = true;
      if (s.albumId && (overwrite || !q.userAlbumPicked)) m.albumId = s.albumId;
      if (overwrite || !(m.platforms || []).length) m.platforms = (s.platforms || []).slice();
      var copy = generateCopy({ cut: m.cut, color: m.color, pattern: m.pattern, toy: m.toy }, s.kind, s.warmup, q.copySeed);
      if ((overwrite || q.autoTitle || !m.title || m.title === baseName(q.file)) && (s.title || copy.title)) { m.title = s.title || copy.title; q.autoTitle = true; }
      if (overwrite || !m.caption) m.caption = s.caption || copy.caption;
      if (overwrite || !m.tags) m.tags = s.tags || copy.tags;
      var notes = [];
      if (s.warmup) notes.push(WARMUP_NOTE);
      if (m.toy) notes.push(TOY_NOTE);
      if (s.geminiNotes) notes.push(s.geminiNotes);
      if (m.face === 'visible' && !notes.some(function (x) { return /face/i.test(x); })) notes.push('Face visible: keep this private only, not for public posts.');
      if (overwrite) m.notes = notes.join('\n');
      else notes.forEach(function (nn) { if ((m.notes || '').indexOf(nn) < 0) m.notes = m.notes ? m.notes + '\n' + nn : nn; });
      q.analyzed = true;
      q.visionUsed = !!s.ai_used;
      q.suggestion = s;
    }

    function analyzeOne(q) {
      q.analyzing = true;
      return analyzeQueueItem(q).then(function (s) {
        var hasKey = !!getGeminiKey();
        var call = hasKey ? geminiAnalyze : (VISION_ENDPOINT ? serverVisionAnalyze : null);
        if (!call) return s;
        return call(q.thumb || (q.kind === 'image' ? q.file : null), s).then(function (g) {
          if (g && !g.fallback) return mergeGemini(s, g);
          return s;
        }, function () { return s; });
      }).then(function (s) { q.analyzing = false; return s; }, function (e) { q.analyzing = false; throw e; });
    }

    function updatePill() {
      if (!queue.length) { pill.hidden = true; return; }
      pill.hidden = false;
      var q = sel();
      if (!q) return;
      if (queue.some(function (x) { return x.analyzing; })) { pill.textContent = 'Analyzing ' + queue.length + (queue.length > 1 ? ' files individually…' : ' file…'); return; }
      var txt;
      if (queue.length > 1) {
        txt = (q.visionUsed ? 'Gemini Vision · ' : 'On-device fallback · ') + noun(q) + ' ' + (selected + 1) + ' of ' + queue.length + ' · ' + badgeText(q).replace(/^(Gemini|On-device) · /, '');
        var faces = [];
        queue.forEach(function (x, i) { if (x.analyzed && x.meta.face === 'visible') faces.push(i + 1); });
        if (faces.length) txt += ' · Face in ' + noun(q).toLowerCase() + ' ' + faces.join(', ') + ' (Private Only)';
      } else {
        txt = badgeText(q).replace(/^Gemini · /, 'Gemini Vision · ').replace(/^On-device · /, 'On-device fallback · ');
      }
      pill.textContent = txt;
    }

    function analyzeItems(items, overwrite) {
      if (!queue.length) { toast('Choose a photo or video first.'); return Promise.resolve(); }
      flushModel();
      items.forEach(function (q) { q.analyzing = true; });
      analyzeBtn.disabled = true; freshBtn.disabled = true;
      renderQueue(); updatePill();
      return Promise.all(items.map(function (q) {
        return analyzeOne(q).then(function (s) { applyToItem(q, s, overwrite); }, function () { q.analyzed = false; });
      })).then(function () {
        loadSelected();
        renderQueue();
        updatePill();
      }).catch(function () {
        pill.textContent = 'Could not analyze these files. Fill the fields manually.';
      }).then(function () { analyzeBtn.disabled = false; freshBtn.disabled = false; });
    }
    function runAnalyze(overwrite) { return analyzeItems(queue.slice(), overwrite); }

    function freshCopy() {
      copySeed++;
      if (linkMode || !queue.length) {
        var copy0 = generateCopy({ cut: model.cut, color: model.color, pattern: model.pattern, toy: model.toy }, 'photo', false, copySeed);
        model.title = copy0.title; model.caption = copy0.caption; model.tags = copy0.tags;
        if (linkMode) linkTitle.value = copy0.title;
        syncRefs(refs, model);
        pill.hidden = false;
        pill.textContent = 'Fresh copy idea · ' + [cap1((model.color || 'bold').toLowerCase()), model.pattern, model.cut].join(' · ');
        return;
      }
      flushModel();
      var q = sel();
      var m = q.meta;
      q.copySeed = (q.copySeed || 0) + 1;
      var copy = generateCopy({ cut: m.cut, color: m.color, pattern: m.pattern, toy: m.toy }, kindOf(q), !!(q.suggestion && q.suggestion.warmup), q.copySeed + copySeed);
      m.title = copy.title; m.caption = copy.caption; m.tags = copy.tags; q.autoTitle = true;
      loadSelected();
      renderQueue();
      pill.hidden = false;
      pill.textContent = 'Fresh copy idea · ' + noun(q) + ' ' + (selected + 1) + ' · ' + [cap1((m.color || 'bold').toLowerCase()), m.pattern, m.cut].join(' · ');
    }
    analyzeBtn.addEventListener('click', function () {
      if (!queue.length) { if (linkMode) freshCopy(); else toast('Choose a photo or video first.'); return; }
      copySeed++;
      runAnalyze(true);
    });
    freshBtn.addEventListener('click', freshCopy);

    var linkUrl = textInput('', 'https://… link to the file', 'url');
    var linkTitle = textInput('', 'Teaser title');
    var linkBox = h('div', { hidden: true }, [field('Link', linkUrl), field('Title / Teaser Title', linkTitle)]);
    var modeSeg = segmented([{ value: 'files', label: 'Upload Files' }, { value: 'link', label: 'Link Only' }], 'files', function (v) {
      linkMode = v === 'link';
      drop.hidden = linkMode; queueBox.hidden = linkMode; linkBox.hidden = !linkMode;
      updateCompact();
    });

    var fields = metaFields(model, { refs: refs, hideTitle: true });
    refs.album.addEventListener('change', function () { var q = sel(); if (q) q.userAlbumPicked = true; });
    // Mirror every form edit into the selected file's own metadata.
    function mirror() {
      flushModel();
      var q = sel();
      if (!q || linkMode) return;
      var rows = queueBox.querySelectorAll('.v-qitem');
      var row = rows[selected];
      if (!row) return;
      var badge = row.querySelector('.v-qbadge');
      if (badge && q.analyzed) { badge.textContent = badgeText(q); badge.classList.toggle('face', q.meta.face === 'visible'); }
    }


    var saveBtn = h('button', { class: 'v-btn primary', type: 'button', text: 'Save Item' });
    var body = [field('Add From', modeSeg), drop, analyzeBar, queueBox, editLabel, linkBox].concat(fields, [
      h('div', { class: 'v-note', text: 'Files stay in this browser only. Analysis runs on this device unless Gemini Vision is available.' }),
      h('div', { class: 'v-savebar' }, [saveBtn])
    ]);
    var ref = openSheet('Add Item', body, { wide: true });
    ['input', 'change', 'click'].forEach(function (ev) { ref.sheet ? ref.sheet.addEventListener(ev, function () { setTimeout(mirror, 0); }) : null; });
    if (!ref.sheet) { var sh = editLabel.closest('.v-sheet'); if (sh) ['input', 'change', 'click'].forEach(function (ev) { sh.addEventListener(ev, function () { setTimeout(mirror, 0); }); }); }

    saveBtn.addEventListener('click', function () {
      var now = Date.now();
      flushModel();
      var base = { albumId: model.albumId, cut: model.cut, color: (model.color || '').trim(), pattern: model.pattern, face: model.face, toy: model.toy, status: model.status, platforms: model.platforms.slice(), caption: model.caption, tags: model.tags, sourceLink: (model.sourceLink || '').trim(), notes: model.notes };
      var newItems = [];
      if (linkMode) {
        var url = linkUrl.value.trim();
        if (!url) { toast('Add a link first.'); return; }
        newItems.push(Object.assign({ id: uid(), kind: 'link', title: linkTitle.value.trim() || model.title.trim() || 'Linked item', link: url, blob: null, thumb: null, mime: '', size: 0, created: now, updated: now }, base, { sourceLink: base.sourceLink || url }));
      } else {
        if (!queue.length) { toast('Choose at least one photo or video, or switch to Link Only.'); return; }
        queue.forEach(function (q, i) {
          var m = q.meta;
          var t = (m.title || '').trim();
          if (!t || t === baseName(q.file)) t = generateCopy({ cut: m.cut, color: m.color, pattern: m.pattern, toy: m.toy }, q.kind === 'video' ? 'video' : 'photo', false, q.copySeed || 0).title;
          // Each file is saved with its OWN metadata, never Photo 1's.
          newItems.push({ id: uid(), kind: q.kind, title: t || 'Untitled', blob: q.file, thumb: q.thumb, mime: q.file.type, size: q.file.size, fileName: q.file.name, created: now + i, updated: now + i,
            albumId: m.albumId, cut: m.cut, color: (m.color || '').trim(), pattern: m.pattern, face: m.face, toy: !!m.toy, status: m.status, platforms: (m.platforms || []).slice(), caption: m.caption, tags: m.tags, sourceLink: (m.sourceLink || '').trim(), notes: m.notes });
        });
      }
      saveBtn.disabled = true;
      tx('items', 'readwrite', function (t) { newItems.forEach(function (it) { t.objectStore('items').put(it); }); })
        .then(function () { ref.close(); toast(newItems.length + (newItems.length === 1 ? ' item' : ' items') + ' saved'); return loadAll(); })
        .then(renderVault)
        .catch(function (e) { saveBtn.disabled = false; toast('Could not save: ' + (e && e.message || e)); });
    });
  }

  /* ---------- Detail / Edit ---------- */
  function copyText(text, label) {
    if (!text) { toast('No ' + label.toLowerCase() + ' to copy'); return; }
    function fallback() {
      var ta = h('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast(label + ' copied'); } catch (e) { toast('Copy failed'); }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { toast(label + ' copied'); }, fallback);
    else fallback();
  }

  function openDetail(id) {
    var item = state.items.filter(function (x) { return x.id === id; })[0];
    if (!item) return;
    var model = JSON.parse(JSON.stringify(Object.assign(defaults(), item, { blob: undefined, thumb: undefined })));
    var nodes = [];
    var prev = h('div', { class: 'v-preview' });
    if (item.kind === 'video' && item.blob) {
      prev.appendChild(h('video', { src: urlFor(item, 'full'), controls: true, playsinline: true, preload: 'metadata', poster: item.thumb ? urlFor(item, 'thumb') : null }));
    } else if (item.blob || item.thumb) {
      prev.appendChild(h('img', { src: urlFor(item, item.blob ? 'full' : 'thumb'), alt: '' }));
    } else {
      var lr = h('div', { class: 'v-linkref' }, ['Link-only item']);
      var href = item.link || item.sourceLink;
      if (href && /^https?:\/\//i.test(href)) { lr.appendChild(h('br')); lr.appendChild(h('a', { href: href, target: '_blank', rel: 'noopener noreferrer', text: href })); }
      prev.appendChild(lr);
    }
    nodes.push(prev);

    var statusWrap = h('div', { class: 'v-steps' });
    function renderSteps() {
      statusWrap.textContent = '';
      STATUSES.forEach(function (s) {
        statusWrap.appendChild(h('button', { type: 'button', class: model.status === s ? 'on' : '', text: s, onclick: function () { model.status = s; renderSteps(); } }));
      });
    }
    renderSteps();

    nodes.push(h('div', { class: 'v-detail-actions' }, [
      h('button', { class: 'v-btn', type: 'button', text: 'Copy Caption', onclick: function () { copyText(model.caption, 'Caption'); } }),
      h('button', { class: 'v-btn', type: 'button', text: 'Copy Tags', onclick: function () { copyText(model.tags, 'Tags'); } }),
      item.blob ? h('button', { class: 'v-btn', type: 'button', text: 'Save File', onclick: function () { downloadBlob(item.blob, item.fileName || (item.title || 'item')); } }) : null
    ]));
    nodes.push(field('Quick Status', statusWrap));
    nodes = nodes.concat(metaFields(model));
    nodes.push(h('div', { class: 'v-note', text: (item.kind === 'link' ? 'Link-only item' : (item.kind === 'video' ? 'Video' : 'Photo') + (item.size ? ' · ' + fmtBytes(item.size) : '')) + ' · Added ' + new Date(item.created).toLocaleString() }));

    var saveBtn = h('button', { class: 'v-btn primary', type: 'button', text: 'Save Changes' });
    var delBtn = h('button', { class: 'v-btn danger', type: 'button', text: 'Delete' });
    nodes.push(h('div', { class: 'v-detail-actions', style: 'margin-top:14px' }, [saveBtn, delBtn]));
    var ref = openSheet('Item Details', nodes, { wide: true });

    saveBtn.addEventListener('click', function () {
      var updated = Object.assign({}, item, {
        title: (model.title || '').trim() || 'Untitled', albumId: model.albumId, cut: model.cut, color: (model.color || '').trim(), pattern: model.pattern,
        face: model.face, toy: !!model.toy, status: model.status, platforms: model.platforms.slice(), caption: model.caption, tags: model.tags,
        sourceLink: (model.sourceLink || '').trim(), notes: model.notes, updated: Date.now()
      });
      if (item.kind === 'link') updated.link = updated.sourceLink || item.link;
      put('items', updated).then(function () { dropUrls(item.id); ref.close(); toast('Saved'); return loadAll(); }).then(renderVault).catch(function (e) { toast('Could not save: ' + (e && e.message || e)); });
    });
    delBtn.addEventListener('click', function () {
      if (delBtn.dataset.confirm !== '1') { delBtn.dataset.confirm = '1'; delBtn.textContent = 'Tap again to delete'; setTimeout(function () { delBtn.dataset.confirm = ''; delBtn.textContent = 'Delete'; }, 3000); return; }
      del('items', item.id).then(function () { dropUrls(item.id); ref.close(); toast('Deleted'); return loadAll(); }).then(renderVault);
    });
  }

  function downloadBlob(blob, name) {
    var u = URL.createObjectURL(blob);
    var a = h('a', { href: u, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  }

  /* ---------- Albums ---------- */
  function openAlbums() {
    var list = h('div', { class: 'v-list' });
    function render() {
      list.textContent = '';
      state.albums.forEach(function (a) {
        var count = state.items.filter(function (it) { return it.albumId === a.id; }).length;
        var input = h('input', { type: 'text', value: a.name, 'aria-label': 'Album name' });
        var rename = h('button', { class: 'v-btn small', type: 'button', text: 'Rename', onclick: function () {
          var name = input.value.trim(); if (!name) return;
          put('albums', Object.assign({}, a, { name: name })).then(loadAll).then(function () { render(); renderVault(); toast('Album renamed'); });
        } });
        var remove = h('button', { class: 'v-btn small danger', type: 'button', text: 'Delete', onclick: function () {
          if (remove.dataset.confirm !== '1') { remove.dataset.confirm = '1'; remove.textContent = count ? 'Delete? Items stay' : 'Confirm'; setTimeout(function () { remove.dataset.confirm = ''; remove.textContent = 'Delete'; }, 3000); return; }
          var fallback = state.albums.filter(function (x) { return x.id !== a.id; })[0];
          tx(['albums', 'items'], 'readwrite', function (t) {
            t.objectStore('albums').delete(a.id);
            state.items.forEach(function (it) { if (it.albumId === a.id) t.objectStore('items').put(Object.assign({}, it, { albumId: fallback ? fallback.id : null, updated: Date.now() })); });
          }).then(loadAll).then(function () { if (state.filters.album === a.id) state.filters.album = 'all'; render(); renderVault(); toast('Album deleted'); });
        } });
        list.appendChild(h('div', { class: 'v-li' }, [input, h('span', { class: 'v-n', text: count + (count === 1 ? ' item' : ' items') }), rename, remove]));
      });
    }
    render();
    var newName = textInput('', 'New album name');
    var add = h('button', { class: 'v-btn primary', type: 'button', text: 'Create Album', onclick: function () {
      var name = newName.value.trim(); if (!name) return;
      put('albums', { id: uid(), name: name, order: state.albums.length, created: Date.now() }).then(loadAll).then(function () { newName.value = ''; render(); renderVault(); toast('Album created'); });
    } });
    openSheet('Albums', [list, h('div', { class: 'v-sep' }), field('New Album', newName), h('div', { class: 'v-detail-actions' }, [add]), h('p', { class: 'v-note', text: 'Deleting an album keeps its items and moves them to the first remaining album.' })]);
  }

  /* ---------- Backup ---------- */
  function blobToDataURL(blob) {
    return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; r.readAsDataURL(blob); });
  }
  function dataURLToBlob(d) {
    var parts = d.split(','), mime = (parts[0].match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
    var bin = atob(parts[1]), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }
  function stamp() {
    var d = new Date(), p = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  function exportBackup(mode, progressEl) {
    return loadAll().then(function () {
      var out = { format: 'kaidagod_vault_backup', version: 1, mode: mode, exported: new Date().toISOString(), albums: state.albums, items: [] };
      var chain = Promise.resolve();
      state.items.forEach(function (it, i) {
        chain = chain.then(function () {
          var rec = {};
          Object.keys(it).forEach(function (k) { if (k !== 'blob' && k !== 'thumb') rec[k] = it[k]; });
          var p = Promise.resolve();
          if (it.thumb) p = p.then(function () { return blobToDataURL(it.thumb); }).then(function (d) { rec.thumbData = d; });
          if (mode === 'full' && it.blob) p = p.then(function () { return blobToDataURL(it.blob); }).then(function (d) { rec.blobData = d; });
          return p.then(function () { out.items.push(rec); if (progressEl) progressEl.textContent = 'Packing ' + (i + 1) + '/' + state.items.length; });
        });
      });
      return chain.then(function () {
        var json = JSON.stringify(out);
        downloadBlob(new Blob([json], { type: 'application/json' }), 'catalog-archive-backup-' + stamp() + (mode === 'full' ? '' : '-metadata') + '.json');
        if (progressEl) progressEl.textContent = 'Backup downloaded (' + fmtBytes(json.length) + ').';
      });
    });
  }
  function importBackup(file, progressEl) {
    return file.text().then(function (txt) {
      var data = JSON.parse(txt);
      if (!data || data.format !== 'kaidagod_vault_backup' || !Array.isArray(data.items) || !Array.isArray(data.albums)) throw new Error('Not a Catalog & Archive backup file.');
      return loadAll().then(function () {
        var byName = {}; state.albums.forEach(function (a) { byName[a.name.toLowerCase()] = a.id; });
        var idMap = {}, newAlbums = [];
        data.albums.forEach(function (a) {
          var existing = byName[(a.name || '').toLowerCase()];
          if (existing) idMap[a.id] = existing;
          else { var nid = uid(); idMap[a.id] = nid; newAlbums.push({ id: nid, name: a.name || 'Imported Album', order: state.albums.length + newAlbums.length, created: a.created || Date.now() }); }
        });
        var existingItems = {}; state.items.forEach(function (it) { existingItems[it.id] = it; });
        var merged = [], added = 0, updated = 0, kept = 0;
        data.items.forEach(function (r) {
          var it = {};
          Object.keys(r).forEach(function (k) { if (k !== 'thumbData' && k !== 'blobData') it[k] = r[k]; });
          it.albumId = idMap[r.albumId] || r.albumId || null;
          it.thumb = r.thumbData ? dataURLToBlob(r.thumbData) : null;
          it.blob = r.blobData ? dataURLToBlob(r.blobData) : null;
          var cur = existingItems[it.id];
          if (cur) {
            if ((it.updated || 0) >= (cur.updated || 0)) {
              if (!it.blob && cur.blob) it.blob = cur.blob;
              if (!it.thumb && cur.thumb) it.thumb = cur.thumb;
              merged.push(it); updated++;
            } else kept++;
          } else { merged.push(it); added++; }
        });
        return tx(['albums', 'items'], 'readwrite', function (t) {
          newAlbums.forEach(function (a) { t.objectStore('albums').put(a); });
          merged.forEach(function (it) { t.objectStore('items').put(it); });
        }).then(function () { return { added: added, updated: updated, kept: kept, albums: newAlbums.length }; });
      });
    });
  }

  /* ---------- Settings ---------- */
  function openSettings() {
    var nodes = [];
    var rec = getPinRecord();
    nodes.push(h('div', { class: 'v-label', text: 'Local PIN Lock' }));
    nodes.push(h('p', { class: 'v-note', text: rec ? 'A PIN is set on this browser. It is stored only here, as a SHA-256 hash.' : 'No PIN is set. Add one to require a 4–8 digit code before the catalog opens on this browser.' }));
    var cur = h('input', { type: 'password', inputmode: 'numeric', maxlength: '8', autocomplete: 'off', placeholder: 'Current PIN' });
    var next = h('input', { type: 'password', inputmode: 'numeric', maxlength: '8', autocomplete: 'off', placeholder: rec ? 'New PIN (4–8 digits)' : 'PIN (4–8 digits)' });
    var msg = h('div', { class: 'v-err' });
    if (rec) nodes.push(field('Current PIN', cur));
    nodes.push(field(rec ? 'New PIN' : 'Set PIN', next));
    nodes.push(msg);
    function verifyCurrent() {
      if (!rec) return Promise.resolve(true);
      return hashPin(cur.value, rec.salt).then(function (hx) { return hx === rec.hash; });
    }
    var savePin = h('button', { class: 'v-btn primary small', type: 'button', text: rec ? 'Change PIN' : 'Set PIN', onclick: function () {
      if (!validPin(next.value)) { msg.textContent = 'PIN must be 4–8 digits.'; return; }
      verifyCurrent().then(function (ok) {
        if (!ok) { msg.textContent = 'Current PIN is wrong.'; return; }
        var salt = randomSalt();
        return hashPin(next.value, salt).then(function (hx) { localStorage.setItem(PIN_KEY, JSON.stringify({ salt: salt, hash: hx })); toast('PIN saved'); ref.close(); });
      });
    } });
    var removePin = rec ? h('button', { class: 'v-btn small danger', type: 'button', text: 'Remove PIN', onclick: function () {
      verifyCurrent().then(function (ok) { if (!ok) { msg.textContent = 'Current PIN is wrong.'; return; } localStorage.removeItem(PIN_KEY); toast('PIN removed'); ref.close(); });
    } }) : null;
    nodes.push(h('div', { class: 'v-detail-actions' }, [savePin, removePin]));

    nodes.push(h('div', { class: 'v-sep' }));
    nodes.push(h('div', { class: 'v-label', text: 'Gemini AI Vision Key (Optional · Browser Only)' }));
    nodes.push(h('p', { class: 'v-note', text: 'Optional: paste a Gemini API key to analyze exact cut, print, lighting, and face visibility with AI Vision directly from your browser.' }));
    var savedKey = getGeminiKey();
    nodes.push(h('p', { class: 'v-note', text: savedKey ? 'A key is saved in this browser. AI analysis sends a small preview image to Google Gemini when you analyze.' : 'No key saved. Analysis runs on this device only and nothing is sent anywhere.' }));
    var keyInput = h('input', { type: 'password', autocomplete: 'off', placeholder: savedKey ? 'Key saved · paste a new key to replace it' : 'Paste Gemini API key' });
    var keyMsg = h('div', { class: 'v-err' });
    nodes.push(field('Gemini API Key', keyInput), keyMsg);
    nodes.push(h('div', { class: 'v-detail-actions' }, [
      h('button', { class: 'v-btn primary small', type: 'button', text: 'Save Key', onclick: function () {
        var k = keyInput.value.trim();
        if (!k) { keyMsg.textContent = 'Paste a key first.'; return; }
        try { localStorage.setItem(GEMINI_KEY, k); toast('Gemini key saved in this browser'); ref.close(); } catch (e) { keyMsg.textContent = 'Could not save the key in this browser.'; }
      } }),
      savedKey ? h('button', { class: 'v-btn small danger', type: 'button', text: 'Clear Key', onclick: function () { localStorage.removeItem(GEMINI_KEY); toast('Gemini key cleared'); ref.close(); } }) : null
    ]));

    nodes.push(h('div', { class: 'v-sep' }));
    nodes.push(h('div', { class: 'v-label', text: 'Backup' }));
    var totalBytes = state.items.reduce(function (n, it) { return n + (it.size || 0); }, 0);
    nodes.push(h('p', { class: 'v-note', text: state.items.length + ' items · about ' + fmtBytes(totalBytes) + ' of media in this browser. Full backups include photos and videos; metadata backups include details and preview thumbnails only.' }));
    var prog = h('div', { class: 'v-progress' });
    var importInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
    importInput.addEventListener('change', function () {
      var f = importInput.files[0]; if (!f) return;
      prog.textContent = 'Importing…';
      importBackup(f, prog).then(function (r) {
        prog.textContent = 'Imported: ' + r.added + ' added, ' + r.updated + ' updated, ' + r.kept + ' kept as-is, ' + r.albums + ' new albums.';
        return loadAll();
      }).then(renderVault).catch(function (e) { prog.textContent = 'Import failed: ' + (e && e.message || e); });
      importInput.value = '';
    });
    nodes.push(h('div', { class: 'v-detail-actions' }, [
      h('button', { class: 'v-btn small', type: 'button', text: 'Export Full Backup', onclick: function () { prog.textContent = 'Preparing…'; exportBackup('full', prog).catch(function (e) { prog.textContent = 'Export failed: ' + (e && e.message || e); }); } }),
      h('button', { class: 'v-btn small', type: 'button', text: 'Export Metadata Only', onclick: function () { prog.textContent = 'Preparing…'; exportBackup('metadata', prog).catch(function (e) { prog.textContent = 'Export failed: ' + (e && e.message || e); }); } }),
      h('button', { class: 'v-btn small', type: 'button', text: 'Import Backup', onclick: function () { importInput.click(); } }),
      importInput
    ]));
    nodes.push(prog);

    nodes.push(h('div', { class: 'v-sep' }));
    nodes.push(h('div', { class: 'v-label', text: 'Storage' }));
    var storeNote = h('p', { class: 'v-note', text: 'Checking storage…' });
    nodes.push(storeNote);
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (e) { storeNote.textContent = 'This browser is using ' + fmtBytes(e.usage || 0) + ' of about ' + fmtBytes(e.quota || 0) + ' available. Data stays on this device and browser only; export a backup to move it to another device.'; });
    } else storeNote.textContent = 'Data stays on this device and browser only; export a backup to move it to another device.';
    nodes.push(h('p', { class: 'v-note', text: 'Open this catalog with the #vault bookmark, or by triple-tapping the crown on the public page.' }));
    var ref = openSheet('Vault Settings', nodes);
  }

  /* ---------- main render ---------- */
  function matches(it) {
    var f = state.filters;
    if (f.album !== 'all' && it.albumId !== f.album) return false;
    if (f.status !== 'all' && it.status !== f.status) return false;
    if (f.cut !== 'all' && it.cut !== f.cut) return false;
    if (f.face === 'faceless' && it.face !== 'faceless') return false;
    if (f.toy === 'yes' && !it.toy) return false;
    if (f.toy === 'no' && it.toy) return false;
    if (f.platform !== 'all' && (it.platforms || []).indexOf(f.platform) < 0) return false;
    if (f.q) {
      var hay = [it.title, it.color, it.pattern, it.cut, it.caption, it.tags, it.notes, albumName(it.albumId), (it.platforms || []).join(' ')].join(' ').toLowerCase();
      if (hay.indexOf(f.q) < 0) return false;
    }
    return true;
  }
  function filterRow(label, key, options) {
    var row = h('div', { class: 'v-frow' }, [h('span', { class: 'v-flabel', text: label })]);
    options.forEach(function (o) {
      row.appendChild(h('button', { type: 'button', class: 'v-chip' + (state.filters[key] === o.value ? ' on' : ''), text: o.label, onclick: function () { state.filters[key] = o.value; renderVault(); } }));
    });
    return row;
  }
  function card(it) {
    var thumb = h('div', { class: 'v-thumb' });
    var t = it.thumb || (it.kind === 'image' ? it.blob : null);
    if (t) thumb.appendChild(h('img', { src: urlFor(it, it.thumb ? 'thumb' : 'full'), alt: '', loading: 'lazy' }));
    else thumb.appendChild(h('div', { class: 'v-ph', text: it.kind === 'link' ? 'Link' : (it.kind === 'video' ? 'Video' : 'No preview') }));
    if (it.kind === 'video') thumb.appendChild(h('span', { class: 'v-play', text: '▶' }));
    thumb.appendChild(h('div', { class: 'v-badges' }, [
      h('span', { class: 'v-status' + (it.status === 'Ready to Post' ? ' ready' : it.status === 'Posted' ? ' posted' : ''), text: it.status || 'Raw' }),
      h('span', { class: 'v-face ' + (it.face === 'visible' ? 'visible' : 'safe'), text: it.face === 'visible' ? 'Face Visible' : 'Faceless' })
    ]));
    var pills = [h('span', { class: 'v-pill cut', text: (it.cut || 'Thong') + (it.color ? ' · ' + it.color : '') })];
    if (it.toy) pills.push(h('span', { class: 'v-pill toy', text: 'With Toy' }));
    pills.push(h('span', { class: 'v-pill', text: albumName(it.albumId) }));
    var plats = (it.platforms || []).map(function (p) { return h('span', { class: 'v-pill plat', text: p }); });
    return h('button', { type: 'button', class: 'v-card', onclick: function () { openDetail(it.id); } }, [
      thumb,
      h('div', { class: 'v-meta' }, [h('div', { class: 'v-title', text: it.title || 'Untitled' }), h('div', { class: 'v-pills' }, pills), plats.length ? h('div', { class: 'v-pills' }, plats) : null])
    ]);
  }

  function renderVault() {
    if (!state.unlocked || !state.root) return;
    var root = state.root;
    var scrollY = root.scrollTop;
    root.textContent = '';
    if (state.vaultTab === 'status') { renderStatusTab(root); root.scrollTop = scrollY; return; }
    root.appendChild(vaultTopBar('catalog'));

    var items = state.items;
    var stats = h('div', { class: 'v-stats' }, [
      stat(items.length, 'Total'),
      stat(items.filter(function (i) { return i.status === 'Ready to Post'; }).length, 'Ready to Post', true),
      stat(items.filter(function (i) { return i.face !== 'visible'; }).length, 'Faceless'),
      stat(items.filter(function (i) { return i.status === 'Posted'; }).length, 'Posted')
    ]);
    var search = h('input', { class: 'v-search', type: 'search', placeholder: 'Search titles, colors, captions, tags, notes…', value: state.filters.q, 'aria-label': 'Search catalog' });

    var albumRow = filterRow('Album', 'album', [{ value: 'all', label: 'All' }].concat(state.albums.map(function (a) { return { value: a.id, label: a.name }; })));
    albumRow.appendChild(h('button', { type: 'button', class: 'v-chip manage', text: 'Manage Albums', onclick: openAlbums }));

    var filters = h('div', { class: 'v-filters' }, [
      albumRow,
      filterRow('Status', 'status', [{ value: 'all', label: 'All' }].concat(STATUSES.map(function (s) { return { value: s, label: s }; }))),
      filterRow('Cut', 'cut', [{ value: 'all', label: 'All' }].concat(CUTS.map(function (s) { return { value: s, label: s }; }))),
      filterRow('Face', 'face', [{ value: 'all', label: 'All' }, { value: 'faceless', label: 'Faceless Only' }]),
      filterRow('Toy', 'toy', [{ value: 'all', label: 'All' }, { value: 'yes', label: 'With Toy' }, { value: 'no', label: 'No Toy' }]),
      filterRow('Platform', 'platform', [{ value: 'all', label: 'All' }].concat(PLATFORMS.map(function (s) { return { value: s, label: s }; })))
    ]);

    var shown = items.filter(matches);
    var count = h('div', { class: 'v-count', text: shown.length + ' of ' + items.length + (items.length === 1 ? ' item' : ' items') });
    var grid;
    if (!shown.length) {
      grid = h('div', { class: 'v-empty' }, items.length
        ? [h('b', { text: 'No items match these filters' }), 'Try clearing a filter or the search.']
        : [h('b', { text: 'Your catalog is empty' }), 'Tap “+ Add Item” to upload photos or clips, or add a link-only reference. Everything stays in this browser.']);
    } else {
      grid = h('div', { class: 'v-grid' }, shown.map(card));
    }
    search.addEventListener('input', function () {
      state.filters.q = search.value.trim().toLowerCase();
      var s2 = state.items.filter(matches);
      count.textContent = s2.length + ' of ' + state.items.length + (state.items.length === 1 ? ' item' : ' items');
      var g2 = s2.length ? h('div', { class: 'v-grid' }, s2.map(card)) : h('div', { class: 'v-empty' }, [h('b', { text: state.items.length ? 'No items match these filters' : 'Your catalog is empty' })]);
      grid.replaceWith(g2); grid = g2;
    });

    root.appendChild(h('main', { class: 'v-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [h('h2', { text: 'Catalog & Archive' }), h('div', { class: 'v-sub', text: 'Private · stored only in this browser' })]),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small', text: 'Albums', onclick: openAlbums }),
          h('button', { type: 'button', class: 'v-btn small', text: 'Settings & Backup', onclick: openSettings })
        ])
      ]),
      stats, search, filters, count, grid
    ]));
    root.appendChild(h('button', { type: 'button', class: 'v-fab', text: '+ Add Item', onclick: openAdd }));
    root.scrollTop = scrollY;
  }
  function stat(n, label, gold) { return h('div', { class: 'v-stat' + (gold ? ' gold' : '') }, [h('b', { text: String(n) }), h('span', { text: label })]); }

  function vaultTopBar(active) {
    function tab(id, label) {
      return h('button', { type: 'button', role: 'tab', class: active === id ? 'on' : null, 'aria-selected': active === id ? 'true' : 'false', text: label, onclick: function () { if (state.vaultTab !== id) { state.vaultTab = id; renderVault(); } } });
    }
    return h('div', { class: 'v-top' }, [
      h('div', { class: 'v-switch', role: 'tablist' }, [
        h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', text: 'Public Hub', onclick: lock }),
        tab('catalog', 'Catalog & Archive'),
        tab('status', 'Status & Insights')
      ]),
      h('button', { type: 'button', class: 'v-lockbtn', onclick: lock, text: 'Hide / Lock' })
    ]);
  }

  /* ---------- Status & Insights tracker (private, localStorage only) ---------- */
  var ST_KEY = 'kaidagod_vault_status_v1';
  var ST_SYNC_DATE = '2026-12-23';
  var ST_SYNC_VERSION = 2;
  var ST_STATUSES = ['Active', 'Drafts Ready', 'Needs Action', 'Flagged', 'Pending Verification', 'Paused'];
  var ST_OVERALL = ['Shooting', 'Editing', 'Staging Drafts', 'Posting', 'Monetizing', 'Break'];
  var ST_FILTERS = ['All', 'Active', 'Drafts Ready', 'Needs Action', 'Flagged', 'Paused'];
  var ST_DEFAULTS = [
    { id: 'redgifs', platform: 'RedGifs', handle: 'kaithagodking', category: 'Featured', url: 'https://www.redgifs.com/users/kaithagodking', status: 'Needs Action', note: 'Certification click needed to upload the 6 Batch 1 teasers', followers: '410', views: '995108', synced: 'Synced Dec 23, 2026: 410 followers, 995,108 views from public profile' },
    { id: 'x', platform: 'X', handle: '@KaiDaGodEmperor', category: 'Featured', url: 'https://x.com/KaiDaGodEmperor', followers: '74', synced: 'Synced Dec 23, 2026: 74 followers from X' },
    { id: 'allmylinks', platform: 'AllMyLinks', handle: 'blkmalethonger8', category: 'Featured', url: 'https://allmylinks.com/blkmalethonger8' },
    { id: 'gravatar', platform: 'Gravatar', handle: 'kaidagodsemperor', category: 'Featured', url: 'https://gravatar.com/kaidagodsemperor' },
    { id: 'xhamster', platform: 'xHamster', handle: 'EmperorKaiDaGodKing', category: 'Video & Clips', url: 'https://xhamster.com/users/emperorkaidagodking', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '370', views: '5753', synced: 'Synced Dec 23, 2026: 370 subscribers, 5,753 profile views from public profile' },
    { id: 'pornhub', platform: 'Pornhub', handle: 'Kai Da Thonger (kai-da-thonger)', category: 'Video & Clips', url: 'https://www.pornhub.com/model/kai-da-thonger', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '76', views: '9779', synced: 'Synced Dec 23, 2026: 76 subscribers, 9,779 video views (6,508 profile views) from public profile' },
    { id: 'xvideos', platform: 'xVideos', handle: 'Kaikingthonger (channel sekai_ichi)', category: 'Video & Clips', url: 'https://www.xvideos.com/channels/sekai_ichi', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '33', views: '28944', synced: 'Synced Dec 23, 2026: 33 subscribers, 28,944 video views (13,211 profile hits) from public profile' },
    { id: 'faphouse', platform: 'FapHouse', handle: 'Blk Ebony N Thong Underwear', category: 'Video & Clips', url: 'https://faphouse.com/gay/models/blkebonynthongunderwear', status: 'Drafts Ready', note: '6 Batch 1 drafts ready; verification submitted by email' },
    { id: 'fikfap', platform: 'FikFap', handle: 'KaiKingThonger0521', category: 'Video & Clips', url: 'https://fikfap.com/user/KaiKingThonger0521' },
    { id: 'sheer', platform: 'Sheer', handle: 'kaikingthonger', category: 'Live & Fan Platforms', url: 'https://www.sheer.com/kaikingthonger' },
    { id: 'xhamsterlive', platform: 'xHamsterLive', handle: 'EmperorKaiDaGodKing', category: 'Live & Fan Platforms', url: 'https://xhamsterlive.com/EmperorKaiDaGodKing' },
    { id: 'fancentro', platform: 'Fancentro', handle: 'Kai The Ebony Thonger (assofkaidathonger)', category: 'Live & Fan Platforms', url: 'https://fancentro.com/assofkaidathonger' },
    { id: 'myclub', platform: 'my.club', handle: 'KaiThongerCaliKing', category: 'Live & Fan Platforms', url: 'https://my.club/KaiThongerCaliKing' },
    { id: 'patreon', platform: 'Patreon', handle: 'Cali Thonger Studio (Kaikingdacalithonger)', category: 'Live & Fan Platforms', url: 'https://www.patreon.com/cw/Kaikingdacalithonger' },
    { id: 'tiktok', platform: 'TikTok', handle: '@sekai.ichi.empero', category: 'Socials & Microblogs', url: 'https://www.tiktok.com/@sekai.ichi.empero' },
    { id: 'snapchat', platform: 'Snapchat', handle: 'EbonyThongKing', category: 'Socials & Microblogs', url: 'https://www.snapchat.com/add/EbonyThongKing' },
    { id: 'telegram', platform: 'Telegram', handle: 'Kai Thong (GodsGiftWorldsCurse)', category: 'Socials & Microblogs', url: 'https://t.me/GodsGiftWorldsCurse' },
    { id: 'telegramlounge', platform: 'Telegram Lounge', handle: 'My Male Thong Lounge (ebonymalethonger)', category: 'Socials & Microblogs', url: 'https://t.me/ebonymalethonger' },
    { id: 'deviantart', platform: 'DeviantArt', handle: 'GodEmperorLuvThongs', category: 'Socials & Microblogs', url: 'https://www.deviantart.com/godemperorluvthongs' },
    { id: 'linkme', platform: 'Linkme', handle: '@emperorgodkai', category: 'Directories & Extras', url: 'https://link.me/emperorgodkai' },
    { id: 'fascinum', platform: 'Fascinum Media', handle: 'King Kai', category: 'Directories & Extras', url: 'https://www.fascinum.men/member/166/' },
    { id: 'thongforum', platform: 'Thong Forum', handle: 'RedGifs Uploads', category: 'Directories & Extras', url: 'https://shyblkthongluvr.aimoo.com/Category/RedGifs_Uploads-32265-1' }
  ];
  var stView = { filter: 'All', q: '' };
  var stRefs = null;

  function stFreshProfile(d) {
    return { id: d.id, platform: d.platform, handle: d.handle || '', category: d.category || '', url: d.url || '', status: d.status || 'Active', followers: d.followers || '', views: d.views || '', likes: d.likes || '', shares: d.shares || '', lastPosted: '', note: d.note || '', synced: d.synced || '', syncedAt: d.synced ? ST_SYNC_DATE : '', custom: !!d.custom };
  }
  function stFresh() {
    return { version: 1, syncVersion: ST_SYNC_VERSION, overall: { status: 'Staging Drafts', focus: '5+ min monetizable clips & zero platform flags', next: '', updated: null }, profiles: ST_DEFAULTS.map(stFreshProfile), removedDefaults: [] };
  }
  function stLoad() {
    var data = null;
    try { data = JSON.parse(localStorage.getItem(ST_KEY) || 'null'); } catch (e) { data = null; }
    if (!data || !Array.isArray(data.profiles)) return stFresh();
    var base = stFresh();
    data.overall = Object.assign(base.overall, data.overall || {});
    data.removedDefaults = Array.isArray(data.removedDefaults) ? data.removedDefaults : [];
    data.profiles = data.profiles.filter(function (p) { return p && p.id; }).map(function (p) {
      var m = Object.assign(stFreshProfile(p), p);
      ['followers', 'views', 'likes', 'shares', 'lastPosted', 'note'].forEach(function (k) { if (m[k] === null || m[k] === undefined) m[k] = ''; });
      return m;
    });
    // Bring in any default profile added to the site later, unless Kai removed it
    var have = {}; data.profiles.forEach(function (p) { have[p.id] = true; });
    ST_DEFAULTS.forEach(function (d) { if (!have[d.id] && data.removedDefaults.indexOf(d.id) < 0) data.profiles.push(stFreshProfile(d)); });
    // One-time fill of verified public stats, only into fields Kai has left blank
    if ((data.syncVersion || 1) < ST_SYNC_VERSION) {
      var defs = {}; ST_DEFAULTS.forEach(function (d) { defs[d.id] = d; });
      data.profiles.forEach(function (p) {
        var d = defs[p.id]; if (!d || !d.synced) return;
        var filled = false;
        ['followers', 'views', 'likes', 'shares'].forEach(function (k) { if (d[k] && !String(p[k] || '').trim()) { p[k] = d[k]; filled = true; } });
        if (filled || !p.synced) { p.synced = d.synced; p.syncedAt = ST_SYNC_DATE; }
      });
      data.syncVersion = ST_SYNC_VERSION;
      try { localStorage.setItem(ST_KEY, JSON.stringify(data)); } catch (e) {}
    }
    return data;
  }
  function stSave(data, touch) {
    if (touch !== false) data.overall.updated = Date.now();
    try { localStorage.setItem(ST_KEY, JSON.stringify(data)); } catch (e) { toast('Could not save in this browser'); }
    if (stRefs && stRefs.updated) stRefs.updated.textContent = stFmtUpdated(data.overall.updated);
  }
  function stFmtUpdated(ts) {
    if (!ts) return 'Not edited yet';
    try { return 'Last updated ' + new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (e) { return 'Last updated ' + new Date(ts).toString(); }
  }
  function stNum(v) {
    var s = String(v == null ? '' : v).trim().toLowerCase().replace(/,/g, '');
    if (!s) return null;
    var m = s.match(/^(\d*\.?\d+)\s*([km])?$/);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (m[2] === 'k') n *= 1e3; else if (m[2] === 'm') n *= 1e6;
    return isFinite(n) ? n : null;
  }
  function stFmtNum(n) { return n === null ? '—' : Math.round(n).toLocaleString(); }
  function stSlug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'; }
  function stSafeUrl(u) { u = String(u || '').trim(); if (!u) return ''; if (!/^https?:\/\//i.test(u)) u = 'https://' + u; return /^https?:\/\/[^\s]+$/i.test(u) ? u : ''; }

  function stStatusSelect(value, onChange, cls) {
    var s = h('select', { class: 'st-status ' + (cls || ''), 'aria-label': 'Status' });
    ST_STATUSES.forEach(function (o) { var op = h('option', { value: o, text: o }); if (o === value) op.selected = true; s.appendChild(op); });
    function paint() { ST_STATUSES.forEach(function (o) { s.classList.remove('st-' + stSlug(o)); }); s.classList.add('st-' + stSlug(s.value)); }
    paint();
    s.addEventListener('change', function () { paint(); onChange(s.value); });
    return s;
  }
  function stInput(value, placeholder, type, onInput, label) {
    var i = h('input', { type: type || 'text', class: 'st-in', placeholder: placeholder || '', 'aria-label': label || placeholder || '' });
    i.value = value || '';
    if (type !== 'date') i.setAttribute('inputmode', type === 'url' ? 'url' : 'text');
    i.addEventListener('input', function () { onInput(i.value); });
    i.addEventListener('change', function () { onInput(i.value); });
    return i;
  }
  function stCell(label, control, extraCls) { return h('label', { class: 'st-cell' + (extraCls ? ' ' + extraCls : '') }, [h('span', { class: 'st-lbl', text: label }), control]); }

  function stEngage(likes, shares, views) {
    var v = stNum(views); if (v === null || v <= 0) return '—';
    if (stNum(likes) === null && stNum(shares) === null) return '—'; // nothing entered yet
    return (((stNum(likes) || 0) + (stNum(shares) || 0)) / v * 100).toFixed(1) + '%';
  }
  function stCounters(data) {
    var ps = data.profiles, sum = function (k) { var t = null; ps.forEach(function (p) { var n = stNum(p[k]); if (n !== null) t = (t || 0) + n; }); return t; };
    var cnt = function (s) { return ps.filter(function (p) { return p.status === s; }).length; };
    return [
      stat(ps.length, 'Total Profiles', true),
      stat(cnt('Active'), 'Active'),
      stat(cnt('Drafts Ready'), 'Drafts Ready'),
      stat(cnt('Needs Action') + cnt('Flagged'), 'Needs Action / Flagged'),
      stat(cnt('Paused'), 'Paused')
    ];
  }
  function stEngagementTotals(data) {
    var ps = data.profiles, sum = function (k) { var t = null; ps.forEach(function (p) { var n = stNum(p[k]); if (n !== null) t = (t || 0) + n; }); return t; };
    var L = sum('likes'), S = sum('shares'), V = sum('views');
    var rate = (V !== null && V > 0 && (L !== null || S !== null)) ? (((L || 0) + (S || 0)) / V * 100).toFixed(1) + '%' : '—';
    return [
      stat(stFmtNum(sum('followers')), 'Total Followers'),
      stat(stFmtNum(V), 'Total Views'),
      stat(stFmtNum(L), 'Total Likes'),
      stat(stFmtNum(S), 'Total Shares'),
      stat(rate, 'Engagement Rate', true)
    ];
  }
  function stRefreshCounters(data) {
    if (stRefs && stRefs.stats) stRefs.stats.replaceChildren.apply(stRefs.stats, stCounters(data));
    if (stRefs && stRefs.engage) stRefs.engage.replaceChildren.apply(stRefs.engage, stEngagementTotals(data));
  }

  function stMatches(p) {
    if (stView.filter !== 'All' && p.status !== stView.filter) return false;
    var q = stView.q.trim().toLowerCase();
    if (!q) return true;
    return [p.platform, p.handle, p.category, p.note, p.status, p.url].join(' ').toLowerCase().indexOf(q) >= 0;
  }

  function stProfileCard(data, p) {
    var url = stSafeUrl(p.url);
    var link = url ? h('a', { class: 'st-link', href: url, target: '_blank', rel: 'noopener', 'aria-label': 'Open ' + p.platform, title: 'Open ' + p.platform }, ['↗']) : null;
    var head = h('div', { class: 'st-id' }, [
      h('div', { class: 'st-plat' }, [h('b', { text: p.platform }), link]),
      h('div', { class: 'st-handle', text: p.handle || '—' }),
      p.category ? h('div', { class: 'st-cat', text: p.category }) : null,
      p.synced ? h('div', { class: 'st-synced', title: p.synced, text: p.synced }) : null
    ]);
    var statusSel = stStatusSelect(p.status, function (v) {
      p.status = v; stSave(data); stRefreshCounters(data);
      if (stView.filter !== 'All') stRenderList(data);
    });
    var actions = h('div', { class: 'st-actions' });
    if (p.custom) actions.appendChild(h('button', { type: 'button', class: 'v-btn small danger', text: 'Delete', onclick: function () {
      if (!confirm('Remove ' + p.platform + ' from your tracker?')) return;
      data.profiles = data.profiles.filter(function (x) { return x.id !== p.id; });
      stSave(data); stRefreshCounters(data); stRenderList(data); stRenderChips(data); toast('Profile removed');
    } }));
    var badge = h('span', { class: 'st-eng', title: 'Engagement = (likes + shares) / views' });
    function paintBadge() { var e = stEngage(p.likes, p.shares, p.views); badge.textContent = 'Eng. ' + e; badge.classList.toggle('has', e !== '—'); }
    function metric(key, label) {
      return stCell(label, stInput(p[key], '—', 'text', function (v) { p[key] = v; stSave(data); stRefreshCounters(data); paintBadge(); }, label + ' for ' + p.platform), 'st-m');
    }
    var metrics = h('div', { class: 'st-metrics' }, [
      h('div', { class: 'st-metrics-head' }, [h('span', { text: 'Stats' }), badge]),
      metric('followers', 'Followers'), metric('views', 'Views'), metric('likes', 'Likes'), metric('shares', 'Shares')
    ]);
    paintBadge();
    var note = h('textarea', { class: 'st-in st-note', rows: '2', placeholder: 'Monetization, flags, insights…', 'aria-label': 'Monetization / Flags / Insights for ' + p.platform });
    note.value = p.note || '';
    note.addEventListener('input', function () { p.note = note.value; stSave(data); });
    return h('div', { class: 'st-card', 'data-id': p.id }, [
      head,
      stCell('Status', statusSel, 'st-c-status'),
      metrics,
      stCell('Last Posted', stInput(p.lastPosted, '', 'date', function (v) { p.lastPosted = v; stSave(data); }, 'Last posted on ' + p.platform), 'st-c-date'),
      stCell('Monetization / Flags / Insights', note, 'st-c-note'),
      actions
    ]);
  }

  function stRenderList(data) {
    if (!stRefs || !stRefs.list) return;
    var shown = data.profiles.filter(stMatches);
    var nodes = [];
    if (!shown.length) nodes.push(h('div', { class: 'v-empty' }, [h('b', { text: 'No profiles match' }), 'Try another filter or clear the search.']));
    else {
      nodes.push(h('div', { class: 'st-headrow', 'aria-hidden': 'true' }, ['Platform', 'Status', 'Stats', 'Last Posted', 'Monetization / Flags / Insights', ''].map(function (t) { return h('span', { text: t }); })));
      shown.forEach(function (p) { nodes.push(stProfileCard(data, p)); });
    }
    stRefs.list.replaceChildren.apply(stRefs.list, nodes);
    if (stRefs.count) stRefs.count.textContent = shown.length + ' of ' + data.profiles.length + (data.profiles.length === 1 ? ' profile' : ' profiles');
  }
  function stRenderChips(data) {
    if (!stRefs || !stRefs.chips) return;
    stRefs.chips.replaceChildren.apply(stRefs.chips, ST_FILTERS.map(function (f) {
      var n = f === 'All' ? data.profiles.length : data.profiles.filter(function (p) { return p.status === f; }).length;
      return h('button', { type: 'button', class: 'v-chip' + (stView.filter === f ? ' on' : ''), text: f + ' (' + n + ')', onclick: function () { stView.filter = f; stRenderChips(data); stRenderList(data); } });
    }));
  }

  function stOpenAdd(data) {
    var plat = textInput('', 'e.g. XNXX'), handle = textInput('', 'Your name on that platform'), url = textInput('', 'https://…', 'url'), cat = textInput('', 'e.g. Video & Clips');
    var status = 'Active';
    var sel = stStatusSelect(status, function (v) { status = v; });
    var msg = h('div', { class: 'v-err' });
    var ref = openSheet('Add Profile', [
      field('Platform', plat), field('Handle', handle), field('Profile URL', url), field('Category', cat), field('Status', sel), msg,
      h('div', { class: 'v-savebar' }, [h('button', { type: 'button', class: 'v-btn primary', text: 'Add Profile', onclick: function () {
        var name = plat.value.trim();
        if (!name) { msg.textContent = 'Enter a platform name.'; return; }
        data.profiles.push(stFreshProfile({ id: 'custom-' + uid(), platform: name, handle: handle.value.trim(), url: stSafeUrl(url.value), category: cat.value.trim(), status: status, custom: true }));
        stSave(data); ref.close(); renderVault(); toast('Profile added');
      } })])
    ]);
    setTimeout(function () { plat.focus(); }, 50);
  }
  function stExport(data) {
    var out = { format: 'kaidagod_status_tracker', version: 1, exported: new Date().toISOString(), overall: data.overall, profiles: data.profiles, removedDefaults: data.removedDefaults };
    downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), 'status-insights-' + stamp() + '.json');
    toast('Status tracker exported');
  }
  function stImport(data, file) {
    file.text().then(function (txt) {
      var d = JSON.parse(txt);
      if (!d || d.format !== 'kaidagod_status_tracker' || !Array.isArray(d.profiles)) throw new Error('Not a Status & Insights export file.');
      if (!confirm('Replace the current tracker with this file (' + d.profiles.length + ' profiles)?')) return;
      data.overall = Object.assign(stFresh().overall, d.overall || {});
      data.profiles = d.profiles.filter(function (p) { return p && p.id; }).map(function (p) { return Object.assign(stFreshProfile(p), p); });
      data.removedDefaults = Array.isArray(d.removedDefaults) ? d.removedDefaults : [];
      stSave(data, false); renderVault(); toast('Status tracker imported');
    }).catch(function (e) { toast('Import failed: ' + (e && e.message || e)); });
  }

  function renderStatusTab(root) {
    var data = stLoad();
    stRefs = {};
    root.appendChild(vaultTopBar('status'));

    // Overall status card
    var overallSel = h('select', { class: 'st-status st-overall-sel', 'aria-label': 'Current creator status' });
    ST_OVERALL.forEach(function (o) { var op = h('option', { value: o, text: o }); if (o === data.overall.status) op.selected = true; overallSel.appendChild(op); });
    overallSel.addEventListener('change', function () { data.overall.status = overallSel.value; stSave(data); });
    var focus = stInput(data.overall.focus, 'Current focus / goal', 'text', function (v) { data.overall.focus = v; stSave(data); }, 'Current Focus / Goal');
    var next = stInput(data.overall.next, 'What is next on your list?', 'text', function (v) { data.overall.next = v; stSave(data); }, 'Next Priority');
    stRefs.updated = h('div', { class: 'st-updated', text: stFmtUpdated(data.overall.updated) });
    var overall = h('section', { class: 'st-overall', 'aria-label': 'My Overall Status' }, [
      h('div', { class: 'st-overall-head' }, [h('h3', { text: 'My Overall Status' }), stRefs.updated]),
      h('div', { class: 'st-overall-grid' }, [
        stCell('Current Status', overallSel),
        stCell('Current Focus / Goal', focus),
        stCell('Next Priority', next)
      ])
    ]);
    stRefs.stats = h('div', { class: 'v-stats st-stats' }, stCounters(data));
    stRefs.engage = h('div', { class: 'v-stats st-engage', 'aria-label': 'Engagement totals' }, stEngagementTotals(data));

    // Toolbar
    var search = h('input', { class: 'v-search st-search', type: 'search', placeholder: 'Search platform, handle, notes…', value: stView.q, 'aria-label': 'Search profiles' });
    search.addEventListener('input', function () { stView.q = search.value; stRenderList(data); });
    var importInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
    importInput.addEventListener('change', function () { if (importInput.files && importInput.files[0]) stImport(data, importInput.files[0]); importInput.value = ''; });
    var tools = h('div', { class: 'st-tools' }, [
      search,
      h('div', { class: 'v-actions st-toolbtns' }, [
        h('button', { type: 'button', class: 'v-btn small primary', text: '+ Add Profile', onclick: function () { stOpenAdd(data); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Export JSON', onclick: function () { stExport(data); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Import JSON', onclick: function () { importInput.click(); } }),
        importInput
      ])
    ]);
    stRefs.chips = h('div', { class: 'v-frow st-chips', role: 'group', 'aria-label': 'Filter by status' });
    stRefs.count = h('div', { class: 'v-count' });
    stRefs.list = h('div', { class: 'st-list' });

    var foot = h('div', { class: 'st-foot' }, [
      h('p', { class: 'v-note', text: 'Private · saved only in this browser. Export JSON to keep a copy or move it to another device.' }),
      h('button', { type: 'button', class: 'v-btn small danger', text: 'Reset defaults', onclick: function () {
        if (!confirm('Reset the Status & Insights tracker to its defaults? Your edits, numbers, and added profiles on this tab will be replaced.')) return;
        try { localStorage.removeItem(ST_KEY); } catch (e) {}
        stView = { filter: 'All', q: '' };
        renderVault(); toast('Tracker reset to defaults');
      } })
    ]);

    root.appendChild(h('main', { class: 'v-main st-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [h('h2', { text: 'Status & Insights' }), h('div', { class: 'v-sub', text: 'My status and every profile in one spot · Private' })])
      ]),
      overall, stRefs.stats, stRefs.engage, tools, stRefs.chips, stRefs.count, stRefs.list, foot
    ]));
    stRenderChips(data);
    stRenderList(data);
  }

  /* ---------- entry points ---------- */
  function init() {
    var crown = document.querySelector('.crown');
    if (crown) {
      var taps = [];
      crown.addEventListener('click', function () {
        var now = Date.now();
        taps = taps.filter(function (t) { return now - t < 1200; });
        taps.push(now);
        if (taps.length >= 3) { taps = []; requestOpen(); }
      });
    }
    window.addEventListener('hashchange', function () {
      if (location.hash === '#vault') requestOpen();
      else if (state.unlocked) lock();
    });
    if (location.hash === '#vault') requestOpen();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
