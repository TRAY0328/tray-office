/*
 * TRAY Office · i18n
 *   UI strings are authored in Korean in the source. `ui/i18n/en.json` maps each Korean
 *   message to English (gettext-style source keys); `ui/i18n/ko.json` keeps the source.
 *   `t(key)` translates a single string; `I18N.localize(root)` translates a rendered
 *   subtree, including text nodes, titles, placeholders and aria labels, and keeps
 *   watching for DOM changes so dialogs, toasts and live updates are translated too.
 *
 *   Language resolution: localStorage(tray-office.lang) → navigator.languages → English.
 *   Switching language is saved and the page reloads so generated documents use it too.
 */
(function (root) {
  'use strict';
  const KEY = 'tray-office.lang';
  const SUPPORTED = ['en', 'ko'];
  const FALLBACK = 'en';
  const DICT_URL = l => '/ui/i18n/' + l + '.json';

  // Subtrees that hold the user's own content (slide canvas, document pages, sheet cells,
  // code, chat log, the embedded TRAY Cut editor) are never translated.
  const SKIP = [
    'script', 'style', 'textarea', 'pre', 'code', 'canvas', 'svg', 'kbd',
    '.preview-stage', '.rail', '.kg-preview', '.kg-pages', '.kg-print', '.tp-print',
    '.cs-grid-host', '.cs-print', '.cut-frame', '.present-layer', '.chat-log',
    '.slide', '.pv-notes', '.tp-help-preview', '.tc-list', '[data-i18n-skip]', '[translate="no"]',
  ].join(',');

  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'aria-placeholder'];

  let lang = null;
  let dict = Object.create(null);
  let patterns = [];
  let loaded = false;
  let written = false;
  const source = new WeakMap();   // node → Korean source text
  const applied = new WeakMap();  // node → text we last wrote

  function normalize(tag) {
    const t = String(tag || '').toLowerCase();
    if (t.startsWith('ko')) return 'ko';
    if (t.startsWith('en')) return 'en';
    return '';
  }

  function detect() {
    try {
      const saved = localStorage.getItem(KEY);
      const n = normalize(saved);
      if (n) return n;
    } catch (e) { /* private mode */ }
    const list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || ''];
    for (const tag of list) {
      const n = normalize(tag);
      if (n) return n;
    }
    return FALLBACK;
  }

  function applyDict(data) {
    dict = Object.create(null);
    patterns = [];
    if (!data) return;
    if (data.strings) for (const k in data.strings) dict[k] = data.strings[k];
    if (Array.isArray(data.patterns)) {
      for (const p of data.patterns) {
        try { patterns.push({ re: new RegExp(p.in, 'u'), out: p.out }); }
        catch (e) { /* ignore a malformed pattern */ }
      }
    }
  }

  const queue = [];
  let booted = false;

  function ready(fn) {
    if (typeof fn !== 'function') return;
    if (booted) { try { fn(); } catch (e) { console.error(e); } return; }
    queue.push(fn);
  }

  function flush() {
    booted = true;
    if (document.documentElement) document.documentElement.lang = lang;
    applyAll();
    startObserver();
    for (const fn of queue.splice(0)) { try { fn(); } catch (e) { console.error(e); } }
  }

  function init() {
    lang = detect();
    if (lang === 'ko' || typeof fetch !== 'function') { loaded = true; return onDom(flush); }
    fetch(DICT_URL(lang), { cache: 'no-cache' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => applyDict(d))
      .catch(() => { /* keep the source */ })
      .then(() => { loaded = true; onDom(flush); });
  }

  function onDom(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  function tr(s) {
    if (lang === 'ko' || !s) return s;
    let hit = dict[s];
    if (hit != null) return hit;
    for (let i = 0; i < patterns.length; i++) {
      const p = patterns[i];
      if (p.re.test(s)) return s.replace(new RegExp(p.re.source), p.out);
    }
    return s;
  }

  const trim = s => s.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$2');
  const lead = s => (s.match(/^\s*/) || [''])[0];
  const tail = s => (s.match(/\s*$/) || [''])[0];

  function skipped(node) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return true;
    if (el.closest && el.closest(SKIP)) return true;
    return false;
  }

  function doText(node) {
    if (!node.nodeValue || !/\S/.test(node.nodeValue)) return;
    if (skipped(node)) return;
    const cur = node.nodeValue;
    if (applied.get(node) === cur) return;      // we wrote this already
    source.set(node, cur);                      // the app wrote new text
    const src = cur, core = trim(src);
    const next = tr(core);
    const value = next === core ? src : lead(src) + next + tail(src);
    applied.set(node, value);
    if (cur !== value) node.nodeValue = value;
  }

  const FIELD = /^(TEXTAREA|INPUT|SELECT)$/;
  function doAttrs(el) {
    if (el.nodeType !== 1) return;
    // textarea/input keep their own content untranslated, but their placeholder and labels are UI.
    if (skipped(el) && !(FIELD.test(el.tagName) && !(el.parentElement && el.parentElement.closest(SKIP)))) return;
    let store = source.get(el);
    if (!store) { store = Object.create(null); source.set(el, store); }
    for (const a of ATTRS) {
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      const cur = el.getAttribute(a);
      if (!cur || !/\S/.test(cur)) continue;
      if (store[a + ':out'] === cur) continue;  // we wrote this already
      store[a] = cur;
      const next = tr(trim(cur));
      if (next !== trim(cur)) { el.setAttribute(a, next); store[a + ':out'] = next; }
      else store[a + ':out'] = cur;
    }
  }

  function localize(node) {
    if (!node) return;
    if (lang === 'ko') return;
    if (node.nodeType === 3) return doText(node);
    if (node.nodeType === 1) doAttrs(node);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (n.nodeType === 1 && n.closest && n.closest(SKIP)) return NodeFilter.FILTER_REJECT;
        return n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let n;
    while ((n = walker.nextNode())) doText(n);
    // attributes of every element in the subtree
    if (node.nodeType === 1) {
      doAttrs(node);
      const all = node.querySelectorAll('*');
      for (const el of all) doAttrs(el);
    }
  }

  function applyAll() {
    if (lang === 'ko') return;
    written = true;
    localize(document.body);

    written = false;
  }

  // ───────── Settings dialog ─────────
  function openSettings() {
    const t = s => (lang === 'ko' ? s : tr(s));
    const overlay = document.createElement('div');
    overlay.className = 'i18n-overlay';
    overlay.setAttribute('data-i18n-skip', '');
    const box = document.createElement('div');
    box.className = 'i18n-box';
    const title = document.createElement('h2');
    title.textContent = t('설정');
    const row = document.createElement('div');
    row.className = 'i18n-row';
    const lab = document.createElement('span');
    lab.textContent = t('언어');
    row.append(lab);
    const pick = document.createElement('div');
    pick.className = 'i18n-pick';
    [['en', 'English'], ['ko', '한국어']].forEach(([code, name]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'i18n-opt' + (code === lang ? ' on' : '');
      b.textContent = name;
      b.addEventListener('click', () => {
        if (code === lang) return close();
        try { localStorage.setItem(KEY, code); } catch (e) {}
        location.reload();
      });
      pick.append(b);
    });
    row.append(pick);
    const note = document.createElement('p');
    note.className = 'i18n-note';
    note.textContent = t('앱 전체 언어입니다. 이 기기에 저장됩니다.');
    const foot = document.createElement('div');
    foot.className = 'i18n-foot';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'i18n-opt on';
    done.textContent = t('닫기');
    done.addEventListener('click', close);
    foot.append(done);
    box.append(title, row, note, foot);
    overlay.append(box);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', esc, true);
    function esc(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    function close() { document.removeEventListener('keydown', esc, true); overlay.remove(); }
    document.body.append(overlay);
    return overlay;
  }

  // Promise-returning text prompt, translated, with the same look as settings.
  function promptText(opts) {
    opts = opts || {};
    const t = s => (lang === 'ko' ? s : tr(s));
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'i18n-overlay';
      overlay.setAttribute('data-i18n-skip', '');
      const box = document.createElement('div');
      box.className = 'i18n-box';
      const title = document.createElement('h2');
      title.textContent = t(opts.title || '');
      const input = document.createElement('input');
      input.className = 'i18n-input';
      input.value = opts.value || '';
      input.placeholder = t(opts.placeholder || '');
      input.spellcheck = false;
      const foot = document.createElement('div');
      foot.className = 'i18n-foot';
      const cancel = document.createElement('button');
      cancel.type = 'button'; cancel.className = 'i18n-opt'; cancel.textContent = t('취소');
      const ok = document.createElement('button');
      ok.type = 'button'; ok.className = 'i18n-opt on'; ok.textContent = t('확인');
      foot.append(cancel, ok);
      box.append(title, input, foot);
      overlay.append(box);
      document.body.append(overlay);
      setTimeout(() => { input.focus(); input.select(); }, 30);
      const done = v => { document.removeEventListener('keydown', key, true); overlay.remove(); resolve(v); };
      const key = e => {
        if (e.key === 'Escape') { e.preventDefault(); done(null); }
        else if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim() || null); }
      };
      document.addEventListener('keydown', key, true);
      cancel.addEventListener('click', () => done(null));
      ok.addEventListener('click', () => done(input.value.trim() || null));
      overlay.addEventListener('click', e => { if (e.target === overlay) done(null); });
    });
  }

  function settingsButton(cls) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'i18n-gear ' + (cls || '');
    b.textContent = '⚙';
    b.setAttribute('aria-label', lang === 'ko' ? '설정' : 'Settings');
    b.setAttribute('title', lang === 'ko' ? '설정 (언어)' : 'Settings (language)');
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openSettings(); });
    return b;
  }

  // ───────── Boot ─────────
  const I18N = {
    get lang() { return lang; },
    get loaded() { return loaded; },
    t: tr,
    tr,
    localize,
    applyAll,
    openSettings,
    settingsButton,
    prompt: promptText,
    date(v) {
      const d = v instanceof Date ? v : new Date(v);
      try { return d.toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US'); } catch (e) { return String(d); }
    },
    time(d) {
      try { return (d || new Date()).toLocaleTimeString(lang === 'ko' ? 'ko-KR' : 'en-US', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
    },
    detect,
    skipSelector: SKIP,
    setLang(l) {
      const n = normalize(l) || FALLBACK;
      try { localStorage.setItem(KEY, n); } catch (e) {}
      location.reload();
    },
    ready,
    deep() {
      const out = new Map();
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        const s = n.nodeValue.trim();
        if (!/[가-힣]/.test(s) || (n.parentElement && n.parentElement.closest(SKIP))) continue;
        let el = n.parentElement, chain = [];
        for (let i = 0; i < 3 && el; i++) { chain.push(el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '')); el = el.parentElement; }
        out.set(s, chain.join(' < '));
      }
      return [...out.entries()].map(([s, p]) => ({ s, p }));
    },
    scan(rootEl) {
      // Returns Korean strings still visible outside user content (used by tests).
      const out = new Set();
      const el = rootEl || document.body;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode(n) {
          if (n.nodeType === 1 && n.closest && n.closest(SKIP)) return NodeFilter.FILTER_REJECT;
          return n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      let n;
      while ((n = walker.nextNode())) if (/[가-힣]/.test(n.nodeValue)) out.add(n.nodeValue.trim());
      if (el.nodeType === 1) {
        const list = [el, ...el.querySelectorAll('*')];
        for (const e of list) {
          const field = /^(TEXTAREA|INPUT|SELECT)$/.test(e.tagName) && !(e.parentElement && e.parentElement.closest(SKIP));
          if (e.closest && e.closest(SKIP) && !field) continue;
          for (const a of ATTRS) {
            const v = e.getAttribute && e.getAttribute(a);
            if (v && /[가-힣]/.test(v)) out.add('@' + a + ' ' + v);
          }
          if (e.tagName === 'OPTION' && /[가-힣]/.test(e.textContent)) out.add(e.textContent.trim());
        }
      }
      return [...out];
    },
  };

  function startObserver() {
    const obs = new MutationObserver(muts => {
      if (written || lang === 'ko') return;
      for (const m of muts) {
        if (m.type === 'characterData') { if (!skipped(m.target)) doText(m.target); }
        else if (m.type === 'attributes') { doAttrs(m.target); }
        else for (const n of m.addedNodes) { if (n.isConnected) localize(n); }
      }
    });
    obs.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ATTRS,
    });
    I18N.observer = obs;
  }

  root.TRAY_I18N = I18N;
  root.t = s => I18N.t(s);
  init();
})(typeof window !== 'undefined' ? window : this);
