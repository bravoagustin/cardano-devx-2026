import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  deserializeAddress,
  MeshWallet,
  pubKeyAddress,
  serializeAddressObj,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  hasBundledBlueprint,
  parsePayStreamDatum,
  PayStreamContract,
} from "./contract.js";
import { resolveNetwork } from "./node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("PayStream round-trip on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function confirmed(
  provider: YaciProvider,
  txHash: string,
  tries = 60,
  ms = 1000,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

async function createFundedWallet(
  provider: YaciProvider,
  adas: string[],
): Promise<{ wallet: MeshWallet; address: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of adas) {
    await provider.addressTopup(address, ada);
  }
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (utxos) => utxos.length >= adas.length,
  );
  return { wallet, address };
}

(canRun ? describe : describe.skip)("PayStream round-trip on a Yaci devnet", () => {
  it("runs milestone approval, partial claim with treasury fee, final claim with NFT burn, and refund", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    const { wallet: clientWallet } = await createFundedWallet(provider, ["10", "10000"]);
    const { wallet: providerWallet, address: providerAddr } = await createFundedWallet(
      provider,
      ["10", "50"],
    );
    const { address: treasuryAddr } = await createFundedWallet(provider, ["5"]);

    const { pubKeyHash: treasuryPkh } = deserializeAddress(treasuryAddr);
    const treasuryEnterpriseAddr = serializeAddressObj(pubKeyAddress(treasuryPkh!), 0);

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );

    const clientContract = new PayStreamContract({
      provider,
      network,
      wallet: clientWallet,
      treasuryAddress: treasuryAddr,
    });
    const providerContract = new PayStreamContract({
      provider,
      network,
      wallet: providerWallet,
      treasuryAddress: treasuryAddr,
    });

    const latestBlock = await provider.get("blocks/latest");
    const chainNowMs = Number(latestBlock.time) * 1000;

    // 1. Create stream (500 ADA) with future startTime to test milestone-driven claims
    const { built: createBuilt, seedUtxo, unit } = await clientContract.createStream({
      providerAddress: providerAddr,
      totalLovelace: 500_000_000n,
      startTime: chainNowMs + 60_000,
      endTime: chainNowMs + 120_000,
      deadline: chainNowMs + 300_000,
    });
    await createBuilt.sign();
    await createBuilt.submit();
    await confirmed(provider, createBuilt.txHash);

    const utxo0 = await clientContract.getStreamUtxo(createBuilt.txHash);
    expect(utxo0).toBeDefined();
    expect(utxo0!.output.amount.some((a) => a.unit === unit && a.quantity === "1")).toBe(
      true,
    );

    // 2. Client approves 200 ADA milestone
    const approve1 = await clientContract.approveMilestone(utxo0!, 200_000_000n);
    await approve1.sign();
    await approve1.submit();
    await confirmed(provider, approve1.txHash);

    const utxo1 = await clientContract.getStreamUtxo(approve1.txHash);
    expect(utxo1).toBeDefined();
    expect(parsePayStreamDatum(utxo1!.output.plutusData!).approvedAmount).toBe(
      200_000_000n,
    );

    // 3. Provider claims 200 ADA -> 0.5% fee (1_000_000 lovelace) goes to treasury
    const claim1 = await providerContract.claim(
      utxo1!,
      seedUtxo,
      200_000_000n,
      chainNowMs - 5_000,
    );
    await claim1.sign();
    await claim1.submit();
    await confirmed(provider, claim1.txHash);

    const treasuryUtxos = await provider.fetchAddressUTxOs(treasuryEnterpriseAddr);
    const treasuryTotal = treasuryUtxos.reduce(
      (sum, u) =>
        sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
      0n,
    );
    expect(treasuryTotal).toBeGreaterThanOrEqual(1_000_000n);

    const utxo2 = await clientContract.getStreamUtxo(claim1.txHash);
    expect(utxo2).toBeDefined();
    expect(parsePayStreamDatum(utxo2!.output.plutusData!).claimedAmount).toBe(
      200_000_000n,
    );

    // 4. Client approves remaining 300 ADA (total 500 ADA), provider performs final claim & burns NFT
    const approve2 = await clientContract.approveMilestone(utxo2!, 500_000_000n);
    await approve2.sign();
    await approve2.submit();
    await confirmed(provider, approve2.txHash);

    const utxo3 = await clientContract.getStreamUtxo(approve2.txHash);
    expect(utxo3).toBeDefined();

    const claim2 = await providerContract.claim(
      utxo3!,
      seedUtxo,
      300_000_000n,
      chainNowMs - 5_000,
    );
    await claim2.sign();
    await claim2.submit();
    await confirmed(provider, claim2.txHash);

    // No continuing script UTxO should remain after final claim
    const closedUtxo = await clientContract.getStreamUtxo(claim2.txHash);
    expect(closedUtxo).toBeUndefined();

    // 5. Refund flow after deadline
    const { built: refundStreamBuilt, seedUtxo: refundSeed } =
      await clientContract.createStream({
        providerAddress: providerAddr,
        totalLovelace: 20_000_000n,
        startTime: chainNowMs - 120_000,
        endTime: chainNowMs - 60_000,
        deadline: chainNowMs - 10_000,
      });
    await refundStreamBuilt.sign();
    await refundStreamBuilt.submit();
    await confirmed(provider, refundStreamBuilt.txHash);

    const refundUtxo = await clientContract.getStreamUtxo(refundStreamBuilt.txHash);
    expect(refundUtxo).toBeDefined();

    const refundTx = await clientContract.refund(
      refundUtxo!,
      refundSeed,
      chainNowMs - 5_000,
    );
    await refundTx.sign();
    await refundTx.submit();
    await confirmed(provider, refundTx.txHash);
    expect(refundTx.txHash).toMatch(/^[0-9a-f]{64}$/);
  }, 180_000);
});
