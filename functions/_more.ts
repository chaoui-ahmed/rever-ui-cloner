// Services matching proven agent demand in the x402 catalog, built on free public data sources:
// weather, air quality, geocoding, FX, crypto prices, gas, prediction markets, news, Wikipedia,
// domain availability, ENS, QR codes, holidays, IP info. Served by functions/api/[service].ts. Not a route.
import qrcode from "qrcode-generator";
import type { Micro } from "./_micro";
import { rdap, registrableDomain, doh } from "./_micro";
import { CUSTOM, type Validate } from "./_inputs";
import { UpstreamError } from "./_shared";

const UA = "Mozilla/5.0 (compatible; ReverBot/1.0; +https://www.aypiai.online)";
async function getJson(url: string, ms = 8000, init: RequestInit = {}): Promise<any> {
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
async function getJsonAny(urls: string[], ttl = 30, init: RequestInit = {}): Promise<any> {
  const cache = (globalThis as any).caches?.default as Cache | undefined;
  const key = new Request(`https://cache.rever.internal/${encodeURIComponent(urls[0] + (init.body ? String(init.body) : ""))}`);
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit.json();
  let last: unknown;
  for (const u of urls) {
    try {
      const d = await getJson(u, 6000, init);
      await cache?.put(key, new Response(JSON.stringify(d), { headers: { "Cache-Control": `max-age=${ttl}`, "Content-Type": "application/json" } })).catch(() => {});
      return d;
    } catch (e) { last = e; }
  }
  throw last instanceof Error ? last : new UpstreamError("All sources failed");
}

async function getText(url: string, ms = 8000): Promise<string> {
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(ms) }).catch((e) => { throw new UpstreamError(`${new URL(url).host} unreachable (${e.name})`); });
  if (!r.ok) throw new UpstreamError(`${new URL(url).host} answered ${r.status}`);
  return r.text();
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const numIn = (v: unknown) => (v === undefined || v === null || v === "" ? NaN : Number(v));
const props = (p: Record<string, unknown>, required: string[]) => ({ type: "object", properties: p, required });
const out = (o: Record<string, unknown>) => ({ type: "object", properties: Object.fromEntries(Object.keys(o).map((k) => [k, {}])) });

type Spec = Omit<Micro["def"], "inputKey" | "outputSchema"> & { outputSchema?: Record<string, unknown>; validate: Validate; run: Micro["run"] };
function make(s: Spec): Micro {
  CUSTOM[s.path] = s.validate;
  const { validate: _v, run, ...def } = s;
  return { def: { ...def, outputSchema: s.outputSchema ?? out(s.outputExample), inputKey: "custom" }, run };
}
const needOne = (b: Record<string, unknown>, keys: string[], msg: string) => {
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
async function spot(symbol: string, quote = "USD") {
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
const RPC: Record<string, { urls: string[]; native: string }> = {
  ethereum: { native: "ETH", urls: ["https://ethereum-rpc.publicnode.com", "https://eth.llamarpc.com", "https://1rpc.io/eth", "https://eth.drpc.org", "https://cloudflare-eth.com"] },
  base: { native: "ETH", urls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.llamarpc.com", "https://1rpc.io/base", "https://base.drpc.org"] },
  arbitrum: { native: "ETH", urls: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com", "https://1rpc.io/arb", "https://arbitrum.drpc.org"] },
  optimism: { native: "ETH", urls: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com", "https://1rpc.io/op", "https://optimism.drpc.org"] },
  polygon: { native: "POL", urls: ["https://polygon-bor-rpc.publicnode.com", "https://polygon.llamarpc.com", "https://1rpc.io/matic", "https://polygon.drpc.org"] },
  bsc: { native: "BNB", urls: ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com", "https://1rpc.io/bnb", "https://bsc.drpc.org"] },
  avalanche: { native: "AVAX", urls: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com", "https://1rpc.io/avax/c", "https://avax.drpc.org"] },
};
async function rpc(urls: string[], method: string, params: unknown[] = []) {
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

// ---------- services ----------
export const MORE: Micro[] = [
  make({
    path: "/api/weather",
    priceUsd: "0.002",
    description: "Use when an agent needs current weather or a forecast for a place (trip planning, logistics, events, delivery, outdoor plans). Current temperature, feels-like, humidity, wind, precipitation and conditions, plus a 1-7 day daily forecast with rain probability. Any city name or lat/lon. Under 1 s.",
    tags: ["weather", "forecast", "temperature", "rain", "travel", "logistics", "planning"],
    inputExample: { location: "Dublin", days: 3 },
    inputSchema: props({ ...placeProps, days: { type: "number", description: "Forecast days (1-7, default 3)" }, units: { type: "string", description: "metric (default) or imperial" } }, []),
    outputExample: { place: { name: "Dublin", country: "Ireland", latitude: 53.33, longitude: -6.25 }, current: { temperatureC: 9.1, feelsLikeC: 6.2, humidityPct: 81, windKmh: 22, precipitationMm: 0, conditions: "partly cloudy" }, daily: [{ date: "2026-12-04", minC: 5, maxC: 10, rainProbabilityPct: 40, conditions: "light rain" }] },
    validate: placeInput,
    run: async (_e, _i, b) => {
      const p = await resolvePlace(b);
      const days = Math.min(Math.max(Number(b.days) || 3, 1), 7);
      const imperial = str(b.units).toLowerCase() === "imperial";
      const u = imperial ? "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch" : "";
      const d = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset&timezone=auto&forecast_days=${days}${u}`);
      const T = imperial ? "F" : "C";
      const c = d.current ?? {};
      return {
        place: { ...p, timezone: d.timezone ?? p.timezone },
        units: imperial ? "imperial" : "metric",
        current: { time: c.time, [`temperature${T}`]: c.temperature_2m, [`feelsLike${T}`]: c.apparent_temperature, humidityPct: c.relative_humidity_2m, [imperial ? "windMph" : "windKmh"]: c.wind_speed_10m, [imperial ? "precipitationIn" : "precipitationMm"]: c.precipitation, conditions: WMO[c.weather_code] ?? null },
        daily: (d.daily?.time ?? []).map((t: string, i: number) => ({
          date: t, [`min${T}`]: d.daily.temperature_2m_min[i], [`max${T}`]: d.daily.temperature_2m_max[i], rainProbabilityPct: d.daily.precipitation_probability_max?.[i] ?? null,
          [imperial ? "precipitationIn" : "precipitationMm"]: d.daily.precipitation_sum[i], [imperial ? "maxWindMph" : "maxWindKmh"]: d.daily.wind_speed_10m_max[i], sunrise: d.daily.sunrise?.[i], sunset: d.daily.sunset?.[i], conditions: WMO[d.daily.weather_code[i]] ?? null,
        })),
        source: "Open-Meteo",
      };
    },
  }),

  make({
    path: "/api/air-quality",
    priceUsd: "0.002",
    description: "Use when an agent needs the air quality for a place right now (health, travel, outdoor activity). European and US AQI, PM2.5, PM10, ozone, NO2 and a plain-language level. Any city name or lat/lon. Under 1 s.",
    tags: ["air-quality", "aqi", "pollution", "health", "pm2.5", "environment", "travel"],
    inputExample: { location: "Delhi" },
    inputSchema: props(placeProps, []),
    outputExample: { place: { name: "Delhi", country: "India" }, usAqi: 168, europeanAqi: 92, level: "unhealthy", pm2_5: 88.4, pm10: 140.2, ozone: 30.1, no2: 41.5 },
    validate: placeInput,
    run: async (_e, _i, b) => {
      const p = await resolvePlace(b);
      const d = await getJson(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.latitude}&longitude=${p.longitude}&current=european_aqi,us_aqi,pm10,pm2_5,ozone,nitrogen_dioxide,carbon_monoxide&timezone=auto`);
      const c = d.current ?? {};
      const a = Number(c.us_aqi);
      const level = !Number.isFinite(a) ? null : a <= 50 ? "good" : a <= 100 ? "moderate" : a <= 150 ? "unhealthy for sensitive groups" : a <= 200 ? "unhealthy" : a <= 300 ? "very unhealthy" : "hazardous";
      return { place: p, time: c.time, usAqi: c.us_aqi ?? null, europeanAqi: c.european_aqi ?? null, level, pm2_5: c.pm2_5 ?? null, pm10: c.pm10 ?? null, ozone: c.ozone ?? null, no2: c.nitrogen_dioxide ?? null, co: c.carbon_monoxide ?? null, units: "µg/m³", source: "Open-Meteo (CAMS)" };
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
    description: "Use when an agent must convert money between currencies or needs an official exchange rate (pricing, invoices, travel budgets). ECB reference rates for 30+ currencies, latest or for a past date, with the converted amount. Under 1 s.",
    tags: ["currency", "exchange-rate", "fx", "conversion", "finance", "pricing", "ecb"],
    inputExample: { from: "USD", to: "EUR", amount: 250 },
    inputSchema: props({ from: { type: "string", description: "ISO currency code, e.g. USD" }, to: { type: "string", description: "One code or comma-separated codes, e.g. EUR or EUR,GBP" }, amount: { type: "number" }, date: { type: "string", description: "Optional YYYY-MM-DD" } }, ["from", "to"]),
    outputExample: { from: "USD", amount: 250, date: "2026-12-03", rates: { EUR: 0.9213 }, converted: { EUR: 230.33 } },
    validate: (b) => /^[A-Za-z]{3}$/.test(str(b.from)) && /^[A-Za-z]{3}(,[A-Za-z]{3})*$/.test(str(b.to).replace(/\s/g, "")) ? { ok: str(b.from) } : { error: 'Pass "from" and "to" as ISO currency codes (e.g. USD, EUR)' },
    run: async (_e, _i, b) => {
      const from = str(b.from).toUpperCase(), to = str(b.to).replace(/\s/g, "").toUpperCase();
      const amount = Number(b.amount) || 1;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(str(b.date)) ? str(b.date) : "latest";
      const d = await getJson(`https://api.frankfurter.dev/v1/${date}?base=${from}&symbols=${to}`).catch(() => getJson(`https://api.frankfurter.app/${date}?from=${from}&to=${to}`));
      const rates = d.rates ?? {};
      return { from, amount, date: d.date, rates, converted: Object.fromEntries(Object.entries(rates).map(([k, v]) => [k, Math.round(amount * Number(v) * 100) / 100])), source: "European Central Bank (via Frankfurter)" };
    },
  }),

  make({
    path: "/api/crypto-price",
    priceUsd: "0.002",
    description: "Use when an agent needs the current price of a crypto asset: by symbol (BTC, ETH, SOL...) with 24h change, high, low and volume, or any token by contract address and chain (Base, Ethereum, Solana, BSC, Arbitrum, Polygon...). Under 1 s.",
    tags: ["crypto", "price", "bitcoin", "ethereum", "token-price", "market-data", "trading"],
    inputExample: { symbol: "ETH", quote: "USD" },
    inputSchema: props({ symbol: { type: "string", description: "Asset symbol, e.g. BTC" }, quote: { type: "string", description: "Quote currency (default USD)" }, address: { type: "string", description: "Token contract address (instead of symbol)" }, chain: { type: "string", description: "Chain for address: base, ethereum, solana, bsc, arbitrum, polygon, optimism, avalanche" } }, []),
    outputExample: { symbol: "ETH", quote: "USD", price: 3412.55, change24hPct: 2.31, high24h: 3450.1, low24h: 3301.7, volume24h: 182345.2, source: "Coinbase" },
    validate: (b) => str(b.symbol) ? (/^[A-Za-z0-9]{2,12}$/.test(str(b.symbol)) ? { ok: str(b.symbol) } : { error: "Invalid symbol" }) : str(b.address) && GECKO_NET[str(b.chain).toLowerCase()] ? { ok: str(b.address) } : { error: 'Pass "symbol" (e.g. BTC) or "address" with "chain"' },
    run: async (_e, _i, b) => {
      if (str(b.symbol)) return spot(str(b.symbol), str(b.quote) || "USD");
      const net = GECKO_NET[str(b.chain).toLowerCase()];
      const addr = str(b.address);
      let a: any = null;
      try { a = (await getJsonAny([`https://api.geckoterminal.com/api/v2/networks/${net}/tokens/${addr}`], 30))?.data?.attributes; } catch { /* fall back */ }
      if (!a) {
        const dx = await getJsonAny([`https://api.dexscreener.com/latest/dex/tokens/${addr}`], 30);
        const p = (dx?.pairs ?? []).filter((x: any) => x?.baseToken?.address?.toLowerCase() === addr.toLowerCase()).sort((x: any, y: any) => (y.liquidity?.usd ?? 0) - (x.liquidity?.usd ?? 0))[0];
        if (!p) throw new UpstreamError("Token not found");
        return { address: addr, chain: str(b.chain).toLowerCase(), name: p.baseToken.name, symbol: p.baseToken.symbol, priceUsd: p.priceUsd ? Number(p.priceUsd) : null, marketCapUsd: p.marketCap ?? null, fdvUsd: p.fdv ?? null, volume24hUsd: p.volume?.h24 ?? null, change24hPct: p.priceChange?.h24 ?? null, liquidityUsd: p.liquidity?.usd ?? null, source: "DexScreener" };
      }
      return { address: addr, chain: str(b.chain).toLowerCase(), name: a.name, symbol: a.symbol, priceUsd: a.price_usd ? Number(a.price_usd) : null, marketCapUsd: a.market_cap_usd ? Number(a.market_cap_usd) : null, fdvUsd: a.fdv_usd ? Number(a.fdv_usd) : null, volume24hUsd: a.volume_usd?.h24 ? Number(a.volume_usd.h24) : null, source: "GeckoTerminal" };
    },
  }),

  make({
    path: "/api/gas-price",
    priceUsd: "0.001",
    description: "Use when an agent is about to send an on-chain transaction and needs current gas prices or the cost of a transfer. Live gas price in gwei and the USD cost of a simple transfer on Ethereum, Base, Arbitrum, Optimism, Polygon, BSC and Avalanche (one chain or all). Under 2 s.",
    tags: ["gas", "gas-price", "ethereum", "base", "fees", "transactions", "evm"],
    inputExample: { chain: "base" },
    inputSchema: props({ chain: { type: "string", description: "ethereum, base, arbitrum, optimism, polygon, bsc, avalanche, or all (default)" } }, []),
    outputExample: { chains: [{ chain: "base", gasPriceGwei: 0.012, transferCostUsd: 0.0009, nativePriceUsd: 3412.5 }] },
    validate: (b) => !str(b.chain) || str(b.chain).toLowerCase() === "all" || RPC[str(b.chain).toLowerCase()] ? { ok: str(b.chain) || "all" } : { error: `chain must be one of: ${Object.keys(RPC).join(", ")}, all` },
    run: async (_e, c) => {
      const chains = c.toLowerCase() === "all" ? Object.keys(RPC) : [c.toLowerCase()];
      const natives = [...new Set(chains.map((x) => RPC[x].native))];
      const prices: Record<string, number> = {};
      await Promise.all(natives.map(async (n) => { try { prices[n] = (await spot(n === "POL" ? "POL" : n)).price; } catch { /* no price */ } }));
      const res = await Promise.all(chains.map(async (ch) => {
        try {
          const wei = parseInt(await rpc(RPC[ch].urls, "eth_gasPrice"), 16);
          const gwei = wei / 1e9;
          const np = prices[RPC[ch].native];
          return { chain: ch, gasPriceGwei: Math.round(gwei * 10000) / 10000, nativeToken: RPC[ch].native, nativePriceUsd: np ?? null, transferCostUsd: np ? Math.round(((21000 * wei) / 1e18) * np * 1e6) / 1e6 : null };
        } catch (e) {
          return { chain: ch, error: (e as Error).message };
        }
      }));
      return { chains: res, note: "transferCostUsd = 21,000 gas (simple native transfer); L2s also pay a small L1 data fee." };
    },
  }),

  make({
    path: "/api/prediction-markets",
    priceUsd: "0.005",
    description: "Use when an agent needs live crowd odds on a future event (elections, crypto prices, sports, macro, tech). Searches active Polymarket markets and returns each question with outcome probabilities, 24h volume, liquidity and end date; without a query returns the most traded markets. Under 2 s.",
    tags: ["prediction-markets", "polymarket", "odds", "forecasting", "probability", "events", "trading"],
    inputExample: { query: "bitcoin", limit: 5 },
    inputSchema: props({ query: { type: "string", description: "Keywords (optional)" }, limit: { type: "number", description: "Max markets (1-25, default 10)" } }, []),
    outputExample: { query: "bitcoin", markets: [{ question: "Will Bitcoin reach $150k by December 31?", outcomes: [{ name: "Yes", probability: 0.23 }, { name: "No", probability: 0.77 }], volume24hUsd: 1250000, liquidityUsd: 830000, endDate: "2026-12-31", url: "https://polymarket.com/event/..." }] },
    validate: () => ({ ok: "markets" }),
    run: async (_e, _i, b) => {
      const q = str(b.query).toLowerCase();
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 25);
      const list: any[] = await getJson(`https://gamma-api.polymarket.com/markets?active=true&closed=false&archived=false&limit=500&order=volume24hr&ascending=false`);
      const words = q.split(/\s+/).filter(Boolean);
      const hits = (Array.isArray(list) ? list : []).filter((m) => !words.length || words.every((w) => `${m.question} ${m.description ?? ""} ${m.slug}`.toLowerCase().includes(w))).slice(0, limit);
      const parse = (v: unknown) => { try { return typeof v === "string" ? JSON.parse(v) : v ?? []; } catch { return []; } };
      return {
        query: q || null,
        markets: hits.map((m) => {
          const names: string[] = parse(m.outcomes), prices: string[] = parse(m.outcomePrices);
          return { question: m.question, outcomes: names.map((n, i) => ({ name: n, probability: prices[i] !== undefined ? Number(prices[i]) : null })), volume24hUsd: m.volume24hr ?? null, volumeUsd: m.volumeNum ?? (m.volume ? Number(m.volume) : null), liquidityUsd: m.liquidityNum ?? (m.liquidity ? Number(m.liquidity) : null), endDate: m.endDate ?? null, url: m.events?.[0]?.slug ? `https://polymarket.com/event/${m.events[0].slug}` : `https://polymarket.com/market/${m.slug}` };
        }),
        source: "Polymarket",
      };
    },
  }),

  make({
    path: "/api/news",
    priceUsd: "0.005",
    description: "Use when an agent needs the latest news about a company, person, token, place or topic. Returns recent headlines with source, link and publish time from news search, in a chosen language and country. Under 2 s.",
    tags: ["news", "headlines", "current-events", "monitoring", "research", "media", "sentiment"],
    inputExample: { query: "Coinbase x402", limit: 10 },
    inputSchema: props({ query: { type: "string", description: "Search terms" }, lang: { type: "string", description: "Language code (default en)" }, country: { type: "string", description: "Country code (default US)" }, limit: { type: "number", description: "Max items (1-30, default 10)" } }, ["query"]),
    outputExample: { query: "Coinbase x402", items: [{ title: "Coinbase expands x402 payments", source: "CoinDesk", link: "https://...", published: "2026-12-03T14:02:00Z" }] },
    validate: (b) => needOne(b, ["query", "q", "topic"], 'Pass "query"'),
    run: async (_e, q, b) => {
      const lang = /^[a-z]{2}$/i.test(str(b.lang)) ? str(b.lang).toLowerCase() : "en";
      const cc = /^[a-z]{2}$/i.test(str(b.country)) ? str(b.country).toUpperCase() : "US";
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 30);
      const tag = (chunk: string, n: string) => chunk.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`, "i"))?.[1]?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim() ?? null;
      let xml = "";
      let source = "Google News";
      try { xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${lang}-${cc}&gl=${cc}&ceid=${cc}:${lang}`); }
      catch { xml = await getText(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=${lang}`); source = "Bing News"; }
      const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, limit).map((m) => {
        const c = m[1];
        const title = tag(c, "title") ?? "";
        const src = tag(c, "source") ?? title.split(" - ").pop() ?? null;
        const pub = tag(c, "pubDate");
        return { title: title.replace(/ - [^-]+$/, ""), source: src, link: tag(c, "link"), published: pub ? new Date(pub).toISOString() : null };
      });
      return { query: q, items, source };
    },
  }),

  make({
    path: "/api/wikipedia",
    priceUsd: "0.001",
    description: "Use when an agent needs a quick, reliable summary of a person, company, place or concept. Returns the Wikipedia summary, description, image and page link (best match for the query), in any language. Under 1 s.",
    tags: ["wikipedia", "knowledge", "summary", "facts", "research", "entities", "encyclopedia"],
    inputExample: { query: "Stripe (company)" },
    inputSchema: props({ query: { type: "string" }, lang: { type: "string", description: "Wikipedia language (default en)" } }, ["query"]),
    outputExample: { title: "Stripe, Inc.", description: "Irish-American financial services company", extract: "Stripe, Inc. is an Irish-American multinational financial services...", url: "https://en.wikipedia.org/wiki/Stripe,_Inc.", image: "https://upload.wikimedia.org/..." },
    validate: (b) => needOne(b, ["query", "title", "topic"], 'Pass "query"'),
    run: async (_e, q, b) => {
      const lang = /^[a-z]{2,3}$/i.test(str(b.lang)) ? str(b.lang).toLowerCase() : "en";
      const s = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=1&namespace=0&format=json`);
      const title = s?.[1]?.[0];
      if (!title) throw new UpstreamError(`No Wikipedia article found for "${q}"`);
      const d = await getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`);
      return { query: q, title: d.title, description: d.description ?? null, extract: d.extract ?? null, url: d.content_urls?.desktop?.page ?? null, image: d.originalimage?.source ?? d.thumbnail?.source ?? null, lang, source: "Wikipedia (CC BY-SA)" };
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
    description: "Use when an agent sees an ENS name (vitalik.eth) and needs the wallet address, or has an address and wants its ENS name and avatar, before sending funds or labeling a wallet. Forward and reverse resolution. Under 2 s.",
    tags: ["ens", "ethereum", "wallet", "name-resolution", "web3", "identity", "address"],
    inputExample: { name: "vitalik.eth" },
    inputSchema: props({ name: { type: "string", description: "ENS name (e.g. vitalik.eth) or 0x address" } }, ["name"]),
    outputExample: { input: "vitalik.eth", name: "vitalik.eth", address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", avatar: "https://..." },
    validate: (b) => { const n = str(b.name) || str(b.address); return /^0x[a-fA-F0-9]{40}$/.test(n) || /^[^\s]+\.[a-z]{2,}$/i.test(n) ? { ok: n } : { error: 'Pass "name" (ENS name like vitalik.eth, or a 0x address)' }; },
    run: async (_e, n) => {
      const d = await getJson(`https://api.ensideas.com/ens/resolve/${encodeURIComponent(n.toLowerCase())}`);
      return { input: n, name: d.name ?? null, address: d.address ?? null, displayName: d.displayName ?? null, avatar: d.avatar ?? null, found: !!(d.name || d.address), source: "ENS (via ensideas)" };
    },
  }),

  make({
    path: "/api/qr-code",
    priceUsd: "0.001",
    description: "Use when an agent needs a QR code for a link, payment address, Wi-Fi login or any text (tickets, flyers, invoices, crypto payments). Returns an SVG and a data URI ready to embed. Instant.",
    tags: ["qr-code", "qr", "generator", "svg", "payments", "marketing", "image"],
    inputExample: { text: "https://www.aypiai.online", size: 256 },
    inputSchema: props({ text: { type: "string", description: "Content to encode (max 1,500 chars)" }, size: { type: "number", description: "Approximate size in px (default 256)" } }, ["text"]),
    outputExample: { text: "https://www.aypiai.online", svg: "<svg ...>", dataUri: "data:image/svg+xml;base64,..." },
    validate: (b) => { const t = typeof b.text === "string" ? b.text : ""; return t && t.length <= 1500 ? { ok: t } : { error: 'Pass "text" (1-1500 characters)' }; },
    run: async (_e, t, b) => {
      const q = qrcode(0, "M");
      q.addData(t);
      q.make();
      const n = q.getModuleCount();
      const cell = Math.max(1, Math.round((Number(b.size) || 256) / (n + 8)));
      const svg = q.createSvgTag({ cellSize: cell, margin: cell * 4, scalable: true });
      return { text: t, modules: n, svg, dataUri: `data:image/svg+xml;base64,${btoa(svg)}` };
    },
  }),

  make({
    path: "/api/holidays",
    priceUsd: "0.001",
    description: "Use when an agent schedules meetings, deliveries or campaigns and must avoid public holidays. Lists a country's public holidays for a year (or the next upcoming ones) with local names and dates, 100+ countries. Under 1 s.",
    tags: ["holidays", "calendar", "scheduling", "public-holidays", "business-days", "planning", "hr"],
    inputExample: { country: "IE", year: 2027 },
    inputSchema: props({ country: { type: "string", description: "ISO country code, e.g. US, FR, IE" }, year: { type: "number", description: "Year (default: next upcoming holidays)" } }, ["country"]),
    outputExample: { country: "IE", year: 2027, holidays: [{ date: "2027-01-01", name: "New Year's Day", localName: "Lá Caille" }] },
    validate: (b) => /^[A-Za-z]{2}$/.test(str(b.country)) ? { ok: str(b.country).toUpperCase() } : { error: 'Pass "country" as a 2-letter ISO code' },
    run: async (_e, cc, b) => {
      const year = Number(b.year);
      const list: any[] = Number.isInteger(year) && year > 1900 && year < 2200
        ? await getJson(`https://date.nager.at/api/v3/PublicHolidays/${year}/${cc}`)
        : await getJson(`https://date.nager.at/api/v3/NextPublicHolidays/${cc}`);
      return { country: cc, year: Number.isInteger(year) ? year : null, holidays: (list ?? []).map((h) => ({ date: h.date, name: h.name, localName: h.localName, nationwide: h.global, regions: h.counties ?? null })), source: "Nager.Date" };
    },
  }),

  make({
    path: "/api/ip-info",
    priceUsd: "0.002",
    description: "Use when an agent needs to know where an IP address is and who runs it (fraud checks, logs, geo-targeting, abuse reports). Country, region, city, coordinates, timezone, ISP/organization and ASN. Under 1 s.",
    tags: ["ip", "geolocation", "ip-lookup", "asn", "isp", "fraud", "security"],
    inputExample: { ip: "8.8.8.8" },
    inputSchema: props({ ip: { type: "string", description: "IPv4 or IPv6 address" } }, ["ip"]),
    outputExample: { ip: "8.8.8.8", country: "United States", countryCode: "US", region: "California", city: "Mountain View", latitude: 37.39, longitude: -122.08, timezone: "America/Los_Angeles", isp: "Google LLC", asn: 15169 },
    validate: (b) => { const ip = str(b.ip); return /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || /^[0-9a-f:]+$/i.test(ip) && ip.includes(":") ? { ok: ip } : { error: 'Pass "ip" (IPv4 or IPv6)' }; },
    run: async (_e, ip) => {
      const e = encodeURIComponent(ip);
      let d: any = null;
      try { d = await getJson(`https://ipwho.is/${e}`, 5000); if (d?.success === false) d = null; } catch { /* next */ }
      if (!d) {
        try {
          const x = await getJson(`https://ipinfo.io/${e}/json`, 5000);
          const [lat, lon] = String(x.loc ?? ",").split(",").map(Number);
          const asn = Number(String(x.org ?? "").match(/^AS(\d+)/)?.[1]) || null;
          return { ip, type: ip.includes(":") ? "IPv6" : "IPv4", country: null, countryCode: x.country ?? null, region: x.region ?? null, city: x.city ?? null, latitude: lat || null, longitude: lon || null, timezone: x.timezone ?? null, isp: String(x.org ?? "").replace(/^AS\d+\s*/, "") || null, org: x.org ?? null, asn, source: "ipinfo.io" };
        } catch { /* next */ }
        const y = await getJson(`https://ipapi.co/${e}/json/`, 5000);
        if (y.error) throw new UpstreamError(y.reason ?? "lookup failed");
        return { ip, type: y.version ?? null, country: y.country_name ?? null, countryCode: y.country_code ?? null, region: y.region ?? null, city: y.city ?? null, latitude: y.latitude ?? null, longitude: y.longitude ?? null, timezone: y.timezone ?? null, isp: y.org ?? null, org: y.org ?? null, asn: Number(String(y.asn ?? "").replace("AS", "")) || null, source: "ipapi.co" };
      }
      return { ip, type: d.type ?? null, country: d.country ?? null, countryCode: d.country_code ?? null, region: d.region ?? null, city: d.city ?? null, latitude: d.latitude ?? null, longitude: d.longitude ?? null, timezone: d.timezone?.id ?? null, isp: d.connection?.isp ?? null, org: d.connection?.org ?? null, asn: d.connection?.asn ?? null, source: "ipwho.is" };
    },
  }),
];
