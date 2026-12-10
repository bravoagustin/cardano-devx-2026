import { describe, expect, it } from "vitest";

import {
  DEFAULT_STREAM_NAME,
  getBundledValidators,
  hasBundledBlueprint,
  PayStreamContract,
} from "./contract.js";

const bundled = hasBundledBlueprint();

const SEED_UTXO = {
  txHash: "0000000000000000000000000000000000000000000000000000000000000000",
  outputIndex: 0,
};

// Enterprise testnet address (all-zero key hash).
const TREASURY_TEST_ADDR =
  "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

describe("PayStream off-chain", () => {
  it.runIf(bundled)("bundles stream_token and paystream validators from the blueprint", () => {
    const { streamToken, paystream } = getBundledValidators();
    expect(streamToken.length).toBeGreaterThan(0);
    expect(paystream.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)(
    "derives a one-shot policy id, unit, and paystream script address",
    () => {
      const contract = new PayStreamContract({
        provider: undefined as never,
        wallet: undefined as never,
        network: "preview",
        treasuryAddress: TREASURY_TEST_ADDR,
      });

      const scripts = contract.getScripts(SEED_UTXO, DEFAULT_STREAM_NAME);

      expect(scripts.policyId).toMatch(/^[0-9a-f]{56}$/);
      expect(scripts.paystreamAddress.startsWith("addr_test")).toBe(true);
      expect(scripts.unit).toBe(scripts.policyId + "50415953545245414d");
    },
  );

  it.runIf(bundled)("rejects out-of-range protocol feeBps", () => {
    expect(
      () =>
        new PayStreamContract({
          provider: undefined as never,
          wallet: undefined as never,
          network: "preview",
          treasuryAddress: TREASURY_TEST_ADDR,
          feeBps: 1500,
        }),
    ).toThrow(/Invalid feeBps/);
  });
});
