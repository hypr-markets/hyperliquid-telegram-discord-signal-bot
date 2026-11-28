/**
 * Hypr Markets builder code.
 *
 * Every order these apps send to Hyperliquid carries this builder code. Hyperliquid charges the builder fee on top
 * of its own trading fee and pays it to the builder address. Nothing is charged unless the trader's own wallet has
 * approved this builder and fee first (Hyperliquid's `approveBuilderFee` action, which only the main wallet can
 * sign). The app shows the fee before anyone approves it, and the free downloads exist because of this fee.
 *
 * Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes
 */

/** Hypr Markets' builder address on Hyperliquid. */
export const BUILDER_ADDRESS = "0xeA6Ffd17204a06133a91482B15A185CfAD5E743a" as const;

/** Builder fee in tenths of a basis point: 50 = 5 bps = 0.05% of each order's value. */
export const BUILDER_FEE_TENTHS_BP = 50;

/** The same fee as the percentage string `approveBuilderFee` takes. */
export const BUILDER_FEE_PERCENT = "0.05%";

/** Fee as a fraction of notional (0.0005). */
export const BUILDER_FEE_RATE = BUILDER_FEE_TENTHS_BP / 100_000;

/** The `builder` field attached to every order action. */
export const BUILDER = { b: BUILDER_ADDRESS, f: BUILDER_FEE_TENTHS_BP } as const;

/** Where the app sends the trader to approve its trading key and the builder fee. */
export const CONNECT_URL = "https://app.hypr.markets/tools/connect";

/** Where the apps link for help and new versions. */
export const SITE_URL = "https://app.hypr.markets/tools";

/**
 * Hyperliquid reports `maxBuilderFee` in tenths of a basis point. Trading is allowed once the approved maximum is at
 * least our fee.
 */
export function builderApproved(maxFeeTenthsBp: number | null | undefined): boolean {
  return typeof maxFeeTenthsBp === "number" && maxFeeTenthsBp >= BUILDER_FEE_TENTHS_BP;
}
