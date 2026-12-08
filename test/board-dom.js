/**
 * Just enough of a browser for Next's board to be drawn under node:test, with every build of a
 * line and every request to the server counted: elements, attributes, children, listeners,
 * scrolling boxes, observers and frames that run when the test says so. `../suite/` is mapped to
 * the kit (server/suite/web), as the server serves it.
 *
 *   const page = await installBoardDom();
 *   const { renderBoard } = await import('../public/js/board.js');
 */
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_SUITE = pathToFileURL(path.join(ROOT, 'public', 'suite')).href;
const KIT = pathToFileURL(path.join(ROOT, 'server', 'suite', 'web')).href;

let hooked = false;
function mapSuite() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (/^\.\.?\//.test(specifier) && context.parentURL) {
        const url = new URL(specifier, context.parentURL).href;
        if (url.startsWith(`${PUBLIC_SUITE}/`)) return next(KIT + url.slice(PUBLIC_SUITE.length), context);
      }
      return next(specifier, context);
    },
  });
}

/* ---------------------------------- nodes --------------------------------- */

function matchesOne(node, simple) {
  const pieces = simple.match(/\[[^\]]+\]|\.[\w-]+|#[\w-]+|^[\w-]+/g) || [];
  if (pieces.join('') !== simple) throw new Error(`board-dom doesn't know the selector ${simple}`);
  return pieces.every((piece) => {
    // The kit's own one-per-page boxes (its notices' #kit-toasts).
    if (piece.startsWith('#')) return node.getAttribute('id') === piece.slice(1);
    const attr = /^\[([\w-]+)(?:\^?="([^"]*)")?\]$/.exec(piece);
    if (attr) {
      if (!node.hasAttribute(attr[1])) return false;
      if (attr[2] === undefined) return true;
      const value = node.getAttribute(attr[1]);
      return piece.includes('^=') ? value.startsWith(attr[2]) : value === attr[2];
    }
    if (piece.startsWith('.')) return node.classList.contains(piece.slice(1));
    return node.tagName === piece.toUpperCase();
  });
}
const matches = (node, selector) => selector.split(',').some((part) => {
  const simple = part.trim().replace(/^:scope\s*>\s*/, '');
  return matchesOne(node, simple);
});

class Text {
  constructor(text) { this.nodeType = 3; this.data = String(text); this.parentNode = null; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
  get isConnected() { return Boolean(this.parentNode?.isConnected); }
  remove() { this.parentNode?.removeChild(this); }
}

class ClassList {
  constructor(node) { this.node = node; }
  get list() { return (this.node.getAttribute('class') || '').split(/\s+/).filter(Boolean); }
  contains(name) { return this.list.includes(name); }
  add(...names) { this.node.setAttribute('class', [...new Set([...this.list, ...names])].join(' ')); }
  remove(...names) { this.node.setAttribute('class', this.list.filter((n) => !names.includes(n)).join(' ')); }
  toggle(name, force) {
    const on = force ?? !this.contains(name);
    if (on) this.add(name); else this.remove(name);
    return on;
  }
}

class Style {
  constructor() { this.props = {}; }
  setProperty(key, value) { this.props[key] = String(value); }
  getPropertyValue(key) { return this.props[key] ?? ''; }
}

export class Element {
  constructor(tag, ns = null, page) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = ns;
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = {};
    this.style = new Style();
    this.classList = new ClassList(this);
    // Not enumerable: a failed assertion that prints an element doesn't print the whole page.
    Object.defineProperty(this, 'page', { value: page });
    this.scrollTop = 0;
    this.hidden = false;
    this._scrollLeft = 0;
    page.counts.elements++;
    if (this.tagName === 'SVG') page.counts.svgs++;
    if (this.tagName === 'ARTICLE') page.counts.articles++;
  }

  /** Short in a failed assertion: the whole page, inspected, would fill the memory. */
  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `<${this.tagName.toLowerCase()}${this.getAttribute('class') ? ` class="${this.getAttribute('class')}"` : ''}>`;
  }

  get isConnected() {
    if (this === this.page.document.documentElement) return true;
    return Boolean(this.parentNode?.isConnected);
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get firstElementChild() { return this.children[0] || null; }
  get nextSibling() {
    const siblings = this.parentNode?.childNodes;
    return siblings ? siblings[siblings.indexOf(this) + 1] || null : null;
  }
  get nextElementSibling() {
    const siblings = this.parentNode?.children;
    return siblings ? siblings[siblings.indexOf(this) + 1] || null : null;
  }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  get dataset() {
    const node = this;
    return new Proxy({}, {
      get: (_, key) => node.getAttribute(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) ?? undefined,
      set: (_, key, value) => { node.setAttribute(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value); return true; },
    });
  }

  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  hasAttribute(name) { return this.attrs.has(name); }
  removeAttribute(name) { this.attrs.delete(name); }
  toggleAttribute(name, force) {
    const on = force ?? !this.hasAttribute(name);
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
    return on;
  }
  get id() { return this.getAttribute('id') || ''; }
  set id(value) { this.setAttribute('id', value); }

  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(value) {
    this.replaceChildren();
    if (value !== '' && value != null) this.appendChild(new Text(value));
  }

  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, ref) {
    if (typeof child === 'string') child = new Text(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const at = ref ? this.childNodes.indexOf(ref) : -1;
    if (at < 0) this.childNodes.push(child);
    else this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    // A box taken out of the page and put back starts at its start, as in a browser.
    if (child.nodeType === 1) child.forgetScroll();
    return child;
  }
  forgetScroll() {
    this._scrollLeft = 0;
    for (const c of this.children) c.forgetScroll();
  }
  removeChild(child) {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    child.parentNode = null;
    return child;
  }
  append(...children) { for (const c of children) this.appendChild(typeof c === 'string' ? new Text(c) : c); }
  prepend(...children) { const first = this.firstChild; for (const c of children) this.insertBefore(typeof c === 'string' ? new Text(c) : c, first); }
  replaceChildren(...children) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.append(...children);
  }
  replaceWith(node) { const parent = this.parentNode; if (parent) { parent.insertBefore(node, this); parent.removeChild(this); } }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) { for (let at = node; at; at = at.parentNode) if (at === this) return true; return false; }

  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(selector) {
    if (/^:scope\s*>/.test(selector)) return this.children.filter((n) => matches(n, selector));
    return this.all().filter((n) => matches(n, selector));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { for (let at = this; at?.nodeType === 1; at = at.parentNode) if (matches(at, selector)) return at; return null; }
  matches(selector) { return matches(this, selector); }

  addEventListener(type, fn, options) {
    const signal = typeof options === 'object' ? options?.signal : null;
    if (signal?.aborted) return;
    (this.listeners[type] ||= []).push(fn);
    this.page.counts.listeners++;
    signal?.addEventListener('abort', () => this.removeEventListener(type, fn));
  }
  removeEventListener(type, fn) {
    const list = this.listeners[type];
    if (list?.includes(fn)) list.splice(list.indexOf(fn), 1);
  }
  dispatch(type, event = {}) {
    for (const fn of [...(this.listeners[type] || [])]) fn({ type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...event });
  }

  // Geometry: a line is as wide as its drawing and a card; the page shows `viewport` of it.
  get scrollWidth() {
    if (this.classList.contains('graph')) {
      const drawing = this.querySelector('svg');
      return Number(drawing?.getAttribute('width') || 0) + this.page.cardWidth;
    }
    return this.clientWidth;
  }
  get clientWidth() { return this.page.viewport; }
  get offsetWidth() { return this.classList.contains('graph__cards') ? this.page.cardWidth : this.page.viewport; }
  get offsetHeight() { return 40; }
  get scrollLeft() { return this._scrollLeft; }
  set scrollLeft(value) {
    const max = Math.max(0, this.scrollWidth - this.clientWidth);
    const next = Math.max(0, Math.min(max, Number(value) || 0));
    const moved = next !== this._scrollLeft;
    this._scrollLeft = next;
    if (moved) this.dispatch('scroll');
  }
  scrollTo({ left }) { this.scrollLeft = left; }
  getBoundingClientRect() { return { left: 0, top: 0, right: this.page.viewport, bottom: 40, width: this.page.viewport, height: 40 }; }
  setPointerCapture() {}
  focus() {}
  // A <dialog>, the kit's cards and forms: shown it is open, and closing it says so.
  get open() { return this.hasAttribute('open'); }
  showModal() { this.setAttribute('open', ''); }
  close() {
    if (!this.open) return;
    this.removeAttribute('open');
    this.dispatch('close');
  }
  getContext() { return { font: '', measureText: (text) => ({ width: String(text).length * 6 }) }; }
}

/* ---------------------------------- page ---------------------------------- */

class FakeResizeObserver {
  constructor(fn, page) { this.fn = fn; this.page = page; this.targets = new Set(); page.observers.add(this); }
  observe(target) { this.targets.add(target); }
  unobserve(target) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); this.page.observers.delete(this); }
}

/**
 * Installs the page on globalThis and answers it, with `counts` (elements, <svg>s, <article>s and
 * listeners made, GETs asked and bytes they brought) and `frame()`, which runs the frames asked for.
 */
export function installBoardDom({ viewport = 360, cardWidth = 220 } = {}) {
  mapSuite();
  const page = {
    viewport, cardWidth,
    counts: { elements: 0, svgs: 0, articles: 0, listeners: 0, gets: 0, bytes: 0, serverMs: 0 },
    observers: new Set(),
    frames: [],
    routes: new Map(),
    reset() { for (const key of Object.keys(page.counts)) page.counts[key] = 0; },
    /** Runs the frames asked for so far (and those they ask for), as the browser would before painting. */
    frame() {
      for (let i = 0; i < 10 && page.frames.length; i++) {
        const run = page.frames.splice(0);
        for (const fn of run) fn(0);
      }
    },
  };
  const make = (tag, ns) => new Element(tag, ns, page);
  const documentElement = make('html');
  const body = make('body');
  documentElement.append(body);
  const target = () => ({ listeners: {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } });
  const document = Object.assign(target(), {
    documentElement, body,
    createElement: (tag) => make(tag),
    createElementNS: (ns, tag) => make(tag, ns),
    createTextNode: (text) => new Text(text),
    querySelector: (s) => documentElement.querySelector(s),
    querySelectorAll: (s) => documentElement.querySelectorAll(s),
    visibilityState: 'visible',
    activeElement: null,
  });
  page.document = document;
  const storage = () => {
    const store = new Map();
    return {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    };
  };
  const localStorage = storage();
  const sessionStorage = storage();
  page.sessionStorage = sessionStorage;
  const window = Object.assign(target(), {
    innerWidth: viewport, innerHeight: 800, document, localStorage, sessionStorage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    location: { href: 'https://next.example/', hash: '', pathname: '/', search: '', origin: 'https://next.example' },
    history: { replaceState() {}, pushState() {} },
  });
  page.window = window;
  const globals = {
    window, document, localStorage, sessionStorage,
    location: window.location,
    history: window.history,
    navigator: { language: 'en', languages: ['en'], onLine: true },
    HTMLElement: Element,
    getComputedStyle: () => ({ overflowY: 'visible' }),
    requestAnimationFrame: (fn) => { page.frames.push(fn); return page.frames.length; },
    cancelAnimationFrame: () => {},
    ResizeObserver: class extends FakeResizeObserver { constructor(fn) { super(fn, page); } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    // The server, as the test sets it: a route → JSON body (or a status), every GET counted. A
    // function is asked with the request too: `(route, { method, body, headers })`, the body read.
    fetch: async (url, { method = 'GET', body = undefined, headers = {} } = {}) => {
      const route = String(url).replace(/^https?:\/\/[^/]+/, '');
      if (method === 'GET') page.counts.gets++;
      const started = performance.now();
      const answer = page.routes.get(route) ?? [...page.routes].find(([pattern]) => pattern instanceof RegExp && pattern.test(route))?.[1];
      let sent;
      try { sent = body === undefined ? undefined : JSON.parse(body); } catch { sent = body; }
      // A function may answer later (a promise): the server taking its time.
      const value = await (typeof answer === 'function' ? answer(route, { method, body: sent, headers }) : answer);
      const status = value?.httpStatus ?? (value === undefined ? 404 : 200);
      const text = value?.httpStatus ? JSON.stringify(value.body ?? {}) : JSON.stringify(value ?? { error: 'not_found' });
      if (method === 'GET') page.counts.bytes += text.length;
      // What the fake server took is not the page's.
      page.counts.serverMs += performance.now() - started;
      return { ok: status < 400, status, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) };
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return page;
}
