// Pay-per-call with x402 (USDC on Base). npm i @x402/fetch @x402/evm viem
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client();
registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.PRIVATE_KEY) });
const pay = wrapFetchWithPayment(fetch, client);

// $0.01 — honeypot, taxes, owner powers, liquidity, holders
const r = await pay("https://www.aypiai.online/api/token-check", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: "0x4200000000000000000000000000000000000006", chain: "base" }),
});
console.log(await r.json());
