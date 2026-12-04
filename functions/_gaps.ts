// Under-supplied categories in the x402 catalog (high calls per seller), built on free public data:
// Bitcoin network, package security, SEC filings, papers, DeFi, perp funding, fear & greed, wallet
// balances, tx status, drugs (openFDA), barcodes, SSL certificates, stablecoins, Hacker News, economy.
import type { Micro } from "./_micro";
import { make, getJsonAny, str, props, needOne, spot, RPC, rpc } from "./_more";
import { UpstreamError, type Env } from "./_shared";
import type { Validate } from "./_inputs";

const ok: Validate = () => ({ ok: "ok" });
const evm = (a: string) => /^0x[a-fA-F0-9]{40}$/.test(a);
const round = (x: number, d = 6) => Math.round(x * 10 ** d) / 10 ** d;
/** Identifies us to APIs that require it; the contact comes from the CONTACT_EMAIL setting when present. */
const ident = (env: Env) => ({ headers: { "User-Agent": `Rever API (+https://www.aypiai.online)${env?.CONTACT_EMAIL ? ` ${env.CONTACT_EMAIL}` : ""}` } });

const TOKENS: Record<string, { usdc?: string; usdt?: string }> = {
  ethereum: { usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", usdt: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
  base: { usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  arbitrum: { usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", usdt: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" },
  optimism: { usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", usdt: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58" },
  polygon: { usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", usdt: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F" },
  bsc: { usdc: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", usdt: "0x55d398326f99059fF775485246999027B3197955" },
  avalanche: { usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", usdt: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7" },
};
const DECIMALS: Record<string, number> = { bsc: 18 };

export const GAPS: Micro[] = [
  make({
    path: "/api/bitcoin",
    priceUsd: "0.002",
    description: "Use when an agent sends, receives or monitors Bitcoin. Recommended fees in sat/vB (fastest, 30 min, 1 h, economy) with the USD cost of a typical transaction, mempool size and block height; plus, when given, an address balance and transaction count, or a transaction's confirmation status. Under 2 s.",
    tags: ["bitcoin", "btc", "fees", "mempool", "address-balance", "transaction-status", "crypto", "lightning"],
    inputExample: { address: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh" },
    inputSchema: props({ address: { type: "string", description: "Optional Bitcoin address" }, txid: { type: "string", description: "Optional transaction id" } }, []),
    outputExample: { fees: { fastestSatVb: 12, halfHourSatVb: 9, hourSatVb: 7, economySatVb: 3, fastestTxUsd: 1.2 }, blockHeight: 925000, mempool: { txCount: 41000, vsizeMB: 32.5 }, address: { balanceBtc: 0.0123, txCount: 18 } },
    validate: (b) => !str(b.address) || /^(bc1|[13]|tb1)[a-zA-HJ-NP-Z0-9]{20,80}$/.test(str(b.address)) ? (!str(b.txid) || /^[a-f0-9]{64}$/i.test(str(b.txid)) ? { ok: "btc" } : { error: "txid must be 64 hex characters" }) : { error: "Invalid Bitcoin address" },
    run: async (_e, _i, b) => {
      const M = "https://mempool.space/api";
      const [fees, height, mp, btc] = await Promise.all([
        getJsonAny([`${M}/v1/fees/recommended`], 30), getJsonAny([`${M}/blocks/tip/height`], 30), getJsonAny([`${M}/mempool`], 30).catch(() => null), spot("BTC").catch(() => null),
      ]);
      const usd = (satvb: number) => (btc ? round(satvb * 140 * 1e-8 * btc.price, 2) : null);
      const out: Record<string, unknown> = {
        fees: { fastestSatVb: fees.fastestFee, halfHourSatVb: fees.halfHourFee, hourSatVb: fees.hourFee, economySatVb: fees.economyFee, minimumSatVb: fees.minimumFee, fastestTxUsd: usd(fees.fastestFee), economyTxUsd: usd(fees.economyFee), note: "USD for a typical 140 vB transaction" },
        blockHeight: Number(height), mempool: mp ? { txCount: mp.count, vsizeMB: round(mp.vsize / 1e6, 2), totalFeeBtc: round(mp.total_fee / 1e8, 4) } : null, btcPriceUsd: btc?.price ?? null,
      };
      if (str(b.address)) {
        const a = await getJsonAny([`${M}/address/${str(b.address)}`], 30);
        const bal = (a.chain_stats.funded_txo_sum - a.chain_stats.spent_txo_sum) / 1e8, pend = (a.mempool_stats.funded_txo_sum - a.mempool_stats.spent_txo_sum) / 1e8;
        out.address = { address: str(b.address), balanceBtc: round(bal, 8), balanceUsd: btc ? round(bal * btc.price, 2) : null, pendingBtc: round(pend, 8), txCount: a.chain_stats.tx_count, mempoolTxCount: a.mempool_stats.tx_count };
      }
      if (str(b.txid)) {
        const t = await getJsonAny([`${M}/tx/${str(b.txid)}`], 15);
        out.transaction = { txid: str(b.txid), confirmed: t.status?.confirmed ?? false, blockHeight: t.status?.block_height ?? null, confirmations: t.status?.block_height ? Number(height) - t.status.block_height + 1 : 0, feeSat: t.fee, feeRateSatVb: t.weight ? round(t.fee / (t.weight / 4), 1) : null, sizeVb: t.weight ? Math.round(t.weight / 4) : null };
      }
      out.source = "mempool.space";
      return out;
    },
  }),

  make({
    path: "/api/package-check",
    priceUsd: "0.003",
    description: "Use when a coding agent is about to install or upgrade a dependency. For an npm, PyPI, crates.io or Go package: latest version, license, last release date, weekly downloads (npm), deprecation, repository, and known security vulnerabilities (OSV, with severity and fixed version) for the latest or a given version, with a verdict. Under 2 s.",
    tags: ["npm", "pypi", "dependencies", "security", "vulnerabilities", "cve", "supply-chain", "coding-agent"],
    inputExample: { ecosystem: "npm", name: "lodash", version: "4.17.15" },
    inputSchema: props({ ecosystem: { type: "string", description: "npm (default), pypi, crates or go" }, name: { type: "string" }, version: { type: "string", description: "Optional version (default latest)" } }, ["name"]),
    outputExample: { ecosystem: "npm", name: "lodash", checkedVersion: "4.17.15", latestVersion: "4.17.21", license: "MIT", lastRelease: "2021-02-20", weeklyDownloads: 52000000, vulnerabilities: [{ id: "GHSA-p6mc-m468-83gw", summary: "Prototype pollution", severity: "HIGH", fixedIn: "4.17.19" }], verdict: "upgrade" },
    validate: (b) => /^[@a-zA-Z0-9][\w.\-/@]{0,213}$/.test(str(b.name)) ? { ok: str(b.name) } : { error: 'Pass "name" (package name)' },
    run: async (env, name, b) => {
      const eco = (str(b.ecosystem) || "npm").toLowerCase();
      let info: Record<string, unknown> = {};
      let osvEco = "npm";
      if (eco === "npm") {
        const [m, dl] = await Promise.all([getJsonAny([`https://registry.npmjs.org/${name.replace("/", "%2f")}`], 600), getJsonAny([`https://api.npmjs.org/downloads/point/last-week/${name}`], 3600).catch(() => null)]);
        const latest = m["dist-tags"]?.latest;
        const v = m.versions?.[str(b.version) || latest] ?? {};
        info = { latestVersion: latest, license: v.license ?? m.license ?? null, lastRelease: m.time?.[latest]?.slice(0, 10) ?? null, weeklyDownloads: dl?.downloads ?? null, deprecated: v.deprecated ?? null, repository: (m.repository?.url ?? "").replace(/^git\+|\.git$/g, "") || null, description: m.description ?? null, maintainers: (m.maintainers ?? []).length, dependencies: Object.keys(v.dependencies ?? {}).length };
      } else if (eco === "pypi") {
        osvEco = "PyPI";
        const m = await getJsonAny([`https://pypi.org/pypi/${name}/json`], 600);
        const latest = m.info?.version;
        const rel = m.releases?.[latest]?.[0];
        info = { latestVersion: latest, license: m.info?.license?.slice(0, 80) || m.info?.license_expression || null, lastRelease: rel?.upload_time?.slice(0, 10) ?? null, requiresPython: m.info?.requires_python ?? null, yanked: rel?.yanked ?? false, repository: m.info?.project_urls?.Source ?? m.info?.project_urls?.Repository ?? m.info?.home_page ?? null, description: m.info?.summary ?? null };
      } else if (eco === "crates" || eco === "cargo") {
        osvEco = "crates.io";
        const m = await getJsonAny([`https://crates.io/api/v1/crates/${name}`], 600, ident(env));
        info = { latestVersion: m.crate?.max_stable_version ?? m.crate?.newest_version, lastRelease: m.crate?.updated_at?.slice(0, 10) ?? null, totalDownloads: m.crate?.downloads ?? null, recentDownloads: m.crate?.recent_downloads ?? null, repository: m.crate?.repository ?? null, description: m.crate?.description ?? null, license: m.versions?.[0]?.license ?? null };
      } else if (eco === "go") {
        osvEco = "Go";
        const m = await getJsonAny([`https://proxy.golang.org/${name.toLowerCase()}/@latest`], 600);
        info = { latestVersion: m.Version, lastRelease: m.Time?.slice(0, 10) ?? null, repository: `https://${name}` };
      } else throw new UpstreamError("ecosystem must be npm, pypi, crates or go (not charged)");
      const version = str(b.version) || String(info.latestVersion ?? "");
      const osv = await getJsonAny(["https://api.osv.dev/v1/query"], 600, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ package: { name, ecosystem: osvEco }, version }) }).catch(() => ({ vulns: [] }));
      const vulns = (osv.vulns ?? []).map((v: any) => ({
        id: v.id, aliases: (v.aliases ?? []).filter((x: string) => x.startsWith("CVE")), summary: v.summary ?? v.details?.slice(0, 160) ?? null,
        severity: v.database_specific?.severity ?? v.severity?.[0]?.score ?? null,
        fixedIn: (v.affected ?? []).flatMap((a: any) => (a.ranges ?? []).flatMap((r: any) => (r.events ?? []).map((e: any) => e.fixed).filter(Boolean)))[0] ?? null,
        published: v.published?.slice(0, 10) ?? null,
      }));
      const stale = info.lastRelease ? (Date.now() - Date.parse(String(info.lastRelease))) / 86_400_000 > 730 : false;
      const verdict = vulns.some((v: any) => /CRITICAL|HIGH/i.test(String(v.severity))) ? "upgrade" : vulns.length ? "review" : info.deprecated ? "avoid (deprecated)" : stale ? "ok but unmaintained (no release in 2+ years)" : "ok";
      return { ecosystem: eco, name, checkedVersion: version, ...info, vulnerabilities: vulns, vulnerabilityCount: vulns.length, verdict, sources: ["package registry", "OSV.dev"] };
    },
  }),

  make({
    path: "/api/sec-filings",
    priceUsd: "0.005",
    description: "Use when an agent researches a US public company: by ticker or name, returns its SEC identity (CIK, exchange, industry), the latest filings (10-K, 10-Q, 8-K, S-1, Form 4...) with dates and direct links, and key numbers (revenue, net income, assets, liabilities, cash, shares) from the latest annual report. Under 2 s.",
    tags: ["sec", "edgar", "filings", "10-k", "8-k", "stocks", "fundamentals", "finance", "investing"],
    inputExample: { ticker: "AAPL", forms: "10-K,8-K", limit: 5 },
    inputSchema: props({ ticker: { type: "string", description: "Ticker or company name" }, forms: { type: "string", description: "Optional filter, e.g. 10-K,10-Q,8-K" }, limit: { type: "number", description: "Max filings (1-40, default 10)" } }, ["ticker"]),
    outputExample: { company: "Apple Inc.", ticker: "AAPL", cik: "0000320193", filings: [{ form: "10-K", filed: "2026-10-31", description: "Annual report", url: "https://www.sec.gov/Archives/..." }], financials: { fiscalYear: 2026, revenueUsd: 410000000000, netIncomeUsd: 101000000000 } },
    validate: (b) => needOne(b, ["ticker", "company", "name"], 'Pass "ticker" (e.g. AAPL) or company name'),
    run: async (env, q, b) => {
      const H = ident(env);
      const tickers = await getJsonAny(["https://www.sec.gov/files/company_tickers.json"], 86400, H);
      const all = Object.values(tickers) as { cik_str: number; ticker: string; title: string }[];
      const Q = q.toUpperCase();
      const hit = all.find((t) => t.ticker === Q) ?? all.find((t) => t.title.toUpperCase() === Q) ?? all.find((t) => t.title.toUpperCase().includes(Q));
      if (!hit) throw new UpstreamError(`No SEC registrant found for "${q}" (not charged)`);
      const cik = String(hit.cik_str).padStart(10, "0");
      const [sub, facts] = await Promise.all([getJsonAny([`https://data.sec.gov/submissions/CIK${cik}.json`], 1800, H), getJsonAny([`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`], 21600, H, 12000).catch(() => null)]);
      const r = sub.filings?.recent ?? {};
      const want = str(b.forms).toUpperCase().split(",").map((x) => x.trim()).filter(Boolean);
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 40);
      const filings: unknown[] = [];
      for (let i = 0; i < (r.form?.length ?? 0) && filings.length < limit; i++) {
        if (want.length && !want.includes(r.form[i])) continue;
        filings.push({ form: r.form[i], filed: r.filingDate[i], reportDate: r.reportDate[i] || null, description: r.primaryDocDescription[i] || null, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${r.accessionNumber[i].replace(/-/g, "")}/${r.primaryDocument[i]}` });
      }
      const g = facts?.facts?.["us-gaap"] ?? {};
      const annual = (...keys: string[]) => {
        for (const k of keys) {
          const vals = (g[k]?.units?.USD ?? []).filter((v: any) => v.form === "10-K" && v.fp === "FY");
          if (vals.length) { const v = vals.sort((a: any, z: any) => (a.end < z.end ? 1 : -1))[0]; return { value: v.val, fiscalYear: v.fy }; }
        }
        return null;
      };
      const rev = annual("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet");
      const ni = annual("NetIncomeLoss"), assets = annual("Assets"), cash = annual("CashAndCashEquivalentsAtCarryingValue"), liab = annual("Liabilities");
      const shares = (facts?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares ?? []).slice(-1)[0]?.val ?? null;
      return {
        company: sub.name, ticker: hit.ticker, cik, exchange: (sub.exchanges ?? [])[0] ?? null, industry: sub.sicDescription ?? null, stateOfIncorporation: sub.stateOfIncorporation || null, fiscalYearEnd: sub.fiscalYearEnd ?? null,
        filings,
        financials: { fiscalYear: rev?.fiscalYear ?? ni?.fiscalYear ?? null, revenueUsd: rev?.value ?? null, netIncomeUsd: ni?.value ?? null, totalAssetsUsd: assets?.value ?? null, totalLiabilitiesUsd: liab?.value ?? null, cashUsd: cash?.value ?? null, sharesOutstanding: shares, basis: "latest 10-K (XBRL)" },
        source: "SEC EDGAR",
      };
    },
  }),

  make({
    path: "/api/papers",
    priceUsd: "0.003",
    description: "Use when an agent needs scientific or technical papers on a topic or by an author. Searches arXiv (most relevant or newest) and returns titles, authors, abstract, categories, dates and PDF links; or looks up a DOI for its metadata, journal and citation count. Under 3 s.",
    tags: ["research", "papers", "arxiv", "academic", "science", "doi", "literature", "ai-research"],
    inputExample: { query: "speculative decoding", limit: 5, sort: "newest" },
    inputSchema: props({ query: { type: "string" }, author: { type: "string" }, doi: { type: "string", description: "Look up one DOI instead" }, sort: { type: "string", description: "relevance (default) or newest" }, limit: { type: "number", description: "1-25, default 10" } }, []),
    outputExample: { query: "speculative decoding", papers: [{ title: "Faster LLM inference with ...", authors: ["A. Author"], published: "2026-11-28", summary: "We propose...", categories: ["cs.CL"], pdf: "https://arxiv.org/pdf/2611.01234" }] },
    validate: (b) => str(b.query) || str(b.author) || str(b.doi) ? { ok: "papers" } : { error: 'Pass "query", "author" or "doi"' },
    run: async (env, _i, b) => {
      if (str(b.doi)) {
        const doi = str(b.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//, "");
        const d = await getJsonAny([`https://api.crossref.org/works/${encodeURIComponent(doi)}`], 86400, ident(env));
        const m = d.message ?? {};
        return { doi, title: m.title?.[0] ?? null, authors: (m.author ?? []).map((a: any) => [a.given, a.family].filter(Boolean).join(" ")), journal: m["container-title"]?.[0] ?? null, publisher: m.publisher ?? null, published: (m.issued?.["date-parts"]?.[0] ?? []).join("-") || null, citations: m["is-referenced-by-count"] ?? null, type: m.type ?? null, url: m.URL ?? `https://doi.org/${doi}`, abstract: m.abstract ? m.abstract.replace(/<[^>]+>/g, "").slice(0, 1500) : null, source: "Crossref" };
      }
      const terms = [str(b.query) && `all:${str(b.query).trim().split(/\s+/).map(encodeURIComponent).join("+AND+all:")}`, str(b.author) && `au:${encodeURIComponent(str(b.author).replace(/\s+/g, "_"))}`].filter(Boolean).join("+AND+");
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 25);
      const sort = str(b.sort).toLowerCase() === "newest" ? "submittedDate" : "relevance";
      let xml = "";
      try {
        const r = await fetch(`https://export.arxiv.org/api/query?search_query=${terms}&max_results=${limit}&sortBy=${sort}&sortOrder=descending`, { signal: AbortSignal.timeout(12000) });
        if (!r.ok) throw new Error(String(r.status));
        xml = await r.text();
      } catch (e) { throw new UpstreamError(`arXiv unreachable (${(e as Error).message})`); }
      const tag = (c: string, n: string) => c.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`))?.[1]?.replace(/\s+/g, " ").trim() ?? null;
      const papers = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => {
        const c = m[1], id = tag(c, "id") ?? "";
        return { title: tag(c, "title"), authors: [...c.matchAll(/<name>([^<]+)<\/name>/g)].map((x) => x[1]), published: tag(c, "published")?.slice(0, 10) ?? null, updated: tag(c, "updated")?.slice(0, 10) ?? null, summary: tag(c, "summary")?.slice(0, 1200) ?? null, categories: [...c.matchAll(/<category term="([^"]+)"/g)].map((x) => x[1]), url: id, pdf: id.replace("/abs/", "/pdf/") };
      });
      if (!papers.length) throw new UpstreamError("No papers found (not charged)");
      return { query: str(b.query) || null, author: str(b.author) || null, sort, papers, source: "arXiv" };
    },
  }),

  make({
    path: "/api/defi",
    priceUsd: "0.003",
    description: "Use when an agent researches DeFi: a protocol's TVL with 1-day and 7-day change, chains and category; the best yields (APY) for a token or chain filtered by minimum pool TVL and stablecoin-only; or the top protocols by TVL, overall or on one chain. Under 2 s.",
    tags: ["defi", "tvl", "yield", "apy", "protocols", "staking", "lending", "crypto"],
    inputExample: { mode: "yields", token: "USDC", chain: "base", minTvlUsd: 1000000 },
    inputSchema: props({ mode: { type: "string", description: "protocol, yields or top (default top)" }, protocol: { type: "string" }, token: { type: "string", description: "Token symbol for yields, e.g. USDC" }, chain: { type: "string" }, minTvlUsd: { type: "number", description: "Yields: minimum pool TVL (default 1,000,000)" }, stableOnly: { type: "boolean" }, limit: { type: "number", description: "1-30, default 10" } }, []),
    outputExample: { mode: "yields", pools: [{ project: "aave-v3", chain: "Base", symbol: "USDC", apy: 5.2, apyBase: 4.1, apyReward: 1.1, tvlUsd: 310000000, stablecoin: true }] },
    validate: ok,
    run: async (_e, _i, b) => {
      const mode = (str(b.mode) || (str(b.protocol) ? "protocol" : str(b.token) ? "yields" : "top")).toLowerCase();
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 30);
      if (mode === "yields") {
        const d = await getJsonAny(["https://yields.llama.fi/pools"], 900, {}, 15000);
        const tok = str(b.token).toUpperCase(), ch = str(b.chain).toLowerCase(), min = Number(b.minTvlUsd) || 1_000_000;
        const pools = (d.data ?? []).filter((p: any) => p.tvlUsd >= min && (!tok || String(p.symbol).toUpperCase().split(/[-/ ]/).includes(tok)) && (!ch || String(p.chain).toLowerCase() === ch) && (b.stableOnly !== true || p.stablecoin) && p.apy > 0 && p.apy < 1000)
          .sort((a: any, z: any) => z.apy - a.apy).slice(0, limit)
          .map((p: any) => ({ project: p.project, chain: p.chain, symbol: p.symbol, apy: round(p.apy, 2), apyBase: p.apyBase !== null ? round(p.apyBase, 2) : null, apyReward: p.apyReward !== null ? round(p.apyReward, 2) : null, tvlUsd: Math.round(p.tvlUsd), stablecoin: p.stablecoin, ilRisk: p.ilRisk, apyMean30d: p.apyMean30d !== null ? round(p.apyMean30d, 2) : null, poolId: p.pool }));
        if (!pools.length) throw new UpstreamError("No pool matches these filters (not charged)");
        return { mode, filters: { token: tok || null, chain: ch || null, minTvlUsd: min }, pools, source: "DefiLlama" };
      }
      const list = await getJsonAny(["https://api.llama.fi/protocols"], 900, {}, 15000);
      if (mode === "protocol") {
        const q = str(b.protocol).toLowerCase();
        const p = list.find((x: any) => x.slug === q || x.name.toLowerCase() === q) ?? list.find((x: any) => x.name.toLowerCase().includes(q));
        if (!p) throw new UpstreamError(`Protocol "${q}" not found (not charged)`);
        return { mode, name: p.name, slug: p.slug, category: p.category, tvlUsd: Math.round(p.tvl ?? 0), change1dPct: p.change_1d != null ? round(p.change_1d, 2) : null, change7dPct: p.change_7d != null ? round(p.change_7d, 2) : null, chains: p.chains, chainTvls: Object.fromEntries(Object.entries(p.chainTvls ?? {}).filter(([k]) => !k.includes("-")).map(([k, v]) => [k, Math.round(Number(v))])), mcapUsd: p.mcap ?? null, symbol: p.symbol ?? null, url: p.url ?? null, twitter: p.twitter ?? null, audits: p.audits ?? null, source: "DefiLlama" };
      }
      const ch = str(b.chain).toLowerCase();
      const tvlOn = (p: any) => (ch ? Number(Object.entries(p.chainTvls ?? {}).find(([k]) => k.toLowerCase() === ch)?.[1] ?? 0) : p.tvl ?? 0);
      return { mode: "top", chain: ch || null, protocols: list.filter((p: any) => p.category !== "CEX" && (!ch || (p.chains ?? []).some((c: string) => c.toLowerCase() === ch))).sort((a: any, z: any) => tvlOn(z) - tvlOn(a)).slice(0, limit).map((p: any) => ({ name: p.name, category: p.category, tvlUsd: Math.round(tvlOn(p)), change1dPct: p.change_1d != null ? round(p.change_1d, 2) : null, chains: (p.chains ?? []).slice(0, 8) })), source: "DefiLlama" };
    },
  }),

  make({
    path: "/api/funding-rates",
    priceUsd: "0.003",
    description: "Use when a trading agent needs perpetual futures data: current funding rate (hourly and annualized), open interest, mark and oracle price, premium, max leverage and 24h volume for one coin or all markets, ranked by open interest, funding or volume. Data from Hyperliquid, the largest on-chain perp exchange. Under 2 s.",
    tags: ["funding-rate", "perpetuals", "perps", "open-interest", "derivatives", "trading", "hyperliquid", "crypto"],
    inputExample: { coin: "ETH" },
    inputSchema: props({ coin: { type: "string", description: "Optional coin, e.g. BTC (default: all markets)" }, sort: { type: "string", description: "openInterest (default), funding or volume" }, limit: { type: "number", description: "1-50, default 15" } }, []),
    outputExample: { markets: [{ coin: "ETH", fundingHourlyPct: 0.00125, fundingAnnualizedPct: 10.95, openInterestUsd: 1820000000, markPrice: 1545.3, oraclePrice: 1544.9, premiumPct: 0.03, volume24hUsd: 2300000000 }] },
    validate: (b) => !str(b.coin) || /^[A-Za-z0-9]{1,15}$/.test(str(b.coin)) ? { ok: "perps" } : { error: "Invalid coin" },
    run: async (_e, _i, b) => {
      const [meta, ctxs] = await getJsonAny(["https://api.hyperliquid.xyz/info"], 30, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs" }) });
      const rows = (meta.universe ?? []).map((u: any, i: number) => {
        const c = ctxs[i] ?? {}; const f = Number(c.funding), mark = Number(c.markPx);
        return { coin: u.name, fundingHourlyPct: round(f * 100, 5), fundingAnnualizedPct: round(f * 24 * 365 * 100, 2), openInterestUsd: Math.round(Number(c.openInterest) * mark), markPrice: mark, oraclePrice: Number(c.oraclePx), premiumPct: c.premium != null ? round(Number(c.premium) * 100, 4) : null, volume24hUsd: Math.round(Number(c.dayNtlVlm)), maxLeverage: u.maxLeverage, delisted: !!u.isDelisted };
      }).filter((r: any) => !r.delisted);
      const coin = str(b.coin).toUpperCase();
      if (coin) { const r = rows.find((x: any) => x.coin === coin); if (!r) throw new UpstreamError(`No perp market for ${coin} (not charged)`); return { markets: [r], source: "Hyperliquid" }; }
      const key = ({ funding: "fundingAnnualizedPct", volume: "volume24hUsd" } as Record<string, string>)[str(b.sort).toLowerCase()] ?? "openInterestUsd";
      const limit = Math.min(Math.max(Number(b.limit) || 15, 1), 50);
      return { sort: key, markets: rows.sort((a: any, z: any) => Math.abs(z[key]) - Math.abs(a[key])).slice(0, limit), source: "Hyperliquid" };
    },
  }),

  make({
    path: "/api/fear-greed",
    priceUsd: "0.001",
    description: "Use when an agent wants the crypto market mood before trading or writing about markets. The Crypto Fear & Greed Index (0-100) with its label, change versus yesterday, last week and last month, up to 90 days of history, plus BTC and ETH 24h moves. Under 1 s.",
    tags: ["fear-and-greed", "sentiment", "crypto", "market-mood", "bitcoin", "trading", "indicator"],
    inputExample: {},
    inputSchema: props({ days: { type: "number", description: "History length (1-90, default 30)" } }, []),
    outputExample: { value: 23, label: "Extreme Fear", yesterday: 28, lastWeek: 41, lastMonth: 62, btc24hPct: -4.7, eth24hPct: 1.8 },
    validate: ok,
    run: async (_e, _i, b) => {
      const n = Math.min(Math.max(Number(b.days) || 30, 1), 90);
      const [d, btc, eth] = await Promise.all([getJsonAny([`https://api.alternative.me/fng/?limit=${Math.max(n, 31)}`], 600), spot("BTC").catch(() => null), spot("ETH").catch(() => null)]);
      const h = (d.data ?? []).map((x: any) => ({ date: new Date(Number(x.timestamp) * 1000).toISOString().slice(0, 10), value: Number(x.value), label: x.value_classification }));
      if (!h.length) throw new UpstreamError("Index unavailable (not charged)");
      return { value: h[0].value, label: h[0].label, date: h[0].date, yesterday: h[1]?.value ?? null, lastWeek: h[7]?.value ?? null, lastMonth: h[30]?.value ?? null, btc24hPct: btc?.change24hPct ?? null, eth24hPct: eth?.change24hPct ?? null, history: h.slice(0, n), source: "Alternative.me Fear & Greed Index, Coinbase" };
    },
  }),

  make({
    path: "/api/wallet-balance",
    priceUsd: "0.002",
    description: "Use when an agent needs what an EVM wallet holds before paying, trading or reporting. Native coin plus USDC and USDT balances with USD values and a total, on Ethereum, Base, Arbitrum, Optimism, Polygon, BSC and Avalanche (one chain or all), and the wallet's transaction count per chain. Under 3 s.",
    tags: ["wallet", "balance", "portfolio", "usdc", "evm", "base", "ethereum", "crypto"],
    inputExample: { address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", chain: "base" },
    inputSchema: props({ address: { type: "string", description: "EVM address" }, chain: { type: "string", description: "One chain or all (default)" } }, ["address"]),
    outputExample: { address: "0xd8dA...6045", totalUsd: 1543.2, chains: [{ chain: "base", native: { symbol: "ETH", balance: 0.5, usd: 772.5 }, usdc: 770.7, usdt: null, txCount: 120 }] },
    validate: (b) => evm(str(b.address)) ? (!str(b.chain) || str(b.chain) === "all" || RPC[str(b.chain).toLowerCase()] ? { ok: str(b.address) } : { error: `chain must be one of: ${Object.keys(RPC).join(", ")}, all` }) : { error: 'Pass "address" (0x...)' },
    run: async (_e, addr, b) => {
      const chains = !str(b.chain) || str(b.chain) === "all" ? Object.keys(RPC) : [str(b.chain).toLowerCase()];
      const prices: Record<string, number> = {};
      await Promise.all([...new Set(chains.map((c) => RPC[c].native))].map(async (n) => { try { prices[n] = (await spot(n)).price; } catch { /* none */ } }));
      const data = `0x70a08231000000000000000000000000${addr.slice(2).toLowerCase()}`;
      const res = await Promise.all(chains.map(async (c) => {
        try {
          const [bal, nonce, usdc, usdt] = await Promise.all([
            rpc(RPC[c].urls, "eth_getBalance", [addr, "latest"]), rpc(RPC[c].urls, "eth_getTransactionCount", [addr, "latest"]).catch(() => null),
            TOKENS[c]?.usdc ? rpc(RPC[c].urls, "eth_call", [{ to: TOKENS[c].usdc, data }, "latest"]).catch(() => null) : null,
            TOKENS[c]?.usdt ? rpc(RPC[c].urls, "eth_call", [{ to: TOKENS[c].usdt, data }, "latest"]).catch(() => null) : null,
          ]);
          const dec = DECIMALS[c] ?? 6;
          const native = Number(BigInt(bal)) / 1e18, px = prices[RPC[c].native];
          const tok = (h: string | null) => (h === null ? null : h && h !== "0x" ? round(Number(BigInt(h)) / 10 ** dec, 4) : 0);
          const u = tok(usdc), t = tok(usdt);
          return { chain: c, native: { symbol: RPC[c].native, balance: round(native, 8), usd: px ? round(native * px, 2) : null }, usdc: u, usdt: t, txCount: nonce !== null ? parseInt(nonce, 16) : null, totalUsd: round((px ? native * px : 0) + (u ?? 0) + (t ?? 0), 2) };
        } catch (e) { return { chain: c, error: (e as Error).message }; }
      }));
      return { address: addr, totalUsd: round(res.reduce((s: number, r: any) => s + (r.totalUsd ?? 0), 0), 2), chains: res, note: "Native coin, USDC and USDT only; other tokens are not counted." };
    },
  }),

  make({
    path: "/api/tx-status",
    priceUsd: "0.002",
    description: "Use when an agent sent or received an on-chain payment and must confirm it. For an EVM transaction hash: success or failure, confirmations, block time, from/to, value, gas used and fee in USD, and every token transfer decoded (USDC, USDT, any ERC-20 with symbol and amount). Auto-detects the chain across 7 networks. Under 3 s.",
    tags: ["transaction", "tx-status", "receipt", "payment-confirmation", "evm", "base", "usdc", "crypto"],
    inputExample: { hash: "0xd08cbabe2f7a972de5a02c0c1f9d5aa9c2e08d7798d4903b3ec581053ac3ea42", chain: "base" },
    inputSchema: props({ hash: { type: "string", description: "Transaction hash (0x + 64 hex)" }, chain: { type: "string", description: "Optional; auto-detected" } }, ["hash"]),
    outputExample: { hash: "0xd08c...ea42", chain: "base", status: "success", confirmations: 1520, timestamp: "2026-12-03T09:12:01Z", from: "0x...", to: "0x8335...", feeUsd: 0.0004, transfers: [{ token: "USDC", amount: 0.01, from: "0x...", to: "0x4b19..." }] },
    validate: (b) => /^0x[a-fA-F0-9]{64}$/.test(str(b.hash)) ? (!str(b.chain) || RPC[str(b.chain).toLowerCase()] ? { ok: str(b.hash) } : { error: `chain must be one of: ${Object.keys(RPC).join(", ")}` }) : { error: 'Pass "hash" (0x + 64 hex characters)' },
    run: async (_e, hash, b) => {
      const order = str(b.chain) ? [str(b.chain).toLowerCase()] : ["base", "ethereum", "arbitrum", "optimism", "polygon", "bsc", "avalanche"];
      let chain = "", rc: any = null;
      for (const c of order) { const r = await rpc(RPC[c].urls, "eth_getTransactionReceipt", [hash]).catch(() => null); if (r) { chain = c; rc = r; break; } }
      if (!rc) throw new UpstreamError("Transaction not found on supported chains (pending or wrong hash; not charged)");
      const [tx, blk, head, px] = await Promise.all([rpc(RPC[chain].urls, "eth_getTransactionByHash", [hash]).catch(() => null), rpc(RPC[chain].urls, "eth_getBlockByNumber", [rc.blockNumber, false]).catch(() => null), rpc(RPC[chain].urls, "eth_blockNumber").catch(() => null), spot(RPC[chain].native).catch(() => null)]);
      const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
      const logs = (rc.logs ?? []).filter((l: any) => l.topics?.[0] === TRANSFER && l.topics.length === 3);
      const tokens = [...new Set(logs.map((l: any) => l.address.toLowerCase()))].slice(0, 8) as string[];
      const meta: Record<string, { symbol: string; decimals: number }> = {};
      await Promise.all(tokens.map(async (t) => {
        try {
          const [sym, dec] = await Promise.all([rpc(RPC[chain].urls, "eth_call", [{ to: t, data: "0x95d89b41" }, "latest"]), rpc(RPC[chain].urls, "eth_call", [{ to: t, data: "0x313ce567" }, "latest"])]);
          const hex = String(sym).slice(2), len = parseInt(hex.slice(64, 128), 16);
          meta[t] = { symbol: len ? decodeURIComponent(hex.slice(128, 128 + len * 2).replace(/(..)/g, "%$1")) : "?", decimals: parseInt(dec, 16) };
        } catch { meta[t] = { symbol: "?", decimals: 18 }; }
      }));
      const transfers = logs.slice(0, 30).map((l: any) => {
        const m = meta[l.address.toLowerCase()] ?? { symbol: "?", decimals: 18 };
        return { token: m.symbol, contract: l.address, amount: round(Number(BigInt(l.data)) / 10 ** m.decimals, 8), from: `0x${l.topics[1].slice(26)}`, to: `0x${l.topics[2].slice(26)}` };
      });
      const gasUsed = parseInt(rc.gasUsed, 16), price = parseInt(rc.effectiveGasPrice ?? tx?.gasPrice ?? "0x0", 16);
      const fee = (gasUsed * price) / 1e18;
      return {
        hash, chain, status: rc.status === "0x1" ? "success" : "failed", blockNumber: parseInt(rc.blockNumber, 16), confirmations: head ? parseInt(head, 16) - parseInt(rc.blockNumber, 16) + 1 : null,
        timestamp: blk?.timestamp ? new Date(parseInt(blk.timestamp, 16) * 1000).toISOString() : null, from: rc.from, to: rc.to, contractCreated: rc.contractAddress ?? null,
        value: tx?.value ? round(Number(BigInt(tx.value)) / 1e18, 8) : null, nativeToken: RPC[chain].native, gasUsed, feeNative: round(fee, 10), feeUsd: px ? round(fee * px.price, 6) : null, transfers,
      };
    },
  }),

  make({
    path: "/api/drug-info",
    priceUsd: "0.005",
    description: "Use when an agent needs official US drug information: for a brand or generic name, the FDA label essentials (indications, dosage summary, warnings, contraindications, interactions, active ingredients, manufacturer), recent recalls, and the most reported adverse reactions. Informational, not medical advice. Under 3 s.",
    tags: ["drugs", "fda", "medication", "drug-label", "recalls", "adverse-events", "health", "pharma"],
    inputExample: { name: "ibuprofen" },
    inputSchema: props({ name: { type: "string", description: "Brand or generic drug name" } }, ["name"]),
    outputExample: { name: "ibuprofen", brandNames: ["Advil", "Motrin"], indications: "For temporary relief of minor aches and pains...", warnings: "Stomach bleeding warning...", recalls: [{ date: "2026-08-12", reason: "Foreign matter", classification: "Class II" }], adverseEvents: { topReactions: [{ reaction: "nausea", reports: 9100 }] } },
    validate: (b) => /^[\w\s\-.,()]{2,60}$/.test(str(b.name)) ? { ok: str(b.name) } : { error: 'Pass "name" (drug name)' },
    run: async (_e, name) => {
      const q = encodeURIComponent(`"${name}"`);
      const F = "https://api.fda.gov/drug";
      const [lab, rec, ae] = await Promise.all([
        getJsonAny([`${F}/label.json?search=openfda.brand_name:${q}+openfda.generic_name:${q}&limit=1`], 86400).catch(() => null),
        getJsonAny([`${F}/enforcement.json?search=product_description:${q}&sort=report_date:desc&limit=5`], 86400).catch(() => null),
        getJsonAny([`${F}/event.json?search=patient.drug.medicinalproduct:${q}&count=patient.reaction.reactionmeddrapt.exact&limit=8`], 86400).catch(() => null),
      ]);
      const l = lab?.results?.[0];
      if (!l && !rec?.results?.length) throw new UpstreamError(`No FDA record found for "${name}" (not charged)`);
      const first = (x: unknown) => (Array.isArray(x) ? String(x[0] ?? "") : "").replace(/\s+/g, " ").slice(0, 900) || null;
      return {
        name, brandNames: l?.openfda?.brand_name ?? [], genericNames: l?.openfda?.generic_name ?? [], manufacturer: l?.openfda?.manufacturer_name?.[0] ?? null, route: l?.openfda?.route ?? [], activeIngredients: first(l?.active_ingredient),
        indications: first(l?.indications_and_usage), dosage: first(l?.dosage_and_administration), warnings: first(l?.warnings ?? l?.warnings_and_cautions), contraindications: first(l?.contraindications), interactions: first(l?.drug_interactions), boxedWarning: first(l?.boxed_warning),
        recalls: (rec?.results ?? []).map((r: any) => ({ date: r.report_date ? `${r.report_date.slice(0, 4)}-${r.report_date.slice(4, 6)}-${r.report_date.slice(6, 8)}` : null, reason: r.reason_for_recall?.slice(0, 200), classification: r.classification, status: r.status, firm: r.recalling_firm })),
        adverseEvents: ae?.results ? { topReactions: ae.results.map((r: any) => ({ reaction: String(r.term).toLowerCase(), reports: r.count })) } : null,
        disclaimer: "From FDA public data (openFDA). Not medical advice; ask a doctor or pharmacist.",
        source: "openFDA",
      };
    },
  }),

  make({
    path: "/api/barcode",
    priceUsd: "0.002",
    description: "Use when an agent has a product barcode (EAN/UPC) or product name and needs what it is: name, brand, quantity, categories, ingredients, allergens, Nutri-Score, NOVA processing level, nutrition per 100 g and image. Food, drinks and cosmetics, worldwide. Under 2 s.",
    tags: ["barcode", "ean", "upc", "product-lookup", "food", "nutrition", "allergens", "retail"],
    inputExample: { barcode: "3017620422003" },
    inputSchema: props({ barcode: { type: "string", description: "EAN-13, EAN-8 or UPC" }, query: { type: "string", description: "Or search by product name" } }, []),
    outputExample: { barcode: "3017620422003", name: "Nutella", brand: "Ferrero", quantity: "400 g", nutriScore: "e", nova: 4, allergens: ["milk", "nuts", "soybeans"], nutritionPer100g: { energyKcal: 539, sugars: 56.3, fat: 30.9, salt: 0.107 } },
    validate: (b) => /^\d{8,14}$/.test(str(b.barcode)) ? { ok: str(b.barcode) } : str(b.query) ? { ok: str(b.query) } : { error: 'Pass "barcode" (8-14 digits) or "query"' },
    run: async (env, x, b) => {
      const H = ident(env);
      let p: any;
      if (/^\d{8,14}$/.test(str(b.barcode))) {
        const d = await getJsonAny([`https://world.openfoodfacts.org/api/v2/product/${x}.json`, `https://world.openbeautyfacts.org/api/v2/product/${x}.json`], 86400, H);
        if (d.status !== 1 || !d.product) throw new UpstreamError(`Barcode ${x} not found (not charged)`);
        p = d.product;
      } else {
        const d = await getJsonAny([`https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(x)}&search_simple=1&json=1&page_size=1`], 86400, H, 12000);
        p = d.products?.[0];
        if (!p) throw new UpstreamError(`No product found for "${x}" (not charged)`);
      }
      const n = p.nutriments ?? {};
      return {
        barcode: p.code ?? x, name: p.product_name || p.generic_name || null, brand: p.brands || null, quantity: p.quantity || null, categories: (p.categories || "").split(",").map((s: string) => s.trim()).filter(Boolean).slice(0, 6), countries: (p.countries || "").split(",").map((s: string) => s.trim()).filter(Boolean).slice(0, 6),
        ingredients: p.ingredients_text || null, allergens: (p.allergens_tags ?? []).map((a: string) => a.replace(/^en:/, "")), nutriScore: p.nutriscore_grade || null, nova: p.nova_group ?? null, ecoScore: p.ecoscore_grade || null,
        nutritionPer100g: { energyKcal: n["energy-kcal_100g"] ?? null, fat: n.fat_100g ?? null, saturatedFat: n["saturated-fat_100g"] ?? null, carbohydrates: n.carbohydrates_100g ?? null, sugars: n.sugars_100g ?? null, fiber: n.fiber_100g ?? null, proteins: n.proteins_100g ?? null, salt: n.salt_100g ?? null },
        image: p.image_url || null, url: p.code ? `https://world.openfoodfacts.org/product/${p.code}` : null, source: "Open Food Facts (ODbL)",
      };
    },
  }),

  make({
    path: "/api/ssl-cert",
    priceUsd: "0.002",
    description: "Use when an agent checks a domain's TLS/SSL certificates (security audits, phishing checks, expiry monitoring). From public Certificate Transparency logs: the current certificate's issuer, validity dates and days left, covered names, how many certificates were issued recently, and the subdomains they reveal. Under 5 s.",
    tags: ["ssl", "tls", "certificate", "expiry", "certificate-transparency", "subdomains", "security", "monitoring"],
    inputExample: { domain: "stripe.com" },
    inputSchema: props({ domain: { type: "string", description: "Domain, e.g. example.com" } }, ["domain"]),
    outputExample: { domain: "stripe.com", current: { issuer: "DigiCert Inc", notBefore: "2026-09-01", notAfter: "2027-09-30", daysLeft: 300, names: ["stripe.com", "www.stripe.com"] }, issuedLast90Days: 12, subdomains: ["api.stripe.com", "dashboard.stripe.com"] },
    validate: (b) => { const d = str(b.domain || b.url).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""); return /^([a-z0-9-]{1,63}\.)+[a-z]{2,24}$/.test(d) ? { ok: d } : { error: 'Pass "domain" like example.com' }; },
    run: async (_e, d) => {
      const now = Date.now();
      type Cert = { names: string[]; issuer: string; notBefore: string; notAfter: string; serial?: string };
      let certs: Cert[] = [];
      let source = "Cert Spotter (Certificate Transparency)";
      try {
        const cs: any[] = await getJsonAny([`https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(d)}&include_subdomains=true&expand=dns_names&expand=issuer`], 3600, {}, 15000);
        certs = cs.map((c) => ({ names: c.dns_names ?? [], issuer: c.issuer?.friendly_name ?? c.issuer?.name ?? "unknown", notBefore: c.not_before, notAfter: c.not_after, serial: c.cert_sha256 }));
      } catch {
        const list: any[] = await getJsonAny([`https://crt.sh/?q=${encodeURIComponent(d)}&output=json`], 3600, {}, 25000);
        certs = list.map((c) => ({ names: String(c.name_value).split("\n"), issuer: String(c.issuer_name).match(/O=([^,]+)/)?.[1] ?? c.issuer_name, notBefore: c.not_before, notAfter: c.not_after, serial: c.serial_number }));
        source = "crt.sh (Certificate Transparency)";
      }
      if (!certs.length) throw new UpstreamError(`No certificates found for ${d} (not charged)`);
      const covers = (c: Cert) => c.names.some((n) => n === d || n === `*.${d}`);
      const valid = certs.filter((c) => Date.parse(c.notAfter) > now && Date.parse(c.notBefore) <= now && covers(c));
      const cur = [...valid].sort((a, z) => Date.parse(z.notBefore) - Date.parse(a.notBefore))[0] ?? [...certs].sort((a, z) => Date.parse(z.notBefore) - Date.parse(a.notBefore))[0];
      const subs = [...new Set(certs.flatMap((c) => c.names).map((n) => n.toLowerCase().replace(/^\*\./, "")).filter((n) => n.endsWith(`.${d}`)))].sort().slice(0, 200);
      return {
        domain: d,
        current: cur ? { issuer: cur.issuer, notBefore: String(cur.notBefore).slice(0, 10), notAfter: String(cur.notAfter).slice(0, 10), daysLeft: Math.floor((Date.parse(cur.notAfter) - now) / 86_400_000), names: cur.names.slice(0, 30), expiringSoon: Date.parse(cur.notAfter) - now < 14 * 86_400_000 } : null,
        validCertificates: valid.length, issuedLast90Days: certs.filter((c) => now - Date.parse(c.notBefore) < 90 * 86_400_000).length,
        issuers: [...new Set(certs.map((c) => c.issuer))].slice(0, 6), subdomains: subs, subdomainCount: subs.length, source,
      };
    },
  }),

  make({
    path: "/api/stablecoins",
    priceUsd: "0.002",
    description: "Use when an agent holds, accepts or routes stablecoins and must check they are safe. Current price and peg deviation for the top stablecoins (USDT, USDC, DAI, USDe...), supply and 7-day supply change, peg mechanism, number of chains and a depeg alert flag; or one coin by symbol. Under 2 s.",
    tags: ["stablecoins", "depeg", "usdc", "usdt", "peg-monitor", "crypto", "risk", "defi"],
    inputExample: { symbol: "USDC" },
    inputSchema: props({ symbol: { type: "string", description: "Optional symbol (default: top 15)" } }, []),
    outputExample: { stablecoins: [{ symbol: "USDC", name: "USD Coin", price: 0.9998, pegDeviationPct: -0.02, depegAlert: false, supplyUsd: 76000000000, supplyChange7dPct: 1.2, mechanism: "fiat-backed", chains: 98 }] },
    validate: ok,
    run: async (_e, _i, b) => {
      const d = await getJsonAny(["https://stablecoins.llama.fi/stablecoins?includePrices=true"], 600, {}, 15000);
      const sym = str(b.symbol).toUpperCase();
      const rows = (d.peggedAssets ?? []).filter((s: any) => !sym || String(s.symbol).toUpperCase() === sym).map((s: any) => {
        const peg = s.pegType === "peggedUSD" ? 1 : null;
        const cur = Number(Object.values(s.circulating ?? {})[0] ?? 0), wk = Number(Object.values(s.circulatingPrevWeek ?? {})[0] ?? 0);
        const dev = peg && s.price ? round(((s.price - peg) / peg) * 100, 3) : null;
        return { symbol: s.symbol, name: s.name, price: s.price ?? null, pegDeviationPct: dev, depegAlert: dev !== null ? Math.abs(dev) >= 1 : null, supplyUsd: Math.round(cur), supplyChange7dPct: wk ? round(((cur - wk) / wk) * 100, 2) : null, pegType: s.pegType, mechanism: s.pegMechanism, chains: (s.chains ?? []).length };
      }).sort((a: any, z: any) => z.supplyUsd - a.supplyUsd).slice(0, sym ? 3 : 15);
      if (!rows.length) throw new UpstreamError(`Stablecoin ${sym} not found (not charged)`);
      return { stablecoins: rows, source: "DefiLlama" };
    },
  }),

  make({
    path: "/api/hacker-news",
    priceUsd: "0.002",
    description: "Use when an agent tracks what developers and founders are discussing: the current Hacker News front page, or a keyword search of stories (most popular or newest), with points, comment count, author, date and links. Under 2 s.",
    tags: ["hacker-news", "tech-news", "startups", "developers", "trends", "monitoring", "research"],
    inputExample: { query: "x402", sort: "newest", limit: 5 },
    inputSchema: props({ query: { type: "string", description: "Optional search (default: front page)" }, sort: { type: "string", description: "popular (default) or newest" }, limit: { type: "number", description: "1-30, default 10" } }, []),
    outputExample: { stories: [{ title: "Show HN: ...", url: "https://...", points: 412, comments: 133, author: "pg", date: "2026-12-04T08:10:00Z", hnUrl: "https://news.ycombinator.com/item?id=..." }] },
    validate: ok,
    run: async (_e, _i, b) => {
      const limit = Math.min(Math.max(Number(b.limit) || 10, 1), 30);
      const q = str(b.query);
      const url = q ? `https://hn.algolia.com/api/v1/${str(b.sort).toLowerCase() === "newest" ? "search_by_date" : "search"}?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=${limit}` : `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${limit}`;
      const d = await getJsonAny([url], 120);
      const stories = (d.hits ?? []).map((h: any) => ({ title: h.title, url: h.url ?? null, points: h.points, comments: h.num_comments, author: h.author, date: h.created_at, hnUrl: `https://news.ycombinator.com/item?id=${h.objectID}` }));
      if (q && !stories.length) throw new UpstreamError(`No stories match "${q}" (not charged)`);
      return { query: q || null, stories, source: "Hacker News (Algolia)" };
    },
  }),

  make({
    path: "/api/economy",
    priceUsd: "0.003",
    description: "Use when an agent needs macroeconomic facts about a country: GDP and GDP per capita, growth, inflation, unemployment, population, government debt, current account, exports and FDI, with latest values and a 10-year history, from the World Bank. Any country by ISO code. Under 3 s.",
    tags: ["economy", "gdp", "inflation", "unemployment", "macro", "world-bank", "country-data", "research"],
    inputExample: { country: "IE" },
    inputSchema: props({ country: { type: "string", description: "ISO 2 or 3 letter code, e.g. FR or FRA" }, indicators: { type: "string", description: "Optional subset: gdp,gdpPerCapita,growth,inflation,unemployment,population,debt,currentAccount,exports,fdi" } }, ["country"]),
    outputExample: { country: "Ireland", indicators: { gdpUsd: { latest: 545000000000, year: 2025 }, inflationPct: { latest: 2.1, year: 2025 }, unemploymentPct: { latest: 4.3, year: 2025 } } },
    validate: (b) => /^[A-Za-z]{2,3}$/.test(str(b.country)) ? { ok: str(b.country).toUpperCase() } : { error: 'Pass "country" as an ISO code (e.g. FR, US, IE)' },
    run: async (_e, cc, b) => {
      const IND: Record<string, [string, string]> = { gdp: ["NY.GDP.MKTP.CD", "gdpUsd"], gdpPerCapita: ["NY.GDP.PCAP.CD", "gdpPerCapitaUsd"], growth: ["NY.GDP.MKTP.KD.ZG", "gdpGrowthPct"], inflation: ["FP.CPI.TOTL.ZG", "inflationPct"], unemployment: ["SL.UEM.TOTL.ZS", "unemploymentPct"], population: ["SP.POP.TOTL", "population"], debt: ["GC.DOD.TOTL.GD.ZS", "governmentDebtPctGdp"], currentAccount: ["BN.CAB.XOKA.GD.ZS", "currentAccountPctGdp"], exports: ["NE.EXP.GNFS.ZS", "exportsPctGdp"], fdi: ["BX.KLT.DINV.WD.GD.ZS", "fdiInflowsPctGdp"] };
      const want = str(b.indicators) ? str(b.indicators).split(",").map((s) => s.trim()).filter((k) => IND[k]) : Object.keys(IND);
      const year = new Date().getUTCFullYear();
      let countryName: string | null = null;
      const out: Record<string, unknown> = {};
      await Promise.all(want.map(async (k) => {
        const [code, label] = IND[k];
        try {
          const d = await getJsonAny([`https://api.worldbank.org/v2/country/${cc}/indicator/${code}?format=json&date=${year - 11}:${year}&per_page=20`], 86400);
          const rows = (d?.[1] ?? []).filter((r: any) => r.value !== null).sort((a: any, z: any) => Number(z.date) - Number(a.date));
          countryName ??= d?.[1]?.[0]?.country?.value ?? null;
          out[label] = rows.length ? { latest: round(rows[0].value, 2), year: Number(rows[0].date), history: rows.slice(0, 10).map((r: any) => ({ year: Number(r.date), value: round(r.value, 2) })) } : null;
        } catch { out[label] = null; }
      }));
      if (!countryName && Object.values(out).every((v) => v === null)) throw new UpstreamError(`No World Bank data for ${cc} (not charged)`);
      return { country: countryName, code: cc, indicators: out, source: "World Bank Open Data" };
    },
  }),
];
