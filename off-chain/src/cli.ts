import { getBundledValidators, hasBundledBlueprint } from "./contract.js";
import { createPayStreamContractFromEnv, loadEnv, topupOnDevnet } from "./node.js";

function printStatus(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const { streamToken, paystream } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  stream_token (mint):  ${streamToken.length} hex chars`);
  console.log(`  paystream    (spend): ${paystream.length} hex chars`);
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log("Environment ready.");
    console.log("Run a transaction:");
    console.log(
      "  npx tsx src/cli.ts create <providerAddr> <lovelace> <durationSec> <deadlineSec>",
    );
    console.log("  npx tsx src/cli.ts approve <txHash> <newApprovedLovelace>");
    console.log("  npx tsx src/cli.ts claim <txHash> <seedTxHash> <seedIndex> <lovelace>");
    console.log("  npx tsx src/cli.ts refund <txHash> <seedTxHash> <seedIndex>");
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

function requireEnv() {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. See .env.example.`,
    );
  }
  return env.env;
}

async function create(
  providerAddress: string,
  lovelace: string,
  durationSec: string,
  deadlineSec: string,
): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createPayStreamContractFromEnv({ env });

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000");
  if (topped) console.log(`Funded ${address.slice(0, 20)}... from the devnet faucet.`);

  const now = Date.now();
  const startTime = now;
  const endTime = now + Number(durationSec) * 1000;
  const deadline = now + Number(deadlineSec) * 1000;

  const { built, seedUtxo, policyId } = await contract.createStream({
    providerAddress,
    totalLovelace: BigInt(lovelace),
    startTime,
    endTime,
    deadline,
  });
  await built.sign();
  await built.submit();

  console.log("PayStream created.");
  console.log(`  tx:        ${built.txHash}`);
  console.log(`  policyId:  ${policyId}`);
  console.log(`  seedUtxo:  ${seedUtxo.txHash}#${seedUtxo.outputIndex}`);
}

async function approve(txHash: string, newApprovedLovelace: string): Promise<void> {
  const env = requireEnv();
  const { contract } = await createPayStreamContractFromEnv({ env });

  const utxo = await contract.getStreamUtxo(txHash);
  if (!utxo) throw new Error(`No stream UTxO found in tx ${txHash}`);

  const built = await contract.approveMilestone(utxo, BigInt(newApprovedLovelace));
  await built.sign();
  await built.submit();
  console.log(`Milestone approved. tx: ${built.txHash}`);
}

async function claim(
  txHash: string,
  seedTxHash: string,
  seedIndex: string,
  lovelace: string,
): Promise<void> {
  const env = requireEnv();
  const { contract } = await createPayStreamContractFromEnv({ env });

  const utxo = await contract.getStreamUtxo(txHash);
  if (!utxo) throw new Error(`No stream UTxO found in tx ${txHash}`);

  const built = await contract.claim(
    utxo,
    { txHash: seedTxHash, outputIndex: Number(seedIndex) },
    BigInt(lovelace),
  );
  await built.sign();
  await built.submit();
  console.log(`Claim submitted. tx: ${built.txHash}`);
}

async function refund(
  txHash: string,
  seedTxHash: string,
  seedIndex: string,
): Promise<void> {
  const env = requireEnv();
  const { contract } = await createPayStreamContractFromEnv({ env });

  const utxo = await contract.getStreamUtxo(txHash);
  if (!utxo) throw new Error(`No stream UTxO found in tx ${txHash}`);

  const built = await contract.refund(utxo, {
    txHash: seedTxHash,
    outputIndex: Number(seedIndex),
  });
  await built.sign();
  await built.submit();
  console.log(`Refund submitted. tx: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      printStatus();
      break;
    case "create":
      if (args.length < 4) {
        throw new Error(
          "usage: create <providerAddr> <lovelace> <durationSec> <deadlineSec>",
        );
      }
      await create(args[0]!, args[1]!, args[2]!, args[3]!);
      break;
    case "approve":
      if (args.length < 2) {
        throw new Error("usage: approve <txHash> <newApprovedLovelace>");
      }
      await approve(args[0]!, args[1]!);
      break;
    case "claim":
      if (args.length < 4) {
        throw new Error("usage: claim <txHash> <seedTxHash> <seedIndex> <lovelace>");
      }
      await claim(args[0]!, args[1]!, args[2]!, args[3]!);
      break;
    case "refund":
      if (args.length < 3) {
        throw new Error("usage: refund <txHash> <seedTxHash> <seedIndex>");
      }
      await refund(args[0]!, args[1]!, args[2]!);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | create | approve | claim | refund`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
