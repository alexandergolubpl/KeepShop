// Сравнение цен между магазинами — только по настоящим данным:
// последние покупки из чеков (история цен) и действующие акции из газеток (src/promos.ts).
// Сети и расстояния — по региону, где используется приложение (src/region.ts).

import { normName, canonicalKey } from './price-hints';
import { setModalBackHandler } from './native';
import {
  CHAINS, getRegion, regionChains, matchChain, detectRegion, setManualCountry, findNearby, getNearbyCached, nearbyRecentlyFailed, type Region,
} from './region';

export interface CmpItem { id?: string; name: string; qty?: number; unit?: string; price?: number; priceEstimated?: boolean; checked?: boolean; cheaperAlt?: unknown }
interface PriceRec { id?: string; productName: string; price: number; store?: string; date?: string }
interface Product { name: string; aliases?: string[] }
export interface CmpState { lists: { id: string; title: string; isMain?: boolean; items: CmpItem[] }[]; priceHistory: PriceRec[]; products: Product[] }
export interface PromoLike { key: string; item: string; store: string; title: string; price: number | null; discount: number | null; to: string; condition: string; url: string }

export interface CompareHost {
  getState: () => CmpState;
  activePromos: () => PromoLike[];
  openPromos: () => void;
  formatMoney: (n: number) => string;
  save: () => void;
  makeUndo: (keys: string[], label: string) => () => void;
  toast: (m: string, undo?: (() => void) | null) => void;
}

export interface Obs { chain: string; price: number; date: string; promo: boolean; title: string; condition: string; url: string; similar: boolean }
export interface Row { item: CmpItem; name: string; qty: number; obs: Obs[]; best: Obs | null }
export interface ChainStat { chain: string; items: number; sum: number; index: number | null; common: number }

const HISTORY_DAYS = 180;
const NOT_A_STORE = /^(вручную|чек|магазин|недавние|recent)$/i;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const isoDaysAgo = (n: number) => { const d = new Date(Date.now() - n * 86_400_000); return d.toISOString().slice(0, 10); };

/** Записи истории, которые не являются покупками: имитация старого «📍 Цены» (один товар в один день в 3+ сетях) и демо-данные. */
export function fakeHistoryIds(history: PriceRec[]): Set<string> {
  const stores = new Map<string, Set<string>>();
  history.forEach(p => { const k = normName(p.productName) + '|' + (p.date || ''); if (!stores.has(k)) stores.set(k, new Set()); stores.get(k)!.add(normName(p.store || '')); });
  const out = new Set<string>();
  history.forEach(p => {
    const sim = (stores.get(normName(p.productName) + '|' + (p.date || ''))?.size || 0) >= 3;
    const demo = /^ph-\d{1,2}$/.test(String(p.id || ''));
    if ((sim || demo) && p.id) out.add(p.id);
  });
  return out;
}

/** Ключи товара для сопоставления: название, псевдонимы из базы, общий вид («Молоко 3,2%» ~ «Молоко»). */
function keysOf(name: string, products: Product[]): { exact: Set<string>; canon: string | null } {
  const exact = new Set([normName(name)]);
  const k = normName(name);
  const p = products.find(x => normName(x.name) === k || (x.aliases || []).some(a => normName(a) === k));
  if (p) { exact.add(normName(p.name)); (p.aliases || []).forEach(a => exact.add(normName(a))); }
  return { exact, canon: canonicalKey(name) };
}

export function buildComparison(st: CmpState, items: CmpItem[], promos: PromoLike[], chains: string[]): { rows: Row[]; stats: ChainStat[] } {
  const fake = fakeHistoryIds(st.priceHistory);
  const listTitles = new Set(st.lists.map(l => normName(l.title)));
  const since = isoDaysAgo(HISTORY_DAYS);
  const history = st.priceHistory
    .filter(p => Number(p.price) > 0 && !(p.id && fake.has(p.id)) && p.store && !NOT_A_STORE.test(p.store.trim()) && !listTitles.has(normName(p.store)) && (p.date || '') >= since)
    .map(p => ({ ...p, chain: matchChain(p.store!, chains) || p.store!.trim(), key: normName(p.productName), canon: canonicalKey(p.productName) }))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const it of items) {
    const k = normName(it.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const { exact, canon } = keysOf(it.name, st.products);
    const byChain = new Map<string, Obs>();
    const put = (o: Obs) => { const cur = byChain.get(o.chain); if (!cur || o.price < cur.price || (cur.similar && !o.similar)) byChain.set(o.chain, o); };
    // последняя покупка в каждой сети: сначала точное совпадение, затем «похожий» (тот же вид товара)
    const latest = new Map<string, Obs>();
    for (const h of history) {
      const ex = exact.has(h.key);
      const sim = !ex && !!canon && h.canon === canon;
      if (!ex && !sim) continue;
      const prev = latest.get(h.chain);
      if (prev && (!prev.similar || sim)) continue; // уже есть более свежая/точная запись
      latest.set(h.chain, { chain: h.chain, price: Number(h.price), date: h.date || '', promo: false, title: h.productName, condition: '', url: '', similar: sim });
    }
    latest.forEach(put);
    for (const p of promos) {
      if (p.key !== k || p.price == null) continue;
      put({ chain: matchChain(p.store, chains) || p.store, price: p.price, date: p.to, promo: true, title: p.title, condition: p.condition, url: p.url, similar: false });
    }
    const obs = [...byChain.values()].sort((a, b) => a.price - b.price);
    rows.push({ item: it, name: it.name, qty: Number(it.qty) || 1, obs, best: obs[0] || null });
  }

  // индекс сети: средняя «цена / минимальная цена» по товарам, где известно 2+ сети
  const acc = new Map<string, ChainStat & { ratios: number[] }>();
  for (const r of rows) {
    const min = r.best?.price || 0;
    for (const o of r.obs) {
      if (!acc.has(o.chain)) acc.set(o.chain, { chain: o.chain, items: 0, sum: 0, index: null, common: 0, ratios: [] });
      const s = acc.get(o.chain)!;
      s.items++; s.sum += o.price * r.qty;
      if (r.obs.length >= 2 && min > 0) s.ratios.push(o.price / min);
    }
  }
  const stats = [...acc.values()].map(s => ({ chain: s.chain, items: s.items, sum: Math.round(s.sum * 100) / 100, common: s.ratios.length, index: s.ratios.length ? s.ratios.reduce((a, b) => a + b, 0) / s.ratios.length : null }))
    // сначала сети, где сравнение опирается на 2+ общих товара, — одна акция не делает сеть «самой дешёвой»
    .sort((a, b) => Number(b.common >= 2) - Number(a.common >= 2) || (a.index ?? 9) - (b.index ?? 9) || b.items - a.items);
  return { rows, stats };
}

/** Проставляет item.cheaperAlt (зелёное «Дешевле в …») по настоящим ценам: чеки и действующие акции.
 *  items — по каким товарам считать; отметки обновляются у всех невычеркнутых товаров с тем же названием.
 *  Возвращает, сколько отмечено и изменилось ли что-нибудь (чтобы не сохранять зря). */
export function applyCheaper(st: CmpState, items: CmpItem[], promos: PromoLike[]): { marked: number; changed: boolean } {
  const { rows } = buildComparison(st, items, promos, regionChains());
  const nearby = getNearbyCached()?.chains || [];
  const all = st.lists.flatMap(l => l.items);
  let marked = 0, changed = false;
  for (const x of rows) {
    const b = x.best;
    for (const it of all.filter(i => !i.checked && normName(i.name) === normName(x.name))) {
      const cur = Number(it.price) || 0;
      let next: Record<string, unknown> | null = null;
      if (b && cur - b.price > 0.01) {
        const d = nearby.find(c => c.chain === b.chain)?.distanceKm;
        next = { storeName: b.chain, chain: b.chain, price: b.price, ...(d != null ? { distanceKm: d } : {}), promo: b.promo, date: b.date };
        marked++;
      }
      if (JSON.stringify(next) !== JSON.stringify(it.cheaperAlt ?? null)) { it.cheaperAlt = next; changed = true; }
    }
  }
  return { marked, changed };
}

export interface CompareApi { open: (listId?: string) => void }

export function initCompare(host: CompareHost): CompareApi {
  let scope = 'main';
  let regionOpen = false;
  let busyRegion = '';
  let regionError = '';

  const modal = document.createElement('div');
  modal.id = 'compareModal';
  modal.className = 'modal-shell hidden fixed inset-0 z-[60] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4';
  modal.innerHTML = `<div class="modal-box w-full sm:max-w-lg h-[92vh] sm:h-[88vh] bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
    <div class="shrink-0 p-4 pb-1 flex items-center gap-2">
      <h3 class="flex-1 font-extrabold text-base">⚖️ Сравнение цен</h3>
      <button type="button" data-close-modal="compareModal" class="w-9 h-9 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500">✕</button>
    </div>
    <div id="cmpBody" class="flex-1 overflow-y-auto px-4 pb-6 text-sm"></div>
  </div>`;
  document.body.appendChild(modal);
  setModalBackHandler('compareModal', () => false);
  const body = modal.querySelector<HTMLElement>('#cmpBody')!;
  const fm = (n: number) => host.formatMoney(n);
  const pct = (x: number) => Math.round((x - 1) * 100);

  function distLabel(chain: string): string {
    const c = getNearbyCached()?.chains.find(x => x.chain === chain);
    return c ? `📍 ${String(c.distanceKm).replace('.', ',')} км` : '';
  }

  function regionHTML(r: Region): string {
    const near = getNearbyCached();
    const where = `${r.countryName}${r.city ? ', ' + r.city : ''}`;
    const src = r.source === 'gps' ? 'по GPS' : r.source === 'manual' ? 'выбрано вручную' : 'по часовому поясу';
    const head = `<button type="button" data-cmp="region" class="w-full flex items-center gap-2 p-2.5 rounded-2xl bg-slate-50 dark:bg-zinc-800/60 text-left">
      <span class="text-lg">📍</span><span class="flex-1 min-w-0"><b>${esc(where)}</b> <span class="text-[11px] text-slate-400">${src}</span>
      ${near ? `<span class="block text-[11px] text-slate-500 truncate">Рядом: ${near.chains.slice(0, 6).map(c => `${esc(c.chain)} ${String(c.distanceKm).replace('.', ',')} км`).join(' · ') || 'магазинов сетей не найдено'}</span>` : ''}</span>
      <span class="text-slate-400 text-xs">${regionOpen ? '▲' : '▼'}</span></button>`;
    if (!regionOpen) return head;
    const options = Object.entries(CHAINS).map(([code, v]) => `<option value="${code}" ${code === r.country ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
    return head + `<div class="mt-2 p-3 rounded-2xl border border-slate-200 dark:border-zinc-800 space-y-2 text-xs">
      <div class="flex gap-2">
        <button type="button" data-cmp="gps" ${busyRegion ? 'disabled' : ''} class="flex-1 py-2 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50">${busyRegion === 'gps' ? '⏳ Определяю…' : '🛰 Определить по GPS'}</button>
        <select id="cmpCountry" class="flex-1 px-2 rounded-xl bg-slate-100 dark:bg-zinc-800 font-semibold outline-none">${options}</select>
      </div>
      ${r.lat != null ? `<button type="button" data-cmp="nearby" ${busyRegion ? 'disabled' : ''} class="w-full py-2 rounded-xl bg-slate-100 dark:bg-zinc-800 font-bold">${busyRegion === 'nearby' ? '⏳ Ищу магазины рядом…' : '🔄 Обновить магазины рядом (3 км)'}</button>` : ''}
      ${regionError ? `<div class="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300">${esc(regionError)}</div>` : ''}
      <div class="text-slate-500">Сети региона: ${esc(regionChains(r).slice(0, 14).join(', '))}</div>
      ${near?.stores.length ? `<details><summary class="cursor-pointer font-bold text-slate-600 dark:text-zinc-300">Магазины рядом (${near.stores.length})</summary>
        <div class="mt-1 space-y-0.5 max-h-48 overflow-y-auto">${near.stores.slice(0, 60).map(s => `<div class="flex justify-between gap-2"><span class="truncate">${esc(s.chain)}${s.address ? ` · <span class="text-slate-400">${esc(s.address)}</span>` : ''}</span><span class="shrink-0 tabular-nums">${String(s.distanceKm).replace('.', ',')} км</span></div>`).join('')}</div></details>` : ''}
    </div>`;
  }

  function targetItems(st: CmpState): CmpItem[] {
    const lists = scope === 'all' ? st.lists : st.lists.filter(l => (scope === 'main' ? l.isMain : l.id === scope));
    return lists.flatMap(l => l.items).filter(i => !i.checked);
  }

  function render(): void {
    const st = host.getState();
    const r = getRegion();
    const chains = regionChains(r);
    const { rows, stats } = buildComparison(st, targetItems(st), host.activePromos(), chains);
    const withData = rows.filter(x => x.obs.length);
    const none = rows.filter(x => !x.obs.length);
    const ranked = stats.filter(s => s.index != null && s.common >= 2);
    let headline = '';
    if (ranked.length >= 2) {
      const [a, b] = ranked;
      headline = `<div class="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200">
        <div class="text-xs">Дешевле всего</div><div class="text-lg font-extrabold">${esc(a.chain)} ${distLabel(a.chain) ? `<span class="text-xs font-semibold">${distLabel(a.chain)}</span>` : ''}</div>
        <div class="text-xs">в среднем на ${Math.max(0, pct(b.index!) - pct(a.index!))}% дешевле, чем ${esc(b.chain)} · сравнение по ${a.common} ${a.common === 1 ? 'товару' : 'товарам'}</div></div>`;
    } else if (withData.length) {
      headline = `<div class="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 text-xs">Пока мало общих товаров, чтобы сравнить сети между собой. Ниже — известные цены по каждому товару.</div>`;
    }
    // план «где что купить»
    const plan = new Map<string, { n: number; sum: number }>();
    let save = 0;
    withData.forEach(x => {
      const b = x.best!;
      const p = plan.get(b.chain) || { n: 0, sum: 0 };
      p.n++; p.sum += b.price * x.qty; plan.set(b.chain, p);
      const cur = Number(x.item.price) || 0;
      if (cur > b.price) save += (cur - b.price) * x.qty;
    });
    const planHTML = plan.size ? `<div class="mt-3"><div class="text-xs font-extrabold text-slate-600 dark:text-zinc-300 mb-1">Где что выгоднее купить</div>
      ${[...plan.entries()].sort((a, b) => b[1].n - a[1].n).map(([c, p]) => `<div class="flex items-center justify-between py-1"><span><b>${esc(c)}</b> <span class="text-[11px] text-slate-400">${distLabel(c)}</span></span><span class="text-xs">${p.n} ${p.n === 1 ? 'товар' : p.n < 5 ? 'товара' : 'товаров'} · <b>${fm(Math.round(p.sum * 100) / 100)}</b></span></div>`).join('')}
      ${save > 0.01 ? `<div class="text-xs text-emerald-700 dark:text-emerald-400 font-bold">Экономия ≈ ${fm(Math.round(save * 100) / 100)} против цен в списке</div>` : ''}
      <button type="button" data-cmp="mark" class="mt-2 w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">Показать в списке «Дешевле в …»</button></div>` : '';
    const statsHTML = stats.length ? `<div class="mt-3"><div class="text-xs font-extrabold text-slate-600 dark:text-zinc-300 mb-1">Сети</div>
      <div class="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 text-xs">${stats.map(s => `<span class="truncate"><b>${esc(s.chain)}</b> <span class="text-slate-400">${distLabel(s.chain)}</span></span>
        <span class="text-slate-500 text-right">${s.items} тов.</span>
        ${(() => { const ref = stats[0]?.index; if (s.index == null || !ref) return '<span class="text-right font-bold text-slate-300">—</span>'; const d = Math.round((s.index / ref - 1) * 100); return `<span class="text-right font-bold ${d <= 0 ? 'text-emerald-600' : d > 10 ? 'text-rose-500' : ''}">${s === stats[0] ? 'лучшая' : d === 0 ? '≈' : (d > 0 ? '+' : '−') + Math.abs(d) + '%'}</span>`; })()}`).join('')}</div></div>` : '';
    const rowsHTML = withData.map(x => `<div class="py-2 border-b border-slate-100 dark:border-zinc-800">
      <div class="flex items-baseline justify-between gap-2"><span class="font-semibold">${esc(x.name)}</span><span class="text-[11px] text-slate-400 shrink-0">${x.qty} ${esc(x.item.unit || 'шт')}</span></div>
      <div class="mt-1 flex flex-wrap gap-1">${x.obs.map((o, i) => `<span title="${esc(o.title + (o.condition ? ' · ' + o.condition : ''))}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] ${i === 0 && x.obs.length > 1 ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 font-bold' : 'bg-slate-100 dark:bg-zinc-800'}">
        ${esc(o.chain)} ${fm(o.price)}${o.promo ? ' 🏷' : ''}${o.similar ? ' ≈' : ''}<span class="text-[10px] opacity-60">${o.promo ? (o.date ? 'до ' + o.date.slice(8, 10) + '.' + o.date.slice(5, 7) : '') : o.date.slice(8, 10) + '.' + o.date.slice(5, 7)}</span></span>`).join('')}</div></div>`).join('');
    const lists = st.lists.map(l => `<option value="${esc(l.isMain ? 'main' : l.id)}" ${scope === (l.isMain ? 'main' : l.id) ? 'selected' : ''}>${esc(l.isMain ? 'Недавние' : l.title)}</option>`).join('');
    body.innerHTML = `${regionHTML(r)}
      <div class="mt-3 flex items-center gap-2">
        <select id="cmpScope" class="flex-1 h-9 px-2 rounded-xl bg-slate-100 dark:bg-zinc-800 text-xs font-semibold outline-none">${lists}<option value="all" ${scope === 'all' ? 'selected' : ''}>Все списки</option></select>
        ${r.country === 'pl' ? '<button type="button" data-cmp="promos" class="h-9 px-3 rounded-xl bg-rose-600 text-white text-xs font-bold">🏷 Акции</button>' : ''}
      </div>
      <div class="mt-3">${headline}</div>
      ${planHTML}${statsHTML}
      ${withData.length ? `<div class="mt-4 text-xs font-extrabold text-slate-600 dark:text-zinc-300">Цены по товарам · ${withData.length}</div>${rowsHTML}` : `<div class="py-8 text-center text-slate-500 text-sm">Для этих товаров пока нет цен из магазинов.</div>`}
      ${none.length ? `<div class="mt-3 text-[11px] text-slate-400">Нет данных: ${none.map(x => esc(x.name)).join(', ')}</div>` : ''}
      <div class="mt-4 text-[11px] text-slate-400 leading-snug">Цены — только настоящие: последняя покупка в каждой сети (из ваших чеков, за полгода) и действующие акции из газеток 🏷. «≈» — покупка похожего товара. Чем больше чеков из разных магазинов, тем точнее сравнение.</div>`;
  }

  async function runRegion(kind: 'gps' | 'nearby'): Promise<void> {
    busyRegion = kind; regionError = ''; render();
    try {
      let r = getRegion();
      if (kind === 'gps' || r.lat == null) r = await detectRegion();
      if (r.lat != null && r.lng != null) await findNearby(r.lat, r.lng, 3, true);
    } catch (e) { regionError = (e as Error).message || String(e); }
    busyRegion = ''; render();
  }

  function markCheaper(): void {
    const st = host.getState();
    const undo = host.makeUndo(['lists'], 'Отметки «дешевле» убраны');
    const n = applyCheaper(st, targetItems(st), host.activePromos()).marked;
    host.save();
    modal.classList.add('hidden');
    host.toast(n ? `Отмечено «дешевле в …»: ${n}` : 'Все товары уже по лучшей известной цене', n ? undo : null);
  }

  modal.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === modal) { modal.classList.add('hidden'); return; }
    const act = t.closest<HTMLElement>('[data-cmp]')?.dataset.cmp;
    if (act === 'region') { regionOpen = !regionOpen; render(); }
    else if (act === 'gps') void runRegion('gps');
    else if (act === 'nearby') void runRegion('nearby');
    else if (act === 'mark') markCheaper();
    else if (act === 'promos') { modal.classList.add('hidden'); host.openPromos(); }
  });
  modal.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.id === 'cmpScope') { scope = t.value; render(); }
    if (t.id === 'cmpCountry') { setManualCountry(t.value); render(); }
  });

  return {
    open(listId) {
      document.getElementById('moreMenuDropdown')?.classList.add('hidden');
      const st = host.getState();
      const l = st.lists.find(x => x.id === listId);
      scope = !l || l.isMain ? 'main' : l.id;
      render();
      modal.classList.remove('hidden');
      // регион ещё не определялся по GPS — пробуем (Android спросит разрешение один раз)
      const r = getRegion();
      if (r.source === 'guess' && !busyRegion) void runRegion('gps');
      else if (r.lat != null && r.lng != null && !getNearbyCached() && !nearbyRecentlyFailed()) void runRegion('nearby');
    },
  };
}
