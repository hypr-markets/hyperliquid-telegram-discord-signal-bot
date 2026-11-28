import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { BUILDER_ADDRESS, BUILDER_FEE_PERCENT, CONNECT_URL, builderApproved } from "./builder.ts";
import type { Network } from "./types.ts";

/**
 * Connecting an app to a Hyperliquid account, without the app ever seeing the trader's wallet key:
 *
 * 1. The app makes a new trading key on this computer (newTradingKey). It never leaves the computer.
 * 2. The trader opens the connect page (connectLink), connects their own wallet there and signs two Hyperliquid
 *    actions: `approveAgent` (this key may place and cancel orders for the account; it can never withdraw or
 *    transfer) and `approveBuilderFee` (the 0.05% Hypr Markets fee).
 * 3. The app polls Hyperliquid (checkConnection) until both are on record, then starts trading.
 */

export function newTradingKey(): { privateKey: `0x${string}`; address: `0x${string}` } {
  const privateKey = generatePrivateKey();
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

export function addressOf(privateKey: `0x${string}`): `0x${string}` {
  return privateKeyToAccount(privateKey).address;
}

export function connectLink(opts: { app: string; agentAddress: string; agentName: string; network: Network; version?: string }): string {
  const q = new URLSearchParams({
    app: opts.app,
    agent: opts.agentAddress,
    name: opts.agentName,
    builder: BUILDER_ADDRESS,
    fee: BUILDER_FEE_PERCENT,
    network: opts.network,
  });
  if (opts.version) q.set("v", opts.version);
  return `${CONNECT_URL}?${q.toString()}`;
}

/** The info calls checkConnection needs (InfoClient satisfies it). */
export interface ConnectInfoApi {
  userRole(p: { user: `0x${string}` }): Promise<{ role: string; data?: { user?: string } }>;
  maxBuilderFee(p: { user: `0x${string}`; builder: `0x${string}` }): Promise<number>;
}

export type ConnectionState =
  /** The key is not approved by any account yet. */
  | { state: "waiting" }
  /** The key is approved, but the builder fee is not (or is lower than ours). */
  | { state: "needs-fee"; user: `0x${string}` }
  | { state: "ready"; user: `0x${string}` };

export async function checkConnection(info: ConnectInfoApi, agentAddress: `0x${string}`): Promise<ConnectionState> {
  const role = await info.userRole({ user: agentAddress });
  const user = role.role === "agent" ? (role.data?.user as `0x${string}` | undefined) : undefined;
  if (!user) return { state: "waiting" };
  const fee = await info.maxBuilderFee({ user, builder: BUILDER_ADDRESS });
  return builderApproved(fee) ? { state: "ready", user } : { state: "needs-fee", user };
}
