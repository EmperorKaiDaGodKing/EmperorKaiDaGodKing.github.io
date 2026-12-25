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
    if (state.vaultTab === 'wheel') { renderWheelTab(root); root.scrollTop = scrollY; return; }
    root.appendChild(vaultRevealActiveTab(vaultTopBar('catalog')));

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
        tab('status', 'Status & Insights'),
        tab('wheel', '365 Wheel')
      ]),
      h('button', { type: 'button', class: 'v-lockbtn', onclick: lock, text: 'Hide / Lock' })
    ]);
  }
  function vaultRevealActiveTab(bar) {
    requestAnimationFrame(function () {
      var sw = bar.querySelector('.v-switch'), on = sw && sw.querySelector('button.on');
      if (sw && on && sw.scrollWidth > sw.clientWidth + 1) sw.scrollLeft = Math.max(0, on.offsetLeft + on.offsetWidth - sw.clientWidth + 6);
    });
    return bar;
  }

  /* ---------- Status & Insights tracker (private, localStorage only) ---------- */
  var ST_KEY = 'kaidagod_vault_status_v1';
  var ST_SYNC_DATE = '2026-12-25';
  var ST_SYNC_VERSION = 5;
  var ST_STATUSES = ['Active', 'Drafts Ready', 'Needs Action', 'Flagged', 'Pending Verification', 'Paused'];
  var ST_OVERALL = ['Shooting', 'Editing', 'Staging Drafts', 'Posting', 'Monetizing', 'Break'];
  var ST_FILTERS = ['All', 'Active', 'Drafts Ready', 'Needs Action', 'Flagged', 'Paused'];
  var ST_DEFAULTS = [
    { id: 'redgifs', platform: 'RedGifs', handle: 'kaithagodking', category: 'Featured', url: 'https://www.redgifs.com/users/kaithagodking', status: 'Needs Action', note: 'Certification click needed to upload the 6 Batch 1 teasers', followers: '413', views: '1003463', synced: 'Synced Dec 25, 2026: 413 followers, 1,003,463 views from public profile' },
    { id: 'x', platform: 'X', handle: '@KaiDaGodEmperor', category: 'Featured', url: 'https://x.com/KaiDaGodEmperor', followers: '77', synced: 'Synced Dec 25, 2026: 77 followers from X' },
    { id: 'allmylinks', platform: 'AllMyLinks', handle: 'blkmalethonger8', category: 'Featured', url: 'https://allmylinks.com/blkmalethonger8' },
    { id: 'gravatar', platform: 'Gravatar', handle: 'kaidagodsemperor', category: 'Featured', url: 'https://gravatar.com/kaidagodsemperor' },
    { id: 'xhamster', platform: 'xHamster', handle: 'EmperorKaiDaGodKing', category: 'Video & Clips', url: 'https://xhamster.com/users/emperorkaidagodking', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '371', views: '5837', synced: 'Synced Dec 25, 2026: 371 subscribers, 5,837 profile views from public profile' },
    { id: 'pornhub', platform: 'Pornhub', handle: 'Kai Da Thonger (kai-da-thonger)', category: 'Video & Clips', url: 'https://www.pornhub.com/model/kai-da-thonger', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '76', views: '9858', synced: 'Synced Dec 25, 2026: 76 subscribers, 9,858 video views (6,545 profile views) from public profile' },
    { id: 'xvideos', platform: 'xVideos', handle: 'Kaikingthonger (channel sekai_ichi)', category: 'Video & Clips', url: 'https://www.xvideos.com/channels/sekai_ichi', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '33', views: '28951', synced: 'Synced Dec 25, 2026: 33 subscribers, 28,951 video views (13,289 profile hits) from public profile' },
    { id: 'faphouse', platform: 'FapHouse', handle: 'Blk Ebony N Thong Underwear', category: 'Video & Clips', url: 'https://faphouse.com/gay/models/blk-ebony-n-thong-underwear', status: 'Drafts Ready', note: '6 Batch 1 drafts ready; verification submitted by email', followers: '18', synced: 'Synced Dec 25, 2026: 18 followers from public profile' },
    { id: 'fikfap', platform: 'FikFap', handle: 'KaiKingThonger0521', category: 'Video & Clips', url: 'https://fikfap.com/user/KaiKingThonger0521', followers: '54', synced: 'Synced Dec 24, 2026: 54 followers from public profile' },
    { id: 'sheer', platform: 'Sheer', handle: 'kaikingthonger', category: 'Live & Fan Platforms', url: 'https://www.sheer.com/kaikingthonger' },
    { id: 'xhamsterlive', platform: 'xHamsterLive', handle: 'EmperorKaiDaGodKing', category: 'Live & Fan Platforms', url: 'https://xhamsterlive.com/EmperorKaiDaGodKing' },
    { id: 'fancentro', platform: 'Fancentro', handle: 'Kai The Ebony Thonger (assofkaidathonger)', category: 'Live & Fan Platforms', url: 'https://fancentro.com/assofkaidathonger', followers: '19', synced: 'Synced Dec 24, 2026: 19 followers from public profile' },
    { id: 'myclub', platform: 'my.club', handle: 'KaiThongerCaliKing', category: 'Live & Fan Platforms', url: 'https://my.club/KaiThongerCaliKing' },
    { id: 'patreon', platform: 'Patreon', handle: 'Cali Thonger Studio (Kaikingdacalithonger)', category: 'Live & Fan Platforms', url: 'https://www.patreon.com/cw/Kaikingdacalithonger' },
    { id: 'tiktok', platform: 'TikTok', handle: '@sekai.ichi.empero', category: 'Socials & Microblogs', url: 'https://www.tiktok.com/@sekai.ichi.empero' },
    { id: 'snapchat', platform: 'Snapchat', handle: 'EbonyThongKing', category: 'Socials & Microblogs', url: 'https://www.snapchat.com/add/EbonyThongKing' },
    { id: 'telegram', platform: 'Telegram', handle: 'Kai Thong (GodsGiftWorldsCurse)', category: 'Socials & Microblogs', url: 'https://t.me/GodsGiftWorldsCurse' },
    { id: 'telegramlounge', platform: 'Telegram Lounge', handle: 'My Male Thong Lounge (ebonymalethonger)', category: 'Socials & Microblogs', url: 'https://t.me/ebonymalethonger', followers: '4', synced: 'Synced Dec 23, 2026: 4 subscribers from public page' },
    { id: 'deviantart', platform: 'DeviantArt', handle: 'GodEmperorLuvThongs', category: 'Socials & Microblogs', url: 'https://www.deviantart.com/godemperorluvthongs', followers: '150', synced: 'Synced Dec 25, 2026: 150 watchers from public profile' },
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
    // Apply verified public stats from each daily sync (once per sync version)
    if ((data.syncVersion || 1) < ST_SYNC_VERSION) {
      var defs = {}; ST_DEFAULTS.forEach(function (d) { defs[d.id] = d; });
      data.profiles.forEach(function (p) {
        var d = defs[p.id]; if (!d || !d.synced) return;
        var filled = false;
        // Apply the latest verified public counts; Kai's status, notes, and last-posted stay untouched
        ['followers', 'views', 'likes', 'shares'].forEach(function (k) { if (d[k] && String(p[k] || '').trim() !== String(d[k])) { p[k] = d[k]; filled = true; } });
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
    root.appendChild(vaultRevealActiveTab(vaultTopBar('status')));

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


  /* ---------- 365 Wheel tab (private) ---------- */
  var W365_PAIRS = [{"id": "banana", "name": "White banana print thong, yellow waistband + ruffle trim", "cut": "thong", "fam": "White & cream", "hex": ["#F7F5EE", "#F4C430"], "rec": 5, "pattern": "banana print", "cat": "fruit/food print", "gray": false}, {"id": "cat", "name": "White cat print thong with red bow", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#D62828"], "rec": 5, "pattern": "cat print", "cat": "critter/novelty print", "gray": false}, {"id": "koala", "name": "White koala print thong, green lace trim", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#52B788"], "rec": 4, "pattern": "koala print", "cat": "critter/novelty print", "gray": false}, {"id": "daisy", "name": "White thong with pink floral (daisy) print, lace trim", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#F28DB2"], "rec": 4, "pattern": "floral print", "cat": "floral", "gray": false}, {"id": "doodle", "name": "Cream doodle print thong (small orange and teal doodles)", "cut": "thong", "fam": "White & cream", "hex": ["#F6F1E3", "#F4A261", "#2A9D8F"], "rec": 4, "pattern": "doodle print", "cat": "graphic print", "gray": false}, {"id": "white", "name": "White solid thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF"], "rec": 3, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "avocado", "name": "White avocado print thong, yellow trim", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#7BAE37", "#F4C430"], "rec": 3, "pattern": "avocado print", "cat": "fruit/food print", "gray": false}, {"id": "skull", "name": "White and black skull print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#141414"], "rec": 3, "pattern": "skull print", "cat": "graphic print", "gray": false}, {"id": "rainbow", "name": "White rainbow print thong, pale pink waistband, lace trim", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#F8C8D4", "#FFB703"], "rec": 3, "pattern": "rainbow print", "cat": "graphic print", "gray": false}, {"id": "strawberry", "name": "White strawberry print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#E63946"], "rec": 3, "pattern": "strawberry print", "cat": "fruit/food print", "gray": false}, {"id": "tropicalks", "name": "White/tan/green monstera & parrot print thong with black/yellow KARENSPACE waistband", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#B08968", "#52B788", "#141414"], "rec": 3, "pattern": "tropical parrot print (logo waistband)", "cat": "critter/novelty print", "gray": false}, {"id": "maroonwhiteprint", "name": "White & maroon abstract camo print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#7F1D1D"], "rec": 3, "pattern": "abstract print", "cat": "geometric/camo print", "gray": false}, {"id": "satinlace", "name": "White satin thong with lace trim", "cut": "thong", "fam": "White & cream", "hex": ["#FAFAFA"], "rec": 2, "pattern": "solid + lace trim", "cat": "lace/sheer", "gray": false}, {"id": "whitecow", "name": "White & black bold cow-print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#222222"], "rec": 2, "pattern": "cow print", "cat": "animal-skin print", "gray": false}, {"id": "whitebutterfly", "name": "White solid thong with small embroidered butterfly", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#9E9E9E"], "rec": 2, "pattern": "embroidered butterfly", "cat": "critter/novelty print", "gray": false}, {"id": "whitesnoopy", "name": "White Snoopy / Peanuts comic print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#E63946", "#F4C430", "#2563EB"], "rec": 2, "pattern": "Snoopy comic print", "cat": "character/logo print", "gray": false}, {"id": "whitelips", "name": "White red-lips/kisses print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#E63946"], "rec": 2, "pattern": "lips print", "cat": "graphic print", "gray": false}, {"id": "whitecatfaces", "name": "White cartoon cat-faces print thong with white lace trim", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#333333", "#F4A8C4"], "rec": 2, "pattern": "cat-faces print", "cat": "critter/novelty print", "gray": false}, {"id": "whitenosex", "name": "White 'NO SEX' ringer thong with red/navy striped waistband", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#D62828", "#141414"], "rec": 2, "pattern": "graphic text print", "cat": "text/word print", "gray": false}, {"id": "whitexmassanta", "name": "White Christmas Santa & green trees print g-string", "cut": "g-string", "fam": "White & cream", "hex": ["#FFFFFF", "#D62828", "#2D6A4F"], "rec": 2, "pattern": "Christmas Santa print", "cat": "holiday/seasonal print", "gray": false}, {"id": "whitexmassleigh", "name": "White Christmas sleigh & reindeer print g-string", "cut": "g-string", "fam": "White & cream", "hex": ["#FFFFFF", "#C1121F", "#40916C"], "rec": 2, "pattern": "Christmas sleigh print", "cat": "holiday/seasonal print", "gray": false}, {"id": "whitexmasornaments", "name": "White Christmas ornaments & wreaths print g-string", "cut": "g-string", "fam": "White & cream", "hex": ["#FFFFFF", "#2D6A4F", "#E63946"], "rec": 2, "pattern": "Christmas ornaments print", "cat": "holiday/seasonal print", "gray": false}, {"id": "whitexmasredtrees", "name": "White & red Christmas trees/snowflakes print g-string", "cut": "g-string", "fam": "White & cream", "hex": ["#FFFFFF", "#E63946"], "rec": 2, "pattern": "Christmas trees print", "cat": "holiday/seasonal print", "gray": false}, {"id": "foodwok", "name": "White 'WOK/food' green & orange Asian takeout print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#52B788", "#FB8500"], "rec": 2, "pattern": "food/text print", "cat": "fruit/food print", "gray": false}, {"id": "giraffe", "name": "White giraffe print thong (yellow/green/teal)", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#E9B949", "#2A9D8F"], "rec": 1, "pattern": "giraffe print", "cat": "animal-skin print", "gray": false}, {"id": "lovescript", "name": "White thong with tiny red hearts and love script", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#E63946"], "rec": 1, "pattern": "hearts + text print", "cat": "text/word print", "gray": true}, {"id": "whitesheer", "name": "White sheer lace thong with small black bow", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF"], "rec": 1, "pattern": "sheer lace", "cat": "lace/sheer", "gray": true}, {"id": "strawberrypinktrim", "name": "White strawberry print thong with solid pink waistband & trim", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#FF7EB6", "#E63946"], "rec": 1, "pattern": "strawberry print", "cat": "fruit/food print", "gray": false}, {"id": "whitedalmatian", "name": "White & black dalmatian-spot print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#141414"], "rec": 1, "pattern": "dalmatian spots", "cat": "animal-skin print", "gray": false}, {"id": "whitewoxuan", "name": "White open-mesh thong with black WOXUAN waistband", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#141414"], "rec": 1, "pattern": "open mesh (logo waistband)", "cat": "lace/sheer", "gray": false}, {"id": "whiterose", "name": "White solid thong with small embroidered black rose", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#141414"], "rec": 1, "pattern": "embroidered rose", "cat": "floral", "gray": false}, {"id": "whitemesh", "name": "White open fishnet/mesh thong", "cut": "thong", "fam": "White & cream", "hex": ["#F8F8F8"], "rec": 1, "pattern": "fishnet mesh", "cat": "lace/sheer", "gray": false}, {"id": "whitetropical", "name": "White & olive tropical palm-leaf print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#588157", "#A3B18A"], "rec": 1, "pattern": "tropical leaf print", "cat": "floral", "gray": false}, {"id": "whiteautumnfloral", "name": "White/cream orange & brown autumn floral print thong", "cut": "thong", "fam": "White & cream", "hex": ["#F6F1E3", "#D97706", "#78350F"], "rec": 1, "pattern": "floral print", "cat": "floral", "gray": false}, {"id": "whitebunny", "name": "White cartoon bunny-face print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#FF8FAB"], "rec": 1, "pattern": "bunny print", "cat": "critter/novelty print", "gray": false}, {"id": "wednesdaywhite", "name": "White 'WEDNESDAY' pink text print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#FF6FAE"], "rec": 1, "pattern": "text print", "cat": "text/word print", "gray": false}, {"id": "hellokitty", "name": "Hello Kitty cherry print thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF", "#E63946"], "rec": 0, "pattern": "Hello Kitty cherry print", "cat": "character/logo print", "gray": true}, {"id": "papi", "name": "White Papi waistband thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF"], "rec": 0, "pattern": "solid (logo waistband)", "cat": "solid", "gray": true}, {"id": "hanes", "name": "White Hanes thong", "cut": "thong", "fam": "White & cream", "hex": ["#FFFFFF"], "rec": 0, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "pink", "name": "Bright pink solid thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF4FA3"], "rec": 6, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "sunday", "name": "Pink SUNDAY text print thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF6FAE", "#FB8500"], "rec": 5, "pattern": "text print", "cat": "text/word print", "gray": false}, {"id": "magenta", "name": "Magenta floral lace thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#C2185B"], "rec": 4, "pattern": "floral lace", "cat": "floral", "gray": false}, {"id": "hotpinksidetie", "name": "Hot pink solid side-tie g-string", "cut": "side-tie g-string", "fam": "Pink, peach & coral", "hex": ["#FF1F8F"], "rec": 4, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "pinkblacklace", "name": "Hot pink & black tie-dye print thong with black lace trim", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF4DA6", "#141414"], "rec": 4, "pattern": "tie-dye + black lace", "cat": "graphic print", "gray": false}, {"id": "peach", "name": "Peach solid thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FFB38A"], "rec": 3, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "pinkskull", "name": "Bright pink skull & crossbones 'Cool/Lucky!' print thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF4FA3", "#FFE047", "#FFFFFF"], "rec": 3, "pattern": "skull & lightning print", "cat": "graphic print", "gray": false}, {"id": "pinkleopard", "name": "Hot pink & black leopard print thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF2E93", "#141414"], "rec": 3, "pattern": "leopard print", "cat": "animal-skin print", "gray": false}, {"id": "pinkwoxuan", "name": "Light pink open-mesh thong with black WOXUAN waistband", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#F4A8C4", "#141414"], "rec": 3, "pattern": "open mesh (logo waistband)", "cat": "lace/sheer", "gray": false}, {"id": "pinkrose", "name": "Pale pink thong with small embroidered black rose", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FBCFE8", "#141414"], "rec": 3, "pattern": "embroidered rose", "cat": "floral", "gray": false}, {"id": "pinkbutterfly", "name": "Pale pink thong with small embroidered butterfly", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FBCFE8", "#D88CA8"], "rec": 3, "pattern": "embroidered butterfly", "cat": "critter/novelty print", "gray": false}, {"id": "pinkcat", "name": "Hot pink 'Cat Cat Cat' cartoon cat print thong with pink bow", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF2A85", "#141414"], "rec": 3, "pattern": "cat print", "cat": "critter/novelty print", "gray": false}, {"id": "fridaypink", "name": "Pale pink 'FRIDAY' text print thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FAD4E6", "#8D99AE", "#F4A261"], "rec": 3, "pattern": "text print", "cat": "text/word print", "gray": false}, {"id": "pinkgraystripe", "name": "Coral-pink & gray horizontal striped thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF7B89", "#9E9E9E"], "rec": 3, "pattern": "stripes", "cat": "stripes", "gray": false}, {"id": "palepinklace", "name": "Pale pink thong with picot lace trim", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#F8C8D4"], "rec": 2, "pattern": "solid + lace trim", "cat": "solid", "gray": false}, {"id": "pinknosex", "name": "Pale pink 'NO SEX' ringer thong with maroon/white striped waistband", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#F8D7E8", "#D62828", "#141414"], "rec": 2, "pattern": "graphic text print", "cat": "text/word print", "gray": false}, {"id": "polka", "name": "Pale pink and white polka dot thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#F4C6D0", "#FFFFFF"], "rec": 1, "pattern": "polka dots", "cat": "dots", "gray": false}, {"id": "pinkwhitelace", "name": "Pink cheeky brief with wide white floral lace waistband & pink bow", "cut": "cheeky brief", "fam": "Pink, peach & coral", "hex": ["#E86D9C", "#FFFFFF"], "rec": 1, "pattern": "solid + floral lace waistband", "cat": "lace/sheer", "gray": false}, {"id": "pinkcherry", "name": "Pale pink cherry print thong with white picot lace trim", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FFD1E3", "#E63946", "#FFFFFF"], "rec": 1, "pattern": "cherry print", "cat": "fruit/food print", "gray": false}, {"id": "pinkcartoon", "name": "Pastel pink cartoon/pony & rainbow print thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FFC8DD", "#90E0EF", "#FFD166"], "rec": 1, "pattern": "cartoon print", "cat": "character/logo print", "gray": false}, {"id": "redwhitesport", "name": "Red-pink & white striped thong with black SPORT waistband", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#E6396F", "#FFFFFF", "#141414"], "rec": 1, "pattern": "stripes (logo waistband)", "cat": "stripes", "gray": false}, {"id": "peachsidetie", "name": "Pale peach/blush solid side-tie g-string", "cut": "side-tie g-string", "fam": "Pink, peach & coral", "hex": ["#F9B9B7"], "rec": 1, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "coral", "name": "Coral pink thong", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#FF7F6E"], "rec": 0, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "softpink", "name": "Soft pink thong (worn to work Nov 22)", "cut": "thong", "fam": "Pink, peach & coral", "hex": ["#F9C5D5"], "rec": 0, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "bat", "name": "Black and pink bat print satin thong, black lace legs", "cut": "thong", "fam": "Black", "hex": ["#141414", "#F28DB2"], "rec": 5, "pattern": "bat print", "cat": "critter/novelty print", "gray": false}, {"id": "blacktigercomic", "name": "Black/orange/pink comic tiger & graffiti print thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#FB8500", "#FF4D8D"], "rec": 4, "pattern": "comic tiger print", "cat": "animal-skin print", "gray": false}, {"id": "blackflameum", "name": "Black & red/orange floral/flame 'UM' tag thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#E63946", "#FB8500"], "rec": 4, "pattern": "flame/floral print", "cat": "graphic print", "gray": false}, {"id": "blackcat", "name": "Black 'Cat Cat Cat' white cartoon cat print thong with pink bow", "cut": "thong", "fam": "Black", "hex": ["#141414", "#FFFFFF", "#FF6FAE"], "rec": 3, "pattern": "cat print", "cat": "critter/novelty print", "gray": false}, {"id": "blackbraveperson", "name": "Black thong with silver/white Brave Person logo waistband", "cut": "thong", "fam": "Black", "hex": ["#141414", "#D1D5DB"], "rec": 3, "pattern": "solid (logo waistband)", "cat": "solid", "gray": false}, {"id": "blackwebskulls", "name": "Black & neon-green spiderweb skulls print thong with black lace trim", "cut": "thong", "fam": "Black", "hex": ["#141414", "#70E000"], "rec": 3, "pattern": "spiderweb skull print", "cat": "graphic print", "gray": false}, {"id": "blackredlips", "name": "Black & red lips/kisses print thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#E63946"], "rec": 3, "pattern": "lips print", "cat": "graphic print", "gray": false}, {"id": "blackskullcool", "name": "Black multicolor skull & crossbones 'Cool/Lucky!' print thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#FFE047", "#E63946"], "rec": 3, "pattern": "skull & lightning print", "cat": "graphic print", "gray": false}, {"id": "blackpirate", "name": "Black pirate/chains/anchor print thong with gray trim", "cut": "thong", "fam": "Black", "hex": ["#141414", "#9CA3AF", "#E63946"], "rec": 3, "pattern": "pirate/chain print", "cat": "graphic print", "gray": false}, {"id": "blackbatman", "name": "Black Batman logo print thong with yellow trim", "cut": "thong", "fam": "Black", "hex": ["#141414", "#F4C430"], "rec": 3, "pattern": "Batman logo print", "cat": "character/logo print", "gray": false}, {"id": "bwstripe", "name": "Black and white striped thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#FFFFFF"], "rec": 2, "pattern": "stripes", "cat": "stripes", "gray": false}, {"id": "wolfeyeblue", "name": "Black & blue/white photorealistic wolf/owl-eye print thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#3B82F6", "#F4C430"], "rec": 2, "pattern": "animal-eye print", "cat": "critter/novelty print", "gray": false}, {"id": "blackgreenskull", "name": "Black thong with single neon-green skull graphic on front", "cut": "thong", "fam": "Black", "hex": ["#141414", "#80ED99"], "rec": 2, "pattern": "skull graphic", "cat": "graphic print", "gray": false}, {"id": "blackredrose", "name": "Black thong with red rose/cherry embroidery on front", "cut": "thong", "fam": "Black", "hex": ["#141414", "#E63946"], "rec": 2, "pattern": "embroidered floral", "cat": "floral", "gray": false}, {"id": "blacklace", "name": "Black floral lace thong", "cut": "thong", "fam": "Black", "hex": ["#1A1A1A"], "rec": 2, "pattern": "floral lace", "cat": "lace/sheer", "gray": false}, {"id": "blackcomic", "name": "Black comic/skeleton character print thong", "cut": "thong", "fam": "Black", "hex": ["#141414", "#F4A261", "#FFFFFF"], "rec": 2, "pattern": "comic print", "cat": "character/logo print", "gray": false}, {"id": "black", "name": "Black thong (unworn as of Oct 28)", "cut": "thong", "fam": "Black", "hex": ["#141414"], "rec": 1, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "blackmesh", "name": "Black sheer mesh thong with small red tag", "cut": "thong", "fam": "Black", "hex": ["#141414", "#E63946"], "rec": 1, "pattern": "sheer mesh", "cat": "lace/sheer", "gray": false}, {"id": "blacksidetie", "name": "Black solid side-tie g-string", "cut": "side-tie g-string", "fam": "Black", "hex": ["#141414"], "rec": 1, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "batman", "name": "Royal blue Batman logo print thong, yellow trim", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#1D4ED8", "#F4C430"], "rec": 8, "pattern": "Batman logo print", "cat": "character/logo print", "gray": false}, {"id": "periwinkle", "name": "Periwinkle side-tie g-string", "cut": "side-tie g-string", "fam": "Blue & periwinkle", "hex": ["#8E9CF0"], "rec": 4, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "blueleopard", "name": "Blue patterned (star) waistband thong, leopard pouch", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#2563EB", "#C8A26B"], "rec": 4, "pattern": "leopard print pouch", "cat": "animal-skin print", "gray": false}, {"id": "navyshark", "name": "Dark navy shark & nautical anchor/chain print thong", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#1B263B", "#E9B949", "#E63946"], "rec": 3, "pattern": "nautical shark print", "cat": "critter/novelty print", "gray": false}, {"id": "royalbluesidetie", "name": "Royal blue solid side-tie g-string", "cut": "side-tie g-string", "fam": "Blue & periwinkle", "hex": ["#1D4ED8"], "rec": 3, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "sky", "name": "Sky blue thong", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#7EC8F2"], "rec": 2, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "bluestripe", "name": "Blue and white striped thong", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#3A86FF", "#FFFFFF"], "rec": 2, "pattern": "stripes", "cat": "stripes", "gray": true}, {"id": "tuesdayblue", "name": "Sky blue 'Sorry, it's only TUESDAY' text print thong", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#4CC9F0", "#1D4ED8"], "rec": 2, "pattern": "text print", "cat": "text/word print", "gray": false}, {"id": "navyum", "name": "Dark heather-navy 'UM' tag thong", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#2B3A67"], "rec": 2, "pattern": "solid (heather)", "cat": "solid", "gray": false}, {"id": "lightblueprint", "name": "Light blue nautical/skate graphic print thong", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#A2D2FF", "#1D3557", "#E63946"], "rec": 2, "pattern": "graphic print", "cat": "graphic print", "gray": false}, {"id": "bluecamoks", "name": "Blue/tan/gray camo print thong with black KARENSPACE waistband", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#3A86FF", "#B08968", "#141414"], "rec": 2, "pattern": "camo print (logo waistband)", "cat": "geometric/camo print", "gray": false}, {"id": "blueoceanwhite", "name": "Sky blue ocean-wave print g-string with white double-strap trim", "cut": "g-string", "fam": "Blue & periwinkle", "hex": ["#4EA8DE", "#FFFFFF"], "rec": 2, "pattern": "ocean print", "cat": "graphic print", "gray": false}, {"id": "spidermanblue", "name": "Blue & red Spider-Man comic print g-string with white double-strap trim", "cut": "g-string", "fam": "Blue & periwinkle", "hex": ["#1D4ED8", "#E63946", "#FFFFFF"], "rec": 2, "pattern": "Spider-Man comic print", "cat": "character/logo print", "gray": false}, {"id": "bluetropical", "name": "Light blue tropical hibiscus & palm print thong with white trim", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#72B5E8", "#2D6A4F", "#E76F51"], "rec": 2, "pattern": "tropical floral print", "cat": "floral", "gray": false}, {"id": "bluetiedyewhite", "name": "Light blue tie-dye thong with red/white/blue striped waistband", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#60A5FA", "#E63946", "#FFFFFF"], "rec": 2, "pattern": "tie-dye", "cat": "graphic print", "gray": false}, {"id": "bluetiedyeblacklace", "name": "Blue & white marble tie-dye thong with black scalloped lace trim", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#2563EB", "#FFFFFF", "#141414"], "rec": 1, "pattern": "tie-dye + black lace", "cat": "graphic print", "gray": false}, {"id": "royalblue", "name": "Royal blue thong (still unworn on camera)", "cut": "thong", "fam": "Blue & periwinkle", "hex": ["#1D4ED8"], "rec": 0, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "minttulip", "name": "Mint tulip thong (pale mint with yellow dots), white picot trim", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#BDEFD9", "#F4E04D"], "rec": 7, "pattern": "tulip / dot print", "cat": "floral", "gray": false}, {"id": "limestripe", "name": "Lime green and gray striped thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#9EF01A", "#8D99AE"], "rec": 4, "pattern": "stripes", "cat": "stripes", "gray": false}, {"id": "eye", "name": "Bright green eye print thong, black lace trim", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#2DC653", "#141414"], "rec": 4, "pattern": "eye print (crescent-moon cats)", "cat": "graphic print", "gray": false}, {"id": "sageabstractum", "name": "Sage/multicolor abstract floral 'UM' tag g-string", "cut": "g-string", "fam": "Green, mint & teal", "hex": ["#A3B18A", "#3A86FF", "#F4C430"], "rec": 4, "pattern": "abstract floral print", "cat": "floral", "gray": false}, {"id": "pastelhibiscus", "name": "Pastel mint/pink/yellow tropical hibiscus floral thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#B7E4C7", "#FF6FAE", "#FFE066"], "rec": 4, "pattern": "tropical floral print", "cat": "floral", "gray": false}, {"id": "mintcactus", "name": "Pale mint/white cactus & sock polka print thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#D8F3DC", "#40916C", "#D4A373"], "rec": 3, "pattern": "novelty print", "cat": "critter/novelty print", "gray": false}, {"id": "limesnakejm", "name": "Neon lime-green & black snakeskin print JOCKMAIL thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#AACC00", "#141414"], "rec": 3, "pattern": "snakeskin print (logo)", "cat": "animal-skin print", "gray": false}, {"id": "saturdayteal", "name": "Turquoise/teal 'SATURDAY' pink/red text print thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#2EC4B6", "#E63946"], "rec": 2, "pattern": "text print", "cat": "text/word print", "gray": false}, {"id": "mintxmas", "name": "Mint/aqua Christmas Santa & trees print thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#95D5B2", "#D62828", "#FFFFFF"], "rec": 2, "pattern": "Christmas Santa print", "cat": "holiday/seasonal print", "gray": false}, {"id": "greenwhitestripe", "name": "Mint green & white horizontal striped thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#74C69D", "#FFFFFF"], "rec": 2, "pattern": "stripes", "cat": "stripes", "gray": false}, {"id": "tealfloral", "name": "Bluish green floral thong, yellow flowers, white lace trim", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#1A9E9E", "#F4C430"], "rec": 1, "pattern": "floral print", "cat": "floral", "gray": false}, {"id": "limeswirl", "name": "Lime green swirl print thong", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#A3E635"], "rec": 1, "pattern": "swirl print", "cat": "graphic print", "gray": false}, {"id": "greenskulls", "name": "Black & neon-green skulls print thong with neon-green trim", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#52B788", "#141414"], "rec": 1, "pattern": "skull print", "cat": "graphic print", "gray": false}, {"id": "limejackskull", "name": "Lime green & black Jack Skellington skull print thong with black lace trim", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#B5E48C", "#141414", "#FFFFFF"], "rec": 1, "pattern": "Jack Skellington skull print", "cat": "character/logo print", "gray": false}, {"id": "greenxmas", "name": "Dark green Christmas Santa & holly print g-string", "cut": "g-string", "fam": "Green, mint & teal", "hex": ["#1B4332", "#D62828", "#FFFFFF"], "rec": 1, "pattern": "Christmas Santa print", "cat": "holiday/seasonal print", "gray": false}, {"id": "mint", "name": "Mint thong (favorite)", "cut": "thong", "fam": "Green, mint & teal", "hex": ["#98E2C6"], "rec": 0, "pattern": "solid", "cat": "solid", "gray": true}, {"id": "thursday", "name": "Red thong with yellow THURSDAY text print", "cut": "thong", "fam": "Red", "hex": ["#D62828", "#F4C430"], "rec": 5, "pattern": "text print", "cat": "text/word print", "gray": false}, {"id": "redharlequin", "name": "Red & charcoal/black harlequin diamond-plaid print thong", "cut": "thong", "fam": "Red", "hex": ["#C1121F", "#2B2D42", "#6C757D"], "rec": 4, "pattern": "harlequin diamond print", "cat": "geometric/camo print", "gray": false}, {"id": "redbatman", "name": "Red Batman logo print thong with yellow trim", "cut": "thong", "fam": "Red", "hex": ["#D62828", "#F4C430", "#141414"], "rec": 3, "pattern": "Batman logo print", "cat": "character/logo print", "gray": false}, {"id": "redsolid", "name": "Bright red solid thong", "cut": "thong", "fam": "Red", "hex": ["#E63946"], "rec": 3, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "redxmas", "name": "Red 'my 1st Christmas' turquoise-trees print g-string", "cut": "g-string", "fam": "Red", "hex": ["#E63946", "#64DFDF", "#FFFFFF"], "rec": 3, "pattern": "Christmas trees print", "cat": "holiday/seasonal print", "gray": false}, {"id": "redstring", "name": "Red sheer mesh side-tie g-string", "cut": "side-tie g-string", "fam": "Red", "hex": ["#D62828"], "rec": 2, "pattern": "sheer mesh", "cat": "lace/sheer", "gray": true}, {"id": "redmeshsidetie", "name": "Red/coral open-knit fishnet mesh side-tie g-string", "cut": "side-tie g-string", "fam": "Red", "hex": ["#E63946"], "rec": 2, "pattern": "fishnet mesh", "cat": "lace/sheer", "gray": false}, {"id": "redblacktrim", "name": "Red solid thong with black contrast trim", "cut": "thong", "fam": "Red", "hex": ["#D62828", "#141414"], "rec": 2, "pattern": "solid (contrast trim)", "cat": "solid", "gray": false}, {"id": "redblacklace", "name": "Red/pink & black tie-dye floral print thong with black scalloped lace trim", "cut": "thong", "fam": "Red", "hex": ["#E63946", "#FF6FAE", "#141414"], "rec": 2, "pattern": "tie-dye floral + black lace", "cat": "floral", "gray": false}, {"id": "redlace", "name": "Red lace thong", "cut": "thong", "fam": "Red", "hex": ["#C1121F"], "rec": 0, "pattern": "lace", "cat": "lace/sheer", "gray": true}, {"id": "lovehearts", "name": "Red LOVE hearts thong", "cut": "thong", "fam": "Red", "hex": ["#D62828"], "rec": 0, "pattern": "hearts + text print", "cat": "text/word print", "gray": true}, {"id": "multiblocksks", "name": "Multicolor geometric blocks print thong with black/yellow KARENSPACE waistband", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#E63946", "#52B788", "#F4C430", "#141414"], "rec": 4, "pattern": "geometric blocks (logo waistband)", "cat": "geometric/camo print", "gray": false}, {"id": "pugsks", "name": "Multicolor pug-dogs print thong with white KarenSpace waistband", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#D97706", "#7B2CBF", "#FFFFFF"], "rec": 4, "pattern": "pug dogs print (logo waistband)", "cat": "critter/novelty print", "gray": false}, {"id": "abstractks", "name": "White/coral/teal abstract art print thong with black/yellow KARENSPACE waistband", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#FFFFFF", "#FB8500", "#2A9D8F", "#141414"], "rec": 3, "pattern": "abstract print (logo waistband)", "cat": "graphic print", "gray": false}, {"id": "aztectribal", "name": "Gray/tan/blue Aztec tribal geometric print thong", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#9CA3AF", "#D4A373", "#60A5FA"], "rec": 3, "pattern": "Aztec geometric print", "cat": "geometric/camo print", "gray": false}, {"id": "graycamoks", "name": "White/gray smoke-camo print thong with white KarenSpace waistband", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#9CA3AF", "#FFFFFF", "#374151"], "rec": 2, "pattern": "smoke camo (logo waistband)", "cat": "geometric/camo print", "gray": false}, {"id": "taupeyellowtrim", "name": "Taupe/beige solid thong with mustard-yellow trim", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#A89F91", "#E9B949"], "rec": 2, "pattern": "solid (contrast trim)", "cat": "solid", "gray": false}, {"id": "leopardks", "name": "Tan/brown leopard print thong with black/yellow KARENSPACE waistband", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#C69C6D", "#3B2F2F", "#F4C430"], "rec": 2, "pattern": "leopard print (logo waistband)", "cat": "animal-skin print", "gray": false}, {"id": "brownblueleopard", "name": "Blue star-patterned waistband thong with brown leopard pouch & tan side panels", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#B08968", "#2563EB", "#3B2F2F"], "rec": 2, "pattern": "leopard print pouch", "cat": "animal-skin print", "gray": false}, {"id": "graybatman", "name": "Heather gray Batman logo print thong with yellow trim", "cut": "thong", "fam": "Gray, tan & multicolor", "hex": ["#B8BDC6", "#F4C430", "#141414"], "rec": 1, "pattern": "Batman logo print", "cat": "character/logo print", "gray": false}, {"id": "tiger", "name": "Yellow tiger print satin thong, black scalloped lace", "cut": "thong", "fam": "Yellow", "hex": ["#F4C430", "#141414"], "rec": 7, "pattern": "tiger print", "cat": "animal-skin print", "gray": false}, {"id": "leopardg", "name": "Yellow leopard print g-string", "cut": "g-string", "fam": "Yellow", "hex": ["#E9C46A", "#6F4518"], "rec": 1, "pattern": "leopard print", "cat": "animal-skin print", "gray": false}, {"id": "watermelon", "name": "Yellow watermelon \"Hello Summer\" print thong, pink lace trim", "cut": "thong", "fam": "Yellow", "hex": ["#FFE066", "#FF6F91", "#52B788"], "rec": 1, "pattern": "watermelon print", "cat": "fruit/food print", "gray": false}, {"id": "yellowbatman", "name": "Bright yellow Batman logo print thong with black trim", "cut": "thong", "fam": "Yellow", "hex": ["#F4C430", "#141414"], "rec": 1, "pattern": "Batman logo print", "cat": "character/logo print", "gray": false}, {"id": "yellowmesh", "name": "Yellow mesh thong", "cut": "thong", "fam": "Yellow", "hex": ["#FFE14D"], "rec": 0, "pattern": "mesh", "cat": "lace/sheer", "gray": true}, {"id": "purple", "name": "Purple solid thong", "cut": "thong", "fam": "Purple", "hex": ["#7B2CBF"], "rec": 4, "pattern": "solid", "cat": "solid", "gray": false}, {"id": "purplesidetie", "name": "Shiny purple satin side-tie g-string, black inner lining", "cut": "side-tie g-string", "fam": "Purple", "hex": ["#7B52DF", "#141414"], "rec": 4, "pattern": "solid (satin)", "cat": "solid", "gray": false}, {"id": "purplelace", "name": "Purple lace thong", "cut": "thong", "fam": "Purple", "hex": ["#6A1B9A"], "rec": 3, "pattern": "lace", "cat": "lace/sheer", "gray": false}, {"id": "purpleleopard", "name": "Purple & black leopard print thong with lilac trim", "cut": "thong", "fam": "Purple", "hex": ["#7B2CBF", "#141414", "#E0AAFF"], "rec": 2, "pattern": "leopard print", "cat": "animal-skin print", "gray": false}];
  var W365_KEY = 'kaidagod_wheel365_v1';
  var W365_FAMS = [
    { name: 'White & cream', short: 'White', hex: '#F6F1E3' },
    { name: 'Pink, peach & coral', short: 'Pink', hex: '#FF6FAE' },
    { name: 'Black', short: 'Black', hex: '#3a3a48' },
    { name: 'Blue & periwinkle', short: 'Blue', hex: '#2563EB' },
    { name: 'Green, mint & teal', short: 'Green', hex: '#3CCB7F' },
    { name: 'Red', short: 'Red', hex: '#D62828' },
    { name: 'Gray, tan & multicolor', short: 'Yellow/Neutral', hex: '#9CA3AF', extra: 'Yellow' },
    { name: 'Yellow', short: null, hex: '#F4C430' },
    { name: 'Purple', short: 'Purple', hex: '#7B2CBF' }
  ];
  var W365_FAMHEX = {}; W365_FAMS.forEach(function (f) { W365_FAMHEX[f.name] = f.hex; });
  var W365_VIBES = [
    { t: 'Solo {cut} tease', d: 'Slow, confident solo tease in the {pair}. Keep the {cut} centered and your face out of frame.' },
    { t: 'Locs-down rear angle', d: 'Locs down your back, rear angle, the {cut} front and center. Chin-down or cropped framing.' },
    { t: 'Mirror warm-up', d: 'Mirror warm-up in the {pair}: slow turns and hip shifts, 40–60 seconds, face hidden by the phone or crop.' },
    { t: 'Toy session', d: 'Toy session in the {pair}. Steady camera, good light on the {cut}, face out of frame.' },
    { t: 'Low-light moody clip', d: 'Low-light moody clip in the {pair}. Auto-enhance: cut grain, lift shadows, warm skin tones.' },
    { t: 'Real vs AI fade', d: 'Real photo of you in the {pair} fading into its AI version. Keep the {cut} color true.' },
    { t: 'RedGifs 45s teaser', d: 'RedGifs warm-up teaser, about 45 seconds, vertical 9:16 with blurred-background fill.' },
    { t: 'Shower clip', d: 'Shower clip in the {pair}, echoing your best performer. Water on skin, the {cut} in frame.' },
    { t: 'Look-back over the shoulder', d: 'Look back over your shoulder so the {cut} and rear fill the frame, locs loose, face turned away.' },
    { t: 'Bed warm-up, slow zoom', d: 'Lying or kneeling on the bed in the {pair} with a slow cinematic zoom on the {cut}.' },
    { t: 'Outfit-to-thong reveal', d: 'Start dressed, then reveal the {pair}. Smooth crossfade, vertical format.' },
    { t: 'Close-up detail shot', d: 'Close-up detail of the {pair}: waistband, print and trim, then pull back to the full {cut}.' },
    { t: 'Walk-away rear shot', d: 'Walk away from the camera in the {pair}, rear view, steady handheld or tripod.' },
    { t: 'Golden-hour window light', d: 'Warm window light on the {pair}. Soft shadows, natural skin tones, the {cut} sharp.' },
    { t: 'Thong collection flat-lay to try-on', d: 'Open on a flat-lay of the {pair}, then cut to you wearing it. Great for a collection post.' }
  ];
  var W365_SLOTS = (function () {
    var s = [];
    for (var i = 0; i < 365; i++) {
      var pi = i % 144, v = Math.floor(i / 144);
      s.push({ n: i + 1, p: pi, v: v });
    }
    return s;
  })();
  var w365 = { rot: 0, spinning: false, current: null, filter: 'all', q: '', highlight: null, anim: null };

  function w365Pair(slot) { return W365_PAIRS[slot.p]; }
  function w365Vibe(slot) {
    var p = w365Pair(slot), v = W365_VIBES[slot.v];
    function fill(x) { return x.replace(/\{cut\}/g, p.cut).replace(/\{pair\}/g, p.name); }
    return { t: fill(v.t), d: fill(v.d) };
  }
  function w365Rand() {
    var limit = Math.floor(4294967296 / 365) * 365, a = new Uint32Array(1);
    do { crypto.getRandomValues(a); } while (a[0] >= limit);
    return a[0] % 365;
  }
  function w365Load() {
    try { var d = JSON.parse(localStorage.getItem(W365_KEY) || 'null'); if (d && Array.isArray(d.hist)) return d; } catch (e) {}
    return { hist: [], total: 0 };
  }
  function w365Save(d) { try { localStorage.setItem(W365_KEY, JSON.stringify(d)); } catch (e) {} }
  function w365SlotsForPair(pi) { return W365_SLOTS.filter(function (s) { return s.p === pi; }).map(function (s) { return s.n; }); }
  function w365Swatch(p, cls) {
    return h('span', { class: 'w-sw ' + (cls || ''), 'aria-hidden': 'true' }, p.hex.map(function (c) { return h('i', { style: 'background:' + c }); }));
  }
  function w365Time(ts) {
    try { return new Date(ts).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT'; } catch (e) { return new Date(ts).toLocaleString(); }
  }

  function w365Draw(canvas) {
    var size = canvas.clientWidth || 320;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(size * dpr); canvas.height = Math.round(size * dpr);
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var cx = size / 2, cy = size / 2, R = size / 2 - 6;
    ctx.clearRect(0, 0, size, size);
    var step = Math.PI * 2 / 365;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(w365.rot);
    for (var i = 0; i < 365; i++) {
      var p = w365Pair(W365_SLOTS[i]);
      var a0 = -Math.PI / 2 + i * step;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, a0, a0 + step + 0.002); ctx.closePath();
      var col = W365_FAMHEX[p.fam] || '#888';
      ctx.fillStyle = col;
      ctx.globalAlpha = (i % 2) ? 0.78 : 1;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // slot number ring every 5
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.font = '600 ' + Math.max(7, Math.round(size / 48)) + 'px Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var j = 0; j < 365; j += 5) {
      var am = -Math.PI / 2 + (j + 0.5) * step;
      ctx.save(); ctx.rotate(am + Math.PI / 2); ctx.fillText(String(j + 1), 0, -R + Math.max(10, size / 30)); ctx.restore();
    }
    ctx.restore();
    // outer gold ring
    ctx.beginPath(); ctx.arc(cx, cy, R + 2, 0, Math.PI * 2); ctx.lineWidth = 4; ctx.strokeStyle = '#d4af37'; ctx.stroke();
    // hub
    var hub = R * 0.2;
    var g = ctx.createRadialGradient(cx - hub / 3, cy - hub / 3, 2, cx, cy, hub);
    g.addColorStop(0, '#2a1d3d'); g.addColorStop(1, '#0b0a0d');
    ctx.beginPath(); ctx.arc(cx, cy, hub, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#d4af37'; ctx.stroke();
    ctx.fillStyle = '#f0d98c'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(hub * 0.62) + 'px Georgia, serif';
    ctx.fillText('365', cx, cy - hub * 0.12);
    ctx.font = '600 ' + Math.round(hub * 0.24) + 'px Helvetica, Arial, sans-serif';
    ctx.fillText('1 IN 365', cx, cy + hub * 0.42);
    // highlight landed wedge
    if (w365.current !== null && !w365.spinning) {
      var k = w365.current;
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(w365.rot);
      var b0 = -Math.PI / 2 + k * step;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, b0, b0 + step); ctx.closePath();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff6cf'; ctx.stroke();
      ctx.restore();
    }
    // pointer at top
    ctx.beginPath();
    ctx.moveTo(cx - 13, 0); ctx.lineTo(cx + 13, 0); ctx.lineTo(cx, 26); ctx.closePath();
    ctx.fillStyle = '#f0d98c'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#8a6d1d'; ctx.stroke();
  }
  function w365TargetRot(k, from) {
    var step = Math.PI * 2 / 365;
    var center = (k + 0.5) * step;
    var want = -center; // rotation that puts slot center under the top pointer
    var cur = from % (Math.PI * 2);
    var delta = (want - cur) % (Math.PI * 2);
    if (delta < 0) delta += Math.PI * 2;
    return from + delta + Math.PI * 2 * 6;
  }

  function renderWheelTab(root) {
    root.appendChild(vaultRevealActiveTab(vaultTopBar('wheel')));
    var data = w365Load();
    if (w365.current === null && data.hist.length) w365.current = data.hist[0].slot - 1;

    var canvas = h('canvas', { class: 'w-canvas', role: 'img', 'aria-label': 'Spin the wheel with 365 slots' });
    var spinBtn = h('button', { type: 'button', class: 'w-spin', text: 'Spin the Wheel' });
    var instantBtn = h('button', { type: 'button', class: 'v-btn small w-instant', text: 'Instant Pick' });
    var resultBox = h('div', { class: 'w-result', 'aria-live': 'polite' });
    var histBox = h('div', { class: 'w-hist' });

    function renderResult() {
      resultBox.textContent = '';
      if (w365.current === null) {
        resultBox.appendChild(h('div', { class: 'w-empty' }, [h('b', { text: 'Ready to spin' }), 'Tap Spin the Wheel. Every slot is one of 365 unique pair + vibe picks, each with an exact 1 in 365 chance.']));
        return;
      }
      var slot = W365_SLOTS[w365.current], p = w365Pair(slot), vb = w365Vibe(slot);
      var copyText = 'Slot #' + slot.n + ' / 365 · ' + p.name + ' (' + p.cut + ', ' + p.fam + ', ' + p.rec + ' records) · ' + vb.t + ': ' + vb.d;
      resultBox.appendChild(h('div', { class: 'w-res-head' }, [
        h('span', { class: 'w-slot', text: 'Slot #' + slot.n + ' / 365' }),
        h('span', { class: 'w-odds', text: '1 in 365 · 0.274%' })
      ]));
      resultBox.appendChild(h('div', { class: 'w-pair' }, [
        w365Swatch(p, 'big'),
        h('div', { class: 'w-pair-txt' }, [
          h('div', { class: 'w-pair-name', text: p.name }),
          h('div', { class: 'w-pair-meta' }, [
            h('span', { class: 'v-pill cut', text: p.cut }),
            h('span', { class: 'v-pill' }, [h('i', { class: 'w-dot', style: 'background:' + (W365_FAMHEX[p.fam] || '#888') }), p.fam]),
            h('span', { class: 'v-pill', text: p.rec + (p.rec === 1 ? ' record' : ' records') }),
            h('span', { class: 'v-pill', text: p.cat })
          ])
        ])
      ]));
      resultBox.appendChild(h('div', { class: 'w-vibe' }, [
        h('div', { class: 'w-lbl', text: 'Shoot / content vibe' }),
        h('div', { class: 'w-vibe-t', text: vb.t }),
        h('div', { class: 'w-vibe-d', text: vb.d })
      ]));
      resultBox.appendChild(h('div', { class: 'w-res-actions' }, [
        h('button', { type: 'button', class: 'v-btn small primary', text: 'Copy Pick', onclick: function () {
          var done = function () { toast('Pick copied'); };
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(copyText).then(done, function () { fallbackCopy(copyText); done(); });
          else { fallbackCopy(copyText); done(); }
        } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Show on Swatch Wall', onclick: function () {
          w365.highlight = slot.p; w365.filter = 'all'; w365.q = ''; renderVault();
          setTimeout(function () { var el = document.querySelector('.w-card.hl'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 50);
        } })
      ]));
    }
    function fallbackCopy(t) {
      var ta = h('textarea', {}); ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      ta.remove();
    }
    function renderHist() {
      var d = w365Load();
      histBox.textContent = '';
      histBox.appendChild(h('div', { class: 'w-hist-head' }, [
        h('h3', { text: 'Recent Spins' }),
        h('span', { class: 'w-total', text: 'Total spins: ' + d.total }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Clear History', onclick: function () {
          if (!d.hist.length) { toast('History is already empty'); return; }
          if (!confirm('Clear your recent spins history on this browser?')) return;
          w365Save({ hist: [], total: 0 }); renderHist(); toast('Spin history cleared');
        } })
      ]));
      if (!d.hist.length) { histBox.appendChild(h('p', { class: 'w-muted', text: 'No spins yet. Your last 15 spins will show here.' })); return; }
      var seen = {};
      histBox.appendChild(h('ol', { class: 'w-hist-list' }, d.hist.slice(0, 15).map(function (e) {
        var slot = W365_SLOTS[e.slot - 1], p = w365Pair(slot);
        var rep = seen[e.slot]; seen[e.slot] = true;
        return h('li', {}, [
          w365Swatch(p, 'sm'),
          h('span', { class: 'w-h-slot', text: '#' + e.slot }),
          h('span', { class: 'w-h-name', text: p.name }),
          h('span', { class: 'w-h-vibe', text: w365Vibe(slot).t }),
          rep ? h('span', { class: 'w-h-rep', text: 'repeat' }) : null,
          h('span', { class: 'w-h-time', text: w365Time(e.ts) })
        ]);
      })));
    }
    function finish(k) {
      w365.spinning = false;
      w365.current = k;
      var d = w365Load();
      d.hist.unshift({ slot: k + 1, ts: Date.now() });
      d.hist = d.hist.slice(0, 60);
      d.total = (d.total || 0) + 1;
      w365Save(d);
      spinBtn.disabled = false; instantBtn.disabled = false; spinBtn.textContent = 'Spin the Wheel';
      w365Draw(canvas); renderResult(); renderHist();
    }
    function spin(instant) {
      if (w365.spinning) return;
      var k = w365Rand();
      if (instant || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        w365.rot = w365TargetRot(k, w365.rot) % (Math.PI * 2);
        finish(k); return;
      }
      w365.spinning = true;
      spinBtn.disabled = true; instantBtn.disabled = true; spinBtn.textContent = 'Spinning…';
      resultBox.textContent = '';
      resultBox.appendChild(h('div', { class: 'w-empty' }, [h('b', { text: 'Spinning…' }), 'Landing on one of 365 slots.']));
      var from = w365.rot % (Math.PI * 2); w365.rot = from;
      var to = w365TargetRot(k, from);
      var t0 = performance.now(), dur = 4500;
      function frame(now) {
        var t = Math.min(1, (now - t0) / dur);
        var e = 1 - Math.pow(1 - t, 3);
        w365.rot = from + (to - from) * e;
        w365Draw(canvas);
        if (t < 1) w365.anim = requestAnimationFrame(frame);
        else { w365.rot = to % (Math.PI * 2); finish(k); }
      }
      w365.anim = requestAnimationFrame(frame);
    }
    spinBtn.addEventListener('click', function () { spin(false); });
    instantBtn.addEventListener('click', function () { spin(true); });

    var legend = h('div', { class: 'w-legend' }, W365_FAMS.filter(function (f) { return f.name !== 'Gray, tan & multicolor'; }).map(function (f) {
      return h('span', {}, [h('i', { style: 'background:' + f.hex }), f.name]);
    }).concat([h('span', {}, [h('i', { style: 'background:#9CA3AF' }), 'Gray, tan & multicolor'])]));

    var wheelCol = h('div', { class: 'w-wheel-col' }, [
      h('div', { class: 'w-wheel-wrap' }, [canvas]),
      h('div', { class: 'w-controls' }, [spinBtn, instantBtn]),
      h('div', { class: 'w-odds-badge', text: '365 slots · every spin has an exact 1 in 365 chance (0.274%) of matching any given result' }),
      legend
    ]);

    var main = h('main', { class: 'v-main w-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [h('h2', { text: '365 Wheel' }), h('div', { class: 'v-sub', text: 'Spin the Wheel · 144 pairs × 15 shoot vibes = 365 unique picks · private' })])
      ]),
      h('section', { class: 'w-stage' }, [wheelCol, h('div', { class: 'w-side' }, [resultBox, histBox])]),
      w365Breakdown(),
      w365Wall()
    ]);
    root.appendChild(main);
    renderResult(); renderHist();
    requestAnimationFrame(function () { w365Draw(canvas); });
    if (!w365.resizeBound) {
      w365.resizeBound = true;
      window.addEventListener('resize', function () { var c = document.querySelector('.w-canvas'); if (c && state.vaultTab === 'wheel') w365Draw(c); });
    }
  }

  function w365Bars(title, rows, max) {
    return h('div', { class: 'w-bars' }, [h('div', { class: 'w-lbl', text: title })].concat(rows.map(function (r) {
      return h('div', { class: 'w-bar-row' }, [
        h('i', { class: 'w-bar-sw', style: 'background:' + r.hex }),
        h('span', { class: 'w-bar-name', text: r.name }),
        h('span', { class: 'w-bar-track' }, [h('i', { style: 'width:' + Math.max(4, Math.round(100 * r.n / max)) + '%;background:' + r.hex })]),
        h('b', { text: String(r.n) })
      ]);
    })));
  }
  function w365Breakdown() {
    var famCount = {}, catCount = {}, cutCount = {};
    W365_PAIRS.forEach(function (p) { famCount[p.fam] = (famCount[p.fam] || 0) + 1; catCount[p.cat] = (catCount[p.cat] || 0) + 1; cutCount[p.cut] = (cutCount[p.cut] || 0) + 1; });
    var famRows = Object.keys(famCount).map(function (f) { return { name: f, n: famCount[f], hex: W365_FAMHEX[f] }; }).sort(function (a, b) { return b.n - a.n; });
    var CHEX = ['#E9B949', '#F28DB2', '#52B788', '#3A86FF', '#FB8500', '#C77DFF', '#2A9D8F', '#E63946', '#8D99AE', '#FFD166', '#F4A261', '#4CC9F0', '#80ED99'];
    var catRows = Object.keys(catCount).map(function (c) { return { name: c, n: catCount[c] }; }).sort(function (a, b) { return b.n - a.n; }).map(function (r, i) { r.hex = CHEX[i % CHEX.length]; return r; });
    var prints = W365_PAIRS.filter(function (p) { return p.cat !== 'solid' && p.cat !== 'lace/sheer'; }).length;
    function fig(src, alt, cap) {
      return h('figure', { class: 'w-fig' }, [
        h('button', { type: 'button', class: 'w-fig-btn', 'aria-label': 'View ' + cap + ' full size', onclick: function () { w365Lightbox(src, alt); } }, [h('img', { src: src, alt: alt, loading: 'lazy' })]),
        h('figcaption', { text: cap + ' · tap to view full size' })
      ]);
    }
    return h('section', { class: 'w-section' }, [
      h('h3', { class: 'w-h3', text: 'Collection Breakdown' }),
      h('p', { class: 'w-muted', text: 'Your original charts, plus the live counts for all 144 pairs on the swatch wall.' }),
      h('div', { class: 'w-figs' }, [
        fig('assets/thong-color-print-chart.jpg', "Kai's Thong Collection color and print chart, 51 pairs found in records", 'Color & Print Chart (51 pairs found in records)'),
        fig('assets/thong-144-swatch-wall.jpg', 'Every pair (144) swatch wall grouped by color family', 'Every Pair (144) Swatch Wall')
      ]),
      h('div', { class: 'w-break' }, [
        w365Bars('Color family (pairs) · all 144', famRows, famRows[0].n),
        h('div', {}, [
          w365Bars('Pattern / print (pairs) · all 144', catRows, catRows[0].n),
          h('div', { class: 'w-sumline', text: 'Prints ' + prints + '  |  Solids ' + (catCount.solid || 0) + '  |  Lace / mesh ' + (catCount['lace/sheer'] || 0) })
        ])
      ]),
      h('div', { class: 'w-cutbox' }, [
        h('div', { class: 'w-cut-t', text: 'Preferred Cut: Thong' }),
        h('div', { text: ['thong', 'g-string', 'side-tie g-string', 'cheeky brief', 'low-rise bikini brief'].map(function (c) { return c + ' ' + (cutCount[c] || 0); }).join('  |  ') }),
        h('div', { class: 'w-muted', text: 'Thong = ' + (100 * (cutCount.thong || 0) / 144).toFixed(1) + '% of the 144 pairs (' + (cutCount.thong || 0) + '/144).' })
      ])
    ]);
  }
  function w365Lightbox(src, alt) {
    var ov = h('div', { class: 'w-lightbox', role: 'dialog', 'aria-modal': 'true', onclick: function () { ov.remove(); } }, [
      h('img', { src: src, alt: alt }),
      h('button', { type: 'button', class: 'w-lb-close', text: '✕ Close' })
    ]);
    document.body.appendChild(ov);
  }
  function w365Wall() {
    var filters = [
      { id: 'all', label: 'All 144' }, { id: 'White & cream', label: 'White' }, { id: 'Pink, peach & coral', label: 'Pink' },
      { id: 'Black', label: 'Black' }, { id: 'Blue & periwinkle', label: 'Blue' }, { id: 'Green, mint & teal', label: 'Green' },
      { id: 'Red', label: 'Red' }, { id: 'neutral', label: 'Yellow/Neutral' }, { id: 'Purple', label: 'Purple' }
    ];
    var chips = h('div', { class: 'w-chips' });
    var search = h('input', { class: 'v-search w-search', type: 'search', placeholder: 'Search pair, print, color or cut…', value: w365.q, 'aria-label': 'Search pairs' });
    var count = h('div', { class: 'v-count' });
    var grid = h('div', { class: 'w-wall' });
    function match(p) {
      if (w365.filter === 'neutral') { if (p.fam !== 'Yellow' && p.fam !== 'Gray, tan & multicolor') return false; }
      else if (w365.filter !== 'all' && p.fam !== w365.filter) return false;
      if (!w365.q) return true;
      var hay = (p.name + ' ' + p.cut + ' ' + p.fam + ' ' + p.pattern + ' ' + p.cat).toLowerCase();
      return w365.q.split(/\s+/).every(function (t) { return hay.indexOf(t) >= 0; });
    }
    function drawChips() {
      chips.textContent = '';
      filters.forEach(function (f) {
        chips.appendChild(h('button', { type: 'button', class: 'v-chip' + (w365.filter === f.id ? ' on' : ''), text: f.label, onclick: function () { w365.filter = f.id; drawChips(); drawGrid(); } }));
      });
    }
    function drawGrid() {
      grid.textContent = '';
      var shown = [];
      W365_PAIRS.forEach(function (p, i) { if (match(p)) shown.push(i); });
      count.textContent = shown.length + ' of 144 pairs';
      shown.forEach(function (i) {
        var p = W365_PAIRS[i];
        var detail = h('div', { class: 'w-card-detail', hidden: w365.highlight !== i });
        if (w365.highlight === i) fillDetail(detail, i);
        var card = h('button', { type: 'button', class: 'w-card' + (w365.highlight === i ? ' hl' : ''), 'aria-expanded': w365.highlight === i ? 'true' : 'false', onclick: function () {
          w365.highlight = w365.highlight === i ? null : i;
          drawGrid();
        } }, [
          h('span', { class: 'w-card-sw' }, [w365Swatch(p, 'card'), p.cut !== 'thong' ? h('span', { class: 'w-star', text: '*' }) : null, h('span', { class: 'w-rec', text: String(p.rec) })]),
          h('span', { class: 'w-card-name' + (p.gray ? ' picks' : ''), text: p.name }),
          p.cut !== 'thong' ? h('span', { class: 'w-card-cut', text: p.cut }) : null
        ]);
        grid.appendChild(h('div', { class: 'w-card-wrap' + (w365.highlight === i ? ' open' : '') }, [card, detail]));
      });
    }
    function fillDetail(box, i) {
      var p = W365_PAIRS[i];
      box.hidden = false;
      box.appendChild(h('div', { class: 'w-lbl', text: 'Wheel slots for this pair' }));
      box.appendChild(h('ul', { class: 'w-slotlist' }, w365SlotsForPair(i).map(function (n) {
        var s = W365_SLOTS[n - 1];
        return h('li', {}, [h('b', { text: '#' + n }), ' ' + w365Vibe(s).t]);
      })));
      box.appendChild(h('div', { class: 'w-muted', text: p.fam + ' · ' + p.pattern }));
    }
    search.addEventListener('input', function () { w365.q = search.value.trim().toLowerCase(); drawGrid(); });
    drawChips(); drawGrid();
    return h('section', { class: 'w-section' }, [
      h('h3', { class: 'w-h3', text: 'Every Pair (144) · Swatch Wall' }),
      h('p', { class: 'w-muted', text: 'Grouped by color family, in the same order as your swatch wall. Star and gold label = non-thong cut. Badge = records. Tap a pair to see its wheel slots.' }),
      chips, search, count, grid
    ]);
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
