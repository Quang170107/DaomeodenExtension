(() => {
  'use strict';

  const STORAGE_KEY = 'followedComics';
  const ORIGIN = 'https://daomeoden.net';

  function isValidDmdUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === 'https:' && parsed.hostname === 'daomeoden.net';
    } catch {
      return false;
    }
  }

  function isValidImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function validateImportComic(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' || typeof raw.id === 'number'
      ? String(raw.id).trim()
      : '';
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (!id || !title || !isValidDmdUrl(url) || !url.includes('/truyen-tranh/')) {
      return null;
    }

    const cover = isValidImageUrl(raw.cover) ? raw.cover.trim() : '';
    const latestChapter =
      typeof raw.latestChapter === 'string' ? raw.latestChapter.trim() : '';
    const latestChapterUrl = isValidDmdUrl(raw.latestChapterUrl)
      ? raw.latestChapterUrl.trim()
      : '';
    const lastReadChapter =
      typeof raw.lastReadChapter === 'string' ? raw.lastReadChapter.trim() : '';
    const lastReadUrl = isValidDmdUrl(raw.lastReadUrl)
      ? raw.lastReadUrl.trim()
      : '';
    const followedAt = Number.isFinite(raw.followedAt) ? raw.followedAt : Date.now();
    const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : followedAt;

    return {
      id,
      slug: typeof raw.slug === 'string' && raw.slug.trim() ? raw.slug.trim() : id,
      title,
      url,
      cover,
      latestChapter,
      latestChapterUrl,
      lastReadChapter,
      lastReadUrl,
      followedAt,
      updatedAt,
    };
  }

  function parseImportPayload(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, error: 'Tệp JSON không hợp lệ.' };
    }

    let entries = [];
    if (Array.isArray(parsed)) {
      entries = parsed;
    } else if (parsed && typeof parsed === 'object') {
      if (parsed[STORAGE_KEY] && typeof parsed[STORAGE_KEY] === 'object') {
        entries = Array.isArray(parsed[STORAGE_KEY])
          ? parsed[STORAGE_KEY]
          : Object.values(parsed[STORAGE_KEY]);
      } else {
        entries = Object.values(parsed);
      }
    } else {
      return { ok: false, error: 'Cấu trúc JSON không được hỗ trợ.' };
    }

    const valid = {};
    let rejected = 0;
    for (const item of entries) {
      const clean = validateImportComic(item);
      if (clean) {
        valid[clean.id] = clean;
      } else {
        rejected += 1;
      }
    }

    if (Object.keys(valid).length === 0) {
      return { ok: false, error: 'Không có truyện hợp lệ từ daomeoden.net trong tệp.' };
    }

    return { ok: true, comics: valid, rejected };
  }

  function mergeComicMaps(existingMap, incomingMap) {
    const out = { ...(existingMap || {}) };
    const now = Date.now();
    for (const [id, inc] of Object.entries(incomingMap)) {
      const ex = out[id];
      if (!ex) {
        out[id] = inc;
        continue;
      }
      out[id] = {
        ...ex,
        ...inc,
        title: inc.title || ex.title,
        cover: inc.cover || ex.cover,
        latestChapter: inc.latestChapter || ex.latestChapter,
        latestChapterUrl: inc.latestChapterUrl || ex.latestChapterUrl,
        lastReadChapter: inc.lastReadChapter || ex.lastReadChapter,
        lastReadUrl: inc.lastReadUrl || ex.lastReadUrl,
        followedAt: Math.min(ex.followedAt || now, inc.followedAt || now),
        updatedAt: Math.max(ex.updatedAt || 0, inc.updatedAt || 0, now),
      };
    }
    return out;
  }

  if (typeof chrome === 'undefined' || !chrome.storage) {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = {
        isValidDmdUrl,
        validateImportComic,
        parseImportPayload,
        mergeComicMaps,
      };
    }
    return;
  }

  const countBadge = document.getElementById('count-badge');
  const listEl = document.getElementById('comic-list');
  const emptyEl = document.getElementById('empty-state');
  const exportBtn = document.getElementById('export-btn');
  const importBtn = document.getElementById('import-btn');
  const importInput = document.getElementById('import-input');
  const statusBar = document.getElementById('status-bar');

  let statusTimer = null;

  function showStatus(msg, isError) {
    if (statusTimer !== null) clearTimeout(statusTimer);
    statusBar.textContent = msg;
    statusBar.classList.toggle('error', Boolean(isError));
    statusBar.hidden = false;
    statusTimer = setTimeout(() => {
      statusBar.hidden = true;
    }, 3500);
  }

  function openTab(url) {
    if (!isValidDmdUrl(url)) return;
    chrome.tabs.create({ url });
  }

  function createComicRow(comic) {
    const li = document.createElement('li');
    li.className = 'comic-item';

    // Cover
    const coverWrap = document.createElement('div');
    coverWrap.className = 'cover-wrap';
    const fallback = document.createElement('span');
    fallback.className = 'cover-fallback';
    fallback.textContent = (comic.title || '?').trim().charAt(0).toUpperCase();

    if (isValidImageUrl(comic.cover)) {
      const img = document.createElement('img');
      img.className = 'cover-img';
      img.referrerPolicy = 'no-referrer';
      img.alt = comic.title || '';
      img.src = comic.cover;
      img.addEventListener('error', () => {
        img.remove();
        coverWrap.appendChild(fallback);
      }, { once: true });
      coverWrap.appendChild(img);
    } else {
      coverWrap.appendChild(fallback);
    }

    // Info
    const info = document.createElement('div');
    info.className = 'comic-info';

    const titleLink = document.createElement('a');
    titleLink.className = 'comic-title';
    titleLink.textContent = comic.title || comic.id;
    titleLink.href = isValidDmdUrl(comic.url) ? comic.url : ORIGIN;
    titleLink.addEventListener('click', (e) => {
      e.preventDefault();
      openTab(titleLink.href);
    });
    info.appendChild(titleLink);

    const progress = document.createElement('div');
    progress.className = 'progress-line';

    if (comic.lastReadChapter && isValidDmdUrl(comic.lastReadUrl)) {
      const resume = document.createElement('a');
      resume.className = 'resume-link';
      resume.href = comic.lastReadUrl;
      resume.textContent = `Đọc tiếp: ${comic.lastReadChapter}`;
      resume.addEventListener('click', (e) => {
        e.preventDefault();
        openTab(comic.lastReadUrl);
      });
      progress.appendChild(resume);
    }

    if (comic.latestChapter) {
      const latest = document.createElement('span');
      latest.className = 'latest-text';
      latest.textContent = `Mới nhất: ${comic.latestChapter}`;
      progress.appendChild(latest);
    }

    if (progress.childNodes.length > 0) {
      info.appendChild(progress);
    }

    // Delete
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'delete-btn';
    delBtn.title = 'Xóa khỏi danh sách';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => {
      chrome.storage.local.get(STORAGE_KEY, (res) => {
        const map =
          res && res[STORAGE_KEY] && typeof res[STORAGE_KEY] === 'object'
            ? { ...res[STORAGE_KEY] }
            : {};
        delete map[comic.id];
        chrome.storage.local.set({ [STORAGE_KEY]: map });
      });
    });

    li.appendChild(coverWrap);
    li.appendChild(info);
    li.appendChild(delBtn);
    return li;
  }

  function render(map) {
    const safeMap = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    const items = Object.values(safeMap)
      .filter((c) => c && typeof c === 'object' && isValidDmdUrl(c.url))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    countBadge.textContent = String(items.length);
    listEl.textContent = '';

    if (items.length === 0) {
      emptyEl.hidden = false;
      return;
    }

    emptyEl.hidden = true;
    const frag = document.createDocumentFragment();
    for (const comic of items) {
      frag.appendChild(createComicRow(comic));
    }
    listEl.appendChild(frag);
  }

  function loadInitial() {
    chrome.storage.local.get(STORAGE_KEY, (res) => {
      render(res && res[STORAGE_KEY]);
    });
  }

  exportBtn.addEventListener('click', () => {
    chrome.storage.local.get(STORAGE_KEY, (res) => {
      const map = (res && res[STORAGE_KEY]) || {};
      const payload = JSON.stringify({ [STORAGE_KEY]: map }, null, 2);
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'daomeoden-followed-comics.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showStatus(`Đã xuất ${Object.keys(map).length} truyện.`);
    });
  });

  importBtn.addEventListener('click', () => {
    importInput.value = '';
    importInput.click();
  });

  importInput.addEventListener('change', () => {
    const file = importInput.files && importInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseImportPayload(String(reader.result || ''));
      if (!parsed.ok) {
        showStatus(parsed.error, true);
        return;
      }
      chrome.storage.local.get(STORAGE_KEY, (res) => {
        const merged = mergeComicMaps(res && res[STORAGE_KEY], parsed.comics);
        chrome.storage.local.set({ [STORAGE_KEY]: merged }, () => {
          const count = Object.keys(parsed.comics).length;
          const extra = parsed.rejected > 0 ? ` (bỏ qua ${parsed.rejected} mục lỗi)` : '';
          showStatus(`Đã nhập ${count} truyện${extra}.`);
        });
      });
    };
    reader.onerror = () => showStatus('Không thể đọc tệp đã chọn.', true);
    reader.readAsText(file, 'utf-8');
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEY]) {
      render(changes[STORAGE_KEY].newValue);
    }
  });

  loadInitial();
})();
