import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, KoiosProvider, MeshWallet } from "@meshsdk/core";

import { hasBundledBlueprint, PayStreamContract } from "./contract.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

async function main(): Promise<void> {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Run `just build-on-chain` first.",
    );
  }

  const blockfrostKey = (process.env.BLOCKFROST_API_KEY ?? "").trim();
  const koiosToken = (process.env.KOIOS_API_KEY ?? "").trim();
  const requestedProvider = (process.env.PROVIDER ?? "koios").toLowerCase();

  const useBlockfrost =
    requestedProvider === "blockfrost" ||
    (requestedProvider !== "koios" && !!blockfrostKey);

  if (useBlockfrost && !blockfrostKey) {
    throw new Error("PROVIDER=blockfrost requires BLOCKFROST_API_KEY");
  }

  const provider = useBlockfrost
    ? new BlockfrostProvider(blockfrostKey)
    : koiosToken
      ? new KoiosProvider("preprod", koiosToken)
      : new KoiosProvider("preprod");

  let mnemonicRaw = (process.env.MNEMONIC ?? "").trim();
  let generated = false;
  if (!mnemonicRaw) {
    const brewed = MeshWallet.brew();
    mnemonicRaw = Array.isArray(brewed) ? brewed.join(" ") : String(brewed);
    generated = true;
  }
  const words = mnemonicRaw.split(/\s+/);

  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();

  const address = await wallet.getChangeAddress();
  const treasuryAddress = (process.env.TREASURY_ADDRESS ?? "").trim() || address;

  const contract = new PayStreamContract({
    provider,
    network: "preprod",
    wallet,
    treasuryAddress,
  });

  const paystreamAddress = contract.getPayStreamAddress();

  console.log("=== PayStream Preprod Deployment ===");
  console.log(`Provider:                ${blockfrostKey ? "Blockfrost (preprod)" : "Koios (preprod)"}`);
  console.log(`Deployer Wallet Address: ${address}`);
  console.log(`Treasury Address:        ${treasuryAddress}`);
  console.log(`PayStream Script Addr:   ${paystreamAddress}`);

  if (generated) {
    console.log("");
    console.log("Generated new preprod mnemonic (save this in off-chain/.env.local):");
    console.log(`MNEMONIC="${mnemonicRaw}"`);
  }

  const utxos = await provider.fetchAddressUTxOs(address);
  const totalLovelace = utxos.reduce(
    (sum, u) =>
      sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0n,
  );
  console.log(`Wallet Balance:          ${Number(totalLovelace) / 1_000_000} tADA`);

  if (totalLovelace < 12_000_000n) {
    console.log("");
    console.log("Insufficient tADA (need >= 12 tADA to deploy an initial verification stream).");
    console.log("Fund the deployer address via the Cardano Preprod Faucet:");
    console.log("  https://docs.cardano.org/cardano-testnets/tools/faucet/");
    return;
  }

  if (process.argv.includes("--dry-run")) {
    console.log("\nDry run complete (--dry-run).");
    return;
  }

  const now = Date.now();
  const providerAddress = (process.env.PROVIDER_ADDRESS ?? "").trim() || address;
  const { built, seedUtxo, policyId, unit } = await contract.createStream({
    providerAddress,
    totalLovelace: 5_000_000n,
    startTime: now - 30_000,
    endTime: now + 600_000,
    deadline: now + 1_800_000,
  });

  await built.sign();
  await built.submit();

  console.log("");
  console.log("Initial verification stream deployed to preprod!");
  console.log(`  Tx Hash:          ${built.txHash}`);
  console.log(`  Thread Policy ID: ${policyId}`);
  console.log(`  Thread Asset:     ${unit}`);
  console.log(`  Seed UTxO:        ${seedUtxo.txHash}#${seedUtxo.outputIndex}`);
  console.log(`  Explorer:         https://preprod.cardanoscan.io/transaction/${built.txHash}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
