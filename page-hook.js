(() => {
  'use strict';

  if (window.__DMD_EXT_HOOKED__) return;
  window.__DMD_EXT_HOOKED__ = true;

  const MSG_SOURCE = 'DMD_EXT_MAIN';
  const BATCH_SIZE = 12;
  const INITIAL_DELAY_MS = 60;
  const WAVE_INTERVAL_MS = 50;
  const API_PATH_RE = /follow|book-?mark|favorite|library|saved|user\/(?:comic|manga|book)|reading-history/i;

  function postToContent(type, payload) {
    try {
      window.postMessage(
        { source: MSG_SOURCE, type, payload },
        window.location.origin
      );
    } catch {
      // Ignore postMessage failures (e.g., restricted origin state)
    }
  }

  function isChapterPath(pathname) {
    return /^\/doc-truyen-tranh\//.test(pathname || '');
  }

  function isMatchingApiUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const isDmdApiHost = parsed.hostname === 'api.daomeoden.net';
      const isSameOriginApi =
        parsed.origin === window.location.origin &&
        parsed.pathname.startsWith('/api/');
      if (!isDmdApiHost && !isSameOriginApi) return false;
      return API_PATH_RE.test(parsed.pathname + parsed.search);
    } catch {
      return false;
    }
  }

  function safeJsonParse(text) {
    if (typeof text !== 'string' || !text) return null;
    const trimmed = text.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  function extractRequestBody(body) {
    if (body == null) return null;
    if (typeof body === 'string') return safeJsonParse(body) || body.slice(0, 2000);
    if (body instanceof URLSearchParams) {
      const obj = {};
      for (const [k, v] of body.entries()) obj[k] = v;
      return obj;
    }
    if (body instanceof FormData) {
      const obj = {};
      for (const [k, v] of body.entries()) {
        if (typeof v === 'string') obj[k] = v;
      }
      return obj;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // A. IntersectionObserver Ordered Wave Trigger
  // ---------------------------------------------------------------------------
  let activeWaveChapterPath = window.location.pathname;
  let waveRunId = 0;
  let waveTimer = null;
  let waveRunning = false;
  let chapterQueue = [];
  const queuedTargetsByObserver = new WeakMap();
  const observerStateMap = new WeakMap();

  let waveDelayTimer = null;
  let waveDelayResolve = null;

  function cancelActiveWave(nextPath) {
    waveRunId += 1;
    if (waveTimer !== null) {
      clearTimeout(waveTimer);
      waveTimer = null;
    }
    if (waveDelayTimer !== null) {
      clearTimeout(waveDelayTimer);
      waveDelayTimer = null;
    }
    if (waveDelayResolve) {
      const resolve = waveDelayResolve;
      waveDelayResolve = null;
      resolve();
    }
    waveRunning = false;
    chapterQueue = [];
    activeWaveChapterPath = nextPath;
  }

  function isReaderPageWrapper(el) {
    if (!(el instanceof Element)) return false;
    if (el.closest('[data-ad-slot], .custom-code-container, header, footer, nav')) {
      return false;
    }
    if (el.closest('main') === null) return false;
    const text = el.textContent || '';
    const hasLoadingText = text.includes('Đang tải trang');
    if (el.closest('main main') !== null) return true;
    if (hasLoadingText) return true;
    if (el.querySelector('img[referrerpolicy="no-referrer"]') !== null) {
      return true;
    }
    return false;
  }

  function forceEagerInElement(root) {
    if (!(root instanceof Element)) return [];
    const imgs = [];
    if (root.tagName === 'IMG') {
      imgs.push(root);
    } else if (root.querySelectorAll) {
      root.querySelectorAll('img').forEach((img) => imgs.push(img));
    }
    for (const img of imgs) {
      try {
        img.loading = 'eager';
        img.setAttribute('loading', 'eager');
        img.setAttribute('referrerpolicy', 'no-referrer');
      } catch {
        // Ignore read-only attribute errors
      }
    }
    return imgs;
  }

  function sleepWaveInterval(ms, runId) {
    if (runId !== waveRunId) return Promise.resolve();
    return new Promise((resolve) => {
      waveDelayResolve = resolve;
      waveDelayTimer = setTimeout(() => {
        waveDelayTimer = null;
        if (waveDelayResolve === resolve) {
          waveDelayResolve = null;
        }
        resolve();
      }, ms);
    });
  }

  function scheduleForceEager(targets, runId) {
    const apply = () => {
      if (runId !== waveRunId) return;
      for (const target of targets) {
        if (target && target.isConnected) {
          forceEagerInElement(target);
        }
      }
    };
    Promise.resolve().then(apply);
    setTimeout(apply, 50);
  }

  function sortQueueInDomOrder(items) {
    return items.slice().sort((a, b) => {
      if (a.target === b.target) return 0;
      if (!a.target || !b.target) return 0;
      const pos = a.target.compareDocumentPosition(b.target);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
  }

  function makeSyntheticEntry(target) {
    let rect;
    try {
      rect = target.getBoundingClientRect();
    } catch {
      rect = {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
      };
    }
    return {
      target,
      isIntersecting: true,
      intersectionRatio: 1,
      boundingClientRect: rect,
      intersectionRect: rect,
      rootBounds: null,
      time: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
  }

  async function runWaveQueue(runId, chapterPath) {
    if (waveRunning) return;
    waveRunning = true;

    try {
      while (runId === waveRunId && window.location.pathname === chapterPath) {
        if (chapterQueue.length === 0) break;
        const sorted = sortQueueInDomOrder(chapterQueue);
        chapterQueue = [];

        const batchTargets = [];
        let cursor = 0;

        while (cursor < sorted.length) {
          if (runId !== waveRunId || window.location.pathname !== chapterPath) {
            return;
          }

          batchTargets.length = 0;
          while (cursor < sorted.length && batchTargets.length < BATCH_SIZE) {
            const item = sorted[cursor++];
            const state = observerStateMap.get(item.observer);
            if (!state || state.disconnected) continue;
            if (!state.observedTargets.has(item.target)) continue;
            if (!item.target || !item.target.isConnected) continue;
            if (state.triggeredTargets.has(item.target)) continue;

            state.triggeredTargets.add(item.target);
            try {
              item.callback([makeSyntheticEntry(item.target)], item.observer);
            } catch {
              // Swallow callback errors so page scripts never break
            }
            batchTargets.push(item.target);
          }

          if (batchTargets.length > 0) {
            scheduleForceEager(batchTargets.slice(), runId);
            if (cursor < sorted.length || chapterQueue.length > 0) {
              await sleepWaveInterval(WAVE_INTERVAL_MS, runId);
            }
          }
        }
      }

      if (
        runId === waveRunId &&
        isChapterPath(chapterPath) &&
        window.location.pathname === chapterPath
      ) {
        postToContent('CHAPTER_WAVES_DONE', { pathname: chapterPath });
      }
    } finally {
      if (runId === waveRunId) {
        waveRunning = false;
        if (chapterQueue.length > 0 && window.location.pathname === chapterPath) {
          scheduleWaveRunner(INITIAL_DELAY_MS);
        }
      }
    }
  }

  function scheduleWaveRunner(delayMs) {
    if (waveRunning || waveTimer !== null) return;
    const runId = waveRunId;
    const chapterPath = window.location.pathname;
    waveTimer = setTimeout(() => {
      waveTimer = null;
      if (runId !== waveRunId || window.location.pathname !== chapterPath) return;
      runWaveQueue(runId, chapterPath);
    }, delayMs);
  }

  function enqueueObserverTarget(observer, callback, target) {
    const pathname = window.location.pathname;
    if (!isChapterPath(pathname)) return;
    if (!isReaderPageWrapper(target)) return;

    if (pathname !== activeWaveChapterPath) {
      cancelActiveWave(pathname);
    }

    const state = observerStateMap.get(observer);
    if (!state || state.disconnected || state.triggeredTargets.has(target)) return;

    let set = queuedTargetsByObserver.get(observer);
    if (!set) {
      set = new WeakSet();
      queuedTargetsByObserver.set(observer, set);
    }
    if (set.has(target)) return;
    set.add(target);

    chapterQueue.push({
      observer,
      callback,
      target,
      chapterPath: pathname,
    });
    scheduleWaveRunner(INITIAL_DELAY_MS);
  }

  const NativeIO = window.IntersectionObserver;
  if (typeof NativeIO === 'function') {
    class WrappedIntersectionObserver extends NativeIO {
      constructor(callback, options) {
        const state = {
          disconnected: false,
          observedTargets: new Set(),
          triggeredTargets: new WeakSet(),
          userCallback: callback,
        };

        const wrappedCallback = (entries, nativeObserver) => {
          if (Array.isArray(entries)) {
            for (const entry of entries) {
              if (entry && entry.isIntersecting && entry.target) {
                state.triggeredTargets.add(entry.target);
              }
            }
          }
          if (typeof callback === 'function') {
            return callback(entries, nativeObserver);
          }
          return undefined;
        };

        super(wrappedCallback, options);
        observerStateMap.set(this, state);
      }

      observe(target) {
        super.observe(target);
        const state = observerStateMap.get(this);
        if (!state || state.disconnected) return;
        state.observedTargets.add(target);
        enqueueObserverTarget(this, state.userCallback, target);
      }

      unobserve(target) {
        const state = observerStateMap.get(this);
        if (state) {
          state.observedTargets.delete(target);
        }
        return super.unobserve(target);
      }

      disconnect() {
        const state = observerStateMap.get(this);
        if (state) {
          state.disconnected = true;
          state.observedTargets.clear();
        }
        return super.disconnect();
      }
    }

    try {
      Object.defineProperty(window, 'IntersectionObserver', {
        value: WrappedIntersectionObserver,
        writable: true,
        configurable: true,
      });
    } catch {
      window.IntersectionObserver = WrappedIntersectionObserver;
    }
  }

  // ---------------------------------------------------------------------------
  // B. SPA Route Tracking
  // ---------------------------------------------------------------------------
  let lastRouteKey = window.location.pathname + window.location.search;

  function notifyRouteChange() {
    const routeKey = window.location.pathname + window.location.search;
    if (routeKey === lastRouteKey) return;
    lastRouteKey = routeKey;
    cancelActiveWave(window.location.pathname);

    setTimeout(() => {
      postToContent('ROUTE_CHANGE', {
        url: window.location.href,
        pathname: window.location.pathname,
      });
    }, 0);
  }

  const origPushState = history.pushState;
  if (typeof origPushState === 'function') {
    history.pushState = function pushState(...args) {
      const ret = origPushState.apply(this, args);
      notifyRouteChange();
      return ret;
    };
  }

  const origReplaceState = history.replaceState;
  if (typeof origReplaceState === 'function') {
    history.replaceState = function replaceState(...args) {
      const ret = origReplaceState.apply(this, args);
      notifyRouteChange();
      return ret;
    };
  }

  window.addEventListener('popstate', notifyRouteChange);

  // ---------------------------------------------------------------------------
  // C. Non-Invasive fetch / XMLHttpRequest Observer
  // ---------------------------------------------------------------------------
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function fetch(input, init) {
      let url = '';
      let method = 'GET';
      let requestBody = null;

      try {
        if (typeof input === 'string') {
          url = input;
        } else if (input instanceof URL) {
          url = input.href;
        } else if (input && typeof input.url === 'string') {
          url = input.url;
          if (input.method) method = String(input.method).toUpperCase();
        }
        if (init && init.method) method = String(init.method).toUpperCase();
        if (init && init.body != null) requestBody = extractRequestBody(init.body);
      } catch {
        // Ignore inspection failures
      }

      const matched = isMatchingApiUrl(url);
      const promise = origFetch.apply(this, arguments);

      if (matched) {
        promise
          .then((response) => {
            if (!response || !response.ok) return;
            const clone = response.clone();
            clone
              .text()
              .then((text) => {
                const data = safeJsonParse(text);
                if (data === null) return;
                postToContent('API_EVENT', {
                  method,
                  url: response.url || url,
                  requestBody,
                  data,
                });
              })
              .catch(() => {});
          })
          .catch(() => {});
      }

      return promise;
    };
  }

  const xhrMeta = new WeakMap();
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function open(method, url) {
    try {
      xhrMeta.set(this, {
        method: method ? String(method).toUpperCase() : 'GET',
        url: typeof url === 'string' ? url : url ? String(url) : '',
      });
    } catch {
      // Ignore
    }
    return origXhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function send(body) {
    const meta = xhrMeta.get(this);
    if (meta && isMatchingApiUrl(meta.url)) {
      const requestBody = extractRequestBody(body);
      this.addEventListener(
        'load',
        () => {
          try {
            if (this.status < 200 || this.status >= 300) return;
            let data = null;
            if (this.responseType === 'json' && this.response != null) {
              data = this.response;
            } else if (!this.responseType || this.responseType === 'text') {
              data = safeJsonParse(this.responseText);
            }
            if (data === null) return;
            postToContent('API_EVENT', {
              method: meta.method,
              url: this.responseURL || meta.url,
              requestBody,
              data,
            });
          } catch {
            // Ignore
          }
        },
        { once: true }
      );
    }
    return origXhrSend.apply(this, arguments);
  };
})();
