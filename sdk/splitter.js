/* AB-Labz Splitter SDK. MIT License.
 *
 *   experiment.setup({ ids: { client_id: '...' }, params: { geo: 'DE', is_bot: 0 } });
 *   const variant = await experiment.init('ab-...'); // 'A', 'B', ... or null
 *
 * null means "not in the experiment": show the current version. init never throws.
 */
(function (root) {
  var script = typeof document !== 'undefined' && document.currentScript;
  var home = script && script.src ? script.src.split(/[?#]/)[0].replace(/\/[^/]*$/, '') : '';
  var state = null;

  // true and 1 mean the same, and so do false and 0
  function norm(v) {
    v = String(v).trim();
    return v === 'true' ? '1' : v === 'false' ? '0' : v;
  }
  function empty(v) {
    return v === undefined || v === null || /^(|undefined|null|NaN|\[object Object\])$/.test(String(v).trim());
  }

  // A user without a value for the parameter does not match, whatever the operator
  function matches(conds, params) {
    return conds.every(function (c) {
      if (empty(params[c.p])) return false;
      var v = norm(params[c.p]);
      if (c.op === 'in') return c.v.split(',').map(norm).indexOf(v) >= 0;
      return (c.op === '!=') !== (v === norm(c.v));
    });
  }

  function call(s, path, body) {
    var abort = new AbortController();
    var timer = setTimeout(function () { abort.abort(); }, s.timeout);
    // A string body goes as text/plain, which saves the browser an extra preflight request
    return fetch(s.url + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: abort.signal, credentials: 'omit' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .finally(function () { clearTimeout(timer); });
  }

  function warn(text) {
    if (typeof console !== 'undefined') console.warn('[splitter] ' + text);
    return null;
  }

  // Only the names of the parameters are sent, never their values
  function config(s) {
    var names = Object.keys(s.params).map(encodeURIComponent).join(',');
    if (!s.config) s.config = call(s, '/v1/config' + (names ? '?params=' + names : '')).catch(function (e) { s.config = null; throw e; });
    return s.config;
  }

  function userOf(s, c) {
    var field = c.userId[s.platform], user = s.ids[field];
    return empty(user) ? warn('ids.' + field + ' is empty, so the user is not in the experiment') : String(user).trim();
  }

  function run(s, test) {
    return config(s).then(function (c) {
      var conds = Object.prototype.hasOwnProperty.call(c.tests, test) && c.tests[test];
      if (!conds) return null; // not running
      var user = userOf(s, c);
      if (!user) return null;
      return call(s, '/v1/init', { test: test, user: user, platform: s.platform, match: matches(conds, s.params) })
        .then(function (r) { return r.variant; });
    });
  }

  var api = {
    // Call again when the ids or parameters change, for example after sign-in
    setup: function (o) {
      o = o || {};
      state = {
        url: (o.url || home).replace(/\/+$/, ''), ids: o.ids || {}, params: o.params || {},
        platform: o.platform === 'app' ? 'app' : 'web', timeout: o.timeout || 2000, done: {}
      };
      config(state).catch(function () {}); // warm up; init reports the error
    },
    // For the browser console: the user ID to add to a variant by hand in the admin
    id: function () {
      var s = state;
      if (!s) return Promise.resolve(warn('call experiment.setup first'));
      return config(s).then(function (c) { return userOf(s, c); }).catch(function (e) { return warn(e && e.message); });
    },
    init: function (test) {
      var s = state;
      if (!s) return Promise.resolve(warn('call experiment.setup first'));
      if (!s.done[test]) {
        s.done[test] = run(s, test).catch(function (e) {
          delete s.done[test]; // the next call tries again
          return warn(test + ': ' + (e && e.message));
        });
      }
      return s.done[test];
    }
  };

  if (typeof module === 'object' && module.exports) { module.exports = api; api.matches = matches; } // the server uses matches too
  else root.experiment = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
