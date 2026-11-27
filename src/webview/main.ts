import { Graphviz } from '@hpcc-js/wasm-graphviz';
import type { FromWebview, GraphData, GraphNode, ToWebview } from '../protocol';

declare function acquireVsCodeApi(): { postMessage(m: FromWebview): void; getState(): any; setState(s: any): void };
const vscode = acquireVsCodeApi();
const send = (m: FromWebview) => vscode.postMessage(m);

type Dir = 'up' | 'down' | 'both';

/** Target settings offered as filters, with their labels. */
const FILTER_FIELDS = {
  format: 'Format',
  storage: 'Storage',
  retrieval: 'Retrieval',
  deployment: 'Deployment',
  cue_mode: 'Cue',
  error: 'Error',
  iteration: 'Iteration',
  memory: 'Memory',
  repository: 'Repository',
} as const;
type FilterField = keyof typeof FILTER_FIELDS;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $('canvas');
const graphEl = $('graph');
const statusEl = $('status');
const infoEl = $('info');
const searchEl = $<HTMLInputElement>('search');
const depthEl = $<HTMLInputElement>('depth');
const showFunEl = $<HTMLInputElement>('show-fun');
const newChip = $('new-chip');
const tooltip = document.createElement('div');
tooltip.id = 'tooltip';
tooltip.hidden = true;
document.body.appendChild(tooltip);

// ------------------------------------------------------------------ state

const saved = vscode.getState() ?? {};
const state = {
  graph: undefined as GraphData | undefined,
  newNames: new Set<string>(),
  /** Targets the actions apply to (when not searching) */
  selected: new Set<string>(),
  /** Last clicked node: anchor for definition, workspace and keeping the view stable */
  primary: undefined as string | undefined,
  /** Highlight the dependency chains of the selection (false: highlight the selection only) */
  expand: true,
  search: '',
  /** Active setting filters: field → value */
  filters: new Map<FilterField, string>(),
  dir: (saved.dir ?? 'both') as Dir,
  depth: (saved.depth ?? 0) as number,
  showGlobals: showFunEl.checked,
  scale: 1,
  tx: 20,
  ty: 20,
  fitted: false,
};
depthEl.value = String(state.depth);

let gv: Graphviz | undefined;
/** Visible nodes of the current layout, by name */
let nodeEls = new Map<string, SVGGElement>();
let edgeEls: { from: string; to: string; el: SVGGElement }[] = [];
let byName = new Map<string, GraphNode>();
let ups = new Map<string, string[]>();
let downs = new Map<string, string[]>();
let lastDot = '';

function persist() {
  vscode.setState({ dir: state.dir, depth: state.depth });
}

// ------------------------------------------------------------------ layout

const isGlobal = (n: GraphNode) => n.type === 'function' || n.type === 'object';
const q = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

function buildDot(g: GraphData): string {
  const vis = g.nodes.filter((n) => state.showGlobals || !isGlobal(n));
  const visSet = new Set(vis.map((n) => n.name));
  const lines = [
    'digraph targets {',
    '  rankdir=LR; bgcolor="transparent"; nodesep=0.18; ranksep=0.45;',
    '  node [shape=box, style="rounded,filled", fontname="Helvetica", fontsize=11, height=0.28, margin="0.10,0.04", fillcolor="white", color="black"];',
    '  edge [arrowsize=0.55, color="black"];',
  ];
  vis.forEach((n, i) => {
    const cls = ['n', `st-${n.status}`, `ty-${n.type}`];
    if (n.workspace) cls.push('ws');
    const attrs: string[] = [`id="n${i}"`, `class="${cls.join(' ')}"`];
    let label = n.name;
    if (n.type === 'pattern') {
      attrs.push('peripheries=2');
      if (n.branches) label += `  [${n.branches}]`;
    } else if (n.type === 'function') {
      attrs.push('shape=hexagon', 'style=filled');
    } else if (n.type === 'object') {
      attrs.push('shape=note', 'style=filled');
    }
    attrs.push(`label=${q(label)}`, 'tooltip=" "');
    lines.push(`  ${q(n.name)} [${attrs.join(', ')}];`);
  });
  g.edges.forEach((e, i) => {
    if (visSet.has(e.from) && visSet.has(e.to)) lines.push(`  ${q(e.from)} -> ${q(e.to)} [id="e${i}", class="e", tooltip=" "];`);
  });
  lines.push('}');
  return lines.join('\n');
}

async function render(g: GraphData) {
  gv ??= await Graphviz.load();
  const dot = buildDot(g);
  byName = new Map(g.nodes.map((n) => [n.name, n]));
  // Adjacency over the visible graph
  const vis = new Set(g.nodes.filter((n) => state.showGlobals || !isGlobal(n)).map((n) => n.name));
  ups = new Map();
  downs = new Map();
  for (const e of g.edges) {
    if (!vis.has(e.from) || !vis.has(e.to)) continue;
    (ups.get(e.to) ?? ups.set(e.to, []).get(e.to)!).push(e.from);
    (downs.get(e.from) ?? downs.set(e.from, []).get(e.from)!).push(e.to);
  }
  for (const s of [...state.selected]) if (!vis.has(s)) state.selected.delete(s);
  if (state.primary && !vis.has(state.primary)) state.primary = undefined;

  if (dot !== lastDot) {
    // Keep the primary node at the same place on screen across re-layouts
    const anchor = state.primary ? nodeEls.get(state.primary)?.getBoundingClientRect() : undefined;
    const svg = gv.layout(dot, 'svg', 'dot');
    graphEl.innerHTML = svg;
    lastDot = dot;
    const svgEl = graphEl.querySelector('svg')!;
    // Use px instead of pt so that 1 svg unit = 1 css px at scale 1
    const vb = svgEl.viewBox.baseVal;
    svgEl.setAttribute('width', String(vb.width));
    svgEl.setAttribute('height', String(vb.height));
    svgEl.querySelectorAll('title').forEach((t) => t.remove());
    // Graphviz wraps elements with a tooltip in <a>; drop their xlink titles
    svgEl.querySelectorAll('a').forEach((a) => a.removeAttribute('xlink:title'));
    nodeEls = new Map();
    edgeEls = [];
    const visNodes = g.nodes.filter((n) => vis.has(n.name));
    visNodes.forEach((n, i) => {
      const el = svgEl.querySelector<SVGGElement>(`#n${i}`);
      if (el) {
        el.dataset.name = n.name;
        nodeEls.set(n.name, el);
      }
    });
    g.edges.forEach((e, i) => {
      const el = svgEl.querySelector<SVGGElement>(`#e${i}`);
      if (el) edgeEls.push({ from: e.from, to: e.to, el });
    });
    if (!state.fitted) {
      fit();
      state.fitted = true;
    } else if (anchor && state.primary) {
      applyTransform();
      const now = nodeEls.get(state.primary)?.getBoundingClientRect();
      if (now) {
        state.tx += anchor.left - now.left;
        state.ty += anchor.top - now.top;
      }
    }
    applyTransform();
  } else {
    // Same layout: only update the classes that carry data
    g.nodes.forEach((n) => {
      const el = nodeEls.get(n.name);
      if (!el) return;
      el.setAttribute('class', el.getAttribute('class')!.replace(/\bst-\S+/, `st-${n.status}`));
      el.classList.toggle('ws', n.workspace);
    });
  }
  for (const [name, el] of nodeEls) el.classList.toggle('new', state.newNames.has(name));
  highlight();
}

// ------------------------------------------------------------------ highlight

function reach(start: string[], adj: Map<string, string[]>, depth: number): Map<string, number> {
  const dist = new Map<string, number>(start.map((s) => [s, 0]));
  let frontier = start;
  let d = 0;
  while (frontier.length && (depth === 0 || d < depth)) {
    d++;
    const next: string[] = [];
    for (const f of frontier) {
      for (const n of adj.get(f) ?? []) {
        if (!dist.has(n)) {
          dist.set(n, d);
          next.push(n);
        }
      }
    }
    frontier = next;
  }
  return dist;
}

/** Nodes matching the search text AND all active filters. */
function searchMatches(): string[] {
  const s = state.search.trim().toLowerCase();
  if (!s && !state.filters.size) return [];
  return [...nodeEls.keys()].filter((name) => {
    const n = byName.get(name)!;
    for (const [f, v] of state.filters) if (n[f] !== v) return false;
    return !s || name.toLowerCase().includes(s) || (n.description ?? '').toLowerCase().includes(s);
  });
}

// ------------------------------------------------------------------ filters

const filtersEl = $('filters');

/** Rebuild the filter row from the values present in the graph. */
function buildFilters(g: GraphData) {
  const targets = g.nodes.filter((n) => !isGlobal(n));
  filtersEl.innerHTML = '';
  let shown = 0;
  for (const [field, label] of Object.entries(FILTER_FIELDS) as [FilterField, string][]) {
    const counts = new Map<string, number>();
    for (const n of targets) {
      const v = n[field];
      if (v != null) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const current = state.filters.get(field);
    if (current !== undefined && !counts.has(current)) state.filters.delete(field);
    if (counts.size < 2) continue;
    shown++;
    const wrap = document.createElement('label');
    wrap.textContent = label + ' ';
    const sel = document.createElement('select');
    sel.dataset.field = field;
    sel.add(new Option('any', ''));
    for (const [v, c] of [...counts].sort((a, b) => b[1] - a[1])) sel.add(new Option(`${v} (${c})`, v));
    sel.value = state.filters.get(field) ?? '';
    sel.classList.toggle('on', sel.value !== '');
    sel.addEventListener('change', () => {
      if (sel.value) state.filters.set(field, sel.value);
      else state.filters.delete(field);
      sel.classList.toggle('on', sel.value !== '');
      // Like focusing the search field: filtering replaces the selection
      state.selected.clear();
      state.primary = undefined;
      state.expand = true;
      highlight();
    });
    wrap.appendChild(sel);
    filtersEl.appendChild(wrap);
  }
  const clear = document.createElement('button');
  clear.id = 'btn-clear-filters';
  clear.textContent = 'Clear filters';
  clear.addEventListener('click', () => {
    clearFilters();
    highlight();
  });
  filtersEl.appendChild(clear);
  filtersEl.hidden = shown === 0;
}

/** Leave search mode: clear the search text and the filters. */
function clearSearch() {
  state.search = '';
  searchEl.value = '';
  clearFilters();
}

function clearFilters() {
  state.filters.clear();
  filtersEl.querySelectorAll('select').forEach((s) => {
    s.value = '';
    s.classList.remove('on');
  });
}

const searching = () => state.search.trim() !== '' || state.filters.size > 0;

/** Targets the action buttons apply to: search matches, else the selection. */
function actionSet(): string[] {
  const set = searching() ? searchMatches() : [...state.selected];
  return set.filter((n) => !isGlobal(byName.get(n)!));
}

/** What is currently highlighted: search matches, or the selection plus (if expanding) its chains. */
function highlightSet(): Set<string> {
  if (searching()) return new Set(searchMatches());
  const hl = new Set(state.selected);
  if (state.expand && state.selected.size) {
    const sel = [...state.selected];
    if (state.dir !== 'down') reach(sel, ups, state.depth).forEach((_d, n) => hl.add(n));
    if (state.dir !== 'up') reach(sel, downs, state.depth).forEach((_d, n) => hl.add(n));
  }
  return hl;
}

/** Replace the selection by a set of nodes, without chain expansion. */
function selectExactly(names: Iterable<string>) {
  state.selected = new Set([...names].filter((n) => nodeEls.has(n)));
  if (state.primary && !state.selected.has(state.primary)) state.primary = undefined;
  state.expand = false;
  clearSearch();
  highlight();
}

function selectHighlighted() {
  selectExactly(highlightSet());
}

function invertSelection() {
  const hl = highlightSet();
  selectExactly([...nodeEls.keys()].filter((n) => !hl.has(n)));
}

function highlight() {
  const matches = searchMatches();
  const hl = highlightSet();
  const focus = searching() || state.selected.size > 0;
  document.body.classList.toggle('focus', focus);
  for (const [name, el] of nodeEls) {
    el.classList.toggle('hl', hl.has(name));
    el.classList.toggle('selected', state.selected.has(name) && !searching());
    el.classList.toggle('primary', name === state.primary && !searching());
    el.classList.toggle('match', matches.includes(name));
  }
  for (const e of edgeEls) {
    const on = hl.has(e.from) && hl.has(e.to) && !searching();
    e.el.classList.toggle('hl', on);
  }
  updateButtons();
  updateInfo(matches);
}

/** Node for single-target actions: the last clicked one, or the only selected one. */
function singleTarget(): GraphNode | undefined {
  if (searching()) return undefined;
  const name = state.primary ?? (state.selected.size === 1 ? [...state.selected][0] : undefined);
  return name ? byName.get(name) : undefined;
}

function updateButtons() {
  const set = actionSet();
  const one = singleTarget();
  const hlCount = searching() || state.selected.size ? highlightSet().size : 0;
  $<HTMLButtonElement>('btn-make').disabled = !set.length;
  $<HTMLButtonElement>('btn-load').disabled = !set.length;
  $<HTMLButtonElement>('btn-invalidate').disabled = !set.length;
  $<HTMLButtonElement>('btn-load-up').disabled = !set.length;
  $<HTMLButtonElement>('btn-ws').disabled = !one?.workspace;
  $<HTMLButtonElement>('btn-def').disabled = !one?.file;
  $<HTMLButtonElement>('btn-sel-hl').disabled = !hlCount || (!state.expand && !searching());
  $<HTMLButtonElement>('btn-invert').disabled = !hlCount;
  document.querySelectorAll<HTMLButtonElement>('#dir button').forEach((b) => b.classList.toggle('on', b.dataset.dir === state.dir));
}

function updateInfo(matches: string[]) {
  if (searching()) infoEl.textContent = `${matches.length} match${matches.length === 1 ? '' : 'es'}`;
  else if (state.selected.size > 1) {
    const hl = state.expand ? ` · ${highlightSet().size} highlighted` : '';
    infoEl.textContent = `${state.selected.size} selected${hl}`;
  } else if (state.selected.size === 1) {
    const n = byName.get([...state.selected][0])!;
    infoEl.textContent = `${n.name} · ${n.status}${n.file ? ` · ${n.file}:${n.line}` : ''}`;
  } else infoEl.textContent = '';
}

// ------------------------------------------------------------------ pan & zoom

function applyTransform() {
  graphEl.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
}

function svgSize() {
  const svg = graphEl.querySelector('svg');
  return svg ? { w: svg.viewBox.baseVal.width, h: svg.viewBox.baseVal.height } : { w: 1, h: 1 };
}

function fit(names?: string[]) {
  const r = canvas.getBoundingClientRect();
  let box = { x: 0, y: 0, ...svgSize() };
  if (names?.length) {
    // Bounding box of the given nodes in unscaled coordinates
    const g = graphEl.getBoundingClientRect();
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of names) {
      const b = nodeEls.get(n)?.getBoundingClientRect();
      if (!b) continue;
      x1 = Math.min(x1, (b.left - g.left) / state.scale);
      y1 = Math.min(y1, (b.top - g.top) / state.scale);
      x2 = Math.max(x2, (b.right - g.left) / state.scale);
      y2 = Math.max(y2, (b.bottom - g.top) / state.scale);
    }
    if (x1 === Infinity) return;
    box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  const pad = 30;
  state.scale = Math.min(2, Math.max(0.05, Math.min((r.width - 2 * pad) / box.w, (r.height - 2 * pad) / box.h)));
  state.tx = (r.width - box.w * state.scale) / 2 - box.x * state.scale;
  state.ty = (r.height - box.h * state.scale) / 2 - box.y * state.scale;
  applyTransform();
}

function zoomAt(factor: number, cx: number, cy: number) {
  const s = Math.min(4, Math.max(0.05, state.scale * factor));
  const f = s / state.scale;
  state.tx = cx - (cx - state.tx) * f;
  state.ty = cy - (cy - state.ty) * f;
  state.scale = s;
  applyTransform();
}

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey || e.altKey) {
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top);
    } else {
      state.tx -= e.deltaX;
      state.ty -= e.deltaY;
      applyTransform();
    }
  },
  { passive: false },
);

let drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | undefined;
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  drag = { x: e.clientX, y: e.clientY, tx: state.tx, ty: state.ty, moved: false };
});
window.addEventListener('mousemove', (e) => {
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved) {
      state.tx = drag.tx + dx;
      state.ty = drag.ty + dy;
      applyTransform();
      tooltip.hidden = true;
    }
    return;
  }
  const el = (e.target as Element).closest?.('g.n') as SVGGElement | null;
  showTooltip(el?.dataset.name, e.clientX, e.clientY);
});
window.addEventListener('mouseup', () => {
  setTimeout(() => (drag = undefined), 0);
});

// ------------------------------------------------------------------ interaction

canvas.addEventListener('click', (e) => {
  if (drag?.moved) return;
  const el = (e.target as Element).closest('g.n') as SVGGElement | null;
  const name = el?.dataset.name;
  const toggle = e.metaKey || e.ctrlKey;
  clearSearch();
  if (name && toggle) {
    // Cmd/Ctrl-click: add to or remove from the selection
    if (!state.selected.size) state.expand = true;
    if (state.selected.has(name)) {
      state.selected.delete(name);
      if (state.primary === name) state.primary = undefined;
    } else {
      state.selected.add(name);
      state.primary = name;
    }
  } else if (name) {
    state.selected = new Set([name]);
    state.primary = name;
    state.expand = true;
  } else if (!toggle) {
    state.selected.clear();
    state.primary = undefined;
    state.expand = true;
  }
  searchEl.blur();
  highlight();
});

canvas.addEventListener('dblclick', (e) => {
  const el = (e.target as Element).closest('g.n') as SVGGElement | null;
  if (el?.dataset.name) send({ type: 'open', name: el.dataset.name });
  else fit();
});

searchEl.addEventListener('focus', () => {
  // Entering search mode: the selection gives way to the matches
  state.selected.clear();
  state.primary = undefined;
  state.expand = true;
  highlight();
});
searchEl.addEventListener('input', () => {
  state.search = searchEl.value;
  highlight();
});
searchEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') fit(searchMatches());
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') selectHighlighted();
  if (e.key === 'Escape') {
    clearAll();
    searchEl.blur();
  }
  e.stopPropagation();
});

depthEl.addEventListener('input', () => {
  state.depth = Math.max(0, parseInt(depthEl.value) || 0);
  persist();
  highlight();
});
depthEl.addEventListener('keydown', (e) => e.stopPropagation());

document.querySelectorAll<HTMLButtonElement>('#dir button').forEach((b) =>
  b.addEventListener('click', () => setDir(b.dataset.dir as Dir)),
);
function setDir(d: Dir) {
  state.dir = d;
  persist();
  highlight();
}

showFunEl.addEventListener('change', () => {
  state.showGlobals = showFunEl.checked;
  if (state.graph) render(state.graph);
});

function clearAll() {
  state.selected.clear();
  state.primary = undefined;
  state.expand = true;
  clearSearch();
  highlight();
}

$('btn-refresh').addEventListener('click', () => send({ type: 'refresh' }));
$('btn-fit').addEventListener('click', () => fit());
$('btn-make').addEventListener('click', () => send({ type: 'make', names: actionSet() }));
$('btn-make-all').addEventListener('click', () => send({ type: 'make', names: null }));
$('btn-load').addEventListener('click', () => send({ type: 'load', names: actionSet() }));
$('btn-invalidate').addEventListener('click', () => send({ type: 'invalidate', names: actionSet() }));
$('btn-load-up').addEventListener('click', (e) => {
  // Direct dependencies by default; Shift: everything upstream
  const set = actionSet();
  const up = reach(set, ups, e.shiftKey ? 0 : 1);
  const names = [...up.keys()].filter((n) => !set.includes(n) && !isGlobal(byName.get(n)!));
  send({ type: 'loadUpstream', names });
});
$('btn-ws').addEventListener('click', () => {
  const n = singleTarget();
  if (n) send({ type: 'workspace', name: n.name });
});
$('btn-def').addEventListener('click', () => {
  const n = singleTarget();
  if (n) send({ type: 'open', name: n.name });
});
$('btn-sel-hl').addEventListener('click', selectHighlighted);
$('btn-invert').addEventListener('click', invertSelection);
newChip.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).classList.contains('x') || e.altKey) {
    state.newNames.clear();
    send({ type: 'clearNew' });
    for (const el of nodeEls.values()) el.classList.remove('new');
    updateNewChip();
  } else fit([...state.newNames]);
});

function updateNewChip() {
  const n = [...state.newNames].filter((x) => nodeEls.has(x)).length;
  newChip.hidden = n === 0;
  newChip.innerHTML = `${n} new <span class="x" title="Clear">×</span>`;
}

window.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  const r = canvas.getBoundingClientRect();
  if (mod && e.key === 'f') {
    e.preventDefault();
    searchEl.focus();
    searchEl.select();
    return;
  }
  if (e.target instanceof HTMLInputElement) return;
  if (mod && e.key === 'a') {
    e.preventDefault();
    selectExactly([...nodeEls.keys()].filter((n) => !isGlobal(byName.get(n)!)));
    return;
  }
  switch (e.key) {
    case 'Escape': clearAll(); break;
    case 's': case 'S': if (!mod) selectHighlighted(); break;
    case 'i': case 'I': if (!mod) invertSelection(); break;
    case 'u': case 'U': setDir('up'); break;
    case 'd': case 'D': setDir('down'); break;
    case 'b': case 'B': setDir('both'); break;
    case '[': state.depth = Math.max(0, state.depth - 1); depthEl.value = String(state.depth); persist(); highlight(); break;
    case ']': state.depth += 1; depthEl.value = String(state.depth); persist(); highlight(); break;
    case '+': case '=': zoomAt(1.25, r.width / 2, r.height / 2); break;
    case '-': zoomAt(0.8, r.width / 2, r.height / 2); break;
    case '0': fit(); break;
    case 'r': case 'R': if (!mod) send({ type: 'refresh' }); break;
    case 'ArrowLeft': state.tx += 60; applyTransform(); break;
    case 'ArrowRight': state.tx -= 60; applyTransform(); break;
    case 'ArrowUp': state.ty += 60; applyTransform(); break;
    case 'ArrowDown': state.ty -= 60; applyTransform(); break;
    case 'Enter': { const n = singleTarget(); if (n) send({ type: 'open', name: n.name }); break; }
    default: return;
  }
  e.preventDefault();
});

// ------------------------------------------------------------------ tooltip

const fmtBytes = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} kB` : `${(b / 1048576).toFixed(1)} MB`);
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

function showTooltip(name: string | undefined, x: number, y: number) {
  const n = name ? byName.get(name) : undefined;
  if (!n) {
    tooltip.hidden = true;
    return;
  }
  const rows: string[] = [`<b>${esc(n.name)}</b> <span class="muted">${n.type} · ${n.status}</span>`];
  if (n.description) rows.push(esc(n.description));
  const meta: string[] = [];
  if (n.seconds != null) meta.push(`${n.seconds} s`);
  if (n.bytes != null) meta.push(fmtBytes(n.bytes));
  if (n.format) meta.push(n.format);
  if (n.cue_mode && n.cue_mode !== 'thorough') meta.push(`cue ${n.cue_mode}`);
  if (n.deployment) meta.push(`deployment ${n.deployment}`);
  if (n.storage) meta.push(`storage ${n.storage}`);
  if (n.error && n.error !== 'stop') meta.push(`error ${n.error}`);
  if (n.branches) meta.push(`${n.branches} branches`);
  if (n.workspace) meta.push('workspace');
  if (meta.length) rows.push(`<span class="muted">${meta.join(' · ')}</span>`);
  if (n.pattern) rows.push(`<span class="muted">pattern:</span> <code>${esc(n.pattern)}</code>`);
  if (n.file) rows.push(`<span class="muted">${esc(n.file)}:${n.line}${n.defmatch !== 'exact' ? ` (${n.defmatch})` : ''}</span>`);
  if (n.command) {
    const c = n.command.length > 600 ? n.command.slice(0, 600) + ' …' : n.command;
    rows.push(`<pre>${esc(c)}</pre>`);
  }
  tooltip.innerHTML = rows.join('<br>');
  tooltip.hidden = false;
  const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  tooltip.style.left = `${Math.min(x + 14, window.innerWidth - w - 8)}px`;
  tooltip.style.top = `${y + 16 + h > window.innerHeight ? y - h - 10 : y + 16}px`;
}
canvas.addEventListener('mouseleave', () => (tooltip.hidden = true));

// ------------------------------------------------------------------ messages

function setStatus(g: GraphData, elapsed: number) {
  const count = (s: string) => g.nodes.filter((n) => n.status === s && !isGlobal(n)).length;
  const targets = g.nodes.filter((n) => !isGlobal(n)).length;
  const parts = [`${targets} targets`];
  for (const s of ['outdated', 'errored', 'dispatched', 'canceled']) {
    const c = count(s);
    if (c) parts.push(`<span class="st st-${s}">${c} ${s}</span>`);
  }
  if (g.orphanWorkspaces?.length) parts.push(`${g.orphanWorkspaces.length} workspace(s) of removed targets`);
  const t = new Date().toLocaleTimeString();
  parts.push(`<span class="muted">updated ${t}${elapsed ? ` (${elapsed.toFixed(1)} s)` : ''}</span>`);
  statusEl.innerHTML = parts.join(' · ');
  statusEl.classList.remove('error');
}

window.addEventListener('message', async (ev: MessageEvent<ToWebview>) => {
  const m = ev.data;
  if (m.type === 'graph') {
    state.graph = m.graph;
    state.newNames = new Set(m.newNames);
    try {
      buildFilters(m.graph);
      await render(m.graph);
      setStatus(m.graph, m.elapsed);
      updateNewChip();
    } catch (e: any) {
      statusEl.textContent = `Layout failed: ${e.message ?? e}`;
      statusEl.classList.add('error');
    }
  } else if (m.type === 'error') {
    // Keep the last good graph; show the error
    statusEl.textContent = `Refresh failed: ${m.message}`;
    statusEl.classList.add('error');
  } else if (m.type === 'busy') {
    document.body.classList.toggle('busy', m.busy);
  }
});

send({ type: 'ready' });
