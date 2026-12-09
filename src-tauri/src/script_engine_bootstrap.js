(function(g) {
  function formatArgs(args) {
    return Array.prototype.slice.call(args).map(function(arg) {
      if (typeof arg === 'string') return arg;
      if (arg === undefined) return 'undefined';
      if (arg === null) return 'null';
      if (arg instanceof Error) return arg.message + (arg.stack ? '\n' + arg.stack : '');
      try { return JSON.stringify(arg); } catch (_) { return String(arg); }
    }).join(' ');
  }

  g.console = {
    log: function() { __host_log('info', formatArgs(arguments)); },
    info: function() { __host_log('info', formatArgs(arguments)); },
    warn: function() { __host_log('warn', formatArgs(arguments)); },
    error: function() { __host_log('error', formatArgs(arguments)); },
  };

  g.btoa = function(s) { return __host_b64_encode(String(s)); };
  g.atob = function(s) { return __host_b64_decode(String(s)); };

  function SimpleURLSearchParams(init) {
    this._pairs = [];
    if (typeof init === 'string') {
      var raw = init.charAt(0) === '?' ? init.slice(1) : init;
      if (raw) {
        var parts = raw.split('&');
        for (var i = 0; i < parts.length; i++) {
          if (!parts[i]) continue;
          var eq = parts[i].indexOf('=');
          if (eq === -1) {
            this._pairs.push([decodeURIComponent(parts[i].replace(/\+/g, ' ')), '']);
          } else {
            this._pairs.push([
              decodeURIComponent(parts[i].slice(0, eq).replace(/\+/g, ' ')),
              decodeURIComponent(parts[i].slice(eq + 1).replace(/\+/g, ' ')),
            ]);
          }
        }
      }
    } else if (init && typeof init === 'object') {
      var keys = Object.keys(init);
      for (var k = 0; k < keys.length; k++) {
        this._pairs.push([keys[k], String(init[keys[k]])]);
      }
    }
  }
  SimpleURLSearchParams.prototype.set = function(k, v) {
    k = String(k); v = String(v);
    var replaced = false;
    var next = [];
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === k) {
        if (!replaced) { next.push([k, v]); replaced = true; }
      } else {
        next.push(this._pairs[i]);
      }
    }
    if (!replaced) next.push([k, v]);
    this._pairs = next;
  };
  SimpleURLSearchParams.prototype.append = function(k, v) {
    this._pairs.push([String(k), String(v)]);
  };
  SimpleURLSearchParams.prototype.get = function(k) {
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === k) return this._pairs[i][1];
    }
    return null;
  };
  SimpleURLSearchParams.prototype.has = function(k) {
    return this.get(k) !== null;
  };
  SimpleURLSearchParams.prototype.delete = function(k) {
    this._pairs = this._pairs.filter(function(p) { return p[0] !== k; });
  };
  SimpleURLSearchParams.prototype.toString = function() {
    return this._pairs.map(function(p) {
      return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]);
    }).join('&');
  };
  g.URLSearchParams = SimpleURLSearchParams;

  if (typeof g.URL === 'undefined') {
    g.URL = function URL(input, base) {
      var parsed = JSON.parse(__host_parse_url(String(input), base != null ? String(base) : ''));
      if (parsed.error) throw new TypeError(parsed.error);
      this.protocol = parsed.protocol;
      this.hostname = parsed.hostname;
      this.host = parsed.host;
      this.port = parsed.port;
      this.origin = parsed.origin;
      this.pathname = parsed.pathname;
      this.hash = parsed.hash;
      this.searchParams = new SimpleURLSearchParams(parsed.search || '');
    };
    Object.defineProperty(g.URL.prototype, 'search', {
      get: function() {
        var s = this.searchParams.toString();
        return s ? '?' + s : '';
      }
    });
    Object.defineProperty(g.URL.prototype, 'href', {
      get: function() {
        return this.origin + this.pathname + this.search + this.hash;
      }
    });
    g.URL.prototype.toString = function() { return this.href; };
  }

  function htmlOp(payload) {
    var res = JSON.parse(__host_html(JSON.stringify(payload)));
    if (res.error) throw new Error(res.error);
    return res;
  }

  function loadCheerio(htmlText) {
    var init = htmlOp({ op: 'load', html: String(htmlText || '') });
    var docId = init.docId;
    var rootIdx = init.root;

    function makeNodeRef(idx) {
      return { __cheerioNode: true, docId: docId, idx: idx };
    }

    function CheerioSelection(indices) {
      this._nodes = Array.isArray(indices) ? indices.slice() : [];
      this.length = this._nodes.length;
      for (var i = 0; i < this._nodes.length; i++) {
        this[i] = makeNodeRef(this._nodes[i]);
      }
    }

    CheerioSelection.prototype.find = function(selector) {
      if (this._nodes.length === 0) return new CheerioSelection([]);
      var r = htmlOp({ op: 'select', docId: docId, nodes: this._nodes, selector: String(selector || '') });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.children = function(selector) {
      var r = htmlOp({ op: 'children', docId: docId, nodes: this._nodes, selector: selector ? String(selector) : '' });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.parent = function() {
      var r = htmlOp({ op: 'parent', docId: docId, nodes: this._nodes });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.closest = function(selector) {
      var r = htmlOp({ op: 'closest', docId: docId, nodes: this._nodes, selector: String(selector || '') });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.next = function(selector) {
      var r = htmlOp({ op: 'next', docId: docId, nodes: this._nodes, selector: selector ? String(selector) : '' });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.prev = function(selector) {
      var r = htmlOp({ op: 'prev', docId: docId, nodes: this._nodes, selector: selector ? String(selector) : '' });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.siblings = function(selector) {
      var r = htmlOp({ op: 'siblings', docId: docId, nodes: this._nodes, selector: selector ? String(selector) : '' });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.filter = function(selectorOrFn) {
      if (typeof selectorOrFn === 'function') {
        var kept = [];
        for (var i = 0; i < this._nodes.length; i++) {
          var ref = makeNodeRef(this._nodes[i]);
          if (selectorOrFn.call(ref, i, ref)) kept.push(this._nodes[i]);
        }
        return new CheerioSelection(kept);
      }
      var r = htmlOp({ op: 'filter', docId: docId, nodes: this._nodes, selector: String(selectorOrFn || '') });
      return new CheerioSelection(r.nodes || []);
    };
    CheerioSelection.prototype.is = function(selector) {
      if (this._nodes.length === 0) return false;
      var r = htmlOp({ op: 'is', docId: docId, nodes: this._nodes, selector: String(selector || '') });
      return Boolean(r.value);
    };
    CheerioSelection.prototype.text = function() {
      if (this._nodes.length === 0) return '';
      return htmlOp({ op: 'text', docId: docId, nodes: this._nodes }).value || '';
    };
    CheerioSelection.prototype.html = function() {
      if (this._nodes.length === 0) return null;
      return htmlOp({ op: 'html', docId: docId, nodes: this._nodes }).value;
    };
    CheerioSelection.prototype.attr = function(name) {
      if (this._nodes.length === 0) return undefined;
      var r = htmlOp({ op: 'attr', docId: docId, nodes: this._nodes, name: name != null ? String(name) : '' });
      return r.value === null ? undefined : r.value;
    };
    CheerioSelection.prototype.prop = function(name) {
      if (name === 'tagName' || name === 'nodeName') {
        var t = htmlOp({ op: 'tagName', docId: docId, nodes: this._nodes }).value;
        return t ? String(t).toUpperCase() : undefined;
      }
      if (name === 'outerHTML') {
        return htmlOp({ op: 'outerHtml', docId: docId, nodes: this._nodes }).value;
      }
      if (name === 'innerHTML') return this.html();
      return this.attr(name);
    };
    CheerioSelection.prototype.data = function(name) {
      return this.attr('data-' + String(name || ''));
    };
    CheerioSelection.prototype.val = function() {
      return this.attr('value');
    };
    CheerioSelection.prototype.hasClass = function(name) {
      return Boolean(htmlOp({ op: 'hasClass', docId: docId, nodes: this._nodes, name: String(name || '') }).value);
    };
    CheerioSelection.prototype.first = function() {
      return new CheerioSelection(this._nodes.length ? [this._nodes[0]] : []);
    };
    CheerioSelection.prototype.last = function() {
      return new CheerioSelection(this._nodes.length ? [this._nodes[this._nodes.length - 1]] : []);
    };
    CheerioSelection.prototype.eq = function(i) {
      var idx = i < 0 ? this._nodes.length + i : i;
      return new CheerioSelection(idx >= 0 && idx < this._nodes.length ? [this._nodes[idx]] : []);
    };
    CheerioSelection.prototype.slice = function(start, end) {
      return new CheerioSelection(this._nodes.slice(start, end));
    };
    CheerioSelection.prototype.get = function(i) {
      if (i === undefined) {
        return this._nodes.map(makeNodeRef);
      }
      var idx = i < 0 ? this._nodes.length + i : i;
      return idx >= 0 && idx < this._nodes.length ? makeNodeRef(this._nodes[idx]) : undefined;
    };
    CheerioSelection.prototype.toArray = function() {
      return this.get();
    };
    CheerioSelection.prototype.each = function(fn) {
      for (var i = 0; i < this._nodes.length; i++) {
        var ref = makeNodeRef(this._nodes[i]);
        if (fn.call(ref, i, ref) === false) break;
      }
      return this;
    };
    CheerioSelection.prototype.map = function(fn) {
      var out = [];
      for (var i = 0; i < this._nodes.length; i++) {
        var ref = makeNodeRef(this._nodes[i]);
        var val = fn.call(ref, i, ref);
        if (val !== null && val !== undefined) {
          if (Array.isArray(val)) {
            for (var j = 0; j < val.length; j++) out.push(val[j]);
          } else {
            out.push(val);
          }
        }
      }
      return {
        length: out.length,
        get: function(k) { return k === undefined ? out : out[k]; },
        toArray: function() { return out; }
      };
    };

    function $(selector, context) {
      if (selector == null) return new CheerioSelection([]);
      if (selector instanceof CheerioSelection) return selector;
      if (typeof selector === 'object' && selector.__cheerioNode) {
        return new CheerioSelection([selector.idx]);
      }
      if (Array.isArray(selector)) {
        var ids = selector.filter(function(x) { return x && x.__cheerioNode; }).map(function(x) { return x.idx; });
        return new CheerioSelection(ids);
      }
      var scope = [];
      if (context instanceof CheerioSelection) {
        scope = context._nodes;
      } else if (context && typeof context === 'object' && context.__cheerioNode) {
        scope = [context.idx];
      } else if (typeof context === 'string') {
        scope = $(context)._nodes;
      }
      var r = htmlOp({ op: 'select', docId: docId, nodes: scope, selector: String(selector) });
      return new CheerioSelection(r.nodes || []);
    }
    $.html = function(el) {
      if (el instanceof CheerioSelection) {
        return htmlOp({ op: 'outerHtml', docId: docId, nodes: el._nodes }).value || '';
      }
      if (el && el.__cheerioNode) {
        return htmlOp({ op: 'outerHtml', docId: docId, nodes: [el.idx] }).value || '';
      }
      return htmlOp({ op: 'html', docId: docId, nodes: [] }).value || '';
    };
    $.text = function(el) {
      if (el instanceof CheerioSelection) return el.text();
      return htmlOp({ op: 'text', docId: docId, nodes: [] }).value || '';
    };
    $.root = function() {
      return new CheerioSelection([rootIdx]);
    };
    return $;
  }

  g.__buildScriptCtx = function(configObj, runtimeObj) {
    var cfg = configObj && typeof configObj === 'object' ? configObj : {};

    async function doFetch(input, extraInit) {
      var opts;
      if (typeof input === 'string') {
        opts = Object.assign({ url: input }, extraInit || {});
      } else if (input && typeof input === 'object') {
        opts = Object.assign({}, input);
      } else {
        throw new Error('ctx.fetch 参数无效');
      }
      var rawRes = __host_fetch(JSON.stringify(opts));
      var res = JSON.parse(rawRes);
      if (res.error) throw new Error(res.error);
      var bodyText = res.bodyText || '';
      var bodyB64 = res.bodyBase64 || '';
      return {
        status: res.status,
        ok: Boolean(res.ok),
        url: res.url || opts.url,
        headers: res.headers || {},
        text: async function() { return bodyText; },
        json: async function() { return JSON.parse(bodyText); },
        arrayBuffer: async function() {
          var bytes = __host_b64_to_bytes(bodyB64);
          return new Uint8Array(bytes).buffer;
        },
      };
    }

    return Object.freeze({
      fetch: doFetch,
      request: Object.freeze({
        get: function(url, options) {
          return doFetch(Object.assign({}, options || {}, { url: url, method: 'GET' }));
        },
        post: function(url, options) {
          return doFetch(Object.assign({}, options || {}, { url: url, method: 'POST' }));
        },
        getHtml: async function(url, options) {
          var resp = await doFetch(Object.assign({}, options || {}, { url: url, method: 'GET' }));
          var html = await resp.text();
          return loadCheerio(html);
        },
        getJson: async function(url, options) {
          var resp = await doFetch(Object.assign({}, options || {}, { url: url, method: 'GET' }));
          return resp.json();
        },
      }),
      html: Object.freeze({
        load: loadCheerio,
      }),
      json: Object.freeze({
        parse: function(text, fallback) {
          try { return JSON.parse(text); } catch (_) { return fallback; }
        },
        stringify: function(value) { return JSON.stringify(value); },
      }),
      cache: Object.freeze({
        get: async function(key) {
          var r = JSON.parse(__host_cache_get(String(key)));
          return r.found ? r.value : null;
        },
        set: async function(key, value, ttlSec) {
          __host_cache_set(String(key), String(value), typeof ttlSec === 'number' ? ttlSec : 300);
        },
        del: async function(key) {
          __host_cache_del(String(key));
        },
      }),
      log: Object.freeze({
        info: function() { __host_log('info', formatArgs(arguments)); },
        warn: function() { __host_log('warn', formatArgs(arguments)); },
        error: function() { __host_log('error', formatArgs(arguments)); },
      }),
      utils: Object.freeze({
        buildUrl: function(base, query) {
          var r = JSON.parse(__host_build_url(String(base), JSON.stringify(query || {})));
          if (r.error) throw new Error(r.error);
          return r.url;
        },
        joinUrl: function(base, path) {
          var r = JSON.parse(__host_join_url(String(base), String(path)));
          if (r.error) throw new Error(r.error);
          return r.url;
        },
        randomUA: function() { return __host_random_ua(); },
        sleep: async function(ms) {
          var err = __host_sleep(Number(ms) || 0);
          if (err) throw new Error(err);
        },
        base64Encode: function(value) { return __host_b64_encode(String(value)); },
        base64Decode: function(value) { return __host_b64_decode(String(value)); },
        now: function() { return Date.now(); },
      }),
      config: Object.freeze({
        get: function(key) { return Object.prototype.hasOwnProperty.call(cfg, key) ? cfg[key] : undefined; },
        require: function(key) {
          var val = Object.prototype.hasOwnProperty.call(cfg, key) ? cfg[key] : undefined;
          if (val === undefined || val === null || val === '') {
            throw new Error('缺少脚本配置: ' + key);
          }
          return val;
        },
        all: function() { return Object.assign({}, cfg); },
      }),
      runtime: Object.freeze(runtimeObj || {}),
    });
  };
})(globalThis);
