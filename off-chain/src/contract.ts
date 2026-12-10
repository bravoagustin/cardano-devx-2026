import {
  applyParamsToScript,
  BuiltinByteString,
  BuiltTx,
  ConStr,
  deserializeAddress,
  deserializeDatum,
  guard,
  IFetcher,
  Integer,
  ISubmitter,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  NetworkInput,
  output,
  outputReference,
  pubKeyAddress,
  resolveScriptHash,
  serializeAddressObj,
  spend,
  stringToHex,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

export const LANGUAGE_VERSION = "V3" as const;
export const DEFAULT_FEE_BPS = 50;
export const DEFAULT_STREAM_NAME = "PAYSTREAM";
export const DEFAULT_MIN_ADA = 2_000_000n;

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type PayStreamValidators = {
  streamToken: string;
  paystream: string;
};

export type SeedUtxo = {
  txHash: string;
  outputIndex: number;
};

export type PayStreamScripts = {
  streamTokenScript: string;
  policyId: string;
  unit: string;
  paystreamScript: string;
  paystreamAddress: string;
};

export type ParsedPayStreamDatum = {
  streamPolicy: string;
  streamNameHex: string;
  clientPkh: string;
  providerPkh: string;
  totalAmount: bigint;
  claimedAmount: bigint;
  startTime: number;
  endTime: number;
  deadline: number;
  approvedAmount: bigint;
};

export type CreateStreamParams = {
  providerAddress: string;
  totalLovelace: bigint;
  startTime: number;
  endTime: number;
  deadline: number;
  streamName?: string;
  minAdaLovelace?: bigint;
};

export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

export function getPayStreamValidators(blueprint: Blueprint): PayStreamValidators {
  return {
    streamToken: findValidator(blueprint, "stream_token.mint"),
    paystream: findValidator(blueprint, "paystream.spend"),
  };
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export function getBundledValidators(): PayStreamValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getPayStreamValidators(bundledBlueprint);
}

export type PayStreamProvider = IFetcher & ISubmitter;

export type PayStreamContractInput = {
  provider: PayStreamProvider;
  network: NetworkInput;
  wallet: TxWallet;
  treasuryAddress: string;
  feeBps?: number;
};

function extractCredentialPkh(data: unknown): string {
  const constr = data as ConStr;
  return (constr.fields[0] as BuiltinByteString).bytes;
}

export function parsePayStreamDatum(plutusData: string): ParsedPayStreamDatum {
  const datum = deserializeDatum<ConStr>(plutusData);
  const f = datum.fields;
  return {
    streamPolicy: (f[0] as BuiltinByteString).bytes,
    streamNameHex: (f[1] as BuiltinByteString).bytes,
    clientPkh: extractCredentialPkh(f[2]),
    providerPkh: extractCredentialPkh(f[3]),
    totalAmount: BigInt((f[4] as Integer).int),
    claimedAmount: BigInt((f[5] as Integer).int),
    startTime: Number((f[6] as Integer).int),
    endTime: Number((f[7] as Integer).int),
    deadline: Number((f[8] as Integer).int),
    approvedAmount: BigInt((f[9] as Integer).int),
  };
}

function buildDatumData(d: ParsedPayStreamDatum) {
  return mConStr0([
    d.streamPolicy,
    d.streamNameHex,
    mConStr0([d.clientPkh]),
    mConStr0([d.providerPkh]),
    d.totalAmount,
    d.claimedAmount,
    d.startTime,
    d.endTime,
    d.deadline,
    d.approvedAmount,
  ]);
}

function lovelaceOfUtxo(utxo: UTxO): bigint {
  const entry = utxo.output.amount.find((a) => a.unit === "lovelace");
  return BigInt(entry?.quantity ?? "0");
}

export class PayStreamContract {
  private readonly provider: PayStreamProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly streamTokenCompiledCode: string;
  private readonly paystreamCompiledCode: string;
  private readonly treasuryPkh: string;
  private readonly treasuryEnterpriseAddress: string;
  private readonly feeBps: number;

  constructor(input: PayStreamContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.builder = new TxBuilder({
      network: input.network,
      provider: input.provider,
    });
    const validators = getBundledValidators();
    this.streamTokenCompiledCode = validators.streamToken;
    this.paystreamCompiledCode = validators.paystream;

    this.feeBps = input.feeBps ?? DEFAULT_FEE_BPS;
    if (!Number.isInteger(this.feeBps) || this.feeBps < 0 || this.feeBps > 1000) {
      throw new Error(`Invalid feeBps ${this.feeBps}: expected integer in [0, 1000]`);
    }

    const { pubKeyHash } = deserializeAddress(input.treasuryAddress);
    if (!pubKeyHash) {
      throw new Error("treasuryAddress must contain a payment verification key hash");
    }
    this.treasuryPkh = pubKeyHash;

    const networkId = input.network === "mainnet" ? 1 : 0;
    this.treasuryEnterpriseAddress = serializeAddressObj(
      pubKeyAddress(this.treasuryPkh),
      networkId,
    );
  }

  private streamTokenCbor(seedTxHash: string, seedOutputIndex: number): string {
    return applyParamsToScript(
      this.streamTokenCompiledCode,
      [outputReference(seedTxHash, seedOutputIndex)],
      "JSON",
    );
  }

  private paystreamCbor(): string {
    return applyParamsToScript(this.paystreamCompiledCode, [
      this.treasuryPkh,
      this.feeBps,
    ]);
  }

  getScripts(seedUtxo: SeedUtxo, streamName = DEFAULT_STREAM_NAME): PayStreamScripts {
    const streamTokenScript = this.streamTokenCbor(
      seedUtxo.txHash,
      seedUtxo.outputIndex,
    );
    const policyId = resolveScriptHash(streamTokenScript, LANGUAGE_VERSION);
    const paystreamScript = this.paystreamCbor();
    const paystreamAddress = this.builder.scriptAddress({
      code: paystreamScript,
      version: LANGUAGE_VERSION,
    });
    const streamNameHex = stringToHex(streamName);

    return {
      streamTokenScript,
      policyId,
      unit: policyId + streamNameHex,
      paystreamScript,
      paystreamAddress,
    };
  }

  getPayStreamAddress(): string {
    return this.builder.scriptAddress({
      code: this.paystreamCbor(),
      version: LANGUAGE_VERSION,
    });
  }

  createStream = async (
    params: CreateStreamParams,
  ): Promise<{ built: BuiltTx; seedUtxo: SeedUtxo; policyId: string; unit: string }> => {
    if (params.totalLovelace <= 0n) {
      throw new Error("totalLovelace must be > 0");
    }
    if (!(params.startTime < params.endTime && params.endTime < params.deadline)) {
      throw new Error("Schedule must satisfy startTime < endTime < deadline");
    }

    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");

    const clientAddress = await this.wallet.getChangeAddress();
    const { pubKeyHash: clientPkh } = deserializeAddress(clientAddress);
    const { pubKeyHash: providerPkh } = deserializeAddress(params.providerAddress);
    if (!clientPkh || !providerPkh) {
      throw new Error("Client and provider addresses must contain payment key hashes");
    }

    const streamName = params.streamName ?? DEFAULT_STREAM_NAME;
    const streamNameHex = stringToHex(streamName);
    const minAda = params.minAdaLovelace ?? DEFAULT_MIN_ADA;

    const { streamTokenScript, policyId, unit, paystreamAddress } =
      this.getScripts(seed, streamName);

    const datum: ParsedPayStreamDatum = {
      streamPolicy: policyId,
      streamNameHex,
      clientPkh,
      providerPkh,
      totalAmount: params.totalLovelace,
      claimedAmount: 0n,
      startTime: params.startTime,
      endTime: params.endTime,
      deadline: params.deadline,
      approvedAmount: 0n,
    };

    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: { code: streamTokenScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) },
          assets: { [streamNameHex]: 1n },
        }),
        output({
          address: paystreamAddress,
          value: { lovelace: params.totalLovelace + minAda, [unit]: 1n },
          datum: { type: "inline", data: buildDatumData(datum) },
          label: "paystream",
        }),
      ],
      { payer: this.wallet },
    );

    return {
      built,
      seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      policyId,
      unit,
    };
  };

  approveMilestone = async (
    streamUtxo: UTxO,
    newApprovedAmount: bigint,
  ): Promise<BuiltTx> => {
    const datum = parsePayStreamDatum(streamUtxo.output.plutusData!);
    if (
      newApprovedAmount <= datum.approvedAmount ||
      newApprovedAmount > datum.totalAmount
    ) {
      throw new Error(
        `newApprovedAmount (${newApprovedAmount}) must be in (${datum.approvedAmount}, ${datum.totalAmount}]`,
      );
    }

    const paystreamScript = this.paystreamCbor();
    const paystreamAddress = this.getPayStreamAddress();
    const unit = datum.streamPolicy + datum.streamNameHex;
    const inputLovelace = lovelaceOfUtxo(streamUtxo);

    const updatedDatum: ParsedPayStreamDatum = {
      ...datum,
      approvedAmount: newApprovedAmount,
    };

    return this.builder.build(
      [
        spend.plutus({
          utxo: streamUtxo,
          script: { code: paystreamScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([newApprovedAmount]) },
          label: "paystream",
        }),
        guard.pubKey({ keyHash: datum.clientPkh }),
        output({
          address: paystreamAddress,
          value: { lovelace: inputLovelace, [unit]: 1n },
          datum: { type: "inline", data: buildDatumData(updatedDatum) },
          label: "paystream",
        }),
      ],
      { payer: this.wallet },
    );
  };

  claim = async (
    streamUtxo: UTxO,
    seedUtxo: SeedUtxo,
    amount: bigint,
    validFromMs?: number,
  ): Promise<BuiltTx> => {
    const datum = parsePayStreamDatum(streamUtxo.output.plutusData!);
    if (amount <= 0n || datum.claimedAmount + amount > datum.totalAmount) {
      throw new Error("Invalid claim amount");
    }

    const paystreamScript = this.paystreamCbor();
    const paystreamAddress = this.getPayStreamAddress();
    const { streamTokenScript, unit } = this.getScripts(seedUtxo);
    const inputLovelace = lovelaceOfUtxo(streamUtxo);

    const fee = (amount * BigInt(this.feeBps)) / 10_000n;
    const treasuryLovelace = fee > 0n && fee < 1_000_000n ? 1_000_000n : fee;
    const newClaimed = datum.claimedAmount + amount;
    const remaining = datum.totalAmount - newClaimed;
    const validFrom = validFromMs ?? Date.now() - 15_000;

    const feeParts =
      treasuryLovelace > 0n
        ? [
            output({
              address: this.treasuryEnterpriseAddress,
              value: { lovelace: treasuryLovelace },
              label: "treasuryFee",
            }),
          ]
        : [];

    const closingParts =
      remaining > 0n
        ? [
            output({
              address: paystreamAddress,
              value: { lovelace: inputLovelace - amount, [unit]: 1n },
              datum: {
                type: "inline",
                data: buildDatumData({ ...datum, claimedAmount: newClaimed }),
              },
              label: "paystream",
            }),
          ]
        : [
            mint.plutus({
              script: { code: streamTokenScript, version: LANGUAGE_VERSION },
              redeemer: { data: mConStr1([]) },
              assets: { [datum.streamNameHex]: -1n },
            }),
          ];

    return this.builder.build(
      [
        spend.plutus({
          utxo: streamUtxo,
          script: { code: paystreamScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([amount]) },
          label: "paystream",
        }),
        guard.pubKey({ keyHash: datum.providerPkh }),
        validity({ from: validFrom }),
        ...feeParts,
        ...closingParts,
      ],
      { payer: this.wallet },
    );
  };

  refund = async (
    streamUtxo: UTxO,
    seedUtxo: SeedUtxo,
    validFromMs?: number,
  ): Promise<BuiltTx> => {
    const datum = parsePayStreamDatum(streamUtxo.output.plutusData!);
    const paystreamScript = this.paystreamCbor();
    const { streamTokenScript } = this.getScripts(seedUtxo);
    const validFrom = validFromMs ?? datum.deadline + 1_000;

    return this.builder.build(
      [
        spend.plutus({
          utxo: streamUtxo,
          script: { code: paystreamScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr2([]) },
          label: "paystream",
        }),
        mint.plutus({
          script: { code: streamTokenScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: { [datum.streamNameHex]: -1n },
        }),
        guard.pubKey({ keyHash: datum.clientPkh }),
        validity({ from: validFrom }),
      ],
      { payer: this.wallet },
    );
  };

  getStreamUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find((u) => u.output.plutusData !== undefined);
  };
}
