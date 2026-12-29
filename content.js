(() => {
  'use strict';

  if (window.__DMD_EXT_CONTENT__) return;
  window.__DMD_EXT_CONTENT__ = true;

  const ORIGIN = 'https://daomeoden.net';
  const STORAGE_KEY = 'followedComics';
  const SYNC_TS_KEY = 'lastBookmarksSyncAt';
  const BOOKMARKS_SYNC_INTERVAL_MS = 180000;
  const MAX_BOOKMARK_PAGES = 20;
  const MSG_SOURCE = 'DMD_EXT_MAIN';
  const MAX_PRELOADED_CHAPTERS = 500;
  const CURRENT_CHAPTER_CONCURRENCY = 8;
  const BG_CHAPTER_CONCURRENCY = 5;
  const BG_CHAPTER_DELAY_MS = 350;

  // ---------------------------------------------------------------------------
  // Pure Helpers
  // ---------------------------------------------------------------------------
  function isSafeDmdUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl, ORIGIN);
      return parsed.protocol === 'https:' && parsed.hostname === 'daomeoden.net';
    } catch {
      return false;
    }
  }

  function toAbsDmdUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
      const parsed = new URL(rawUrl, ORIGIN);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'daomeoden.net') {
        return '';
      }
      return parsed.origin + parsed.pathname;
    } catch {
      return '';
    }
  }

  function toAbsImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
      const parsed = new URL(rawUrl, ORIGIN);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
      return parsed.href;
    } catch {
      return '';
    }
  }

  function parseComicUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
      const parsed = new URL(rawUrl, ORIGIN);
      if (parsed.hostname !== 'daomeoden.net') return null;
      const match = parsed.pathname.match(/^\/truyen-tranh\/([^/?#]+)\/?$/);
      if (!match) return null;
      const fullSlug = decodeURIComponent(match[1]);
      const idMatch = fullSlug.match(/-(\d+)$/);
      const id = idMatch ? idMatch[1] : fullSlug.toLowerCase();
      return {
        id,
        slug: fullSlug,
        url: `${ORIGIN}/truyen-tranh/${match[1]}`,
      };
    } catch {
      return null;
    }
  }

  function parseChapterUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
      const parsed = new URL(rawUrl, ORIGIN);
      if (parsed.hostname !== 'daomeoden.net') return null;
      const match = parsed.pathname.match(
        /^\/doc-truyen-tranh\/([^/?#]+)\/([^/?#]+)\/?$/
      );
      if (!match) return null;
      const comicFullSlug = decodeURIComponent(match[1]);
      const chapterSlug = decodeURIComponent(match[2]);
      const comicIdMatch = comicFullSlug.match(/-(\d+)$/);
      const comicId = comicIdMatch ? comicIdMatch[1] : comicFullSlug.toLowerCase();
      const chapIdMatch =
        chapterSlug.match(/-(\d+)-\d+$/) || chapterSlug.match(/-(\d+)$/);
      const chapterId = chapIdMatch ? chapIdMatch[1] : '';
      return {
        comicId,
        comicSlug: comicFullSlug,
        comicUrl: `${ORIGIN}/truyen-tranh/${match[1]}`,
        chapterSlug,
        chapterId,
        chapterUrl: `${ORIGIN}/doc-truyen-tranh/${match[1]}/${match[2]}`,
      };
    } catch {
      return null;
    }
  }

  function formatChapterFallbackLabel(chapterSlug) {
    if (!chapterSlug) return '';
    const m = chapterSlug.match(/^chuong-([\d.]+)/i);
    if (m) return `Chương ${m[1]}`;
    return chapterSlug.replace(/-\d+(?:-\d+)?$/, '').replace(/-/g, ' ');
  }

  function unescapePayloadString(raw) {
    return raw
      .replace(/\\u002[Ff]/g, '/')
      .replace(/\\u0026/g, '&')
      .replace(/\\\//g, '/');
  }

  const AD_OR_UI_IMAGE_RE =
    /(?:google-analytics|doubleclick|googletagmanager|clammyendearedkeg|yamaexchange|pncloudfl|bncloudfl|quagglehowling|favicon|avatar|apple-touch-icon|android-chrome|logo)/i;

  function isCoverUrl(url) {
    return /(?:^|\/)cover[_.\-/]/i.test(url);
  }

  function extractChapterImageUrls(html, nextUrl, currentCdnHost) {
    if (typeof html !== 'string' || !html) return [];
    const text = unescapePayloadString(html);
    const parsedNext = parseChapterUrl(nextUrl);
    const nextChapId = parsedNext ? parsedNext.chapterId : '';

    const urlRe =
      /https?:\/\/[^"'\\\s<>()]+?\.(?:jpe?g|png|webp|avif|gif)(?:\?[^"'\\\s<>()]*)?/gi;
    const rawMatches = text.match(urlRe) || [];

    const priority1 = [];
    const priority2 = [];
    const seen1 = new Set();
    const seen2 = new Set();

    for (let u of rawMatches) {
      // Strip trailing escaped artifacts if any
      u = u.replace(/\\+$/, '');
      if (AD_OR_UI_IMAGE_RE.test(u)) continue;
      if (isCoverUrl(u)) continue;

      let parsed;
      try {
        parsed = new URL(u);
      } catch {
        continue;
      }

      if (nextChapId) {
        const hasChapId =
          parsed.pathname.includes(`/${nextChapId}_`) ||
          parsed.pathname.includes(`/${nextChapId}/`) ||
          parsed.pathname.includes(`${nextChapId}_`);
        if (hasChapId && !seen1.has(parsed.href)) {
          seen1.add(parsed.href);
          priority1.push(parsed.href);
          continue;
        }
      }

      const matchesCdn =
        (currentCdnHost && parsed.hostname === currentCdnHost) ||
        /(?:^|\.)imggo\.net$/i.test(parsed.hostname);
      if (
        matchesCdn &&
        parsed.pathname.includes('/books/') &&
        !seen2.has(parsed.href)
      ) {
        seen2.add(parsed.href);
        priority2.push(parsed.href);
      }
    }

    return priority1.length > 0 ? priority1 : priority2;
  }

  function getFollowButtonState(btn) {
    if (!btn) return 'unknown';
    const rawText = (btn.textContent || '')
      .replace(/\(\s*\+?\s*[\d.,kKmM]+\s*\)/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (/đang theo dõi|đã theo dõi|bỏ theo dõi|hủy theo dõi|following|unfollow/i.test(rawText)) {
      return 'followed';
    }

    const svg = btn.querySelector('svg');
    if (svg) {
      const fillAttr = (svg.getAttribute('fill') || '').trim().toLowerCase();
      const clsAttr = String(svg.getAttribute('class') || '');
      const hasFilledAttr =
        fillAttr !== '' && fillAttr !== 'none' && fillAttr !== 'transparent';
      const hasFilledClass = /\bfill-(?:current|amber|rose|sky|cyan|red|yellow|pink|emerald|blue|white)/i.test(
        clsAttr
      );
      if (hasFilledAttr || hasFilledClass) {
        return 'followed';
      }
    }

    if (/^theo dõi$/i.test(rawText)) {
      return 'unfollowed';
    }

    return 'unknown';
  }

  // ---------------------------------------------------------------------------
  // A. Serialized Storage Layer
  // ---------------------------------------------------------------------------
  let storageChain = Promise.resolve();

  function enqueueStorageOp(fn) {
    const next = storageChain.then(() => fn(), () => fn());
    storageChain = next.catch(() => {});
    return next;
  }

  function readFollowedMap() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(STORAGE_KEY, (res) => {
          const map = res && res[STORAGE_KEY];
          resolve(map && typeof map === 'object' && !Array.isArray(map) ? map : {});
        });
      } catch {
        resolve({});
      }
    });
  }

  function writeFollowedMap(map) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: map }, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  function mergeComicEntry(existing, partial, now) {
    const id = String(partial.id || (existing && existing.id) || '').trim();
    if (!id) return null;

    const url = toAbsDmdUrl(partial.url || (existing && existing.url) || '');
    if (!url || !url.includes('/truyen-tranh/')) return null;

    const cover = toAbsImageUrl(partial.cover || (existing && existing.cover) || '');
    const latestChapterUrl = toAbsDmdUrl(
      partial.latestChapterUrl || (existing && existing.latestChapterUrl) || ''
    );
    const lastReadUrl = toAbsDmdUrl(
      partial.lastReadUrl || (existing && existing.lastReadUrl) || ''
    );

    return {
      id,
      slug: partial.slug || (existing && existing.slug) || id,
      title: (partial.title || (existing && existing.title) || '').trim() || id,
      url,
      cover,
      latestChapter: (
        partial.latestChapter ||
        (existing && existing.latestChapter) ||
        ''
      ).trim(),
      latestChapterUrl,
      lastReadChapter: (
        partial.lastReadChapter ||
        (existing && existing.lastReadChapter) ||
        ''
      ).trim(),
      lastReadUrl,
      followedAt: (existing && existing.followedAt) || partial.followedAt || now,
      updatedAt: now,
    };
  }

  function upsertFollowedComic(partial) {
    if (!partial || !partial.id) return Promise.resolve();
    return enqueueStorageOp(async () => {
      const map = await readFollowedMap();
      const id = String(partial.id);
      const merged = mergeComicEntry(map[id], partial, Date.now());
      if (!merged) return;
      map[id] = merged;
      await writeFollowedMap(map);
    });
  }

  function upsertFollowedBatch(list) {
    if (!Array.isArray(list) || list.length === 0) return Promise.resolve();
    return enqueueStorageOp(async () => {
      const map = await readFollowedMap();
      const now = Date.now();
      let changed = false;
      for (const item of list) {
        if (!item || !item.id) continue;
        const id = String(item.id);
        const merged = mergeComicEntry(map[id], item, now);
        if (!merged) continue;
        map[id] = merged;
        changed = true;
      }
      if (changed) {
        await writeFollowedMap(map);
      }
    });
  }

  function removeFollowedComic(comicId) {
    if (!comicId) return Promise.resolve();
    return enqueueStorageOp(async () => {
      const map = await readFollowedMap();
      const id = String(comicId);
      if (Object.prototype.hasOwnProperty.call(map, id)) {
        delete map[id];
        await writeFollowedMap(map);
      }
    });
  }

  function refreshMetadataIfFollowed(partial) {
    if (!partial || !partial.id) return Promise.resolve();
    return enqueueStorageOp(async () => {
      const map = await readFollowedMap();
      const id = String(partial.id);
      if (!map[id]) return;
      const merged = mergeComicEntry(map[id], partial, Date.now());
      if (!merged) return;
      map[id] = merged;
      await writeFollowedMap(map);
    });
  }

  function updateReadProgressIfFollowed(comicId, chapterTitle, chapterUrl) {
    if (!comicId || !chapterUrl) return Promise.resolve();
    const safeChapUrl = toAbsDmdUrl(chapterUrl);
    if (!safeChapUrl) return Promise.resolve();
    return enqueueStorageOp(async () => {
      const map = await readFollowedMap();
      const id = String(comicId);
      if (!map[id]) return;
      const existing = map[id];
      const nextChapter = (chapterTitle || '').trim() || existing.lastReadChapter;
      if (
        existing.lastReadUrl === safeChapUrl &&
        existing.lastReadChapter === nextChapter
      ) {
        return;
      }
      map[id] = {
        ...existing,
        lastReadChapter: nextChapter,
        lastReadUrl: safeChapUrl,
        updatedAt: Date.now(),
      };
      await writeFollowedMap(map);
    });
  }

  // ---------------------------------------------------------------------------
  // B. Followed-Comic Capture (API + Comic Detail + User Page + Reading Progress)
  // ---------------------------------------------------------------------------
  function extractChapterField(value) {
    if (value == null) return { label: '', url: '' };
    if (typeof value === 'string' || typeof value === 'number') {
      const label = String(value).trim();
      return { label, url: '' };
    }
    if (typeof value === 'object') {
      const label = String(
        value.title ||
          value.name ||
          (value.chapter_number != null ? `Chương ${value.chapter_number}` : '') ||
          ''
      ).trim();
      const url = toAbsDmdUrl(value.url || value.chapter_url || '');
      return { label, url };
    }
    return { label: '', url: '' };
  }

  function extractComicFromApiObject(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const nested =
      (obj.book && typeof obj.book === 'object' && obj.book) ||
      (obj.comic && typeof obj.comic === 'object' && obj.comic) ||
      (obj.manga && typeof obj.manga === 'object' && obj.manga) ||
      (obj.story && typeof obj.story === 'object' && obj.story) ||
      (obj.item && typeof obj.item === 'object' && obj.item) ||
      obj;

    const rawId =
      nested.id ??
      nested.book_id ??
      nested.comic_id ??
      nested.manga_id ??
      nested.bookId ??
      nested.comicId ??
      obj.book_id ??
      obj.comic_id ??
      obj.manga_id ??
      obj.bookId ??
      obj.comicId;
    const rawSlug =
      nested.slug ||
      nested.book_slug ||
      nested.comic_slug ||
      nested.manga_slug ||
      obj.slug ||
      '';
    const title = String(
      nested.title ||
        nested.name ||
        nested.book_title ||
        nested.book_name ||
        nested.comic_title ||
        nested.comic_name ||
        obj.title ||
        ''
    ).trim();

    if (rawId == null && !rawSlug) return null;
    if (!title && !rawSlug) return null;

    let slug = String(rawSlug || '').trim();
    const idStr = rawId != null ? String(rawId).trim() : '';
    if (slug && idStr && !slug.endsWith(`-${idStr}`)) {
      slug = `${slug}-${idStr}`;
    } else if (!slug && idStr) {
      slug = idStr;
    }

    const fromPath = nested.url || obj.url || '';
    let url = '';
    if (fromPath) {
      url = toAbsDmdUrl(fromPath);
    }
    if (!url && slug) {
      url = `${ORIGIN}/truyen-tranh/${slug}`;
    }
    const parsedUrl = parseComicUrl(url);
    const id = idStr || (parsedUrl ? parsedUrl.id : '');
    if (!id || !url) return null;

    const cover =
      nested.cover ||
      nested.cover_url ||
      nested.cover_image ||
      nested.thumbnail ||
      nested.poster ||
      nested.image ||
      nested.thumb ||
      obj.cover ||
      obj.cover_url ||
      obj.cover_image ||
      '';

    const latestRaw =
      nested.latest_chapter_name ??
      nested.latest_chapter ??
      nested.last_chapter ??
      nested.newest_chapter ??
      obj.latest_chapter_name ??
      obj.latest_chapter ??
      null;
    const latestInfo = extractChapterField(latestRaw);
    const latestChapterUrl =
      toAbsDmdUrl(nested.latest_chapter_url || obj.latest_chapter_url || '') ||
      latestInfo.url;

    const readRaw =
      nested.last_read_chapter ??
      nested.read_chapter ??
      nested.current_chapter ??
      obj.last_read_chapter ??
      obj.read_chapter ??
      obj.current_chapter ??
      null;
    const readInfo = extractChapterField(readRaw);
    const lastReadUrl =
      toAbsDmdUrl(
        nested.last_read_url ||
          nested.read_chapter_url ||
          obj.last_read_url ||
          obj.read_chapter_url ||
          ''
      ) || readInfo.url;

    return {
      id,
      slug: parsedUrl ? parsedUrl.slug : slug,
      title,
      url: parsedUrl ? parsedUrl.url : url,
      cover: toAbsImageUrl(cover),
      latestChapter: latestInfo.label,
      latestChapterUrl,
      lastReadChapter: readInfo.label,
      lastReadUrl,
    };
  }

  function findComicListInPayload(data) {
    if (!data || typeof data !== 'object') return null;
    const d1 = data.data && typeof data.data === 'object' ? data.data : null;
    const candidates = [
      data,
      data.data,
      data.items,
      data.books,
      data.comics,
      data.results,
      data.follows,
      data.bookmarks,
      d1 && d1.data,
      d1 && d1.items,
      d1 && d1.books,
      d1 && d1.comics,
      d1 && d1.results,
      d1 && d1.follows,
      d1 && d1.bookmarks,
      data.bookmarks && data.bookmarks.data,
      data.follows && data.follows.data,
    ];
    for (const c of candidates) {
      if (Array.isArray(c)) {
        const normalized = c.map(extractComicFromApiObject).filter(Boolean);
        if (normalized.length > 0) return normalized;
      }
    }
    return null;
  }

  function classifyToggleOutcome(method, data) {
    const check = (obj) => {
      if (!obj || typeof obj !== 'object') return null;
      const flags = [
        obj.followed,
        obj.isFollowed,
        obj.is_followed,
        obj.bookmarked,
        obj.isBookmarked,
        obj.is_bookmarked,
      ];
      for (const f of flags) {
        if (f === true) return 'followed';
        if (f === false) return 'unfollowed';
      }
      const status = String(obj.status || obj.action || '').toLowerCase();
      if (status === 'followed' || status === 'follow' || status === 'added') {
        return 'followed';
      }
      if (
        status === 'unfollowed' ||
        status === 'unfollow' ||
        status === 'removed' ||
        status === 'deleted'
      ) {
        return 'unfollowed';
      }
      return null;
    };

    const outcome =
      check(data) || (data && data.data ? check(data.data) : null);
    if (outcome) return outcome;
    if (method === 'DELETE') return 'unfollowed';
    if (method === 'POST' || method === 'PUT') return 'followed';
    return null;
  }

  function handleApiEvent(payload) {
    if (!payload || !payload.url) return;
    const url = String(payload.url);
    const method = String(payload.method || 'GET').toUpperCase();
    const reqBody = payload.requestBody;
    const data = payload.data;

    if (/reading-history/i.test(url)) {
      const src =
        reqBody && typeof reqBody === 'object' ? reqBody : data || {};
      const comicId = String(
        src.book_id ?? src.comic_id ?? src.manga_id ?? src.bookId ?? ''
      ).trim();
      const chapterLabel = String(
        src.chapter_name || src.chapter_title || src.chapter || ''
      ).trim();
      const chapterUrl = toAbsDmdUrl(src.chapter_url || src.url || '');
      if (comicId && chapterUrl) {
        updateReadProgressIfFollowed(comicId, chapterLabel, chapterUrl);
      }
      return;
    }

    if (!/follow|bookmark|favorite|library|saved/i.test(url)) return;

    const list = findComicListInPayload(data);
    if (list && list.length > 0 && method === 'GET') {
      upsertFollowedBatch(list);
      return;
    }

    if (method === 'POST' || method === 'DELETE' || method === 'PUT') {
      const outcome = classifyToggleOutcome(method, data);
      if (!outcome) return;

      const bodyObj = reqBody && typeof reqBody === 'object' ? reqBody : {};
      const pageMeta = extractComicDetailMetadata();
      const rawId =
        bodyObj.book_id ??
        bodyObj.comic_id ??
        bodyObj.manga_id ??
        bodyObj.bookId ??
        bodyObj.id ??
        (data && (data.book_id ?? data.comic_id)) ??
        (pageMeta && pageMeta.id) ??
        '';
      const comicId = String(rawId || '').trim();
      if (!comicId) return;

      if (outcome === 'unfollowed') {
        removeFollowedComic(comicId);
        return;
      }

      const apiMeta =
        extractComicFromApiObject(data && data.data ? data.data : data) ||
        extractComicFromApiObject(bodyObj);
      const merged =
        pageMeta && pageMeta.id === comicId
          ? { ...(apiMeta || {}), ...pageMeta }
          : apiMeta;

      if (merged) {
        upsertFollowedComic(merged);
      }
    }
  }

  function extractComicDetailMetadata() {
    const parsed = parseComicUrl(window.location.href);
    if (!parsed) return null;

    const h1 = document.querySelector('main h1');
    const title = h1 ? (h1.textContent || '').replace(/\s+/g, ' ').trim() : '';

    let cover = '';
    const fillImgs = Array.from(
      document.querySelectorAll('main img[data-nimg="fill"]')
    ).filter((img) => !img.classList.contains('blur-3xl'));
    if (fillImgs.length > 0) {
      const exactMatch = fillImgs.find(
        (img) => title && (img.getAttribute('alt') || '').trim() === title
      );
      cover = (exactMatch || fillImgs[0]).getAttribute('src') || '';
    }
    if (!cover) {
      const bookImg = Array.from(
        document.querySelectorAll('main img[src*="/books/"]')
      ).find((img) => !img.classList.contains('blur-3xl'));
      if (bookImg) cover = bookImg.getAttribute('src') || '';
    }

    let latestChapter = '';
    let latestChapterUrl = '';
    const chapLinks = Array.from(
      document.querySelectorAll('main a[href^="/doc-truyen-tranh/"]')
    );
    const readLatestBtn = chapLinks.find((a) =>
      /đọc mới nhất/i.test(a.textContent || '')
    );
    if (readLatestBtn) {
      latestChapterUrl = toAbsDmdUrl(readLatestBtn.getAttribute('href') || '');
      const labelMatch = (readLatestBtn.textContent || '').match(
        /\(([^)]+)\)/
      );
      latestChapter = labelMatch
        ? labelMatch[1].trim()
        : (readLatestBtn.textContent || '').trim();
    } else {
      const gridLink = document.querySelector(
        'main div.grid a[href^="/doc-truyen-tranh/"]'
      );
      if (gridLink) {
        latestChapterUrl = toAbsDmdUrl(gridLink.getAttribute('href') || '');
        const firstSpan = gridLink.querySelector('span');
        latestChapter = firstSpan
          ? (firstSpan.textContent || '').trim()
          : (gridLink.textContent || '').replace(/\s+/g, ' ').trim();
      }
    }

    return {
      id: parsed.id,
      slug: parsed.slug,
      url: parsed.url,
      title,
      cover: toAbsImageUrl(cover),
      latestChapter,
      latestChapterUrl,
    };
  }

  function findFollowButton() {
    const buttons = Array.from(document.querySelectorAll('main button'));
    return (
      buttons.find(
        (btn) =>
          btn.querySelector('svg.lucide-bookmark') !== null ||
          /theo dõi/i.test(btn.textContent || '')
      ) || null
    );
  }

  let routeCleanupFns = [];

  function registerCleanup(fn) {
    routeCleanupFns.push(fn);
  }

  function runRouteCleanups() {
    while (routeCleanupFns.length > 0) {
      const fn = routeCleanupFns.pop();
      try {
        fn();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  function initComicDetailWatcher() {
    const parsed = parseComicUrl(window.location.href);
    if (!parsed) return;

    let attachedBtn = null;
    let lastSyncedState = '';

    function handleBtnClick() {
      const btn = attachedBtn;
      if (!btn) return;
      const prevState = getFollowButtonState(btn);
      const startMeta = extractComicDetailMetadata();
      if (!startMeta) return;

      const watchDeadline = Date.now() + 4000;
      const clickObserver = new MutationObserver(() => {
        if (Date.now() > watchDeadline) {
          clickObserver.disconnect();
          return;
        }
        const currentBtn = findFollowButton() || btn;
        const newState = getFollowButtonState(currentBtn);
        if (newState === 'followed' && prevState !== 'followed') {
          clickObserver.disconnect();
          const freshMeta = extractComicDetailMetadata() || startMeta;
          upsertFollowedComic(freshMeta);
        } else if (prevState === 'followed' && newState === 'unfollowed') {
          clickObserver.disconnect();
          removeFollowedComic(startMeta.id);
        }
      });

      clickObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'fill', 'title'],
      });

      const stopTimer = setTimeout(() => clickObserver.disconnect(), 4200);
      registerCleanup(() => {
        clearTimeout(stopTimer);
        clickObserver.disconnect();
      });
    }

    function inspectDetail() {
      const meta = extractComicDetailMetadata();
      if (!meta || !meta.title) return;

      const btn = findFollowButton();
      if (btn && btn !== attachedBtn) {
        if (attachedBtn) {
          attachedBtn.removeEventListener('click', handleBtnClick, true);
        }
        attachedBtn = btn;
        attachedBtn.addEventListener('click', handleBtnClick, true);
      }

      const state = getFollowButtonState(btn);
      if (state === 'followed' && lastSyncedState !== 'followed') {
        lastSyncedState = 'followed';
        upsertFollowedComic(meta);
      } else if (state === 'unknown') {
        refreshMetadataIfFollowed(meta);
      }
    }

    const mo = new MutationObserver(() => {
      if (parseComicUrl(window.location.href)) {
        inspectDetail();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    inspectDetail();
    const retryTimer = setTimeout(inspectDetail, 800);

    registerCleanup(() => {
      clearTimeout(retryTimer);
      mo.disconnect();
      if (attachedBtn) {
        attachedBtn.removeEventListener('click', handleBtnClick, true);
        attachedBtn = null;
      }
    });
  }

  function isFollowTabActive() {
    if (/^\/user\/bookmarks(?:\/|$)/i.test(window.location.pathname)) {
      return true;
    }
    const search = (window.location.search + ' ' + window.location.pathname).toLowerCase();
    if (/history|lich-su/.test(search)) return false;
    if (/follow|bookmark|library|saved|theo-doi/.test(search)) return true;

    const activeTabs = Array.from(
      document.querySelectorAll(
        'main [aria-selected="true"], main [data-state="active"], main button[class*="border-[#00b4d8]"], main button[class*="border-amber"], main a[class*="border-[#00b4d8]"]'
      )
    );
    for (const tab of activeTabs) {
      const t = (tab.textContent || '').trim();
      if (/lịch sử|history/i.test(t)) return false;
      if (/theo dõi|bookmark|tủ truyện/i.test(t)) return true;
    }

    const headings = Array.from(
      document.querySelectorAll('main h1, main h2, main h3')
    );
    for (const h of headings) {
      const t = (h.textContent || '').trim();
      if (/lịch sử|history/i.test(t)) return false;
      if (/truyện đang theo dõi|truyện đã theo dõi|danh sách theo dõi|tủ truyện/i.test(t)) {
        return true;
      }
    }

    return false;
  }

  function countDistinctComicIds(container) {
    if (!container || !container.querySelectorAll) return 0;
    const ids = new Set();
    const links = container.querySelectorAll('a[href*="/truyen-tranh/"]');
    for (const a of links) {
      const parsed = parseComicUrl(a.getAttribute('href') || '');
      if (parsed) ids.add(parsed.id);
      if (ids.size > 1) return ids.size;
    }
    return ids.size;
  }

  function findCardContainer(anchors, stopNode) {
    const first = anchors[0];
    if (!first) return null;
    let best = first;
    let cur = first.parentElement;
    let depth = 0;

    while (cur && depth < 5 && cur !== stopNode && cur.tagName !== 'MAIN' && cur.tagName !== 'BODY') {
      if (countDistinctComicIds(cur) > 1) break;
      best = cur;
      const hasAllAnchors = anchors.every((a) => cur.contains(a));
      if (hasAllAnchors) {
        // Keep walking only if parent still holds strictly this 1 comic
        const parent = cur.parentElement;
        if (
          parent &&
          parent !== stopNode &&
          parent.tagName !== 'MAIN' &&
          parent.tagName !== 'BODY' &&
          countDistinctComicIds(parent) === 1
        ) {
          cur = parent;
          depth += 1;
          continue;
        }
        break;
      }
      cur = cur.parentElement;
      depth += 1;
    }

    return best;
  }

  function isBadgeOnlyText(text) {
    return /^(?:R\.?\s*\d+|C\.?\s*[\d.]+|\d+\s*(?:h|giờ|phút|ngày|tuần|tháng|năm))$/i.test(
      (text || '').trim()
    );
  }

  function extractComicsFromBookmarksDocument(doc) {
    if (!doc || !doc.querySelectorAll) return null;

    if (doc.querySelector('form input[type="password"]')) {
      return null;
    }
    const bodyText =
      (doc.body && doc.body.textContent) || doc.textContent || '';
    if (/vui lòng đăng nhập để sử dụng tính năng này/i.test(bodyText)) {
      return null;
    }

    const scope = (doc.querySelector && doc.querySelector('main')) || doc;
    const links = Array.from(scope.querySelectorAll('a[href*="/truyen-tranh/"]'));
    const groups = new Map();

    for (const a of links) {
      const parsed = parseComicUrl(a.getAttribute('href') || '');
      if (!parsed) continue;
      if (!groups.has(parsed.id)) {
        groups.set(parsed.id, { parsed, anchors: [] });
      }
      groups.get(parsed.id).anchors.push(a);
    }

    const results = [];

    for (const { parsed, anchors } of groups.values()) {
      const card = findCardContainer(anchors, scope) || anchors[0];

      // Title priority: heading -> a[title] -> img[alt] -> non-badge anchor text
      let title = '';
      const heading =
        (card && card.querySelector('h2, h3, h4')) ||
        anchors.map((a) => a.querySelector('h2, h3, h4')).find(Boolean);
      if (heading) {
        title = (heading.textContent || '').replace(/\s+/g, ' ').trim();
      }
      if (!title) {
        for (const a of anchors) {
          const t = (a.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
          if (t && !isBadgeOnlyText(t)) {
            title = t;
            break;
          }
        }
      }
      if (!title && card) {
        const imgs = Array.from(card.querySelectorAll('img'));
        for (const img of imgs) {
          if (img.classList && img.classList.contains('blur-3xl')) continue;
          const alt = (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
          if (alt && !isBadgeOnlyText(alt)) {
            title = alt;
            break;
          }
        }
      }
      if (!title) {
        for (const a of anchors) {
          const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
          if (t && !isBadgeOnlyText(t)) {
            title = t;
            break;
          }
        }
      }
      if (!title) continue;

      // Cover: first non-blurred img[src] inside card
      let cover = '';
      if (card) {
        const imgs = Array.from(card.querySelectorAll('img[src]'));
        const mainImg = imgs.find(
          (img) => !(img.classList && img.classList.contains('blur-3xl'))
        );
        if (mainImg) {
          cover = toAbsImageUrl(mainImg.getAttribute('src') || '');
        }
      }

      // Chapters: latest & continue-reading
      let latestChapter = '';
      let latestChapterUrl = '';
      let lastReadChapter = '';
      let lastReadUrl = '';

      if (card) {
        const chapLinks = Array.from(
          card.querySelectorAll('a[href*="/doc-truyen-tranh/"]')
        );
        for (const cl of chapLinks) {
          const chapParsed = parseChapterUrl(cl.getAttribute('href') || '');
          if (!chapParsed || chapParsed.comicId !== parsed.id) continue;
          const text = (cl.textContent || '').replace(/\s+/g, ' ').trim();
          if (/đọc tiếp|đang đọc/i.test(text)) {
            if (!lastReadUrl) {
              lastReadUrl = chapParsed.chapterUrl;
              const labelMatch = text.match(/(?:C\.|Chap|Chương)\s*[\d.]+/i);
              lastReadChapter = labelMatch
                ? labelMatch[0].trim()
                : formatChapterFallbackLabel(chapParsed.chapterSlug);
            }
          } else if (!latestChapterUrl) {
            latestChapterUrl = chapParsed.chapterUrl;
            latestChapter =
              text || formatChapterFallbackLabel(chapParsed.chapterSlug);
          }
        }

        if (!latestChapter) {
          const cardText = (card.textContent || '').replace(/\s+/g, ' ');
          const m = cardText.match(/(?:C\.|Chap|Chương)\s*[\d.]+/i);
          if (m) latestChapter = m[0].trim();
        }
      }

      results.push({
        id: parsed.id,
        slug: parsed.slug,
        url: parsed.url,
        title,
        cover,
        latestChapter,
        latestChapterUrl,
        lastReadChapter,
        lastReadUrl,
      });
    }

    return results;
  }

  function scanUserFollowCards() {
    if (!isFollowTabActive()) return;
    const comics = extractComicsFromBookmarksDocument(document);
    if (Array.isArray(comics) && comics.length > 0) {
      upsertFollowedBatch(comics);
    }
  }

  function initUserPageWatcher() {
    if (!/^\/user(?:\/|$)/.test(window.location.pathname)) return;
    const isBookmarksPage = /^\/user\/bookmarks(?:\/|$)/i.test(
      window.location.pathname
    );
    let debounceTimer = null;

    function scheduleScan() {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        scanUserFollowCards();
      }, 300);
    }

    function handleUnbookmarkClick(event) {
      if (!isBookmarksPage) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const btn = target.closest('button');
      if (!btn) return;
      const btnText = (btn.textContent || '') + ' ' + (btn.getAttribute('title') || '') + ' ' + (btn.getAttribute('aria-label') || '');
      const hasRemoveIcon =
        btn.querySelector(
          'svg.lucide-trash, svg.lucide-trash-2, svg.lucide-bookmark-x, svg.lucide-x'
        ) !== null;
      const isRemoveBtn =
        hasRemoveIcon ||
        /bỏ theo dõi|hủy theo dõi|xóa|remove|unfollow/i.test(btnText);
      if (!isRemoveBtn) return;

      // Locate comicId in the same card container
      let cur = btn.parentElement;
      let comicId = '';
      let depth = 0;
      while (cur && depth < 6 && cur.tagName !== 'MAIN' && cur.tagName !== 'BODY') {
        if (countDistinctComicIds(cur) === 1) {
          const link = cur.querySelector('a[href*="/truyen-tranh/"]');
          const parsed = link ? parseComicUrl(link.getAttribute('href') || '') : null;
          if (parsed) comicId = parsed.id;
          break;
        }
        if (countDistinctComicIds(cur) > 1) break;
        cur = cur.parentElement;
        depth += 1;
      }
      if (!comicId) return;

      const deadline = Date.now() + 3500;
      const removeObserver = new MutationObserver(() => {
        if (Date.now() > deadline) {
          removeObserver.disconnect();
          return;
        }
        const stillExists = Array.from(
          document.querySelectorAll('main a[href*="/truyen-tranh/"]')
        ).some((a) => {
          const p = parseComicUrl(a.getAttribute('href') || '');
          return p && p.id === comicId;
        });
        if (!stillExists) {
          removeObserver.disconnect();
          removeFollowedComic(comicId);
        }
      });
      removeObserver.observe(document.body, { childList: true, subtree: true });
      const stopTimer = setTimeout(() => removeObserver.disconnect(), 3700);
      registerCleanup(() => {
        clearTimeout(stopTimer);
        removeObserver.disconnect();
      });
    }

    const mo = new MutationObserver(scheduleScan);
    mo.observe(document.body, { childList: true, subtree: true });
    if (isBookmarksPage) {
      document.addEventListener('click', handleUnbookmarkClick, true);
    }
    scheduleScan();

    registerCleanup(() => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      mo.disconnect();
      if (isBookmarksPage) {
        document.removeEventListener('click', handleUnbookmarkClick, true);
      }
    });
  }

  let bookmarksSyncInFlight = false;

  function collectBookmarkPaginationUrls(doc) {
    if (!doc || !doc.querySelectorAll) return [];
    const seen = new Map();
    const links = doc.querySelectorAll(
      'a[href*="/user/bookmarks"][href*="page="]'
    );
    for (const a of links) {
      const raw = a.getAttribute('href') || '';
      try {
        const parsed = new URL(raw, ORIGIN);
        if (parsed.protocol !== 'https:' || parsed.hostname !== 'daomeoden.net') {
          continue;
        }
        const pageNum = parseInt(parsed.searchParams.get('page') || '', 10);
        if (!Number.isFinite(pageNum) || pageNum <= 1 || pageNum > MAX_BOOKMARK_PAGES) {
          continue;
        }
        if (!seen.has(pageNum)) {
          seen.set(pageNum, parsed.href);
        }
      } catch {
        // Ignore invalid URL
      }
    }
    return Array.from(seen.entries())
      .sort((a, b) => a[0] - b[0])
      .map((entry) => entry[1]);
  }

  function readStorageKey(key) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(key, (res) => resolve(res ? res[key] : undefined));
      } catch {
        resolve(undefined);
      }
    });
  }

  function writeStorageKey(key, value) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [key]: value }, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  async function syncBookmarksInBackground() {
    if (bookmarksSyncInFlight) return;
    if (typeof DOMParser === 'undefined' || typeof fetch !== 'function') return;

    const lastSync = await readStorageKey(SYNC_TS_KEY);
    if (typeof lastSync === 'number' && Date.now() - lastSync < BOOKMARKS_SYNC_INTERVAL_MS) {
      return;
    }

    bookmarksSyncInFlight = true;
    try {
      let totalFound = 0;

      // Step A: Fetch /user/bookmarks HTML pages
      const firstUrl = `${ORIGIN}/user/bookmarks`;
      const resp = await fetch(firstUrl, { credentials: 'include' });
      if (resp && resp.ok && !/tab=login|\/login/i.test(resp.url || '')) {
        const html = await resp.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const firstComics = extractComicsFromBookmarksDocument(doc);
        if (firstComics === null) {
          // Not logged in — do not spam API or wipe stored data
          await writeStorageKey(SYNC_TS_KEY, Date.now());
          return;
        }
        if (firstComics.length > 0) {
          await upsertFollowedBatch(firstComics);
          totalFound += firstComics.length;

          const seenUrls = new Set([firstUrl]);
          const pageUrls = collectBookmarkPaginationUrls(doc);
          for (const pageUrl of pageUrls) {
            if (seenUrls.has(pageUrl)) continue;
            seenUrls.add(pageUrl);
            await new Promise((r) => setTimeout(r, 300));
            const pResp = await fetch(pageUrl, { credentials: 'include' });
            if (!pResp || !pResp.ok || /tab=login|\/login/i.test(pResp.url || '')) {
              break;
            }
            const pHtml = await pResp.text();
            const pDoc = new DOMParser().parseFromString(pHtml, 'text/html');
            const pComics = extractComicsFromBookmarksDocument(pDoc);
            if (!Array.isArray(pComics) || pComics.length === 0) break;
            await upsertFollowedBatch(pComics);
            totalFound += pComics.length;
          }
        }
      }

      // Step B: Fallback to api.daomeoden.net/api/user/bookmarks if HTML is CSR-empty
      if (totalFound === 0) {
        try {
          const apiBase = 'https://api.daomeoden.net/api/user/bookmarks';
          const apiResp = await fetch(apiBase, { credentials: 'include' });
          if (apiResp && apiResp.ok) {
            const json = await apiResp.json();
            const list = findComicListInPayload(json);
            if (list && list.length > 0) {
              await upsertFollowedBatch(list);
              const meta = (json && (json.meta || json.pagination || (json.data && json.data.meta))) || {};
              const totalPages = Math.min(
                MAX_BOOKMARK_PAGES,
                Number(meta.last_page || meta.totalPages || meta.total_pages || json.last_page || json.totalPages || 1)
              );
              for (let p = 2; p <= totalPages; p++) {
                await new Promise((r) => setTimeout(r, 300));
                const nextResp = await fetch(`${apiBase}?page=${p}`, { credentials: 'include' });
                if (!nextResp || !nextResp.ok) break;
                const nextJson = await nextResp.json();
                const nextList = findComicListInPayload(nextJson);
                if (!nextList || nextList.length === 0) break;
                await upsertFollowedBatch(nextList);
              }
            }
          }
        } catch {
          // Silently ignore 401/403/404/CORS
        }
      }

      await writeStorageKey(SYNC_TS_KEY, Date.now());
    } catch {
      // Fail silently
    } finally {
      bookmarksSyncInFlight = false;
    }
  }

  function getCurrentChapterLabel(parsedChapter) {
    const breadcrumbLabel = document.querySelector('main nav span.text-amber-400');
    if (breadcrumbLabel) {
      const text = (breadcrumbLabel.textContent || '').trim();
      if (text) return text;
    }
    const selectedOpt = document.querySelector('main select option:checked');
    if (selectedOpt) {
      const text = (selectedOpt.textContent || '').trim();
      if (text) return text;
    }
    return formatChapterFallbackLabel(parsedChapter.chapterSlug);
  }

  // ---------------------------------------------------------------------------
  // C. Fast Reader Eager-Image Enforcer + Full-Comic Consecutive Preloader
  // ---------------------------------------------------------------------------
  const preloadedChaptersMap = new Map();

  function rememberPreloadedChapter(url, info) {
    if (!url) return;
    if (preloadedChaptersMap.has(url)) {
      preloadedChaptersMap.delete(url);
    } else if (preloadedChaptersMap.size >= MAX_PRELOADED_CHAPTERS) {
      const oldest = preloadedChaptersMap.keys().next().value;
      preloadedChaptersMap.delete(oldest);
    }
    preloadedChaptersMap.set(url, {
      nextUrl: info && typeof info.nextUrl === 'string' ? info.nextUrl : '',
      done: Boolean(info && info.done),
    });
  }

  function sleepAbortable(ms, signal) {
    if (!signal || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function extractNextChapterUrlFromHtml(html, currentChapterUrl, comicId) {
    if (typeof html !== 'string' || !html) return '';
    const currentParsed = parseChapterUrl(currentChapterUrl);
    const currentNormalized = currentParsed ? currentParsed.chapterUrl : toAbsDmdUrl(currentChapterUrl);
    const expectedComicId = comicId || (currentParsed ? currentParsed.comicId : '');

    function acceptHref(rawHref) {
      if (!rawHref) return '';
      const parsed = parseChapterUrl(rawHref);
      if (!parsed) return '';
      if (expectedComicId && parsed.comicId !== expectedComicId) return '';
      if (parsed.chapterUrl === currentNormalized) return '';
      return parsed.chapterUrl;
    }

    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const byTitle = doc.querySelector(
          'a[title^="Chương sau"][href*="/doc-truyen-tranh/"]'
        );
        if (byTitle) {
          const accepted = acceptHref(byTitle.getAttribute('href') || '');
          if (accepted) return accepted;
        }
        const anchors = doc.querySelectorAll('a[href*="/doc-truyen-tranh/"]');
        for (const a of anchors) {
          const text = (a.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
          if (text === 'chương sau') {
            const accepted = acceptHref(a.getAttribute('href') || '');
            if (accepted) return accepted;
          }
        }
        return '';
      } catch {
        // Fall through to regex fallback
      }
    }

    // Regex fallback (used if DOMParser is unavailable)
    const titleRe = /<a\b[^>]*\btitle=["']Chương sau[^"']*["'][^>]*\bhref=["']([^"']*\/doc-truyen-tranh\/[^"']+)["']/i;
    const titleReAlt = /<a\b[^>]*\bhref=["']([^"']*\/doc-truyen-tranh\/[^"']+)["'][^>]*\btitle=["']Chương sau[^"']*["']/i;
    const m1 = html.match(titleRe) || html.match(titleReAlt);
    if (m1) {
      const accepted = acceptHref(m1[1]);
      if (accepted) return accepted;
    }
    const anchorRe = /<a\b[^>]*\bhref=["']([^"']*\/doc-truyen-tranh\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(html)) !== null) {
      const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      if (text === 'chương sau') {
        const accepted = acceptHref(m[1]);
        if (accepted) return accepted;
      }
    }
    return '';
  }

  function extractChapterListFromComicHtml(html, comicId) {
    if (typeof html !== 'string' || !html) return [];
    const seen = new Set();
    const collected = [];

    function pushHref(rawHref, text) {
      if (/đọc từ đầu|đọc mới nhất/i.test(text || '')) return;
      const parsed = parseChapterUrl(rawHref);
      if (!parsed) return;
      if (comicId && parsed.comicId !== comicId) return;
      if (seen.has(parsed.chapterUrl)) return;
      seen.add(parsed.chapterUrl);
      collected.push(parsed.chapterUrl);
    }

    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const gridLinks = doc.querySelectorAll('main div.grid a[href*="/doc-truyen-tranh/"]');
        const links =
          gridLinks.length > 0
            ? gridLinks
            : doc.querySelectorAll('a[href*="/doc-truyen-tranh/"]');
        for (const a of links) {
          pushHref(a.getAttribute('href') || '', a.textContent || '');
        }
        return collected.reverse();
      } catch {
        // Fall through to regex fallback
      }
    }

    const anchorRe = /<a\b[^>]*\bhref=["']([^"']*\/doc-truyen-tranh\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(html)) !== null) {
      const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      pushHref(m[1], text);
    }
    return collected.reverse();
  }

  function hasNewerChaptersInSelect(currentChapterId) {
    const select = document.querySelector('main select');
    if (!select || !select.options || select.options.length === 0) {
      return { hasMore: false, latestChapterId: '' };
    }
    const opts = Array.from(select.options);
    const latestChapterId = opts[0] ? String(opts[0].value || '') : '';
    let idx = -1;
    if (currentChapterId) {
      idx = opts.findIndex((o) => String(o.value || '') === String(currentChapterId));
    }
    if (idx === -1) {
      idx = select.selectedIndex;
    }
    return {
      hasMore: idx > 0,
      latestChapterId,
    };
  }

  function forceEagerReaderImages(root) {
    const scope = root || document;
    const imgs = scope.querySelectorAll('main main img, img[referrerpolicy="no-referrer"]');
    for (const img of imgs) {
      if (img.closest('[data-ad-slot], .custom-code-container, header, footer')) {
        continue;
      }
      if (img.loading !== 'eager') {
        try {
          img.loading = 'eager';
        } catch {
          // Ignore
        }
      }
      if (img.getAttribute('loading') !== 'eager') {
        img.setAttribute('loading', 'eager');
      }
    }
  }

  function getCurrentCdnHost() {
    const img = document.querySelector('main main img[src^="http"]');
    if (!img) return '';
    try {
      return new URL(img.src).hostname;
    } catch {
      return '';
    }
  }

  function findNextChapterUrl() {
    const byTitle = document.querySelector(
      'a[title^="Chương sau"][href*="/doc-truyen-tranh/"]'
    );
    if (byTitle) {
      const abs = toAbsDmdUrl(byTitle.getAttribute('href') || '');
      if (abs && abs !== toAbsDmdUrl(window.location.href)) return abs;
    }

    const candidates = Array.from(
      document.querySelectorAll('a[href*="/doc-truyen-tranh/"]')
    );
    const byText = candidates.find(
      (a) => (a.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() === 'chương sau'
    );
    if (byText) {
      const abs = toAbsDmdUrl(byText.getAttribute('href') || '');
      if (abs && abs !== toAbsDmdUrl(window.location.href)) return abs;
    }

    return '';
  }

  function countPlaceholdersRemaining() {
    const reader = document.querySelector('main main') || document.querySelector('main');
    if (!reader) return 0;
    const spans = reader.querySelectorAll('span');
    let count = 0;
    for (const s of spans) {
      if ((s.textContent || '').includes('Đang tải trang')) count += 1;
    }
    return count;
  }

  function preloadImageUrls(urls, signal, concurrency) {
    if (!Array.isArray(urls) || urls.length === 0 || (signal && signal.aborted)) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const inFlight = new Set();
      let index = 0;
      let activeCount = 0;
      let settled = false;

      function finish() {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        inFlight.clear();
        resolve();
      }

      function onAbort() {
        for (const img of inFlight) {
          try {
            img.onload = null;
            img.onerror = null;
          } catch {
            // Ignore
          }
        }
        finish();
      }

      function spawn() {
        if (settled) return;
        if (signal && signal.aborted) {
          onAbort();
          return;
        }
        while (activeCount < concurrency && index < urls.length) {
          const url = urls[index++];
          activeCount += 1;
          const img = new Image();
          img.referrerPolicy = 'no-referrer';
          img.decoding = 'async';
          inFlight.add(img);

          const onDone = () => {
            img.onload = null;
            img.onerror = null;
            inFlight.delete(img);
            activeCount -= 1;
            if (settled) return;
            if (signal && signal.aborted) {
              onAbort();
              return;
            }
            if (index >= urls.length && activeCount === 0) {
              finish();
            } else {
              spawn();
            }
          };

          img.onload = onDone;
          img.onerror = onDone;
          img.src = url;
        }

        if (index >= urls.length && activeCount === 0) {
          finish();
        }
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      spawn();
    });
  }

  function waitForCurrentChapterImages(signal, maxWaitMs) {
    if (signal && signal.aborted) return Promise.resolve();
    const imgs = Array.from(document.querySelectorAll('main main img[src]'));
    const pending = imgs.filter((img) => !img.complete);
    if (pending.length === 0) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;
      let left = pending.length;
      const listeners = [];

      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(cap);
        if (signal) signal.removeEventListener('abort', finish);
        for (const [img, fn] of listeners) {
          img.removeEventListener('load', fn);
          img.removeEventListener('error', fn);
        }
        resolve();
      }

      const cap = setTimeout(finish, maxWaitMs);
      if (signal) signal.addEventListener('abort', finish, { once: true });

      for (const img of pending) {
        const dec = () => {
          left -= 1;
          if (left <= 0) finish();
        };
        listeners.push([img, dec]);
        img.addEventListener('load', dec, { once: true });
        img.addEventListener('error', dec, { once: true });
      }
    });
  }

  function setPrefetchLink(href) {
    document
      .querySelectorAll('link[data-dmd-prefetch="1"]')
      .forEach((el) => el.remove());
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = href;
    link.setAttribute('data-dmd-prefetch', '1');
    document.head.appendChild(link);
  }

  let onWavesDoneForCurrentChapter = null;

  async function runFullComicPreloadLoop({
    startUrl,
    currentChapterUrl,
    comicId,
    comicUrl,
    signal,
    isStillOnChapter,
    cdnHostProvider,
    fetchImpl,
    preloadImagesImpl,
    hasNewerCheckImpl,
    onPrefetchNext,
    chapterCache,
    delayMs,
  }) {
    let nextUrl = startUrl;
    if (!nextUrl || signal.aborted || !isStillOnChapter()) return;

    if (typeof onPrefetchNext === 'function') {
      onPrefetchNext(nextUrl);
    }

    const visited = new Set([currentChapterUrl]);
    let comicChapterOrder = null;

    while (nextUrl && !signal.aborted && isStillOnChapter()) {
      if (visited.has(nextUrl)) break;
      visited.add(nextUrl);

      const cached = chapterCache.get(nextUrl);
      if (cached && cached.done === true) {
        nextUrl = cached.nextUrl;
        continue;
      }

      let html = '';
      try {
        const resp = await fetchImpl(nextUrl, {
          credentials: 'include',
          signal,
        });
        if (!resp || !resp.ok || signal.aborted) {
          break;
        }
        html = await resp.text();
      } catch {
        break;
      }

      if (signal.aborted || !isStillOnChapter()) break;

      const imgs = extractChapterImageUrls(html, nextUrl, cdnHostProvider());
      await preloadImagesImpl(imgs, signal, BG_CHAPTER_CONCURRENCY);

      if (signal.aborted || !isStillOnChapter()) break;

      let followingUrl = extractNextChapterUrlFromHtml(html, nextUrl, comicId);
      if (!followingUrl) {
        const nextParsed = parseChapterUrl(nextUrl);
        const check = hasNewerCheckImpl(nextParsed ? nextParsed.chapterId : '');
        if (check && check.hasMore && !comicChapterOrder && comicUrl) {
          try {
            const comicResp = await fetchImpl(comicUrl, {
              credentials: 'include',
              signal,
            });
            if (comicResp && comicResp.ok && !signal.aborted) {
              const comicHtml = await comicResp.text();
              comicChapterOrder = extractChapterListFromComicHtml(
                comicHtml,
                comicId
              );
            }
          } catch {
            // Stop fallback cleanly if comic page fetch fails
          }
        }
        if (comicChapterOrder && comicChapterOrder.length > 0) {
          const idx = comicChapterOrder.indexOf(nextUrl);
          if (idx >= 0 && idx + 1 < comicChapterOrder.length) {
            followingUrl = comicChapterOrder[idx + 1];
          }
        }
      }

      rememberPreloadedChapter(nextUrl, {
        nextUrl: followingUrl,
        done: true,
      });
      nextUrl = followingUrl;

      if (nextUrl && !signal.aborted && isStillOnChapter() && delayMs > 0) {
        await sleepAbortable(delayMs, signal);
      }
    }
  }

  function initChapterReader() {
    const parsed = parseChapterUrl(window.location.href);
    if (!parsed) return;

    const chapterPath = window.location.pathname;
    const abortController = new AbortController();
    const { signal } = abortController;
    let currentFallbackStarted = false;
    let fullPreloadStarted = false;

    // 1. Update reading progress if this comic is followed
    const updateProgress = () => {
      const label = getCurrentChapterLabel(parsed);
      updateReadProgressIfFollowed(parsed.comicId, label, parsed.chapterUrl);
    };
    updateProgress();
    const progressTimer = setTimeout(updateProgress, 700);

    // 2. Force eager loading on all reader <img> tags
    forceEagerReaderImages(document);
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof Element) {
            forceEagerReaderImages(node);
          }
        }
        if (m.type === 'attributes' && m.target instanceof HTMLImageElement) {
          if (m.target.getAttribute('loading') !== 'eager') {
            forceEagerReaderImages(m.target.parentElement || document);
          }
        }
      }
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['loading'],
    });

    // 3. Fallback cache-warmer if placeholders remain unmounted after 800ms
    const currentWarmTimer = setTimeout(async () => {
      if (signal.aborted || currentFallbackStarted) return;
      if (countPlaceholdersRemaining() === 0) return;
      currentFallbackStarted = true;
      try {
        const resp = await fetch(window.location.href, {
          credentials: 'include',
          signal,
        });
        if (!resp.ok || signal.aborted) return;
        const html = await resp.text();
        if (signal.aborted) return;
        const urls = extractChapterImageUrls(
          html,
          window.location.href,
          getCurrentCdnHost()
        );
        const alreadyLoaded = new Set();
        document.querySelectorAll('main main img[src]').forEach((img) => {
          alreadyLoaded.add(img.currentSrc || img.src);
        });
        const missing = urls.filter((u) => !alreadyLoaded.has(u));
        await preloadImageUrls(missing, signal, CURRENT_CHAPTER_CONCURRENCY);
      } catch {
        // Abort or network error: fail silently
      }
    }, 800);

    // 4. Full-comic consecutive preloader (current -> next -> next+1 -> ... -> latest)
    function startFullComicPreload() {
      if (signal.aborted || fullPreloadStarted) return;
      if (window.location.pathname !== chapterPath) return;
      fullPreloadStarted = true;

      const startUrl = findNextChapterUrl();
      if (!startUrl) return;

      runFullComicPreloadLoop({
        startUrl,
        currentChapterUrl: parsed.chapterUrl,
        comicId: parsed.comicId,
        comicUrl: parsed.comicUrl,
        signal,
        isStillOnChapter: () => window.location.pathname === chapterPath,
        cdnHostProvider: getCurrentCdnHost,
        fetchImpl: fetch,
        preloadImagesImpl: preloadImageUrls,
        hasNewerCheckImpl: hasNewerChaptersInSelect,
        onPrefetchNext: setPrefetchLink,
        chapterCache: preloadedChaptersMap,
        delayMs: BG_CHAPTER_DELAY_MS,
      });
    }

    onWavesDoneForCurrentChapter = async (donePath) => {
      if (donePath !== chapterPath || signal.aborted || fullPreloadStarted) return;
      await waitForCurrentChapterImages(signal, 6000);
      if (!signal.aborted && !fullPreloadStarted) {
        startFullComicPreload();
      }
    };

    // Fallback trigger for short chapters or if CHAPTER_WAVES_DONE didn't arrive
    const nextFallbackTimer = setTimeout(async () => {
      if (signal.aborted || fullPreloadStarted) return;
      await waitForCurrentChapterImages(signal, 3000);
      if (!signal.aborted && !fullPreloadStarted) {
        startFullComicPreload();
      }
    }, 3000);

    registerCleanup(() => {
      clearTimeout(progressTimer);
      clearTimeout(currentWarmTimer);
      clearTimeout(nextFallbackTimer);
      mo.disconnect();
      abortController.abort();
      onWavesDoneForCurrentChapter = null;
    });
  }

  // ---------------------------------------------------------------------------
  // Router & Message Bridge
  // ---------------------------------------------------------------------------
  function handleRouteInit() {
    runRouteCleanups();
    const path = window.location.pathname;
    if (/^\/truyen-tranh\//.test(path)) {
      initComicDetailWatcher();
    } else if (/^\/doc-truyen-tranh\//.test(path)) {
      initChapterReader();
    } else if (/^\/user(?:\/|$)/.test(path)) {
      initUserPageWatcher();
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== MSG_SOURCE) return;

    if (msg.type === 'ROUTE_CHANGE') {
      handleRouteInit();
    } else if (msg.type === 'CHAPTER_WAVES_DONE') {
      if (onWavesDoneForCurrentChapter && msg.payload) {
        onWavesDoneForCurrentChapter(msg.payload.pathname);
      }
    } else if (msg.type === 'API_EVENT') {
      handleApiEvent(msg.payload);
    }
  });

  // Expose pure helpers on test hook only if running under non-browser test harness
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      isSafeDmdUrl,
      parseComicUrl,
      parseChapterUrl,
      extractChapterImageUrls,
      extractNextChapterUrlFromHtml,
      extractChapterListFromComicHtml,
      extractComicsFromBookmarksDocument,
      runFullComicPreloadLoop,
      rememberPreloadedChapter,
      preloadedChaptersMap,
      getFollowButtonState,
      extractComicFromApiObject,
      findComicListInPayload,
      classifyToggleOutcome,
    };
  }

  handleRouteInit();
  const bgSyncDelayMs = /^\/doc-truyen-tranh\//.test(window.location.pathname)
    ? 4500
    : 1500;
  setTimeout(syncBookmarksInBackground, bgSyncDelayMs);
})();
