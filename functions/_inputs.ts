// Input validation per service: most tools take a URL, some take an address, email, phone or wallet. Not a route.
import { validateTargetUrl } from "./_shared";

export type InputKey = "url" | "address" | "email" | "phone" | "wallet";
export type Validate = (body: Record<string, unknown>) => { ok: string } | { error: string };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const VALIDATORS: Record<InputKey, Validate> = {
  url: (b) => { const u = validateTargetUrl(b.url); return u ? { ok: u } : { error: 'Valid public http(s) URL required in field "url"' }; },
  address: (b) => {
    const a = str(b.address) || str(b.contract);
    return /^0x[a-fA-F0-9]{40}$/.test(a) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) ? { ok: a } : { error: 'Token contract address required in field "address" (EVM 0x... or Solana mint)' };
  },
  wallet: (b) => {
    const a = str(b.address) || str(b.wallet);
    return /^0x[a-fA-F0-9]{40}$/.test(a) ? { ok: a } : { error: 'EVM wallet or contract address (0x...) required in field "address"' };
  },
  email: (b) => {
    const e = str(b.email).toLowerCase();
    return e.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(e) ? { ok: e } : { error: 'Email address required in field "email"' };
  },
  phone: (b) => {
    const p = str(b.phone);
    return p.replace(/\D/g, "").length >= 6 && p.length <= 40 ? { ok: p } : { error: 'Phone number required in field "phone" (international format like +14155552671, or pass "country")' };
  },
};

export const HINTS: Record<InputKey, string> = {
  url: '{"url": "https://..."}', address: '{"address": "0x..."}', wallet: '{"address": "0x..."}', email: '{"email": "name@example.com"}', phone: '{"phone": "+14155552671"}',
};

export const validatorFor = (def: { inputKey?: InputKey }) => VALIDATORS[def.inputKey ?? "url"];
