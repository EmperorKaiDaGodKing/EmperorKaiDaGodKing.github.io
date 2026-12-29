/* Catalog & Archive: hidden, browser-local private catalog.
   Everything is stored in this browser's IndexedDB. Nothing is uploaded anywhere. */
(function () {
  'use strict';

  var DB_NAME = 'kaidagod_vault_v1';
  var DB_VERSION = 2;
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
    posts: [],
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
    if (!n || n <= 0) return '0 B';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return (n / Math.pow(1024, i)).toFixed(i >= 3 ? 2 : (i ? 1 : 0)) + ' ' + u[i];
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
        if (!db.objectStoreNames.contains('posts')) db.createObjectStore('posts', { keyPath: 'id' });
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
        t.oncomplete = function () {
          if (mode === 'readwrite' && !rsApplyingRemote && rsTouchesSyncStore(stores)) {
            rsSchedulePush('idb');
          }
          resolve(result && result.value !== undefined ? result.value : result);
        };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error); };
      });
    });
  }
  function reqP(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function getAll(store) { return openDB().then(function (db) { return reqP(db.transaction(store).objectStore(store).getAll()); }); }
  function put(store, val) { return tx(store, 'readwrite', function (t) { t.objectStore(store).put(val); }); }
  function del(store, key) {
    if (!rsApplyingRemote) rsRecordDelete(store, key);
    return tx(store, 'readwrite', function (t) { t.objectStore(store).delete(key); });
  }
  function getMeta(key) { return openDB().then(function (db) { return reqP(db.transaction('meta').objectStore('meta').get(key)); }); }

  function loadAll() {
    return Promise.all([getAll('albums'), getAll('items'), getMeta('seeded'), getAll('posts')]).then(function (r) {
      var albums = r[0], seeded = r[2], posts = r[3] || [];
      if (!seeded) {
        var now = Date.now();
        var starters = STARTER_ALBUMS.map(function (name, i) { return { id: uid(), name: name, order: i, created: now + i }; });
        return tx(['albums', 'meta'], 'readwrite', function (t) {
          starters.forEach(function (a) { t.objectStore('albums').put(a); });
          t.objectStore('meta').put({ key: 'seeded', value: true });
        }).then(function () { state.albums = albums.concat(starters); state.items = r[1]; state.posts = posts; });
      }
      state.albums = albums; state.items = r[1]; state.posts = posts;
    }).then(function () {
      state.albums.sort(function (a, b) { return (a.order - b.order) || (a.created - b.created); });
      state.items.sort(function (a, b) { return b.created - a.created; });
      state.posts.sort(function (a, b) { return (b.updated || b.created || 0) - (a.updated || a.created || 0); });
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
    if (rpPendingRelayConnect) {
      rpPendingRelayConnect = false;
      rpStartRelayConnect();
    }
    loadAll().then(function () {
      renderVault();
      rsStartLoop();
    }).catch(function (e) {
      state.root.textContent = '';
      state.root.appendChild(h('div', { class: 'v-main' }, [h('p', { text: 'Could not open local storage in this browser: ' + (e && e.message || e) })]));
    });
  }
  function lock() {
    rsStopLoop();
    rpPendingRelayConnect = false;
    state.unlocked = false;
    closeOverlays();
    document.body.classList.remove('vault-open');
    if (state.root) { state.root.remove(); state.root = null; }
    state.urls.forEach(function (u) { URL.revokeObjectURL(u); });
    state.urls.clear();
    rpClearTempUrls();
    gpCleanup();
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
    return h('picture', { class: 'v-pin-logo', 'aria-hidden': 'true' }, [
      h('source', { srcset: 'assets/kai-icon-512.png', media: '(prefers-reduced-motion: reduce)' }),
      h('source', { srcset: 'assets/kai-logo-animated.webp', type: 'image/webp' }),
      h('img', { src: 'assets/kai-logo-animated.gif', alt: '', width: '72', height: '72' })
    ]);
  }

  /* ---------- overlays ---------- */
  var overlays = [];
  function openSheet(title, bodyNodes, opts) {
    opts = opts || {};
    var ov = h('div', { class: 'v-overlay' });
    var sheet = h('div', { class: 'v-sheet' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    var close = function () {
      ov.remove();
      overlays = overlays.filter(function (o) { return o !== ov; });
      if (opts.onClose) opts.onClose();
      if (!overlays.length) rsFlushPendingRender();
    };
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
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && overlays.length) {
      overlays[overlays.length - 1].remove();
      overlays.pop();
      if (!overlays.length) rsFlushPendingRender();
    }
  });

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
    var driveNote = h('div', { class: 'v-progress' });
    var prev = h('div', { class: 'v-preview' });
    if (item.kind === 'video' && item.blob) {
      prev.appendChild(h('video', { src: urlFor(item, 'full'), controls: true, playsinline: true, preload: 'metadata', poster: item.thumb ? urlFor(item, 'thumb') : null }));
    } else if (item.blob || item.thumb) {
      prev.appendChild(h('img', { src: urlFor(item, item.blob ? 'full' : 'thumb'), alt: '' }));
    } else if (item.driveFileId) {
      prev.appendChild(h('div', { class: 'v-linkref' }, ['☁ Stored on Google Drive (' + (item.driveAccount || 'Drive') + ')']));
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

    var streamDriveBtn = (item.driveFileId && !item.blob) ? h('button', { class: 'v-btn small', type: 'button', text: item.kind === 'video' ? '▶ Stream from Drive' : '☁ Load Full Photo', onclick: function () {
      var sl = gdFindSlotByEmail(item.driveAccount);
      if (!sl) { toast('Connect Google Drive in the Drive Cloud tab to stream this file.'); return; }
      streamDriveBtn.disabled = true; driveNote.textContent = 'Streaming from Google Drive…';
      gdDownloadBlob(sl, item.driveFileId, item.mime).then(function (b) {
        var u = rpTempUrl(b);
        prev.textContent = '';
        if (item.kind === 'video') prev.appendChild(h('video', { src: u, controls: true, playsinline: true, autoplay: true }));
        else prev.appendChild(h('img', { src: u, alt: '' }));
        driveNote.textContent = 'Loaded full media from ' + (item.driveAccount || 'Google Drive') + ' (' + fmtBytes(b.size) + ').';
      }).catch(function (e) { streamDriveBtn.disabled = false; driveNote.textContent = 'Stream error: ' + (e && e.message || e); });
    } }) : null;

    var dlDriveBtn = (item.driveFileId && !item.blob) ? h('button', { class: 'v-btn small', type: 'button', text: 'Download from Drive', onclick: function () {
      var sl = gdFindSlotByEmail(item.driveAccount);
      if (!sl) { toast('Connect Google Drive in the Drive Cloud tab first.'); return; }
      driveNote.textContent = 'Downloading from Google Drive…';
      gdDownloadBlob(sl, item.driveFileId, item.mime).then(function (b) {
        downloadBlob(b, item.fileName || item.driveName || (item.title || 'item'));
        driveNote.textContent = 'Downloaded from Google Drive.';
      }).catch(function (e) { driveNote.textContent = 'Download failed: ' + (e && e.message || e); });
    } }) : null;

    var offloadBtn = (item.blob && !item.driveFileId) ? h('button', { class: 'v-btn small', type: 'button', text: '☁ Offload to Drive', onclick: function () {
      var sl = gdPickSlot();
      if (!sl) { toast('Connect Google Drive in the Drive Cloud tab first.'); return; }
      offloadBtn.disabled = true;
      driveNote.textContent = 'Checking Drive for duplicates…';
      gdOffloadCatalogItem(item, sl, function (l, t) {
        driveNote.textContent = 'Uploading to 10 TB Drive (' + (t ? Math.round(100 * l / t) : 100) + '%)…';
      }).then(function (updated) {
        return loadAll().then(function () { return updated; });
      }).then(function (updated) {
        if (updated && updated._driveDuplicate) {
          toast('Already in Google Drive (' + (updated.driveAccount || 'Drive') + ') — linked existing file · local space freed');
        } else {
          toast('Offloaded to Google Drive · local space freed');
        }
        ref.close();
        renderVault();
      }).catch(function (e) { offloadBtn.disabled = false; var msg = 'Offload failed: ' + (e && e.message || e); driveNote.textContent = msg; toast(msg); });
    } }) : null;

    nodes.push(h('div', { class: 'v-detail-actions' }, [
      h('button', { class: 'v-btn primary small', type: 'button', text: 'Send to Remote Post', onclick: function () { ref.close(); rpStartFromCatalog(Object.assign({}, item, model, { blob: item.blob, thumb: item.thumb })); } }),
      streamDriveBtn,
      dlDriveBtn,
      offloadBtn,
      item.driveWebViewLink ? h('a', { class: 'v-btn small rp-alink', href: item.driveWebViewLink, target: '_blank', rel: 'noopener noreferrer', text: 'Open in Drive ↗' }) : null,
      h('button', { class: 'v-btn small', type: 'button', text: 'Copy Caption', onclick: function () { copyText(model.caption, 'Caption'); } }),
      h('button', { class: 'v-btn small', type: 'button', text: 'Copy Tags', onclick: function () { copyText(model.tags, 'Tags'); } }),
      item.blob ? h('button', { class: 'v-btn small', type: 'button', text: 'Save File', onclick: function () { downloadBlob(item.blob, item.fileName || (item.title || 'item')); } }) : null
    ]));
    nodes.push(driveNote);
    nodes.push(field('Quick Status', statusWrap));
    nodes = nodes.concat(metaFields(model));
    nodes.push(h('div', { class: 'v-note', text: (item.kind === 'link' ? 'Link-only item' : (item.kind === 'video' ? 'Video' : 'Photo') + (item.size ? ' · ' + fmtBytes(item.size) : '')) + (item.driveFileId ? (' · ☁ Drive (' + (item.driveAccount || 'Cloud') + ')') : ' · Local Browser') + ' · Added ' + new Date(item.created).toLocaleString() }));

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
          rsRecordDelete('albums', a.id);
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
    nodes.push(h('div', { class: 'v-label', text: 'Automatic Relay Sync (Cross-Device)' }));
    var rsCfg = rsGetConfig();
    var rsMeta = rsLoadMeta();
    var rsNote = h('p', { class: 'v-note', text: rsSummaryText(rsCfg, rsMeta) });
    nodes.push(rsNote);
    nodes.push(h('div', { class: 'v-detail-actions' }, rsCfg ? [
      h('button', { class: 'v-btn primary small', type: 'button', text: 'Sync Now', onclick: function () {
        rsNote.textContent = 'Syncing with relay…';
        rsSyncNow(true).then(function () { rsNote.textContent = rsSummaryText(rsGetConfig(), rsLoadMeta()); });
      } }),
      h('button', { class: 'v-btn small', type: 'button', text: 'Relay Settings', onclick: function () { ref.close(); rpOpenConnections(); } })
    ] : [
      h('button', { class: 'v-btn primary small', type: 'button', text: 'Connect Relay', onclick: function () { ref.close(); rpStartRelayConnect(); } }),
      h('button', { class: 'v-btn small', type: 'button', text: 'Relay Settings', onclick: function () { ref.close(); rpOpenConnections(); } })
    ]));

    nodes.push(h('div', { class: 'v-sep' }));
    nodes.push(h('div', { class: 'v-label', text: 'Google Drive 10 TB Cloud Storage & Sync' }));
    var gdLive = gdConnectedSlots().length;
    nodes.push(h('p', { class: 'v-note', text: gdLive ? (gdLive + ' of 2 Google Drive 5 TB accounts connected. Use Drive Cloud to sync across devices, offload local media, or import from 01_Media_Vault.') : 'Pool both 5 TB Google Drive accounts (kaidagodemperor@gmail.com + kaidagodstudio26@gmail.com) to bypass browser storage limits and sync across devices.' }));
    nodes.push(h('div', { class: 'v-detail-actions' }, [
      h('button', { class: 'v-btn primary small', type: 'button', text: 'Open Drive Cloud (10 TB)', onclick: function () { ref.close(); state.vaultTab = 'drive'; renderVault(); } })
    ]));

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
      h('span', { class: 'v-face ' + (it.face === 'visible' ? 'visible' : 'safe'), text: it.face === 'visible' ? 'Face Visible' : 'Faceless' }),
      it.driveFileId ? h('span', { class: 'v-drive-badge', text: it.blob ? '☁ Drive + Local' : '☁ Drive' }) : null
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
    if (state.vaultTab === 'post') { renderPostTab(root); root.scrollTop = scrollY; return; }
    if (state.vaultTab === 'ideas') { renderIdeasTab(root); root.scrollTop = scrollY; return; }
    if (state.vaultTab === 'drive') { renderDriveTab(root); root.scrollTop = scrollY; return; }
    if (state.vaultTab === 'photos') { renderPhotosTab(root); root.scrollTop = scrollY; return; }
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
        : [h('b', { text: 'Your catalog is empty' }), 'Tap “+ Add Item” to upload photos or clips, or open Drive Cloud to import straight from your 10 TB Google Drive pool.']);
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
        h('div', {}, [h('h2', { text: 'Catalog & Archive' }), h('div', { class: 'v-sub', text: 'Private · local IndexedDB + 10 TB Google Drive Cloud' })]),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small', text: '☁ Drive Cloud', onclick: function () { state.vaultTab = 'drive'; renderVault(); } }),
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
      return h('button', { type: 'button', role: 'tab', class: active === id ? 'on' : null, 'aria-selected': active === id ? 'true' : 'false', text: label, onclick: function () { if (state.vaultTab !== id) { state.vaultTab = id; try { sessionStorage.setItem('kaidagod_vault_tab', id); } catch (e) {} renderVault(); } } });
    }
    return h('div', { class: 'v-top' }, [
      h('img', { class: 'v-brand-ico', src: 'assets/favicon.png', alt: 'Kai Da Studio', width: '32', height: '32' }),
      h('div', { class: 'v-switch', role: 'tablist' }, [
        h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', text: 'Public Hub', onclick: lock }),
        tab('catalog', 'Catalog & Archive'),
        tab('status', 'Status & Insights'),
        tab('wheel', '365 Wheel'),
        tab('post', 'Remote Post'),
        tab('ideas', 'Post Ideas'),
        tab('drive', 'Drive Cloud'),
        tab('photos', 'Photos')
      ]),
      h('div', { class: 'v-top-right' }, [
        rsMakeTopPill(),
        h('button', { type: 'button', class: 'v-reloadbtn', onclick: triggerPageReload, title: 'Reload page', 'aria-label': 'Reload page', text: '↻' }),
        h('button', { type: 'button', class: 'v-lockbtn', onclick: lock, text: 'Hide / Lock' })
      ])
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
  var ST_SYNC_DATE = '2026-12-27';
  var ST_SYNC_VERSION = 7;
  var ST_STATUSES = ['Active', 'Drafts Ready', 'Needs Action', 'Flagged', 'Pending Verification', 'Paused'];
  var ST_OVERALL = ['Shooting', 'Editing', 'Staging Drafts', 'Posting', 'Monetizing', 'Break'];
  var ST_FILTERS = ['All', 'Active', 'Drafts Ready', 'Needs Action', 'Flagged', 'Paused'];
  var ST_DEFAULTS = [
    { id: 'redgifs', platform: 'RedGifs', handle: 'kaithagodking', category: 'Featured', url: 'https://www.redgifs.com/users/kaithagodking', status: 'Needs Action', note: 'Certification click needed to upload the 6 Batch 1 teasers', followers: '415', views: '1011044', synced: 'Synced Dec 27, 2026: 415 followers, 1,011,044 views from public profile' },
    { id: 'x', platform: 'X', handle: '@KaiDaGodEmperor', category: 'Featured', url: 'https://x.com/KaiDaGodEmperor', followers: '77', synced: 'Synced Dec 25, 2026: 77 followers from X' },
    { id: 'allmylinks', platform: 'AllMyLinks', handle: 'blkmalethonger8', category: 'Featured', url: 'https://allmylinks.com/blkmalethonger8' },
    { id: 'gravatar', platform: 'Gravatar', handle: 'kaidagodsemperor', category: 'Featured', url: 'https://gravatar.com/kaidagodsemperor' },
    { id: 'xhamster', platform: 'xHamster', handle: 'EmperorKaiDaGodKing', category: 'Video & Clips', url: 'https://xhamster.com/users/emperorkaidagodking', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '371', views: '5885', synced: 'Synced Dec 27, 2026: 371 subscribers, 5,885 profile views from public profile' },
    { id: 'pornhub', platform: 'Pornhub', handle: 'Kai Da Thonger (kai-da-thonger)', category: 'Video & Clips', url: 'https://www.pornhub.com/model/kai-da-thonger', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '76', views: '9945', synced: 'Synced Dec 27, 2026: 76 subscribers, 9,945 video views (6,588 profile views) from public profile' },
    { id: 'xvideos', platform: 'xVideos', handle: 'Kaikingthonger (channel sekai_ichi)', category: 'Video & Clips', url: 'https://www.xvideos.com/channels/sekai_ichi', status: 'Active', note: 'Goal: 5+ min monetizable clips, avoid flags', followers: '33', views: '28955', synced: 'Synced Dec 27, 2026: 33 subscribers, 28,955 video views (13,370 profile hits) from public profile' },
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
    if (!rsApplyingRemote && touch !== false) rsSchedulePush('status');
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
      h('p', { class: 'v-note', text: 'Private · auto-syncs across your devices via Relay when connected. Export JSON anytime for a backup.' }),
      h('button', { type: 'button', class: 'v-btn small danger', text: 'Reset defaults', onclick: function () {
        if (!confirm('Reset the Status & Insights tracker to its defaults? Your edits, numbers, and added profiles on this tab will be replaced.')) return;
        stSave(stFresh(), true);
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
  function w365Save(d) {
    try { localStorage.setItem(W365_KEY, JSON.stringify(d)); } catch (e) {}
    if (!rsApplyingRemote) rsSchedulePush('wheel');
  }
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
          w365.highlight = slot.p;
          w365.filter = 'all';
          w365.q = '';
          wall.refresh();
          scrollToHighlightedSwatch();
        } })
      ]));
    }
    function scrollToHighlightedSwatch() {
      var el = wall.el.querySelector('.w-card-wrap.open') || wall.el.querySelector('.w-card.hl');
      if (!el) return;
      var topBar = root.querySelector('.v-top');
      var topOffset = topBar ? topBar.offsetHeight + 12 : 72;
      var rootRect = root.getBoundingClientRect();
      var elRect = el.getBoundingClientRect();
      var centeredTop = root.scrollTop + (elRect.top - rootRect.top) - Math.max(topOffset, (root.clientHeight - elRect.height) / 2);
      var maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
      var dest = Math.max(0, Math.min(maxTop, Math.round(centeredTop)));
      var startTop = root.scrollTop;
      var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (!reduceMotion && typeof root.scrollTo === 'function') {
        try { root.scrollTo({ top: dest, behavior: 'smooth' }); }
        catch (e) { root.scrollTop = dest; }
        setTimeout(function () {
          if (state.root !== root || state.vaultTab !== 'wheel') return;
          if (Math.abs(root.scrollTop - startTop) < 4 && Math.abs(dest - startTop) > 16) {
            root.scrollTop = dest;
          }
        }, 220);
      } else {
        root.scrollTop = dest;
      }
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

    var wall = w365Wall();
    var main = h('main', { class: 'v-main w-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [h('h2', { text: '365 Wheel' }), h('div', { class: 'v-sub', text: 'Spin the Wheel · 144 pairs × 15 shoot vibes = 365 unique picks · private' })])
      ]),
      h('section', { class: 'w-stage' }, [wheelCol, h('div', { class: 'w-side' }, [resultBox, histBox])]),
      w365Breakdown(),
      wall.el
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
    function refresh() {
      search.value = w365.q;
      drawChips();
      drawGrid();
    }
    search.addEventListener('input', function () { w365.q = search.value.trim().toLowerCase(); drawGrid(); });
    refresh();
    var section = h('section', { class: 'w-section' }, [
      h('h3', { class: 'w-h3', text: 'Every Pair (144) · Swatch Wall' }),
      h('p', { class: 'w-muted', text: 'Grouped by color family, in the same order as your swatch wall. Star and gold label = non-thong cut. Badge = records. Tap a pair to see its wheel slots.' }),
      chips, search, count, grid
    ]);
    return { el: section, refresh: refresh };
  }

  /* ---------- Remote Post tab (private post studio, drafts, launchpad & optional API/webhook relay) ---------- */
  var RP_CFG_KEY = 'kaidagod_vault_remote_cfg_v1';
  var RP_STATUSES = ['Draft', 'Queued', 'Posted'];
  var RP_FEED_META = {
    redgifs:        { uploadUrl: 'https://www.redgifs.com/create',                   mode: 'studio', publicFeed: true,  tagStyle: 'comma', hint: '40–60s warm-up loops & teasers · keep faceless' },
    x:              { uploadUrl: 'https://x.com/compose/post',                       mode: 'intent', publicFeed: true,  tagStyle: 'hash',  maxChars: 280, hint: 'Pre-fills tweet composer · 280 char limit · faceless for public' },
    xhamster:       { uploadUrl: 'https://xhamster.com/my/uploads',                  mode: 'studio', publicFeed: true,  tagStyle: 'comma', hint: 'Creator uploads · goal: 5+ min monetizable clips, avoid flags' },
    pornhub:        { uploadUrl: 'https://www.pornhub.com/upload',                   mode: 'studio', publicFeed: true,  tagStyle: 'comma', hint: 'Model upload studio · goal: 5+ min monetizable clips' },
    xvideos:        { uploadUrl: 'https://www.xvideos.com/account/uploads/new',      mode: 'studio', publicFeed: true,  tagStyle: 'comma', hint: 'Channel sekai_ichi upload · goal: 5+ min clips, avoid flags' },
    faphouse:       { uploadUrl: 'https://studio.faphouse.com/',                     mode: 'studio', publicFeed: false, tagStyle: 'comma', hint: 'FapHouse Studio · stage drafts & premium model clips' },
    fikfap:         { uploadUrl: 'https://fikfap.com/upload',                        mode: 'studio', publicFeed: true,  tagStyle: 'hash',  hint: 'Short vertical clips · fast teaser drop' },
    sheer:          { uploadUrl: 'https://www.sheer.com/kaikingthonger',             mode: 'studio', publicFeed: false, tagStyle: 'hash',  hint: 'Sheer posts & memberships' },
    xhamsterlive:   { uploadUrl: 'https://xhamsterlive.com/EmperorKaiDaGodKing',     mode: 'studio', publicFeed: false, tagStyle: 'hash',  hint: 'Live cam profile feed & announcements' },
    fancentro:      { uploadUrl: 'https://fancentro.com/admin',                      mode: 'studio', publicFeed: false, tagStyle: 'hash',  hint: 'Exclusive videos & private stories' },
    myclub:         { uploadUrl: 'https://my.club/KaiThongerCaliKing',               mode: 'studio', publicFeed: false, tagStyle: 'hash',  hint: 'Locked clips & fit checks' },
    patreon:        { uploadUrl: 'https://www.patreon.com/posts/new',                mode: 'studio', publicFeed: false, tagStyle: 'comma', hint: 'New Patreon post · styling & AI experiments' },
    tiktok:         { uploadUrl: 'https://www.tiktok.com/tiktokstudio/upload',       mode: 'studio', publicFeed: true,  tagStyle: 'hash',  hint: 'Short videos & fit checks · SFW only' },
    snapchat:       { uploadUrl: 'https://my.snapchat.com/',                         mode: 'studio', publicFeed: false, tagStyle: 'hash',  hint: 'Snapchat story / spotlight drop' },
    telegram:       { uploadUrl: 'https://t.me/GodsGiftWorldsCurse',                 mode: 'api',    publicFeed: false, tagStyle: 'hash',  maxChars: 1024, hint: 'Direct Telegram message / channel share' },
    telegramlounge: { uploadUrl: 'https://t.me/ebonymalethonger',                    mode: 'api',    publicFeed: true,  tagStyle: 'hash',  maxChars: 1024, hint: 'My Male Thong Lounge · supports Direct Bot API send' },
    deviantart:     { uploadUrl: 'https://www.deviantart.com/submit/',               mode: 'studio', publicFeed: true,  tagStyle: 'comma', hint: 'Submit deviation / gallery post' },
    fascinum:       { uploadUrl: 'https://www.fascinum.men/member/166/',             mode: 'studio', publicFeed: true,  tagStyle: 'comma', hint: 'Member profile update' },
    thongforum:     { uploadUrl: 'https://shyblkthongluvr.aimoo.com/Category/RedGifs_Uploads-32265-1', mode: 'studio', publicFeed: true, tagStyle: 'comma', hint: 'Forum topic in RedGifs Uploads board' },
    allmylinks:     { uploadUrl: 'https://allmylinks.com/blkmalethonger8',           mode: 'hub',    publicFeed: true,  tagStyle: 'hash',  hint: 'Link directory hub' },
    gravatar:       { uploadUrl: 'https://gravatar.com/kaidagodsemperor',            mode: 'hub',    publicFeed: true,  tagStyle: 'hash',  hint: 'Gravatar profile hub' },
    linkme:         { uploadUrl: 'https://link.me/emperorgodkai',                    mode: 'hub',    publicFeed: true,  tagStyle: 'hash',  hint: 'Second link hub by SeKai Ichi' }
  };
  var RP_PRESETS = [
    { label: 'Video & Clips', ids: ['xhamster', 'pornhub', 'xvideos', 'faphouse', 'fikfap'] },
    { label: 'Quick Teasers', ids: ['redgifs', 'x', 'telegramlounge', 'fikfap'] },
    { label: 'Fan & VIP',     ids: ['sheer', 'fancentro', 'myclub', 'patreon', 'xhamsterlive'] },
    { label: 'Socials',       ids: ['x', 'tiktok', 'snapchat', 'telegramlounge', 'deviantart'] },
    { label: 'All Posting',   ids: ['redgifs', 'x', 'xhamster', 'pornhub', 'xvideos', 'faphouse', 'fikfap', 'sheer', 'xhamsterlive', 'fancentro', 'myclub', 'patreon', 'tiktok', 'snapchat', 'telegram', 'telegramlounge', 'deviantart', 'fascinum', 'thongforum'] }
  ];
  var RP_CAT_ORDER = ['Featured', 'Video & Clips', 'Live & Fan Platforms', 'Socials & Microblogs', 'Directories & Extras', 'Custom'];

  var rpView = { filter: 'All', feedFilter: 'all', q: '', composerOpen: true };
  var rpDraft = null;
  var rpTempUrls = [];

  function rpClearTempUrls() {
    rpTempUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    rpTempUrls = [];
  }
  function rpTempUrl(blob) {
    if (!blob) return null;
    var u = URL.createObjectURL(blob);
    rpTempUrls.push(u);
    return u;
  }
  function rpCfgLoad() {
    try {
      var c = JSON.parse(localStorage.getItem(RP_CFG_KEY) || 'null');
      if (c && typeof c === 'object') return Object.assign({ tgToken: '', tgChat: '@ebonymalethonger', webhookUrl: '', webhookSecret: '', webhookHeader: 'Authorization', webhookIncludeMedia: false, defaultCrossPromo: true }, c);
    } catch (e) {}
    return { tgToken: '', tgChat: '@ebonymalethonger', webhookUrl: '', webhookSecret: '', webhookHeader: 'Authorization', webhookIncludeMedia: false, defaultCrossPromo: true };
  }
  function rpCfgSave(cfg) {
    try { localStorage.setItem(RP_CFG_KEY, JSON.stringify(cfg)); } catch (e) { toast('Could not save connection settings'); }
  }
  function rpAllFeeds() {
    var st = stLoad();
    var out = [], seen = {};
    function makeFeed(p) {
      var m = RP_FEED_META[p.id] || {};
      var url = stSafeUrl(p.url || '');
      return {
        id: p.id,
        platform: p.platform,
        handle: p.handle || '',
        category: p.category || 'Custom',
        profileUrl: url,
        uploadUrl: m.uploadUrl || url,
        mode: m.mode || 'studio',
        publicFeed: m.publicFeed !== undefined ? m.publicFeed : true,
        tagStyle: m.tagStyle || 'hash',
        maxChars: m.maxChars || 0,
        hint: m.hint || (p.note || 'Open feed to upload or post')
      };
    }
    ST_DEFAULTS.forEach(function (d) { seen[d.id] = true; out.push(makeFeed(d)); });
    (st.profiles || []).forEach(function (p) { if (!seen[p.id]) { seen[p.id] = true; out.push(makeFeed(p)); } });
    return out;
  }
  function rpFeedById(id, feeds) {
    var list = feeds || rpAllFeeds();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function rpMapCatalogPlatforms(names) {
    var map = { redgifs: 'redgifs', x: 'x', xhamster: 'xhamster', pornhub: 'pornhub', xvideos: 'xvideos', faphouse: 'faphouse', fikfap: 'fikfap', sheer: 'sheer', xhamsterlive: 'xhamsterlive', fancentro: 'fancentro', 'my.club': 'myclub', myclub: 'myclub', patreon: 'patreon', tiktok: 'tiktok', snapchat: 'snapchat', telegram: 'telegramlounge', deviantart: 'deviantart' };
    var out = [];
    (names || []).forEach(function (n) {
      var k = String(n || '').trim().toLowerCase();
      var id = map[k];
      if (id && out.indexOf(id) < 0) out.push(id);
    });
    return out;
  }
  function rpEmptyDraft() {
    var cfg = rpCfgLoad();
    return {
      id: null,
      title: '',
      caption: '',
      tags: '',
      mediaUrl: '',
      kind: 'none',
      blob: null,
      thumb: null,
      fileName: '',
      mime: '',
      size: 0,
      duration: 0,
      driveFileId: '',
      driveAccount: '',
      driveSlot: '',
      driveWebViewLink: '',
      driveSize: 0,
      face: 'faceless',
      toy: false,
      appendCrossPromo: !!cfg.defaultCrossPromo,
      scheduledFor: '',
      status: 'Draft',
      catalogItemId: null,
      targets: ['xhamster', 'pornhub', 'x'],
      overrides: {},
      feedStatus: {},
      created: null,
      updated: null
    };
  }
  function rpEnsureDraft() {
    if (!rpDraft) rpDraft = rpEmptyDraft();
    return rpDraft;
  }
  function rpClonePostToDraft(post, asNew) {
    var d = rpEmptyDraft();
    Object.keys(d).forEach(function (k) {
      if (post[k] !== undefined) {
        if (k === 'targets') d[k] = (post.targets || []).slice();
        else if (k === 'overrides' || k === 'feedStatus') d[k] = JSON.parse(JSON.stringify(post[k] || {}));
        else d[k] = post[k];
      }
    });
    if (asNew) {
      d.id = null;
      d.status = 'Draft';
      d.feedStatus = {};
      d.created = null;
      d.updated = null;
      if (d.title) d.title = d.title + ' (Copy)';
    }
    return d;
  }
  function rpStartFromCatalog(item) {
    var d = rpEmptyDraft();
    d.title = item.title || '';
    d.caption = item.caption || '';
    d.tags = item.tags || '';
    d.mediaUrl = item.link || item.sourceLink || '';
    d.kind = (item.blob || item.driveFileId) ? (item.kind === 'video' ? 'video' : 'image') : (d.mediaUrl ? 'link' : 'none');
    d.blob = item.blob || null;
    d.thumb = item.thumb || null;
    d.fileName = item.fileName || item.driveName || '';
    d.mime = item.mime || '';
    d.size = item.size || item.driveSize || 0;
    d.duration = item.duration || 0;
    d.driveFileId = item.driveFileId || '';
    d.driveAccount = item.driveAccount || '';
    d.driveSlot = item.driveSlot || '';
    d.driveWebViewLink = item.driveWebViewLink || '';
    d.driveSize = item.driveSize || 0;
    d.face = item.face === 'visible' ? 'visible' : 'faceless';
    d.toy = !!item.toy;
    d.catalogItemId = item.id || null;
    var mapped = rpMapCatalogPlatforms(item.platforms);
    if (mapped.length) d.targets = mapped;
    rpDraft = d;
    rpView.composerOpen = true;
    state.vaultTab = 'post';
    renderVault();
    toast('Loaded "' + (item.title || 'item') + '" into Remote Post');
  }
  function rpFormatTags(raw, style) {
    var parts = String(raw || '').split(/[\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (parts.length === 1 && /\s+#/.test(' ' + parts[0])) {
      parts = parts[0].split(/\s+/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    var clean = [];
    parts.forEach(function (p) {
      var core = p.replace(/^#+/, '').trim();
      if (!core) return;
      if (style === 'hash') {
        var htag = '#' + core.replace(/[^a-zA-Z0-9_]+/g, '');
        if (htag.length > 1 && clean.indexOf(htag) < 0) clean.push(htag);
      } else {
        if (clean.indexOf(core) < 0) clean.push(core);
      }
    });
    return style === 'hash' ? clean.join(' ') : clean.join(', ');
  }
  function rpBuildPacket(post, feed) {
    var ov = (post.overrides && post.overrides[feed.id]) || {};
    var title = (ov.title !== undefined && ov.title !== '') ? ov.title : (post.title || '');
    var caption = (ov.caption !== undefined && ov.caption !== '') ? ov.caption : (post.caption || '');
    var tagsRaw = (ov.tags !== undefined && ov.tags !== '') ? ov.tags : (post.tags || '');
    var tags = rpFormatTags(tagsRaw, feed.tagStyle);
    var promo = (post.appendCrossPromo && caption.indexOf('kaithagodking') < 0 && caption.indexOf('allmylinks.com/blkmalethonger8') < 0) ? CROSS_PROMO : '';
    var link = stSafeUrl(post.mediaUrl || '');
    var pieces = [];
    if (feed.tagStyle === 'hash') {
      if (caption) pieces.push(caption.trim());
      else if (title) pieces.push(title.trim());
      if (link) pieces.push(link);
      if (promo) pieces.push(promo);
      if (tags) pieces.push(tags);
    } else {
      if (caption) pieces.push(caption.trim());
      if (promo) pieces.push(promo);
      if (link) pieces.push(link);
    }
    var body = pieces.join('\n\n').trim();
    var launchUrl = feed.uploadUrl || feed.profileUrl;
    if (feed.id === 'x') {
      launchUrl = 'https://x.com/intent/post?text=' + encodeURIComponent(body || title || '');
    } else if (feed.id === 'telegram' && !rpCfgLoad().tgToken) {
      if (link || body) launchUrl = 'https://t.me/share/url?url=' + encodeURIComponent(link || 'https://kaidagodsemperor.info') + '&text=' + encodeURIComponent(body || title || '');
    }
    return {
      title: title.trim(),
      caption: caption.trim(),
      tags: tags,
      body: body,
      full: [title ? 'Title: ' + title.trim() : '', body, (feed.tagStyle === 'comma' && tags) ? 'Tags: ' + tags : ''].filter(Boolean).join('\n\n'),
      launchUrl: launchUrl,
      charCount: body.length,
      overLimit: feed.maxChars > 0 && body.length > feed.maxChars
    };
  }
  function rpFmtDuration(sec) {
    if (!sec || !isFinite(sec)) return '';
    var s = Math.round(sec), m = Math.floor(s / 60), r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function rpTodayISO() {
    var d = new Date(), p = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function rpFmtDateTime(v) {
    if (!v) return '';
    try {
      var d = typeof v === 'number' ? new Date(v) : new Date(v);
      if (isNaN(d.getTime())) return String(v);
      return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch (e) { return String(v); }
  }
  function rpSyncStatusTracker(feedId) {
    try {
      var data = stLoad();
      var today = rpTodayISO();
      var hit = false;
      data.profiles.forEach(function (p) {
        if (p.id === feedId) { p.lastPosted = today; hit = true; }
      });
      if (hit) stSave(data);
    } catch (e) {}
  }
  function rpSyncCatalogPosted(catalogItemId) {
    if (!catalogItemId) return Promise.resolve();
    var it = state.items.filter(function (x) { return x.id === catalogItemId; })[0];
    if (!it || it.status === 'Posted') return Promise.resolve();
    return put('items', Object.assign({}, it, { status: 'Posted', updated: Date.now() }));
  }
  function rpSaveDraft(desiredStatus, openAfter) {
    var d = rpEnsureDraft();
    if (!d.title.trim() && !d.caption.trim() && !d.blob && !d.driveFileId && !d.mediaUrl.trim()) {
      toast('Add a title, caption, link, or media file first.');
      return Promise.resolve(null);
    }
    var now = Date.now();
    var isNew = !d.id;
    var post = {
      id: d.id || ('post-' + uid()),
      title: d.title.trim() || (d.fileName ? d.fileName.replace(/\.[^.]+$/, '') : 'Untitled Post'),
      caption: d.caption.trim(),
      tags: d.tags.trim(),
      mediaUrl: stSafeUrl(d.mediaUrl || ''),
      kind: (d.blob || d.driveFileId) ? (d.kind === 'video' ? 'video' : 'image') : (d.mediaUrl.trim() ? 'link' : 'none'),
      blob: d.blob || null,
      thumb: d.thumb || null,
      fileName: d.fileName || '',
      mime: d.mime || '',
      size: d.size || d.driveSize || 0,
      duration: d.duration || 0,
      driveFileId: d.driveFileId || '',
      driveAccount: d.driveAccount || '',
      driveSlot: d.driveSlot || '',
      driveWebViewLink: d.driveWebViewLink || '',
      driveSize: d.driveSize || 0,
      face: d.face === 'visible' ? 'visible' : 'faceless',
      toy: !!d.toy,
      appendCrossPromo: !!d.appendCrossPromo,
      scheduledFor: d.scheduledFor || '',
      status: desiredStatus || d.status || 'Draft',
      catalogItemId: d.catalogItemId || null,
      targets: (d.targets || []).slice(),
      overrides: JSON.parse(JSON.stringify(d.overrides || {})),
      feedStatus: JSON.parse(JSON.stringify(d.feedStatus || {})),
      created: d.created || now,
      updated: now
    };
    return put('posts', post).then(function () {
      dropUrls(post.id);
      if (isNew && !openAfter) {
        rpDraft = rpEmptyDraft();
      } else {
        rpDraft = rpClonePostToDraft(post, false);
      }
      return loadAll();
    }).then(function () {
      renderVault();
      toast(post.status === 'Draft' ? 'Draft saved' : post.status === 'Queued' ? 'Saved to Queue' : 'Post saved');
      if (openAfter) rpOpenLaunchpad(post.id);
      return post;
    }).catch(function (e) {
      toast('Could not save post: ' + (e && e.message || e));
      return null;
    });
  }
  function rpSetFeedState(postId, feedId, nextState, remoteNote) {
    var post = state.posts.filter(function (x) { return x.id === postId; })[0];
    if (!post) return Promise.resolve(null);
    var fs = Object.assign({}, post.feedStatus || {});
    fs[feedId] = { state: nextState, at: Date.now(), remoteNote: remoteNote || '' };
    var targets = post.targets || [];
    var allPosted = targets.length > 0 && targets.every(function (id) { return fs[id] && fs[id].state === 'posted'; });
    var updated = Object.assign({}, post, {
      feedStatus: fs,
      status: allPosted ? 'Posted' : (post.status === 'Posted' && !allPosted ? 'Queued' : post.status),
      updated: Date.now()
    });
    return put('posts', updated).then(function () {
      if (nextState === 'posted') rpSyncStatusTracker(feedId);
      return allPosted ? rpSyncCatalogPosted(updated.catalogItemId) : Promise.resolve();
    }).then(loadAll).then(function () {
      if (rpDraft && rpDraft.id === updated.id) rpDraft = rpClonePostToDraft(updated, false);
      renderVault();
      return updated;
    });
  }

  /* ---------- Remote API / Webhook dispatch ---------- */
  function rpSendTelegram(post, feed, cfg, btn) {
    if (!cfg.tgToken || !cfg.tgChat) { toast('Add your Telegram Bot Token & Chat ID in Remote Connections first.'); rpOpenConnections(); return Promise.resolve(); }
    var pkt = rpBuildPacket(post, feed);
    var base = 'https://api.telegram.org/bot' + encodeURIComponent(cfg.tgToken.trim());
    if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }
    var blobP = post.blob ? Promise.resolve(post.blob) : (post.driveFileId ? (function () {
      var sl = gdFindSlotByEmail(post.driveAccount);
      if (!sl) return Promise.reject(new Error('Connect Google Drive in Drive Cloud to send Drive-backed media.'));
      if (btn) btn.textContent = 'Pulling from Drive…';
      return gdDownloadBlob(sl, post.driveFileId, post.mime);
    })() : Promise.resolve(null));
    return blobP.then(function (mediaBlob) {
      var isImg = mediaBlob && post.kind === 'image';
      var isVid = mediaBlob && post.kind === 'video';
      var fd = new FormData();
      fd.append('chat_id', cfg.tgChat.trim());
      var endpoint = '/sendMessage';
      if (isImg) {
        endpoint = '/sendPhoto';
        fd.append('photo', mediaBlob, post.fileName || 'photo.jpg');
        if (pkt.body) fd.append('caption', pkt.body.slice(0, 1024));
      } else if (isVid) {
        endpoint = '/sendVideo';
        fd.append('video', mediaBlob, post.fileName || 'clip.mp4');
        if (pkt.body) fd.append('caption', pkt.body.slice(0, 1024));
      } else {
        fd.append('text', (pkt.body || pkt.title || 'New post').slice(0, 4096));
      }
      if (btn) btn.textContent = 'Sending…';
      return fetch(base + endpoint, { method: 'POST', body: fd });
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, description: 'HTTP ' + r.status }; });
    }).then(function (res) {
      if (!res || !res.ok) throw new Error((res && res.description) || 'Telegram rejected the request');
      toast('Posted to Telegram (' + cfg.tgChat.trim() + ')');
      return rpSetFeedState(post.id, feed.id, 'posted', 'Sent via Telegram Bot API');
    }).catch(function (e) {
      toast('Telegram error: ' + (e && e.message || e));
      if (btn) { btn.disabled = false; btn.textContent = 'Send via Telegram Bot'; }
    });
  }
  var RP_RELAY_ORIGIN = 'https://remote-post-relay-813081907009.us-east1.run.app';
  var RP_RELAY_ENDPOINT = RP_RELAY_ORIGIN + '/relay';
  var RP_RELAY_CONNECT_KEY = 'kaidagod_relay_connect';
  var RP_RELAY_CONNECT_TTL = 15 * 60 * 1000;
  var rpPendingRelayConnect = false;

  function rpB64Url(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function rpStartRelayConnect() {
    if (!window.crypto || !window.crypto.getRandomValues || !window.crypto.subtle || typeof window.crypto.subtle.digest !== 'function') {
      toast('Connect Relay requires HTTPS and Web Crypto support in this browser.');
      return;
    }
    try {
      if (typeof localStorage === 'undefined' || !localStorage) throw new Error('unavailable');
    } catch (e) {
      toast('Local storage is unavailable in this browser. Enable storage to connect relay.');
      return;
    }
    var rand = new Uint8Array(32);
    window.crypto.getRandomValues(rand);
    var verifier = rpB64Url(rand);
    var utf8 = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(verifier)
      : new Uint8Array(verifier.split('').map(function (c) { return c.charCodeAt(0); }));
    window.crypto.subtle.digest('SHA-256', utf8).then(function (hashBuf) {
      var challenge = rpB64Url(new Uint8Array(hashBuf));
      try {
        localStorage.setItem(RP_RELAY_CONNECT_KEY, JSON.stringify({ verifier: verifier, createdAt: Date.now() }));
      } catch (e) {
        toast('Local storage is unavailable in this browser. Enable storage to connect relay.');
        return;
      }
      location.assign(RP_RELAY_ORIGIN + '/?connect=1&challenge=' + challenge + '&return=' + encodeURIComponent(location.origin));
    }).catch(function (e) {
      toast('Could not start relay connection: ' + (e && e.message || e));
    });
  }
  function rpHandleRelayReturn() {
    if (!location.search || typeof URLSearchParams === 'undefined') return;
    var params = new URLSearchParams(location.search);
    if (params.has('relay_code')) {
      var relayCode = params.get('relay_code');
      params.delete('relay_code');
      var qs = params.toString();
      try { history.replaceState(null, '', location.pathname + (qs ? ('?' + qs) : '') + '#vault'); } catch (e) {}
      var stored = null;
      try {
        var raw = localStorage.getItem(RP_RELAY_CONNECT_KEY);
        localStorage.removeItem(RP_RELAY_CONNECT_KEY);
        stored = raw ? JSON.parse(raw) : null;
      } catch (e) { stored = null; }
      var age = stored && stored.createdAt ? (Date.now() - Number(stored.createdAt)) : Infinity;
      if (!relayCode || !stored || typeof stored.verifier !== 'string' || !stored.verifier || isNaN(age) || age > RP_RELAY_CONNECT_TTL) {
        toast('Tap Connect Relay to try again.');
        return;
      }
      fetch(RP_RELAY_ORIGIN + '/connect/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: relayCode, verifier: stored.verifier })
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          if (r.status !== 200 || !d || typeof d.siteKey !== 'string' || !d.siteKey) {
            throw new Error((d && d.error) ? String(d.error) : ('Relay exchange failed (HTTP ' + r.status + ')'));
          }
          var siteKey = d.siteKey;
          var c = rpCfgLoad();
          c.webhookUrl = RP_RELAY_ENDPOINT;
          c.webhookHeader = 'Authorization';
          c.webhookSecret = siteKey;
          rpCfgSave(c);
          state.vaultTab = 'post';
          try { sessionStorage.setItem(PTR_TAB_KEY, 'post'); } catch (e) {}
          return fetch(RP_RELAY_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + siteKey },
            body: JSON.stringify({ source: 'kaidagodsemperor.info', action: 'ping', sentAt: new Date().toISOString() })
          }).then(function (pr) {
            if (pr.ok) toast('Relay connected');
            else toast('Relay ping failed (HTTP ' + pr.status + ')' + (pr.status === 401 ? '. Tap Connect Relay to reconnect.' : ''));
            if (state.unlocked) {
              renderVault();
              if (pr.ok) rsSyncNow(false);
            }
          }, function (pe) {
            toast('Relay ping failed: ' + (pe && pe.message || pe));
            if (state.unlocked) renderVault();
          });
        });
      }).catch(function (e) {
        toast('Relay connection failed: ' + (e && e.message || e));
      });
      return;
    }
    if (params.get('relay_connect') === '1') {
      params.delete('relay_connect');
      var qs2 = params.toString();
      try { history.replaceState(null, '', location.pathname + (qs2 ? ('?' + qs2) : '') + '#vault'); } catch (e) {}
      rpPendingRelayConnect = true;
    }
  }

  /* ---------- Automatic Cross-Device Relay Sync (/sync) ---------- */
  var RS_META_KEY = 'kaidagod_relay_sync_v1';
  var RS_POLL_INTERVAL_MS = 15000;
  var RS_PUSH_DEBOUNCE_MS = 1500;
  var RS_FOCUS_MIN_GAP_MS = 3000;
  var RS_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  var RS_TOMBSTONE_MAX = 200;
  var RS_MAX_PAYLOAD_BYTES = 490 * 1024;
  var RS_SYNC_STORES = { albums: true, items: true, posts: true };
  var rsApplyingRemote = false;
  var rsListenersBound = false;
  var rsState = {
    status: 'idle', // idle | off | syncing | synced | auth_error | offline | too_large
    dirty: false,
    inFlight: false,
    pendingRender: false,
    pollTimer: null,
    tickTimer: null,
    pushTimer: null,
    lastCheckAt: 0,
    lastError: ''
  };

  function rsTouchesSyncStore(stores) {
    if (typeof stores === 'string') return !!RS_SYNC_STORES[stores];
    if (Array.isArray(stores)) {
      for (var i = 0; i < stores.length; i++) {
        if (RS_SYNC_STORES[stores[i]]) return true;
      }
    }
    return false;
  }

  function rsDetectDeviceTag() {
    var ua = (navigator.userAgent || '');
    var label = 'browser';
    if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) label = 'ipad';
    else if (/iPhone|iPod/i.test(ua)) label = 'iphone';
    else if (/Android/i.test(ua)) label = 'android';
    else if (/Macintosh/i.test(ua)) label = 'mac';
    else if (/Windows/i.test(ua)) label = 'windows';
    var suffix = Math.random().toString(36).slice(2, 6);
    return label + '-' + suffix;
  }

  function rsLoadMeta() {
    var fallback = {
      version: 0,
      deviceId: '',
      lastSyncedAt: 0,
      lastRemoteDevice: '',
      deleted: { albums: {}, items: {}, posts: {} }
    };
    try {
      var raw = JSON.parse(localStorage.getItem(RS_META_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        fallback.version = typeof raw.version === 'number' && raw.version >= 0 ? raw.version : 0;
        fallback.deviceId = typeof raw.deviceId === 'string' ? raw.deviceId.slice(0, 64) : '';
        fallback.lastSyncedAt = typeof raw.lastSyncedAt === 'number' ? raw.lastSyncedAt : 0;
        fallback.lastRemoteDevice = typeof raw.lastRemoteDevice === 'string' ? raw.lastRemoteDevice : '';
        if (raw.deleted && typeof raw.deleted === 'object') {
          ['albums', 'items', 'posts'].forEach(function (k) {
            if (raw.deleted[k] && typeof raw.deleted[k] === 'object') fallback.deleted[k] = raw.deleted[k];
          });
        }
      }
    } catch (e) {}
    if (!fallback.deviceId) {
      fallback.deviceId = rsDetectDeviceTag();
      rsSaveMeta(fallback);
    }
    return fallback;
  }

  function rsSaveMeta(meta) {
    try { localStorage.setItem(RS_META_KEY, JSON.stringify(meta)); } catch (e) {}
  }

  function rsPruneDeleted(delMap, maxEntries) {
    var limit = maxEntries || RS_TOMBSTONE_MAX;
    var cutoff = Date.now() - RS_TOMBSTONE_TTL_MS;
    var out = { albums: {}, items: {}, posts: {} };
    ['albums', 'items', 'posts'].forEach(function (store) {
      var src = (delMap && delMap[store] && typeof delMap[store] === 'object') ? delMap[store] : {};
      var entries = Object.keys(src).map(function (id) {
        return { id: id, ts: Number(src[id]) || 0 };
      }).filter(function (e) { return e.ts > cutoff; });
      entries.sort(function (a, b) { return b.ts - a.ts; });
      if (entries.length > limit) entries.length = limit;
      entries.forEach(function (e) { out[store][e.id] = e.ts; });
    });
    return out;
  }

  function rsRecordDelete(store, id) {
    if (!RS_SYNC_STORES[store] || !id) return;
    var meta = rsLoadMeta();
    meta.deleted = rsPruneDeleted(meta.deleted);
    meta.deleted[store][String(id)] = Date.now();
    rsSaveMeta(meta);
  }

  function rsGetConfig() {
    var cfg = rpCfgLoad();
    var rawUrl = (cfg && typeof cfg.webhookUrl === 'string') ? cfg.webhookUrl.trim() : '';
    var rawSecret = (cfg && typeof cfg.webhookSecret === 'string') ? cfg.webhookSecret.trim() : '';
    if (!rawUrl || !rawSecret) return null;
    var isRelay = rawUrl.indexOf(RP_RELAY_ORIGIN + '/relay') === 0 ||
      /^https:\/\/remote-post-relay-[^/]+\.(?:us-east1\.run\.app|a\.run\.app)\/relay\/?$/i.test(rawUrl);
    if (!isRelay) return null;
    var syncUrl = rawUrl.replace(/\/relay\/?$/, '/sync');
    var authVal = rawSecret.indexOf(' ') < 0 ? ('Bearer ' + rawSecret) : rawSecret;
    return { url: syncUrl, authHeader: authVal };
  }

  function rsStripBlobs(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object') return out;
    Object.keys(obj).forEach(function (k) {
      if (k === 'blob' || k === 'thumb' || k === 'blobData' || k === 'thumbData' || k === 'mediaDataUrl') return;
      out[k] = obj[k];
    });
    return out;
  }

  function rsByteLength(str) {
    try {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
    } catch (e) {}
    return str.length * 2;
  }

  function rsPackState() {
    return loadAll().then(function () {
      var meta = rsLoadMeta();
      var packed = {
        format: 'kaidagod_vault_relay_sync',
        version: 1,
        updatedAt: Date.now(),
        albums: state.albums.map(function (a) {
          return { id: a.id, name: a.name, order: a.order, created: a.created };
        }),
        items: state.items.map(rsStripBlobs),
        posts: state.posts.map(rsStripBlobs),
        statusTracker: stLoad(),
        wheel365: w365Load(),
        postIdeas: piLoad(),
        deleted: rsPruneDeleted(meta.deleted)
      };
      var json = JSON.stringify(packed);
      if (rsByteLength(json) > RS_MAX_PAYLOAD_BYTES) {
        if (packed.wheel365 && Array.isArray(packed.wheel365.hist) && packed.wheel365.hist.length > 100) {
          packed.wheel365 = Object.assign({}, packed.wheel365, { hist: packed.wheel365.hist.slice(-100) });
        }
        packed.deleted = rsPruneDeleted(packed.deleted, 50);
      }
      return packed;
    });
  }

  function rsHasMeaningfulLocalData() {
    if (state.items.length > 0 || state.posts.length > 0) return true;
    var st = stLoad();
    if (st && st.overall && st.overall.updated) return true;
    var w = w365Load();
    if (w && (w.total > 0 || (w.hist && w.hist.length > 0))) return true;
    var pi = piLoad();
    if (pi && pi.updated) return true;
    return false;
  }

  function rsMergeStatusTracker(localSt, remoteSt) {
    if (!remoteSt || !Array.isArray(remoteSt.profiles)) return { data: localSt, changed: false };
    var lTs = (localSt && localSt.overall && Number(localSt.overall.updated)) || 0;
    var rTs = (remoteSt && remoteSt.overall && Number(remoteSt.overall.updated)) || 0;
    if (rTs > lTs) {
      var merged = JSON.parse(JSON.stringify(remoteSt));
      var remSet = {};
      (merged.removedDefaults || []).concat((localSt && localSt.removedDefaults) || []).forEach(function (id) { remSet[id] = true; });
      merged.removedDefaults = Object.keys(remSet);
      var have = {};
      merged.profiles.forEach(function (p) { if (p && p.id) have[p.id] = true; });
      ((localSt && localSt.profiles) || []).forEach(function (lp) {
        if (lp && lp.custom && lp.id && !have[lp.id] && !remSet[lp.id]) {
          merged.profiles.push(lp);
          have[lp.id] = true;
        }
      });
      return { data: merged, changed: true };
    }
    // Even if local is newer overall, bring in custom profiles created on another device
    var addedCustom = false;
    var localCopy = JSON.parse(JSON.stringify(localSt));
    var lHave = {};
    var lRemoved = {};
    (localCopy.removedDefaults || []).forEach(function (id) { lRemoved[id] = true; });
    (localCopy.profiles || []).forEach(function (p) { if (p && p.id) lHave[p.id] = true; });
    remoteSt.profiles.forEach(function (rp) {
      if (rp && rp.custom && rp.id && !lHave[rp.id] && !lRemoved[rp.id]) {
        localCopy.profiles.push(rp);
        lHave[rp.id] = true;
        addedCustom = true;
      }
    });
    return { data: addedCustom ? localCopy : localSt, changed: addedCustom };
  }

  function rsMergeRemote(remote) {
    if (!remote || typeof remote !== 'object') return Promise.resolve({ changed: false });
    rsApplyingRemote = true;
    return loadAll().then(function () {
      var meta = rsLoadMeta();
      var mergedDel = { albums: {}, items: {}, posts: {} };
      ['albums', 'items', 'posts'].forEach(function (store) {
        var lMap = (meta.deleted && meta.deleted[store]) || {};
        var rMap = (remote.deleted && remote.deleted[store]) || {};
        Object.keys(lMap).forEach(function (id) { mergedDel[store][id] = Number(lMap[id]) || 0; });
        Object.keys(rMap).forEach(function (id) {
          var rTs = Number(rMap[id]) || 0;
          if (!mergedDel[store][id] || rTs > mergedDel[store][id]) mergedDel[store][id] = rTs;
        });
      });
      mergedDel = rsPruneDeleted(mergedDel);
      meta.deleted = mergedDel;
      rsSaveMeta(meta);

      var changed = false;
      var localAlbumsById = {};
      var localAlbumsByName = {};
      state.albums.forEach(function (a) {
        localAlbumsById[a.id] = a;
        if (a.name) localAlbumsByName[String(a.name).toLowerCase()] = a;
      });

      var albumIdMap = {};
      var putAlbums = [];
      var delAlbums = [];
      (Array.isArray(remote.albums) ? remote.albums : []).forEach(function (ra) {
        if (!ra || !ra.id) return;
        var raTs = Number(ra.created) || 0;
        if (mergedDel.albums[ra.id] && mergedDel.albums[ra.id] > raTs) return;
        if (localAlbumsById[ra.id]) {
          albumIdMap[ra.id] = ra.id;
          var curA = localAlbumsById[ra.id];
          if (ra.name && ra.name !== curA.name && (Number(remote.updatedAt) || 0) > (Number(meta.lastSyncedAt) || 0)) {
            putAlbums.push(Object.assign({}, curA, { name: ra.name, order: typeof ra.order === 'number' ? ra.order : curA.order }));
            changed = true;
          }
        } else if (ra.name && localAlbumsByName[String(ra.name).toLowerCase()]) {
          albumIdMap[ra.id] = localAlbumsByName[String(ra.name).toLowerCase()].id;
        } else {
          albumIdMap[ra.id] = ra.id;
          putAlbums.push({ id: ra.id, name: ra.name || 'Album', order: typeof ra.order === 'number' ? ra.order : state.albums.length, created: raTs || Date.now() });
          changed = true;
        }
      });
      state.albums.forEach(function (la) {
        if (mergedDel.albums[la.id] && mergedDel.albums[la.id] > (Number(la.created) || 0)) {
          delAlbums.push(la.id);
          changed = true;
        }
      });

      var localItemsById = {};
      state.items.forEach(function (it) { localItemsById[it.id] = it; });
      var putItems = [];
      var delItems = [];
      (Array.isArray(remote.items) ? remote.items : []).forEach(function (ri) {
        if (!ri || !ri.id) return;
        var clean = rsStripBlobs(ri);
        if (clean.albumId && albumIdMap[clean.albumId]) clean.albumId = albumIdMap[clean.albumId];
        var rTs = Number(clean.updated || clean.created) || 0;
        if (mergedDel.items[clean.id] && mergedDel.items[clean.id] > rTs) return;
        var cur = localItemsById[clean.id];
        if (!cur) {
          putItems.push(clean);
          changed = true;
        } else {
          var lTs = Number(cur.updated || cur.created) || 0;
          if (rTs > lTs) {
            if (cur.blob) clean.blob = cur.blob;
            if (cur.thumb) clean.thumb = cur.thumb;
            putItems.push(clean);
            changed = true;
          }
        }
      });
      state.items.forEach(function (li) {
        var lTs = Number(li.updated || li.created) || 0;
        if (mergedDel.items[li.id] && mergedDel.items[li.id] > lTs) {
          delItems.push(li.id);
          changed = true;
        }
      });

      var localPostsById = {};
      state.posts.forEach(function (p) { localPostsById[p.id] = p; });
      var putPosts = [];
      var delPosts = [];
      (Array.isArray(remote.posts) ? remote.posts : []).forEach(function (rp) {
        if (!rp || !rp.id) return;
        var clean = rsStripBlobs(rp);
        var rTs = Number(clean.updated || clean.created) || 0;
        if (mergedDel.posts[clean.id] && mergedDel.posts[clean.id] > rTs) return;
        var cur = localPostsById[clean.id];
        if (!cur) {
          putPosts.push(clean);
          changed = true;
        } else {
          var lTs = Number(cur.updated || cur.created) || 0;
          if (rTs > lTs) {
            if (cur.blob) clean.blob = cur.blob;
            if (cur.thumb) clean.thumb = cur.thumb;
            putPosts.push(clean);
            changed = true;
          }
        }
      });
      state.posts.forEach(function (lp) {
        var lTs = Number(lp.updated || lp.created) || 0;
        if (mergedDel.posts[lp.id] && mergedDel.posts[lp.id] > lTs) {
          delPosts.push(lp.id);
          changed = true;
        }
      });

      var dbP = (putAlbums.length || delAlbums.length || putItems.length || delItems.length || putPosts.length || delPosts.length)
        ? tx(['albums', 'items', 'posts'], 'readwrite', function (t) {
          putAlbums.forEach(function (a) { t.objectStore('albums').put(a); });
          delAlbums.forEach(function (id) { t.objectStore('albums').delete(id); });
          putItems.forEach(function (it) { t.objectStore('items').put(it); });
          delItems.forEach(function (id) { t.objectStore('items').delete(id); });
          putPosts.forEach(function (pt) { t.objectStore('posts').put(pt); });
          delPosts.forEach(function (id) { t.objectStore('posts').delete(id); });
        })
        : Promise.resolve();

      return dbP.then(function () {
        if (remote.statusTracker) {
          var stRes = rsMergeStatusTracker(stLoad(), remote.statusTracker);
          if (stRes.changed) {
            stSave(stRes.data, false);
            changed = true;
          }
        }
        if (remote.wheel365 && Array.isArray(remote.wheel365.hist)) {
          var curW = w365Load();
          var rLast = remote.wheel365.hist.length ? Number(remote.wheel365.hist[remote.wheel365.hist.length - 1].ts || 0) : 0;
          var lLast = curW.hist.length ? Number(curW.hist[curW.hist.length - 1].ts || 0) : 0;
          if ((Number(remote.wheel365.total) || 0) > (Number(curW.total) || 0) || rLast > lLast) {
            w365Save(remote.wheel365);
            changed = true;
          }
        }
        if (remote.postIdeas && remote.postIdeas.feeds) {
          var curPi = piLoad();
          if ((Number(remote.postIdeas.updated) || 0) > (Number(curPi.updated) || 0)) {
            piSave(remote.postIdeas, false);
            changed = true;
          }
        }
        if (!changed) return { changed: false };
        return loadAll().then(function () { return { changed: true }; });
      });
    }).then(function (res) {
      rsApplyingRemote = false;
      return res;
    }, function (err) {
      rsApplyingRemote = false;
      throw err;
    });
  }

  function rsIsUserEditing() {
    var el = document.activeElement;
    if (!el) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  }

  function rsMaybeRenderVault() {
    if (!state.unlocked || !state.root) return;
    if (overlays.length > 0 || rsIsUserEditing()) {
      rsState.pendingRender = true;
      rsUpdateUi();
      return;
    }
    rsState.pendingRender = false;
    renderVault();
  }

  function rsFlushPendingRender() {
    if (!rsState.pendingRender || !state.unlocked || !state.root) return;
    if (overlays.length > 0 || rsIsUserEditing()) return;
    rsState.pendingRender = false;
    renderVault();
  }

  function rsFmtAgo(ts) {
    if (!ts) return '';
    var sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 8) return 'just now';
    if (sec < 60) return sec + 's ago';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + 'm ago';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + 'h ago';
    return new Date(ts).toLocaleDateString();
  }

  function rsSummaryText(cfg, meta) {
    if (!cfg) return 'Not connected yet. Tap Connect Relay once on each device to automatically keep Status & Insights, drafts, posts, catalog metadata, 365 Wheel, and Post Ideas in sync.';
    if (rsState.status === 'auth_error') return 'Relay site key expired or revoked. Tap Relay Settings → Connect Relay to reconnect this device.';
    if (rsState.status === 'too_large') return 'Vault metadata exceeded the 512 KB sync limit. Use Export Backup or Drive Cloud for large archives.';
    if (rsState.status === 'offline') return 'Relay sync is waiting for connection and will retry automatically.';
    var parts = ['Connected to your relay'];
    if (meta && meta.version > 0) parts.push('v' + meta.version);
    if (meta && meta.lastSyncedAt) parts.push('synced ' + rsFmtAgo(meta.lastSyncedAt));
    if (meta && meta.deviceId) parts.push('device: ' + meta.deviceId);
    return parts.join(' · ') + '. Changes sync automatically across iPhone and iPad.';
  }

  function rsPillInfo() {
    var cfg = rsGetConfig();
    var meta = rsLoadMeta();
    if (!cfg) return { cls: 'off', label: 'Sync off', title: 'Tap to connect your relay for automatic cross-device sync' };
    if (rsState.status === 'auth_error') return { cls: 'err', label: 'Reconnect', title: 'Relay key rejected (401). Tap to reconnect.' };
    if (rsState.status === 'too_large') return { cls: 'err', label: 'Sync full', title: 'Sync payload over 512 KB limit' };
    if (rsState.status === 'offline') return { cls: 'err', label: 'Offline', title: 'Sync paused while offline — tap to retry' };
    if (rsState.status === 'syncing' || rsState.inFlight) return { cls: 'busy', label: 'Syncing…', title: 'Syncing Vault state with relay…' };
    var ago = meta.lastSyncedAt ? (' · synced ' + rsFmtAgo(meta.lastSyncedAt)) : '';
    var ver = meta.version > 0 ? (' (v' + meta.version + ')') : '';
    return { cls: 'ok', label: 'Synced', title: 'Relay live sync active' + ver + ago + ' — tap to sync now' };
  }

  function rsUpdateUi() {
    if (!state.root) return;
    var pills = state.root.querySelectorAll('.v-syncpill');
    if (!pills.length) return;
    var info = rsPillInfo();
    for (var i = 0; i < pills.length; i++) {
      var p = pills[i];
      p.className = 'v-syncpill ' + info.cls;
      p.title = info.title;
      p.setAttribute('aria-label', info.title);
      var lbl = p.querySelector('.v-synclbl');
      if (lbl) lbl.textContent = info.label;
    }
  }

  function rsMakeTopPill() {
    var info = rsPillInfo();
    return h('button', {
      type: 'button',
      class: 'v-syncpill ' + info.cls,
      title: info.title,
      'aria-label': info.title,
      onclick: function () {
        if (!rsGetConfig() || rsState.status === 'auth_error') {
          rpOpenConnections();
          return;
        }
        rsSyncNow(true);
      }
    }, [
      h('span', { class: 'v-syncdot', 'aria-hidden': 'true' }),
      h('span', { class: 'v-synclbl', text: info.label })
    ]);
  }

  function rsPull(opts) {
    opts = opts || {};
    var cfg = rsGetConfig();
    if (!cfg) {
      rsState.status = 'off';
      rsUpdateUi();
      return Promise.resolve({ ok: false, reason: 'off' });
    }
    if (rsState.inFlight && !opts.allowConcurrent) {
      return Promise.resolve({ ok: false, reason: 'busy' });
    }
    rsState.inFlight = true;
    rsState.lastCheckAt = Date.now();
    if (!opts.silent) {
      rsState.status = 'syncing';
      rsUpdateUi();
    }
    return fetch(cfg.url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: cfg.authHeader }
    }).then(function (r) {
      if (r.status === 401) {
        rsState.status = 'auth_error';
        rsState.lastError = 'HTTP 401';
        rsUpdateUi();
        return { ok: false, reason: 'auth_error' };
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json().then(function (d) {
        var meta = rsLoadMeta();
        if (!d || !d.exists) {
          meta.version = 0;
          meta.lastSyncedAt = Date.now();
          rsSaveMeta(meta);
          rsState.status = 'synced';
          rsState.lastError = '';
          rsUpdateUi();
          if ((opts.pushIfEmpty || rsState.dirty) && rsHasMeaningfulLocalData()) {
            rsState.inFlight = false;
            return rsPush({ silent: opts.silent });
          }
          return { ok: true, changed: false };
        }
        var shouldMerge = opts.force || d.version !== meta.version || !meta.lastSyncedAt;
        if (!shouldMerge) {
          meta.lastSyncedAt = Date.now();
          rsSaveMeta(meta);
          rsState.status = 'synced';
          rsState.lastError = '';
          rsUpdateUi();
          if (rsState.dirty) {
            rsState.inFlight = false;
            return rsPush({ silent: opts.silent });
          }
          return { ok: true, changed: false };
        }
        return rsMergeRemote(d.state).then(function (merged) {
          var freshMeta = rsLoadMeta();
          freshMeta.version = typeof d.version === 'number' ? d.version : freshMeta.version;
          freshMeta.lastSyncedAt = Date.now();
          freshMeta.lastRemoteDevice = d.deviceId || '';
          rsSaveMeta(freshMeta);
          rsState.status = 'synced';
          rsState.lastError = '';
          if (merged && merged.changed) rsMaybeRenderVault();
          else rsUpdateUi();
          if (rsState.dirty) {
            rsState.inFlight = false;
            return rsPush({ silent: opts.silent });
          }
          return { ok: true, changed: !!(merged && merged.changed) };
        });
      });
    }).catch(function (err) {
      rsState.status = 'offline';
      rsState.lastError = (err && err.message) ? String(err.message) : 'Network error';
      rsUpdateUi();
      return { ok: false, reason: 'offline' };
    }).then(function (result) {
      rsState.inFlight = false;
      rsUpdateUi();
      return result;
    });
  }

  function rsPush(opts) {
    opts = opts || {};
    var attempt = opts.attempt || 0;
    var cfg = rsGetConfig();
    if (!cfg) {
      rsState.status = 'off';
      rsUpdateUi();
      return Promise.resolve({ ok: false, reason: 'off' });
    }
    if (rsState.inFlight && attempt === 0) {
      rsState.dirty = true;
      return Promise.resolve({ ok: false, reason: 'busy' });
    }
    rsState.inFlight = true;
    rsState.status = 'syncing';
    rsUpdateUi();
    return rsPackState().then(function (packed) {
      var meta = rsLoadMeta();
      var bodyObj = {
        state: packed,
        expectedVersion: meta.version,
        deviceId: meta.deviceId
      };
      var bodyStr = JSON.stringify(bodyObj);
      if (rsByteLength(bodyStr) > 510 * 1024) {
        rsState.status = 'too_large';
        rsState.dirty = false;
        rsUpdateUi();
        return { ok: false, reason: 'too_large' };
      }
      var fetchOpts = {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: cfg.authHeader
        },
        body: bodyStr
      };
      if (opts.keepalive && rsByteLength(bodyStr) < 60 * 1024) {
        fetchOpts.keepalive = true;
      }
      return fetch(cfg.url, fetchOpts).then(function (r) {
        if (r.status === 401) {
          rsState.status = 'auth_error';
          rsUpdateUi();
          return { ok: false, reason: 'auth_error' };
        }
        if (r.status === 413) {
          rsState.status = 'too_large';
          rsState.dirty = false;
          rsUpdateUi();
          return { ok: false, reason: 'too_large' };
        }
        return r.json().catch(function () { return null; }).then(function (d) {
          if (r.status === 409 && d && typeof d.version === 'number') {
            return rsMergeRemote(d.state).then(function (merged) {
              var freshMeta = rsLoadMeta();
              freshMeta.version = d.version;
              freshMeta.lastSyncedAt = Date.now();
              freshMeta.lastRemoteDevice = d.deviceId || '';
              rsSaveMeta(freshMeta);
              if (merged && merged.changed) rsMaybeRenderVault();
              if (attempt < 2) {
                return rsPush({ silent: opts.silent, attempt: attempt + 1 });
              }
              rsState.dirty = true;
              rsState.status = 'synced';
              rsUpdateUi();
              return { ok: false, reason: 'conflict' };
            });
          }
          if (!r.ok || !d || !d.ok) throw new Error('HTTP ' + r.status);
          var freshMeta = rsLoadMeta();
          freshMeta.version = typeof d.version === 'number' ? d.version : (freshMeta.version + 1);
          freshMeta.lastSyncedAt = Date.now();
          freshMeta.lastRemoteDevice = d.deviceId || freshMeta.deviceId;
          rsSaveMeta(freshMeta);
          rsState.dirty = false;
          rsState.status = 'synced';
          rsState.lastError = '';
          rsUpdateUi();
          return { ok: true, version: freshMeta.version };
        });
      });
    }).catch(function (err) {
      rsState.dirty = true;
      rsState.status = 'offline';
      rsState.lastError = (err && err.message) ? String(err.message) : 'Network error';
      rsUpdateUi();
      return { ok: false, reason: 'offline' };
    }).then(function (result) {
      if (attempt === 0) rsState.inFlight = false;
      rsUpdateUi();
      return result;
    });
  }

  function rsSchedulePush() {
    if (rsApplyingRemote) return;
    if (!rsGetConfig()) return;
    rsState.dirty = true;
    if (rsState.pushTimer) clearTimeout(rsState.pushTimer);
    rsState.pushTimer = setTimeout(function () {
      rsState.pushTimer = null;
      if (rsState.dirty) rsPush({ silent: true });
    }, RS_PUSH_DEBOUNCE_MS);
  }

  function rsFlushPendingPush(keepalive) {
    if (rsState.pushTimer) {
      clearTimeout(rsState.pushTimer);
      rsState.pushTimer = null;
    }
    if (rsState.dirty && rsGetConfig()) {
      return rsPush({ silent: true, keepalive: !!keepalive });
    }
    return Promise.resolve();
  }

  function rsSyncNow(interactive) {
    if (!rsGetConfig()) {
      rsState.status = 'off';
      rsUpdateUi();
      if (interactive) toast('Connect your relay first to enable automatic sync.');
      return Promise.resolve({ ok: false, reason: 'off' });
    }
    if (rsState.pushTimer) {
      clearTimeout(rsState.pushTimer);
      rsState.pushTimer = null;
    }
    var p = rsState.dirty
      ? rsPush({ silent: !interactive })
      : rsPull({ silent: !interactive, pushIfEmpty: true, force: !!interactive });
    return p.then(function (res) {
      if (interactive) {
        if (res && res.ok) toast(res.changed ? 'Synced latest updates from relay' : 'Vault is up to date');
        else if (res && res.reason === 'auth_error') toast('Relay key expired — tap Connect Relay to reconnect');
        else if (res && res.reason === 'too_large') toast('Sync payload is over 512 KB — use Export Backup');
        else if (res && res.reason !== 'busy') toast('Could not reach relay right now');
      }
      return res;
    });
  }

  function rsStartLoop() {
    rsStopLoop(true);
    if (!rsGetConfig()) {
      rsState.status = 'off';
      rsUpdateUi();
      return;
    }
    rsPull({ silent: true, pushIfEmpty: true });
    rsState.pollTimer = setInterval(function () {
      if (!state.unlocked || document.hidden) return;
      if (!rsGetConfig()) {
        rsState.status = 'off';
        rsUpdateUi();
        return;
      }
      if (rsState.dirty) rsPush({ silent: true });
      else rsPull({ silent: true });
    }, RS_POLL_INTERVAL_MS);
    rsState.tickTimer = setInterval(function () {
      if (state.unlocked && !document.hidden) rsUpdateUi();
    }, 10000);
  }

  function rsStopLoop(skipFlush) {
    if (!skipFlush) rsFlushPendingPush(false);
    if (rsState.pollTimer) { clearInterval(rsState.pollTimer); rsState.pollTimer = null; }
    if (rsState.tickTimer) { clearInterval(rsState.tickTimer); rsState.tickTimer = null; }
  }

  function rsBindListeners() {
    if (rsListenersBound) return;
    rsListenersBound = true;
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        rsFlushPendingPush(true);
        return;
      }
      if (state.unlocked && rsGetConfig()) {
        if (rsState.dirty) rsPush({ silent: true });
        else rsPull({ silent: true });
      }
    });
    window.addEventListener('pagehide', function () {
      rsFlushPendingPush(true);
    });
    window.addEventListener('focus', function () {
      if (state.unlocked && !document.hidden && rsGetConfig() && Date.now() - rsState.lastCheckAt >= RS_FOCUS_MIN_GAP_MS) {
        if (rsState.dirty) rsPush({ silent: true });
        else rsPull({ silent: true });
      }
    });
    window.addEventListener('online', function () {
      if (state.unlocked && rsGetConfig()) {
        if (rsState.dirty) rsPush({ silent: true });
        else rsPull({ silent: true });
      }
    });
    document.addEventListener('focusout', function () {
      if (rsState.pendingRender) {
        setTimeout(rsFlushPendingRender, 80);
      }
    });
  }
  function rpPushWebhook(post, action, cfg, statusEl, btn) {
    var url = stSafeUrl(cfg.webhookUrl || '');
    if (!url) { toast('Set a Webhook / Relay URL in Remote Connections first.'); rpOpenConnections(); return; }
    var feeds = rpAllFeeds();
    var targetPackets = (post.targets || []).map(function (id) {
      var f = rpFeedById(id, feeds);
      if (!f) return null;
      var pkt = rpBuildPacket(post, f);
      return { id: f.id, platform: f.platform, handle: f.handle, profileUrl: f.profileUrl, uploadUrl: f.uploadUrl, title: pkt.title, caption: pkt.caption, tags: pkt.tags, body: pkt.body };
    }).filter(Boolean);
    var payload = {
      source: 'kaidagodsemperor.info',
      action: action,
      sentAt: new Date().toISOString(),
      post: {
        id: post.id,
        title: post.title,
        caption: post.caption,
        tags: post.tags,
        mediaUrl: post.mediaUrl || '',
        kind: post.kind,
        fileName: post.fileName || '',
        mime: post.mime || '',
        size: post.size || 0,
        duration: post.duration || 0,
        face: post.face,
        toy: !!post.toy,
        scheduledFor: post.scheduledFor || '',
        status: post.status
      },
      feeds: targetPackets
    };
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = 'Sending "' + action + '" payload to relay…';
    var mediaP = Promise.resolve();
    if (cfg.webhookIncludeMedia && post.blob && post.size <= 8 * 1024 * 1024) {
      mediaP = blobToDataURL(post.blob).then(function (dataUrl) { payload.post.mediaDataUrl = dataUrl; });
    }
    var headers = { 'Content-Type': 'application/json' };
    if (cfg.webhookSecret && cfg.webhookSecret.trim()) {
      var hName = (cfg.webhookHeader || 'Authorization').trim() || 'Authorization';
      headers[hName] = hName.toLowerCase() === 'authorization' && cfg.webhookSecret.trim().indexOf(' ') < 0
        ? ('Bearer ' + cfg.webhookSecret.trim())
        : cfg.webhookSecret.trim();
    }
    return mediaP.then(function () {
      return fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(payload) });
    }).then(function (r) {
      return r.text().then(function (txt) {
        if (!r.ok) throw new Error('HTTP ' + r.status + (txt ? ': ' + txt.slice(0, 120) : '') + (r.status === 401 ? '. Tap Connect Relay to reconnect.' : ''));
        if (statusEl) statusEl.textContent = 'Relay accepted (' + r.status + ') at ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        toast('Sent "' + action + '" to remote relay');
      });
    }).catch(function (e) {
      if (statusEl) statusEl.textContent = 'Relay error: ' + (e && e.message || e);
      toast('Relay failed: ' + (e && e.message || e));
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  /* ---------- Catalog Picker Modal ---------- */
  function rpOpenCatalogPicker() {
    var items = state.items.slice().sort(function (a, b) {
      var ra = a.status === 'Ready to Post' ? 0 : 1, rb = b.status === 'Ready to Post' ? 0 : 1;
      return (ra - rb) || (b.created - a.created);
    });
    var q = '';
    var search = h('input', { class: 'v-search', type: 'search', placeholder: 'Search Catalog items by title, cut, color, platform…', 'aria-label': 'Search Catalog items' });
    var list = h('div', { class: 'rp-pick-grid' });
    var ref = null;
    function draw() {
      list.textContent = '';
      var shown = items.filter(function (it) {
        if (!q) return true;
        return [it.title, it.cut, it.color, it.caption, it.tags, (it.platforms || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
      });
      if (!shown.length) {
        list.appendChild(h('div', { class: 'v-empty', style: 'grid-column:1/-1' }, [
          h('b', { text: items.length ? 'No matching Catalog items' : 'Catalog & Archive is empty' }),
          items.length ? 'Try another search term.' : 'Upload media right in the Remote Post composer, or add items in Catalog & Archive first.'
        ]));
        return;
      }
      shown.forEach(function (it) {
        var thumb = h('div', { class: 'rp-pick-thumb' });
        var t = it.thumb || (it.kind === 'image' ? it.blob : null);
        if (t) thumb.appendChild(h('img', { src: urlFor(it, it.thumb ? 'thumb' : 'full'), alt: '' }));
        else thumb.appendChild(h('span', { text: it.kind === 'video' ? '▶ VIDEO' : (it.kind === 'link' ? 'LINK' : 'ITEM') }));
        list.appendChild(h('button', { type: 'button', class: 'rp-pick-card', onclick: function () {
          if (ref) ref.close();
          rpStartFromCatalog(it);
        } }, [
          thumb,
          h('div', { class: 'rp-pick-info' }, [
            h('b', { text: it.title || 'Untitled' }),
            h('div', { class: 'v-pills' }, [
              h('span', { class: 'v-pill cut', text: it.status || 'Raw' }),
              h('span', { class: 'v-pill', text: it.face === 'visible' ? 'Face Visible' : 'Faceless' }),
              it.cut ? h('span', { class: 'v-pill', text: it.cut + (it.color ? ' · ' + it.color : '') }) : null
            ])
          ])
        ]));
      });
    }
    search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); draw(); });
    draw();
    ref = openSheet('Pick from Catalog & Archive', [search, list], { wide: true });
  }

  /* ---------- Remote Connections Modal ---------- */
  function rpOpenConnections() {
    var cfg = rpCfgLoad();
    var tgToken = h('input', { type: 'password', autocomplete: 'off', placeholder: cfg.tgToken ? 'Bot token saved · paste new token to replace' : '123456:ABC-DEF… (from @BotFather)' });
    var tgChat = textInput(cfg.tgChat || '@ebonymalethonger', '@ebonymalethonger or numeric chat ID');
    var tgStatus = h('div', { class: 'v-progress' });

    var whUrl = textInput(cfg.webhookUrl || '', 'https://your-cloud-run-or-webhook.example/post', 'url');
    var whHeader = textInput(cfg.webhookHeader || 'Authorization', 'Authorization or X-Relay-Secret');
    var whSecret = h('input', { type: 'password', autocomplete: 'off', placeholder: cfg.webhookSecret ? 'Secret saved · paste new value to replace' : 'Optional Bearer token or webhook secret' });
    var whMedia = h('input', { type: 'checkbox', checked: !!cfg.webhookIncludeMedia });
    var defPromo = h('input', { type: 'checkbox', checked: !!cfg.defaultCrossPromo });
    var whStatus = h('div', { class: 'v-progress' });

    var samplePayload = JSON.stringify({
      source: 'kaidagodsemperor.info',
      action: 'draft | post',
      post: { id: 'post-...', title: '...', caption: '...', tags: '...', mediaUrl: '...', face: 'faceless', toy: false, scheduledFor: '' },
      feeds: [{ id: 'x', platform: 'X', handle: '@KaiDaGodEmperor', title: '...', caption: '...', tags: '#...', body: '...' }]
    }, null, 2);

    var ref = null;
    function readDraftCfg() {
      return {
        tgToken: tgToken.value.trim() || cfg.tgToken || '',
        tgChat: tgChat.value.trim() || '@ebonymalethonger',
        webhookUrl: stSafeUrl(whUrl.value.trim()),
        webhookHeader: whHeader.value.trim() || 'Authorization',
        webhookSecret: whSecret.value.trim() || cfg.webhookSecret || '',
        webhookIncludeMedia: !!whMedia.checked,
        defaultCrossPromo: !!defPromo.checked
      };
    }
    var nodes = [
      h('p', { class: 'v-note', text: 'All credentials stay in this browser only (localStorage). Platforms without public posting APIs (xHamster, Pornhub, xVideos, FapHouse, RedGifs, etc.) use the 1-click Launchpad.' }),
      h('div', { class: 'v-sep' }),
      h('div', { class: 'v-label', text: 'Telegram Bot Direct Posting (Optional)' }),
      h('p', { class: 'v-note', text: 'Add a bot as Admin in your Telegram Lounge (@ebonymalethonger) to send text, photos, or videos straight from this tab.' }),
      field('Telegram Bot Token', tgToken),
      field('Channel / Chat ID', tgChat),
      h('div', { class: 'v-detail-actions' }, [
        h('button', { type: 'button', class: 'v-btn small', text: 'Test Telegram Bot', onclick: function () {
          var c = readDraftCfg();
          if (!c.tgToken) { tgStatus.textContent = 'Enter a Bot Token first.'; return; }
          tgStatus.textContent = 'Checking bot…';
          fetch('https://api.telegram.org/bot' + encodeURIComponent(c.tgToken) + '/getMe')
            .then(function (r) { return r.json(); })
            .then(function (d) { tgStatus.textContent = d && d.ok ? ('Connected as @' + d.result.username) : ('Error: ' + ((d && d.description) || 'Invalid token')); })
            .catch(function (e) { tgStatus.textContent = 'Request failed: ' + (e && e.message || e); });
        } }),
        cfg.tgToken ? h('button', { type: 'button', class: 'v-btn small danger', text: 'Clear Bot Token', onclick: function () {
          cfg.tgToken = ''; tgToken.value = ''; rpCfgSave(cfg); tgStatus.textContent = 'Bot token cleared.'; renderVault();
        } }) : null
      ]),
      tgStatus,
      h('div', { class: 'v-sep' }),
      h('div', { class: 'v-label', text: 'Custom Webhook / Cloud Run Relay (Optional)' }),
      h('div', { class: 'v-detail-actions', style: 'margin:6px 0 4px' }, [
        h('button', { type: 'button', class: 'v-btn small primary', text: 'Connect Relay', onclick: rpStartRelayConnect })
      ]),
      h('p', { class: 'v-note', text: 'One tap connects this browser to your relay. No copying needed.' }),
      h('p', { class: 'v-note', text: 'Connect Make, Zapier, n8n, or a personal Cloud Run relay to forward drafts or trigger automated posts (e.g. X API, schedulers).' }),
      field('Relay Webhook URL', whUrl),
      h('div', { class: 'v-row2' }, [field('Auth Header Name', whHeader), field('Auth Secret / Bearer Token', whSecret)]),
      h('label', { class: 'rp-check' }, [whMedia, h('span', { text: 'Include media as base64 data URL in webhook JSON (files up to 8 MB)' })]),
      h('label', { class: 'rp-check' }, [defPromo, h('span', { text: 'Append RedGifs + AllMyLinks cross-promo line by default on new drafts' })]),
      h('div', { class: 'v-detail-actions', style: 'margin-top:8px' }, [
        h('button', { type: 'button', class: 'v-btn small', text: 'Send Test Ping', onclick: function () {
          var c = readDraftCfg();
          if (!c.webhookUrl) { whStatus.textContent = 'Enter a valid https:// Webhook URL first.'; return; }
          whStatus.textContent = 'Pinging relay…';
          var hdrs = { 'Content-Type': 'application/json' };
          if (c.webhookSecret) hdrs[c.webhookHeader] = c.webhookHeader.toLowerCase() === 'authorization' && c.webhookSecret.indexOf(' ') < 0 ? ('Bearer ' + c.webhookSecret) : c.webhookSecret;
          fetch(c.webhookUrl, { method: 'POST', headers: hdrs, body: JSON.stringify({ source: 'kaidagodsemperor.info', action: 'ping', sentAt: new Date().toISOString() }) })
            .then(function (r) {
              if (r.ok) {
                cfg = c;
                rpCfgSave(c);
                renderVault();
                rsStartLoop();
                whStatus.textContent = 'Relay responded HTTP ' + r.status + ' OK (saved)';
              } else {
                whStatus.textContent = 'Relay returned HTTP ' + r.status + (r.status === 401 ? '. Tap Connect Relay to reconnect.' : '');
              }
            })
            .catch(function (e) { whStatus.textContent = 'Ping failed (check URL or CORS): ' + (e && e.message || e); });
        } }),
        cfg.webhookUrl ? h('button', { type: 'button', class: 'v-btn small danger', text: 'Clear Webhook', onclick: function () {
          cfg.webhookUrl = ''; cfg.webhookSecret = ''; whUrl.value = ''; whSecret.value = ''; rpCfgSave(cfg); rsStopLoop(true); rsState.status = 'off'; whStatus.textContent = 'Webhook cleared.'; renderVault();
        } }) : null
      ]),
      whStatus,
      h('details', { class: 'rp-details' }, [
        h('summary', { text: 'Webhook JSON Payload Format' }),
        h('pre', { class: 'rp-pre', text: samplePayload })
      ]),
      h('div', { class: 'v-savebar' }, [
        h('button', { type: 'button', class: 'v-btn primary', text: 'Save Connections', onclick: function () {
          rpCfgSave(readDraftCfg());
          if (ref) ref.close();
          renderVault();
          rsStartLoop();
          toast('Remote connections saved');
        } })
      ])
    ];
    ref = openSheet('Remote Connections & Relay', nodes, { wide: true });
  }

  /* ---------- Dispatch Launchpad Modal ---------- */
  function rpOpenLaunchpad(postId) {
    var post = state.posts.filter(function (x) { return x.id === postId; })[0];
    if (!post) { toast('Post not found'); return; }
    var feeds = rpAllFeeds();
    var cfg = rpCfgLoad();
    var ref = null;
    var relayStatus = h('div', { class: 'v-progress' });
    var rowsWrap = h('div', { class: 'rp-launch-list' });

    var mediaBox = h('div', { class: 'rp-launch-media' });
    if (post.blob && post.kind === 'video') {
      mediaBox.appendChild(h('video', { src: urlFor(post, 'full'), controls: true, playsinline: true, preload: 'metadata', poster: post.thumb ? urlFor(post, 'thumb') : null }));
    } else if (post.blob || post.thumb) {
      mediaBox.appendChild(h('img', { src: urlFor(post, post.blob ? 'full' : 'thumb'), alt: '' }));
    } else if (post.mediaUrl) {
      mediaBox.appendChild(h('div', { class: 'v-linkref' }, ['Link post · ', h('a', { href: post.mediaUrl, target: '_blank', rel: 'noopener noreferrer', text: post.mediaUrl })]));
    } else {
      mediaBox.appendChild(h('div', { class: 'v-linkref', text: 'Text-only post (no media attached)' }));
    }

    var shareBtn = (navigator.share) ? h('button', { type: 'button', class: 'v-btn small', text: 'Native Share', onclick: function () {
      var data = { title: post.title || '', text: [post.caption, post.tags].filter(Boolean).join('\n\n') };
      if (post.mediaUrl) data.url = post.mediaUrl;
      if (post.blob && navigator.canShare) {
        try {
          var f = new File([post.blob], post.fileName || (post.kind === 'video' ? 'clip.mp4' : 'photo.jpg'), { type: post.mime || post.blob.type || 'application/octet-stream' });
          if (navigator.canShare({ files: [f] })) data.files = [f];
        } catch (e) {}
      }
      navigator.share(data).catch(function () {});
    } }) : null;

    var topActions = h('div', { class: 'v-detail-actions' }, [
      post.blob ? h('button', { type: 'button', class: 'v-btn small primary', text: 'Download Media', onclick: function () { downloadBlob(post.blob, post.fileName || (post.title || 'post')); } }) : null,
      (!post.blob && post.driveFileId) ? h('button', { type: 'button', class: 'v-btn small primary', text: 'Download from Drive', onclick: function () {
        var sl = gdFindSlotByEmail(post.driveAccount);
        if (!sl) { toast('Connect Google Drive in Drive Cloud first.'); return; }
        toast('Downloading from Google Drive…');
        gdDownloadBlob(sl, post.driveFileId, post.mime).then(function (b) { downloadBlob(b, post.fileName || (post.title || 'post')); toast('Downloaded from Drive'); }).catch(function (e) { toast('Download failed: ' + (e && e.message || e)); });
      } }) : null,
      post.driveWebViewLink ? h('a', { class: 'v-btn small rp-alink', href: post.driveWebViewLink, target: '_blank', rel: 'noopener noreferrer', text: 'Open in Drive ↗' }) : null,
      shareBtn,
      h('button', { type: 'button', class: 'v-btn small', text: 'Copy Title', onclick: function () { copyText(post.title, 'Title'); } }),
      h('button', { type: 'button', class: 'v-btn small', text: 'Copy Caption', onclick: function () { copyText(post.caption, 'Caption'); } }),
      h('button', { type: 'button', class: 'v-btn small', text: 'Edit Draft', onclick: function () {
        if (ref) ref.close();
        rpDraft = rpClonePostToDraft(post, false);
        rpView.composerOpen = true;
        renderVault();
      } })
    ]);

    var relayBar = h('div', { class: 'rp-relay-bar' }, cfg.webhookUrl ? [
      h('div', { class: 'rp-relay-head' }, [
        h('b', { text: 'Remote Webhook Relay Connected' }),
        h('span', { class: 'rp-relay-url', text: cfg.webhookUrl })
      ]),
      h('div', { class: 'v-detail-actions', style: 'margin-bottom:4px' }, [
        (function () {
          var b = h('button', { type: 'button', class: 'v-btn small', text: 'Push Draft to Relay' });
          b.addEventListener('click', function () { rpPushWebhook(post, 'draft', cfg, relayStatus, b); });
          return b;
        })(),
        (function () {
          var b = h('button', { type: 'button', class: 'v-btn small primary', text: 'Push Post to Relay' });
          b.addEventListener('click', function () { rpPushWebhook(post, 'post', cfg, relayStatus, b); });
          return b;
        })(),
        h('button', { type: 'button', class: 'v-btn small', text: 'Connect Relay', onclick: rpStartRelayConnect }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Connections', onclick: function () { if (ref) ref.close(); rpOpenConnections(); } })
      ]),
      relayStatus
    ] : [
      h('div', { class: 'rp-relay-head' }, [
        h('span', { class: 'v-note', text: 'Using 1-Click Launchpad. Want direct Telegram Bot or Webhook / Cloud Run auto-posting?' }),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small primary', text: 'Connect Relay', onclick: rpStartRelayConnect }),
          h('button', { type: 'button', class: 'v-btn small', text: 'Configure Remote Relay', onclick: function () { if (ref) ref.close(); rpOpenConnections(); } })
        ])
      ])
    ]);

    var warnBanner = null;
    var hasPublic = (post.targets || []).some(function (id) { var f = rpFeedById(id, feeds); return f && f.publicFeed; });
    if (post.face === 'visible' && hasPublic) {
      warnBanner = h('div', { class: 'rp-warn', text: 'Face Visible warning: one or more public feeds are targeted below. Double-check before publishing publicly.' });
    }

    function drawRows() {
      var fresh = state.posts.filter(function (x) { return x.id === postId; })[0] || post;
      post = fresh;
      rowsWrap.textContent = '';
      var ids = post.targets || [];
      if (!ids.length) {
        rowsWrap.appendChild(h('div', { class: 'v-empty' }, [h('b', { text: 'No target feeds selected' }), 'Edit this draft and pick one or more feeds from your Public Hub.']));
        return;
      }
      ids.forEach(function (id) {
        var feed = rpFeedById(id, feeds);
        if (!feed) return;
        var pkt = rpBuildPacket(post, feed);
        var fs = (post.feedStatus && post.feedStatus[id]) || { state: 'pending' };
        var modeLabel = feed.id === 'x' ? 'Pre-filled Composer' : ((feed.id === 'telegramlounge' || feed.id === 'telegram') && cfg.tgToken ? 'Direct Bot API Ready' : (feed.mode === 'hub' ? 'Link Hub' : 'Creator Studio'));
        var statusLabel = fs.state === 'posted' ? ('Posted' + (fs.at ? ' · ' + rpFmtDateTime(fs.at) : '')) : (fs.state === 'drafted' ? 'Drafted' : 'Pending');

        var tgBtn = ((feed.id === 'telegramlounge' || feed.id === 'telegram') && cfg.tgToken)
          ? (function () {
              var b = h('button', { type: 'button', class: 'v-btn small primary', text: 'Send via Telegram Bot' });
              b.addEventListener('click', function () {
                rpSendTelegram(post, feed, cfg, b).then(function () { drawRows(); });
              });
              return b;
            })()
          : null;

        var openBtn = h('button', { type: 'button', class: 'v-btn small' + (tgBtn ? '' : ' primary'), text: feed.id === 'x' ? 'Open Pre-filled X Post ↗' : 'Copy & Open Upload ↗', onclick: function () {
          var clip = feed.tagStyle === 'comma' ? (pkt.body || pkt.title) : (pkt.body || pkt.title);
          if (clip) copyText(clip, feed.platform + ' text');
          if (pkt.launchUrl) window.open(pkt.launchUrl, '_blank', 'noopener,noreferrer');
        } });

        var draftBtn = h('button', { type: 'button', class: 'v-btn small' + (fs.state === 'drafted' ? ' rp-on-draft' : ''), text: fs.state === 'drafted' ? 'Drafted ✓' : 'Mark Drafted', onclick: function () {
          rpSetFeedState(post.id, id, fs.state === 'drafted' ? 'pending' : 'drafted').then(drawRows);
        } });
        var postedBtn = h('button', { type: 'button', class: 'v-btn small' + (fs.state === 'posted' ? ' rp-on-posted' : ''), text: fs.state === 'posted' ? 'Posted ✓' : 'Mark Posted', onclick: function () {
          var next = fs.state === 'posted' ? 'pending' : 'posted';
          rpSetFeedState(post.id, id, next).then(function () {
            if (next === 'posted') toast(feed.platform + ' marked Posted · Status & Insights synced');
            drawRows();
          });
        } });

        var previewLines = [];
        if (pkt.title && feed.tagStyle === 'comma') previewLines.push(h('div', { class: 'rp-pv-line' }, [h('b', { text: 'Title: ' }), pkt.title]));
        if (pkt.body) previewLines.push(h('div', { class: 'rp-pv-body', text: pkt.body }));
        if (pkt.tags && feed.tagStyle === 'comma') previewLines.push(h('div', { class: 'rp-pv-line' }, [h('b', { text: 'Tags: ' }), pkt.tags]));
        if (feed.maxChars > 0) previewLines.push(h('div', { class: 'rp-char' + (pkt.overLimit ? ' over' : ''), text: pkt.charCount + ' / ' + feed.maxChars + ' chars' + (pkt.overLimit ? ' (over limit — trim in Edit)' : '') }));

        rowsWrap.appendChild(h('div', { class: 'rp-lrow rp-st-' + fs.state }, [
          h('div', { class: 'rp-lrow-head' }, [
            h('div', { class: 'rp-lrow-id' }, [
              h('b', { text: feed.platform }),
              feed.handle ? h('span', { class: 'rp-lrow-handle', text: feed.handle }) : null,
              h('span', { class: 'rp-mode-pill', text: modeLabel })
            ]),
            h('span', { class: 'rp-fstat rp-fstat-' + fs.state, text: statusLabel })
          ]),
          h('div', { class: 'rp-lrow-hint', text: feed.hint }),
          previewLines.length ? h('div', { class: 'rp-pv' }, previewLines) : null,
          h('div', { class: 'rp-lrow-actions' }, [
            tgBtn,
            openBtn,
            feed.tagStyle === 'comma' && pkt.title ? h('button', { type: 'button', class: 'v-btn small', text: 'Copy Title', onclick: function () { copyText(pkt.title, feed.platform + ' title'); } }) : null,
            pkt.tags ? h('button', { type: 'button', class: 'v-btn small', text: 'Copy Tags', onclick: function () { copyText(pkt.tags, feed.platform + ' tags'); } }) : null,
            feed.profileUrl && feed.profileUrl !== feed.uploadUrl ? h('a', { class: 'v-btn small rp-alink', href: feed.profileUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Profile ↗' }) : null,
            draftBtn,
            postedBtn
          ])
        ]));
      });
    }
    drawRows();

    var nodes = [mediaBox, warnBanner, topActions, relayBar, h('div', { class: 'v-label', style: 'margin:12px 0 8px', text: 'Target Feeds (' + (post.targets || []).length + ')' }), rowsWrap];
    ref = openSheet('Dispatch Launchpad · ' + (post.title || 'Post'), nodes, { wide: true });
  }

  /* ---------- Export / Import Remote Post Queue ---------- */
  function rpExportQueue() {
    var out = { format: 'kaidagod_remote_posts', version: 1, exported: new Date().toISOString(), posts: [] };
    var chain = Promise.resolve();
    state.posts.forEach(function (p) {
      chain = chain.then(function () {
        var rec = {};
        Object.keys(p).forEach(function (k) { if (k !== 'blob' && k !== 'thumb') rec[k] = p[k]; });
        if (p.thumb) return blobToDataURL(p.thumb).then(function (d) { rec.thumbData = d; out.posts.push(rec); });
        out.posts.push(rec);
      });
    });
    chain.then(function () {
      downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), 'remote-posts-' + stamp() + '.json');
      toast('Remote Post queue exported');
    });
  }
  function rpImportQueue(file) {
    file.text().then(function (txt) {
      var d = JSON.parse(txt);
      if (!d || d.format !== 'kaidagod_remote_posts' || !Array.isArray(d.posts)) throw new Error('Not a Remote Post queue export file.');
      var incoming = d.posts.filter(function (p) { return p && p.id; }).map(function (r) {
        var p = {};
        Object.keys(r).forEach(function (k) { if (k !== 'thumbData') p[k] = r[k]; });
        p.thumb = r.thumbData ? dataURLToBlob(r.thumbData) : null;
        p.blob = null;
        return p;
      });
      return tx('posts', 'readwrite', function (t) { incoming.forEach(function (p) { t.objectStore('posts').put(p); }); })
        .then(loadAll)
        .then(function () { renderVault(); toast('Imported ' + incoming.length + (incoming.length === 1 ? ' post' : ' posts')); });
    }).catch(function (e) { toast('Import failed: ' + (e && e.message || e)); });
  }

  /* ---------- Render Remote Post Tab ---------- */
  function renderPostTab(root) {
    rpClearTempUrls();
    var d = rpEnsureDraft();
    var feeds = rpAllFeeds();
    var cfg = rpCfgLoad();
    root.appendChild(vaultRevealActiveTab(vaultTopBar('post')));

    var draftsN = state.posts.filter(function (p) { return p.status === 'Draft'; }).length;
    var queuedN = state.posts.filter(function (p) { return p.status === 'Queued'; }).length;
    var postedN = state.posts.filter(function (p) { return p.status === 'Posted'; }).length;
    var connCount = (cfg.tgToken ? 1 : 0) + (cfg.webhookUrl ? 1 : 0);

    var stats = h('div', { class: 'v-stats rp-stats' }, [
      stat(state.posts.length, 'Total Posts'),
      stat(draftsN, 'Drafts'),
      stat(queuedN, 'Queued / Ready', true),
      stat(postedN, 'Posted'),
      stat(connCount ? (connCount + ' Live') : 'Launchpad', 'Remote Relay')
    ]);

    var importInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
    importInput.addEventListener('change', function () { if (importInput.files && importInput.files[0]) rpImportQueue(importInput.files[0]); importInput.value = ''; });

    var headerActions = h('div', { class: 'v-actions' }, [
      h('button', { type: 'button', class: 'v-btn small primary', text: '+ New Draft', onclick: function () { rpDraft = rpEmptyDraft(); rpView.composerOpen = true; renderVault(); } }),
      h('button', { type: 'button', class: 'v-btn small', text: 'From Catalog', onclick: rpOpenCatalogPicker }),
      h('button', { type: 'button', class: 'v-btn small', text: connCount ? ('Connections (' + connCount + ')') : 'Remote Connections', onclick: rpOpenConnections }),
      h('button', { type: 'button', class: 'v-btn small', text: 'Connect Relay', onclick: rpStartRelayConnect }),
      h('button', { type: 'button', class: 'v-btn small', text: 'Export', onclick: rpExportQueue }),
      h('button', { type: 'button', class: 'v-btn small', text: 'Import', onclick: function () { importInput.click(); } }),
      importInput
    ]);

    /* ---- Composer Panel ---- */
    var composerBody = h('div', { class: 'rp-comp-body', hidden: !rpView.composerOpen });
    var toggleBtn = h('button', { type: 'button', class: 'v-btn small', text: rpView.composerOpen ? 'Collapse' : 'Expand Composer', onclick: function () {
      rpView.composerOpen = !rpView.composerOpen;
      composerBody.hidden = !rpView.composerOpen;
      toggleBtn.textContent = rpView.composerOpen ? 'Collapse' : 'Expand Composer';
    } });

    // Media upload zone
    var fileIn = h('input', { type: 'file', accept: 'image/*,video/*', style: 'display:none' });
    var mediaPrev = h('div', { class: 'rp-media-prev' });
    function paintMediaPrev() {
      mediaPrev.textContent = '';
      if (d.blob || d.driveFileId) {
        var u = (d.thumb || d.blob) ? rpTempUrl(d.thumb || d.blob) : null;
        var visual = u && !(d.kind === 'video' && !d.thumb)
          ? h('img', { src: u, alt: '' })
          : h('div', { class: 'rp-media-ph', text: d.kind === 'video' ? '▶ VIDEO' : '☁ DRIVE' });
        var infoLines = [
          h('b', { text: d.fileName || (d.kind === 'video' ? 'Video Clip' : 'Photo') }),
          h('div', { class: 'rp-media-meta', text: [d.kind === 'video' ? 'Video' : 'Photo', d.size ? fmtBytes(d.size) : '', d.duration ? rpFmtDuration(d.duration) : '', d.driveFileId ? ('☁ Drive · ' + (d.driveAccount || 'Cloud')) : 'Local Browser'].filter(Boolean).join(' · ') })
        ];
        if (d.duration > 0) {
          var durHint = d.duration >= 300 ? '5+ min monetizable length (xHamster / Pornhub / xVideos)' : (d.duration >= 35 && d.duration <= 65 ? 'Ideal 40–60s RedGifs warm-up length' : 'Short teaser / vertical clip length');
          infoLines.push(h('div', { class: 'rp-media-tip', text: durHint }));
        }
        mediaPrev.appendChild(h('div', { class: 'rp-media-attached' }, [
          visual,
          h('div', { class: 'rp-media-info' }, infoLines),
          h('button', { type: 'button', class: 'v-btn small danger', text: 'Remove', onclick: function () {
            d.blob = null; d.thumb = null; d.fileName = ''; d.mime = ''; d.size = 0; d.duration = 0; d.driveFileId = ''; d.driveAccount = ''; d.driveSlot = ''; d.driveWebViewLink = ''; d.driveSize = 0; d.kind = d.mediaUrl ? 'link' : 'none'; d.catalogItemId = null;
            paintMediaPrev();
          } })
        ]));
      }
    }
    function attachFile(file) {
      if (!file) return;
      d.blob = file;
      d.driveFileId = ''; d.driveAccount = ''; d.driveSlot = ''; d.driveWebViewLink = ''; d.driveSize = 0;
      d.fileName = file.name || '';
      d.mime = file.type || '';
      d.size = file.size || 0;
      d.kind = /^video\//.test(file.type) ? 'video' : 'image';
      d.catalogItemId = null;
      if (!d.title) d.title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      Promise.all([
        makeThumb(file).catch(function () { return null; }),
        d.kind === 'video' ? videoInfo(file).catch(function () { return { duration: 0 }; }) : Promise.resolve({ duration: 0 })
      ]).then(function (res) {
        d.thumb = res[0];
        d.duration = (res[1] && res[1].duration) || 0;
        if (titleIn && !titleIn.value && d.title) titleIn.value = d.title;
        paintMediaPrev();
        toast('Media attached to post');
      });
    }
    fileIn.addEventListener('change', function () { if (fileIn.files && fileIn.files[0]) attachFile(fileIn.files[0]); fileIn.value = ''; });
    var drop = h('div', { class: 'v-drop rp-drop' }, [
      h('p', { text: 'Upload a photo/video clip, pull from Catalog & Archive, or import straight from your 10 TB Google Drive.' }),
      h('div', { class: 'v-actions', style: 'justify-content:center' }, [
        h('button', { type: 'button', class: 'v-btn small primary', text: 'Upload Photo / Video', onclick: function () { fileIn.click(); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Pick from Catalog', onclick: rpOpenCatalogPicker }),
        h('button', { type: 'button', class: 'v-btn small', text: '☁ Import from Drive', onclick: function () { gdOpenDrivePicker(); } })
      ]),
      fileIn
    ]);
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) attachFile(e.dataTransfer.files[0]); });
    paintMediaPrev();

    // Form fields
    var titleIn = textInput(d.title, 'Post / Video title (used for xHamster, Pornhub, xVideos, Patreon…)');
    var captionIn = textarea(d.caption, 'Write your post caption or description…');
    var tagsIn = textInput(d.tags, 'thong, pantyboy, ebony, locsdown, bootyout');
    var mediaUrlIn = textInput(d.mediaUrl, 'Optional link (e.g. RedGifs teaser URL or clip link)', 'url');
    var schedIn = h('input', { type: 'datetime-local', class: 'st-in', value: d.scheduledFor || '' });
    var promoCheck = h('input', { type: 'checkbox', checked: !!d.appendCrossPromo });
    var xCounter = h('div', { class: 'rp-xcount' });
    var guardBox = h('div', { class: 'rp-guards' });
    var overridesBox = h('div', { class: 'rp-overrides' });

    function refreshLiveHints() {
      var xFeed = rpFeedById('x', feeds);
      if (xFeed) {
        var xp = rpBuildPacket(d, xFeed);
        xCounter.textContent = 'X preview length: ' + xp.charCount + ' / 280 chars' + (xp.overLimit ? ' (over limit)' : '');
        xCounter.className = 'rp-xcount' + (xp.overLimit ? ' over' : '');
      }
      guardBox.textContent = '';
      var hasPublic = (d.targets || []).some(function (id) { var f = rpFeedById(id, feeds); return f && f.publicFeed; });
      if (d.face === 'visible' && hasPublic) {
        guardBox.appendChild(h('div', { class: 'rp-warn', text: 'Face Visible guardrail: public feeds are selected. Switch to "Fan & VIP" or keep faceless for public posts.' }));
      }
      if (d.toy && (d.targets || []).indexOf('x') >= 0) {
        guardBox.appendChild(h('div', { class: 'rp-tip', text: TOY_NOTE }));
      }
    }

    titleIn.addEventListener('input', function () { d.title = titleIn.value; refreshLiveHints(); });
    captionIn.addEventListener('input', function () { d.caption = captionIn.value; refreshLiveHints(); });
    tagsIn.addEventListener('input', function () { d.tags = tagsIn.value; refreshLiveHints(); });
    mediaUrlIn.addEventListener('input', function () { d.mediaUrl = mediaUrlIn.value; if (!d.blob) d.kind = d.mediaUrl.trim() ? 'link' : 'none'; refreshLiveHints(); });
    schedIn.addEventListener('input', function () { d.scheduledFor = schedIn.value; });
    promoCheck.addEventListener('change', function () { d.appendCrossPromo = !!promoCheck.checked; refreshLiveHints(); });

    var faceSeg = segmented([
      { value: 'faceless', label: 'Faceless (Public-Safe)', tone: 'safe' },
      { value: 'visible', label: 'Face Visible (Private/VIP)', tone: 'visible' }
    ], d.face || 'faceless', function (v) { d.face = v; refreshLiveHints(); }, 'face');
    var toySeg = segmented([
      { value: 'no', label: 'No Toy' },
      { value: 'yes', label: 'With Toy' }
    ], d.toy ? 'yes' : 'no', function (v) { d.toy = v === 'yes'; refreshLiveHints(); });

    // Target feeds selector (all 22 Public Hub feeds + custom profiles, grouped)
    var targetsWrap = h('div', { class: 'rp-targets' });
    var selCountEl = h('span', { class: 'rp-selcount' });
    function paintOverrides() {
      overridesBox.textContent = '';
      if (!(d.targets || []).length) return;
      var det = h('details', { class: 'rp-details' }, [
        h('summary', { text: 'Per-Feed Custom Overrides (' + d.targets.length + ' selected · optional)' })
      ]);
      var grid = h('div', { class: 'rp-ov-grid' });
      d.targets.forEach(function (id) {
        var f = rpFeedById(id, feeds);
        if (!f) return;
        var ov = (d.overrides && d.overrides[id]) || {};
        var ovCap = h('textarea', { class: 'st-in rp-ov-ta', rows: '2', placeholder: 'Custom caption for ' + f.platform + ' (leave blank to use master caption)' });
        ovCap.value = ov.caption || '';
        ovCap.addEventListener('input', function () {
          if (!d.overrides) d.overrides = {};
          if (!d.overrides[id]) d.overrides[id] = {};
          d.overrides[id].caption = ovCap.value;
          refreshLiveHints();
        });
        var ovTitle = h('input', { type: 'text', class: 'st-in', placeholder: 'Custom title for ' + f.platform + ' (optional)', value: ov.title || '' });
        ovTitle.addEventListener('input', function () {
          if (!d.overrides) d.overrides = {};
          if (!d.overrides[id]) d.overrides[id] = {};
          d.overrides[id].title = ovTitle.value;
        });
        grid.appendChild(h('div', { class: 'rp-ov-card' }, [
          h('div', { class: 'rp-ov-head' }, [h('b', { text: f.platform }), h('span', { text: f.handle || f.category })]),
          f.tagStyle === 'comma' ? ovTitle : null,
          ovCap
        ]));
      });
      det.appendChild(grid);
      overridesBox.appendChild(det);
    }
    function paintTargets() {
      targetsWrap.textContent = '';
      selCountEl.textContent = (d.targets || []).length + ' of ' + feeds.length + ' feeds selected';
      var groups = {};
      feeds.forEach(function (f) {
        var cat = f.category || 'Custom';
        if (!groups[cat]) groups[cat] = [];
        groups[cat].push(f);
      });
      var cats = RP_CAT_ORDER.filter(function (c) { return groups[c] && groups[c].length; });
      Object.keys(groups).forEach(function (c) { if (cats.indexOf(c) < 0) cats.push(c); });
      cats.forEach(function (cat) {
        var chips = h('div', { class: 'v-chips' });
        groups[cat].forEach(function (f) {
          var on = (d.targets || []).indexOf(f.id) >= 0;
          var badge = f.id === 'x' ? ' ✦' : ((f.id === 'telegramlounge' || f.id === 'telegram') && cfg.tgToken ? ' ⚡' : '');
          chips.appendChild(h('button', { type: 'button', class: 'v-chip rp-fchip' + (on ? ' on' : ''), title: f.hint, text: f.platform + badge, onclick: function () {
            var idx = d.targets.indexOf(f.id);
            if (idx >= 0) d.targets.splice(idx, 1); else d.targets.push(f.id);
            paintTargets();
            paintOverrides();
            refreshLiveHints();
          } }));
        });
        targetsWrap.appendChild(h('div', { class: 'rp-tgroup' }, [
          h('div', { class: 'rp-tgroup-lbl', text: cat }),
          chips
        ]));
      });
    }
    var presetRow = h('div', { class: 'v-frow rp-presets' }, [h('span', { class: 'v-flabel', text: 'Presets' })].concat(
      RP_PRESETS.map(function (pr) {
        return h('button', { type: 'button', class: 'v-chip', text: pr.label, onclick: function () {
          d.targets = pr.ids.filter(function (id) { return !!rpFeedById(id, feeds); });
          paintTargets(); paintOverrides(); refreshLiveHints();
        } });
      }),
      [
        h('button', { type: 'button', class: 'v-chip', text: 'All ' + feeds.length, onclick: function () { d.targets = feeds.map(function (f) { return f.id; }); paintTargets(); paintOverrides(); refreshLiveHints(); } }),
        h('button', { type: 'button', class: 'v-chip manage', text: 'Clear', onclick: function () { d.targets = []; paintTargets(); paintOverrides(); refreshLiveHints(); } })
      ]
    ));
    paintTargets();
    paintOverrides();
    refreshLiveHints();

    composerBody.appendChild(drop);
    composerBody.appendChild(mediaPrev);
    composerBody.appendChild(h('div', { class: 'v-row2' }, [
      field('Title / Video Title', titleIn),
      field('Media or Teaser Link (Optional)', mediaUrlIn)
    ]));
    composerBody.appendChild(field('Caption / Description', captionIn));
    composerBody.appendChild(h('div', { class: 'rp-cap-bar' }, [
      h('label', { class: 'rp-check' }, [promoCheck, h('span', { text: 'Append RedGifs + AllMyLinks cross-promo' })]),
      xCounter
    ]));
    composerBody.appendChild(h('div', { class: 'v-row2' }, [
      field('Tags / Hashtags (comma separated)', tagsIn),
      field('Target Schedule (Optional)', schedIn)
    ]));
    composerBody.appendChild(h('div', { class: 'v-row2' }, [
      field('Face Visibility', faceSeg),
      field('Toy Included', toySeg)
    ]));
    composerBody.appendChild(guardBox);
    composerBody.appendChild(h('div', { class: 'rp-targets-head' }, [
      h('span', { class: 'v-label', text: 'Target Feeds (from Public Hub)' }),
      selCountEl
    ]));
    composerBody.appendChild(presetRow);
    composerBody.appendChild(targetsWrap);
    composerBody.appendChild(overridesBox);
    composerBody.appendChild(h('div', { class: 'rp-comp-actions' }, [
      h('button', { type: 'button', class: 'v-btn', text: 'Save Draft', onclick: function () { rpSaveDraft('Draft', false); } }),
      h('button', { type: 'button', class: 'v-btn', text: 'Save to Queue', onclick: function () { rpSaveDraft('Queued', false); } }),
      h('button', { type: 'button', class: 'v-btn primary', text: 'Save & Open Launchpad', onclick: function () { rpSaveDraft(d.status === 'Posted' ? 'Posted' : 'Queued', true); } }),
      d.id ? h('button', { type: 'button', class: 'v-btn small', text: 'Cancel Edit', onclick: function () { rpDraft = rpEmptyDraft(); renderVault(); } }) : null
    ]));

    var composer = h('section', { class: 'rp-composer', 'aria-label': 'Post Composer' }, [
      h('div', { class: 'rp-comp-head' }, [
        h('div', {}, [
          h('h3', { text: d.id ? ('Editing: ' + (d.title || 'Draft')) : 'Compose New Post / Draft' }),
          h('div', { class: 'v-sub', text: 'Write once, tailor per platform, then launch uploads or push via Telegram Bot / Webhook' })
        ]),
        toggleBtn
      ]),
      composerBody
    ]);

    /* ---- Queue & Drafts List ---- */
    var search = h('input', { class: 'v-search st-search', type: 'search', placeholder: 'Search drafts, titles, captions, tags, feeds…', value: rpView.q, 'aria-label': 'Search posts' });
    var filterChips = h('div', { class: 'v-frow st-chips' });
    var countEl = h('div', { class: 'v-count' });
    var listEl = h('div', { class: 'rp-queue-list' });

    function drawFilterChips() {
      filterChips.textContent = '';
      ['All', 'Draft', 'Queued', 'Posted'].forEach(function (st) {
        var n = st === 'All' ? state.posts.length : state.posts.filter(function (p) { return p.status === st; }).length;
        filterChips.appendChild(h('button', { type: 'button', class: 'v-chip' + (rpView.filter === st ? ' on' : ''), text: st + ' (' + n + ')', onclick: function () {
          rpView.filter = st;
          drawFilterChips();
          drawPostList();
        } }));
      });
    }
    function drawPostList() {
      listEl.textContent = '';
      var q = rpView.q.trim().toLowerCase();
      var shown = state.posts.filter(function (p) {
        if (rpView.filter !== 'All' && p.status !== rpView.filter) return false;
        if (!q) return true;
        var feedNames = (p.targets || []).map(function (id) { var f = rpFeedById(id, feeds); return f ? f.platform : id; }).join(' ');
        return [p.title, p.caption, p.tags, p.status, feedNames].join(' ').toLowerCase().indexOf(q) >= 0;
      });
      countEl.textContent = shown.length + ' of ' + state.posts.length + (state.posts.length === 1 ? ' post' : ' posts');
      if (!shown.length) {
        listEl.appendChild(h('div', { class: 'v-empty' }, [
          h('b', { text: state.posts.length ? 'No posts match this filter' : 'No drafts or queued posts yet' }),
          state.posts.length ? 'Try another filter or clear the search.' : 'Compose a post above (or tap "From Catalog") and save it as a Draft or open the Launchpad.'
        ]));
        return;
      }
      shown.forEach(function (p) {
        var thumb = h('div', { class: 'rp-pthumb' });
        var t = p.thumb || (p.kind === 'image' ? p.blob : null);
        if (t) thumb.appendChild(h('img', { src: urlFor(p, p.thumb ? 'thumb' : 'full'), alt: '', loading: 'lazy' }));
        else thumb.appendChild(h('span', { text: p.kind === 'video' ? '▶' : (p.kind === 'link' ? 'LINK' : 'TEXT') }));

        var targetPills = (p.targets || []).map(function (id) {
          var f = rpFeedById(id, feeds);
          var label = f ? f.platform : id;
          var st = (p.feedStatus && p.feedStatus[id] && p.feedStatus[id].state) || 'pending';
          var mark = st === 'posted' ? ' ✓' : (st === 'drafted' ? ' · Draft' : '');
          return h('span', { class: 'v-pill rp-tpill rp-tpill-' + st, text: label + mark });
        });

        var postedCnt = (p.targets || []).filter(function (id) { return p.feedStatus && p.feedStatus[id] && p.feedStatus[id].state === 'posted'; }).length;
        var progText = (p.targets || []).length ? (postedCnt + '/' + p.targets.length + ' posted') : 'No feeds selected';

        var delBtn = h('button', { type: 'button', class: 'v-btn small danger', text: 'Delete', onclick: function () {
          if (delBtn.dataset.confirm !== '1') { delBtn.dataset.confirm = '1'; delBtn.textContent = 'Confirm?'; setTimeout(function () { delBtn.dataset.confirm = ''; delBtn.textContent = 'Delete'; }, 3000); return; }
          del('posts', p.id).then(function () {
            dropUrls(p.id);
            if (rpDraft && rpDraft.id === p.id) rpDraft = rpEmptyDraft();
            return loadAll();
          }).then(function () { renderVault(); toast('Post deleted'); });
        } });

        listEl.appendChild(h('article', { class: 'rp-pcard' + (rpDraft && rpDraft.id === p.id ? ' editing' : '') }, [
          thumb,
          h('div', { class: 'rp-pbody' }, [
            h('div', { class: 'rp-phead' }, [
              h('b', { text: p.title || 'Untitled Post' }),
              h('span', { class: 'rp-pstatus rp-pstatus-' + (p.status || 'Draft').toLowerCase(), text: p.status || 'Draft' }),
              h('span', { class: 'v-face ' + (p.face === 'visible' ? 'visible' : 'safe'), text: p.face === 'visible' ? 'Face Visible' : 'Faceless' })
            ]),
            p.caption ? h('div', { class: 'rp-pcap', text: p.caption }) : null,
            h('div', { class: 'rp-pmeta', text: [progText, p.scheduledFor ? ('Target: ' + rpFmtDateTime(p.scheduledFor)) : '', p.updated ? ('Updated ' + rpFmtDateTime(p.updated)) : ''].filter(Boolean).join(' · ') }),
            targetPills.length ? h('div', { class: 'v-pills' }, targetPills) : null,
            h('div', { class: 'rp-pactions' }, [
              h('button', { type: 'button', class: 'v-btn small primary', text: 'Launch & Post', onclick: function () { rpOpenLaunchpad(p.id); } }),
              h('button', { type: 'button', class: 'v-btn small', text: 'Edit', onclick: function () { rpDraft = rpClonePostToDraft(p, false); rpView.composerOpen = true; renderVault(); root.scrollTop = 0; } }),
              h('button', { type: 'button', class: 'v-btn small', text: 'Duplicate', onclick: function () { rpDraft = rpClonePostToDraft(p, true); rpView.composerOpen = true; renderVault(); root.scrollTop = 0; toast('Duplicated into composer'); } }),
              delBtn
            ])
          ])
        ]));
      });
    }
    search.addEventListener('input', function () { rpView.q = search.value; drawPostList(); });
    drawFilterChips();
    drawPostList();

    /* ---- Quick Direct Feed Launchpad (all 22 Public Hub feeds always 1 tap away) ---- */
    var quickFeeds = h('details', { class: 'rp-details rp-quickfeeds' }, [
      h('summary', { text: 'Direct Upload & Studio Links · All ' + feeds.length + ' Public Hub Feeds' }),
      h('div', { class: 'rp-qf-grid' }, feeds.map(function (f) {
        return h('div', { class: 'rp-qf-card' }, [
          h('div', { class: 'rp-qf-top' }, [
            h('b', { text: f.platform }),
            h('span', { class: 'rp-qf-cat', text: f.category })
          ]),
          h('div', { class: 'rp-qf-handle', text: f.handle || '—' }),
          h('div', { class: 'rp-qf-hint', text: f.hint }),
          h('div', { class: 'rp-qf-links' }, [
            f.uploadUrl ? h('a', { class: 'v-btn small primary rp-alink', href: f.uploadUrl, target: '_blank', rel: 'noopener noreferrer', text: f.mode === 'hub' ? 'Open Hub ↗' : 'Upload / Post ↗' }) : null,
            f.profileUrl && f.profileUrl !== f.uploadUrl ? h('a', { class: 'v-btn small rp-alink', href: f.profileUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Profile ↗' }) : null
          ])
        ]);
      }))
    ]);

    root.appendChild(h('main', { class: 'v-main rp-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [
          h('h2', { text: 'Remote Post' }),
          h('div', { class: 'v-sub', text: 'Upload, draft, queue & dispatch to all ' + feeds.length + ' Public Hub feeds · Private' })
        ]),
        headerActions
      ]),
      stats,
      composer,
      h('section', { class: 'rp-queue-sec', 'aria-label': 'Drafts and Queue' }, [
        h('div', { class: 'rp-queue-head' }, [
          h('h3', { text: 'Drafts, Queue & Post History' }),
          search
        ]),
        filterChips,
        countEl,
        listEl
      ]),
      quickFeeds,
      h('p', { class: 'v-note', style: 'margin-top:16px', text: 'Private · drafts & uploaded media stay in this browser (IndexedDB). Marking a feed Posted automatically updates its Last Posted date in Status & Insights.' })
    ]));
  }

  /* ---------- Google Drive 10 TB Cloud Storage, Sync, Import & Export ---------- */
  var GD_CFG_KEY = 'kaidagod_vault_drive_v1';
  var GD_TOK_KEY = 'kaidagod_vault_drive_tok_v1';
  var GD_SCOPE = 'https://www.googleapis.com/auth/drive';
  var GD_DEFAULT_VAULT_ID = '19MwcaP21lNaIBL7ezdvrcrnizhZU966Q';
  var GD_DEFAULT_POSTING_ID = '1HZfJRmnL7Sk8vAp6E9lIJgPp5WGhDKkt';
  var GD_CHUNK = 8 * 1024 * 1024; // 8 MB (multiple of 256 KB per Drive Resumable Upload spec)
  var GD_SLOTS = [
    { key: 'emperor', label: 'Emperor Drive (5 TB)', defaultEmail: 'kaidagodemperor@gmail.com' },
    { key: 'studio',  label: 'Studio Drive (5 TB)',  defaultEmail: 'kaidagodstudio26@gmail.com' }
  ];

  var gdState = {
    gisPromise: null,
    browseSlot: 'emperor',
    folderId: GD_DEFAULT_VAULT_ID,
    folderName: '01_Media_Vault',
    crumbs: [{ id: GD_DEFAULT_VAULT_ID, name: '01_Media_Vault' }],
    mode: 'folder', // 'folder' | 'shared' | 'search'
    mediaFilter: 'all', // 'all' | 'video' | 'image' | 'folder'
    q: '',
    files: [],
    loading: false,
    err: '',
    selected: {},
    busy: false
  };

  function gdDefaultCfg() {
    return {
      clientId: '',
      routing: 'auto', // 'auto' | 'emperor' | 'studio'
      rootFolderId: GD_DEFAULT_VAULT_ID,
      postingFolderId: GD_DEFAULT_POSTING_ID,
      autoOffloadOnAdd: true,
      syncFileId: '',
      syncSlot: '',
      lastSyncAt: null,
      accounts: {
        emperor: { email: 'kaidagodemperor@gmail.com', name: '', quota: null },
        studio:  { email: 'kaidagodstudio26@gmail.com', name: '', quota: null }
      }
    };
  }
  function gdCfgLoad() {
    var base = gdDefaultCfg();
    try {
      var raw = JSON.parse(localStorage.getItem(GD_CFG_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        Object.assign(base, raw);
        base.accounts = Object.assign(gdDefaultCfg().accounts, raw.accounts || {});
        GD_SLOTS.forEach(function (s) {
          base.accounts[s.key] = Object.assign({ email: s.defaultEmail, name: '', quota: null }, base.accounts[s.key] || {});
        });
      }
    } catch (e) {}
    return base;
  }
  function gdCfgSave(cfg) {
    try { localStorage.setItem(GD_CFG_KEY, JSON.stringify(cfg)); } catch (e) { toast('Could not save Drive settings'); }
  }
  function gdTokensLoad() {
    try { return JSON.parse(sessionStorage.getItem(GD_TOK_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function gdTokensSave(map) {
    try { sessionStorage.setItem(GD_TOK_KEY, JSON.stringify(map)); } catch (e) {}
  }
  function gdActiveToken(slot) {
    var map = gdTokensLoad();
    var rec = map[slot];
    if (!rec || !rec.accessToken) return null;
    if (rec.expiresAt && Date.now() > rec.expiresAt - 60000) return null;
    return rec.accessToken;
  }
  function gdConnectedSlots() {
    return GD_SLOTS.map(function (s) { return s.key; }).filter(function (k) { return !!gdActiveToken(k); });
  }
  function gdSlotEmail(slot, cfg) {
    var c = cfg || gdCfgLoad();
    return (c.accounts && c.accounts[slot] && c.accounts[slot].email) || (slot === 'studio' ? 'kaidagodstudio26@gmail.com' : 'kaidagodemperor@gmail.com');
  }
  function gdSlotFreeBytes(slot, cfg) {
    var c = cfg || gdCfgLoad();
    var q = c.accounts && c.accounts[slot] && c.accounts[slot].quota;
    if (!q || !q.limit) return 0;
    return Math.max(0, Number(q.limit) - Number(q.usage || 0));
  }
  function gdPickSlot(preferredSlot) {
    var cfg = gdCfgLoad();
    var live = gdConnectedSlots();
    if (!live.length) return null;
    if (preferredSlot && live.indexOf(preferredSlot) >= 0) return preferredSlot;
    if (cfg.routing && cfg.routing !== 'auto' && live.indexOf(cfg.routing) >= 0) return cfg.routing;
    if (live.length === 1) return live[0];
    // Auto route to whichever connected 5 TB account has the most free space
    return gdSlotFreeBytes('studio', cfg) > gdSlotFreeBytes('emperor', cfg) ? 'studio' : 'emperor';
  }
  function gdFindSlotByEmail(email) {
    if (!email) return gdPickSlot();
    var cfg = gdCfgLoad();
    var low = String(email).toLowerCase();
    for (var i = 0; i < GD_SLOTS.length; i++) {
      var k = GD_SLOTS[i].key;
      if (gdSlotEmail(k, cfg).toLowerCase() === low && gdActiveToken(k)) return k;
    }
    return gdPickSlot();
  }

  function gdLoadGIS() {
    if (window.google && window.google.accounts && window.google.accounts.oauth2) return Promise.resolve();
    if (gdState.gisPromise) return gdState.gisPromise;
    gdState.gisPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true; s.defer = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { gdState.gisPromise = null; reject(new Error('Could not load Google Sign-In script (check network or ad-blocker).')); };
      document.head.appendChild(s);
    });
    return gdState.gisPromise;
  }
  function gdFetch(slot, url, opts) {
    var tok = gdActiveToken(slot);
    if (!tok) return Promise.reject(new Error('Google Drive (' + gdSlotEmail(slot) + ') is not connected. Tap Connect in Drive Cloud.'));
    opts = Object.assign({}, opts || {});
    var headers = Object.assign({}, opts.headers || {}, { Authorization: 'Bearer ' + tok });
    opts.headers = headers;
    return fetch(url, opts).then(function (r) {
      if (r.status === 401) {
        var map = gdTokensLoad(); delete map[slot]; gdTokensSave(map);
        throw new Error('Google Drive session expired for ' + gdSlotEmail(slot) + '. Tap Connect to refresh.');
      }
      return r;
    });
  }
  function gdRefreshAbout(slot) {
    return gdFetch(slot, 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)')
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error((d && d.error && d.error.message) || ('HTTP ' + r.status)); return d; }); })
      .then(function (d) {
        var cfg = gdCfgLoad();
        if (!cfg.accounts[slot]) cfg.accounts[slot] = {};
        if (d.user && d.user.emailAddress) cfg.accounts[slot].email = d.user.emailAddress;
        if (d.user && d.user.displayName) cfg.accounts[slot].name = d.user.displayName;
        if (d.storageQuota) {
          cfg.accounts[slot].quota = {
            limit: Number(d.storageQuota.limit || 0),
            usage: Number(d.storageQuota.usage || 0),
            usageInDrive: Number(d.storageQuota.usageInDrive || 0),
            usageInDriveTrash: Number(d.storageQuota.usageInDriveTrash || 0),
            checkedAt: Date.now()
          };
        }
        gdCfgSave(cfg);
        return cfg.accounts[slot];
      });
  }
  function gdConnect(slot) {
    var cfg = gdCfgLoad();
    if (!cfg.clientId || !cfg.clientId.trim()) {
      toast('Paste your Google OAuth Web Client ID in Setup first.');
      return Promise.reject(new Error('Missing OAuth Client ID'));
    }
    var hint = gdSlotEmail(slot, cfg);
    return gdLoadGIS().then(function () {
      return new Promise(function (resolve, reject) {
        try {
          var tc = window.google.accounts.oauth2.initTokenClient({
            client_id: cfg.clientId.trim(),
            scope: GD_SCOPE,
            hint: hint,
            callback: function (resp) {
              if (resp && resp.error) { reject(new Error(resp.error_description || resp.error)); return; }
              if (!resp || !resp.access_token) { reject(new Error('No access token returned.')); return; }
              var map = gdTokensLoad();
              map[slot] = { accessToken: resp.access_token, expiresAt: Date.now() + (Number(resp.expires_in || 3600) * 1000) };
              gdTokensSave(map);
              resolve(resp.access_token);
            },
            error_callback: function (err) {
              reject(new Error((err && err.message) || 'Google sign-in popup closed or blocked.'));
            }
          });
          tc.requestAccessToken({ prompt: 'consent', login_hint: hint });
        } catch (e) { reject(e); }
      });
    }).then(function () {
      return gdRefreshAbout(slot);
    }).then(function (acct) {
      toast('Connected ' + (acct.email || hint));
      gdState.browseSlot = slot;
      if (state.vaultTab === 'drive') { renderVault(); gdBrowseLoad(); }
      return acct;
    }).catch(function (e) {
      toast('Drive connect failed: ' + (e && e.message || e));
      throw e;
    });
  }
  function gdDisconnect(slot) {
    var tok = gdActiveToken(slot);
    var map = gdTokensLoad();
    delete map[slot];
    gdTokensSave(map);
    if (tok && window.google && window.google.accounts && window.google.accounts.oauth2 && window.google.accounts.oauth2.revoke) {
      try { window.google.accounts.oauth2.revoke(tok, function () {}); } catch (e) {}
    }
    toast('Disconnected ' + gdSlotEmail(slot));
    if (state.vaultTab === 'drive') renderVault();
  }

  /* ---------- Drive Folder & Resumable Upload Helpers ---------- */
  function gdEscQ(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
  function gdEnsureFolder(slot, name, parentId) {
    var q = "mimeType='application/vnd.google-apps.folder' and trashed=false and name='" + gdEscQ(name) + "'";
    if (parentId) q += " and '" + gdEscQ(parentId) + "' in parents";
    var url = 'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)&q=' + encodeURIComponent(q);
    return gdFetch(slot, url).then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.files && d.files.length) return d.files[0].id;
      var meta = { name: name, mimeType: 'application/vnd.google-apps.folder' };
      if (parentId) meta.parents = [parentId];
      return gdFetch(slot, 'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(meta)
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j && j.error && j.error.message) || ('HTTP ' + r.status)); return j.id; }); });
    });
  }
  function gdUploadResumable(slot, blob, name, mime, parentId, onProgress, existingFileId) {
    var type = mime || (blob && blob.type) || 'application/octet-stream';
    var total = blob ? blob.size : 0;
    var meta = { name: name || 'vault-file' };
    if (!existingFileId && parentId) meta.parents = [parentId];
    var initUrl = existingFileId
      ? ('https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(existingFileId) + '?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,md5Checksum,webViewLink,thumbnailLink')
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,md5Checksum,webViewLink,thumbnailLink';
    return gdFetch(slot, initUrl, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': type,
        'X-Upload-Content-Length': String(total)
      },
      body: JSON.stringify(meta)
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error('Upload init failed (HTTP ' + r.status + '): ' + t.slice(0, 140)); });
      var loc = r.headers.get('Location') || r.headers.get('location');
      if (!loc) throw new Error('Google Drive did not return a resumable upload session URL.');
      if (total === 0) {
        return fetch(loc, { method: 'PUT', headers: { 'Content-Type': type }, body: blob }).then(function (u) { return u.json(); });
      }
      var offset = 0;
      function sendNext() {
        var end = Math.min(offset + GD_CHUNK, total);
        var slice = blob.slice(offset, end);
        var hdrs = { 'Content-Type': type, 'Content-Range': 'bytes ' + offset + '-' + (end - 1) + '/' + total };
        return fetch(loc, { method: 'PUT', headers: hdrs, body: slice }).then(function (res) {
          if (res.status === 308) {
            var rng = res.headers.get('Range');
            if (rng) {
              var m = rng.match(/bytes=0-(\d+)/);
              offset = m ? (Number(m[1]) + 1) : end;
            } else offset = end;
            if (onProgress) onProgress(offset, total);
            return sendNext();
          }
          return res.json().catch(function () { return null; }).then(function (j) {
            if (!res.ok) throw new Error((j && j.error && j.error.message) || ('Upload chunk failed (HTTP ' + res.status + ')'));
            if (onProgress) onProgress(total, total);
            return j;
          });
        });
      }
      return sendNext();
    });
  }
  function gdDownloadBlob(slot, fileId, fallbackMime) {
    var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true';
    return gdFetch(slot, url).then(function (r) {
      if (!r.ok) throw new Error('Drive download failed (HTTP ' + r.status + ')');
      return r.blob().then(function (b) { return (fallbackMime && !b.type) ? new Blob([b], { type: fallbackMime }) : b; });
    });
  }
  function gdFetchThumbBlob(slot, link) {
    if (!link) return Promise.resolve(null);
    var big = link.replace(/=s\d+$/, '=s480');
    return gdFetch(slot, big).then(function (r) { return r.ok ? r.blob() : null; }).catch(function () {
      return fetch(big).then(function (r) { return r.ok ? r.blob() : null; }).catch(function () { return null; });
    });
  }
  function gdListFiles(slot, opts) {
    opts = opts || {};
    var parts = ['trashed=false'];
    if (opts.mode === 'shared') {
      parts.push('sharedWithMe=true');
    } else if (opts.mode === 'search' && opts.q) {
      parts.push("name contains '" + gdEscQ(opts.q) + "'");
    } else if (opts.folderId && opts.folderId !== 'root') {
      parts.push("'" + gdEscQ(opts.folderId) + "' in parents");
    } else {
      parts.push("'root' in parents");
    }
    if (opts.mediaFilter === 'video') parts.push("mimeType contains 'video/'");
    else if (opts.mediaFilter === 'image') parts.push("mimeType contains 'image/'");
    else if (opts.mediaFilter === 'folder') parts.push("mimeType='application/vnd.google-apps.folder'");
    if (opts.mode !== 'search' && opts.q) parts.push("name contains '" + gdEscQ(opts.q) + "'");
    var url = 'https://www.googleapis.com/drive/v3/files?pageSize=60&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=' +
      encodeURIComponent('folder,modifiedTime desc') +
      '&fields=' + encodeURIComponent('files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,videoMediaMetadata,imageMediaMetadata)') +
      '&q=' + encodeURIComponent(parts.join(' and '));
    return gdFetch(slot, url).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error((d && d.error && d.error.message) || ('HTTP ' + r.status)); return d.files || []; }); });
  }

  /* ---------- Storage Booster: Offload & Direct-to-Drive Upload ---------- */
  function gdLocalStorageStats() {
    var catBlobs = state.items.filter(function (it) { return !!it.blob; });
    var postBlobs = state.posts.filter(function (p) { return !!p.blob; });
    var catDrive = state.items.filter(function (it) { return !!it.driveFileId; }).length;
    var postDrive = state.posts.filter(function (p) { return !!p.driveFileId; }).length;
    var localBytes = catBlobs.reduce(function (n, it) { return n + (it.blob.size || it.size || 0); }, 0) +
                     postBlobs.reduce(function (n, p) { return n + (p.blob.size || p.size || 0); }, 0);
    var cloudBytes = state.items.reduce(function (n, it) { return n + (it.driveFileId ? (it.driveSize || it.size || 0) : 0); }, 0) +
                     state.posts.reduce(function (n, p) { return n + (p.driveFileId ? (p.driveSize || p.size || 0) : 0); }, 0);
    return { catBlobs: catBlobs, postBlobs: postBlobs, localCount: catBlobs.length + postBlobs.length, localBytes: localBytes, cloudCount: catDrive + postDrive, cloudBytes: cloudBytes };
  }
  var GD_MD5_K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];
  var GD_MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  function gdMd5Compress(st, block, off) {
    var m = new Int32Array(16);
    for (var i = 0; i < 16; i++) {
      var j = off + (i << 2);
      m[i] = block[j] | (block[j + 1] << 8) | (block[j + 2] << 16) | (block[j + 3] << 24);
    }
    var a = st[0], b = st[1], c = st[2], d = st[3];
    for (var k = 0; k < 64; k++) {
      var f, g;
      if (k < 16) { f = (b & c) | ((~b) & d); g = k; }
      else if (k < 32) { f = (d & b) | ((~d) & c); g = (5 * k + 1) & 15; }
      else if (k < 48) { f = b ^ c ^ d; g = (3 * k + 5) & 15; }
      else { f = c ^ (b | (~d)); g = (7 * k) & 15; }
      var tmp = d;
      d = c;
      c = b;
      var x = (a + f + GD_MD5_K[k] + m[g]) | 0;
      var s = GD_MD5_S[k];
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
      a = tmp;
    }
    st[0] = (st[0] + a) | 0;
    st[1] = (st[1] + b) | 0;
    st[2] = (st[2] + c) | 0;
    st[3] = (st[3] + d) | 0;
  }
  function gdReadSliceAB(slice) {
    if (slice.arrayBuffer) return slice.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error || new Error('Failed to read file chunk for checksum.')); };
      fr.readAsArrayBuffer(slice);
    });
  }
  function gdMd5Blob(blob) {
    if (!blob) return Promise.reject(new Error('Missing file data for duplicate check.'));
    var CHUNK = 2 * 1024 * 1024;
    var st = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]);
    var tail = new Uint8Array(64);
    var tailLen = 0;
    var total = Number(blob.size || 0);
    var offset = 0;
    function finish() {
      tail[tailLen++] = 0x80;
      if (tailLen > 56) {
        while (tailLen < 64) tail[tailLen++] = 0;
        gdMd5Compress(st, tail, 0);
        tailLen = 0;
      }
      while (tailLen < 56) tail[tailLen++] = 0;
      var lo = ((total & 0x1fffffff) << 3) >>> 0;
      var hi = Math.floor(total / 0x20000000) >>> 0;
      tail[56] = lo & 255; tail[57] = (lo >>> 8) & 255; tail[58] = (lo >>> 16) & 255; tail[59] = (lo >>> 24) & 255;
      tail[60] = hi & 255; tail[61] = (hi >>> 8) & 255; tail[62] = (hi >>> 16) & 255; tail[63] = (hi >>> 24) & 255;
      gdMd5Compress(st, tail, 0);
      var hex = '';
      for (var w = 0; w < 4; w++) {
        var v = st[w] >>> 0;
        for (var b = 0; b < 4; b++) {
          var h2 = ((v >>> (b * 8)) & 255).toString(16);
          hex += h2.length < 2 ? ('0' + h2) : h2;
        }
      }
      return hex;
    }
    function nextChunk() {
      if (offset >= total) return Promise.resolve(finish());
      var end = Math.min(offset + CHUNK, total);
      return gdReadSliceAB(blob.slice(offset, end)).then(function (buf) {
        var bytes = new Uint8Array(buf);
        var pos = 0;
        if (tailLen > 0) {
          var take = Math.min(64 - tailLen, bytes.length);
          tail.set(bytes.subarray(0, take), tailLen);
          tailLen += take;
          pos += take;
          if (tailLen === 64) {
            gdMd5Compress(st, tail, 0);
            tailLen = 0;
          }
        }
        while (pos + 64 <= bytes.length) {
          gdMd5Compress(st, bytes, pos);
          pos += 64;
        }
        if (pos < bytes.length) {
          tail.set(bytes.subarray(pos), tailLen);
          tailLen += bytes.length - pos;
        }
        offset = end;
        return nextChunk();
      });
    }
    return nextChunk();
  }
  function gdListAllChecksums(slot, cache) {
    if (cache && cache[slot]) return Promise.resolve(cache[slot]);
    var out = [];
    function page(token) {
      var url = 'https://www.googleapis.com/drive/v3/files?pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true' +
        '&fields=' + encodeURIComponent('nextPageToken,files(id,name,mimeType,size,md5Checksum,webViewLink,thumbnailLink)') +
        '&q=' + encodeURIComponent("trashed=false and mimeType!='application/vnd.google-apps.folder'") +
        (token ? ('&pageToken=' + encodeURIComponent(token)) : '');
      return gdFetch(slot, url).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          if (!r.ok || !d || !Array.isArray(d.files)) {
            throw new Error('Duplicate check failed (' + gdSlotEmail(slot) + '): ' + ((d && d.error && d.error.message) || ('HTTP ' + r.status)));
          }
          out = out.concat(d.files);
          if (d.nextPageToken) return page(d.nextPageToken);
          if (cache) cache[slot] = out;
          return out;
        });
      });
    }
    return page(null);
  }
  function gdFindDuplicateInDrive(blob, preferredSlot, cache) {
    var connected = gdConnectedSlots();
    if (!connected.length) return Promise.reject(new Error('Connect a Google Drive account first.'));
    var ordered = [];
    if (preferredSlot && connected.indexOf(preferredSlot) >= 0) ordered.push(preferredSlot);
    connected.forEach(function (s) { if (ordered.indexOf(s) < 0) ordered.push(s); });
    var expectedSize = Number(blob ? blob.size : 0);
    return gdMd5Blob(blob).then(function (md5) {
      var cfg = gdCfgLoad();
      var idx = 0;
      function checkNext() {
        if (idx >= ordered.length) return Promise.resolve({ match: null, md5: md5 });
        var sl = ordered[idx++];
        return gdListAllChecksums(sl, cache).then(function (files) {
          for (var i = 0; i < files.length; i++) {
            var f = files[i];
            if (f && f.md5Checksum && f.size !== undefined && f.size !== null &&
                Number(f.size) === expectedSize &&
                String(f.md5Checksum).toLowerCase() === md5) {
              return { match: { file: f, slot: sl, account: gdSlotEmail(sl, cfg) }, md5: md5 };
            }
          }
          return checkNext();
        });
      }
      return checkNext();
    });
  }
  function gdOffloadCatalogItem(item, preferredSlot, onProgress, dupCache) {
    if (!item || !item.blob) return Promise.resolve(item);
    var slot = gdPickSlot(preferredSlot);
    if (!slot) return Promise.reject(new Error('Connect a Google Drive account first.'));
    var cfg = gdCfgLoad();
    var rootId = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
    var album = albumName(item.albumId) || 'Unsorted';
    var fname = item.fileName || ((item.title || 'item').replace(/[^a-zA-Z0-9._ -]+/g, '_') + (item.kind === 'video' ? '.mp4' : '.jpg'));
    return gdFindDuplicateInDrive(item.blob, slot, dupCache).then(function (dup) {
      var thumbP = item.thumb ? Promise.resolve(item.thumb) : makeThumb(item.blob).catch(function () { return null; });
      if (dup.match) {
        return thumbP.then(function (thumb) {
          var m = dup.match;
          var file = m.file;
          var updated = Object.assign({}, item, {
            blob: null,
            thumb: thumb || item.thumb || null,
            driveFileId: file.id,
            driveAccount: m.account,
            driveSlot: m.slot,
            driveWebViewLink: file.webViewLink || ('https://drive.google.com/file/d/' + file.id + '/view'),
            driveName: file.name || fname,
            driveSize: Number(file.size || item.size || item.blob.size || 0),
            size: Number(file.size || item.size || item.blob.size || 0),
            driveSyncedAt: Date.now(),
            updated: Date.now()
          });
          if (onProgress) onProgress(updated.size, updated.size);
          return put('items', updated).then(function () {
            dropUrls(item.id);
            if (!dupCache) toast('Already in Google Drive (' + m.account + ') — linked existing file');
            return Object.assign({}, updated, { _driveDuplicate: true });
          });
        });
      }
      return Promise.all([thumbP, gdEnsureFolder(slot, 'Vault_Media', rootId)])
        .then(function (r) {
          return gdEnsureFolder(slot, album, r[1]).then(function (albFid) { return { thumb: r[0], folderId: albFid }; });
        })
        .then(function (ctx) {
          return gdUploadResumable(slot, item.blob, fname, item.mime || item.blob.type, ctx.folderId, onProgress)
            .then(function (file) {
              if (dupCache && dupCache[slot]) dupCache[slot].push(Object.assign({ md5Checksum: dup.md5, size: String(item.blob.size) }, file));
              var updated = Object.assign({}, item, {
                blob: null,
                thumb: ctx.thumb || item.thumb || null,
                driveFileId: file.id,
                driveAccount: gdSlotEmail(slot, cfg),
                driveSlot: slot,
                driveWebViewLink: file.webViewLink || ('https://drive.google.com/file/d/' + file.id + '/view'),
                driveName: file.name || fname,
                driveSize: Number(file.size || item.size || item.blob.size || 0),
                size: Number(file.size || item.size || item.blob.size || 0),
                driveSyncedAt: Date.now(),
                updated: Date.now()
              });
              return put('items', updated).then(function () { dropUrls(item.id); return updated; });
            });
        });
    });
  }
  function gdOffloadPostItem(post, preferredSlot, onProgress, dupCache) {
    if (!post || !post.blob) return Promise.resolve(post);
    var slot = gdPickSlot(preferredSlot);
    if (!slot) return Promise.reject(new Error('Connect a Google Drive account first.'));
    var cfg = gdCfgLoad();
    var rootId = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
    var fname = post.fileName || ((post.title || 'post').replace(/[^a-zA-Z0-9._ -]+/g, '_') + (post.kind === 'video' ? '.mp4' : '.jpg'));
    return gdFindDuplicateInDrive(post.blob, slot, dupCache).then(function (dup) {
      var thumbP = post.thumb ? Promise.resolve(post.thumb) : makeThumb(post.blob).catch(function () { return null; });
      if (dup.match) {
        return thumbP.then(function (thumb) {
          var m = dup.match;
          var file = m.file;
          var updated = Object.assign({}, post, {
            blob: null,
            thumb: thumb || post.thumb || null,
            driveFileId: file.id,
            driveAccount: m.account,
            driveSlot: m.slot,
            driveWebViewLink: file.webViewLink || ('https://drive.google.com/file/d/' + file.id + '/view'),
            driveName: file.name || fname,
            driveSize: Number(file.size || post.size || post.blob.size || 0),
            size: Number(file.size || post.size || post.blob.size || 0),
            updated: Date.now()
          });
          if (onProgress) onProgress(updated.size, updated.size);
          return put('posts', updated).then(function () {
            dropUrls(post.id);
            if (!dupCache) toast('Already in Google Drive (' + m.account + ') — linked existing file');
            return Object.assign({}, updated, { _driveDuplicate: true });
          });
        });
      }
      return Promise.all([thumbP, gdEnsureFolder(slot, 'Vault_Media', rootId)])
        .then(function (r) { return gdEnsureFolder(slot, 'Remote_Posts', r[1]).then(function (pfid) { return { thumb: r[0], folderId: pfid }; }); })
        .then(function (ctx) {
          return gdUploadResumable(slot, post.blob, fname, post.mime || post.blob.type, ctx.folderId, onProgress)
            .then(function (file) {
              if (dupCache && dupCache[slot]) dupCache[slot].push(Object.assign({ md5Checksum: dup.md5, size: String(post.blob.size) }, file));
              var updated = Object.assign({}, post, {
                blob: null,
                thumb: ctx.thumb || post.thumb || null,
                driveFileId: file.id,
                driveAccount: gdSlotEmail(slot, cfg),
                driveSlot: slot,
                driveWebViewLink: file.webViewLink || ('https://drive.google.com/file/d/' + file.id + '/view'),
                driveName: file.name || fname,
                driveSize: Number(file.size || post.size || post.blob.size || 0),
                size: Number(file.size || post.size || post.blob.size || 0),
                updated: Date.now()
              });
              return put('posts', updated).then(function () { dropUrls(post.id); return updated; });
            });
        });
    });
  }
  function gdOffloadAllLocal(progressEl) {
    if (gdState.busy) return;
    var slot = gdPickSlot();
    if (!slot) { toast('Connect at least one Google Drive account first.'); return; }
    var st = gdLocalStorageStats();
    var jobs = st.catBlobs.map(function (it) { return { type: 'item', rec: it }; })
      .concat(st.postBlobs.map(function (p) { return { type: 'post', rec: p }; }));
    if (!jobs.length) { toast('All media is already offloaded — 0 local blobs.'); return; }
    gdState.busy = true;
    var freed = 0, done = 0, uploaded = 0, linked = 0;
    var dupCache = {};
    var chain = Promise.resolve();
    jobs.forEach(function (j, idx) {
      chain = chain.then(function () {
        var sz = (j.rec.blob && j.rec.blob.size) || j.rec.size || 0;
        var label = j.rec.title || j.rec.fileName || ('File ' + (idx + 1));
        var onP = function (l, t) {
          var pct = t ? Math.round(100 * l / t) : 100;
          if (progressEl) progressEl.textContent = 'Offloading ' + (idx + 1) + '/' + jobs.length + ': ' + label + ' (' + pct + '%)';
        };
        if (progressEl) progressEl.textContent = 'Checking Drive ' + (idx + 1) + '/' + jobs.length + ': ' + label;
        var chosen = gdPickSlot();
        var run = j.type === 'item' ? gdOffloadCatalogItem(j.rec, chosen, onP, dupCache) : gdOffloadPostItem(j.rec, chosen, onP, dupCache);
        return run.then(function (res) {
          freed += sz; done++;
          if (res && res._driveDuplicate) linked++; else uploaded++;
        });
      });
    });
    chain.then(function () {
      return Promise.all([loadAll()].concat(gdConnectedSlots().map(function (s) { return gdRefreshAbout(s).catch(function () {}); })));
    }).then(function () {
      gdState.busy = false;
      if (linked > 0) {
        var summary = (uploaded ? ('Uploaded ' + uploaded + ' · ') : '') + 'Linked ' + linked + ' already in Google Drive · Freed ' + fmtBytes(freed) + ' of browser storage!';
        if (progressEl) progressEl.textContent = summary;
        toast((uploaded ? ('Uploaded ' + uploaded + ' · ') : '') + linked + ' already in Drive (linked) · Freed ' + fmtBytes(freed));
      } else {
        if (progressEl) progressEl.textContent = 'Offloaded ' + done + ' file' + (done === 1 ? '' : 's') + ' to Google Drive · Freed ' + fmtBytes(freed) + ' of browser storage!';
        toast('Freed ' + fmtBytes(freed) + ' of browser storage');
      }
      renderVault();
    }).catch(function (e) {
      gdState.busy = false;
      if (progressEl) progressEl.textContent = 'Offload stopped after ' + done + '/' + jobs.length + ': ' + (e && e.message || e);
      toast('Offload error: ' + (e && e.message || e));
      loadAll().then(renderVault);
    });
  }
  function gdDirectUploadFiles(fileList, albumId, progressEl) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var slot = gdPickSlot();
    if (!slot) { toast('Connect a Google Drive account first to upload straight to 10 TB Drive.'); return; }
    var cfg = gdCfgLoad();
    var rootId = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
    var alb = albumName(albumId) || 'Ready to Post';
    gdState.busy = true;
    var added = 0, linked = 0, skipped = 0, lastDupAcct = '';
    var dupCache = {};
    var albFidP = null;
    function getAlbumFolder() {
      if (!albFidP) {
        albFidP = gdEnsureFolder(slot, 'Vault_Media', rootId).then(function (vm) { return gdEnsureFolder(slot, alb, vm); });
      }
      return albFidP;
    }
    getAll('items').then(function (existingItems) {
      var existingIds = {};
      (existingItems || []).forEach(function (it) { if (it && it.driveFileId) existingIds[it.driveFileId] = true; });
      var chain = Promise.resolve();
      files.forEach(function (file, idx) {
        chain = chain.then(function () {
          var kind = /^video\//.test(file.type) ? 'video' : 'image';
          if (progressEl) progressEl.textContent = 'Checking Drive for duplicates (' + (idx + 1) + '/' + files.length + '): ' + file.name;
          return gdFindDuplicateInDrive(file, slot, dupCache).then(function (dup) {
            if (dup.match) {
              var m = dup.match;
              var df = m.file;
              lastDupAcct = m.account;
              if (existingIds[df.id]) {
                skipped++;
                if (progressEl) progressEl.textContent = 'Already in Drive (' + m.account + ') & Catalog — skipped ' + file.name;
                return;
              }
              if (progressEl) progressEl.textContent = 'Already in Drive (' + m.account + ') — linking to Catalog: ' + file.name;
              return Promise.all([
                makeThumb(file).catch(function () { return null; }),
                kind === 'video' ? videoInfo(file).catch(function () { return { duration: 0 }; }) : Promise.resolve({ duration: 0 })
              ]).then(function (meta) {
                var now = Date.now();
                var item = Object.assign(defaults(), {
                  id: uid(),
                  kind: kind,
                  title: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') || 'Untitled',
                  albumId: albumId || (state.albums[0] ? state.albums[0].id : null),
                  blob: null,
                  thumb: meta[0],
                  mime: file.type || df.mimeType || '',
                  size: Number(df.size || file.size || 0),
                  fileName: file.name,
                  duration: (meta[1] && meta[1].duration) || 0,
                  driveFileId: df.id,
                  driveAccount: m.account,
                  driveSlot: m.slot,
                  driveWebViewLink: df.webViewLink || ('https://drive.google.com/file/d/' + df.id + '/view'),
                  driveName: df.name || file.name,
                  driveSize: Number(df.size || file.size || 0),
                  driveSyncedAt: now,
                  created: now + idx,
                  updated: now + idx
                });
                return put('items', item).then(function () { existingIds[df.id] = true; linked++; });
              });
            }
            if (progressEl) progressEl.textContent = 'Preparing thumbnail & uploading ' + (idx + 1) + '/' + files.length + ': ' + file.name;
            return Promise.all([
              getAlbumFolder(),
              makeThumb(file).catch(function () { return null; }),
              kind === 'video' ? videoInfo(file).catch(function () { return { duration: 0 }; }) : Promise.resolve({ duration: 0 })
            ]).then(function (res) {
              var albFid = res[0], thumb = res[1], vinfo = res[2];
              return gdUploadResumable(slot, file, file.name, file.type, albFid, function (l, t) {
                var pct = t ? Math.round(100 * l / t) : 100;
                if (progressEl) progressEl.textContent = 'Uploading ' + (idx + 1) + '/' + files.length + ' to ' + gdSlotEmail(slot, cfg) + ': ' + file.name + ' (' + pct + '%)';
              }).then(function (df) {
                if (dupCache && dupCache[slot]) dupCache[slot].push(Object.assign({ md5Checksum: dup.md5, size: String(file.size) }, df));
                var now = Date.now();
                var item = Object.assign(defaults(), {
                  id: uid(),
                  kind: kind,
                  title: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') || 'Untitled',
                  albumId: albumId || (state.albums[0] ? state.albums[0].id : null),
                  blob: null,
                  thumb: thumb,
                  mime: file.type,
                  size: file.size,
                  fileName: file.name,
                  duration: (vinfo && vinfo.duration) || 0,
                  driveFileId: df.id,
                  driveAccount: gdSlotEmail(slot, cfg),
                  driveSlot: slot,
                  driveWebViewLink: df.webViewLink || ('https://drive.google.com/file/d/' + df.id + '/view'),
                  driveName: df.name || file.name,
                  driveSize: Number(df.size || file.size || 0),
                  driveSyncedAt: now,
                  created: now + idx,
                  updated: now + idx
                });
                return put('items', item).then(function () { existingIds[df.id] = true; added++; });
              });
            });
          });
        });
      });
      return chain;
    })
      .then(function () { return Promise.all([loadAll(), added ? gdRefreshAbout(slot).catch(function () {}) : Promise.resolve()]); })
      .then(function () {
        gdState.busy = false;
        if (linked === 0 && skipped === 0) {
          if (progressEl) progressEl.textContent = 'Uploaded ' + added + ' file' + (added === 1 ? '' : 's') + ' straight to Google Drive (0 MB heavy blobs in browser).';
          toast('Uploaded ' + added + ' to Drive + Catalog');
        } else {
          var parts = [];
          if (added) parts.push('Uploaded ' + added + ' new');
          if (linked) parts.push('Linked ' + linked + ' already in Drive' + (added === 0 && skipped === 0 && lastDupAcct ? (' (' + lastDupAcct + ')') : ''));
          if (skipped) parts.push('Skipped ' + skipped + ' already in Drive & Catalog' + (added === 0 && linked === 0 && lastDupAcct ? (' (' + lastDupAcct + ')') : ''));
          var msg = parts.join(' · ') + '.';
          if (progressEl) progressEl.textContent = msg;
          toast(msg);
        }
        renderVault();
      })
      .catch(function (e) {
        gdState.busy = false;
        var msg = 'Upload failed: ' + (e && e.message || e);
        if (progressEl) progressEl.textContent = msg;
        toast('Drive upload failed: ' + (e && e.message || e));
        if (added > 0 || linked > 0) loadAll().then(renderVault);
      });
  }

  /* ---------- Full Vault Cloud Sync, Export & Import ---------- */
  function gdPackVaultJSON(mode, progressEl) {
    return loadAll().then(function () {
      var out = {
        format: 'kaidagod_vault_cloud_sync',
        version: 2,
        mode: mode || 'sync',
        exported: new Date().toISOString(),
        albums: state.albums,
        items: [],
        posts: [],
        statusTracker: stLoad(),
        wheel365: w365Load(),
        postIdeas: piLoad()
      };
      var chain = Promise.resolve();
      state.items.forEach(function (it, i) {
        chain = chain.then(function () {
          var rec = {};
          Object.keys(it).forEach(function (k) { if (k !== 'blob' && k !== 'thumb') rec[k] = it[k]; });
          var p = Promise.resolve();
          if (it.thumb) p = p.then(function () { return blobToDataURL(it.thumb); }).then(function (d) { rec.thumbData = d; });
          if (mode === 'full' && it.blob) p = p.then(function () { return blobToDataURL(it.blob); }).then(function (d) { rec.blobData = d; });
          return p.then(function () {
            out.items.push(rec);
            if (progressEl) progressEl.textContent = 'Packing catalog ' + (i + 1) + '/' + state.items.length + '…';
          });
        });
      });
      state.posts.forEach(function (pt, i) {
        chain = chain.then(function () {
          var rec = {};
          Object.keys(pt).forEach(function (k) { if (k !== 'blob' && k !== 'thumb') rec[k] = pt[k]; });
          var p = Promise.resolve();
          if (pt.thumb) p = p.then(function () { return blobToDataURL(pt.thumb); }).then(function (d) { rec.thumbData = d; });
          if (mode === 'full' && pt.blob) p = p.then(function () { return blobToDataURL(pt.blob); }).then(function (d) { rec.blobData = d; });
          return p.then(function () {
            out.posts.push(rec);
            if (progressEl) progressEl.textContent = 'Packing posts ' + (i + 1) + '/' + state.posts.length + '…';
          });
        });
      });
      return chain.then(function () { return out; });
    });
  }
  function gdMergeVaultJSON(data) {
    if (!data || (data.format !== 'kaidagod_vault_cloud_sync' && data.format !== 'kaidagod_vault_backup')) {
      throw new Error('Not a valid King Kai Vault sync or backup file.');
    }
    return loadAll().then(function () {
      var byName = {}; state.albums.forEach(function (a) { byName[a.name.toLowerCase()] = a.id; });
      var idMap = {}, newAlbums = [];
      (data.albums || []).forEach(function (a) {
        var ex = byName[(a.name || '').toLowerCase()];
        if (ex) idMap[a.id] = ex;
        else { var nid = uid(); idMap[a.id] = nid; newAlbums.push({ id: nid, name: a.name || 'Imported Album', order: state.albums.length + newAlbums.length, created: a.created || Date.now() }); }
      });
      var existingItems = {}; state.items.forEach(function (it) { existingItems[it.id] = it; });
      var mergedItems = [], addedI = 0, updatedI = 0;
      (data.items || []).forEach(function (r) {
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
            mergedItems.push(it); updatedI++;
          }
        } else { mergedItems.push(it); addedI++; }
      });
      var existingPosts = {}; state.posts.forEach(function (p) { existingPosts[p.id] = p; });
      var mergedPosts = [], addedP = 0, updatedP = 0;
      (data.posts || []).forEach(function (r) {
        var pt = {};
        Object.keys(r).forEach(function (k) { if (k !== 'thumbData' && k !== 'blobData') pt[k] = r[k]; });
        pt.thumb = r.thumbData ? dataURLToBlob(r.thumbData) : null;
        pt.blob = r.blobData ? dataURLToBlob(r.blobData) : null;
        var cur = existingPosts[pt.id];
        if (cur) {
          if ((pt.updated || 0) >= (cur.updated || 0)) {
            if (!pt.blob && cur.blob) pt.blob = cur.blob;
            if (!pt.thumb && cur.thumb) pt.thumb = cur.thumb;
            mergedPosts.push(pt); updatedP++;
          }
        } else { mergedPosts.push(pt); addedP++; }
      });
      return tx(['albums', 'items', 'posts'], 'readwrite', function (t) {
        newAlbums.forEach(function (a) { t.objectStore('albums').put(a); });
        mergedItems.forEach(function (it) { t.objectStore('items').put(it); });
        mergedPosts.forEach(function (pt) { t.objectStore('posts').put(pt); });
      }).then(function () {
        if (data.statusTracker && Array.isArray(data.statusTracker.profiles)) {
          var curSt = stLoad();
          if ((data.statusTracker.overall && data.statusTracker.overall.updated || 0) >= (curSt.overall && curSt.overall.updated || 0)) {
            stSave(data.statusTracker, false);
          }
        }
        if (data.wheel365 && Array.isArray(data.wheel365.hist)) {
          var curW = w365Load();
          if ((data.wheel365.total || 0) >= (curW.total || 0)) w365Save(data.wheel365);
        }
        if (data.postIdeas && data.postIdeas.feeds) {
          var curPi = piLoad();
          if ((data.postIdeas.updated || 0) >= (curPi.updated || 0)) piSave(data.postIdeas, false);
        }
        return loadAll().then(function () { return { addedI: addedI, updatedI: updatedI, addedP: addedP, updatedP: updatedP, albums: newAlbums.length }; });
      });
    });
  }
  function gdPushSync(progressEl) {
    var slot = gdPickSlot('emperor');
    if (!slot) { toast('Connect a Google Drive account first.'); return; }
    var cfg = gdCfgLoad();
    var rootId = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
    gdState.busy = true;
    gdPackVaultJSON('sync', progressEl)
      .then(function (out) {
        var blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
        if (progressEl) progressEl.textContent = 'Uploading Vault sync (' + fmtBytes(blob.size) + ') to Google Drive…';
        return gdEnsureFolder(slot, 'Vault_Sync', rootId).then(function (syncFid) {
          var q = "trashed=false and name='kaidagod-vault-sync.json' and '" + gdEscQ(syncFid) + "' in parents";
          return gdFetch(slot, 'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id)&q=' + encodeURIComponent(q))
            .then(function (r) { return r.json(); })
            .then(function (found) {
              var existingId = (found && found.files && found.files[0] && found.files[0].id) || null;
              return gdUploadResumable(slot, blob, 'kaidagod-vault-sync.json', 'application/json', syncFid, null, existingId);
            });
        });
      })
      .then(function (df) {
        cfg.syncFileId = df.id;
        cfg.syncSlot = slot;
        cfg.lastSyncAt = Date.now();
        gdCfgSave(cfg);
        gdState.busy = false;
        if (progressEl) progressEl.textContent = 'Synced to Google Drive (' + gdSlotEmail(slot, cfg) + ') at ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        toast('Vault synced to Google Drive');
        renderVault();
      })
      .catch(function (e) {
        gdState.busy = false;
        if (progressEl) progressEl.textContent = 'Sync failed: ' + (e && e.message || e);
        toast('Sync failed: ' + (e && e.message || e));
      });
  }
  function gdPullSync(progressEl) {
    var slot = gdPickSlot('emperor');
    if (!slot) { toast('Connect a Google Drive account first.'); return; }
    var cfg = gdCfgLoad();
    var rootId = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
    gdState.busy = true;
    if (progressEl) progressEl.textContent = 'Looking for kaidagod-vault-sync.json in Google Drive…';
    var q = "trashed=false and name='kaidagod-vault-sync.json'";
    gdFetch(slot, 'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)&q=' + encodeURIComponent(q))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.files || !d.files.length) throw new Error('No kaidagod-vault-sync.json found in Drive yet. Run "Sync to Drive" first.');
        var fid = d.files[0].id;
        if (progressEl) progressEl.textContent = 'Downloading & merging Vault sync…';
        return gdDownloadBlob(slot, fid, 'application/json').then(function (b) { return b.text(); }).then(function (txt) {
          return gdMergeVaultJSON(JSON.parse(txt)).then(function (res) {
            cfg.syncFileId = fid;
            cfg.syncSlot = slot;
            cfg.lastSyncAt = Date.now();
            gdCfgSave(cfg);
            return res;
          });
        });
      })
      .then(function (r) {
        gdState.busy = false;
        var summary = 'Pulled from Drive: +' + r.addedI + ' items (' + r.updatedI + ' updated), +' + r.addedP + ' posts (' + r.updatedP + ' updated).';
        if (progressEl) progressEl.textContent = summary;
        toast('Vault synced down from Drive');
        renderVault();
      })
      .catch(function (e) {
        gdState.busy = false;
        if (progressEl) progressEl.textContent = 'Pull failed: ' + (e && e.message || e);
        toast('Pull failed: ' + (e && e.message || e));
      });
  }
  function gdExportSnapshotToDrive(mode, progressEl) {
    var slot = gdPickSlot();
    if (!slot) { toast('Connect a Google Drive account first.'); return; }
    var cfg = gdCfgLoad();
    var rootId = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
    gdState.busy = true;
    gdPackVaultJSON(mode, progressEl).then(function (out) {
      var blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
      var fname = 'kaidagod-vault-' + (mode === 'full' ? 'full' : 'meta') + '-' + stamp() + '.json';
      if (progressEl) progressEl.textContent = 'Uploading ' + fname + ' (' + fmtBytes(blob.size) + ') to Drive…';
      return gdEnsureFolder(slot, 'Vault_Backups', rootId).then(function (bkFid) {
        return gdUploadResumable(slot, blob, fname, 'application/json', bkFid, function (l, t) {
          if (progressEl && t) progressEl.textContent = 'Uploading ' + fname + ' (' + Math.round(100 * l / t) + '%)…';
        });
      });
    }).then(function (df) {
      gdState.busy = false;
      if (progressEl) progressEl.textContent = 'Exported backup "' + df.name + '" to ' + gdSlotEmail(slot, cfg);
      toast('Exported backup to Google Drive');
    }).catch(function (e) {
      gdState.busy = false;
      if (progressEl) progressEl.textContent = 'Export failed: ' + (e && e.message || e);
      toast('Drive export failed: ' + (e && e.message || e));
    });
  }
  function gdOpenDriveBackupsModal() {
    var slot = gdPickSlot();
    if (!slot) { toast('Connect a Google Drive account first.'); return; }
    var list = h('div', { class: 'v-list' }, [h('div', { class: 'v-note', text: 'Searching Google Drive for Vault sync & backup files…' })]);
    var prog = h('div', { class: 'v-progress' });
    var ref = openSheet('Import / Restore from Google Drive', [list, prog], { wide: true });
    var q = "trashed=false and (name contains 'kaidagod-vault' or name contains 'catalog-archive-backup') and mimeType='application/json'";
    gdFetch(slot, 'https://www.googleapis.com/drive/v3/files?pageSize=30&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=modifiedTime%20desc&fields=files(id,name,size,modifiedTime,webViewLink)&q=' + encodeURIComponent(q))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        list.textContent = '';
        var files = (d && d.files) || [];
        if (!files.length) {
          list.appendChild(h('div', { class: 'v-empty' }, [h('b', { text: 'No Drive backup files found' }), 'Use "Sync to Drive" or "Export Snapshot to Drive" first.']));
          return;
        }
        files.forEach(function (f) {
          list.appendChild(h('div', { class: 'v-li' }, [
            h('div', { style: 'flex:1;min-width:0' }, [
              h('div', { style: 'font-weight:600;overflow-wrap:anywhere', text: f.name }),
              h('div', { class: 'v-note', text: [f.size ? fmtBytes(Number(f.size)) : '', f.modifiedTime ? rpFmtDateTime(f.modifiedTime) : ''].filter(Boolean).join(' · ') })
            ]),
            h('button', { type: 'button', class: 'v-btn small primary', text: 'Import & Merge', onclick: function () {
              prog.textContent = 'Downloading ' + f.name + '…';
              gdDownloadBlob(slot, f.id, 'application/json').then(function (b) { return b.text(); }).then(function (txt) {
                return gdMergeVaultJSON(JSON.parse(txt));
              }).then(function (r) {
                prog.textContent = 'Imported: +' + r.addedI + ' items (' + r.updatedI + ' updated), +' + r.addedP + ' posts.';
                toast('Imported backup from Google Drive');
                renderVault();
              }).catch(function (e) { prog.textContent = 'Import failed: ' + (e && e.message || e); });
            } })
          ]));
        });
      })
      .catch(function (e) { list.textContent = ''; list.appendChild(h('div', { class: 'v-err', text: 'Could not list Drive backups: ' + (e && e.message || e) })); });
  }

  /* ---------- Import Drive Files into Catalog or Remote Post ---------- */
  function gdImportFilesToCatalog(driveFiles, slot, albumId, progressEl) {
    if (!driveFiles.length) return Promise.resolve(0);
    var cfg = gdCfgLoad();
    var email = gdSlotEmail(slot, cfg);
    var existingByDriveId = {};
    state.items.forEach(function (it) { if (it.driveFileId) existingByDriveId[it.driveFileId] = it; });
    var added = 0, skipped = 0;
    var chain = Promise.resolve();
    driveFiles.forEach(function (f, idx) {
      chain = chain.then(function () {
        if (existingByDriveId[f.id]) { skipped++; return; }
        if (progressEl) progressEl.textContent = 'Importing ' + (idx + 1) + '/' + driveFiles.length + ': ' + f.name + '…';
        var isVid = /^video\//.test(f.mimeType || '');
        return gdFetchThumbBlob(slot, f.thumbnailLink).then(function (thumb) {
          var now = Date.now();
          var dur = (f.videoMediaMetadata && f.videoMediaMetadata.durationMillis) ? (Number(f.videoMediaMetadata.durationMillis) / 1000) : 0;
          var item = Object.assign(defaults(), {
            id: uid(),
            kind: isVid ? 'video' : 'image',
            title: (f.name || 'Drive Item').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '),
            albumId: albumId || (state.albums[0] ? state.albums[0].id : null),
            blob: null,
            thumb: thumb,
            mime: f.mimeType || '',
            size: Number(f.size || 0),
            fileName: f.name || '',
            duration: dur,
            driveFileId: f.id,
            driveAccount: email,
            driveSlot: slot,
            driveWebViewLink: f.webViewLink || ('https://drive.google.com/file/d/' + f.id + '/view'),
            driveName: f.name || '',
            driveSize: Number(f.size || 0),
            driveSyncedAt: now,
            created: now + idx,
            updated: now + idx
          });
          return put('items', item).then(function () { added++; });
        });
      });
    });
    return chain.then(loadAll).then(function () {
      var msg = 'Imported ' + added + ' Drive file' + (added === 1 ? '' : 's') + ' to Catalog (0 MB local blobs)' + (skipped ? ' · ' + skipped + ' already in Catalog' : '');
      if (progressEl) progressEl.textContent = msg;
      toast('Imported ' + added + ' from Drive');
      return added;
    });
  }
  function gdSendDriveFileToPost(f, slot) {
    var cfg = gdCfgLoad();
    var email = gdSlotEmail(slot, cfg);
    var isVid = /^video\//.test(f.mimeType || '');
    gdFetchThumbBlob(slot, f.thumbnailLink).then(function (thumb) {
      var d = rpEmptyDraft();
      d.title = (f.name || 'Drive Post').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      d.kind = isVid ? 'video' : 'image';
      d.blob = null;
      d.thumb = thumb;
      d.fileName = f.name || '';
      d.mime = f.mimeType || '';
      d.size = Number(f.size || 0);
      d.duration = (f.videoMediaMetadata && f.videoMediaMetadata.durationMillis) ? (Number(f.videoMediaMetadata.durationMillis) / 1000) : 0;
      d.driveFileId = f.id;
      d.driveAccount = email;
      d.driveSlot = slot;
      d.driveWebViewLink = f.webViewLink || ('https://drive.google.com/file/d/' + f.id + '/view');
      d.driveSize = Number(f.size || 0);
      rpDraft = d;
      rpView.composerOpen = true;
      state.vaultTab = 'post';
      renderVault();
      toast('Loaded "' + f.name + '" from Google Drive into Remote Post');
    });
  }

  /* ---------- Drive Picker Modal (for Remote Post) ---------- */
  function gdOpenDrivePicker(onSelect) {
    var slot = gdPickSlot(gdState.browseSlot);
    if (!slot) {
      toast('Connect a Google Drive account in the Drive Cloud tab first.');
      state.vaultTab = 'drive';
      renderVault();
      return;
    }
    var curSlot = slot, curFolder = GD_DEFAULT_POSTING_ID, curMode = 'folder', curQ = '';
    var list = h('div', { class: 'rp-pick-grid' });
    var status = h('div', { class: 'v-note', text: 'Loading files from Google Drive…' });
    var search = h('input', { class: 'v-search', type: 'search', placeholder: 'Search videos or photos across Google Drive…' });
    var ref = null;
    function load() {
      list.textContent = '';
      status.textContent = 'Loading from ' + gdSlotEmail(curSlot) + '…';
      gdListFiles(curSlot, { folderId: curFolder, mode: curQ ? 'search' : curMode, q: curQ, mediaFilter: 'all' }).then(function (files) {
        status.textContent = files.length + ' items in ' + gdSlotEmail(curSlot);
        if (!files.length) { list.appendChild(h('div', { class: 'v-empty', style: 'grid-column:1/-1' }, [h('b', { text: 'No files here' }), 'Try another folder or search.'])); return; }
        files.forEach(function (f) {
          var isFolder = f.mimeType === 'application/vnd.google-apps.folder';
          var isVid = /^video\//.test(f.mimeType || '');
          var isImg = /^image\//.test(f.mimeType || '');
          if (!isFolder && !isVid && !isImg) return;
          list.appendChild(h('button', { type: 'button', class: 'rp-pick-card', onclick: function () {
            if (isFolder) { curFolder = f.id; curMode = 'folder'; curQ = ''; search.value = ''; load(); return; }
            if (ref) ref.close();
            if (onSelect) onSelect(f, curSlot);
            else gdSendDriveFileToPost(f, curSlot);
          } }, [
            h('div', { class: 'rp-pick-thumb' }, [h('span', { text: isFolder ? '📁' : (isVid ? '▶ VID' : '🖼 IMG') })]),
            h('div', { class: 'rp-pick-info' }, [
              h('b', { text: f.name }),
              h('div', { class: 'v-pills' }, [
                h('span', { class: 'v-pill', text: isFolder ? 'Open Folder' : (isVid ? 'Video' : 'Photo') }),
                f.size ? h('span', { class: 'v-pill', text: fmtBytes(Number(f.size)) }) : null
              ])
            ])
          ]));
        });
      }).catch(function (e) { status.textContent = 'Error: ' + (e && e.message || e); });
    }
    var quickBar = h('div', { class: 'v-frow' }, [
      h('button', { type: 'button', class: 'v-chip', text: 'Mature Vault — Posting', onclick: function () { curFolder = GD_DEFAULT_POSTING_ID; curMode = 'folder'; curQ = ''; search.value = ''; load(); } }),
      h('button', { type: 'button', class: 'v-chip', text: '01_Media_Vault', onclick: function () { curFolder = GD_DEFAULT_VAULT_ID; curMode = 'folder'; curQ = ''; search.value = ''; load(); } }),
      h('button', { type: 'button', class: 'v-chip', text: 'My Drive', onclick: function () { curFolder = 'root'; curMode = 'folder'; curQ = ''; search.value = ''; load(); } }),
      h('button', { type: 'button', class: 'v-chip', text: 'Shared with Me', onclick: function () { curMode = 'shared'; curQ = ''; search.value = ''; load(); } })
    ].concat(gdConnectedSlots().map(function (k) {
      return h('button', { type: 'button', class: 'v-chip' + (k === curSlot ? ' on' : ''), text: gdSlotEmail(k).split('@')[0], onclick: function () { curSlot = k; load(); } });
    })));
    var searchTimer = null;
    search.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { curQ = search.value.trim(); load(); }, 350);
    });
    ref = openSheet('Import Media from Google Drive', [quickBar, search, status, list], { wide: true });
    load();
  }

  /* ---------- Drive Cloud Tab Browser Loader ---------- */
  function gdBrowseLoad() {
    var slot = gdActiveToken(gdState.browseSlot) ? gdState.browseSlot : gdPickSlot();
    if (!slot) { gdState.files = []; gdState.err = ''; gdState.loading = false; return; }
    gdState.browseSlot = slot;
    gdState.loading = true;
    gdState.err = '';
    gdState.selected = {};
    if (state.vaultTab === 'drive') renderVault();
    gdListFiles(slot, { folderId: gdState.folderId, mode: gdState.q ? 'search' : gdState.mode, q: gdState.q, mediaFilter: gdState.mediaFilter })
      .then(function (files) { gdState.files = files; gdState.loading = false; if (state.vaultTab === 'drive') renderVault(); })
      .catch(function (e) { gdState.err = (e && e.message) || String(e); gdState.loading = false; if (state.vaultTab === 'drive') renderVault(); });
  }

  /* ---------- Render Drive Cloud Tab ---------- */
  function renderDriveTab(root) {
    var cfg = gdCfgLoad();
    var liveSlots = gdConnectedSlots();
    var localSt = gdLocalStorageStats();
    root.appendChild(vaultRevealActiveTab(vaultTopBar('drive')));

    // Combined 10 TB pool calculation
    var empQ = cfg.accounts.emperor && cfg.accounts.emperor.quota;
    var stuQ = cfg.accounts.studio && cfg.accounts.studio.quota;
    var totalLimit = (empQ ? Number(empQ.limit || 0) : 5 * 1024 * 1024 * 1024 * 1024) + (stuQ ? Number(stuQ.limit || 0) : 5 * 1024 * 1024 * 1024 * 1024);
    var totalUsed = (empQ ? Number(empQ.usage || 0) : 0) + (stuQ ? Number(stuQ.usage || 0) : 0);
    var hasLiveQuota = !!(empQ || stuQ);
    var totalFree = Math.max(0, totalLimit - totalUsed);

    var stats = h('div', { class: 'v-stats gd-stats' }, [
      stat(hasLiveQuota ? fmtBytes(totalFree) : '10.00 TB', 'Cloud Pool Free', true),
      stat(liveSlots.length + ' / 2', 'Drives Connected'),
      stat(String(localSt.cloudCount), 'Drive-Backed Items'),
      stat(fmtBytes(localSt.localBytes), 'Local Blobs (Offloadable)'),
      stat(cfg.lastSyncAt ? rpFmtDateTime(cfg.lastSyncAt) : 'Not Synced', 'Last Cloud Sync')
    ]);

    /* ---- Combined Pool & Two 5 TB Account Cards ---- */
    var poolPct = hasLiveQuota && totalLimit ? Math.min(100, Math.round(100 * totalUsed / totalLimit)) : 0;
    var acctCards = GD_SLOTS.map(function (s) {
      var a = cfg.accounts[s.key] || { email: s.defaultEmail };
      var connected = !!gdActiveToken(s.key);
      var q = a.quota;
      var lim = q && q.limit ? Number(q.limit) : (5 * 1024 * 1024 * 1024 * 1024);
      var use = q ? Number(q.usage || 0) : 0;
      var free = Math.max(0, lim - use);
      var pct = q && lim ? Math.min(100, Math.round(100 * use / lim)) : 0;
      return h('div', { class: 'gd-acct' + (connected ? ' live' : '') }, [
        h('div', { class: 'gd-acct-head' }, [
          h('div', {}, [
            h('b', { text: s.label }),
            h('div', { class: 'gd-acct-email', text: a.email || s.defaultEmail })
          ]),
          h('span', { class: 'gd-pill' + (connected ? ' on' : ''), text: connected ? 'Connected' : 'Signed Out' })
        ]),
        h('div', { class: 'gd-bar' }, [h('i', { style: 'width:' + pct + '%' })]),
        h('div', { class: 'gd-acct-meta', text: q ? (fmtBytes(use) + ' used of ' + fmtBytes(lim) + ' · ' + fmtBytes(free) + ' free') : '5.00 TB slot · connect to load live quota' }),
        h('div', { class: 'gd-acct-actions' }, [
          h('button', { type: 'button', class: 'v-btn small ' + (connected ? '' : 'primary'), text: connected ? 'Refresh Quota' : 'Connect Google Drive', onclick: function () {
            if (connected) { gdRefreshAbout(s.key).then(function () { toast('Quota refreshed'); renderVault(); }).catch(function (e) { toast(e.message || e); }); }
            else gdConnect(s.key);
          } }),
          connected ? h('button', { type: 'button', class: 'v-btn small', text: 'Browse Drive', onclick: function () { gdState.browseSlot = s.key; gdBrowseLoad(); } }) : null,
          connected ? h('button', { type: 'button', class: 'v-btn small danger', text: 'Disconnect', onclick: function () { gdDisconnect(s.key); } }) : null
        ])
      ]);
    });

    var routingSeg = segmented([
      { value: 'auto', label: 'Auto (Most Free Space)' },
      { value: 'emperor', label: 'Emperor (5 TB)' },
      { value: 'studio', label: 'Studio (5 TB)' }
    ], cfg.routing || 'auto', function (v) { cfg.routing = v; gdCfgSave(cfg); toast('Upload routing: ' + v); });

    var browserMemNote = h('div', { class: 'v-note', text: 'Checking browser IndexedDB storage…' });
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (e) {
        browserMemNote.textContent = 'Browser local memory: ' + fmtBytes(e.usage || 0) + ' used of ' + fmtBytes(e.quota || 0) + ' device quota · ' + localSt.localCount + ' local media file' + (localSt.localCount === 1 ? '' : 's') + ' (' + fmtBytes(localSt.localBytes) + ') can be offloaded to Google Drive.';
      });
    } else {
      browserMemNote.textContent = localSt.localCount + ' local media files (' + fmtBytes(localSt.localBytes) + ') ready to offload to Google Drive.';
    }

    var poolSection = h('section', { class: 'gd-card gd-hero', 'aria-label': '10 TB Google Drive Storage Pool' }, [
      h('div', { class: 'gd-sec-head' }, [
        h('div', {}, [
          h('h3', { text: '10 TB Multi-Account Storage Pool' }),
          h('div', { class: 'v-sub', text: hasLiveQuota ? (fmtBytes(totalUsed) + ' used across both accounts · ' + fmtBytes(totalFree) + ' free out of ' + fmtBytes(totalLimit)) : 'Connect both 5 TB personal Google accounts to pool storage, sync, import & offload' })
        ]),
        h('div', { class: 'v-actions' }, [
          h('a', { class: 'v-btn small rp-alink', href: 'https://drive.google.com/drive/folders/' + encodeURIComponent(cfg.rootFolderId || GD_DEFAULT_VAULT_ID), target: '_blank', rel: 'noopener noreferrer', text: 'Open 01_Media_Vault ↗' }),
          h('a', { class: 'v-btn small rp-alink', href: 'https://drive.google.com/drive/folders/' + encodeURIComponent(cfg.postingFolderId || GD_DEFAULT_POSTING_ID), target: '_blank', rel: 'noopener noreferrer', text: 'Open Posting Folder ↗' })
        ])
      ]),
      h('div', { class: 'gd-bar big' }, [h('i', { style: 'width:' + poolPct + '%' })]),
      h('div', { class: 'gd-accts' }, acctCards),
      field('Upload Routing Strategy (10 TB Spillover)', routingSeg),
      browserMemNote
    ]);

    /* ---- Storage Booster (Offload + Direct-to-Drive Upload) ---- */
    var boostProg = h('div', { class: 'v-progress' });
    var directFileIn = h('input', { type: 'file', accept: 'image/*,video/*', multiple: true, style: 'display:none' });
    var directAlbumSel = selectEl(albumOptions(), state.albums[0] ? state.albums[0].id : null);
    directFileIn.addEventListener('change', function () {
      if (directFileIn.files && directFileIn.files.length) gdDirectUploadFiles(directFileIn.files, directAlbumSel.value, boostProg);
      directFileIn.value = '';
    });
    var boostDrop = h('div', { class: 'v-drop rp-drop' }, [
      h('p', { text: 'Upload huge 4K / 5+ min videos straight into your 10 TB Google Drive pool. Only a tiny ~30 KB preview stays in browser storage!' }),
      h('div', { class: 'gd-direct-row' }, [
        h('div', { class: 'gd-alb-wrap' }, [h('span', { class: 'st-lbl', text: 'Target Catalog Album' }), directAlbumSel]),
        h('button', { type: 'button', class: 'v-btn small primary', text: 'Upload Straight to 10 TB Drive', onclick: function () { directFileIn.click(); } }),
        h('button', { type: 'button', class: 'v-btn small', text: localSt.localCount ? ('Offload ' + localSt.localCount + ' Local File' + (localSt.localCount === 1 ? '' : 's') + ' (' + fmtBytes(localSt.localBytes) + ')') : 'All Local Media Offloaded ✓', disabled: !localSt.localCount, onclick: function () { gdOffloadAllLocal(boostProg); } })
      ]),
      directFileIn
    ]);
    boostDrop.addEventListener('dragover', function (e) { e.preventDefault(); boostDrop.classList.add('over'); });
    boostDrop.addEventListener('dragleave', function () { boostDrop.classList.remove('over'); });
    boostDrop.addEventListener('drop', function (e) { e.preventDefault(); boostDrop.classList.remove('over'); if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) gdDirectUploadFiles(e.dataTransfer.files, directAlbumSel.value, boostProg); });

    var boostSection = h('section', { class: 'gd-card', 'aria-label': 'Storage Booster' }, [
      h('div', { class: 'gd-sec-head' }, [
        h('div', {}, [
          h('h3', { text: 'Storage Booster · Offload & Direct Cloud Upload' }),
          h('div', { class: 'v-sub', text: 'Bypass browser IndexedDB ceilings with 8 MB chunked resumable uploads straight to Google Drive' })
        ])
      ]),
      boostDrop,
      boostProg
    ]);

    /* ---- Cloud Sync, Export & Import ---- */
    var syncProg = h('div', { class: 'v-progress' });
    var syncSection = h('section', { class: 'gd-card', 'aria-label': 'Cloud Sync, Export and Import' }, [
      h('div', { class: 'gd-sec-head' }, [
        h('div', {}, [
          h('h3', { text: 'Vault Cloud Sync, Export & Import' }),
          h('div', { class: 'v-sub', text: 'Keep Catalog, Drive-backed media pointers, Status & Insights, Remote Post drafts, and 365 Wheel in sync across iPad, phone & desktop' })
        ])
      ]),
      h('div', { class: 'v-actions' }, [
        h('button', { type: 'button', class: 'v-btn small primary', text: '☁ Sync Vault to Drive', onclick: function () { gdPushSync(syncProg); } }),
        h('button', { type: 'button', class: 'v-btn small', text: '↓ Pull & Merge from Drive', onclick: function () { gdPullSync(syncProg); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Export Snapshot (Metadata + Drive Links)', onclick: function () { gdExportSnapshotToDrive('metadata', syncProg); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Export Full Snapshot (+ Local Blobs)', onclick: function () { gdExportSnapshotToDrive('full', syncProg); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Restore Snapshot from Drive', onclick: gdOpenDriveBackupsModal })
      ]),
      syncProg
    ]);

    /* ---- Unified Google Drive Browser & Importer ---- */
    var browseProg = h('div', { class: 'v-progress' });
    var browseImportAlb = selectEl(albumOptions(), state.albums[0] ? state.albums[0].id : null);
    var selectedIds = Object.keys(gdState.selected).filter(function (k) { return gdState.selected[k]; });
    var browseSearch = h('input', { class: 'v-search st-search', type: 'search', placeholder: 'Search files & folders in Google Drive…', value: gdState.q, 'aria-label': 'Search Google Drive' });
    var bTimer = null;
    browseSearch.addEventListener('input', function () {
      gdState.q = browseSearch.value.trim();
      clearTimeout(bTimer);
      bTimer = setTimeout(gdBrowseLoad, 400);
    });

    var slotTabs = h('div', { class: 'v-frow' }, [h('span', { class: 'v-flabel', text: 'Account' })].concat(
      GD_SLOTS.map(function (s) {
        var live = !!gdActiveToken(s.key);
        return h('button', { type: 'button', class: 'v-chip' + (gdState.browseSlot === s.key ? ' on' : ''), text: gdSlotEmail(s.key, cfg) + (live ? ' ✓' : ''), onclick: function () {
          gdState.browseSlot = s.key;
          if (!live) { gdConnect(s.key); return; }
          gdBrowseLoad();
        } });
      })
    ));
    var jumpRow = h('div', { class: 'v-frow' }, [
      h('span', { class: 'v-flabel', text: 'Folders' }),
      h('button', { type: 'button', class: 'v-chip' + (gdState.mode === 'folder' && gdState.folderId === (cfg.rootFolderId || GD_DEFAULT_VAULT_ID) ? ' on' : ''), text: '01_Media_Vault', onclick: function () {
        var id = cfg.rootFolderId || GD_DEFAULT_VAULT_ID;
        gdState.mode = 'folder'; gdState.folderId = id; gdState.folderName = '01_Media_Vault'; gdState.crumbs = [{ id: id, name: '01_Media_Vault' }]; gdState.q = ''; gdBrowseLoad();
      } }),
      h('button', { type: 'button', class: 'v-chip' + (gdState.mode === 'folder' && gdState.folderId === (cfg.postingFolderId || GD_DEFAULT_POSTING_ID) ? ' on' : ''), text: 'Mature Vault — Posting', onclick: function () {
        var id = cfg.postingFolderId || GD_DEFAULT_POSTING_ID;
        gdState.mode = 'folder'; gdState.folderId = id; gdState.folderName = 'Kai King Mature Vault — Posting'; gdState.crumbs = [{ id: id, name: 'Kai King Mature Vault — Posting' }]; gdState.q = ''; gdBrowseLoad();
      } }),
      h('button', { type: 'button', class: 'v-chip' + (gdState.mode === 'folder' && gdState.folderId === 'root' ? ' on' : ''), text: 'My Drive Root', onclick: function () {
        gdState.mode = 'folder'; gdState.folderId = 'root'; gdState.folderName = 'My Drive'; gdState.crumbs = [{ id: 'root', name: 'My Drive' }]; gdState.q = ''; gdBrowseLoad();
      } }),
      h('button', { type: 'button', class: 'v-chip' + (gdState.mode === 'shared' ? ' on' : ''), text: 'Shared with Me', onclick: function () {
        gdState.mode = 'shared'; gdState.crumbs = [{ id: 'shared', name: 'Shared with Me' }]; gdState.q = ''; gdBrowseLoad();
      } })
    ]);
    var typeRow = h('div', { class: 'v-frow' }, [h('span', { class: 'v-flabel', text: 'Filter' })].concat(
      [{ id: 'all', label: 'All' }, { id: 'video', label: 'Videos' }, { id: 'image', label: 'Photos' }, { id: 'folder', label: 'Folders' }].map(function (f) {
        return h('button', { type: 'button', class: 'v-chip' + (gdState.mediaFilter === f.id ? ' on' : ''), text: f.label, onclick: function () { gdState.mediaFilter = f.id; gdBrowseLoad(); } });
      })
    ));
    var crumbsBar = h('div', { class: 'gd-crumbs' }, gdState.crumbs.map(function (c, i) {
      return h('button', { type: 'button', class: 'gd-crumb', text: (i > 0 ? '› ' : '') + c.name, onclick: function () {
        gdState.crumbs = gdState.crumbs.slice(0, i + 1);
        gdState.folderId = c.id;
        gdState.mode = c.id === 'shared' ? 'shared' : 'folder';
        gdState.q = '';
        gdBrowseLoad();
      } });
    }));

    var browserList = h('div', { class: 'gd-files' });
    if (!liveSlots.length) {
      browserList.appendChild(h('div', { class: 'v-empty' }, [
        h('b', { text: 'Connect a Google Drive account to browse & import' }),
        'Once connected, you can browse 01_Media_Vault, Mature Vault — Posting, Shared with Me, and all 10 TB across both accounts directly here.'
      ]));
    } else if (gdState.loading) {
      browserList.appendChild(h('div', { class: 'v-empty' }, [h('b', { text: 'Loading Google Drive…' }), 'Reading ' + gdSlotEmail(gdState.browseSlot, cfg)]));
    } else if (gdState.err) {
      browserList.appendChild(h('div', { class: 'rp-warn', text: gdState.err }));
    } else if (!gdState.files.length) {
      browserList.appendChild(h('div', { class: 'v-empty' }, [
        h('b', { text: 'Tap Refresh or pick a folder above' }),
        'Browse 01_Media_Vault, Mature Vault — Posting, or search across your Drive.'
      ]));
    } else {
      gdState.files.forEach(function (f) {
        var isFolder = f.mimeType === 'application/vnd.google-apps.folder';
        var isVid = /^video\//.test(f.mimeType || '');
        var isImg = /^image\//.test(f.mimeType || '');
        var isMedia = isVid || isImg;
        var checked = !!gdState.selected[f.id];
        var chk = isMedia ? h('input', { type: 'checkbox', checked: checked, 'aria-label': 'Select ' + f.name, onchange: function () { gdState.selected[f.id] = chk.checked; renderVault(); } }) : null;
        browserList.appendChild(h('div', { class: 'gd-frow' + (checked ? ' sel' : '') }, [
          chk || h('span', { class: 'gd-ficon', text: isFolder ? '📁' : '📄' }),
          h('div', { class: 'gd-fmain', onclick: function () {
            if (isFolder) {
              gdState.mode = 'folder'; gdState.folderId = f.id; gdState.folderName = f.name; gdState.q = '';
              gdState.crumbs.push({ id: f.id, name: f.name });
              gdBrowseLoad();
            }
          } }, [
            h('b', { class: isFolder ? 'gd-flink' : '', text: f.name }),
            h('div', { class: 'gd-fmeta', text: [isFolder ? 'Folder' : (isVid ? 'Video' : (isImg ? 'Photo' : (f.mimeType || 'File'))), f.size ? fmtBytes(Number(f.size)) : '', f.modifiedTime ? rpFmtDateTime(f.modifiedTime) : ''].filter(Boolean).join(' · ') })
          ]),
          h('div', { class: 'gd-factions' }, [
            isFolder ? h('button', { type: 'button', class: 'v-btn small', text: 'Open', onclick: function () {
              gdState.mode = 'folder'; gdState.folderId = f.id; gdState.folderName = f.name; gdState.q = '';
              gdState.crumbs.push({ id: f.id, name: f.name }); gdBrowseLoad();
            } }) : null,
            isMedia ? h('button', { type: 'button', class: 'v-btn small', text: '+ Catalog', onclick: function () { gdImportFilesToCatalog([f], gdState.browseSlot, browseImportAlb.value, browseProg).then(renderVault); } }) : null,
            isMedia ? h('button', { type: 'button', class: 'v-btn small', text: '→ Post', onclick: function () { gdSendDriveFileToPost(f, gdState.browseSlot); } }) : null,
            f.webViewLink ? h('a', { class: 'v-btn small rp-alink', href: f.webViewLink, target: '_blank', rel: 'noopener noreferrer', text: 'Drive ↗' }) : null
          ])
        ]));
      });
    }

    var importBar = selectedIds.length ? h('div', { class: 'gd-selbar' }, [
      h('b', { text: selectedIds.length + ' selected' }),
      browseImportAlb,
      h('button', { type: 'button', class: 'v-btn small primary', text: 'Import Selected to Catalog (Cloud-Linked)', onclick: function () {
        var picks = gdState.files.filter(function (f) { return gdState.selected[f.id]; });
        gdImportFilesToCatalog(picks, gdState.browseSlot, browseImportAlb.value, browseProg).then(function () { gdState.selected = {}; renderVault(); });
      } }),
      h('button', { type: 'button', class: 'v-btn small', text: 'Clear', onclick: function () { gdState.selected = {}; renderVault(); } })
    ]) : null;

    var browserSection = h('section', { class: 'gd-card', 'aria-label': 'Google Drive Browser' }, [
      h('div', { class: 'gd-sec-head' }, [
        h('div', {}, [
          h('h3', { text: 'Unified Google Drive Browser & Importer' }),
          h('div', { class: 'v-sub', text: 'Browse both 5 TB drives in one place and import videos/photos into Catalog or Remote Post with zero local bloat' })
        ]),
        h('button', { type: 'button', class: 'v-btn small', text: 'Refresh List', disabled: !liveSlots.length, onclick: gdBrowseLoad })
      ]),
      slotTabs,
      jumpRow,
      typeRow,
      h('div', { class: 'gd-btools' }, [crumbsBar, browseSearch]),
      importBar,
      browseProg,
      browserList
    ]);

    /* ---- One-Time OAuth Client ID Setup Drawer ---- */
    var cidIn = textInput(cfg.clientId || '', 'xxxxxxxxxxxx-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com');
    var empIn = textInput(gdSlotEmail('emperor', cfg), 'kaidagodemperor@gmail.com', 'email');
    var stuIn = textInput(gdSlotEmail('studio', cfg), 'kaidagodstudio26@gmail.com', 'email');
    var rootIn = textInput(cfg.rootFolderId || GD_DEFAULT_VAULT_ID, GD_DEFAULT_VAULT_ID);
    var postIn = textInput(cfg.postingFolderId || GD_DEFAULT_POSTING_ID, GD_DEFAULT_POSTING_ID);
    var setupDet = h('details', { class: 'rp-details gd-setup', open: !cfg.clientId }, [
      h('summary', { text: cfg.clientId ? 'Google OAuth & Folder Setup (Configured ✓)' : 'One-Time Google OAuth Setup (Required to Connect Both 5 TB Drives)' }),
      h('div', { class: 'gd-setup-body' }, [
        h('p', { class: 'v-note', text: 'Because kaidagodsemperor.info is a private static site with no middleman server, your browser connects straight to Google Drive using a free OAuth 2.0 Web Client ID (no secret needed).' }),
        h('ol', { class: 'gd-steps' }, [
          h('li', {}, ['Open Google Cloud Console → APIs & Services → ', h('a', { href: 'https://console.cloud.google.com/apis/credentials', target: '_blank', rel: 'noopener noreferrer', text: 'Credentials ↗' }), ' and enable the Google Drive API.']),
          h('li', {}, ['Create an ', h('b', { text: 'OAuth 2.0 Client ID' }), ' (Application type: ', h('b', { text: 'Web application' }), ') and add ', h('code', { text: 'https://kaidagodsemperor.info' }), ' under Authorized JavaScript origins. ', h('button', { type: 'button', class: 'v-btn small', style: 'margin-left:6px;padding:3px 9px', text: 'Copy Origin', onclick: function () { copyText('https://kaidagodsemperor.info', 'Origin URL'); } })]),
          h('li', {}, ['Under OAuth consent screen → Test users, add both ', h('code', { text: 'kaidagodemperor@gmail.com' }), ' and ', h('code', { text: 'kaidagodstudio26@gmail.com' }), '.']),
          h('li', {}, ['Paste the Client ID below, tap Save Setup, then tap ', h('b', { text: 'Connect Google Drive' }), ' on both 5 TB cards below.'])
        ]),
        field('Google OAuth 2.0 Web Client ID', cidIn),
        h('div', { class: 'v-row2' }, [field('Account 1 Email (5 TB)', empIn), field('Account 2 Email (5 TB)', stuIn)]),
        h('div', { class: 'v-row2' }, [field('Vault Root Folder ID (01_Media_Vault)', rootIn), field('Posting Folder ID (Mature Vault — Posting)', postIn)]),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small primary', text: 'Save Drive Setup', onclick: function () {
            cfg.clientId = cidIn.value.trim();
            cfg.accounts.emperor.email = empIn.value.trim() || 'kaidagodemperor@gmail.com';
            cfg.accounts.studio.email = stuIn.value.trim() || 'kaidagodstudio26@gmail.com';
            cfg.rootFolderId = rootIn.value.trim() || GD_DEFAULT_VAULT_ID;
            cfg.postingFolderId = postIn.value.trim() || GD_DEFAULT_POSTING_ID;
            gdCfgSave(cfg);
            toast('Google Drive setup saved');
            renderVault();
          } })
        ])
      ])
    ]);

    root.appendChild(h('main', { class: 'v-main gd-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [
          h('h2', { text: 'Drive Cloud · 10 TB Hub' }),
          h('div', { class: 'v-sub', text: 'Pool kaidagodemperor@gmail.com (5 TB) + kaidagodstudio26@gmail.com (5 TB) · Sync, Import, Export & Storage Booster' })
        ])
      ]),
      stats,
      setupDet,
      poolSection,
      boostSection,
      syncSection,
      browserSection
    ]));
  }

  /* ---------- Google Photos Picker Tab (Cloud Album Picker & Viewer) ---------- */
  var GP_TOK_KEY = 'kaidagod_vault_photos_tok_v1';
  var GP_SES_KEY = 'kaidagod_vault_photos_ses_v1';
  var GP_SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
  var GP_API = 'https://photospicker.googleapis.com/v1';
  var gpState = {
    slot: 'emperor',
    session: null,
    items: [],
    waiting: false,
    loading: false,
    err: '',
    mediaFilter: 'all',
    q: '',
    selected: {},
    pollTimer: null,
    pollInFlight: false,
    pickerWin: null,
    thumbUrls: new Map(),
    thumbQueue: [],
    thumbActive: 0,
    listenersBound: false,
    restored: false
  };

  function gpTokensLoad() {
    try { return JSON.parse(sessionStorage.getItem(GP_TOK_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function gpTokensSave(map) {
    try { sessionStorage.setItem(GP_TOK_KEY, JSON.stringify(map)); } catch (e) {}
  }
  function gpActiveToken(slot) {
    var t = gpTokensLoad()[slot];
    if (!t || !t.accessToken) return null;
    if (Date.now() > (t.expiresAt || 0) - 60000) return null;
    return t.accessToken;
  }
  function gpConnectedSlots() {
    return GD_SLOTS.map(function (s) { return s.key; }).filter(function (k) { return !!gpActiveToken(k); });
  }
  function gpPickSlot(preferred) {
    if (preferred && gpActiveToken(preferred)) return preferred;
    var live = gpConnectedSlots();
    return live.length ? live[0] : null;
  }
  function gpParseDurationMs(str, fallbackMs) {
    if (typeof str === 'string') {
      var m = /^(\d+(?:\.\d+)?)s$/.exec(str.trim());
      if (m) return Math.round(parseFloat(m[1]) * 1000);
    }
    return fallbackMs;
  }
  function gpSessionExpired(ses) {
    if (!ses || !ses.expireTime) return false;
    var t = Date.parse(ses.expireTime);
    return !isNaN(t) && Date.now() >= t;
  }
  function gpFmtTimeLeft(iso) {
    if (!iso) return '—';
    var t = Date.parse(iso);
    if (isNaN(t)) return 'Active';
    var diff = t - Date.now();
    if (diff <= 0) return 'Expired';
    var mins = Math.ceil(diff / 60000);
    if (mins < 60) return mins + 'm left';
    var hrs = Math.floor(mins / 60);
    var rem = mins % 60;
    return hrs + 'h ' + rem + 'm left';
  }
  function gpSaveSessionCache() {
    try {
      if (!gpState.session) { sessionStorage.removeItem(GP_SES_KEY); return; }
      sessionStorage.setItem(GP_SES_KEY, JSON.stringify({
        slot: gpState.slot,
        session: gpState.session,
        items: gpState.items
      }));
    } catch (e) {}
  }
  function gpRestoreSessionCache() {
    if (gpState.restored) return;
    gpState.restored = true;
    try {
      var raw = JSON.parse(sessionStorage.getItem(GP_SES_KEY) || 'null');
      if (!raw || !raw.session || !raw.session.id) return;
      if (gpSessionExpired(raw.session)) { sessionStorage.removeItem(GP_SES_KEY); return; }
      if (!gpActiveToken(raw.slot)) return;
      gpState.slot = raw.slot;
      gpState.session = raw.session;
      gpState.items = Array.isArray(raw.items) ? raw.items : [];
      if (!raw.session.mediaItemsSet) {
        gpState.waiting = true;
        gpSchedulePoll(2500);
      }
    } catch (e) {}
  }
  function gpRevokeThumbUrls() {
    gpState.thumbUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    gpState.thumbUrls.clear();
    gpState.thumbQueue = [];
  }
  function gpStopPoll() {
    if (gpState.pollTimer) { clearTimeout(gpState.pollTimer); gpState.pollTimer = null; }
    gpState.pollInFlight = false;
  }
  function gpCleanup() {
    gpStopPoll();
    gpState.waiting = false;
    gpState.pickerWin = null;
    gpRevokeThumbUrls();
  }
  function gpBindListeners() {
    if (gpState.listenersBound) return;
    gpState.listenersBound = true;
    function resumeCheck() {
      if (!state.unlocked || !gpState.waiting || !gpState.session) return;
      gpPollOnce();
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) resumeCheck();
    });
    window.addEventListener('focus', resumeCheck);
  }
  function gpFetch(slot, url, opts) {
    var tok = gpActiveToken(slot);
    if (!tok) return Promise.reject(new Error('Google Photos (' + gdSlotEmail(slot) + ') is not connected. Tap Connect Google Photos first.'));
    opts = Object.assign({}, opts || {});
    opts.headers = Object.assign({}, opts.headers || {}, { Authorization: 'Bearer ' + tok });
    return fetch(url, opts).then(function (r) {
      if (r.status === 401) {
        var map = gpTokensLoad();
        delete map[slot];
        gpTokensSave(map);
        throw new Error('Google Photos session expired for ' + gdSlotEmail(slot) + '. Tap Connect Google Photos to refresh.');
      }
      return r;
    });
  }
  function gpConnect(slot) {
    var cfg = gdCfgLoad();
    if (!cfg.clientId || !cfg.clientId.trim()) {
      toast('Paste your Google OAuth Web Client ID in Setup first.');
      return Promise.reject(new Error('Missing OAuth Client ID'));
    }
    var hint = gdSlotEmail(slot, cfg);
    return gdLoadGIS().then(function () {
      return new Promise(function (resolve, reject) {
        try {
          var tc = window.google.accounts.oauth2.initTokenClient({
            client_id: cfg.clientId.trim(),
            scope: GP_SCOPE,
            hint: hint,
            callback: function (resp) {
              if (resp && resp.error) { reject(new Error(resp.error_description || resp.error)); return; }
              if (!resp || !resp.access_token) { reject(new Error('No access token returned.')); return; }
              var map = gpTokensLoad();
              map[slot] = { accessToken: resp.access_token, expiresAt: Date.now() + (Number(resp.expires_in || 3600) * 1000) };
              gpTokensSave(map);
              resolve(resp.access_token);
            },
            error_callback: function (err) {
              reject(new Error((err && err.message) || 'Google sign-in popup closed or blocked.'));
            }
          });
          tc.requestAccessToken({ prompt: 'consent', login_hint: hint });
        } catch (e) { reject(e); }
      });
    }).then(function (tok) {
      gpState.slot = slot;
      gpState.err = '';
      toast('Connected Google Photos (' + hint + ')');
      if (state.vaultTab === 'photos') renderVault();
      return tok;
    }).catch(function (e) {
      toast('Google Photos connect failed: ' + (e && e.message || e));
      throw e;
    });
  }
  function gpDisconnect(slot) {
    var tok = gpActiveToken(slot);
    var map = gpTokensLoad();
    delete map[slot];
    gpTokensSave(map);
    if (gpState.session && gpState.slot === slot) {
      gpStopPoll();
      gpState.waiting = false;
      gpState.session = null;
      gpState.items = [];
      gpState.selected = {};
      gpRevokeThumbUrls();
      gpSaveSessionCache();
    }
    if (tok && window.google && window.google.accounts && window.google.accounts.oauth2 && window.google.accounts.oauth2.revoke) {
      try { window.google.accounts.oauth2.revoke(tok, function () {}); } catch (e) {}
    }
    toast('Disconnected Google Photos (' + gdSlotEmail(slot) + ')');
    if (state.vaultTab === 'photos') renderVault();
  }
  function gpDeleteSession(slot, sessionId) {
    if (!sessionId || !gpActiveToken(slot)) return Promise.resolve();
    return gpFetch(slot, GP_API + '/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' }).catch(function () {});
  }
  function gpCreateSession(slot) {
    return gpFetch(slot, GP_API + '/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var msg = (d && d.error && d.error.message) || ('HTTP ' + r.status);
          if (r.status === 403 && /disabled|not been used|photospicker/i.test(msg)) {
            msg += ' — Enable "Google Photos Picker API" in Google Cloud Console on your OAuth project.';
          }
          throw new Error(msg);
        }
        return d;
      });
    });
  }
  function gpListMediaItems(slot, sessionId) {
    var all = [];
    function page(tok) {
      var url = GP_API + '/mediaItems?sessionId=' + encodeURIComponent(sessionId) + '&pageSize=100' + (tok ? '&pageToken=' + encodeURIComponent(tok) : '');
      return gpFetch(slot, url).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error((d && d.error && d.error.message) || ('HTTP ' + r.status));
          if (d && Array.isArray(d.mediaItems)) all = all.concat(d.mediaItems);
          if (d && d.nextPageToken) return page(d.nextPageToken);
          return all;
        });
      });
    }
    return page('');
  }
  function gpSchedulePoll(delayMs) {
    gpStopPoll();
    var ms = Math.max(2000, Math.min(15000, Number(delayMs) || 3000));
    gpState.pollTimer = setTimeout(gpPollOnce, ms);
  }
  function gpPollOnce() {
    if (!gpState.waiting || !gpState.session || !gpState.session.id || gpState.pollInFlight) return Promise.resolve();
    var slot = gpState.slot;
    var sesId = gpState.session.id;
    if (gpSessionExpired(gpState.session)) {
      gpStopPoll();
      gpState.waiting = false;
      gpState.err = 'Google Photos Picker session expired. Tap "Pick from Google Photos" to start a new one.';
      if (state.vaultTab === 'photos') renderVault();
      return Promise.resolve();
    }
    gpState.pollInFlight = true;
    return gpFetch(slot, GP_API + '/sessions/' + encodeURIComponent(sesId)).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error && d.error.message) || ('HTTP ' + r.status));
        return d;
      });
    }).then(function (d) {
      gpState.pollInFlight = false;
      if (!gpState.session || gpState.session.id !== sesId) return;
      gpState.session = Object.assign({}, gpState.session, d, { slot: slot });
      if (d && d.mediaItemsSet) {
        gpStopPoll();
        gpState.waiting = false;
        gpState.loading = true;
        gpState.err = '';
        if (gpState.pickerWin && !gpState.pickerWin.closed) {
          try { gpState.pickerWin.close(); } catch (e) {}
        }
        gpState.pickerWin = null;
        if (state.vaultTab === 'photos') renderVault();
        return gpListMediaItems(slot, sesId).then(function (items) {
          gpRevokeThumbUrls();
          gpState.items = items || [];
          gpState.selected = {};
          gpState.loading = false;
          gpSaveSessionCache();
          toast('Loaded ' + gpState.items.length + ' item' + (gpState.items.length === 1 ? '' : 's') + ' from Google Photos');
          if (state.vaultTab === 'photos') renderVault();
        });
      }
      var pc = d && d.pollingConfig;
      var timeoutMs = pc && pc.timeoutIn !== undefined ? gpParseDurationMs(pc.timeoutIn, 600000) : 600000;
      if (timeoutMs <= 0) {
        gpStopPoll();
        gpState.waiting = false;
        gpState.err = 'Picker timed out waiting for selection. Tap "Pick from Google Photos" to try again.';
        if (state.vaultTab === 'photos') renderVault();
        return;
      }
      var intervalMs = pc && pc.pollInterval ? gpParseDurationMs(pc.pollInterval, 3000) : 3000;
      if (gpState.waiting) gpSchedulePoll(intervalMs);
    }).catch(function (e) {
      gpState.pollInFlight = false;
      gpStopPoll();
      gpState.waiting = false;
      gpState.loading = false;
      gpState.err = (e && e.message) || String(e);
      if (state.vaultTab === 'photos') renderVault();
    });
  }
  function gpStartPick(slot) {
    var targetSlot = slot || gpPickSlot(gpState.slot) || gpState.slot || 'emperor';
    var hasTok = !!gpActiveToken(targetSlot);
    var preWin = null;
    if (hasTok) {
      try { preWin = window.open('', '_blank'); } catch (e) { preWin = null; }
    }
    var oldSesId = (gpState.session && gpState.slot === targetSlot) ? gpState.session.id : null;
    var readyP = hasTok ? Promise.resolve() : gpConnect(targetSlot);
    return readyP.then(function () {
      gpState.slot = targetSlot;
      gpState.err = '';
      gpState.loading = true;
      gpStopPoll();
      if (state.vaultTab === 'photos') renderVault();
      if (oldSesId) gpDeleteSession(targetSlot, oldSesId);
      return gpCreateSession(targetSlot);
    }).then(function (ses) {
      var uri = ses.pickerUri ? (ses.pickerUri.replace(/\/+$/, '') + '/autoclose') : '';
      gpState.session = Object.assign({}, ses, { slot: targetSlot, pickerOpenUri: uri });
      gpState.waiting = true;
      gpState.loading = false;
      gpSaveSessionCache();
      if (uri) {
        if (preWin && !preWin.closed) {
          try { preWin.location.href = uri; gpState.pickerWin = preWin; } catch (e) {}
        } else {
          try { gpState.pickerWin = window.open(uri, '_blank'); } catch (e) { gpState.pickerWin = null; }
        }
      } else if (preWin && !preWin.closed) {
        try { preWin.close(); } catch (e) {}
      }
      var intervalMs = (ses.pollingConfig && ses.pollingConfig.pollInterval) ? gpParseDurationMs(ses.pollingConfig.pollInterval, 3000) : 3000;
      gpSchedulePoll(intervalMs);
      if (state.vaultTab === 'photos') renderVault();
      return ses;
    }).catch(function (e) {
      if (preWin && !preWin.closed) { try { preWin.close(); } catch (err) {} }
      gpState.loading = false;
      gpState.waiting = false;
      gpState.err = (e && e.message) || String(e);
      if (state.vaultTab === 'photos') renderVault();
    });
  }
  function gpRefreshItems() {
    if (!gpState.session || !gpState.session.id) return Promise.resolve();
    if (gpSessionExpired(gpState.session)) {
      toast('Picker session expired — tap Pick from Google Photos to select again.');
      return Promise.resolve();
    }
    var slot = gpState.slot;
    gpState.loading = true;
    gpState.err = '';
    if (state.vaultTab === 'photos') renderVault();
    return gpListMediaItems(slot, gpState.session.id).then(function (items) {
      gpRevokeThumbUrls();
      gpState.items = items || [];
      gpState.loading = false;
      gpSaveSessionCache();
      toast('Refreshed ' + gpState.items.length + ' Google Photos link' + (gpState.items.length === 1 ? '' : 's'));
      if (state.vaultTab === 'photos') renderVault();
    }).catch(function (e) {
      gpState.loading = false;
      gpState.err = (e && e.message) || String(e);
      if (state.vaultTab === 'photos') renderVault();
    });
  }
  function gpClearSession() {
    var oldId = gpState.session && gpState.session.id;
    var slot = gpState.slot;
    gpStopPoll();
    gpState.waiting = false;
    gpState.loading = false;
    gpState.err = '';
    gpState.session = null;
    gpState.items = [];
    gpState.selected = {};
    gpState.pickerWin = null;
    gpRevokeThumbUrls();
    gpSaveSessionCache();
    if (oldId) gpDeleteSession(slot, oldId);
    toast('Cleared Google Photos session');
    if (state.vaultTab === 'photos') renderVault();
  }

  /* ---------- Google Photos Media Helpers & Authenticated Loader ---------- */
  function gpIsVideo(item) {
    var mf = (item && item.mediaFile) || {};
    return item.type === 'VIDEO' || /^video\//.test(mf.mimeType || '');
  }
  function gpItemName(item) {
    var mf = (item && item.mediaFile) || {};
    return mf.filename || ('google-photo-' + (item && item.id ? String(item.id).slice(-8) : 'item'));
  }
  function gpMediaUrl(item, mode) {
    var base = item && item.mediaFile && item.mediaFile.baseUrl;
    if (!base) return '';
    var vid = gpIsVideo(item);
    if (mode === 'thumb') return base + (vid ? '=w480-h480-c-no' : '=w480-h480-c');
    if (mode === 'download') return base + (vid ? '=dv' : '=d');
    return base + (vid ? '=dv' : '=w2048-h2048');
  }
  function gpFetchMediaBlob(slot, url) {
    if (!url) return Promise.reject(new Error('Missing media URL. Tap Refresh Links or Pick from Google Photos again.'));
    return gpFetch(slot, url).then(function (r) {
      if (!r.ok) {
        if (r.status === 403 || r.status === 404) {
          throw new Error('Media link expired (HTTP ' + r.status + '). Tap Refresh Links or Pick from Google Photos again.');
        }
        throw new Error('Could not load media (HTTP ' + r.status + ')');
      }
      return r.blob();
    });
  }
  function gpDrainThumbQueue() {
    while (gpState.thumbActive < 4 && gpState.thumbQueue.length) {
      (function (job) {
        gpState.thumbActive++;
        gpFetchMediaBlob(job.slot, job.url).then(function (blob) {
          var u = URL.createObjectURL(blob);
          gpState.thumbUrls.set(job.id, u);
          job.img.src = u;
          job.img.hidden = false;
          if (job.ph) job.ph.hidden = true;
        }).catch(function () {
          if (job.ph) job.ph.textContent = job.isVid ? '▶ VIDEO' : '🖼 PHOTO';
        }).then(function () {
          gpState.thumbActive = Math.max(0, gpState.thumbActive - 1);
          gpDrainThumbQueue();
        });
      })(gpState.thumbQueue.shift());
    }
  }
  function gpRequestThumb(item, slot, imgEl, phEl) {
    var cached = gpState.thumbUrls.get(item.id);
    if (cached) {
      imgEl.src = cached;
      imgEl.hidden = false;
      if (phEl) phEl.hidden = true;
      return;
    }
    var url = gpMediaUrl(item, 'thumb');
    if (!url) return;
    gpState.thumbQueue.push({ id: item.id, slot: slot, url: url, img: imgEl, ph: phEl, isVid: gpIsVideo(item) });
    gpDrainThumbQueue();
  }
  function gpDownloadItem(item, slot) {
    var name = gpItemName(item);
    toast('Downloading ' + name + '…');
    return gpFetchMediaBlob(slot, gpMediaUrl(item, 'download')).then(function (blob) {
      var u = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = u;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
      toast('Downloaded ' + name);
    }).catch(function (e) {
      toast('Download failed: ' + (e && e.message || e));
    });
  }
  function gpImportToCatalog(items, slot, albumId, progressEl) {
    if (!items || !items.length) return Promise.resolve(0);
    var existingByGpId = {};
    state.items.forEach(function (it) { if (it.googlePhotosId) existingByGpId[it.googlePhotosId] = true; });
    var added = 0, skipped = 0;
    var chain = Promise.resolve();
    items.forEach(function (it, idx) {
      chain = chain.then(function () {
        if (existingByGpId[it.id]) { skipped++; return; }
        var name = gpItemName(it);
        var vid = gpIsVideo(it);
        var mf = it.mediaFile || {};
        if (progressEl) progressEl.textContent = 'Saving ' + (idx + 1) + '/' + items.length + ' to Catalog: ' + name + '…';
        return Promise.all([
          gpFetchMediaBlob(slot, gpMediaUrl(it, 'download')),
          gpFetchMediaBlob(slot, gpMediaUrl(it, 'thumb')).catch(function () { return null; })
        ]).then(function (res) {
          var blob = res[0];
          var thumb = res[1];
          var mime = mf.mimeType || blob.type || (vid ? 'video/mp4' : 'image/jpeg');
          var now = Date.now();
          var rec = Object.assign(defaults(), {
            id: uid(),
            kind: vid ? 'video' : 'image',
            title: name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') || 'Google Photo',
            albumId: albumId || (state.albums[0] ? state.albums[0].id : null),
            blob: blob,
            thumb: thumb,
            mime: mime,
            size: blob.size || 0,
            fileName: name,
            googlePhotosId: it.id,
            created: now + idx,
            updated: now + idx
          });
          return put('items', rec).then(function () { existingByGpId[it.id] = true; added++; });
        });
      });
    });
    return chain.then(loadAll).then(function () {
      var msg = 'Saved ' + added + ' item' + (added === 1 ? '' : 's') + ' to Catalog' + (skipped ? ' · ' + skipped + ' already in Catalog' : '');
      if (progressEl) progressEl.textContent = msg;
      toast(msg);
      return added;
    }).catch(function (e) {
      var msg = 'Catalog save failed: ' + (e && e.message || e);
      if (progressEl) progressEl.textContent = msg;
      toast(msg);
      throw e;
    });
  }
  function gpSaveToDrive(items, slot, albumId, progressEl) {
    if (!items || !items.length) return Promise.resolve();
    if (!gdPickSlot()) {
      toast('Connect a Google Drive account in the Drive Cloud tab first.');
      return Promise.resolve();
    }
    var files = [];
    var chain = Promise.resolve();
    items.forEach(function (it, idx) {
      chain = chain.then(function () {
        var name = gpItemName(it);
        var mf = it.mediaFile || {};
        if (progressEl) progressEl.textContent = 'Fetching ' + (idx + 1) + '/' + items.length + ' from Google Photos: ' + name + '…';
        return gpFetchMediaBlob(slot, gpMediaUrl(it, 'download')).then(function (blob) {
          var mime = mf.mimeType || blob.type || (gpIsVideo(it) ? 'video/mp4' : 'image/jpeg');
          var f = typeof File === 'function' ? new File([blob], name, { type: mime }) : Object.assign(blob, { name: name });
          files.push(f);
        });
      });
    });
    return chain.then(function () {
      return gdDirectUploadFiles(files, albumId, progressEl);
    }).catch(function (e) {
      var msg = 'Drive transfer failed: ' + (e && e.message || e);
      if (progressEl) progressEl.textContent = msg;
      toast(msg);
    });
  }
  function gpSendToPost(item, slot) {
    var name = gpItemName(item);
    var vid = gpIsVideo(item);
    var mf = item.mediaFile || {};
    toast('Loading "' + name + '" for Remote Post…');
    return Promise.all([
      gpFetchMediaBlob(slot, gpMediaUrl(item, 'download')),
      gpFetchMediaBlob(slot, gpMediaUrl(item, 'thumb')).catch(function () { return null; })
    ]).then(function (res) {
      var blob = res[0];
      var thumb = res[1];
      var d = rpEmptyDraft();
      d.title = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') || 'Google Photo Post';
      d.kind = vid ? 'video' : 'image';
      d.blob = blob;
      d.thumb = thumb;
      d.fileName = name;
      d.mime = mf.mimeType || blob.type || (vid ? 'video/mp4' : 'image/jpeg');
      d.size = blob.size || 0;
      rpDraft = d;
      rpView.composerOpen = true;
      state.vaultTab = 'post';
      renderVault();
      toast('Loaded "' + name + '" into Remote Post');
    }).catch(function (e) {
      toast('Could not load into Remote Post: ' + (e && e.message || e));
    });
  }

  /* ---------- Full-Screen Google Photos Cloud Album Viewer ---------- */
  function gpOpenViewer(list, startIdx, slot) {
    if (!list || !list.length) return;
    var idx = Math.max(0, Math.min(list.length - 1, startIdx || 0));
    var activeUrl = null;
    var loadSeq = 0;
    var countEl = h('span', { class: 'gp-viewer-count' });
    var mediaBox = h('div', { class: 'gp-viewer-media' });
    var pillsBox = h('div', { class: 'v-pills' });
    var prog = h('div', { class: 'v-progress' });
    var albSel = selectEl(albumOptions(), state.albums[0] ? state.albums[0].id : null);
    var titleEl = null;
    var ref = null;

    function revokeActive() {
      if (activeUrl) { try { URL.revokeObjectURL(activeUrl); } catch (e) {} activeUrl = null; }
    }
    var prevBtn = h('button', { type: 'button', class: 'v-btn small', text: '← Prev', onclick: function () { if (idx > 0) { idx--; show(); } } });
    var nextBtn = h('button', { type: 'button', class: 'v-btn small', text: 'Next →', onclick: function () { if (idx < list.length - 1) { idx++; show(); } } });
    var dlBtn = h('button', { type: 'button', class: 'v-btn small', text: 'Download', onclick: function () { gpDownloadItem(list[idx], slot); } });
    var catBtn = h('button', { type: 'button', class: 'v-btn small primary', text: '+ Save to Catalog', onclick: function () { gpImportToCatalog([list[idx]], slot, albSel.value, prog); } });
    var drvBtn = h('button', { type: 'button', class: 'v-btn small', text: '☁ Save to 10 TB Drive', onclick: function () { gpSaveToDrive([list[idx]], slot, albSel.value, prog); } });
    var postBtn = h('button', { type: 'button', class: 'v-btn small', text: '→ Remote Post', onclick: function () { if (ref) ref.close(); gpSendToPost(list[idx], slot); } });

    function show() {
      var item = list[idx];
      var mf = item.mediaFile || {};
      var meta = mf.mediaFileMetadata || {};
      var vid = gpIsVideo(item);
      var name = gpItemName(item);
      var seq = ++loadSeq;
      revokeActive();
      if (titleEl) titleEl.textContent = name;
      countEl.textContent = (idx + 1) + ' of ' + list.length + ' · ' + name;
      prevBtn.disabled = idx <= 0;
      nextBtn.disabled = idx >= list.length - 1;
      drvBtn.disabled = !gdPickSlot();
      prog.textContent = '';

      pillsBox.textContent = '';
      [
        vid ? 'Video' : 'Photo',
        (meta.width && meta.height) ? (meta.width + ' × ' + meta.height) : '',
        item.createTime ? rpFmtDateTime(item.createTime) : '',
        [meta.cameraMake, meta.cameraModel].filter(Boolean).join(' '),
        mf.mimeType || ''
      ].filter(Boolean).forEach(function (txt) {
        pillsBox.appendChild(h('span', { class: 'v-pill', text: txt }));
      });

      mediaBox.textContent = '';
      if (vid && meta.videoMetadata && meta.videoMetadata.processingStatus && meta.videoMetadata.processingStatus !== 'READY') {
        mediaBox.appendChild(h('div', { class: 'v-empty' }, [
          h('b', { text: 'Video is still processing in Google Photos' }),
          'Status: ' + meta.videoMetadata.processingStatus + '. Try Refresh Links again in a moment.'
        ]));
        return;
      }
      mediaBox.appendChild(h('div', { class: 'v-note', text: vid ? 'Loading video from Google Photos…' : 'Loading full photo from Google Photos…' }));
      gpFetchMediaBlob(slot, gpMediaUrl(item, 'view')).then(function (blob) {
        if (seq !== loadSeq) return;
        activeUrl = URL.createObjectURL(blob);
        mediaBox.textContent = '';
        if (vid) {
          mediaBox.appendChild(h('video', { src: activeUrl, controls: true, playsinline: true, preload: 'metadata' }));
        } else {
          mediaBox.appendChild(h('img', { src: activeUrl, alt: name }));
        }
      }).catch(function (e) {
        if (seq !== loadSeq) return;
        mediaBox.textContent = '';
        mediaBox.appendChild(h('div', { class: 'rp-warn', text: (e && e.message) || String(e) }));
      });
    }

    function onKey(e) {
      if (e.key === 'ArrowLeft' && idx > 0) { idx--; show(); }
      else if (e.key === 'ArrowRight' && idx < list.length - 1) { idx++; show(); }
    }
    document.addEventListener('keydown', onKey);
    ref = openSheet(gpItemName(list[idx]), [
      h('div', { class: 'gp-viewer-nav' }, [prevBtn, countEl, nextBtn]),
      mediaBox,
      pillsBox,
      h('div', { class: 'gd-selbar', style: 'margin-top:10px' }, [
        h('span', { class: 'st-lbl', text: 'Catalog Album' }),
        albSel,
        catBtn,
        drvBtn,
        postBtn,
        dlBtn
      ]),
      prog
    ], {
      wide: true,
      onClose: function () {
        document.removeEventListener('keydown', onKey);
        revokeActive();
      }
    });
    titleEl = ref.sheet.querySelector('.v-sheet-head h3');
    show();
  }

  /* ---------- Render Google Photos Picker Tab ---------- */
  function renderPhotosTab(root) {
    gpRestoreSessionCache();
    var cfg = gdCfgLoad();
    var liveSlots = gpConnectedSlots();
    if (liveSlots.length && !gpActiveToken(gpState.slot)) gpState.slot = liveSlots[0];
    root.appendChild(vaultRevealActiveTab(vaultTopBar('photos')));

    var items = gpState.items || [];
    var photoCount = items.filter(function (it) { return !gpIsVideo(it); }).length;
    var videoCount = items.length - photoCount;
    var timeLeft = gpState.session ? gpFmtTimeLeft(gpState.session.expireTime) : 'No Session';

    var stats = h('div', { class: 'v-stats gp-stats' }, [
      stat(String(items.length), 'Picked Items', true),
      stat(String(photoCount), 'Photos'),
      stat(String(videoCount), 'Videos'),
      stat(timeLeft, 'Session Window')
    ]);

    /* ---- Account Cards (shared OAuth Client ID with Drive Cloud) ---- */
    var acctCards = GD_SLOTS.map(function (s) {
      var email = gdSlotEmail(s.key, cfg);
      var connected = !!gpActiveToken(s.key);
      var isCurrent = gpState.slot === s.key && gpState.session;
      return h('div', { class: 'gd-acct' + (connected ? ' live' : '') }, [
        h('div', { class: 'gd-acct-head' }, [
          h('div', {}, [
            h('b', { text: s.label.replace(/\s*\(5 TB\)/, '') }),
            h('div', { class: 'gd-acct-email', text: email })
          ]),
          h('span', { class: 'gd-pill' + (connected ? ' on' : ''), text: connected ? 'Connected' : 'Signed Out' })
        ]),
        h('div', { class: 'gd-acct-meta', text: isCurrent ? ('Active picker session · ' + timeLeft) : 'Connect & open Google Photos Picker to view cloud photos & albums' }),
        h('div', { class: 'gd-acct-actions' }, [
          h('button', { type: 'button', class: 'v-btn small primary', text: connected ? 'Pick Photos' : 'Connect Google Photos', onclick: function () {
            if (connected) gpStartPick(s.key);
            else gpConnect(s.key);
          } }),
          connected ? h('button', { type: 'button', class: 'v-btn small danger', text: 'Disconnect', onclick: function () { gpDisconnect(s.key); } }) : null
        ])
      ]);
    });

    var heroSection = h('section', { class: 'gd-card gp-hero', 'aria-label': 'Google Photos Picker Accounts' }, [
      h('div', { class: 'gd-sec-head' }, [
        h('div', {}, [
          h('h3', { text: 'Google Photos Picker · Cloud Album Viewer' }),
          h('div', { class: 'v-sub', text: 'Pick photos or videos from your Google Photos library & albums, view them full-screen here, or import straight into Catalog, 10 TB Drive, or Remote Post' })
        ]),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small primary', text: 'Pick from Google Photos', onclick: function () { gpStartPick(gpPickSlot(gpState.slot) || gpState.slot); } }),
          h('a', { class: 'v-btn small rp-alink', href: 'https://photos.google.com', target: '_blank', rel: 'noopener noreferrer', text: 'Open Google Photos ↗' })
        ])
      ]),
      h('div', { class: 'gd-accts' }, acctCards),
      h('p', { class: 'v-note', text: 'Tip: Inside Google Photos Picker, open any album or search by date/keyword, select the photos or videos you want, and tap Done. Links stay live for ~60 minutes and can be refreshed or saved straight to Catalog / 10 TB Drive.' })
    ]);

    /* ---- Active Waiting Banner (while user picks in Google Photos) ---- */
    var waitBanner = null;
    if (gpState.waiting && gpState.session) {
      var pickHref = gpState.session.pickerOpenUri || (gpState.session.pickerUri ? (gpState.session.pickerUri.replace(/\/+$/, '') + '/autoclose') : '');
      waitBanner = h('div', { class: 'gp-wait', role: 'status', 'aria-live': 'polite' }, [
        h('div', { class: 'gp-wait-txt' }, [
          h('b', { text: 'Waiting for your Google Photos selection…' }),
          h('span', { text: 'Choose photos or videos in Google Photos and tap Done. This tab checks automatically as soon as you switch back.' })
        ]),
        h('div', { class: 'v-actions' }, [
          pickHref ? h('a', { class: 'v-btn small primary rp-alink', href: pickHref, target: '_blank', rel: 'noopener noreferrer', text: 'Open Google Photos Picker ↗' }) : null,
          h('button', { type: 'button', class: 'v-btn small', text: 'Check Now', onclick: function () { gpPollOnce(); } }),
          h('button', { type: 'button', class: 'v-btn small danger', text: 'Cancel', onclick: gpClearSession })
        ])
      ]);
    }

    /* ---- Picked Cloud Album Gallery ---- */
    var galleryProg = h('div', { class: 'v-progress' });
    var importAlbSel = selectEl(albumOptions(), state.albums[0] ? state.albums[0].id : null);
    var searchIn = h('input', { class: 'v-search st-search', type: 'search', placeholder: 'Filter picked items by filename, camera, or date…', value: gpState.q, 'aria-label': 'Filter picked Google Photos' });
    searchIn.addEventListener('input', function () {
      gpState.q = searchIn.value.trim().toLowerCase();
      drawGallery();
    });

    var filterRow = h('div', { class: 'v-frow' }, [h('span', { class: 'v-flabel', text: 'Filter' })].concat(
      [{ id: 'all', label: 'All (' + items.length + ')' }, { id: 'photo', label: 'Photos (' + photoCount + ')' }, { id: 'video', label: 'Videos (' + videoCount + ')' }].map(function (f) {
        return h('button', { type: 'button', class: 'v-chip' + (gpState.mediaFilter === f.id ? ' on' : ''), text: f.label, onclick: function () { gpState.mediaFilter = f.id; renderVault(); } });
      })
    ));

    var selBarSlot = h('div', {});
    var galleryWrap = h('div', {});

    function filteredItems() {
      return items.filter(function (it) {
        var vid = gpIsVideo(it);
        if (gpState.mediaFilter === 'photo' && vid) return false;
        if (gpState.mediaFilter === 'video' && !vid) return false;
        if (!gpState.q) return true;
        var mf = it.mediaFile || {};
        var meta = mf.mediaFileMetadata || {};
        var hay = [gpItemName(it), mf.mimeType || '', it.createTime || '', meta.cameraMake || '', meta.cameraModel || ''].join(' ').toLowerCase();
        return gpState.q.split(/\s+/).every(function (t) { return hay.indexOf(t) >= 0; });
      });
    }

    function drawSelBar(shown) {
      selBarSlot.textContent = '';
      var picked = items.filter(function (it) { return gpState.selected[it.id]; });
      if (!picked.length) return;
      selBarSlot.appendChild(h('div', { class: 'gd-selbar' }, [
        h('b', { text: picked.length + ' selected' }),
        importAlbSel,
        h('button', { type: 'button', class: 'v-btn small primary', text: '+ Save Selected to Catalog', onclick: function () {
          gpImportToCatalog(picked, gpState.slot, importAlbSel.value, galleryProg).then(function () { gpState.selected = {}; drawSelBar(shown); drawGallery(); });
        } }),
        gdPickSlot() ? h('button', { type: 'button', class: 'v-btn small', text: '☁ Save Selected to 10 TB Drive', onclick: function () {
          gpSaveToDrive(picked, gpState.slot, importAlbSel.value, galleryProg).then(function () { gpState.selected = {}; drawSelBar(shown); drawGallery(); });
        } }) : null,
        h('button', { type: 'button', class: 'v-btn small', text: 'Clear', onclick: function () { gpState.selected = {}; drawSelBar(shown); drawGallery(); } })
      ]));
    }

    function drawGallery() {
      galleryWrap.textContent = '';
      var shown = filteredItems();
      drawSelBar(shown);
      if (gpState.loading) {
        galleryWrap.appendChild(h('div', { class: 'v-empty' }, [h('b', { text: 'Loading Google Photos…' }), 'Fetching your picked media items.']));
        return;
      }
      if (gpState.err) {
        galleryWrap.appendChild(h('div', { class: 'rp-warn', text: gpState.err }));
      }
      if (!items.length) {
        if (!gpState.waiting) {
          galleryWrap.appendChild(h('div', { class: 'v-empty' }, [
            h('b', { text: liveSlots.length ? 'No Google Photos picked yet' : 'Connect Google Photos to pick from your cloud library' }),
            liveSlots.length ? 'Tap "Pick from Google Photos" above to choose photos or videos from any album and view them right here.' : 'Uses the same Google OAuth Client ID as Drive Cloud — just enable the Google Photos Picker API in Google Cloud Console.'
          ]));
        }
        return;
      }
      if (!shown.length) {
        galleryWrap.appendChild(h('div', { class: 'v-empty' }, [h('b', { text: 'No picked items match this filter' }), 'Try clearing your filter or search text.']));
        return;
      }
      var grid = h('div', { class: 'gp-grid' });
      shown.forEach(function (it, idx) {
        var vid = gpIsVideo(it);
        var name = gpItemName(it);
        var mf = it.mediaFile || {};
        var meta = mf.mediaFileMetadata || {};
        var checked = !!gpState.selected[it.id];
        var img = h('img', { alt: name, hidden: true });
        var ph = h('div', { class: 'gp-thumb-ph', text: vid ? '▶ VIDEO' : 'Loading…' });
        gpRequestThumb(it, gpState.slot, img, ph);
        var chk = h('input', { type: 'checkbox', checked: checked, 'aria-label': 'Select ' + name, onchange: function () {
          gpState.selected[it.id] = chk.checked;
          card.classList.toggle('sel', chk.checked);
          drawSelBar(shown);
        } });
        var dims = (meta.width && meta.height) ? (meta.width + '×' + meta.height) : '';
        var when = it.createTime ? rpFmtDateTime(it.createTime) : '';
        var card = h('div', { class: 'gp-item' + (checked ? ' sel' : '') }, [
          h('label', { class: 'gp-chk-wrap', title: 'Select' }, [chk]),
          vid ? h('span', { class: 'gp-vid-badge', text: '▶ Video' }) : null,
          h('button', { type: 'button', class: 'gp-thumb-btn', 'aria-label': 'View ' + name, onclick: function () { gpOpenViewer(shown, idx, gpState.slot); } }, [ph, img]),
          h('div', { class: 'gp-meta' }, [
            h('div', { class: 'gp-name', title: name, text: name }),
            h('div', { class: 'gp-sub', text: [when, dims].filter(Boolean).join(' · ') || (mf.mimeType || (vid ? 'Video' : 'Photo')) }),
            h('div', { class: 'gp-iactions' }, [
              h('button', { type: 'button', class: 'v-btn small primary', text: 'View', onclick: function () { gpOpenViewer(shown, idx, gpState.slot); } }),
              h('button', { type: 'button', class: 'v-btn small', text: '+ Catalog', onclick: function () { gpImportToCatalog([it], gpState.slot, importAlbSel.value, galleryProg); } }),
              h('button', { type: 'button', class: 'v-btn small', text: '→ Post', onclick: function () { gpSendToPost(it, gpState.slot); } })
            ])
          ])
        ]);
        grid.appendChild(card);
      });
      galleryWrap.appendChild(grid);
    }

    var gallerySection = h('section', { class: 'gd-card', 'aria-label': 'Picked Google Photos Gallery' }, [
      h('div', { class: 'gd-sec-head' }, [
        h('div', {}, [
          h('h3', { text: 'Cloud Album Selection' }),
          h('div', { class: 'v-sub', text: gpState.session ? ('Account: ' + gdSlotEmail(gpState.slot, cfg) + ' · ' + timeLeft) : 'Tap any picked photo or video to view full-screen, download, save to Catalog/Drive, or send to Remote Post' })
        ]),
        h('div', { class: 'v-actions' }, [
          items.length ? h('button', { type: 'button', class: 'v-btn small', text: 'Select All', onclick: function () {
            filteredItems().forEach(function (it) { gpState.selected[it.id] = true; });
            drawGallery();
          } }) : null,
          gpState.session && gpState.session.mediaItemsSet ? h('button', { type: 'button', class: 'v-btn small', text: 'Refresh Links', onclick: gpRefreshItems }) : null,
          gpState.session ? h('button', { type: 'button', class: 'v-btn small danger', text: 'Clear Session', onclick: gpClearSession }) : null
        ])
      ]),
      waitBanner,
      filterRow,
      h('div', { class: 'gd-btools' }, [searchIn]),
      selBarSlot,
      galleryProg,
      galleryWrap
    ]);
    drawGallery();

    /* ---- Setup Drawer (shares Client ID with Drive Cloud) ---- */
    var cidIn = textInput(cfg.clientId || '', 'xxxxxxxxxxxx-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com');
    var setupDet = h('details', { class: 'rp-details gd-setup', open: !cfg.clientId }, [
      h('summary', { text: cfg.clientId ? 'Google Photos Picker API Setup (OAuth Client ID Configured ✓)' : 'One-Time Setup · Enable Google Photos Picker API' }),
      h('div', { class: 'gd-setup-body' }, [
        h('p', { class: 'v-note', text: 'Shares your existing Drive Cloud OAuth 2.0 Web Client ID (no server needed). Google Photos Picker scope does not require Google app verification.' }),
        h('ol', { class: 'gd-steps' }, [
          h('li', {}, ['Open Google Cloud Console and enable the ', h('a', { href: 'https://console.cloud.google.com/apis/library/photospicker.googleapis.com', target: '_blank', rel: 'noopener noreferrer', text: 'Google Photos Picker API ↗' }), ' in the same project as your Drive Cloud OAuth Client ID.']),
          h('li', {}, ['Confirm ', h('code', { text: 'https://kaidagodsemperor.info' }), ' is in Authorized JavaScript origins and both Google accounts are added under OAuth consent screen → Test users.']),
          h('li', {}, ['If you have not already saved your OAuth 2.0 Web Client ID in Drive Cloud, paste it below and tap Save.'])
        ]),
        field('Google OAuth 2.0 Web Client ID (shared with Drive Cloud)', cidIn),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small primary', text: 'Save Client ID', onclick: function () {
            cfg.clientId = cidIn.value.trim();
            gdCfgSave(cfg);
            toast('OAuth Client ID saved');
            renderVault();
          } })
        ])
      ])
    ]);

    root.appendChild(h('main', { class: 'v-main gp-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [
          h('h2', { text: 'Google Photos · Cloud Picker' }),
          h('div', { class: 'v-sub', text: 'Pick & view photos/videos from your Google Photos albums · Save to Catalog, 10 TB Drive, or Remote Post' })
        ])
      ]),
      stats,
      setupDet,
      heroSection,
      gallerySection
    ]));
  }

  /* ---------- Post Ideas & Playbook tab (tailored to all 22 Public Hub links + live Vault radar) ---------- */
  var PI_KEY = 'kaidagod_vault_playbook_v1';
  var PI_PLAYBOOK = {
    x: {
      path: 'x.com > Community',
      cadence: 'Daily · 1–3 drops/day',
      bestFormat: '15–30s teaser loops, mirror fit-check photos, quick polls · keep faceless on public',
      tags: 'malethong, pantyboy, ebony, blackmalebooty, boysinthongs, menslingerie, locsdown',
      spaces: [
        { name: 'Male Thongers', url: 'https://x.com/i/communities/explore?q=Male%20Thongers' },
        { name: 'Brown and Black Men', url: 'https://x.com/i/communities/explore?q=Brown%20and%20Black%20Men' },
        { name: 'Lingerie Males', url: 'https://x.com/i/communities/explore?q=Lingerie%20Males' },
        { name: 'Gay Porn 🏳️‍🌈🇰🇭', url: 'https://x.com/i/communities/explore?q=Gay%20Porn' },
        { name: 'Gay Twitter', url: 'https://x.com/i/communities/explore?q=Gay%20Twitter' },
        { name: 'Femboy NSFW', url: 'https://x.com/i/communities/explore?q=Femboy%20NSFW' }
      ],
      ideas: [
        'Post a 2-option thong poll in Male Thongers ("Lace vs Satin tonight?") with a cropped fit-check teaser',
        'Drop a 15–25s RedGifs warm-up preview in Brown and Black Men + Lingerie Males with your AllMyLinks reply',
        'Spin the 365 Wheel and post "Wheel picked pair #__ today" as a daily recurring series',
        'Route faceless toy-only clips straight into Gay Porn 🏳️‍🌈🇰🇭, Gay Twitter, or Femboy NSFW'
      ]
    },
    redgifs: {
      path: 'redgifs.com > Niches & Tags',
      cadence: '3–5 warm-up loops/week',
      bestFormat: '40–60s vertical or square silent/ambient loops · faceless · funnel to full 5+ min clips',
      tags: 'male thong, black male booty, pantyboy, ebony, lingerie, gay, ass, booty bounce, locs',
      spaces: [
        { name: 'Male Thong' },
        { name: 'Black Male Booty' },
        { name: 'Pantyboy' },
        { name: 'Mens Lingerie' },
        { name: 'Ebony Gay' },
        { name: 'Warm-Up Loops' }
      ],
      ideas: [
        'Finish certification click & upload the 6 Batch 1 warm-up teasers (40–60s each)',
        'Film slow 360° mirror turns highlighting lace/mesh & side-tie g-string cuts',
        'Create swatch-to-on-body quick-cut loops ("From the 144 swatch wall → on me")',
        'Embed every new RedGifs loop straight onto Thong Forum & X for double reach'
      ]
    },
    xhamster: {
      path: 'xhamster.com > Categories & Tags',
      cadence: '1–2 full clips/week',
      bestFormat: '5+ min monetizable full clips · clean audio (no copyrighted music) · avoid flagged keywords',
      tags: 'gay, ebony, solo male, lingerie, thong, underwear, big ass, amateur, booty, black',
      spaces: [
        { name: 'Gay > Ebony' },
        { name: 'Gay > Solo Male' },
        { name: 'Gay > Lingerie' },
        { name: 'Gay > Big Ass' },
        { name: 'Underwear / Thong Fetish' },
        { name: 'Toy Play (Solo)' }
      ],
      ideas: [
        'Shoot a 6–10 min "3-Pair Thong Try-On Haul" (Solid → Print → Lace/Mesh) to hit 5+ min monetization easily',
        'Slow strip-down from loungewear into a bright neon or satin thong with mirror + rear angles',
        'Long-form toy-play solo session (faceless) with clear chapter-style pacing',
        'Pin RedGifs warm-ups + AllMyLinks in every video description to cross-pollinate subscribers'
      ]
    },
    pornhub: {
      path: 'pornhub.com > Model Categories & Tags',
      cadence: '1–2 full clips/week',
      bestFormat: '5+ min verified model videos · custom high-contrast thumbnail · clean title & tags',
      tags: 'gay, ebony, solo male, verified amateurs, big ass, lingerie, thong, black male booty, underwear',
      spaces: [
        { name: 'Gay > Ebony' },
        { name: 'Gay > Solo Male' },
        { name: 'Verified Amateurs' },
        { name: 'Gay > Big Ass' },
        { name: 'Lingerie & Thong' },
        { name: 'Fetish / Underwear' }
      ],
      ideas: [
        'Launch a numbered "144 Thong Collection Try-On" episode series (5+ min each) to drive repeat subscribers',
        'Use bold lighting (gold/purple/neon backlight) thumbnails so your model page stands out in search',
        'Post themed color nights from the 365 Wheel ("All Pink Lace Night", "Metallic Gold Thong Session")',
        'Drop a 30s vertical trailer on FikFap/X linking directly to the full Pornhub scene'
      ]
    },
    xvideos: {
      path: 'xvideos.com > Channel (sekai_ichi) & Tags',
      cadence: '1–2 channel uploads/week',
      bestFormat: '5+ min full clips grouped into cut/color playlists · avoid flagged title terms',
      tags: 'gay, ebony, black, male thong, underwear, solo male, big ass, amateur, lingerie',
      spaces: [
        { name: 'Channel: sekai_ichi' },
        { name: 'Gay > Black / Ebony' },
        { name: 'Male Underwear / Thong' },
        { name: 'Solo Male > Big Ass' },
        { name: 'Amateur Lingerie' }
      ],
      ideas: [
        'Upload full 5+ min uncut versions of your best-performing RedGifs warm-up loops',
        'Organize channel uploads into themed playlists: Lace & Mesh, Satin/Metallic, Prints, Toy Sets',
        'Test slightly shorter curiosity titles ("Locs Down, Gold Satin Thong Fit Check — Full 7m")',
        'Cross-link your RedGifs & AllMyLinks in the channel bio and descriptions'
      ]
    },
    faphouse: {
      path: 'faphouse.com > Gay Model Studio',
      cadence: 'Weekly paid scene + free trailer',
      bestFormat: 'Premium 6–15 min paid clips + 30–45s free trailer preview · bundle packs',
      tags: 'gay, ebony, thong, underwear fetish, solo male, big ass, lingerie, black male booty',
      spaces: [
        { name: 'Gay Models > Ebony' },
        { name: 'Underwear / Thong Fetish' },
        { name: 'Paid Full Scenes' },
        { name: 'Free 30–45s Trailers' },
        { name: 'Multi-Clip Bundle Packs' }
      ],
      ideas: [
        'Publish the 6 Batch 1 drafts as soon as verification clears so the store opens with a full shelf',
        'Pair every paid full clip with a punchy 30s free preview trailer that converts browsers into buyers',
        'Create a discounted "Thong Collector Starter Pack" bundling 3–5 matching color/fabric scenes',
        'Feature your rarest non-thong cuts (Side-Tie G-String, Cheeky Brief) as premium exclusives'
      ]
    },
    fikfap: {
      path: 'fikfap.com > Vertical Shorts & Tags',
      cadence: '3–5 vertical clips/week',
      bestFormat: '10–30s 9:16 vertical scroll-stoppers · instant visual hook in first 1.5 seconds',
      tags: 'malethong, ebony, gay, lingerie, booty, pantyboy, bigass, solo',
      spaces: [
        { name: '9:16 Vertical Feed' },
        { name: '#malethong' },
        { name: '#ebony / #gay' },
        { name: '#lingerie' },
        { name: 'Fast Teaser Drops' }
      ],
      ideas: [
        'Start right on the booty-reveal or slow-turn motion in frame 1 (no slow walk-in)',
        'Repurpose 15s vertical crops of your RedGifs & xHamster shoots for effortless daily reach',
        'Do quick "Tap to pause your favorite thong" 5-pair flash-cut montages',
        'Drop a 365 Wheel spin screenshot flash → instant cut to Kai wearing that exact pair'
      ]
    },
    sheer: {
      path: 'sheer.com > Member Feed & PPV',
      cadence: '2–3 posts/week',
      bestFormat: 'Member wall photo sets + locked PPV full clips + interactive fan polls',
      tags: 'malethong, pantyboy, ebony, lingerie, exclusive, vip',
      spaces: [
        { name: 'Membership Wall' },
        { name: 'PPV Unlockable Clips' },
        { name: 'Thong-of-the-Week Sets' },
        { name: 'Member Vote Polls' }
      ],
      ideas: [
        'Run a weekly "Members Pick My Next Pair" poll featuring 4 swatches from your 144-pair wall',
        'Post 5–8 high-res uncropped mirror photos on the feed + lock the 8-min matching clip as PPV',
        'Share raw behind-the-scenes lighting/outfit prep clips exclusively for paying subscribers',
        'Reward active members with early access 48 hours before public xHamster/Pornhub drops'
      ]
    },
    xhamsterlive: {
      path: 'xhamsterlive.com > Live Cam Room & Tip Menu',
      cadence: '1–2 live sessions/week',
      bestFormat: 'Interactive cam shows with clear tip-menu goals & 365 Wheel spins',
      tags: 'gay, ebony, thong, lingerie, toyshow, solo, booty',
      spaces: [
        { name: 'Gay > Ebony Cam' },
        { name: 'Lingerie / Thong Room' },
        { name: 'Tip Menu Goals' },
        { name: '365 Wheel Live Spins' }
      ],
      ideas: [
        'Host a "Spin the 365 Wheel Live" show — tips trigger a live wheel spin and Kai changes into that pair',
        'Set progressive tip goals: 1) Locs down → 2) Lace thong change → 3) Oil/gloss → 4) Toy finale',
        'Announce your live time 2 hours early on X and Telegram Lounge to pack the room fast',
        'Record the best 5–8 min highlight segments to repurpose as VOD clips on xHamster & FapHouse'
      ]
    },
    fancentro: {
      path: 'fancentro.com > Private Stories & VIP Feed',
      cadence: '3–4 story clips/week',
      bestFormat: 'Raw vertical phone clips, intimate private stories, direct DM PPV bundles',
      tags: 'malethong, ebony, vip, privatestory, pantyboy, custom',
      spaces: [
        { name: 'Private Stories' },
        { name: 'VIP Feed' },
        { name: 'Direct DM PPV' },
        { name: 'Custom Requests' }
      ],
      ideas: [
        'Film casual "Get dressed / undressed with me" vertical clips straight into Private Stories',
        'Offer VIP-only close-up angle sets & toy sessions not posted on public tube sites',
        'Send a weekend DM PPV bundle ("3 Unseen Lace & Satin Clips") to subscribers',
        'Share sneak peeks of newly bought thongs right out of the package before official shoots'
      ]
    },
    myclub: {
      path: 'my.club > Club Wall & Locked Clips',
      cadence: '2–3 posts/week',
      bestFormat: 'Free teaser photo + locked 5–10 min clip right beneath it · fit-check carousels',
      tags: 'malethong, fitcheck, ebony, lingerie, lockedclip',
      spaces: [
        { name: 'Club Wall (Free Teasers)' },
        { name: 'Locked 5–10m Clips' },
        { name: 'Fit-Check Carousels' },
        { name: 'AI vs Real Bonus Sets' }
      ],
      ideas: [
        'Pair every free 2-photo teaser post with a locked full video post immediately below it',
        'Post "AI vs Real" side-by-side styling comparisons exclusive to club members',
        'Create multi-photo fit-check carousels showing front, side-tie, and rear angles of one standout pair',
        'Use limited-time unlock promos for older catalog clips sitting in your Ready to Post album'
      ]
    },
    patreon: {
      path: 'patreon.com > Cali Thonger Studio (TOS-Safe)',
      cadence: '1–2 studio posts/week',
      bestFormat: 'Men\'s thong styling guides, fabric/cut breakdowns, AI art experiments (keep Patreon TOS-safe)',
      tags: 'mens underwear, thong styling, fashion, ai art, collector, lookbook',
      spaces: [
        { name: 'Men\'s Thong Styling Guides' },
        { name: 'Fabric & Cut Reviews' },
        { name: 'AI vs Real Experiments' },
        { name: '144-Pair Collection Lookbooks' }
      ],
      ideas: [
        'Publish a "Cut Comparison Guide" (Thong vs G-String vs Side-Tie vs Cheeky Brief) with tasteful editorial shots',
        'Share monthly AI styling experiments & prompt breakdowns alongside real-fabric inspirations',
        'Post visual color-family breakdowns using your 144-pair swatch wall & color/print chart',
        'Run collector polls asking patrons which brands, fabrics, or prints to review next'
      ]
    },
    tiktok: {
      path: 'tiktok.com > SFW Funnel & Transitions',
      cadence: '3–5 short SFW clips/week',
      bestFormat: 'Strict SFW 7–15s transitions, locs-down reveals, fashion/glute fitness · funnel to Linkme/AllMyLinks',
      tags: 'locs, mensfashion, confidence, ootd, fitness, glowup, aesthetic',
      spaces: [
        { name: 'Locs Down Reveals' },
        { name: 'Men\'s Fashion / Fit Checks' },
        { name: 'Glute / Gym Routine' },
        { name: 'Color Swatch Wall (SFW)' }
      ],
      ideas: [
        'Film "Locs up → Locs down" slow-mo lighting transitions (100% SFW, high engagement)',
        'Show the 144-color fabric swatch wall / organization process as a satisfying collector aesthetic clip',
        'Post gym/glute pump & confident streetwear fit checks that drive curious viewers to your bio link',
        'Keep captions playful & strictly TOS-safe so the account never catches a shadowban'
      ]
    },
    snapchat: {
      path: 'snapchat.com > Public & Private Stories',
      cadence: 'Daily quick snaps',
      bestFormat: 'In-the-moment mirror teasers, filming-day BTS, quick polls & Private Story VIP access',
      tags: 'snap, bts, fitcheck, locs, teaser',
      spaces: [
        { name: 'Public Story Teasers' },
        { name: 'Private Story VIP' },
        { name: 'Filming Day BTS' },
        { name: 'Daily Check-In Streaks' }
      ],
      ideas: [
        'Post "Just finished filming a 7-min lace clip — guess the color?" mirror teaser on Public Story',
        'Drop raw real-time lighting/outfit prep snaps so fans feel like they\'re in the studio with you',
        'Share a screenshot of your latest 365 Wheel spin before shooting that pair',
        'Funnel Snapchat viewers to AllMyLinks or Telegram Lounge with a clean link sticker'
      ]
    },
    telegram: {
      path: 't.me/GodsGiftWorldsCurse > Direct Fan DMs',
      cadence: 'As needed · VIP & Customs',
      bestFormat: 'Saved custom video menu, repeat-VIP check-ins, creator promo/collab swaps',
      tags: 'customs, vip, collab, promo',
      spaces: [
        { name: 'Custom Video Menu' },
        { name: 'Repeat VIP Check-Ins' },
        { name: 'Creator Promo Swaps' },
        { name: 'Lounge Invite Funnel' }
      ],
      ideas: [
        'Keep a crisp saved "Custom Clip Menu" message ready (pair choice from 144 wall, length, add-ons, turnaround)',
        'Send personal "New drop is up!" previews to repeat custom buyers',
        'Reach out to fellow male-thong / ebony creators for mutual Telegram Lounge & X shoutouts',
        'Always invite new DM inquiries to join My Male Thong Lounge (@ebonymalethonger)'
      ]
    },
    telegramlounge: {
      path: 't.me/ebonymalethonger > Telegram Lounge Channel',
      cadence: '3–5 channel drops/week',
      bestFormat: 'First-look photos, native Telegram polls, direct links to every upload · Direct Bot API ready ⚡',
      tags: 'malethong, ebony, pantyboy, newdrop, telegramlounge',
      spaces: [
        { name: 'First-Look Photo Drops' },
        { name: 'Weekly Thong Polls' },
        { name: 'New Upload Alerts' },
        { name: 'Direct Bot API Broadcast ⚡' }
      ],
      ideas: [
        'Post every new RedGifs / xHamster / Pornhub link here first with a crisp teaser photo via Remote Post',
        'Run a native Telegram poll every Friday: "Which pair from the 144 wall should I shoot Sunday?"',
        'Drop an exclusive uncropped phone snapshot once a week so subscribers stay active & share the channel',
        'Pin a welcome message with your kaidagodsemperor.info hub & custom-order DM link'
      ]
    },
    deviantart: {
      path: 'deviantart.com > Art Gallery & Deviations',
      cadence: '1–2 art / visual drops/week',
      bestFormat: 'Stylized AI vs Real art series, color/swatch boards, editorial photography (tag mature properly)',
      tags: 'aiart, characterdesign, fashion, lingerie, thong, aesthetic, obsidian, gold',
      spaces: [
        { name: 'AI vs Real Art Series' },
        { name: 'Color & Swatch Charts' },
        { name: 'Stylized Pin-Up Gallery' },
        { name: 'Patreon Studio Funnel' }
      ],
      ideas: [
        'Upload stylized obsidian-and-gold AI art drops paired with your Kai Da Studio aesthetic',
        'Post your visual thong collection charts & color-family boards as collector showcase deviations',
        'Organize deviations into clean gallery folders (AI Concepts, Color Charts, Studio Photography)',
        'Include your kaidagodsemperor.info & Patreon Cali Thonger Studio links in every description'
      ]
    },
    fascinum: {
      path: 'fascinum.men > Member Profile & Galleries',
      cadence: '1–2 gallery updates/month',
      bestFormat: 'High-res thong fit-check photos (lace, satin, metallic, prints) + updated profile bio',
      tags: 'mensunderwear, malethong, lace, satin, ebony, fitcheck',
      spaces: [
        { name: 'Member Photo Galleries' },
        { name: 'Lace & Satin Highlights' },
        { name: 'Profile Bio Funnel' }
      ],
      ideas: [
        'Upload 3–5 sharpest high-res fit-check photos showcasing different cuts (Thong, Side-Tie, G-String)',
        'Keep your member bio synced with your RedGifs, xHamster, and kaidagodsemperor.info hub',
        'Add fabric & cut notes to each gallery caption to attract serious male-thong collectors'
      ]
    },
    thongforum: {
      path: 'aimoo.com > RedGifs Uploads Forum Board',
      cadence: '1–2 forum posts/week',
      bestFormat: 'Embedded RedGifs warm-up loops with cut/color/fabric notes + community discussion prompts',
      tags: 'redgifs, malethong, ebony, side-tie, lace, satin',
      spaces: [
        { name: 'RedGifs Uploads Category' },
        { name: 'Cut & Fabric Spotlight Threads' },
        { name: 'Community Request Replies' }
      ],
      ideas: [
        'Post each new 40–60s RedGifs loop as a clean thread with the exact cut, color & fabric in the title',
        'End posts with a question ("Prefer lace or metallic satin for the next loop?") to boost thread bumps',
        'Reply to active threads on the board to build loyal repeat traffic to your RedGifs & xHamster profiles'
      ]
    },
    allmylinks: {
      path: 'allmylinks.com > Primary Link Hub',
      cadence: 'Refresh weekly / on big drops',
      bestFormat: 'Top-3 conversion funnel: Warm-Ups → Full 5+ min Clips → VIP Fan Platforms',
      tags: 'linkhub, allmylinks, funnel',
      spaces: [
        { name: 'Top 3 Featured Buttons' },
        { name: 'Warm-Up CTA (RedGifs)' },
        { name: 'VIP Platform Highlight' },
        { name: 'Monthly Link Health Check' }
      ],
      ideas: [
        'Pin your newest 5+ min clip or RedGifs warm-up as the #1 highlighted button each week',
        'Keep the Kai Da Studio emblem avatar & tagline ("Locs down, booty out") consistent across all hubs',
        'Audit every button once a month so zero links break or point to stale handles'
      ]
    },
    gravatar: {
      path: 'gravatar.com > Universal Identity Profile',
      cadence: 'Update on brand refreshes',
      bestFormat: 'Verified creator identity card, Kai Da Studio avatar, canonical link back to kaidagodsemperor.info',
      tags: 'gravatar, identity, verified',
      spaces: [
        { name: 'Kai Da Studio Avatar' },
        { name: 'Verified Bio & Links' },
        { name: 'Canonical Hub Link' }
      ],
      ideas: [
        'Upload your crisp new 512px Kai Da Studio K emblem (`assets/kai-icon-512.png`) as your Gravatar avatar',
        'Verify your primary kaidagodsemperor.info link & top creator profiles are all listed cleanly'
      ]
    },
    linkme: {
      path: 'link.me > Backup Link Hub (Social-Safe)',
      cadence: 'Refresh bi-weekly',
      bestFormat: 'Clean secondary link hub ideal for TikTok, Snapchat, and X bios',
      tags: 'linkme, bio, funnel',
      spaces: [
        { name: 'SFW Entry Links (Top)' },
        { name: 'TikTok & Snap Safe Funnel' },
        { name: 'Weekly Thumbnail Swap' }
      ],
      ideas: [
        'Keep kaidagodsemperor.info, Patreon, and Telegram Lounge near the top for SFW-sensitive bios',
        'Rotate your featured thumbnail/header photo every 2 weeks to keep return visitors clicking',
        'Use Linkme as your backup bio link anytime another aggregator gets throttled'
      ]
    }
  };

  var piView = { filter: 'All', q: '', combo: null };

  function piFresh() {
    var feeds = {};
    Object.keys(PI_PLAYBOOK).forEach(function (id) {
      var p = PI_PLAYBOOK[id];
      feeds[id] = {
        spaces: p.spaces.map(function (s) { return { id: 'sp-' + stSlug(s.name), name: s.name, url: s.url || '', custom: false }; }),
        ideas: p.ideas.map(function (txt, idx) { return { id: 'id-' + id + '-' + idx, text: txt, starred: false, done: false, custom: false }; }),
        note: ''
      };
    });
    return { version: 1, updated: null, feeds: feeds };
  }
  function piLoad() {
    var base = piFresh();
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(PI_KEY) || 'null'); } catch (e) { raw = null; }
    if (!raw || !raw.feeds) return base;
    Object.keys(base.feeds).forEach(function (id) {
      if (!raw.feeds[id]) raw.feeds[id] = base.feeds[id];
      else {
        if (!Array.isArray(raw.feeds[id].spaces)) raw.feeds[id].spaces = base.feeds[id].spaces;
        if (!Array.isArray(raw.feeds[id].ideas)) raw.feeds[id].ideas = base.feeds[id].ideas;
        if (typeof raw.feeds[id].note !== 'string') raw.feeds[id].note = '';
      }
    });
    return raw;
  }
  function piSave(data, touch) {
    if (touch !== false) data.updated = Date.now();
    try { localStorage.setItem(PI_KEY, JSON.stringify(data)); } catch (e) { toast('Could not save Post Ideas in this browser'); }
    if (!rsApplyingRemote && touch !== false) rsSchedulePush('ideas');
  }
  function piEnsureFeed(data, id) {
    if (!data.feeds[id]) data.feeds[id] = { spaces: [], ideas: [], note: '' };
    return data.feeds[id];
  }
  function piDaysSince(isoDate) {
    if (!isoDate) return null;
    var parts = String(isoDate).split('-');
    if (parts.length !== 3) return null;
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (isNaN(d.getTime())) return null;
    return Math.floor((Date.now() - d.getTime()) / 86400000);
  }
  function piNeedsLove(profile) {
    if (!profile) return false;
    if (profile.status === 'Needs Action' || profile.status === 'Drafts Ready' || profile.status === 'Flagged') return true;
    var days = piDaysSince(profile.lastPosted);
    return days === null || days >= 7;
  }
  function piDraftInRemotePost(feedId, title, caption, tags, spaceName) {
    var pb = PI_PLAYBOOK[feedId] || {};
    var d = rpEmptyDraft();
    d.targets = [feedId];
    d.title = title || '';
    d.caption = (spaceName ? ('[' + spaceName + '] ') : '') + (caption || '');
    d.tags = tags || pb.tags || '';
    rpDraft = d;
    rpView.composerOpen = true;
    state.vaultTab = 'post';
    renderVault();
    toast('Loaded idea into Remote Post composer');
  }
  function piSpinCombo(preferredFeedId) {
    var feeds = rpAllFeeds().filter(function (f) { return f.mode !== 'hub'; });
    var feed = preferredFeedId ? rpFeedById(preferredFeedId, feeds) : null;
    if (!feed) feed = feeds[Math.floor(Math.random() * feeds.length)] || rpAllFeeds()[0];
    var data = piLoad();
    var fd = piEnsureFeed(data, feed.id);
    var pb = PI_PLAYBOOK[feed.id] || {};
    var space = fd.spaces.length ? fd.spaces[Math.floor(Math.random() * fd.spaces.length)] : null;
    var idea = fd.ideas.length ? fd.ideas[Math.floor(Math.random() * fd.ideas.length)] : null;
    if (feed.id === 'tiktok') {
      var spaceName = space ? space.name : (pb.path || feed.platform);
      var ideaText = idea ? idea.text : (pb.bestFormat || 'Post a fresh SFW clip');
      piView.combo = {
        feed: feed,
        sfw: true,
        space: spaceName,
        idea: ideaText,
        format: pb.bestFormat || 'Strict SFW short video',
        cadence: pb.cadence || '',
        pair: null,
        vibe: null,
        title: feed.platform + ' · ' + spaceName,
        caption: ideaText,
        tags: rpFormatTags(pb.tags || '', 'comma')
      };
      return piView.combo;
    }
    var slot = W365_SLOTS[Math.floor(Math.random() * W365_SLOTS.length)];
    var pair = W365_PAIRS[slot.p] || W365_PAIRS[0];
    var vibe = w365Vibe(slot);
    var title = pair.name + ' (' + pair.cut + ') — ' + vibe.t;
    var caption = 'Locs down, booty out ✨ Wearing ' + pair.name + ' (' + pair.fam + ' · ' + pair.pattern + '). Vibe: ' + vibe.t + ' — ' + vibe.d;
    piView.combo = {
      feed: feed,
      space: space ? space.name : (pb.path || feed.platform),
      idea: idea ? idea.text : (pb.bestFormat || 'Post a fresh fit check'),
      pair: pair,
      vibe: vibe,
      title: title,
      caption: caption,
      tags: rpFormatTags([pair.cut.replace(/[^a-z0-9]+/gi, ''), pair.pattern.split(/[ ,/]+/)[0], pb.tags || 'malethong, ebony, pantyboy'].filter(Boolean).join(', '), 'comma')
    };
    return piView.combo;
  }

  function piCatalogGapSummary() {
    var items = state.items || [];
    if (!items.length) {
      return {
        headline: 'Catalog is ready for your first batch',
        detail: 'Add or import Drive items to unlock live gap detection across cuts (Thong, G-String, Side-Tie, Cheeky Brief) and fabrics (Lace/Mesh, Satin, Print).'
      };
    }
    var cutCounts = {}; CUTS.forEach(function (c) { cutCounts[c] = 0; });
    var patCounts = {}; PATTERNS.forEach(function (p) { patCounts[p] = 0; });
    var ready = 0;
    items.forEach(function (it) {
      if (it.cut && cutCounts[it.cut] !== undefined) cutCounts[it.cut]++;
      if (it.pattern && patCounts[it.pattern] !== undefined) patCounts[it.pattern]++;
      if (it.status === 'Ready to Post') ready++;
    });
    var leastCut = CUTS.slice().sort(function (a, b) { return cutCounts[a] - cutCounts[b]; })[0];
    var leastPat = PATTERNS.slice().sort(function (a, b) { return patCounts[a] - patCounts[b]; })[0];
    return {
      headline: ready ? (ready + ' Ready-to-Post item' + (ready === 1 ? '' : 's') + ' waiting in Catalog') : ('Shoot more ' + leastCut + ' & ' + leastPat),
      detail: 'Under-used in your Catalog: ' + leastCut + ' (' + cutCounts[leastCut] + ' items) & ' + leastPat + ' (' + patCounts[leastPat] + ' items).' + (ready ? (' Push your ' + ready + ' Ready items into Remote Post first!') : '')
    };
  }

  function piOpenAddSpace(data, feedId, platformName) {
    var nameIn = textInput('', 'e.g. Male Thongers, r/malethongs, Lace Category…');
    var urlIn = textInput('', 'Optional direct link https://…', 'url');
    var err = h('div', { class: 'v-err' });
    var ref = openSheet('Add Community / Space · ' + platformName, [
      field('Community, Category or Tag Name', nameIn),
      field('Direct Link (Optional)', urlIn),
      err,
      h('div', { class: 'v-savebar' }, [
        h('button', { type: 'button', class: 'v-btn primary', text: 'Add to ' + platformName, onclick: function () {
          var nm = nameIn.value.trim();
          if (!nm) { err.textContent = 'Enter a community, category, or tag name.'; return; }
          var fd = piEnsureFeed(data, feedId);
          fd.spaces.push({ id: 'sp-' + uid(), name: nm, url: stSafeUrl(urlIn.value.trim()), custom: true });
          piSave(data);
          ref.close();
          renderVault();
          toast('Added "' + nm + '" to ' + platformName);
        } })
      ])
    ]);
    setTimeout(function () { nameIn.focus(); }, 40);
  }

  function piOpenAddIdea(data, feedId, platformName) {
    var txtIn = textarea('', 'e.g. Film a 6-min satin thong try-on with purple backlight…');
    var err = h('div', { class: 'v-err' });
    var ref = openSheet('Add Post Idea · ' + platformName, [
      field('What to do / use more of', txtIn),
      err,
      h('div', { class: 'v-savebar' }, [
        h('button', { type: 'button', class: 'v-btn primary', text: 'Save Idea', onclick: function () {
          var t = txtIn.value.trim();
          if (!t) { err.textContent = 'Enter an idea first.'; return; }
          var fd = piEnsureFeed(data, feedId);
          fd.ideas.unshift({ id: 'id-' + uid(), text: t, starred: true, done: false, custom: true });
          piSave(data);
          ref.close();
          renderVault();
          toast('Saved idea for ' + platformName);
        } })
      ])
    ]);
    setTimeout(function () { txtIn.focus(); }, 40);
  }

  function piExport(data) {
    var out = { format: 'kaidagod_post_ideas', version: 1, exported: new Date().toISOString(), updated: data.updated, feeds: data.feeds };
    downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), 'post-ideas-' + stamp() + '.json');
    toast('Post Ideas exported');
  }
  function piImport(file) {
    file.text().then(function (txt) {
      var d = JSON.parse(txt);
      if (!d || d.format !== 'kaidagod_post_ideas' || !d.feeds) throw new Error('Not a Post Ideas export file.');
      piSave({ version: 1, updated: Date.now(), feeds: d.feeds }, false);
      renderVault();
      toast('Post Ideas imported');
    }).catch(function (e) { toast('Import failed: ' + (e && e.message || e)); });
  }

  function renderIdeasTab(root) {
    var data = piLoad();
    var feeds = rpAllFeeds();
    var stData = stLoad();
    var stById = {};
    (stData.profiles || []).forEach(function (p) { stById[p.id] = p; });

    root.appendChild(vaultRevealActiveTab(vaultTopBar('ideas')));

    var needsLoveList = feeds.filter(function (f) { return piNeedsLove(stById[f.id]); });
    var starredCount = 0;
    feeds.forEach(function (f) {
      var fd = piEnsureFeed(data, f.id);
      fd.ideas.forEach(function (i) { if (i.starred) starredCount++; });
    });
    var readyCat = state.items.filter(function (it) { return it.status === 'Ready to Post'; }).length;

    var stats = h('div', { class: 'v-stats pi-stats' }, [
      stat(feeds.length, 'Tailored Links'),
      stat(needsLoveList.length, 'Needs Love / Action', true),
      stat(readyCat, 'Ready in Catalog'),
      stat(starredCount, 'Starred Focus Ideas')
    ]);

    /* ---- Live Smart Radar ("What You Should Post More Of Right Now") ---- */
    if (!piView.combo) piSpinCombo();
    var combo = piView.combo;
    var catGap = piCatalogGapSummary();

    var priorityProfiles = needsLoveList.slice().sort(function (a, b) {
      var pa = stById[a.id] || {}, pb = stById[b.id] || {};
      var pri = function (s) { return s === 'Needs Action' ? 0 : (s === 'Drafts Ready' ? 1 : (s === 'Flagged' ? 2 : 3)); };
      return pri(pa.status) - pri(pb.status);
    }).slice(0, 5);

    var radarOverdue = h('div', { class: 'pi-rcard' }, [
      h('div', { class: 'pi-rhead' }, [h('span', { class: 'pi-rkicker', text: 'LIVE FROM STATUS & INSIGHTS' }), h('b', { text: 'Feeds Needing Action or Fresh Drops' })]),
      priorityProfiles.length
        ? h('div', { class: 'pi-rchips' }, priorityProfiles.map(function (f) {
            var pr = stById[f.id] || {};
            var days = piDaysSince(pr.lastPosted);
            var tag = (pr.status === 'Needs Action' || pr.status === 'Drafts Ready' || pr.status === 'Flagged')
              ? pr.status
              : (days === null ? 'No post logged' : (days + 'd ago'));
            return h('button', { type: 'button', class: 'v-chip', text: f.platform + ' · ' + tag, onclick: function () {
              piView.filter = 'All';
              piView.q = f.platform;
              renderVault();
            } });
          }))
        : h('p', { class: 'v-note', text: 'Every profile has a recent post logged — nice momentum!' }),
      h('div', { class: 'v-note', style: 'margin-top:6px', text: 'Tap any feed chip above to filter straight to its communities & posting playbook.' })
    ]);

    var radarCatalog = h('div', { class: 'pi-rcard' }, [
      h('div', { class: 'pi-rhead' }, [h('span', { class: 'pi-rkicker', text: 'LIVE FROM CATALOG & ARCHIVE' }), h('b', { text: catGap.headline })]),
      h('p', { class: 'v-note', style: 'margin:4px 0 8px', text: catGap.detail }),
      h('div', { class: 'v-actions' }, [
        h('button', { type: 'button', class: 'v-btn small', text: 'Open Catalog', onclick: function () { state.vaultTab = 'catalog'; renderVault(); } }),
        h('button', { type: 'button', class: 'v-btn small', text: 'Open Remote Post', onclick: function () { state.vaultTab = 'post'; renderVault(); } })
      ])
    ]);

    var radarSpin = h('div', { class: 'pi-rcard pi-rspin' }, [
      h('div', { class: 'pi-rhead' }, [h('span', { class: 'pi-rkicker', text: '365 WHEEL × 22 FEEDS GENERATOR' }), h('b', { text: combo.feed.platform + ' › ' + combo.space })]),
      combo.pair
        ? h('div', { class: 'pi-combo-pair', text: 'Pair: ' + combo.pair.name + ' (' + combo.pair.cut + ' · ' + combo.pair.fam + ')' })
        : h('div', { class: 'pi-combo-pair', text: 'Format: ' + (combo.format || 'Strict SFW short video') }),
      combo.vibe
        ? h('div', { class: 'pi-combo-vibe', text: 'Vibe: ' + combo.vibe.t + ' — ' + combo.vibe.d })
        : h('div', { class: 'pi-combo-vibe', text: 'Cadence: ' + (combo.cadence || 'Strict SFW only') }),
      h('div', { class: 'pi-combo-tip', text: 'Angle: ' + combo.idea }),
      h('div', { class: 'v-actions', style: 'margin-top:8px' }, [
        h('button', { type: 'button', class: 'v-btn small', text: '🎲 Spin New Idea', onclick: function () { piSpinCombo(); renderVault(); } }),
        h('button', { type: 'button', class: 'v-btn small primary', text: '→ Draft in Remote Post', onclick: function () { piDraftInRemotePost(combo.feed.id, combo.title, combo.caption, combo.tags, combo.space); } })
      ])
    ]);

    var radar = h('section', { class: 'pi-radar', 'aria-label': 'Smart Posting Radar' }, [radarOverdue, radarCatalog, radarSpin]);

    /* ---- Toolbar & Filters ---- */
    var importInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
    importInput.addEventListener('change', function () { if (importInput.files && importInput.files[0]) piImport(importInput.files[0]); importInput.value = ''; });

    var search = h('input', { class: 'v-search st-search', type: 'search', placeholder: 'Search platform, community (e.g. Male Thongers), tag, or idea…', value: piView.q, 'aria-label': 'Search Post Ideas' });
    var chips = h('div', { class: 'v-frow st-chips' });
    var countEl = h('div', { class: 'v-count' });
    var gridEl = h('div', { class: 'pi-grid' });

    var filterDefs = [
      { id: 'All', label: 'All (' + feeds.length + ')' },
      { id: 'Needs Love', label: 'Needs Love (' + needsLoveList.length + ')' },
      { id: 'Starred', label: 'Starred (' + starredCount + ')' },
      { id: 'Featured', label: 'Featured' },
      { id: 'Video & Clips', label: 'Video & Clips' },
      { id: 'Live & Fan Platforms', label: 'Live & Fan' },
      { id: 'Socials & Microblogs', label: 'Socials' },
      { id: 'Directories & Extras', label: 'Directories' }
    ];

    function drawChips() {
      chips.textContent = '';
      filterDefs.forEach(function (fd) {
        chips.appendChild(h('button', { type: 'button', class: 'v-chip' + (piView.filter === fd.id ? ' on' : ''), text: fd.label, onclick: function () {
          piView.filter = fd.id;
          drawChips();
          drawGrid();
        } }));
      });
    }

    function matchesCard(f) {
      var fd = piEnsureFeed(data, f.id);
      var pb = PI_PLAYBOOK[f.id] || {};
      var pr = stById[f.id];
      if (piView.filter === 'Needs Love' && !piNeedsLove(pr)) return false;
      else if (piView.filter === 'Starred' && !fd.ideas.some(function (i) { return i.starred; })) return false;
      else if (piView.filter !== 'All' && piView.filter !== 'Needs Love' && piView.filter !== 'Starred' && f.category !== piView.filter) return false;
      var q = piView.q.trim().toLowerCase();
      if (!q) return true;
      var hay = [
        f.platform, f.handle, f.category, pb.path || '', pb.bestFormat || '', pb.tags || '', fd.note || '',
        fd.spaces.map(function (s) { return s.name; }).join(' '),
        fd.ideas.map(function (i) { return i.text; }).join(' ')
      ].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    }

    function drawGrid() {
      gridEl.textContent = '';
      var shown = feeds.filter(matchesCard);
      countEl.textContent = shown.length + ' of ' + feeds.length + ' profile playbooks';
      if (!shown.length) {
        gridEl.appendChild(h('div', { class: 'v-empty', style: 'grid-column:1/-1' }, [
          h('b', { text: 'No matching playbooks' }),
          'Try clearing the search or choosing another filter.'
        ]));
        return;
      }
      shown.forEach(function (f) {
        var fd = piEnsureFeed(data, f.id);
        var pb = PI_PLAYBOOK[f.id] || { path: f.platform + ' > Feed', cadence: 'Regular drops', bestFormat: f.hint || 'Share tailored updates', tags: 'malethong, ebony, pantyboy' };
        var pr = stById[f.id] || {};
        var days = piDaysSince(pr.lastPosted);
        var freshLabel = pr.lastPosted ? (days === 0 ? 'Posted today' : (days + 'd ago')) : 'Not posted yet';
        var needs = piNeedsLove(pr);

        var spaceChips = h('div', { class: 'pi-spaces' }, fd.spaces.map(function (sp) {
          return h('span', { class: 'pi-sp-wrap' }, [
            sp.url
              ? h('a', { class: 'pi-sp-chip linked', href: sp.url, target: '_blank', rel: 'noopener noreferrer', title: 'Open ' + sp.name, text: sp.name + ' ↗' })
              : h('button', { type: 'button', class: 'pi-sp-chip', title: 'Copy "' + sp.name + '"', text: sp.name, onclick: function () { copyText(sp.name, sp.name); } }),
            sp.custom ? h('button', { type: 'button', class: 'pi-sp-del', 'aria-label': 'Remove ' + sp.name, text: '×', onclick: function () {
              fd.spaces = fd.spaces.filter(function (x) { return x.id !== sp.id; });
              piSave(data); drawGrid();
            } }) : null
          ]);
        }).concat([
          h('button', { type: 'button', class: 'pi-sp-add', text: '+ Add Space', onclick: function () { piOpenAddSpace(data, f.id, f.platform); } })
        ]));

        var ideaList = h('ul', { class: 'pi-ideas' }, fd.ideas.map(function (idea) {
          return h('li', { class: 'pi-idea' + (idea.starred ? ' star' : '') + (idea.done ? ' done' : '') }, [
            h('button', { type: 'button', class: 'pi-star' + (idea.starred ? ' on' : ''), title: idea.starred ? 'Unstar idea' : 'Star as "Use More Of"', text: idea.starred ? '★' : '☆', onclick: function () {
              idea.starred = !idea.starred;
              piSave(data); renderVault();
            } }),
            h('span', { class: 'pi-idea-txt', text: idea.text, onclick: function () {
              idea.done = !idea.done;
              piSave(data); drawGrid();
            } }),
            h('div', { class: 'pi-idea-btns' }, [
              h('button', { type: 'button', class: 'pi-mini', title: 'Send this idea straight to Remote Post', text: '→ Draft', onclick: function () {
                piDraftInRemotePost(f.id, f.platform + ' Drop', idea.text, pb.tags, fd.spaces[0] ? fd.spaces[0].name : '');
              } }),
              idea.custom ? h('button', { type: 'button', class: 'pi-mini del', title: 'Delete custom idea', text: '×', onclick: function () {
                fd.ideas = fd.ideas.filter(function (x) { return x.id !== idea.id; });
                piSave(data); renderVault();
              } }) : null
            ])
          ]);
        }));

        var noteIn = h('input', { type: 'text', class: 'st-in pi-note-in', placeholder: 'Personal note for ' + f.platform + ' (what performed best, links, rules)…', value: fd.note || '', 'aria-label': 'Personal note for ' + f.platform });
        noteIn.addEventListener('input', function () { fd.note = noteIn.value; piSave(data); });

        gridEl.appendChild(h('article', { class: 'pi-card' + (needs ? ' needs' : '') }, [
          h('div', { class: 'pi-chead' }, [
            h('div', { class: 'pi-cid' }, [
              h('div', { class: 'pi-cpath', text: pb.path }),
              h('div', { class: 'pi-ctitle' }, [
                h('b', { text: f.platform }),
                f.handle ? h('span', { class: 'pi-chandle', text: f.handle }) : null
              ])
            ]),
            h('div', { class: 'pi-cbadges' }, [
              pr.status ? h('span', { class: 'pi-badge ' + (needs ? 'warn' : 'ok'), text: pr.status }) : null,
              h('span', { class: 'pi-badge', text: freshLabel })
            ])
          ]),
          pr.note ? h('div', { class: 'pi-stnote', text: 'Tracker note: ' + pr.note }) : null,
          h('div', { class: 'pi-sec-lbl', text: 'Communities / Categories / Spaces to Use' }),
          spaceChips,
          h('div', { class: 'pi-sec-lbl', style: 'margin-top:8px' }, [
            h('span', { text: 'What to Post / Use More Of' }),
            h('span', { class: 'pi-cadence', text: pb.cadence })
          ]),
          ideaList,
          h('div', { class: 'pi-meta-box' }, [
            h('div', { class: 'pi-format' }, [h('b', { text: 'Best Format: ' }), pb.bestFormat]),
            pb.tags ? h('div', { class: 'pi-tags-row' }, [
              h('span', { class: 'pi-tags-txt', text: 'Tags: ' + pb.tags }),
              h('button', { type: 'button', class: 'pi-mini', text: 'Copy Tags', onclick: function () { copyText(pb.tags, f.platform + ' tags'); } })
            ]) : null
          ]),
          noteIn,
          h('div', { class: 'pi-cactions' }, [
            h('button', { type: 'button', class: 'v-btn small primary', text: '→ Draft in Remote Post', onclick: function () {
              var star = fd.ideas.filter(function (i) { return i.starred; })[0] || fd.ideas[0];
              piDraftInRemotePost(f.id, '', star ? star.text : '', pb.tags, fd.spaces[0] ? fd.spaces[0].name : '');
            } }),
            h('button', { type: 'button', class: 'v-btn small', text: '+ Add Idea', onclick: function () { piOpenAddIdea(data, f.id, f.platform); } }),
            h('button', { type: 'button', class: 'v-btn small', text: '🎲 Spin Pair', onclick: function () { piSpinCombo(f.id); renderVault(); root.scrollTop = 0; } }),
            f.uploadUrl ? h('a', { class: 'v-btn small rp-alink', href: f.uploadUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open ↗' }) : null
          ])
        ]));
      });
    }

    search.addEventListener('input', function () { piView.q = search.value; drawGrid(); });
    drawChips();
    drawGrid();

    var foot = h('div', { class: 'st-foot' }, [
      h('p', { class: 'v-note', text: 'Private · custom communities, starred focus ideas & notes auto-sync across devices via Relay when connected.' }),
      h('button', { type: 'button', class: 'v-btn small danger', text: 'Reset Defaults', onclick: function () {
        if (!confirm('Reset Post Ideas to the default 22-link playbook? Your custom communities and ideas will be cleared.')) return;
        piSave(piFresh(), true);
        piView = { filter: 'All', q: '', combo: null };
        renderVault();
        toast('Post Ideas reset to defaults');
      } })
    ]);

    root.appendChild(h('main', { class: 'v-main pi-main' }, [
      h('div', { class: 'v-h1' }, [
        h('div', {}, [
          h('h2', { text: 'Post Ideas & Playbook' }),
          h('div', { class: 'v-sub', text: 'Communities, categories & what to post more of across all ' + feeds.length + ' Public Hub links · Private' })
        ]),
        h('div', { class: 'v-actions' }, [
          h('button', { type: 'button', class: 'v-btn small primary', text: '🎲 Spin Random Idea', onclick: function () { piSpinCombo(); renderVault(); } }),
          h('button', { type: 'button', class: 'v-btn small', text: 'Export JSON', onclick: function () { piExport(data); } }),
          h('button', { type: 'button', class: 'v-btn small', text: 'Import JSON', onclick: function () { importInput.click(); } }),
          importInput
        ])
      ]),
      stats,
      radar,
      h('div', { class: 'st-tools' }, [search]),
      chips,
      countEl,
      gridEl,
      foot
    ]));
  }

  /* ---------- Pull-to-refresh (Public Hub + all Vault tabs) ---------- */
  var PTR_TAB_KEY = 'kaidagod_vault_tab';
  var PTR_VALID_TABS = ['catalog', 'status', 'wheel', 'post', 'ideas', 'drive', 'photos'];
  var ptrEl = null, ptrIco = null, ptrTxt = null, ptrReloading = false;

  function triggerPageReload() {
    if (ptrReloading) return;
    ptrReloading = true;
    try {
      if (state.unlocked) sessionStorage.setItem(PTR_TAB_KEY, state.vaultTab || 'catalog');
      else sessionStorage.removeItem(PTR_TAB_KEY);
    } catch (e) {}
    closeOverlays();
    if (ptrEl) {
      ptrEl.classList.remove('ready');
      ptrEl.classList.add('show', 'loading');
      ptrEl.style.transform = 'translate(-50%, 14px)';
      ptrEl.style.opacity = '1';
      if (ptrIco) ptrIco.textContent = '↻';
      if (ptrTxt) ptrTxt.textContent = 'Reloading…';
    }
    setTimeout(function () { location.reload(); }, 180);
  }

  function initPullToRefresh() {
    if (ptrEl) return;
    ptrIco = h('span', { class: 'v-ptr-ico', 'aria-hidden': 'true', text: '↓' });
    ptrTxt = h('span', { class: 'v-ptr-txt', text: 'Pull down to reload' });
    ptrEl = h('div', { class: 'v-ptr', role: 'status', 'aria-live': 'polite' }, [ptrIco, ptrTxt]);
    document.body.appendChild(ptrEl);

    var THRESHOLD = 72;
    var startY = 0, startX = 0, pulling = false, dist = 0, vibed = false;

    function scrollTopNow() {
      if (state.unlocked && state.root) return state.root.scrollTop || 0;
      return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
    }
    function shouldIgnore(target) {
      if (!target || !target.closest) return false;
      return !!target.closest('.v-overlay, .w-lightbox, .w-canvas, .v-switch, .v-frow, input, textarea, select');
    }
    function resetPill() {
      pulling = false; dist = 0; vibed = false;
      if (!ptrEl || ptrReloading) return;
      ptrEl.classList.remove('dragging', 'ready', 'show');
      ptrEl.style.transform = '';
      ptrEl.style.opacity = '';
    }

    document.addEventListener('touchstart', function (e) {
      if (ptrReloading || !e.touches || e.touches.length !== 1) return;
      if (shouldIgnore(e.target)) { pulling = false; return; }
      if (scrollTopNow() > 2) { pulling = false; return; }
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      pulling = true;
      dist = 0;
      vibed = false;
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!pulling || ptrReloading || !e.touches || e.touches.length !== 1) return;
      var dy = e.touches[0].clientY - startY;
      var dx = Math.abs(e.touches[0].clientX - startX);
      if (dist === 0) {
        if (dy <= 8 || dx > dy * 0.75 || scrollTopNow() > 2) {
          if (dy < -4 || dx > 14) pulling = false;
          return;
        }
      }
      if (dy <= 0) { resetPill(); return; }
      dist = Math.min(126, (dy - 8) * 0.55);
      if (e.cancelable) e.preventDefault();
      var ready = dist >= THRESHOLD;
      ptrEl.classList.add('dragging', 'show');
      ptrEl.classList.toggle('ready', ready);
      ptrEl.style.transform = 'translate(-50%, ' + Math.round(Math.min(72, dist - 42)) + 'px)';
      ptrEl.style.opacity = String(Math.min(1, dist / 40));
      ptrIco.textContent = ready ? '↻' : '↓';
      ptrTxt.textContent = ready ? 'Release to reload' : 'Pull down to reload';
      if (ready && !vibed) {
        vibed = true;
        if (navigator.vibrate) try { navigator.vibrate(12); } catch (err) {}
      } else if (!ready) {
        vibed = false;
      }
    }, { passive: false });

    document.addEventListener('touchend', function () {
      if (!pulling || ptrReloading) return;
      if (dist >= THRESHOLD) {
        pulling = false;
        triggerPageReload();
      } else {
        resetPill();
      }
    }, { passive: true });

    document.addEventListener('touchcancel', resetPill, { passive: true });
  }

  /* ---------- entry points ---------- */
  function init() {
    try {
      var savedTab = sessionStorage.getItem(PTR_TAB_KEY);
      if (savedTab && PTR_VALID_TABS.indexOf(savedTab) >= 0) state.vaultTab = savedTab;
    } catch (e) {}
    rpHandleRelayReturn();
    rsBindListeners();
    gpBindListeners();
    initPullToRefresh();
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
