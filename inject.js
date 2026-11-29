(function () {
  'use strict';

  /**
   * Passive-first design (matches X web behavior):
   * 1) Hook fetch/XHR → copy JSON X already loaded
   * 2) Walk users → relationship_counts / legacy counts + perspectives
   * 3) Only if relation missing: friendships/show (NO counts on that endpoint)
   * 4) Never stampede GraphQL/HTML — that 429s the whole session
   */

  const MSG = {
    DATA: 'XFS_USER_DATA',
    ACTION: 'XFS_FOLLOW_ACTION',
    RESULT: 'XFS_FOLLOW_RESULT',
  };

  let authHeader =
    'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cJuA798ncBx2gTO6ajM5B2ose0';

  const userMap = new Map();
  const relationDone = new Set(); // keys we already tried friendships for
  const pendingRelation = new Set();

  let notifyTimer = null;
  let relationTimer = null;
  let relationRunning = false;
  let pausedUntil = 0; // global pause after 429
  let relationChain = Promise.resolve();

  let selfScreenName = null;
  let selfRestId = null;
  let selfFollowingCount = null;
  let selfFollowersCount = null;

  // Learned passively from page traffic only (no bundle scraping)
  const gqlOps = { UserByScreenName: null, UserByRestId: null };
  let lastFeatures = null;
  let lastFieldToggles = null;

  const RELATION_GAP_MS = 800;
  const RATE_LIMIT_WAIT_MS = 5 * 60 * 1000; // 5 min after 429
  const RELATION_CACHE_MS = 6 * 60 * 60 * 1000;

  const relationCachedAt = new Map();

  // Production: keep quiet. Flip to true only while debugging locally.
  const DEBUG = false;
  function log() {
    if (!DEBUG) return;
    try {
      console.debug.apply(console, ['[EngageDeck]'].concat([].slice.call(arguments)));
    } catch (e) {}
  }

  function getCsrf() {
    const m = document.cookie.match(/(?:^|;\s*)ct0=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  function getSelfIdFromCookie() {
    const m = document.cookie.match(/(?:^|;\s*)twid=([^;]+)/);
    if (!m) return null;
    try {
      const raw = decodeURIComponent(m[1]);
      const id = raw.match(/u=?(\d+)/);
      return id ? id[1] : null;
    } catch (e) {
      return null;
    }
  }

  function detectSelfFromDom() {
    try {
      const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
      if (a) {
        const href = a.getAttribute('href') || '';
        const m = href.match(/^\/(?:@)?([A-Za-z0-9_]{1,15})\/?$/);
        if (m) selfScreenName = m[1];
      }
    } catch (e) {}
    if (!selfRestId) selfRestId = getSelfIdFromCookie();
  }

  function pick() {
    for (let i = 0; i < arguments.length; i++) {
      const v = arguments[i];
      if (v !== undefined && v !== null) return v;
    }
    return undefined;
  }

  function toNum(v) {
    if (v == null || v === '') return undefined;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
    return undefined;
  }

  function toBool(v) {
    return typeof v === 'boolean' ? v : undefined;
  }

  function isRateLimited() {
    return Date.now() < pausedUntil;
  }

  function markRateLimited(where) {
    pausedUntil = Date.now() + RATE_LIMIT_WAIT_MS;
    log('rate-limited, pause 5min', where || '');
  }

  /**
   * Field priority:
   *   relationship_counts.followers / following
   *   legacy.followers_count / friends_count
   *   public_metrics / loose fallbacks
   */
  function extractCounts(raw, legacy) {
    raw = raw || {};
    legacy = legacy || {};
    const rc = raw.relationship_counts || legacy.relationship_counts || raw.relationshipCounts || {};
    const pm = raw.public_metrics || legacy.public_metrics || {};
    const counts = raw.counts || legacy.counts || {};

    return {
      followingCount: toNum(pick(
        rc.following,
        rc.friends,
        legacy.friends_count,
        raw.friends_count,
        pm.following_count,
        counts.following,
        raw.following_count,
        legacy.following_count
      )),
      followersCount: toNum(pick(
        rc.followers,
        legacy.followers_count,
        raw.followers_count,
        pm.followers_count,
        counts.followers,
        raw.followers,
        legacy.followers
      )),
    };
  }

  function isSelfName(name) {
    return !!(selfScreenName && name && selfScreenName.toLowerCase() === String(name).toLowerCase());
  }

  function isSelfId(id) {
    return !!(selfRestId && id && String(selfRestId) === String(id));
  }

  function looksLikeSelfCounts(followingCount, followersCount) {
    if (followingCount == null || followersCount == null) return false;
    if (selfFollowingCount == null || selfFollowersCount == null) return false;
    return (
      Number(followingCount) === Number(selfFollowingCount) &&
      Number(followersCount) === Number(selfFollowersCount)
    );
  }

  function rememberSelf(u) {
    if (!u) return;
    if (!(isSelfName(u.screenName) || isSelfId(u.restId))) return;
    if (u.screenName) selfScreenName = u.screenName;
    if (u.restId) selfRestId = u.restId;
    if (u.followingCount != null) selfFollowingCount = u.followingCount;
    if (u.followersCount != null) selfFollowersCount = u.followersCount;
  }

  function numericId(v) {
    if (v == null) return '';
    const s = String(v);
    return /^\d+$/.test(s) ? s : '';
  }

  function normalizeUser(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.__typename && raw.__typename !== 'User') return null;

    const legacy = raw.legacy || {};
    const core = raw.core || {};
    const rel = raw.relationship_perspectives || raw.relationshipPerspectives || {};
    const action = raw.action || {};

    const screenName = pick(
      legacy.screen_name,
      core.screen_name,
      raw.screen_name,
      raw.username,
      core.username
    );
    if (!screenName || typeof screenName !== 'string') return null;
    if (!/^[A-Za-z0-9_]{1,15}$/.test(screenName)) return null;

    const restId = numericId(pick(raw.rest_id, raw.id_str, legacy.id_str)) ||
      numericId(raw.id);

    const c = extractCounts(raw, legacy);
    return {
      restId: restId,
      screenName: screenName,
      followingCount: c.followingCount,
      followersCount: c.followersCount,
      following: toBool(pick(rel.following, legacy.following, raw.following, action.following)),
      followedBy: toBool(pick(
        rel.followed_by,
        rel.followedBy,
        legacy.followed_by,
        raw.followed_by,
        action.followed_by
      )),
    };
  }

  function mergeUser(next) {
    if (!next || !next.screenName) return;
    const key = next.screenName.toLowerCase();
    const prev = userMap.get(key) || {};

    let followingCount = pick(next.followingCount, prev.followingCount);
    let followersCount = pick(next.followersCount, prev.followersCount);

    if (!isSelfName(next.screenName) && !isSelfId(next.restId || prev.restId)) {
      if (looksLikeSelfCounts(next.followingCount, next.followersCount)) {
        followingCount = prev.followingCount;
        followersCount = prev.followersCount;
      }
    }

    const merged = {
      restId: next.restId || prev.restId || '',
      screenName: next.screenName || prev.screenName,
      followingCount: followingCount,
      followersCount: followersCount,
      following: pick(next.following, prev.following),
      followedBy: pick(next.followedBy, prev.followedBy),
    };

    rememberSelf(merged);

    const same =
      prev.restId === merged.restId &&
      prev.followingCount === merged.followingCount &&
      prev.followersCount === merged.followersCount &&
      prev.following === merged.following &&
      prev.followedBy === merged.followedBy;

    userMap.set(key, merged);
    if (!same) scheduleNotify();
  }

  function isUserNode(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.__typename === 'User') return true;
    if (node.legacy && typeof node.legacy.screen_name === 'string') return true;
    if (
      node.core &&
      typeof node.core.screen_name === 'string' &&
      (node.rest_id || node.legacy || node.relationship_perspectives || node.relationship_counts)
    ) {
      return true;
    }
    if (
      typeof node.screen_name === 'string' &&
      (node.friends_count != null ||
        node.followers_count != null ||
        node.relationship_counts ||
        node.id_str ||
        node.following != null ||
        node.followed_by != null)
    ) {
      return true;
    }
    return false;
  }

  function walk(node, depth) {
    if (!node || typeof node !== 'object' || depth > 56) return;

    if (isUserNode(node)) {
      const u = normalizeUser(node);
      if (u) mergeUser(u);
    }

    if (node.result && typeof node.result === 'object' && isUserNode(node.result)) {
      const u = normalizeUser(node.result);
      if (u) mergeUser(u);
    }

    if (node.users && typeof node.users === 'object' && !Array.isArray(node.users)) {
      for (const k in node.users) {
        if (!Object.prototype.hasOwnProperty.call(node.users, k)) continue;
        const u = normalizeUser(node.users[k]);
        if (u) mergeUser(u);
      }
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
      return;
    }

    for (const k in node) {
      if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
      if (k === 'rawValue' || k === 'descendants') continue;
      const v = node[k];
      if (v && typeof v === 'object') walk(v, depth + 1);
    }
  }

  function scheduleNotify() {
    if (notifyTimer) return;
    notifyTimer = setTimeout(function () {
      notifyTimer = null;
      const payload = Array.from(userMap.values()).map(function (u) {
        return {
          restId: u.restId || '',
          screenName: u.screenName,
          followingCount: u.followingCount != null ? u.followingCount : null,
          followersCount: u.followersCount != null ? u.followersCount : null,
          following: typeof u.following === 'boolean' ? u.following : null,
          followedBy: typeof u.followedBy === 'boolean' ? u.followedBy : null,
        };
      });
      window.postMessage({ type: MSG.DATA, payload: payload }, '*');
    }, 80);
  }

  function scheduleRelationPass() {
    if (relationTimer) return;
    relationTimer = setTimeout(function () {
      relationTimer = null;
      runRelationPass();
    }, 400);
  }

  function apiHeaders(extra) {
    return Object.assign(
      {
        accept: '*/*',
        authorization: authHeader,
        'x-csrf-token': getCsrf(),
        'x-twitter-active-user': 'yes',
        'x-twitter-auth-type': 'OAuth2Session',
        'x-twitter-client-language': document.documentElement.lang || 'en',
      },
      extra || {}
    );
  }

  function learnGqlFromUrl(url) {
    if (!url || typeof url !== 'string' || url.indexOf('/graphql/') === -1) return;
    try {
      const u = new URL(url, location.origin);
      const parts = u.pathname.split('/').filter(Boolean);
      const gi = parts.indexOf('graphql');
      if (gi < 0 || gi + 2 >= parts.length) return;
      const queryId = parts[gi + 1];
      const opName = parts[gi + 2];
      if (!queryId || !opName) return;

      const f = u.searchParams.get('features');
      const t = u.searchParams.get('fieldToggles');
      if (f) {
        try {
          lastFeatures = JSON.parse(f);
        } catch (e) {}
      }
      if (t) {
        try {
          lastFieldToggles = JSON.parse(t);
        } catch (e) {}
      }

      if (opName === 'UserByScreenName' || opName === 'UserByRestId') {
        gqlOps[opName] = {
          queryId: queryId,
          features: lastFeatures,
          fieldToggles: lastFieldToggles,
        };
        log('learned', opName, queryId);
      }
    } catch (e) {}
  }

  /**
   * friendships/show — relation ONLY, never counts.
   * Serial queue, 0.8s gap, 6h memory, hard stop on 429.
   */
  function enqueue(task) {
    relationChain = relationChain
      .then(async function () {
        if (isRateLimited()) return;
        await new Promise(function (r) {
          setTimeout(r, RELATION_GAP_MS);
        });
        if (isRateLimited()) return;
        return task();
      })
      .catch(function () {});
    return relationChain;
  }

  async function fetchRelation(u) {
    const key = u.screenName.toLowerCase();
    if (pendingRelation.has(key) || relationDone.has(key)) return;
    if (typeof u.following === 'boolean' && typeof u.followedBy === 'boolean') {
      relationDone.add(key);
      return;
    }
    const cachedAt = relationCachedAt.get(key) || 0;
    if (Date.now() - cachedAt < RELATION_CACHE_MS && !needsRelation(u)) return;

    pendingRelation.add(key);
    try {
      const csrf = getCsrf();
      if (!csrf || isRateLimited()) return;

      const params = new URLSearchParams();
      if (u.restId) params.set('target_id', String(u.restId));
      else params.set('target_screen_name', u.screenName);

      const url = 'https://x.com/i/api/1.1/friendships/show.json?' + params.toString();
      const res = await rawFetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: apiHeaders(),
      });

      if (res.status === 429) {
        markRateLimited('friendships/show');
        return;
      }
      if (!res.ok) {
        relationDone.add(key);
        return;
      }

      let data = null;
      try {
        data = await res.json();
      } catch (e) {
        relationDone.add(key);
        return;
      }

      const rel = (data && data.relationship) || data || {};
      const source = rel.source || rel;
      const following = toBool(pick(source.following, data && data.following));
      const followedBy = toBool(
        pick(source.followed_by, source.followedBy, data && data.followed_by)
      );

      // Do NOT read any count fields from this response (there aren't reliable ones)
      mergeUser({
        restId: u.restId,
        screenName: u.screenName,
        following: following,
        followedBy: followedBy,
      });

      relationDone.add(key);
      relationCachedAt.set(key, Date.now());
    } catch (e) {
      relationDone.add(key);
    } finally {
      pendingRelation.delete(key);
    }
  }

  function needsRelation(u) {
    return u && (typeof u.following !== 'boolean' || typeof u.followedBy !== 'boolean');
  }

  function runRelationPass() {
    if (relationRunning || isRateLimited()) return;
    relationRunning = true;
    try {
      detectSelfFromDom();
      const need = [];
      userMap.forEach(function (u) {
        const key = u.screenName.toLowerCase();
        if (!needsRelation(u)) return;
        if (relationDone.has(key) || pendingRelation.has(key)) return;
        need.push(u);
      });
      // Cap: at most 5 queued per pass
      need.slice(0, 5).forEach(function (u) {
        enqueue(function () {
          return fetchRelation(u);
        });
      });
    } finally {
      relationRunning = false;
    }
  }

  function shouldInspect(url) {
    if (!url || typeof url !== 'string') return false;
    return (
      url.indexOf('/graphql/') !== -1 ||
      url.indexOf('/i/api/') !== -1 ||
      url.indexOf('api.x.com') !== -1 ||
      url.indexOf('api.twitter.com') !== -1
    );
  }

  function noteStatus(status, url) {
    if (status === 429 && shouldInspect(url)) {
      markRateLimited(url);
    }
  }

  function processBody(text, url, status) {
    if (url) learnGqlFromUrl(url);
    if (status) noteStatus(status, url);
    if (!shouldInspect(url) || !text) return;

    const t = typeof text === 'string' ? text.trim() : '';
    if (!t || (t[0] !== '{' && t[0] !== '[')) return;

    if (
      t.indexOf('screen_name') === -1 &&
      t.indexOf('followers_count') === -1 &&
      t.indexOf('friends_count') === -1 &&
      t.indexOf('relationship_counts') === -1 &&
      t.indexOf('relationship_perspectives') === -1 &&
      t.indexOf('"following"') === -1
    ) {
      return;
    }

    try {
      walk(JSON.parse(t), 0);
    } catch (e) {}
  }

  function captureAuthFromHeaders(headers) {
    if (!headers) return;
    try {
      if (typeof headers.get === 'function') {
        const a = headers.get('authorization') || headers.get('Authorization');
        if (a) authHeader = a;
        return;
      }
      if (Array.isArray(headers)) {
        for (let i = 0; i < headers.length; i++) {
          const pair = headers[i];
          if (pair && pair[0] && String(pair[0]).toLowerCase() === 'authorization' && pair[1]) {
            authHeader = pair[1];
          }
        }
        return;
      }
      const a = headers.authorization || headers.Authorization;
      if (a) authHeader = a;
    } catch (e) {}
  }

  // ---- hooks (observe only; never block X traffic) ----

  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__xfsUrl = typeof url === 'string' ? url : String(url || '');
    learnGqlFromUrl(this.__xfsUrl);
    return xhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
    if (header && String(header).toLowerCase() === 'authorization' && value) {
      authHeader = value;
    }
    return xhrSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', function () {
      try {
        if (
          this.responseType &&
          this.responseType !== '' &&
          this.responseType !== 'text' &&
          this.responseType !== 'json'
        ) {
          return;
        }
        const text =
          typeof this.response === 'string'
            ? this.response
            : this.responseType === 'json' && this.response
              ? JSON.stringify(this.response)
              : this.responseText;
        processBody(text, this.__xfsUrl || '', this.status);
      } catch (e) {}
    });
    return xhrSend.apply(this, arguments);
  };

  const rawFetch = window.fetch.bind(window);
  window.fetch = async function () {
    const args = arguments;
    try {
      const input = args[0];
      const init = args[1] || {};
      if (init.headers) captureAuthFromHeaders(init.headers);
      if (input && typeof input === 'object' && input.headers) {
        captureAuthFromHeaders(input.headers);
      }
      const url0 = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      learnGqlFromUrl(url0);
    } catch (e) {}

    const response = await rawFetch.apply(this, args);
    try {
      const url =
        typeof args[0] === 'string'
          ? args[0]
          : (args[0] && args[0].url) || response.url || '';
      learnGqlFromUrl(url);
      if (shouldInspect(url)) {
        if (response.status === 429) noteStatus(429, url);
        response
          .clone()
          .text()
          .then(function (text) {
            processBody(text, url, response.status);
          })
          .catch(function () {});
      }
    } catch (e) {}
    return response;
  };

  async function friendship(action, restId) {
    const csrf = getCsrf();
    if (!csrf) throw new Error('missing_csrf');
    if (!restId) throw new Error('missing_rest_id');
    if (isRateLimited()) throw new Error('rate_limited_wait');

    const endpoint =
      action === 'follow'
        ? 'https://x.com/i/api/1.1/friendships/create.json'
        : 'https://x.com/i/api/1.1/friendships/destroy.json';
    const body = new URLSearchParams({
      include_profile_interstitial_type: '1',
      include_blocking: '1',
      include_blocked_by: '1',
      include_followed_by: '1',
      include_want_retweets: '1',
      include_mute_edge: '1',
      include_can_dm: '1',
      include_can_media_tag: '1',
      skip_status: '1',
      user_id: String(restId),
    });
    const res = await rawFetch(endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: apiHeaders({ 'content-type': 'application/x-www-form-urlencoded' }),
      body: body.toString(),
    });
    const text = await res.text();
    if (res.status === 429) {
      markRateLimited('friendships/' + action);
      throw new Error('rate limited (429)');
    }
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        detail = (j.errors && j.errors[0] && j.errors[0].message) || detail;
      } catch (e) {}
      throw new Error(detail || 'request_failed');
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data) return;

    if (event.data.type === MSG.ACTION) {
      const p = event.data.payload || {};
      const action = p.action;
      const restId = p.restId;
      const screenName = p.screenName;
      const requestId = p.requestId;
      (async function () {
        try {
          const data = await friendship(action, restId);
          if (data) {
            const u = normalizeUser(data);
            if (u) mergeUser(u);
          }
          const key = (screenName || '').toLowerCase();
          const prev = userMap.get(key) || { screenName: screenName, restId: restId };
          const followingNow = action === 'follow';
          const followedBy = pick(data && data.followed_by, prev.followedBy);
          mergeUser({
            restId: restId || prev.restId,
            screenName: screenName || prev.screenName,
            followingCount: pick(data && toNum(data.friends_count), prev.followingCount),
            followersCount: pick(data && toNum(data.followers_count), prev.followersCount),
            following: followingNow,
            followedBy: followedBy,
          });
          window.postMessage(
            {
              type: MSG.RESULT,
              payload: {
                ok: true,
                requestId: requestId,
                screenName: screenName,
                following: followingNow,
                followedBy: !!followedBy,
              },
            },
            '*'
          );
        } catch (err) {
          window.postMessage(
            {
              type: MSG.RESULT,
              payload: {
                ok: false,
                requestId: requestId,
                screenName: screenName,
                error: String((err && err.message) || err || 'failed'),
              },
            },
            '*'
          );
        }
      })();
      return;
    }

    // Content asks about visible handles — register them; do NOT mass-fetch counts.
    // Counts come from passive intercept. Relation may be filled slowly via friendships/show.
    if (event.data.type === 'XFS_NEED_COUNTS') {
      const handles = event.data.payload;
      if (!Array.isArray(handles)) return;
      for (let i = 0; i < handles.length; i++) {
        const h = handles[i];
        if (!h) continue;
        const name = String(h).replace(/^@/, '');
        const key = name.toLowerCase();
        if (!userMap.has(key)) {
          userMap.set(key, { screenName: name, restId: '' });
        }
        // Allow one more relation try if previous was before we had restId
        const u = userMap.get(key);
        if (u && needsRelation(u)) {
          relationDone.delete(key);
        }
      }
      scheduleNotify();
      scheduleRelationPass();
    }
  });

  detectSelfFromDom();
  setTimeout(detectSelfFromDom, 800);

  // Soft periodic notify only — no API spam
  setInterval(function () {
    detectSelfFromDom();
    scheduleNotify();
    if (!isRateLimited()) scheduleRelationPass();
  }, 12000);

  scheduleNotify();
  log('Engage Deck passive hook ready');
})();
