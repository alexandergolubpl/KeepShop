// Регион, где используется приложение: страна и город (GPS → OpenStreetMap; без GPS — по часовому поясу),
// сети магазинов этой страны и настоящие магазины рядом (OpenStreetMap / Overpass).

export interface Region {
  country: string;       // ISO-код в нижнем регистре: pl, de, ua…
  countryName: string;
  city: string;
  lat: number | null;
  lng: number | null;
  source: 'gps' | 'manual' | 'guess';
  at: number;
}

import { Capacitor, CapacitorHttp } from '@capacitor/core';

export interface NearbyStore { chain: string; name: string; lat: number; lng: number; distanceKm: number; address: string }
export interface ChainNearby { chain: string; distanceKm: number; count: number; nearest: NearbyStore }

const REGION_KEY = 'keepshop_region';
const NEARBY_KEY = 'keepshop_nearby_stores';
const NEARBY_TTL = 3 * 86_400_000;

/** Продуктовые сети и дрогери по странам (по популярности). */
export const CHAINS: Record<string, { name: string; chains: string[] }> = {
  pl: { name: 'Польша', chains: ['Biedronka', 'Lidl', 'Kaufland', 'Auchan', 'Carrefour', 'Netto', 'Dino', 'Aldi', 'Żabka', 'Stokrotka', 'Intermarche', 'POLOmarket', 'Lewiatan', 'Leclerc', 'Selgros', 'Makro', 'Rossmann', 'Hebe', 'Pepco', 'Action'] },
  de: { name: 'Германия', chains: ['Lidl', 'Aldi', 'Edeka', 'Rewe', 'Kaufland', 'Penny', 'Netto', 'Norma', 'Globus', 'Real', 'dm', 'Rossmann', 'Müller'] },
  ua: { name: 'Украина', chains: ['АТБ', 'Сільпо', 'Novus', 'Фора', 'Varus', 'Ашан', 'Metro', 'Велмарт', 'Копійка', 'Eko Market', 'EVA', 'Watsons'] },
  by: { name: 'Беларусь', chains: ['Евроопт', 'Санта', 'Гиппо', 'Корона', 'Green', 'Белмаркет', 'Соседи', 'Рублёвский', 'Mila'] },
  ru: { name: 'Россия', chains: ['Пятёрочка', 'Магнит', 'Перекрёсток', 'Лента', 'ВкусВилл', 'Ашан', 'Дикси', 'Светофор', 'Метро', 'Глобус', 'Магнит Косметик'] },
  kz: { name: 'Казахстан', chains: ['Magnum', 'Small', 'Galmart', 'Metro', 'Anvar', 'Toimart', 'Interfood'] },
  cz: { name: 'Чехия', chains: ['Lidl', 'Kaufland', 'Albert', 'Billa', 'Penny', 'Tesco', 'Globus', 'Coop', 'Norma', 'dm', 'Rossmann'] },
  sk: { name: 'Словакия', chains: ['Lidl', 'Kaufland', 'Tesco', 'Billa', 'Coop Jednota', 'Terno', 'Fresh', 'dm'] },
  lt: { name: 'Литва', chains: ['Maxima', 'Rimi', 'Lidl', 'Iki', 'Norfa', 'Aibė'] },
  lv: { name: 'Латвия', chains: ['Maxima', 'Rimi', 'Lidl', 'Top!', 'Mego', 'Elvi'] },
  ee: { name: 'Эстония', chains: ['Rimi', 'Maxima', 'Prisma', 'Selver', 'Coop', 'Lidl'] },
  gb: { name: 'Великобритания', chains: ['Tesco', "Sainsbury's", 'Asda', 'Aldi', 'Lidl', 'Morrisons', 'Co-op', 'Waitrose', 'Iceland', 'M&S', 'Boots'] },
  fr: { name: 'Франция', chains: ['Carrefour', 'Leclerc', 'Auchan', 'Intermarché', 'Lidl', 'Aldi', 'Super U', 'Casino', 'Monoprix', 'Franprix'] },
  es: { name: 'Испания', chains: ['Mercadona', 'Carrefour', 'Lidl', 'Dia', 'Eroski', 'Alcampo', 'Aldi', 'Consum'] },
  it: { name: 'Италия', chains: ['Coop', 'Conad', 'Esselunga', 'Carrefour', 'Lidl', 'Eurospin', 'Penny', 'Aldi', 'Pam'] },
  nl: { name: 'Нидерланды', chains: ['Albert Heijn', 'Jumbo', 'Lidl', 'Aldi', 'Plus', 'Dirk', 'Coop', 'Kruidvat'] },
  at: { name: 'Австрия', chains: ['Billa', 'Spar', 'Hofer', 'Lidl', 'Penny', 'MPreis', 'dm', 'Bipa'] },
  ro: { name: 'Румыния', chains: ['Kaufland', 'Lidl', 'Carrefour', 'Mega Image', 'Profi', 'Auchan', 'Penny'] },
  ge: { name: 'Грузия', chains: ['Carrefour', 'Spar', 'Nikora', 'Goodwill', 'Agrohub', 'Ori Nabiji'] },
  il: { name: 'Израиль', chains: ['Shufersal', 'Rami Levy', 'Victory', 'Yochananof', 'Osher Ad', 'Super-Pharm'] },
  us: { name: 'США', chains: ['Walmart', 'Kroger', 'Costco', 'Target', 'Aldi', 'Trader Joe\'s', 'Whole Foods', 'Safeway', 'Publix', 'CVS', 'Walgreens'] },
};

const TZ_COUNTRY: Record<string, string> = {
  'Europe/Warsaw': 'pl', 'Europe/Berlin': 'de', 'Europe/Kyiv': 'ua', 'Europe/Kiev': 'ua', 'Europe/Minsk': 'by', 'Europe/Moscow': 'ru',
  'Asia/Almaty': 'kz', 'Asia/Qostanay': 'kz', 'Europe/Prague': 'cz', 'Europe/Bratislava': 'sk', 'Europe/Vilnius': 'lt', 'Europe/Riga': 'lv',
  'Europe/Tallinn': 'ee', 'Europe/London': 'gb', 'Europe/Paris': 'fr', 'Europe/Madrid': 'es', 'Europe/Rome': 'it', 'Europe/Amsterdam': 'nl',
  'Europe/Vienna': 'at', 'Europe/Bucharest': 'ro', 'Asia/Tbilisi': 'ge', 'Asia/Jerusalem': 'il', 'America/New_York': 'us', 'America/Chicago': 'us',
  'America/Los_Angeles': 'us', 'America/Denver': 'us',
};

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } },
};

/** «Carrefour Market», «carrefour express» → ключ «carrefour»; «Żabka» = «zabka». */
export const chainKey = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/gi, 'l').replace(/ё/g, 'е').toLowerCase().replace(/[^a-zа-я0-9]/g, '');

/** Название магазина (из чека, газетки, OSM) → сеть из списка страны, если узнаётся. */
export function matchChain(store: string, chains: string[]): string | null {
  const k = chainKey(store);
  if (!k) return null;
  let best: string | null = null;
  for (const c of chains) {
    const ck = chainKey(c);
    if (k === ck || k.startsWith(ck) || (ck.length >= 4 && k.includes(ck))) { if (!best || ck.length > chainKey(best).length) best = c; }
  }
  return best;
}

export function distanceKm(a: number, b: number, c: number, d: number): number {
  const R = 6371, toR = (x: number) => x * Math.PI / 180;
  const h = Math.sin(toR(c - a) / 2) ** 2 + Math.cos(toR(a)) * Math.cos(toR(c)) * Math.sin(toR(d - b) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 100) / 100;
}

export function guessRegion(): Region {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* нет Intl */ }
  const country = TZ_COUNTRY[tz] || 'pl';
  return { country, countryName: CHAINS[country]?.name || country.toUpperCase(), city: '', lat: null, lng: null, source: 'guess', at: Date.now() };
}

export function getRegion(): Region {
  try { const r = JSON.parse(ls.get(REGION_KEY) || 'null'); if (r && r.country) return r; } catch { /* нет */ }
  return guessRegion();
}

export function setRegion(r: Region): void { ls.set(REGION_KEY, JSON.stringify(r)); }

/** Сети страны: сначала те, что реально рядом (по расстоянию), затем остальные. */
export function regionChains(r = getRegion()): string[] {
  const base = CHAINS[r.country]?.chains || [];
  const near = getNearbyCached()?.chains.map(c => c.chain) || [];
  return [...new Set([...near.filter(c => base.includes(c)), ...base, ...near])];
}

function getPosition(): Promise<{ lat: number; lng: number }> {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) { rej(new Error('Нет геолокации')); return; }
    navigator.geolocation.getCurrentPosition(
      p => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
      e => rej(new Error(e.code === 1 ? 'Нет разрешения на геолокацию' : 'Не удалось определить место')),
      { timeout: 20000, maximumAge: 10 * 60_000, enableHighAccuracy: false },
    );
  });
}

/** Страна и город по координатам (OpenStreetMap Nominatim). */
export async function reverseGeocode(lat: number, lng: number): Promise<{ country: string; city: string }> {
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&lat=${lat}&lon=${lng}&accept-language=ru`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Не удалось узнать город по карте OpenStreetMap (HTTP ${r.status}), попробуйте позже`);
  const j = await r.json();
  const a = j.address || {};
  return { country: String(a.country_code || '').toLowerCase(), city: a.city || a.town || a.village || a.municipality || a.county || '' };
}

/** Определить регион по GPS. */
export async function detectRegion(): Promise<Region> {
  const pos = await getPosition();
  const g = await reverseGeocode(pos.lat, pos.lng);
  const r: Region = { country: g.country || guessRegion().country, countryName: CHAINS[g.country]?.name || g.country.toUpperCase(), city: g.city, lat: pos.lat, lng: pos.lng, source: 'gps', at: Date.now() };
  setRegion(r);
  return r;
}

export function setManualCountry(country: string): Region {
  const prev = getRegion();
  const changed = prev.country !== country;
  // другая страна — город, точка и магазины рядом больше не подходят
  const r: Region = { ...prev, country, countryName: CHAINS[country]?.name || country.toUpperCase(), source: 'manual', at: Date.now(), ...(changed ? { city: '', lat: null, lng: null } : {}) };
  setRegion(r);
  if (changed) ls.set(NEARBY_KEY, '');
  return r;
}

// ---------- магазины рядом ----------

interface NearbyCache { lat: number; lng: number; radiusKm: number; at: number; stores: NearbyStore[]; chains: ChainNearby[] }

export function getNearbyCached(): NearbyCache | null {
  try { const c = JSON.parse(ls.get(NEARBY_KEY) || 'null'); return c && Array.isArray(c.stores) ? c : null; } catch { return null; }
}

/** Разбор ответа Overpass: магазины, сгруппированные по сетям страны. */
export function parseOverpass(json: { elements?: { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] }, lat: number, lng: number, chains: string[]): { stores: NearbyStore[]; chains: ChainNearby[] } {
  const stores: NearbyStore[] = [];
  for (const el of json.elements || []) {
    const t = el.tags || {};
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
    if (la == null || lo == null) continue;
    const label = t.brand || t.name || '';
    const chain = matchChain(label, chains) || (t.brand ? t.brand : null);
    if (!chain) continue;
    const address = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
    stores.push({ chain, name: t.name || chain, lat: la, lng: lo, distanceKm: distanceKm(lat, lng, la, lo), address });
  }
  stores.sort((a, b) => a.distanceKm - b.distanceKm);
  const by = new Map<string, ChainNearby>();
  for (const s of stores) {
    const c = by.get(s.chain);
    if (c) c.count++; else by.set(s.chain, { chain: s.chain, distanceKm: s.distanceKm, count: 1, nearest: s });
  }
  return { stores, chains: [...by.values()].sort((a, b) => a.distanceKm - b.distanceKm) };
}

/** Настоящие магазины в радиусе (OpenStreetMap). Кэш на 3 дня. */
const NEARBY_FAIL_KEY = 'keepshop_nearby_failed';
/** Недавно не удалось получить магазины — не дёргаем серверы автоматически при каждом открытии. */
export function nearbyRecentlyFailed(): boolean {
  return Date.now() - (Number(ls.get(NEARBY_FAIL_KEY)) || 0) < 15 * 60_000;
}

// Публичные серверы Overpass часто перегружены (502/504/429) или отдают ошибку с кодом 200,
// поэтому пробуем несколько по очереди и повторяем с паузой. User-Agent обязателен для части серверов
// (из WebView его задать нельзя, поэтому на телефоне запрос идёт через нативный HTTP).
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const OVERPASS_OK_KEY = 'keepshop_overpass_ok';
const UA = 'KeepShop (Android shopping list app; +https://github.com/alexandergolubpl/KeepShop)';

async function overpassOnce(url: string, q: string): Promise<{ status: number; text: string }> {
  const body = 'data=' + encodeURIComponent(q);
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (Capacitor.isNativePlatform()) {
    const r = await CapacitorHttp.post({ url, data: body, headers: { ...headers, 'User-Agent': UA }, responseType: 'text', connectTimeout: 10000, readTimeout: 45000 });
    return { status: r.status, text: typeof r.data === 'string' ? r.data : JSON.stringify(r.data) };
  }
  const r = await fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(45000) });
  return { status: r.status, text: await r.text() };
}

async function overpass(q: string): Promise<unknown> {
  let busy = 0;
  const good = ls.get(OVERPASS_OK_KEY) || '';
  const servers = [...new Set([good, ...OVERPASS].filter(u => OVERPASS.includes(u)))]; // сначала тот, что ответил в прошлый раз
  for (let round = 0; round < 2; round++) {
    if (round) await new Promise(r => setTimeout(r, 4000));
    for (const url of servers) {
      try {
        const { status, text } = await overpassOnce(url, q);
        if (status === 200) {
          try { const j = JSON.parse(text); if (Array.isArray(j?.elements)) { ls.set(OVERPASS_OK_KEY, url); return j; } } catch { /* ошибка сервера в виде HTML */ }
        }
        busy++;
      } catch { busy++; }
    }
  }
  throw new Error(busy ? 'Серверы карт OpenStreetMap сейчас перегружены — магазины рядом обновятся позже. Сравнение по чекам и сети региона работают и без этого.' : 'Нет связи с OpenStreetMap');
}

export async function findNearby(lat: number, lng: number, radiusKm = 3, force = false): Promise<NearbyCache> {
  const c = getNearbyCached();
  if (!force && c && Date.now() - c.at < NEARBY_TTL && distanceKm(c.lat, c.lng, lat, lng) < 1 && c.radiusKm >= radiusKm) return c;
  const R = Math.round(radiusKm * 1000);
  const q = `[out:json][timeout:25];(nwr["shop"~"^(supermarket|convenience|discount|chemist|general|department_store|variety_store|wholesale)$"](around:${R},${lat},${lng}););out center tags 400;`;
  let json: Parameters<typeof parseOverpass>[0];
  try { json = await overpass(q) as typeof json; }
  catch (e) { ls.set(NEARBY_FAIL_KEY, String(Date.now())); throw e; }
  ls.set(NEARBY_FAIL_KEY, '');
  const parsed = parseOverpass(json, lat, lng, CHAINS[getRegion().country]?.chains || []);
  const cache: NearbyCache = { lat, lng, radiusKm, at: Date.now(), ...parsed };
  ls.set(NEARBY_KEY, JSON.stringify(cache));
  return cache;
}
