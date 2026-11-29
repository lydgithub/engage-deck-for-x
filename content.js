(function () {
  'use strict';

  const MSG = {
    DATA: 'XFS_USER_DATA',
    ACTION: 'XFS_FOLLOW_ACTION',
    RESULT: 'XFS_FOLLOW_RESULT',
  };

  const userCache = new Map();
  const pending = new Map();
  const seenHandles = new Set();
  let rafPending = false;
  let observer = null;
  let needTimer = null;
  let needBatch = new Set();

  function inject() {
    if (document.documentElement.dataset.xfsInjected === '1') return;
    document.documentElement.dataset.xfsInjected = '1';
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('inject.js');
    s.async = false;
    s.onload = () => s.remove();
    (document.head || document.documentElement).appendChild(s);
  }
  inject();

  function formatNumber(num) {
    if (num == null || num === '' || Number.isNaN(Number(num))) return '—';
    const n = Number(num);
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1_000) return (n / 1_000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '') + 'K';
    return String(n);
  }

  function relationOf(user) {
    const following = !!user.following;
    const followedBy = !!user.followedBy;
    const known =
      typeof user.following === 'boolean' || typeof user.followedBy === 'boolean';

    if (following && followedBy) {
      return { kind: 'mutual', label: '互关', action: 'unfollow', actionLabel: '取消关注', className: 'xfs-mutual' };
    }
    if (following) {
      return { kind: 'following', label: '已关注', action: 'unfollow', actionLabel: '取消关注', className: 'xfs-following' };
    }
    if (followedBy) {
      return { kind: 'followed_by', label: '关注了你', action: 'follow', actionLabel: '回关', className: 'xfs-followed-by' };
    }
    if (known) {
      return { kind: 'none', label: '未关注', action: 'follow', actionLabel: '关注', className: 'xfs-none' };
    }
    return { kind: 'none', label: '…', action: 'follow', actionLabel: '关注', className: 'xfs-none' };
  }

  function extractHandle(article) {
    const links = article.querySelectorAll('div[data-testid="User-Name"] a[href^="/"]');
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (/\/status\//.test(href)) continue;
      const m = href.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/);
      if (!m) continue;
      const h = m[1];
      if (
        ['home', 'explore', 'search', 'settings', 'i', 'compose', 'messages', 'notifications'].includes(
          h.toLowerCase()
        )
      ) {
        continue;
      }
      return h;
    }
    return null;
  }

  function scheduleRender() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      renderAll();
    });
  }

  function queueSeen(handles) {
    for (const h of handles) {
      if (h) needBatch.add(String(h).replace(/^@/, ''));
    }
    if (!needBatch.size) return;
    if (needTimer) clearTimeout(needTimer);
    needTimer = setTimeout(() => {
      needTimer = null;
      const list = Array.from(needBatch);
      needBatch.clear();
      if (list.length) {
        window.postMessage({ type: 'XFS_NEED_COUNTS', payload: list }, '*');
      }
    }, 400);
  }

  function ensureBadge(article) {
    let box = article.querySelector(':scope .xfs-badge');
    if (box) return box;

    box = document.createElement('div');
    box.className = 'xfs-badge';
    box.setAttribute('data-xfs', '1');

    const name = article.querySelector('div[data-testid="User-Name"]');
    if (name && name.parentElement) {
      name.parentElement.insertBefore(box, name.nextSibling);
    } else {
      article.insertBefore(box, article.firstChild);
    }
    return box;
  }

  function renderBadge(box, handle, user) {
    const rel = relationOf(user || {});
    const busy = pending.has(handle.toLowerCase()) || box.dataset.busy === '1';
    const canAct = !!(user && user.restId) && !busy;

    const stats =
      `<span class="xfs-stat" title="关注数">关注 <b>${formatNumber(user && user.followingCount)}</b></span>` +
      `<span class="xfs-stat" title="粉丝数">粉丝 <b>${formatNumber(user && user.followersCount)}</b></span>`;

    const status = `<span class="xfs-pill ${rel.className}">${rel.label}</span>`;
    const btnClass = rel.action === 'unfollow' ? 'xfs-btn xfs-btn-unfollow' : 'xfs-btn xfs-btn-follow';
    const btnLabel = busy ? '…' : rel.actionLabel;
    const btn =
      `<button type="button" class="${btnClass}" data-xfs-action="${rel.action}"` +
      ` data-handle="${handle}" data-rest-id="${(user && user.restId) || ''}"` +
      `${canAct ? '' : ' disabled'} title="${rel.actionLabel}">${btnLabel}</button>`;

    const html = status + stats + btn;
    if (box.dataset.sig === html && box.dataset.handle === handle.toLowerCase()) return;
    box.dataset.sig = html;
    box.dataset.handle = handle.toLowerCase();
    box.innerHTML = html;
  }

  function renderAll() {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    const fresh = [];

    for (const article of articles) {
      const handle = extractHandle(article);
      if (!handle) continue;
      const key = handle.toLowerCase();
      const user = userCache.get(key);

      renderBadge(ensureBadge(article), handle, user || { screenName: handle });

      if (!seenHandles.has(key)) {
        seenHandles.add(key);
        fresh.push(handle);
      }
    }

    if (fresh.length) queueSeen(fresh);
  }

  function toast(msg) {
    let el = document.querySelector('.xfs-toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'xfs-toast';
      document.documentElement.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('xfs-toast-show');
    clearTimeout(el.__t);
    el.__t = setTimeout(() => el.classList.remove('xfs-toast-show'), 2200);
  }

  function requestFollow(action, handle, restId, btn) {
    const key = handle.toLowerCase();
    if (pending.has(key)) return;
    if (!restId) {
      toast('缺少用户 ID，请刷新页面后再试');
      return;
    }

    const requestId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    pending.set(key, requestId);

    if (btn) {
      btn.disabled = true;
      btn.textContent = '…';
      const box = btn.closest('.xfs-badge');
      if (box) box.dataset.busy = '1';
    }

    window.postMessage(
      {
        type: MSG.ACTION,
        payload: { action, restId, screenName: handle, requestId },
      },
      '*'
    );

    setTimeout(() => {
      if (pending.get(key) === requestId) {
        pending.delete(key);
        scheduleRender();
        toast('操作超时，请重试');
      }
    }, 12000);
  }

  document.addEventListener(
    'click',
    (e) => {
      const btn = e.target && e.target.closest && e.target.closest('button[data-xfs-action]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      requestFollow(
        btn.getAttribute('data-xfs-action'),
        btn.getAttribute('data-handle'),
        btn.getAttribute('data-rest-id'),
        btn
      );
    },
    true
  );

  function mergeIncoming(u) {
    if (!u || !u.screenName) return false;
    const key = u.screenName.toLowerCase();
    const prev = userCache.get(key) || {};

    const merged = {
      restId: u.restId || prev.restId || '',
      screenName: u.screenName || prev.screenName,
      followingCount:
        u.followingCount != null
          ? u.followingCount
          : prev.followingCount != null
            ? prev.followingCount
            : null,
      followersCount:
        u.followersCount != null
          ? u.followersCount
          : prev.followersCount != null
            ? prev.followersCount
            : null,
      following:
        typeof u.following === 'boolean'
          ? u.following
          : typeof prev.following === 'boolean'
            ? prev.following
            : null,
      followedBy:
        typeof u.followedBy === 'boolean'
          ? u.followedBy
          : typeof prev.followedBy === 'boolean'
            ? prev.followedBy
            : null,
    };

    const changed = JSON.stringify(prev) !== JSON.stringify(merged);
    userCache.set(key, merged);
    return changed;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;

    if (event.data.type === MSG.DATA) {
      const users = event.data.payload;
      if (!Array.isArray(users)) return;
      let changed = false;
      for (const u of users) {
        if (mergeIncoming(u)) changed = true;
      }
      if (changed) scheduleRender();
      return;
    }

    if (event.data.type === MSG.RESULT) {
      const r = event.data.payload || {};
      const key = (r.screenName || '').toLowerCase();
      if (key) pending.delete(key);

      const box = document.querySelector(`.xfs-badge[data-handle="${key}"]`);
      if (box) box.dataset.busy = '0';

      if (r.ok) {
        const prev = userCache.get(key) || { screenName: r.screenName };
        userCache.set(key, {
          ...prev,
          following: r.following,
          followedBy: typeof r.followedBy === 'boolean' ? r.followedBy : prev.followedBy,
        });
        toast(r.following ? '已关注' : '已取消关注');
      } else {
        toast(r.error ? `失败：${r.error}` : '操作失败');
      }
      scheduleRender();
    }
  });

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver(() => scheduleRender());
    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    });
    scheduleRender();
  }

  if (document.body) startObserver();
  else {
    const boot = new MutationObserver(() => {
      if (document.body) {
        boot.disconnect();
        startObserver();
      }
    });
    boot.observe(document.documentElement, { childList: true });
  }

  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      // keep cache across SPA nav; only allow re-notify of new handles
      scheduleRender();
    }
  }, 1000);
})();
