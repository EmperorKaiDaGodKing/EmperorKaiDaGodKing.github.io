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
    root: null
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
    bodyNodes.forEach(function (n) { if (n) sheet.appendChild(n); });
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
    var nodes = [];
    var title = null;
    if (!opts.noTitle) { title = textInput(model.title, 'Teaser title'); title.addEventListener('input', function () { model.title = title.value; }); nodes.push(field('Title / Teaser Title', title)); }
    var album = selectEl(albumOptions(), model.albumId);
    album.addEventListener('change', function () { model.albumId = album.value; });
    var cut = selectEl(CUTS.map(function (c) { return { value: c, label: c }; }), model.cut || 'Thong');
    cut.addEventListener('change', function () { model.cut = cut.value; });
    nodes.push(h('div', { class: 'v-row2' }, [field('Album', album), field('Cut', cut)]));
    var color = textInput(model.color, 'e.g. black, red, lime green');
    color.addEventListener('input', function () { model.color = color.value; });
    var pattern = selectEl(PATTERNS.map(function (p) { return { value: p, label: p }; }), model.pattern || 'Solid');
    pattern.addEventListener('change', function () { model.pattern = pattern.value; });
    nodes.push(h('div', { class: 'v-row2' }, [field('Color', color), field('Pattern', pattern)]));
    nodes.push(field('Face Check', segmented([
      { value: 'faceless', label: 'Faceless (Public-Safe)', tone: 'safe' },
      { value: 'visible', label: 'Face Visible (Private Only)', tone: 'visible' }
    ], model.face || 'faceless', function (v) { model.face = v; }, 'face')));
    nodes.push(field('Toy', segmented([
      { value: 'no', label: 'No Toy' }, { value: 'yes', label: 'With Toy' }
    ], model.toy ? 'yes' : 'no', function (v) { model.toy = v === 'yes'; })));
    nodes.push(field('Status', segmented(STATUSES.map(function (s) { return { value: s, label: s }; }), model.status || 'Raw', function (v) { model.status = v; })));
    nodes.push(field('Target Platforms', chipMulti(PLATFORMS, model.platforms || [], function (v) { model.platforms = v; })));
    var cap = textarea(model.caption, 'Draft caption or copy'); cap.addEventListener('input', function () { model.caption = cap.value; });
    nodes.push(field('Post Kit · Draft Caption / Copy', cap));
    var tags = textInput(model.tags, '#thong #pantyboy ...'); tags.addEventListener('input', function () { model.tags = tags.value; });
    nodes.push(field('Post Kit · Tags / Hashtags', tags));
    var src = textInput(model.sourceLink, 'Optional link to the source file', 'url'); src.addEventListener('input', function () { model.sourceLink = src.value; });
    nodes.push(field('Post Kit · Source Link (optional)', src));
    var notes = textarea(model.notes, 'Private notes'); notes.addEventListener('input', function () { model.notes = notes.value; });
    nodes.push(field('Post Kit · Private Notes', notes));
    return nodes;
  }

  /* ---------- Add Item ---------- */
  function openAdd() {
    var queue = []; // {file, thumb, title, kind}
    var linkMode = false;
    var model = defaults();
    if (state.filters.album !== 'all') model.albumId = state.filters.album;

    var fileInput = h('input', { type: 'file', accept: 'image/*,video/*', multiple: true });
    var progress = h('div', { class: 'v-progress' });
    var drop = h('div', { class: 'v-drop' }, [
      h('p', { text: 'Choose photos or videos from this device, or drag and drop them here.' }),
      h('button', { class: 'v-btn primary', type: 'button', onclick: function () { fileInput.click(); }, text: 'Choose Photos / Videos' }),
      fileInput, progress
    ]);
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
    fileInput.addEventListener('change', function () { addFiles(fileInput.files); fileInput.value = ''; });

    var queueBox = h('div', { class: 'v-queue' });
    function renderQueue() {
      queueBox.textContent = '';
      queue.forEach(function (q, i) {
        var thumb = q.thumb ? h('img', { src: URL.createObjectURL(q.thumb), alt: '' }) : h('div', { class: 'v-qph', text: q.kind === 'video' ? 'VIDEO' : 'FILE' });
        var t = h('input', { type: 'text', value: q.title, placeholder: 'Teaser title' });
        t.addEventListener('input', function () { q.title = t.value; });
        queueBox.appendChild(h('div', { class: 'v-qitem' }, [thumb, t, h('button', { type: 'button', 'aria-label': 'Remove', text: '×', onclick: function () { queue.splice(i, 1); renderQueue(); } })]));
      });
    }
    function addFiles(files) {
      var list = Array.prototype.slice.call(files || []).filter(function (f) { return /^(image|video)\//.test(f.type) || /\.(heic|heif|mov|mp4|jpe?g|png|webp)$/i.test(f.name); });
      if (!list.length) return;
      var n = 0; progress.textContent = 'Preparing previews…';
      var chain = Promise.resolve();
      list.forEach(function (f) {
        chain = chain.then(function () { return makeThumb(f); }).then(function (thumb) {
          queue.push({ file: f, thumb: thumb, title: queue.length === 0 && model.title ? model.title : f.name.replace(/\.[^.]+$/, ''), kind: /^video\//.test(f.type) || /\.(mov|mp4)$/i.test(f.name) ? 'video' : 'image' });
          n++; progress.textContent = 'Preparing previews… ' + n + '/' + list.length;
        });
      });
      chain.then(function () { progress.textContent = ''; renderQueue(); });
    }

    var linkUrl = textInput('', 'https://… link to the file', 'url');
    var linkTitle = textInput('', 'Teaser title');
    var linkBox = h('div', { hidden: true }, [field('Link', linkUrl), field('Title / Teaser Title', linkTitle)]);
    var modeSeg = segmented([{ value: 'files', label: 'Upload Files' }, { value: 'link', label: 'Link Only' }], 'files', function (v) {
      linkMode = v === 'link';
      drop.hidden = linkMode; queueBox.hidden = linkMode; linkBox.hidden = !linkMode;
    });

    var saveBtn = h('button', { class: 'v-btn primary', type: 'button', text: 'Save to Catalog' });
    var body = [field('Add From', modeSeg), drop, queueBox, linkBox].concat(metaFields(model, { noTitle: false }), [
      h('div', { class: 'v-note', text: 'Files stay in this browser only. Nothing is uploaded.' }),
      h('div', { class: 'v-detail-actions', style: 'margin-top:12px' }, [saveBtn])
    ]);
    // The shared Title field is used for link-only and single defaults; per-file titles live in the queue.
    var ref = openSheet('Add Item', body, { wide: true });

    saveBtn.addEventListener('click', function () {
      var now = Date.now();
      var base = { albumId: model.albumId, cut: model.cut, color: model.color.trim(), pattern: model.pattern, face: model.face, toy: model.toy, status: model.status, platforms: model.platforms.slice(), caption: model.caption, tags: model.tags, sourceLink: model.sourceLink.trim(), notes: model.notes };
      var newItems = [];
      if (linkMode) {
        var url = linkUrl.value.trim();
        if (!url) { toast('Add a link first.'); return; }
        newItems.push(Object.assign({ id: uid(), kind: 'link', title: linkTitle.value.trim() || model.title.trim() || 'Linked item', link: url, sourceLink: base.sourceLink || url, blob: null, thumb: null, mime: '', size: 0, created: now, updated: now }, base, { sourceLink: base.sourceLink || url }));
      } else {
        if (!queue.length) { toast('Choose at least one photo or video, or switch to Link Only.'); return; }
        queue.forEach(function (q, i) {
          newItems.push(Object.assign({ id: uid(), kind: q.kind, title: (q.title || '').trim() || 'Untitled', blob: q.file, thumb: q.thumb, mime: q.file.type, size: q.file.size, fileName: q.file.name, created: now + i, updated: now + i }, base));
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
    root.appendChild(h('div', { class: 'v-top' }, [
      h('div', { class: 'v-switch', role: 'tablist' }, [
        h('button', { type: 'button', role: 'tab', text: 'Public Hub', onclick: lock }),
        h('button', { type: 'button', role: 'tab', class: 'on', 'aria-selected': 'true', text: 'Catalog & Archive' })
      ]),
      h('button', { type: 'button', class: 'v-lockbtn', onclick: lock, text: 'Hide / Lock' })
    ]));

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
