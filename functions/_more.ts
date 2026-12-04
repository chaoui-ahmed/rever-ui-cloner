// Services matching proven agent demand in the x402 catalog, built on free public data sources:
// weather, air quality, geocoding, FX, crypto prices, gas, prediction markets, news, Wikipedia,
// domain availability, ENS, QR codes, holidays, IP info. Served by functions/api/[service].ts. Not a route.
import qrcode from "qrcode-generator";
import type { Micro } from "./_micro";
import { rdap, registrableDomain, doh } from "./_micro";
import { CUSTOM, type Validate } from "./_inputs";
import { UpstreamError } from "./_shared";

const UA = "Mozilla/5.0 (compatible; ReverBot/1.0; +https://www.aypiai.online)";
export async function getJson(url: string, ms = 8000, init: RequestInit = {}): Promise<any> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, headers: { Accept: "application/json", "User-Agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new UpstreamError(`${new URL(url).host} unreachable (${(e as Error).name})`);
  }
  if (!r.ok) throw new UpstreamError(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}
/** Tries each URL in turn (free APIs rate-limit shared cloud IPs); caches successes briefly at the edge. */
export async function getJsonAny(urls: string[], ttl = 30, init: RequestInit = {}, timeoutMs = 6000): Promise<any> {
  const cache = (globalThis as any).caches?.default as Cache | undefined;
  const key = new Request(`https://cache.rever.internal/${encodeURIComponent(urls[0] + (init.body ? String(init.body) : ""))}`);
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit.json();
  let last: unknown;
  for (const u of urls) {
    try {
      const d = await getJson(u, timeoutMs, init);
      await cache?.put(key, new Response(JSON.stringify(d), { headers: { "Cache-Control": `max-age=${ttl}`, "Content-Type": "application/json" } })).catch(() => {});
      return d;
    } catch (e) { last = e; }
  }
  throw last instanceof Error ? last : new UpstreamError("All sources failed");
}


export const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
export const numIn = (v: unknown) => (v === undefined || v === null || v === "" ? NaN : Number(v));
export const props = (p: Record<string, unknown>, required: string[]) => ({ type: "object", properties: p, required });
const out = (o: Record<string, unknown>) => ({ type: "object", properties: Object.fromEntries(Object.keys(o).map((k) => [k, {}])) });

type Spec = Omit<Micro["def"], "inputKey" | "outputSchema"> & { outputSchema?: Record<string, unknown>; validate: Validate; run: Micro["run"] };
export function make(s: Spec): Micro {
  CUSTOM[s.path] = s.validate;
  const { validate: _v, run, ...def } = s;
  return { def: { ...def, outputSchema: s.outputSchema ?? out(s.outputExample), inputKey: "custom" }, run };
}
export const needOne = (b: Record<string, unknown>, keys: string[], msg: string) => {
  for (const k of keys) if (str(b[k])) return { ok: str(b[k]) };
  return { error: msg };
};

// ---------- location helpers ----------
const WMO: Record<number, string> = { 0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "rime fog", 51: "light drizzle", 53: "drizzle", 55: "dense drizzle", 56: "freezing drizzle", 57: "freezing drizzle", 61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain", 71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "light showers", 81: "showers", 82: "violent showers", 85: "snow showers", 86: "heavy snow showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with heavy hail" };

async function geocode(name: string, count = 1) {
  const d = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=${count}&language=en&format=json`);
  return (d.results ?? []).map((r: any) => ({ name: r.name, country: r.country ?? null, countryCode: r.country_code ?? null, region: r.admin1 ?? null, latitude: r.latitude, longitude: r.longitude, timezone: r.timezone ?? null, population: r.population ?? null, elevation: r.elevation ?? null }));
}
async function resolvePlace(b: Record<string, unknown>) {
  const lat = numIn(b.lat ?? b.latitude), lon = numIn(b.lon ?? b.lng ?? b.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon)) return { name: null, latitude: lat, longitude: lon, country: null, timezone: null };
  const place = (await geocode(str(b.location) || str(b.city) || str(b.place)))[0];
  if (!place) throw new UpstreamError(`Place not found: ${str(b.location) || str(b.city)}`);
  return place;
}
const placeInput: Validate = (b) => {
  const lat = numIn(b.lat ?? b.latitude), lon = numIn(b.lon ?? b.lng ?? b.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { ok: `${lat},${lon}` };
  return needOne(b, ["location", "city", "place"], 'Pass "location" (city or place name) or "lat" and "lon"');
};
const placeProps = { location: { type: "string", description: "City or place name (e.g. Paris, Tokyo, Dublin IE)" }, lat: { type: "number" }, lon: { type: "number" } };

// ---------- crypto helpers ----------
export async function spot(symbol: string, quote = "USD") {
  const pair = `${symbol.toUpperCase()}-${quote.toUpperCase()}`;
  const [sp, stats] = await Promise.all([
    getJsonAny([`https://api.coinbase.com/v2/prices/${pair}/spot`], 20),
    getJsonAny([`https://api.exchange.coinbase.com/products/${pair}/stats`], 30).catch(() => null),
  ]);
  const price = Number(sp?.data?.amount);
  const open = stats ? Number(stats.open) : NaN;
  return {
    symbol: symbol.toUpperCase(), quote: quote.toUpperCase(), price,
    change24hPct: Number.isFinite(open) && open > 0 ? Math.round(((price - open) / open) * 10000) / 100 : null,
    high24h: stats ? Number(stats.high) : null, low24h: stats ? Number(stats.low) : null, volume24h: stats ? Number(stats.volume) : null,
    source: "Coinbase",
  };
}
const GECKO_NET: Record<string, string> = { ethereum: "eth", eth: "eth", base: "base", bsc: "bsc", arbitrum: "arbitrum", polygon: "polygon_pos", optimism: "optimism", avalanche: "avax", solana: "solana", sol: "solana" };
export const RPC: Record<string, { urls: string[]; native: string }> = {
  ethereum: { native: "ETH", urls: ["https://ethereum-rpc.publicnode.com", "https://eth.llamarpc.com", "https://1rpc.io/eth", "https://eth.drpc.org", "https://cloudflare-eth.com"] },
  base: { native: "ETH", urls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.llamarpc.com", "https://1rpc.io/base", "https://base.drpc.org"] },
  arbitrum: { native: "ETH", urls: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com", "https://1rpc.io/arb", "https://arbitrum.drpc.org"] },
  optimism: { native: "ETH", urls: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com", "https://1rpc.io/op", "https://optimism.drpc.org"] },
  polygon: { native: "POL", urls: ["https://polygon-bor-rpc.publicnode.com", "https://polygon.llamarpc.com", "https://1rpc.io/matic", "https://polygon.drpc.org"] },
  bsc: { native: "BNB", urls: ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com", "https://1rpc.io/bnb", "https://bsc.drpc.org"] },
  avalanche: { native: "AVAX", urls: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com", "https://1rpc.io/avax/c", "https://avax.drpc.org"] },
};
export async function rpc(urls: string[], method: string, params: unknown[] = []) {
  let last = "no RPC answered";
  for (const u of urls) {
    try {
      const d = await getJson(u, 5000, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      if (d?.result !== undefined && d.result !== null) return d.result;
      last = d?.error?.message ?? "empty result";
    } catch (e) { last = (e as Error).message; }
  }
  throw new UpstreamError(last);
}


// ---------- shared helpers for upgraded tools ----------
function moonPhase(dateIso: string) {
  const days = (Date.parse(`${dateIso}T12:00:00Z`) - Date.UTC(2000, 0, 6, 18, 14)) / 86_400_000;
  const f = ((days % 29.530588853) + 29.530588853) % 29.530588853 / 29.530588853;
  return f < 0.03 || f > 0.97 ? "new moon" : f < 0.22 ? "waxing crescent" : f < 0.28 ? "first quarter" : f < 0.47 ? "waxing gibbous" : f < 0.53 ? "full moon" : f < 0.72 ? "waning gibbous" : f < 0.78 ? "last quarter" : "waning crescent";
}
export const CG_ID: Record<string, string> = { BTC: "bitcoin", ETH: "ethereum", SOL: "solana", XRP: "ripple", BNB: "binancecoin", DOGE: "dogecoin", ADA: "cardano", AVAX: "avalanche-2", LINK: "chainlink", DOT: "polkadot", TRX: "tron", TON: "the-open-network", MATIC: "matic-network", POL: "polygon-ecosystem-token", SHIB: "shiba-inu", LTC: "litecoin", BCH: "bitcoin-cash", UNI: "uniswap", ATOM: "cosmos", XLM: "stellar", NEAR: "near", APT: "aptos", ARB: "arbitrum", OP: "optimism", SUI: "sui", PEPE: "pepe", USDC: "usd-coin", USDT: "tether", DAI: "dai", AAVE: "aave", HYPE: "hyperliquid", TAO: "bittensor", WIF: "dogwifcoin", BONK: "bonk", ENA: "ethena", INJ: "injective-protocol", FIL: "filecoin", ETC: "ethereum-classic", HBAR: "hedera-hashgraph", ICP: "internet-computer", RENDER: "render-token", MKR: "maker", LDO: "lido-dao", CRV: "curve-dao-token", JUP: "jupiter-exchange-solana", TIA: "celestia", SEI: "sei-network", STX: "blockstack", VIRTUAL: "virtual-protocol", BRETT: "based-brett" };
export const LLAMA_CHAIN: Record<string, string> = { ethereum: "ethereum", eth: "ethereum", base: "base", bsc: "bsc", bnb: "bsc", arbitrum: "arbitrum", arb: "arbitrum", polygon: "polygon", optimism: "optimism", op: "optimism", avalanche: "avax", avax: "avax", solana: "solana", sol: "solana", tron: "tron", sui: "sui", aptos: "aptos", blast: "blast", linea: "linea", scroll: "scroll", zksync: "era", mantle: "mantle", sonic: "sonic", hyperliquid: "hyperliquid" };

function qrPayload(b: Record<string, unknown>): string {
  const t = (str(b.type) || "text").toLowerCase();
  const esc = (s: string) => s.replace(/([\\;,:"])/g, "\\$1");
  switch (t) {
    case "text": case "url": { const x = typeof b.text === "string" ? b.text : str(b.url); if (!x) throw new Error('Pass "text"'); return x; }
    case "wifi": { if (!str(b.ssid)) throw new Error('Pass "ssid"'); const sec = (str(b.security) || "WPA").toUpperCase(); return `WIFI:T:${sec === "NOPASS" ? "nopass" : sec};S:${esc(str(b.ssid))};${sec === "NOPASS" ? "" : `P:${esc(str(b.password))};`}${b.hidden === true ? "H:true;" : ""};`; }
    case "vcard": { if (!str(b.name)) throw new Error('Pass "name"'); return ["BEGIN:VCARD", "VERSION:3.0", `FN:${str(b.name)}`, str(b.org) && `ORG:${str(b.org)}`, str(b.phone) && `TEL:${str(b.phone)}`, str(b.email) && `EMAIL:${str(b.email)}`, str(b.url) && `URL:${str(b.url)}`, "END:VCARD"].filter(Boolean).join("\n"); }
    case "email": { if (!str(b.email)) throw new Error('Pass "email"'); const qs = new URLSearchParams(Object.fromEntries([["subject", str(b.subject)], ["body", str(b.body)]].filter(([, v]) => v))).toString(); return `mailto:${str(b.email)}${qs ? `?${qs}` : ""}`; }
    case "sms": { if (!str(b.phone)) throw new Error('Pass "phone"'); return `SMSTO:${str(b.phone)}:${str(b.message)}`; }
    case "geo": { const la = numIn(b.lat), lo = numIn(b.lon); if (!Number.isFinite(la) || !Number.isFinite(lo)) throw new Error('Pass "lat" and "lon"'); return `geo:${la},${lo}`; }
    case "crypto": {
      const coin = (str(b.coin) || "ethereum").toLowerCase(), a = str(b.address), amt = numIn(b.amount);
      if (!a) throw new Error('Pass "address"');
      if (coin === "ethereum" || coin === "eth") { if (!/^0x[a-fA-F0-9]{40}$/.test(a)) throw new Error("Invalid Ethereum address"); return `ethereum:${a}${Number.isFinite(amt) ? `?value=${BigInt(Math.round(amt * 1e9)) * 1000000000n}` : ""}`; }
      if (coin === "bitcoin" || coin === "btc") return `bitcoin:${a}${Number.isFinite(amt) ? `?amount=${amt}` : ""}`;
      if (coin === "solana" || coin === "sol") return `solana:${a}${Number.isFinite(amt) ? `?amount=${amt}` : ""}`;
      throw new Error("coin must be ethereum, bitcoin or solana");
    }
    default: throw new Error("type must be text, url, wifi, vcard, email, sms, geo or crypto");
  }
}

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf: Uint8Array) => { let c = 0xffffffff; for (const x of buf) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
async function qrPng(q: any, n: number, scale: number, fg: string, bg: string): Promise<string> {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const F = rgb(fg), B = rgb(bg);
  const w = (n + 8) * scale, row = 1 + w * 3;
  const raw = new Uint8Array(w * row);
  for (let y = 0; y < w; y++) {
    raw[y * row] = 0;
    const my = Math.floor(y / scale) - 4;
    for (let x = 0; x < w; x++) {
      const mx = Math.floor(x / scale) - 4;
      const dark = my >= 0 && my < n && mx >= 0 && mx < n && q.isDark(my, mx);
      const c = dark ? F : B, o = y * row + 1 + x * 3;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2];
    }
  }
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4); out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, w); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array())];
  const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0; for (const p of parts) { all.set(p, off); off += p.length; }
  let bin = ""; for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode(...all.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---------- services ----------
export const MORE: Micro[] = [
  make({
    path: "/api/weather",
    priceUsd: "0.002",
    description: "Use when an agent needs current weather or a forecast for any place (trips, logistics, events, delivery, outdoor plans). Current conditions with feels-like, wind and gusts, UV, pressure, clouds and air quality; hourly for the next 24 h; daily up to 16 days with rain chance, sunrise/sunset and moon phase; plus ready-made alerts (heat, freeze, storm, heavy rain, high UV, snow, bad air). City or lat/lon, metric or imperial. Under 1 s.",
    tags: ["weather", "forecast", "temperature", "rain", "alerts", "travel", "logistics", "planning"],
    inputExample: { location: "Dublin", days: 3 },
    inputSchema: props({ ...placeProps, days: { type: "number", description: "Forecast days (1-16, default 7)" }, hourly: { type: "boolean", description: "Include next 24 hours (default true)" }, units: { type: "string", description: "metric (default) or imperial" } }, []),
    outputExample: { place: { name: "Dublin", country: "Ireland", timezone: "Europe/Dublin" }, current: { temperature: 9.1, feelsLike: 6.2, conditions: "partly cloudy", windSpeed: 22, windGusts: 41, uvIndex: 1, usAqi: 21 }, alerts: [{ date: "2026-12-05", type: "wind", detail: "Gusts up to 74 km/h" }], daily: [{ date: "2026-12-04", min: 5, max: 10, rainChancePct: 40, moonPhase: "waning gibbous" }] },
    validate: placeInput,
    run: async (_e, _i, b) => {
      const p = await resolvePlace(b);
      const days = Math.min(Math.max(Number(b.days) || 7, 1), 16);
      const imperial = str(b.units).toLowerCase() === "imperial";
      const u = imperial ? "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch" : "";
      const [d, aq] = await Promise.all([
        getJsonAny([`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index,visibility&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,uv_index&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_sum,precipitation_hours,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,uv_index_max,sunrise,sunset&timezone=auto&forecast_days=${days}${u}`], 600),
        getJsonAny([`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.latitude}&longitude=${p.longitude}&current=us_aqi,european_aqi,pm2_5`], 900).catch(() => null),
      ]);
      const c = d.current ?? {};
      const T = imperial ? { heat: 95, freeze: 32, gust: 43, rain: 0.8 } : { heat: 35, freeze: 0, gust: 70, rain: 20 };
      const daily = (d.daily?.time ?? []).map((t: string, i: number) => {
        const x = d.daily;
        return { date: t, conditions: WMO[x.weather_code[i]] ?? null, min: x.temperature_2m_min[i], max: x.temperature_2m_max[i], feelsLikeMin: x.apparent_temperature_min?.[i], feelsLikeMax: x.apparent_temperature_max?.[i], rainChancePct: x.precipitation_probability_max?.[i] ?? null, precipitation: x.precipitation_sum[i], precipitationHours: x.precipitation_hours?.[i], maxWind: x.wind_speed_10m_max[i], maxGusts: x.wind_gusts_10m_max?.[i], uvIndexMax: x.uv_index_max?.[i], sunrise: x.sunrise?.[i], sunset: x.sunset?.[i], moonPhase: moonPhase(t), _code: x.weather_code[i] };
      });
      const alerts: { date: string; type: string; detail: string }[] = [];
      const unitT = imperial ? "°F" : "°C", unitW = imperial ? "mph" : "km/h", unitP = imperial ? "in" : "mm";
      for (const x of daily) {
        if (x.max >= T.heat) alerts.push({ date: x.date, type: "heat", detail: `High of ${x.max}${unitT}` });
        if (x.min <= T.freeze) alerts.push({ date: x.date, type: "freeze", detail: `Low of ${x.min}${unitT}` });
        if ((x.maxGusts ?? 0) >= T.gust) alerts.push({ date: x.date, type: "wind", detail: `Gusts up to ${x.maxGusts} ${unitW}` });
        if (x.precipitation >= T.rain) alerts.push({ date: x.date, type: "heavy rain", detail: `${x.precipitation} ${unitP} expected` });
        if ((x.uvIndexMax ?? 0) >= 8) alerts.push({ date: x.date, type: "uv", detail: `UV index ${x.uvIndexMax}` });
        if (x._code >= 95) alerts.push({ date: x.date, type: "thunderstorm", detail: x.conditions ?? "thunderstorm" });
        if ((x._code >= 71 && x._code <= 77) || x._code === 85 || x._code === 86) alerts.push({ date: x.date, type: "snow", detail: x.conditions ?? "snow" });
        delete (x as any)._code;
      }
      const aqi = aq?.current?.us_aqi;
      if (aqi > 150) alerts.push({ date: daily[0]?.date, type: "air quality", detail: `US AQI ${aqi}` });
      let hourly: unknown[] | undefined;
      if (b.hourly !== false && b.hourly !== "false" && d.hourly?.time) {
        const start = Math.max(0, d.hourly.time.findIndex((t: string) => t >= String(c.time).slice(0, 13)));
        hourly = d.hourly.time.slice(start, start + 24).map((t: string, k: number) => {
          const i = start + k, h = d.hourly;
          return { time: t, temperature: h.temperature_2m[i], feelsLike: h.apparent_temperature[i], rainChancePct: h.precipitation_probability?.[i] ?? null, precipitation: h.precipitation[i], wind: h.wind_speed_10m[i], gusts: h.wind_gusts_10m?.[i], uvIndex: h.uv_index?.[i], conditions: WMO[h.weather_code[i]] ?? null };
        });
      }
      return {
        place: { ...p, timezone: d.timezone ?? p.timezone },
        units: { temperature: unitT, wind: unitW, precipitation: unitP },
        current: { time: c.time, temperature: c.temperature_2m, feelsLike: c.apparent_temperature, conditions: WMO[c.weather_code] ?? null, isDay: c.is_day === 1, humidityPct: c.relative_humidity_2m, precipitation: c.precipitation, cloudCoverPct: c.cloud_cover, pressureHpa: c.pressure_msl, windSpeed: c.wind_speed_10m, windDirectionDeg: c.wind_direction_10m, windGusts: c.wind_gusts_10m, uvIndex: c.uv_index, visibilityM: c.visibility, usAqi: aqi ?? null, europeanAqi: aq?.current?.european_aqi ?? null, pm2_5: aq?.current?.pm2_5 ?? null },
        alerts,
        hourly,
        daily,
        source: "Open-Meteo (national weather services, CAMS air quality)",
      };
    },
  }),
  make({
    path: "/api/air-quality",
    priceUsd: "0.002",
    description: "Use when an agent needs air quality or pollen for a place (health, allergies, travel, outdoor activity). Current US and European AQI with a plain-language level, PM2.5, PM10, ozone, NO2, CO, dust and UV, pollen levels (Europe), and the worst AQI expected in the next 24 h. City or lat/lon. Under 1 s.",
    tags: ["air-quality", "aqi", "pollution", "pollen", "health", "allergy", "environment", "travel"],
    inputExample: { location: "Delhi" },
    inputSchema: props(placeProps, []),
    outputExample: { place: { name: "Delhi", country: "India" }, usAqi: 168, level: "unhealthy", pm2_5: 88.4, next24hMaxUsAqi: 190, pollen: { grass: 0.3 } },
    validate: placeInput,
    run: async (_e, _i, b) => {
      const p = await resolvePlace(b);
      const d = await getJsonAny([`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.latitude}&longitude=${p.longitude}&current=european_aqi,us_aqi,pm10,pm2_5,ozone,nitrogen_dioxide,carbon_monoxide,sulphur_dioxide,dust,uv_index,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen&hourly=us_aqi&forecast_days=2&timezone=auto`], 900);
      const c = d.current ?? {};
      const level = (a: number) => !Number.isFinite(a) ? null : a <= 50 ? "good" : a <= 100 ? "moderate" : a <= 150 ? "unhealthy for sensitive groups" : a <= 200 ? "unhealthy" : a <= 300 ? "very unhealthy" : "hazardous";
      const start = Math.max(0, (d.hourly?.time ?? []).findIndex((t: string) => t >= String(c.time).slice(0, 13)));
      const next = (d.hourly?.us_aqi ?? []).slice(start, start + 24).filter((x: unknown) => typeof x === "number");
      const maxNext = next.length ? Math.max(...next) : null;
      const pollen = Object.fromEntries(["alder", "birch", "grass", "mugwort", "olive", "ragweed"].map((k) => [k, c[`${k}_pollen`] ?? null]).filter(([, v]) => v !== null));
      return { place: p, time: c.time, usAqi: c.us_aqi ?? null, europeanAqi: c.european_aqi ?? null, level: level(Number(c.us_aqi)), pm2_5: c.pm2_5 ?? null, pm10: c.pm10 ?? null, ozone: c.ozone ?? null, no2: c.nitrogen_dioxide ?? null, co: c.carbon_monoxide ?? null, so2: c.sulphur_dioxide ?? null, dust: c.dust ?? null, uvIndex: c.uv_index ?? null, next24hMaxUsAqi: maxNext, next24hLevel: maxNext !== null ? level(maxNext) : null, pollen: Object.keys(pollen).length ? pollen : null, units: "µg/m³ (pollen: grains/m³)", source: "Open-Meteo (Copernicus CAMS)" };
    },
  }),
  make({
    path: "/api/geocode",
    priceUsd: "0.001",
    description: "Use when an agent needs coordinates, country, region, timezone or local time for a place name (maps, logistics, scheduling across timezones). Returns the best matches with latitude/longitude, population and current local time. Under 1 s.",
    tags: ["geocoding", "location", "coordinates", "timezone", "maps", "places", "local-time"],
    inputExample: { location: "Springfield", count: 3 },
    inputSchema: props({ location: { type: "string", description: "Place name" }, count: { type: "number", description: "Max results (1-10, default 5)" } }, ["location"]),
    outputExample: { query: "Springfield", results: [{ name: "Springfield", country: "United States", region: "Illinois", latitude: 39.8, longitude: -89.64, timezone: "America/Chicago", localTime: "2026-12-04 02:15" }] },
    validate: (b) => needOne(b, ["location", "place", "city", "query"], 'Pass "location" (place name)'),
    run: async (_e, q, b) => {
      const res = await geocode(q, Math.min(Math.max(Number(b.count) || 5, 1), 10));
      const now = new Date();
      return {
        query: q,
        results: res.map((r: any) => ({ ...r, localTime: r.timezone ? new Intl.DateTimeFormat("sv-SE", { timeZone: r.timezone, dateStyle: "short", timeStyle: "short" }).format(now) : null })),
        source: "Open-Meteo / GeoNames",
      };
    },
  }),

  make({
    path: "/api/fx-rate",
    priceUsd: "0.001",
    description: "Use when an agent must convert money or needs official exchange rates (pricing, invoices, travel budgets, finance reports). ECB reference rates for 30+ currencies: latest or any past date, converted amount and inverse rate, or a history between two dates with average, min, max and % change. Under 1 s.",
    tags: ["currency", "exchange-rate", "fx", "conversion", "finance", "pricing", "ecb", "history"],
    inputExample: { from: "USD", to: "EUR,GBP", amount: 250 },
    inputSchema: props({ from: { type: "string", description: "ISO code, e.g. USD" }, to: { type: "string", description: "One or more codes, comma-separated" }, amount: { type: "number" }, date: { type: "string", description: "YYYY-MM-DD for a past rate" }, start: { type: "string", description: "History start YYYY-MM-DD" }, end: { type: "string", description: "History end YYYY-MM-DD (default today)" } }, ["from", "to"]),
    outputExample: { from: "USD", amount: 250, date: "2026-12-03", rates: { EUR: 0.9213 }, inverse: { EUR: 1.0854 }, converted: { EUR: 230.33 } },
    validate: (b) => /^[A-Za-z]{3}$/.test(str(b.from)) && /^[A-Za-z]{3}(,[A-Za-z]{3})*$/.test(str(b.to).replace(/\s/g, "")) ? { ok: str(b.from) } : { error: 'Pass "from" and "to" as ISO currency codes (e.g. USD, EUR)' },
    run: async (_e, _i, b) => {
      const from = str(b.from).toUpperCase(), to = str(b.to).replace(/\s/g, "").toUpperCase();
      const amount = Number(b.amount) || 1;
      const isDate = (x: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(str(x));
      const r4 = (x: number) => Math.round(x * 1e6) / 1e6;
      if (isDate(b.start)) {
        const end = isDate(b.end) ? str(b.end) : "";
        const d = await getJsonAny([`https://api.frankfurter.dev/v1/${str(b.start)}..${end}?base=${from}&symbols=${to}`, `https://api.frankfurter.app/${str(b.start)}..${end}?from=${from}&to=${to}`], 3600);
        const dates = Object.keys(d.rates ?? {}).sort();
        const stats = Object.fromEntries(to.split(",").map((cur) => {
          const s = dates.map((x) => Number(d.rates[x][cur])).filter(Number.isFinite);
          if (!s.length) return [cur, null];
          return [cur, { first: s[0], last: s[s.length - 1], average: r4(s.reduce((a, v) => a + v, 0) / s.length), min: Math.min(...s), max: Math.max(...s), changePct: Math.round(((s[s.length - 1] - s[0]) / s[0]) * 10000) / 100 }];
        }));
        return { from, start: d.start_date, end: d.end_date, points: dates.length, stats, series: Object.fromEntries(dates.map((x) => [x, d.rates[x]])), source: "European Central Bank (via Frankfurter)" };
      }
      const date = isDate(b.date) ? str(b.date) : "latest";
      const d = await getJsonAny([`https://api.frankfurter.dev/v1/${date}?base=${from}&symbols=${to}`, `https://api.frankfurter.app/${date}?from=${from}&to=${to}`], 1800);
      const rates = d.rates ?? {};
      return { from, amount, date: d.date, rates, inverse: Object.fromEntries(Object.entries(rates).map(([k, v]) => [k, r4(1 / Number(v))])), converted: Object.fromEntries(Object.entries(rates).map(([k, v]) => [k, Math.round(amount * Number(v) * 100) / 100])), source: "European Central Bank (via Frankfurter)" };
    },
  }),
  make({
    path: "/api/crypto-price",
    priceUsd: "0.002",
    description: "Use when an agent needs crypto prices: one or up to 25 assets per call by symbol (BTC,ETH,SOL) with 24h change, high, low and volume; any token by chain:address (base:0x..., solana:...); a historical price at a past time; or, with no input, the majors. Under 1 s.",
    tags: ["crypto", "price", "bitcoin", "ethereum", "token-price", "market-data", "trading", "portfolio"],
    inputExample: { symbols: "BTC,ETH,SOL" },
    inputSchema: props({ symbols: { type: "string", description: "Comma-separated symbols, e.g. BTC,ETH (max 25)" }, symbol: { type: "string" }, tokens: { type: "string", description: "Comma-separated chain:address, e.g. base:0x532f...,solana:DezX..." }, address: { type: "string" }, chain: { type: "string" }, at: { type: "string", description: "Past time (unix seconds or ISO date) for a historical price" }, quote: { type: "string", description: "Quote currency for symbols (default USD)" } }, []),
    outputExample: { prices: [{ symbol: "BTC", price: 50601.15, change24hPct: -9.29, high24h: 56010, low24h: 50120, volume24h: 25110.4, source: "Coinbase" }] },
    validate: () => ({ ok: "prices" }),
    run: async (_e, _i, b) => {
      const quote = (str(b.quote) || "USD").toUpperCase();
      const syms = (str(b.symbols) || str(b.symbol)).split(/[,\s]+/).filter((x) => /^[A-Za-z0-9]{2,12}$/.test(x)).slice(0, 25);
      const toks = (str(b.tokens) ? str(b.tokens).split(/[,\s]+/) : str(b.address) ? [`${str(b.chain) || "ethereum"}:${str(b.address)}`] : [])
        .map((t) => { const [c, a] = t.split(":"); return LLAMA_CHAIN[c?.toLowerCase()] && a ? `${LLAMA_CHAIN[c.toLowerCase()]}:${a}` : null; }).filter(Boolean).slice(0, 25) as string[];
      const at = str(b.at) ? (/^\d+$/.test(str(b.at)) ? Number(str(b.at)) : Math.floor(Date.parse(str(b.at)) / 1000)) : null;
      const list = !syms.length && !toks.length ? ["BTC", "ETH", "SOL", "XRP", "BNB", "DOGE", "ADA", "AVAX", "LINK", "DOT"] : syms;
      if (at) {
        const ids = [...list.map((s) => CG_ID[s.toUpperCase()] ? `coingecko:${CG_ID[s.toUpperCase()]}` : null).filter(Boolean), ...toks] as string[];
        if (!ids.length) throw new UpstreamError("Historical prices need known symbols (BTC, ETH, SOL...) or chain:address tokens");
        const d = await getJsonAny([`https://coins.llama.fi/prices/historical/${at}/${ids.join(",")}`], 3600);
        return { at: new Date(at * 1000).toISOString(), prices: Object.entries(d.coins ?? {}).map(([id, v]: [string, any]) => ({ id, symbol: v.symbol, price: v.price, timestamp: new Date(v.timestamp * 1000).toISOString(), confidence: v.confidence ?? null })), source: "DefiLlama" };
      }
      const out: unknown[] = [];
      if (list.length) out.push(...await Promise.all(list.map((s) => spot(s, quote).catch(async () => {
        const id = CG_ID[s.toUpperCase()];
        if (!id) return { symbol: s.toUpperCase(), error: "unknown symbol" };
        const d = await getJsonAny([`https://coins.llama.fi/prices/current/coingecko:${id}`], 30).catch(() => null);
        const v = d?.coins?.[`coingecko:${id}`];
        return v ? { symbol: s.toUpperCase(), quote: "USD", price: v.price, source: "DefiLlama" } : { symbol: s.toUpperCase(), error: "price unavailable" };
      }))));
      if (toks.length) {
        const [d, ch] = await Promise.all([
          getJsonAny([`https://coins.llama.fi/prices/current/${toks.join(",")}`], 30),
          getJsonAny([`https://coins.llama.fi/percentage/${toks.join(",")}?period=24h`], 60).catch(() => null),
        ]);
        for (const t of toks) {
          const v = d?.coins?.[t];
          out.push(v ? { token: t, symbol: v.symbol, price: v.price, change24hPct: ch?.coins?.[t] !== undefined ? Math.round(ch.coins[t] * 100) / 100 : null, decimals: v.decimals ?? null, confidence: v.confidence ?? null, source: "DefiLlama" } : { token: t, error: "not found" });
        }
      }
      return { quote, prices: out };
    },
  }),
  make({
    path: "/api/gas-price",
    priceUsd: "0.001",
    description: "Use when an agent is about to send an on-chain transaction and must pick a fee. Live slow/standard/fast priority fees, next base fee (from the last blocks) and the USD cost of a transfer at each speed, on Ethereum, Base, Arbitrum, Optimism, Polygon, BSC and Avalanche (one chain or all). Redundant public RPCs. Under 2 s.",
    tags: ["gas", "gas-price", "fees", "eip-1559", "ethereum", "base", "transactions", "evm"],
    inputExample: { chain: "base" },
    inputSchema: props({ chain: { type: "string", description: "ethereum, base, arbitrum, optimism, polygon, bsc, avalanche, or all (default)" } }, []),
    outputExample: { chains: [{ chain: "ethereum", block: 22000000, nextBaseFeeGwei: 0.61, slow: { gwei: 0.62, transferUsd: 0.02 }, standard: { gwei: 0.65, transferUsd: 0.021 }, fast: { gwei: 0.9, transferUsd: 0.029 } }] },
    validate: (b) => !str(b.chain) || str(b.chain).toLowerCase() === "all" || RPC[str(b.chain).toLowerCase()] ? { ok: str(b.chain) || "all" } : { error: `chain must be one of: ${Object.keys(RPC).join(", ")}, all` },
    run: async (_e, c) => {
      const chains = c.toLowerCase() === "all" ? Object.keys(RPC) : [c.toLowerCase()];
      const prices: Record<string, number> = {};
      await Promise.all([...new Set(chains.map((x) => RPC[x].native))].map(async (n) => { try { prices[n] = (await spot(n)).price; } catch { /* no price */ } }));
      const res = await Promise.all(chains.map(async (ch) => {
        const np = prices[RPC[ch].native];
        const cost = (gwei: number) => (np ? Math.round(21000 * gwei * 1e-9 * np * 1e6) / 1e6 : null);
        const r = (x: number) => Math.round(x * 10000) / 10000;
        try {
          const fh = await rpc(RPC[ch].urls, "eth_feeHistory", ["0x5", "latest", [10, 50, 90]]).catch(() => null);
          if (fh?.baseFeePerGas?.length) {
            const base = parseInt(fh.baseFeePerGas[fh.baseFeePerGas.length - 1], 16) / 1e9;
            const pct = (k: number) => { const v = (fh.reward ?? []).map((x: string[]) => parseInt(x[k], 16) / 1e9).filter(Number.isFinite); return v.length ? v.reduce((a: number, b: number) => a + b, 0) / v.length : 0; };
            const sp = { slow: base + pct(0), standard: base + pct(1), fast: base * 1.125 + pct(2) };
            return { chain: ch, block: parseInt(fh.oldestBlock, 16) + (fh.baseFeePerGas.length - 2), nextBaseFeeGwei: r(base), slow: { gwei: r(sp.slow), transferUsd: cost(sp.slow) }, standard: { gwei: r(sp.standard), transferUsd: cost(sp.standard) }, fast: { gwei: r(sp.fast), transferUsd: cost(sp.fast) }, nativeToken: RPC[ch].native, nativePriceUsd: np ?? null };
          }
          const g = parseInt(await rpc(RPC[ch].urls, "eth_gasPrice"), 16) / 1e9;
          return { chain: ch, gasPriceGwei: r(g), standard: { gwei: r(g), transferUsd: cost(g) }, nativeToken: RPC[ch].native, nativePriceUsd: np ?? null };
        } catch (e) {
          return { chain: ch, error: (e as Error).message };
        }
      }));
      return { chains: res, note: "transferUsd = 21,000 gas (simple native transfer). L2s also pay a small L1 data fee." };
    },
  }),
  make({
    path: "/api/prediction-markets",
    priceUsd: "0.005",
    description: "Use when an agent needs live crowd odds on a future event (elections, crypto prices, sports, Fed, tech). Searches Polymarket and Kalshi in one call and returns each market with outcome probabilities, 24h volume, liquidity, close date and link, sorted by activity; no query returns the most traded. Not charged when nothing matches. Under 3 s.",
    tags: ["prediction-markets", "polymarket", "kalshi", "odds", "forecasting", "probability", "events", "trading"],
    inputExample: { query: "bitcoin", limit: 5 },
    inputSchema: props({ query: { type: "string", description: "Keywords (optional)" }, venue: { type: "string", description: "all (default), polymarket or kalshi" }, limit: { type: "number", description: "Max markets (1-30, default 10)" } }, []),
    outputExample: { query: "bitcoin", markets: [{ venue: "polymarket", question: "Will Bitcoin reach $150k by December 31?", outcomes: [{ name: "Yes", probability: 0.23 }, { name: "No", probability: 0.77 }], volume24hUsd: 1250000, liquidityUsd: 830000, closes: "2026-12-31", url: "https://polymarket.com/event/..." }] },
    validate: () => ({ ok: "markets" }),
    run: async (_e, _i, b) => {
      const q = str(b.query).toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      const match = (s: string) => !words.length || words.every((w) => s.toLowerCase().includes(w));
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 30);
      const venue = str(b.venue).toLowerCase() || "all";
      const parse = (v: unknown) => { try { return typeof v === "string" ? JSON.parse(v) : v ?? []; } catch { return []; } };
      const tasks: Promise<any[]>[] = [];
      if (venue !== "kalshi") tasks.push(getJsonAny([`https://gamma-api.polymarket.com/markets?active=true&closed=false&archived=false&limit=500&order=volume24hr&ascending=false`], 60).then((list: any[]) => (Array.isArray(list) ? list : []).filter((m) => match(`${m.question} ${m.slug} ${m.description ?? ""}`)).map((m) => {
        const names: string[] = parse(m.outcomes), pr: string[] = parse(m.outcomePrices);
        return { venue: "polymarket", question: m.question, outcomes: names.map((n, i) => ({ name: n, probability: pr[i] !== undefined ? Number(pr[i]) : null })), volume24hUsd: m.volume24hr ?? 0, liquidityUsd: m.liquidityNum ?? (m.liquidity ? Number(m.liquidity) : null), closes: m.endDate ?? null, url: m.events?.[0]?.slug ? `https://polymarket.com/event/${m.events[0].slug}` : `https://polymarket.com/market/${m.slug}` };
      })).catch(() => []));
      if (venue !== "polymarket") tasks.push(getJsonAny([`https://api.elections.kalshi.com/trade-api/v2/events?status=open&with_nested_markets=true&limit=200`], 60).then((d: any) => (d.events ?? []).flatMap((ev: any) => (ev.markets ?? []).filter((m: any) => match(`${ev.title} ${ev.sub_title ?? ""} ${m.title ?? ""} ${m.yes_sub_title ?? ""}`)).map((m: any) => {
        const yes = (m.last_price ?? m.yes_bid ?? 0) / 100;
        return { venue: "kalshi", question: m.title || ev.title, outcomes: [{ name: m.yes_sub_title || "Yes", probability: yes }, { name: m.no_sub_title || "No", probability: Math.round((1 - yes) * 100) / 100 }], volume24hUsd: m.volume_24h ?? 0, liquidityUsd: m.liquidity ? m.liquidity / 100 : null, closes: m.close_time ?? null, url: `https://kalshi.com/markets/${String(ev.series_ticker ?? m.event_ticker ?? "").toLowerCase()}` };
      }))).catch(() => []));
      const markets = (await Promise.all(tasks)).flat().sort((a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0)).slice(0, limit);
      if (!markets.length) throw new UpstreamError(q ? `No open market matches "${q}" (not charged)` : "Markets unavailable right now (not charged)");
      return { query: q || null, venues: venue === "all" ? ["polymarket", "kalshi"] : [venue], markets, source: "Polymarket, Kalshi" };
    },
  }),
  make({
    path: "/api/news",
    priceUsd: "0.005",
    description: "Use when an agent needs the latest news about a company, person, token, place or topic. Returns headlines from the last 7 days with source, link, publish time and image, from worldwide news monitoring (GDELT), filterable by language and country. Under 3 s.",
    tags: ["news", "headlines", "current-events", "monitoring", "research", "media", "sentiment"],
    inputExample: { query: "Coinbase x402", limit: 10 },
    inputSchema: props({ query: { type: "string", description: "Search terms" }, lang: { type: "string", description: "Language code (default en)" }, country: { type: "string", description: "Country code (default US)" }, limit: { type: "number", description: "Max items (1-30, default 10)" } }, ["query"]),
    outputExample: { query: "Coinbase x402", items: [{ title: "Coinbase expands x402 payments", source: "CoinDesk", link: "https://...", published: "2026-12-03T14:02:00Z" }] },
    validate: (b) => needOne(b, ["query", "q", "topic"], 'Pass "query"'),
    run: async (_e, q, b) => {
      const LANGS: Record<string, string> = { en: "english", fr: "french", es: "spanish", de: "german", it: "italian", pt: "portuguese", nl: "dutch", ar: "arabic", ja: "japanese", zh: "chinese", ru: "russian", ko: "korean", tr: "turkish" };
      const lang = LANGS[str(b.lang).toLowerCase()] ?? (str(b.lang) ? null : "english");
      const cc = /^[a-z]{2}$/i.test(str(b.country)) ? str(b.country).toUpperCase() : null;
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 30);
      const query = `${/\s/.test(q) ? `"${q.replace(/"/g, "")}"` : q}${lang ? ` sourcelang:${lang}` : ""}${cc ? ` sourcecountry:${cc}` : ""}`;
      const d = await getJsonAny([`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=${limit}&sort=datedesc&timespan=7d`], 300, {}, 20000);
      const ts = (t: string) => t ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}Z` : null;
      const items = (d?.articles ?? []).map((a: any) => ({ title: a.title, source: a.domain, link: a.url, published: ts(a.seendate), language: a.language ?? null, country: a.sourcecountry ?? null, image: a.socialimage || null }));
      const source = "GDELT Project (last 7 days)";
      return { query: q, items, source };
    },
  }),

  make({
    path: "/api/wikipedia",
    priceUsd: "0.001",
    description: "Use when an agent needs a quick, reliable summary of a person, company, place or concept, or wants to know what the world is reading today. Best-match Wikipedia summary with description, plain and HTML extract, image, Wikidata ID, last edit and attribution, in any language; or mode \"trending\" for the most-read articles of a day. Under 1 s.",
    tags: ["wikipedia", "knowledge", "summary", "facts", "research", "entities", "wikidata", "trending"],
    inputExample: { query: "Stripe (company)" },
    inputSchema: props({ query: { type: "string" }, lang: { type: "string", description: "Language edition (default en)" }, mode: { type: "string", description: "summary (default) or trending" }, date: { type: "string", description: "For trending: YYYY-MM-DD (default yesterday)" } }, []),
    outputExample: { title: "Stripe, Inc.", description: "Irish-American financial services company", extract: "Stripe, Inc. is...", wikidataId: "Q7624104", url: "https://en.wikipedia.org/wiki/Stripe,_Inc.", lastEdited: "2026-11-30T10:00:00Z" },
    validate: (b) => str(b.mode).toLowerCase() === "trending" ? { ok: "trending" } : needOne(b, ["query", "title", "topic"], 'Pass "query", or "mode": "trending"'),
    run: async (_e, q, b) => {
      const lang = /^[a-z]{2,3}$/i.test(str(b.lang)) ? str(b.lang).toLowerCase() : "en";
      if (q === "trending" && str(b.mode).toLowerCase() === "trending") {
        const day = /^\d{4}-\d{2}-\d{2}$/.test(str(b.date)) ? str(b.date) : new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
        const [y, m, dd] = day.split("-");
        const d = await getJsonAny([`https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${lang}.wikipedia/all-access/${y}/${m}/${dd}`], 3600);
        const arts = (d.items?.[0]?.articles ?? []).filter((a: any) => !/^(Main_Page|Special:|Wikipedia:|Portal:|File:|Help:|Talk:|-)/.test(a.article) && !/Hauptseite|Accueil|Pagina_principale|Portada/.test(a.article)).slice(0, 25);
        return { mode: "trending", lang, date: day, articles: arts.map((a: any, i: number) => ({ rank: i + 1, title: a.article.replace(/_/g, " "), views: a.views, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(a.article)}` })), source: "Wikimedia pageviews" };
      }
      const s = await getJsonAny([`https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=1&namespace=0&format=json`], 3600);
      const title = s?.[1]?.[0];
      if (!title) throw new UpstreamError(`No Wikipedia article found for "${q}" (not charged)`);
      const d = await getJsonAny([`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`], 3600);
      return { query: q, title: d.title, description: d.description ?? null, extract: d.extract ?? null, extractHtml: d.extract_html ?? null, wikidataId: d.wikibase_item ?? null, url: d.content_urls?.desktop?.page ?? null, image: d.originalimage?.source ?? d.thumbnail?.source ?? null, coordinates: d.coordinates ?? null, lastEdited: d.timestamp ?? null, lang, attribution: `Wikipedia contributors, "${d.title}", CC BY-SA 4.0`, source: "Wikipedia" };
    },
  }),
  make({
    path: "/api/domain-available",
    priceUsd: "0.002",
    description: "Use when an agent is naming a product, company or project and needs to know if a domain is free to register. Checks registration (RDAP) and DNS for the domain and, optionally, the same name on other TLDs (.com .io .ai .co .dev .app...). Under 3 s.",
    tags: ["domain", "domain-availability", "naming", "branding", "rdap", "startup", "registration"],
    inputExample: { domain: "myagentshop.com", alternatives: true },
    inputSchema: props({ domain: { type: "string", description: "Domain name, e.g. example.com" }, alternatives: { type: "boolean", description: "Also check .com .io .ai .co .dev .app .xyz .net" } }, ["domain"]),
    outputExample: { domain: "myagentshop.com", available: true, alternatives: [{ domain: "myagentshop.io", available: false }] },
    validate: (b) => { const d = str(b.domain).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""); return /^([a-z0-9-]{1,63}\.)+[a-z]{2,24}$/.test(d) ? { ok: d } : { error: 'Pass "domain" like example.com' }; },
    run: async (_e, d, b) => {
      const check = async (dom: string) => {
        const [who, ns] = await Promise.all([rdap(dom), doh(dom, "NS")]);
        return { domain: dom, available: !who && ns.length === 0, registered: !!who || ns.length > 0, created: who?.created ?? null, expires: who?.expires ?? null, registrar: who?.registrar ?? null };
      };
      const main = await check(registrableDomain(d));
      const alts = b.alternatives === true || b.alternatives === "true"
        ? await Promise.all(["com", "io", "ai", "co", "dev", "app", "xyz", "net"].map((t) => `${main.domain.split(".")[0]}.${t}`).filter((x) => x !== main.domain).map(check))
        : [];
      return { ...main, alternatives: alts, note: "available = no registration record and no nameservers; confirm at a registrar (premium/reserved names exist)." };
    },
  }),

  make({
    path: "/api/ens",
    priceUsd: "0.002",
    description: "Use when an agent sees an ENS name (vitalik.eth) and needs the wallet address before sending funds, or has an address and wants its name and profile. Forward and reverse resolution for up to 20 names or addresses per call, with avatar and profile records (X, GitHub, website, email, description). Under 2 s.",
    tags: ["ens", "ethereum", "wallet", "name-resolution", "web3", "identity", "address", "profile"],
    inputExample: { names: "vitalik.eth,nick.eth" },
    inputSchema: props({ name: { type: "string", description: "ENS name or 0x address" }, names: { type: "string", description: "Up to 20, comma-separated" } }, []),
    outputExample: { results: [{ input: "vitalik.eth", name: "vitalik.eth", address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", avatar: "https://...", records: { twitter: "VitalikButerin", github: "vbuterin", url: "https://vitalik.ca" } }] },
    validate: (b) => {
      const list = (str(b.names) || str(b.name) || str(b.address)).split(/[,\s]+/).filter(Boolean);
      return list.length && list.length <= 20 && list.every((n) => /^0x[a-fA-F0-9]{40}$/.test(n) || /^[^\s]+\.[a-z]{2,}$/i.test(n)) ? { ok: list.join(",") } : { error: 'Pass "name" or "names" (ENS names like vitalik.eth or 0x addresses, max 20)' };
    },
    run: async (_e, input) => {
      const results = await Promise.all(input.split(",").map(async (n) => {
        try {
          const d = await getJsonAny([`https://api.ensdata.net/${encodeURIComponent(n.toLowerCase())}`], 600);
          const rec = Object.fromEntries(["twitter", "github", "url", "email", "description", "discord", "telegram", "location"].map((k) => [k, d[k] ?? d[`com.${k}`] ?? null]).filter(([, v]) => v));
          return { input: n, name: d.ens ?? d.ens_primary ?? null, address: d.address ?? null, avatar: d.avatar_url ?? d.avatar ?? null, records: rec, found: !!(d.address || d.ens) };
        } catch {
          try {
            const d = await getJsonAny([`https://api.ensideas.com/ens/resolve/${encodeURIComponent(n.toLowerCase())}`], 600);
            return { input: n, name: d.name ?? null, address: d.address ?? null, avatar: d.avatar ?? null, records: {}, found: !!(d.name || d.address) };
          } catch (e) { return { input: n, error: (e as Error).message }; }
        }
      }));
      return { results, source: "ENS (via ensdata / ensideas)" };
    },
  }),
  make({
    path: "/api/qr-code",
    priceUsd: "0.001",
    description: "Use when an agent needs a scannable QR code: a link, text, Wi-Fi login, contact card (vCard), email, SMS, map location or crypto payment request (ETH, BTC, SOL with amount). Returns PNG and SVG (base64 data URIs), with size, colors and error-correction level. Instant.",
    tags: ["qr-code", "qr", "generator", "png", "svg", "wifi", "vcard", "crypto-payments"],
    inputExample: { type: "crypto", coin: "ethereum", address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", amount: 0.01 },
    inputSchema: props({
      text: { type: "string", description: "Text or URL (type text/url)" },
      type: { type: "string", description: "text (default), url, wifi, vcard, email, sms, geo, crypto" },
      ssid: { type: "string" }, password: { type: "string" }, security: { type: "string", description: "WPA (default), WEP or nopass" },
      name: { type: "string" }, phone: { type: "string" }, email: { type: "string" }, org: { type: "string" }, url: { type: "string" },
      subject: { type: "string" }, body: { type: "string" }, message: { type: "string" }, lat: { type: "number" }, lon: { type: "number" },
      coin: { type: "string", description: "ethereum, bitcoin or solana" }, address: { type: "string" }, amount: { type: "number" },
      size: { type: "number", description: "PNG size in px (64-1024, default 300)" }, color: { type: "string", description: "Hex, default #000000" }, background: { type: "string", description: "Hex, default #ffffff" }, ecc: { type: "string", description: "L, M (default), Q or H" },
    }, []),
    outputExample: { type: "crypto", payload: "ethereum:0xd8dA...6045?value=1e16", png: "data:image/png;base64,...", svg: "data:image/svg+xml;base64,..." },
    validate: (b) => { try { const p = qrPayload(b); return p.length <= 1500 ? { ok: p } : { error: "Content too long (max 1500 chars)" }; } catch (e) { return { error: (e as Error).message }; } },
    run: async (_e, payload, b) => {
      const ecc = ["L", "M", "Q", "H"].includes(str(b.ecc).toUpperCase()) ? str(b.ecc).toUpperCase() : "M";
      const q = qrcode(0, ecc as any);
      q.addData(payload);
      q.make();
      const n = q.getModuleCount();
      const hex = (v: unknown, d: string) => (/^#?[0-9a-f]{6}$/i.test(str(v)) ? `#${str(v).replace("#", "")}` : d);
      const fg = hex(b.color, "#000000"), bg = hex(b.background, "#ffffff");
      const size = Math.min(Math.max(Number(b.size) || 300, 64), 1024);
      const scale = Math.max(1, Math.floor(size / (n + 8)));
      let svg = q.createSvgTag({ cellSize: scale, margin: scale * 4, scalable: true });
      svg = svg.replace(/fill="white"/g, `fill="${bg}"`).replace(/fill="black"/g, `fill="${fg}"`);
      const png = await qrPng(q, n, scale, fg, bg);
      return { type: str(b.type) || "text", payload, modules: n, ecc, sizePx: (n + 8) * scale, png: `data:image/png;base64,${png}`, svg: `data:image/svg+xml;base64,${btoa(svg)}` };
    },
  }),
  make({
    path: "/api/holidays",
    priceUsd: "0.001",
    description: "Use when an agent schedules meetings, deliveries, payroll or campaigns around public holidays and business days. Lists a country's public holidays (year or next upcoming, regional too), checks if a date is a business day, adds N business days to a date, counts business days between two dates, and lists long weekends. 100+ countries. Under 1 s.",
    tags: ["holidays", "business-days", "calendar", "scheduling", "working-days", "public-holidays", "planning", "hr"],
    inputExample: { country: "IE", mode: "add", date: "2026-12-22", days: 5 },
    inputSchema: props({ country: { type: "string", description: "ISO code, e.g. US, FR, IE" }, mode: { type: "string", description: "list (default), next, check, add, count, long-weekends" }, year: { type: "number" }, date: { type: "string", description: "YYYY-MM-DD (check/add)" }, days: { type: "number", description: "Business days to add (add, can be negative)" }, from: { type: "string" }, to: { type: "string" }, region: { type: "string", description: "Optional subdivision, e.g. DE-BY, US-CA" } }, ["country"]),
    outputExample: { country: "IE", mode: "add", date: "2026-12-22", days: 5, result: "2027-01-04", skippedHolidays: ["2026-12-25 Christmas Day", "2026-12-26 St. Stephen's Day"] },
    validate: (b) => /^[A-Za-z]{2}$/.test(str(b.country)) ? { ok: str(b.country).toUpperCase() } : { error: 'Pass "country" as a 2-letter ISO code' },
    run: async (_e, cc, b) => {
      const mode = (str(b.mode) || (b.year ? "list" : "next")).toLowerCase();
      const region = str(b.region).toUpperCase();
      const yearsCache: Record<number, any[]> = {};
      const holidaysFor = async (y: number) => (yearsCache[y] ??= ((await getJsonAny([`https://date.nager.at/api/v3/PublicHolidays/${y}/${cc}`], 86400)) ?? []).filter((h: any) => h.global || (region && (h.counties ?? []).includes(region))));
      const iso = (d: Date) => d.toISOString().slice(0, 10);
      const isWeekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
      const holidayName = async (d: Date) => (await holidaysFor(d.getUTCFullYear())).find((h: any) => h.date === iso(d))?.name ?? null;
      const parseD = (s: unknown) => { const t = str(s); if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new UpstreamError("Dates must be YYYY-MM-DD (not charged)"); return new Date(`${t}T00:00:00Z`); };
      if (mode === "check") {
        const d = parseD(b.date); const h = await holidayName(d);
        return { country: cc, date: iso(d), businessDay: !isWeekend(d) && !h, weekend: isWeekend(d), holiday: h };
      }
      if (mode === "add") {
        const d = parseD(b.date); let n = Math.trunc(Number(b.days) || 0); const step = n < 0 ? -1 : 1; const skipped: string[] = [];
        if (Math.abs(n) > 1000) throw new UpstreamError("days must be between -1000 and 1000 (not charged)");
        while (n !== 0) { d.setUTCDate(d.getUTCDate() + step); const h = await holidayName(d); if (h && !isWeekend(d)) skipped.push(`${iso(d)} ${h}`); if (!isWeekend(d) && !h) n -= step; }
        return { country: cc, mode, date: str(b.date), days: Number(b.days), result: iso(d), skippedHolidays: skipped };
      }
      if (mode === "count") {
        const a = parseD(b.from), z = parseD(b.to); if (z < a) throw new UpstreamError('"to" must be after "from" (not charged)');
        if ((z.getTime() - a.getTime()) / 86_400_000 > 3700) throw new UpstreamError("Range too long (max ~10 years, not charged)");
        let count = 0; const hit: string[] = [];
        for (const d = new Date(a); d <= z; d.setUTCDate(d.getUTCDate() + 1)) { if (isWeekend(d)) continue; const h = await holidayName(d); if (h) hit.push(`${iso(d)} ${h}`); else count++; }
        return { country: cc, mode, from: iso(a), to: iso(z), businessDays: count, holidaysInRange: hit, note: "inclusive of both dates; weekends = Saturday and Sunday" };
      }
      if (mode === "long-weekends") {
        const y = Number(b.year) || new Date().getUTCFullYear();
        const d = await getJsonAny([`https://date.nager.at/api/v3/LongWeekend/${y}/${cc}`], 86400);
        return { country: cc, year: y, longWeekends: (d ?? []).map((w: any) => ({ start: w.startDate, end: w.endDate, days: w.dayCount, needsBridgeDay: w.needBridgeDay })) };
      }
      const y = Number(b.year);
      const list: any[] = mode === "list" && Number.isInteger(y) ? await holidaysFor(y) : await getJsonAny([`https://date.nager.at/api/v3/NextPublicHolidays/${cc}`], 3600);
      return { country: cc, mode: mode === "list" ? "list" : "next", year: Number.isInteger(y) ? y : null, region: region || null, holidays: (list ?? []).map((h) => ({ date: h.date, name: h.name, localName: h.localName, nationwide: h.global, regions: h.counties ?? null, types: h.types ?? null })), source: "Nager.Date" };
    },
  }),
  make({
    path: "/api/ip-info",
    priceUsd: "0.001",
    description: "Use when an agent needs to know where an IP address is and whether it is a real user (fraud checks, logs, geo-targeting, abuse reports, signup screening). Country, region, city, coordinates, timezone, ISP, organization and ASN, plus flags for Tor exit nodes, hosting/datacenter and known VPN providers. Under 1 s.",
    tags: ["ip", "geolocation", "ip-lookup", "asn", "vpn-detection", "tor", "fraud", "security"],
    inputExample: { ip: "8.8.8.8" },
    inputSchema: props({ ip: { type: "string", description: "IPv4 or IPv6 address" } }, ["ip"]),
    outputExample: { ip: "8.8.8.8", countryCode: "US", region: "California", city: "Mountain View", timezone: "America/Los_Angeles", isp: "Google LLC", asn: 15169, tor: false, hosting: true, vpn: false, risk: "datacenter" },
    validate: (b) => { const ip = str(b.ip); return /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || (/^[0-9a-f:]+$/i.test(ip) && ip.includes(":")) ? { ok: ip } : { error: 'Pass "ip" (IPv4 or IPv6)' }; },
    run: async (_e, ip) => {
      const e = encodeURIComponent(ip);
      let g: any = null;
      try { const d = await getJson(`https://ipwho.is/${e}`, 5000); if (d?.success !== false) g = { country: d.country ?? null, countryCode: d.country_code ?? null, region: d.region ?? null, city: d.city ?? null, latitude: d.latitude ?? null, longitude: d.longitude ?? null, timezone: d.timezone?.id ?? null, isp: d.connection?.isp ?? null, org: d.connection?.org ?? null, asn: d.connection?.asn ?? null, source: "ipwho.is" }; } catch { /* next */ }
      if (!g) { try { const x = await getJson(`https://ipinfo.io/${e}/json`, 5000); const [lat, lon] = String(x.loc ?? ",").split(",").map(Number); g = { country: null, countryCode: x.country ?? null, region: x.region ?? null, city: x.city ?? null, latitude: lat || null, longitude: lon || null, timezone: x.timezone ?? null, isp: String(x.org ?? "").replace(/^AS\d+\s*/, "") || null, org: x.org ?? null, asn: Number(String(x.org ?? "").match(/^AS(\d+)/)?.[1]) || null, source: "ipinfo.io" }; } catch { /* next */ } }
      if (!g) { const y = await getJson(`https://ipapi.co/${e}/json/`, 5000); if (y.error) throw new UpstreamError(y.reason ?? "lookup failed"); g = { country: y.country_name ?? null, countryCode: y.country_code ?? null, region: y.region ?? null, city: y.city ?? null, latitude: y.latitude ?? null, longitude: y.longitude ?? null, timezone: y.timezone ?? null, isp: y.org ?? null, org: y.org ?? null, asn: Number(String(y.asn ?? "").replace("AS", "")) || null, source: "ipapi.co" }; }
      const who = `${g.isp ?? ""} ${g.org ?? ""}`;
      const hosting = /amazon|aws|google|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|oracle|alibaba|tencent|cloudflare|fastly|leaseweb|contabo|scaleway|choopa|m247|datacamp|psychz|hostinger|ionos|godaddy|hosting|data ?cent|server|cloud/i.test(who);
      const vpn = /nordvpn|expressvpn|mullvad|proton ?(vpn|ag)|surfshark|private internet|cyberghost|ipvanish|windscribe|tunnelbear|hide\.me|purevpn|torguard|ivpn|astrill|zenmate/i.test(who);
      let tor = false;
      try {
        const cache = (globalThis as any).caches?.default as Cache | undefined;
        const key = new Request("https://cache.rever.internal/tor-exit-list");
        let list = await cache?.match(key).then((r) => r?.text()).catch(() => undefined);
        if (!list) { const r = await fetch("https://check.torproject.org/torbulkexitlist", { signal: AbortSignal.timeout(5000) }); list = r.ok ? await r.text() : ""; if (list) await cache?.put(key, new Response(list, { headers: { "Cache-Control": "max-age=3600" } })).catch(() => {}); }
        tor = !!list && list.split("\n").includes(ip);
      } catch { /* unknown */ }
      return { ip, type: ip.includes(":") ? "IPv6" : "IPv4", ...g, tor, hosting, vpn, risk: tor ? "tor" : vpn ? "vpn" : hosting ? "datacenter" : "residential/business" };
    },
  }),
];
