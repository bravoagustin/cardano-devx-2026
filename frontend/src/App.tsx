import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BlockfrostProvider,
  BrowserWallet,
  KoiosProvider,
  UTxO,
  Wallet,
} from "@meshsdk/core";
import {
  DEFAULT_FEE_BPS,
  hasBundledBlueprint,
  ParsedPayStreamDatum,
  parsePayStreamDatum,
  PayStreamContract,
  PayStreamProvider,
} from "cardano-devx-2026-off-chain";

type ProviderKind = "blockfrost" | "koios";

function toAda(lovelace: bigint): string {
  return (Number(lovelace) / 1_000_000).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
}

function vestedQuantity(
  total: bigint,
  startMs: number,
  endMs: number,
  nowMs: number,
): bigint {
  if (nowMs <= startMs) return 0n;
  if (nowMs >= endMs) return total;
  return (total * BigInt(nowMs - startMs)) / BigInt(endMs - startMs);
}

export function App() {
  const network = (import.meta.env.VITE_NETWORK || "preprod") as "preprod" | "preview" | "mainnet";
  const [providerKind, setProviderKind] = useState<ProviderKind>(
    (import.meta.env.VITE_PROVIDER as ProviderKind) || "koios",
  );
  const [blockfrostKey, setBlockfrostKey] = useState<string>(
    import.meta.env.VITE_BLOCKFROST_API_KEY || "",
  );
  const [koiosUrl, setKoiosUrl] = useState<string>(
    import.meta.env.VITE_KOIOS_URL || `${window.location.origin}/api/koios`,
  );
  const [koiosKey, setKoiosKey] = useState<string>(
    import.meta.env.VITE_KOIOS_API_KEY || "",
  );
  const [treasuryAddress, setTreasuryAddress] = useState<string>(
    import.meta.env.VITE_TREASURY_ADDRESS || "",
  );

  const [installedWallets, setInstalledWallets] = useState<Wallet[]>([]);
  const [selectedWalletId, setSelectedWalletId] = useState<string>("");
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [walletAddress, setWalletAddress] = useState<string>("");
  const [walletBalanceAda, setWalletBalanceAda] = useState<string>("—");

  // Create stream form
  const [providerAddr, setProviderAddr] = useState<string>("");
  const [amountAda, setAmountAda] = useState<string>("20");
  const [durationMin, setDurationMin] = useState<string>("10");
  const [deadlineMin, setDeadlineMin] = useState<string>("30");

  // Stream inspector & actions (pre-populated with initial preprod verification stream)
  const [streamTxHash, setStreamTxHash] = useState<string>(
    "bcf9fbc2fa39cb9c2e8e543edf072c8001485db0b696f4ffd188e8760308227d",
  );
  const [seedTxHash, setSeedTxHash] = useState<string>(
    "d1ba2be5b4922068ea6ae8cd285a00da2c2807fcbb377266796ac7fea25f4b47",
  );
  const [seedOutputIndex, setSeedOutputIndex] = useState<string>("0");
  const [streamUtxo, setStreamUtxo] = useState<UTxO | null>(null);
  const [streamDatum, setStreamDatum] = useState<ParsedPayStreamDatum | null>(null);

  const [approveAda, setApproveAda] = useState<string>("10");
  const [claimAda, setClaimAda] = useState<string>("10");

  const [busy, setBusy] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{
    kind: "info" | "success" | "error";
    text: string;
    txHash?: string;
  } | null>(null);

  useEffect(() => {
    setInstalledWallets(BrowserWallet.getInstalledWallets());
  }, []);

  const provider = useMemo<PayStreamProvider | null>(() => {
    if (providerKind === "blockfrost") {
      if (!blockfrostKey.trim()) return null;
      return new BlockfrostProvider(blockfrostKey.trim());
    }
    const token = koiosKey.trim() || undefined;
    if (koiosUrl.trim()) {
      return new (KoiosProvider as unknown as new (
        url: string,
        token?: string,
      ) => KoiosProvider)(koiosUrl.trim(), token);
    }
    const koiosNetwork = network === "mainnet" ? "api" : network;
    return token
      ? new KoiosProvider(koiosNetwork, token)
      : new KoiosProvider(koiosNetwork);
  }, [providerKind, blockfrostKey, koiosKey, koiosUrl, network]);

  const effectiveTreasury = treasuryAddress.trim() || walletAddress;

  const contract = useMemo(() => {
    if (!provider || !wallet || !effectiveTreasury || !hasBundledBlueprint()) {
      return null;
    }
    try {
      return new PayStreamContract({
        provider,
        network,
        wallet: wallet as never,
        treasuryAddress: effectiveTreasury,
      });
    } catch {
      return null;
    }
  }, [provider, wallet, effectiveTreasury, network]);

  const connectWallet = async (id: string) => {
    try {
      setBusy(true);
      setStatusMsg(null);
      const w = await BrowserWallet.enable(id);
      const addr = await w.getChangeAddress();
      const lovelace = await w.getLovelace();
      setWallet(w);
      setSelectedWalletId(id);
      setWalletAddress(addr);
      setWalletBalanceAda(toAda(BigInt(lovelace)));
      if (!providerAddr) setProviderAddr(addr);
      setStatusMsg({ kind: "success", text: `Connected wallet ${id}` });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const loadStream = useCallback(
    async (txHashOverride?: string) => {
      const targetTx = (txHashOverride ?? streamTxHash).trim();
      if (!provider || !targetTx) return;
      try {
        setBusy(true);
        setStatusMsg(null);
        const utxos = await provider.fetchUTxOs(targetTx);
        const found = utxos.find((u) => u.output.plutusData !== undefined);
        if (!found) {
          setStreamUtxo(null);
          setStreamDatum(null);
          setStatusMsg({
            kind: "error",
            text: `No active PayStream UTxO found in tx ${targetTx}`,
          });
          return;
        }
        setStreamUtxo(found);
        setStreamDatum(parsePayStreamDatum(found.output.plutusData!));
        setStatusMsg({ kind: "info", text: `Loaded stream UTxO ${found.input.txHash}#${found.input.outputIndex}` });
      } catch (err) {
        setStatusMsg({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusy(false);
      }
    },
    [provider, streamTxHash],
  );

  const handleCreateStream = async () => {
    if (!contract) return;
    try {
      setBusy(true);
      setStatusMsg(null);
      const totalLovelace = BigInt(Math.round(Number(amountAda) * 1_000_000));
      const now = Date.now();
      const startTime = now;
      const endTime = now + Number(durationMin) * 60_000;
      const deadline = now + Number(deadlineMin) * 60_000;

      const { built, seedUtxo, policyId } = await contract.createStream({
        providerAddress: providerAddr.trim(),
        totalLovelace,
        startTime,
        endTime,
        deadline,
      });
      await built.sign();
      await built.submit();

      setStreamTxHash(built.txHash);
      setSeedTxHash(seedUtxo.txHash);
      setSeedOutputIndex(String(seedUtxo.outputIndex));
      setStatusMsg({
        kind: "success",
        text: `Stream created! Thread Policy ID: ${policyId}`,
        txHash: built.txHash,
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleApproveMilestone = async () => {
    if (!contract || !streamUtxo) return;
    try {
      setBusy(true);
      setStatusMsg(null);
      const newApproved = BigInt(Math.round(Number(approveAda) * 1_000_000));
      const built = await contract.approveMilestone(streamUtxo, newApproved);
      await built.sign();
      await built.submit();
      setStreamTxHash(built.txHash);
      setStatusMsg({
        kind: "success",
        text: `Milestone approved up to ${approveAda} ADA.`,
        txHash: built.txHash,
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async () => {
    if (!contract || !streamUtxo) return;
    try {
      setBusy(true);
      setStatusMsg(null);
      const claimLovelace = BigInt(Math.round(Number(claimAda) * 1_000_000));
      const built = await contract.claim(
        streamUtxo,
        { txHash: seedTxHash.trim(), outputIndex: Number(seedOutputIndex) },
        claimLovelace,
      );
      await built.sign();
      await built.submit();
      setStreamTxHash(built.txHash);
      setStatusMsg({
        kind: "success",
        text: `Claimed ${claimAda} ADA (0.5% protocol fee routed to treasury).`,
        txHash: built.txHash,
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRefund = async () => {
    if (!contract || !streamUtxo) return;
    try {
      setBusy(true);
      setStatusMsg(null);
      const built = await contract.refund(streamUtxo, {
        txHash: seedTxHash.trim(),
        outputIndex: Number(seedOutputIndex),
      });
      await built.sign();
      await built.submit();
      setStreamTxHash(built.txHash);
      setStatusMsg({
        kind: "success",
        text: "Stream refunded and Thread NFT burned.",
        txHash: built.txHash,
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const nowMs = Date.now();
  const vested = streamDatum
    ? vestedQuantity(
        streamDatum.totalAmount,
        streamDatum.startTime,
        streamDatum.endTime,
        nowMs,
      )
    : 0n;
  const unlocked = streamDatum
    ? streamDatum.approvedAmount > vested
      ? streamDatum.approvedAmount
      : vested
    : 0n;
  const claimable = streamDatum ? unlocked - streamDatum.claimedAmount : 0n;
  const claimLovelacePreview = BigInt(Math.max(0, Math.round(Number(claimAda || "0") * 1_000_000)));
  const feePreview = (claimLovelacePreview * BigInt(DEFAULT_FEE_BPS)) / 10_000n;

  const unlockedPct =
    streamDatum && streamDatum.totalAmount > 0n
      ? Math.min(100, Number((unlocked * 100n) / streamDatum.totalAmount))
      : 0;
  const claimedPct =
    streamDatum && streamDatum.totalAmount > 0n
      ? Math.min(100, Number((streamDatum.claimedAmount * 100n) / streamDatum.totalAmount))
      : 0;

  return (
    <div className="container">
      <header>
        <div>
          <h1>PayStream / MilestoneEscrow</h1>
          <p className="subtitle">
            B2B Milestone Escrow &amp; Linear Vesting on Cardano ({network})
          </p>
        </div>
        <div className="wallet-bar">
          <span className={`badge ${hasBundledBlueprint() ? "ok" : ""}`}>
            Blueprint: {hasBundledBlueprint() ? "Loaded" : "Missing"}
          </span>
          {wallet ? (
            <span className="badge ok">
              {selectedWalletId}: {walletAddress.slice(0, 14)}... ({walletBalanceAda} ADA)
            </span>
          ) : installedWallets.length > 0 ? (
            installedWallets.map((w) => (
              <button
                key={w.id}
                disabled={busy}
                onClick={() => connectWallet(w.id)}
              >
                Connect {w.name}
              </button>
            ))
          ) : (
            <span className="badge">No CIP-30 wallet detected (Lace / Eternl / Nami)</span>
          )}
        </div>
      </header>

      <div className="grid">
        {/* Provider Config */}
        <section className="card full-width">
          <h2>1. Chain Provider ({network})</h2>
          <div className="row">
            <div>
              <label>Provider</label>
              <select
                value={providerKind}
                onChange={(e) => setProviderKind(e.target.value as ProviderKind)}
              >
                <option value="blockfrost">Blockfrost ({network})</option>
                <option value="koios">Koios ({network})</option>
              </select>
            </div>
            <div>
              <label>Protocol Treasury Address (optional, defaults to wallet)</label>
              <input
                value={treasuryAddress}
                onChange={(e) => setTreasuryAddress(e.target.value)}
                placeholder="addr_test1..."
              />
            </div>
          </div>

          {providerKind === "blockfrost" ? (
            <div>
              <label>Blockfrost API Key (from .env or paste here)</label>
              <input
                type="password"
                value={blockfrostKey}
                onChange={(e) => setBlockfrostKey(e.target.value)}
                placeholder="preprod..."
              />
            </div>
          ) : (
            <div className="row">
              <div>
                <label>Koios Base URL</label>
                <input
                  value={koiosUrl}
                  onChange={(e) => setKoiosUrl(e.target.value)}
                />
              </div>
              <div>
                <label>Koios API Token (optional)</label>
                <input
                  type="password"
                  value={koiosKey}
                  onChange={(e) => setKoiosKey(e.target.value)}
                  placeholder="Optional JWT token"
                />
              </div>
            </div>
          )}
        </section>

        {/* Create Stream */}
        <section className="card">
          <h2>2. Create PayStream (Client)</h2>
          <label>Provider Address</label>
          <input
            value={providerAddr}
            onChange={(e) => setProviderAddr(e.target.value)}
            placeholder="addr_test1..."
          />
          <label>Total Escrow Amount (ADA)</label>
          <input
            type="number"
            min="2"
            step="1"
            value={amountAda}
            onChange={(e) => setAmountAda(e.target.value)}
          />
          <div className="row">
            <div>
              <label>Vesting Duration (min)</label>
              <input
                type="number"
                min="1"
                value={durationMin}
                onChange={(e) => setDurationMin(e.target.value)}
              />
            </div>
            <div>
              <label>Refund Deadline (min)</label>
              <input
                type="number"
                min="2"
                value={deadlineMin}
                onChange={(e) => setDeadlineMin(e.target.value)}
              />
            </div>
          </div>
          <button
            disabled={busy || !contract || !providerAddr.trim()}
            onClick={handleCreateStream}
          >
            Create Stream &amp; Mint Thread NFT
          </button>
        </section>

        {/* Load Stream */}
        <section className="card">
          <h2>3. Inspect &amp; Manage Stream</h2>
          <label>Stream Tx Hash</label>
          <input
            value={streamTxHash}
            onChange={(e) => setStreamTxHash(e.target.value)}
            placeholder="64-char hex tx hash..."
          />
          <div className="row">
            <div>
              <label>Seed UTxO Tx Hash (for final burn/refund)</label>
              <input
                value={seedTxHash}
                onChange={(e) => setSeedTxHash(e.target.value)}
                placeholder="64-char hex seed tx..."
              />
            </div>
            <div>
              <label>Seed Output Index</label>
              <input
                type="number"
                min="0"
                value={seedOutputIndex}
                onChange={(e) => setSeedOutputIndex(e.target.value)}
              />
            </div>
          </div>
          <button
            className="secondary"
            disabled={busy || !provider || !streamTxHash.trim()}
            onClick={() => loadStream()}
          >
            Fetch Stream On-Chain
          </button>
        </section>

        {/* Active Stream Details */}
        {streamDatum && (
          <section className="card full-width">
            <h2>Active Stream State</h2>
            <div className="progress-track">
              <div className="progress-unlocked" style={{ width: `${unlockedPct}%` }} />
              <div className="progress-claimed" style={{ width: `${claimedPct}%` }} />
            </div>
            <div className="stats">
              <div className="stat">
                <div className="stat-label">Total Locked</div>
                <div className="stat-value">{toAda(streamDatum.totalAmount)} ADA</div>
              </div>
              <div className="stat">
                <div className="stat-label">Vested (Time)</div>
                <div className="stat-value">{toAda(vested)} ADA</div>
              </div>
              <div className="stat">
                <div className="stat-label">Approved Milestone</div>
                <div className="stat-value">{toAda(streamDatum.approvedAmount)} ADA</div>
              </div>
              <div className="stat">
                <div className="stat-label">Claimed</div>
                <div className="stat-value">{toAda(streamDatum.claimedAmount)} ADA</div>
              </div>
              <div className="stat">
                <div className="stat-label">Claimable Now</div>
                <div className="stat-value">{toAda(claimable)} ADA</div>
              </div>
            </div>

            <div className="grid">
              <div>
                <label>Approve Milestone up to (ADA) — Client</label>
                <input
                  type="number"
                  min="1"
                  value={approveAda}
                  onChange={(e) => setApproveAda(e.target.value)}
                />
                <button
                  disabled={busy || !contract}
                  onClick={handleApproveMilestone}
                >
                  ApproveMilestone
                </button>
              </div>

              <div>
                <label>
                  Claim Amount (ADA) — Provider (0.5% fee: {toAda(feePreview)} ADA)
                </label>
                <input
                  type="number"
                  min="1"
                  value={claimAda}
                  onChange={(e) => setClaimAda(e.target.value)}
                />
                <button
                  disabled={busy || !contract}
                  onClick={handleClaim}
                >
                  Claim Funds
                </button>
              </div>
            </div>

            <div style={{ marginTop: 16 }}>
              <button
                className="danger"
                disabled={busy || !contract}
                onClick={handleRefund}
              >
                Refund After Deadline (Client)
              </button>
            </div>
          </section>
        )}
      </div>

      {statusMsg && (
        <div className={`status-box ${statusMsg.kind}`}>
          <div>{statusMsg.text}</div>
          {statusMsg.txHash && (
            <div className="mono" style={{ marginTop: 6 }}>
              Tx: {statusMsg.txHash} —{" "}
              <a
                href={`https://${network === "mainnet" ? "" : `${network}.`}cardanoscan.io/transaction/${statusMsg.txHash}`}
                target="_blank"
                rel="noreferrer"
              >
                View on Cardanoscan
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
