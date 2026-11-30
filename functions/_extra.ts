// Niche services where agent demand exceeds supply: link safety, email verification,
// phone validation, wallet risk. Served by functions/api/[service].ts. Not a route.
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";
import type { Micro } from "./_micro";
import { page, registrableDomain, doh, rdap, wayback } from "./_micro";
import { UpstreamError } from "./_shared";
import { UA } from "./_web";

const schema = (props: Record<string, unknown>, required: string[]) => ({ type: "object", properties: props, required });
const outSchema = (o: Record<string, unknown>) => ({ type: "object", properties: Object.fromEntries(Object.keys(o).map((k) => [k, {}])) });

function lev(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// ---------- url-safety ----------
const BRANDS = ["paypal", "apple", "icloud", "google", "gmail", "microsoft", "office365", "outlook", "amazon", "netflix", "facebook", "instagram", "whatsapp", "metamask", "coinbase", "binance", "kraken", "uniswap", "opensea", "phantom", "trustwallet", "ledger", "trezor", "chase", "wellsfargo", "bankofamerica", "dhl", "fedex", "usps", "dropbox", "docusign", "steam", "roblox", "discord", "telegram", "twitter", "linkedin", "stripe", "revolut", "wise", "blockchain", "kucoin", "okx", "bybit", "arbitrum", "solana", "pancakeswap", "walletconnect"];
const RISKY_TLD = /\.(zip|mov|top|xyz|icu|click|link|gq|ml|cf|tk|ga|buzz|rest|cam|monster|sbs|cfd|lol|shop|online|site|live|support|help|claims?)$/i;
const SHORTENERS = /^(bit\.ly|t\.co|tinyurl\.com|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|t\.ly|rb\.gy|tiny\.cc|s\.id)$/i;
const FREE_HOST = /\.(vercel\.app|netlify\.app|github\.io|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|glitch\.me|repl\.co|replit\.app|wixsite\.com|weebly\.com|carrd\.co|framer\.website|webflow\.io|000webhostapp\.com|blogspot\.com|ngrok(-free)?\.app|onrender\.com|herokuapp\.com)$/i;
const BAIT = /(login|log-in|signin|sign-in|verify|verification|secure|account|update|wallet|airdrop|claim|reward|bonus|unlock|recover|support|helpdesk|billing|invoice|connect|validate|restore|sync)/i;

const urlSafety: Micro = {
  def: {
    path: "/api/url-safety",
    priceUsd: "0.005",
    description:
      "Use when an agent is about to open, click, summarize or share a link and needs to know if it is phishing, a scam or malware bait. Checks domain age, brand lookalikes (paypa1, metamask-login...), risky TLDs, shorteners, redirect chain, known phishing lists, password/seed-phrase forms and free hosting. Returns safe/suspicious/dangerous with reasons. 1-5 s.",
    tags: ["url-safety", "phishing", "scam", "link-check", "malware", "security", "fraud", "browser-agent"],
    inputExample: { url: "https://metamask-wallet-verify.xyz/connect" },
    inputSchema: schema({ url: { type: "string", description: "Link to check (http/https)" } }, ["url"]),
    outputExample: { url: "https://metamask-wallet-verify.xyz/connect", verdict: "dangerous", score: 12, reasons: ["Looks like brand 'metamask' but is not its domain", "Risky TLD .xyz", "Domain registered 3 days ago"], finalUrl: "https://metamask-wallet-verify.xyz/connect", domainAgeDays: 3 },
    outputSchema: { type: "object", properties: { verdict: { type: "string" }, score: { type: "number" }, reasons: { type: "array" } }, required: ["verdict", "score"] },
  },
  run: async (_env, url) => {
    const reasons: string[] = [];
    const good: string[] = [];
    let score = 100;
    const bad = (pts: number, msg: string) => { score -= pts; reasons.push(msg); };
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const domain = registrableDomain(host);
    const label = domain.split(".")[0];

    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) bad(30, "Host is a raw IP address");
    if (host.includes("xn--")) bad(25, "Internationalized (punycode) domain: possible look-alike characters");
    if (host.split(".").length > 4) bad(10, "Unusually many subdomains");
    if (url.length > 120) bad(5, "Very long URL");
    if (u.username || url.includes("@")) bad(20, "URL contains '@' (classic deception trick)");
    if ((label.match(/-/g) ?? []).length >= 2) bad(8, "Many hyphens in the domain");
    if (RISKY_TLD.test(domain)) bad(15, `Risky TLD .${domain.split(".").pop()}`);
    if (SHORTENERS.test(host)) bad(10, "Link shortener hides the real destination");
    if (FREE_HOST.test(host)) bad(10, `Hosted on a free subdomain (${host})`);
    if (BAIT.test(host)) bad(10, "Bait words in the domain (login/verify/wallet/claim...)");
    for (const b of BRANDS) {
      if (label === b) { good.push(`Official-looking domain for ${b}`); break; }
      const sub = host.replace(domain, "");
      if ((b.length >= 5 && label !== b && lev(label, b) <= (b.length >= 8 ? 2 : 1)) || (label.includes(b) && label !== b) || (sub.includes(b) && label !== b)) {
        bad(35, `Looks like brand '${b}' but is not its domain`);
        break;
      }
    }

    // redirects (manual, max 6)
    const chain: { url: string; status: number }[] = [];
    let cur = url;
    for (let i = 0; i < 6; i++) {
      try {
        const r = await fetch(cur, { redirect: "manual", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) });
        chain.push({ url: cur, status: r.status });
        const loc = r.headers.get("location");
        r.body?.cancel();
        if (!(r.status >= 300 && r.status < 400 && loc)) break;
        cur = new URL(loc, cur).toString();
      } catch {
        chain.push({ url: cur, status: 0 });
        break;
      }
    }
    const finalUrl = chain[chain.length - 1]?.url ?? url;
    const finalDomain = registrableDomain(new URL(finalUrl).hostname);
    if (finalDomain !== domain) bad(10, `Redirects to another domain (${finalDomain})`);
    if (chain[chain.length - 1]?.status === 0) reasons.push("Site did not respond");

    const [who, wb, gp, p] = await Promise.all([
      rdap(finalDomain),
      wayback(new URL(finalUrl).hostname.replace(/^www\./, "")),
      fetch(`https://api.gopluslabs.io/api/v1/phishing_site?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json() as Promise<any>).catch(() => null),
      page(finalUrl).catch(() => null),
    ]);
    const age = who?.ageDays ?? wb.ageDays;
    if (age !== null && age !== undefined) {
      if (age < 30) bad(30, `Domain registered ${age} days ago`);
      else if (age < 180) bad(10, `Domain is only ${age} days old`);
      else if (age > 730) good.push(`Domain older than 2 years (${age} days)`);
    }
    const listed = gp?.result?.phishing_site === 1;
    if (listed) bad(70, "Listed as a phishing site (GoPlus)");
    let seedForm = false;
    if (p) {
      const inputs = p.root.querySelectorAll("input, textarea");
      seedForm = inputs.some((i) => /seed|mnemonic|recovery|secret phrase|private key|12 words|24 words/i.test(`${i.getAttribute("name") ?? ""} ${i.getAttribute("placeholder") ?? ""} ${i.getAttribute("id") ?? ""}`));
      if (seedForm) bad(60, "Page asks for a seed phrase or private key");
      const pw = inputs.some((i) => (i.getAttribute("type") ?? "").toLowerCase() === "password");
      const title = (p.root.querySelector("title")?.text ?? "").toLowerCase();
      const brandInTitle = BRANDS.find((b) => title.includes(b) && !finalDomain.startsWith(b + "."));
      if (pw && brandInTitle) bad(30, `Login form branded '${brandInTitle}' on a different domain`);
      const offsiteForm = p.root.querySelectorAll("form[action]").some((f) => { try { return registrableDomain(new URL(f.getAttribute("action")!, finalUrl).hostname) !== finalDomain; } catch { return false; } });
      if (pw && offsiteForm) bad(20, "Password form submits to another domain");
      if (!finalUrl.startsWith("https:")) bad(10, "No HTTPS");
    }
    score = Math.max(0, Math.min(100, score));
    return {
      url,
      verdict: listed || seedForm || score < 40 ? "dangerous" : score < 75 ? "suspicious" : "safe",
      score,
      reasons,
      positives: good,
      finalUrl,
      redirects: chain,
      domain: finalDomain,
      domainAgeDays: age ?? null,
      firstArchived: wb.first?.date ?? null,
      listedPhishing: gp ? listed : null,
      disclaimer: "Heuristics and public lists; a 'safe' verdict is not a guarantee.",
    };
  },
};

// ---------- email-verify ----------
const DISPOSABLE = new Set("10minutemail.com 10minutemail.net 20minutemail.com 33mail.com anonbox.net burnermail.io byom.de dispostable.com dropmail.me emailondeck.com fakeinbox.com fakemail.net getairmail.com getnada.com guerrillamail.com guerrillamail.net guerrillamail.org guerrillamailblock.com harakirimail.com inboxkitten.com incognitomail.org jetable.org mail.tm mail7.io mailcatch.com maildrop.cc mailinator.com mailinator.net mailnesia.com mailpoof.com mailsac.com mintemail.com moakt.com mohmal.com mytemp.email nada.email sharklasers.com spam4.me spamgourmet.com temp-mail.io temp-mail.org tempail.com tempinbox.com tempmail.com tempmail.dev tempmail.net tempmailo.com tempr.email throwawaymail.com trashmail.com trashmail.de trbvm.com yopmail.com yopmail.fr yopmail.net emailfake.com fakemailgenerator.com tmail.ws tmpmail.org tmpmail.net linshiyouxiang.net minuteinbox.com spambox.us wegwerfmail.de discard.email mailforspam.com 1secmail.com 1secmail.net 1secmail.org dcctb.com kzccv.com qiott.com wuuvo.com esiix.com xojxe.com yoggm.com vjuum.com laafd.com txcct.com ezztt.com icznn.com ywzmb.com rteet.com dpptd.com ruu.kr chacuo.net 027168.com gufum.com vintomaper.com ".trim().split(/\s+/));
const FREE_MAIL = new Set("gmail.com googlemail.com yahoo.com yahoo.fr ymail.com outlook.com hotmail.com hotmail.fr live.com msn.com icloud.com me.com mac.com aol.com proton.me protonmail.com gmx.com gmx.de gmx.net web.de mail.com zoho.com yandex.com yandex.ru mail.ru qq.com 163.com 126.com orange.fr free.fr laposte.net sfr.fr wanadoo.fr libero.it tutanota.com fastmail.com hey.com".split(" "));
const ROLE = /^(admin|administrator|info|contact|support|help|sales|marketing|billing|accounts?|office|team|hello|hi|noreply|no-reply|donotreply|postmaster|abuse|webmaster|hostmaster|security|privacy|legal|hr|jobs|careers|press|media|newsletter|notifications?)$/i;
const COMMON = ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "aol.com", "proton.me", "protonmail.com", "live.com", "gmx.com"];

const emailVerify: Micro = {
  def: {
    path: "/api/email-verify",
    priceUsd: "0.002",
    description:
      "Use when an agent collects, cleans or sends to an email address and needs to know if it can receive mail. Checks syntax, MX records (null MX, no mail server), disposable/temporary providers, role accounts (info@, support@), free vs business domain, typos (gmial.com → gmail.com) and SPF/DMARC. Returns deliverable/risky/undeliverable. No mail is sent. Under 2 s.",
    tags: ["email", "email-verification", "validation", "disposable-email", "deliverability", "lead-generation", "crm", "signup-fraud"],
    inputExample: { email: "jane.doe@gmial.com" },
    inputSchema: schema({ email: { type: "string", description: "Email address to verify" } }, ["email"]),
    outputExample: { email: "jane.doe@gmial.com", verdict: "risky", syntaxValid: true, hasMx: false, disposable: false, freeProvider: false, role: false, suggestion: "jane.doe@gmail.com", reasons: ["Domain looks like a typo of gmail.com", "No mail server (MX) for the domain"] },
    outputSchema: { type: "object", properties: { verdict: { type: "string" }, hasMx: { type: "boolean" }, disposable: { type: "boolean" }, suggestion: { type: "string" } }, required: ["verdict"] },
    inputKey: "email",
  },
  run: async (_env, email) => {
    const reasons: string[] = [];
    const [local, domain] = [email.slice(0, email.lastIndexOf("@")), email.slice(email.lastIndexOf("@") + 1)];
    const syntaxValid = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/.test(local) && !/^\.|\.$|\.\./.test(local) && /^(?=.{4,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,24}$/i.test(domain);
    if (!syntaxValid) return { email, verdict: "undeliverable", syntaxValid: false, reasons: ["Invalid email syntax"] };
    const [mx, a, txt, dmarc] = await Promise.all([doh(domain, "MX"), doh(domain, "A"), doh(domain, "TXT"), doh(`_dmarc.${domain}`, "TXT")]);
    const nullMx = mx.length === 1 && /^\d+\s+\.$/.test(mx[0]);
    const hasMx = mx.length > 0 && !nullMx;
    const disposable = DISPOSABLE.has(domain) || [...DISPOSABLE].some((d) => domain.endsWith("." + d));
    const freeProvider = FREE_MAIL.has(domain);
    const role = ROLE.test(local.split("+")[0]);
    const near = COMMON.find((c) => c !== domain && lev(domain, c) <= 2 && !FREE_MAIL.has(domain));
    if (nullMx) reasons.push("Domain explicitly accepts no mail (null MX)");
    else if (!hasMx) reasons.push(a.length ? "No MX record (mail may fall back to the A record)" : "Domain has no mail server and no website");
    if (disposable) reasons.push("Disposable / temporary email provider");
    if (role) reasons.push("Role account (not a person)");
    if (near) reasons.push(`Domain looks like a typo of ${near}`);
    const spf = txt.some((t) => /^v=spf1/i.test(t));
    const hasDmarc = dmarc.some((t) => /^v=DMARC1/i.test(t));
    const verdict = nullMx || (!hasMx && !a.length) ? "undeliverable" : disposable || near || !hasMx ? "risky" : "deliverable";
    return {
      email, verdict, syntaxValid, hasMx, mx: mx.slice(0, 5), disposable, freeProvider, businessDomain: !freeProvider && !disposable && !near && hasMx, role,
      suggestion: near ? `${local}@${near}` : null, spf, dmarc: hasDmarc, reasons,
      note: "No SMTP probe: a valid domain does not prove the mailbox exists.",
    };
  },
};

// ---------- phone-validate ----------
const phoneValidate: Micro = {
  def: {
    path: "/api/phone-validate",
    priceUsd: "0.002",
    description:
      "Use when an agent needs to check, normalize or format a phone number before saving, calling or texting it. Parses any format for 240+ countries and returns valid/invalid, E.164, international and national formats, country, calling code and line type (mobile, fixed line, toll-free, VoIP...). Pass \"country\" (ISO code) for local numbers. Offline rules, under 100 ms.",
    tags: ["phone", "phone-validation", "e164", "normalize", "telephone", "crm", "lead-generation", "sms"],
    inputExample: { phone: "(415) 555-2671", country: "US" },
    inputSchema: schema({ phone: { type: "string", description: "Phone number in any format" }, country: { type: "string", description: "Optional ISO 3166 country code for national-format numbers (e.g. US, FR, IE)" } }, ["phone"]),
    outputExample: { input: "(415) 555-2671", valid: true, e164: "+14155552671", international: "+1 415 555 2671", national: "(415) 555-2671", country: "US", callingCode: "1", type: "FIXED_LINE_OR_MOBILE" },
    outputSchema: { type: "object", properties: { valid: { type: "boolean" }, e164: { type: "string" }, country: { type: "string" }, type: { type: "string" } }, required: ["valid"] },
    inputKey: "phone",
  },
  run: async (_env, phone, body) => {
    const country = typeof body.country === "string" && /^[A-Za-z]{2}$/.test(body.country) ? (body.country.toUpperCase() as CountryCode) : undefined;
    const p = parsePhoneNumberFromString(phone, country ? { defaultCountry: country } : undefined);
    if (!p) return { input: phone, valid: false, possible: false, reason: country ? "Could not parse this number" : "Could not parse: use international format (+...) or pass \"country\"" };
    return {
      input: phone,
      valid: p.isValid(),
      possible: p.isPossible(),
      e164: p.number,
      international: p.formatInternational(),
      national: p.formatNational(),
      country: p.country ?? null,
      callingCode: p.countryCallingCode,
      type: p.getType() ?? null,
      uri: p.getURI(),
    };
  },
};

// ---------- wallet-risk ----------
const CHAIN_IDS: Record<string, string> = { ethereum: "1", eth: "1", base: "8453", bsc: "56", bnb: "56", arbitrum: "42161", polygon: "137", optimism: "10", avalanche: "43114" };
const RISK_FLAGS: Record<string, [string, number]> = {
  sanctioned: ["Sanctioned address (OFAC or similar)", 100],
  cybercrime: ["Linked to cybercrime", 60],
  money_laundering: ["Linked to money laundering", 60],
  financial_crime: ["Linked to financial crime", 50],
  darkweb_transactions: ["Darkweb transactions", 50],
  phishing_activities: ["Phishing activity", 60],
  stealing_attack: ["Stealing attacks", 60],
  blackmail_activities: ["Blackmail activity", 50],
  fake_kyc: ["Fake KYC", 30],
  mixer: ["Mixer usage", 30],
  honeypot_related_address: ["Related to honeypot tokens", 40],
  fake_token: ["Created fake tokens", 40],
  malicious_mining_activities: ["Malicious mining", 30],
  blacklist_doubt: ["Suspected blacklisted", 25],
  fake_standard_interface: ["Fake token interface", 30],
  reinit: ["Contract can be re-initialized", 20],
};

const walletRisk: Micro = {
  def: {
    path: "/api/wallet-risk",
    priceUsd: "0.005",
    description:
      "Use when an agent is about to send funds to, receive from, or trade with a crypto address and needs to know if it is risky. Screens any EVM address (Ethereum, Base, BSC, Arbitrum, Polygon, Optimism, Avalanche) for sanctions, phishing, scams, money laundering, mixers, honeypot or fake-token creation. Returns low/medium/high/critical with the flags found. 1-3 s.",
    tags: ["crypto", "wallet", "address-screening", "aml", "sanctions", "phishing", "compliance", "risk", "defi"],
    inputExample: { address: "0x098b716b8aaf21512996dc57eb0615e2383e2f96", chain: "ethereum" },
    inputSchema: schema({ address: { type: "string", description: "EVM address (0x...)" }, chain: { type: "string", description: "Optional: ethereum (default), base, bsc, arbitrum, polygon, optimism, avalanche" } }, ["address"]),
    outputExample: { address: "0x098b...2f96", chain: "ethereum", risk: "critical", score: 0, flags: ["Sanctioned address (OFAC or similar)", "Linked to cybercrime"], isContract: false, sources: ["GoPlus Security"] },
    outputSchema: { type: "object", properties: { risk: { type: "string" }, score: { type: "number" }, flags: { type: "array" } }, required: ["risk", "flags"] },
    inputKey: "wallet",
  },
  run: async (_env, address, body) => {
    const chainName = typeof body.chain === "string" && CHAIN_IDS[body.chain.toLowerCase()] ? body.chain.toLowerCase() : "ethereum";
    let d: any = null;
    try {
      const r = await fetch(`https://api.gopluslabs.io/api/v1/address_security/${address}?chain_id=${CHAIN_IDS[chainName]}`, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; ReverBot/1.0)" }, signal: AbortSignal.timeout(8000) });
      d = r.ok ? await r.json() : null;
    } catch { /* handled below */ }
    const res = d?.result;
    if (!res) throw new UpstreamError("Address screening data unavailable right now");
    const flags: string[] = [];
    let score = 100;
    for (const [k, [label, pts]] of Object.entries(RISK_FLAGS)) if (res[k] === "1") { flags.push(label); score -= pts; }
    const maliciousContracts = Number(res.number_of_malicious_contracts_created ?? 0);
    if (maliciousContracts > 0) { flags.push(`Created ${maliciousContracts} malicious contract(s)`); score -= 40; }
    score = Math.max(0, score);
    const risk = res.sanctioned === "1" ? "critical" : score < 40 ? "high" : score < 80 ? "medium" : "low";
    return {
      address, chain: chainName, risk, score, flags,
      isContract: res.contract_address === "1",
      dataSource: res.data_source || null,
      sources: ["GoPlus Security"],
      disclaimer: "Screening against public threat intelligence; absence of flags is not a guarantee.",
    };
  },
};

export const EXTRA: Micro[] = [urlSafety, emailVerify, phoneValidate, walletRisk];
