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

const PREPROD_DEFAULT_STREAM_TX =
  "bcf9fbc2fa39cb9c2e8e543edf072c8001485db0b696f4ffd188e8760308227d";
const PREPROD_DEFAULT_SEED_TX =
  "d1ba2be5b4922068ea6ae8cd285a00da2c2807fcbb377266796ac7fea25f4b47";
const PREPROD_DEFAULT_SEED_INDEX = "0";

function toAda(lovelace: bigint): string {
  return (Number(lovelace) / 1_000_000).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
}

function toAdaInput(lovelace: bigint): string {
  const positive = lovelace > 0n ? lovelace : 0n;
  return (Number(positive) / 1_000_000).toString();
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

function shortHash(hash: string, head = 10, tail = 8): string {
  if (hash.length <= head + tail + 3) return hash;
  return `${hash.slice(0, head)}...${hash.slice(-tail)}`;
}

export function App() {
  const network = (import.meta.env.VITE_NETWORK || "preprod") as
    | "preprod"
    | "preview"
    | "mainnet";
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
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  const [installedWallets, setInstalledWallets] = useState<Wallet[]>([]);
  const [walletMenuOpen, setWalletMenuOpen] = useState<boolean>(false);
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
    PREPROD_DEFAULT_STREAM_TX,
  );
  const [seedTxHash, setSeedTxHash] = useState<string>(PREPROD_DEFAULT_SEED_TX);
  const [seedOutputIndex, setSeedOutputIndex] = useState<string>(
    PREPROD_DEFAULT_SEED_INDEX,
  );
  const [loadedTxHash, setLoadedTxHash] = useState<string>("");
  const [streamUtxo, setStreamUtxo] = useState<UTxO | null>(null);
  const [streamDatum, setStreamDatum] = useState<ParsedPayStreamDatum | null>(
    null,
  );

  const [approveAda, setApproveAda] = useState<string>("10");
  const [claimAda, setClaimAda] = useState<string>("0");

  const [copiedKey, setCopiedKey] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{
    kind: "info" | "success" | "error";
    text: string;
    txHash?: string;
  } | null>(null);

  useEffect(() => {
    setInstalledWallets(BrowserWallet.getInstalledWallets());
  }, []);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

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
      setWalletMenuOpen(false);
      setStatusMsg(null);
      const w = await BrowserWallet.enable(id);
      const addr = await w.getChangeAddress();
      const lovelace = await w.getLovelace();
      setWallet(w);
      setSelectedWalletId(id);
      setWalletAddress(addr);
      setWalletBalanceAda(toAda(BigInt(lovelace)));
      if (!providerAddr) setProviderAddr(addr);
      setStatusMsg({ kind: "success", text: `Connected ${id}` });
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
        const utxos: UTxO[] = await provider.fetchUTxOs(targetTx);
        const found = utxos.find((u: UTxO) => u.output.plutusData !== undefined);
        if (!found) {
          setStreamUtxo(null);
          setStreamDatum(null);
          setLoadedTxHash("");
          setStatusMsg({
            kind: "error",
            text: `No active PayStream UTxO found in transaction ${shortHash(targetTx)}.`,
          });
          return;
        }
        const parsed = parsePayStreamDatum(found.output.plutusData!);
        const now = Date.now();
        const currentVested = vestedQuantity(
          parsed.totalAmount,
          parsed.startTime,
          parsed.endTime,
          now,
        );
        const currentUnlocked: bigint =
          parsed.approvedAmount > currentVested
            ? parsed.approvedAmount
            : currentVested;
        const currentClaimable: bigint =
          currentUnlocked > parsed.claimedAmount
            ? currentUnlocked - parsed.claimedAmount
            : 0n;

        setStreamUtxo(found);
        setStreamDatum(parsed);
        setLoadedTxHash(targetTx);
        setClaimAda(toAdaInput(BigInt(currentClaimable)));
        setStatusMsg({
          kind: "info",
          text: `Loaded stream UTxO ${shortHash(found.input.txHash)}#${found.input.outputIndex}`,
          txHash: targetTx,
        });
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
        text: `Stream created (Policy ID: ${shortHash(policyId)}).`,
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
        text: `Claimed ${claimAda} ADA.`,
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
  const claimable: bigint =
    streamDatum && unlocked > streamDatum.claimedAmount
      ? BigInt(unlocked) - BigInt(streamDatum.claimedAmount)
      : 0n;

  const grossClaimLovelace = BigInt(
    Math.max(0, Math.round(Number(claimAda || "0") * 1_000_000)),
  );
  const feePreview = (grossClaimLovelace * BigInt(DEFAULT_FEE_BPS)) / 10_000n;
  const netPreview =
    grossClaimLovelace > feePreview ? grossClaimLovelace - feePreview : 0n;

  const unlockedPct =
    streamDatum && streamDatum.totalAmount > 0n
      ? Math.min(100, Number((unlocked * 100n) / streamDatum.totalAmount))
      : 0;
  const claimedPct =
    streamDatum && streamDatum.totalAmount > 0n
      ? Math.min(
          100,
          Number((streamDatum.claimedAmount * 100n) / streamDatum.totalAmount),
        )
      : 0;

  const explorerBase = `https://${network === "mainnet" ? "" : `${network}.`}cardanoscan.io/transaction`;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">PS</div>
          <div>
            <h1>PayStream</h1>
            <p>Milestone Escrow &amp; Linear Settlement</p>
          </div>
        </div>

        <div className="header-controls">
          <span className="pill ok">
            <span className="dot" />
            {network === "preprod" ? "Preprod" : network}
          </span>
          <span className={`pill ${hasBundledBlueprint() ? "ok" : ""}`}>
            {hasBundledBlueprint() ? "Blueprint Loaded" : "Blueprint Missing"}
          </span>

          <button
            type="button"
            className="secondary"
            onClick={() => setSettingsOpen((o) => !o)}
          >
            {settingsOpen ? "Hide RPC Settings" : "Network & RPC Settings"}
          </button>

          {wallet ? (
            <span className="pill ok mono">
              {selectedWalletId}: {shortHash(walletAddress, 10, 6)} ({walletBalanceAda} ADA)
            </span>
          ) : (
            <div className="wallet-menu">
              <button
                type="button"
                disabled={busy}
                onClick={() => setWalletMenuOpen((o) => !o)}
              >
                Connect Wallet (CIP-30)
              </button>
              {walletMenuOpen && (
                <div className="wallet-dropdown">
                  {installedWallets.length > 0 ? (
                    installedWallets.map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        className="wallet-option"
                        onClick={() => connectWallet(w.id)}
                      >
                        {w.name}
                      </button>
                    ))
                  ) : (
                    <div style={{ padding: "8px 10px", fontSize: "0.82rem", color: "#526075" }}>
                      Install Lace, Eternl, or Nami and switch to Preprod to sign transactions.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {settingsOpen && (
        <section className="settings-drawer">
          <h3>Network &amp; RPC Settings ({network})</h3>
          <div className="field-row">
            <div>
              <label>Chain Provider</label>
              <select
                value={providerKind}
                onChange={(e) => setProviderKind(e.target.value as ProviderKind)}
              >
                <option value="koios">Koios ({network})</option>
                <option value="blockfrost">Blockfrost ({network})</option>
              </select>
            </div>
            <div>
              <label>Protocol Treasury Address (optional)</label>
              <input
                className="mono"
                value={treasuryAddress}
                onChange={(e) => setTreasuryAddress(e.target.value)}
                placeholder="Defaults to connected wallet"
              />
            </div>
          </div>

          {providerKind === "blockfrost" ? (
            <div>
              <label>Blockfrost API Key</label>
              <input
                type="password"
                value={blockfrostKey}
                onChange={(e) => setBlockfrostKey(e.target.value)}
                placeholder="preprod..."
              />
            </div>
          ) : (
            <div className="field-row">
              <div>
                <label>Koios Base URL</label>
                <input
                  className="mono"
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
      )}

      <main className="workspace">
        {/* Primary Column: Stream Inspector & Settlement */}
        <section className="panel">
          <div className="panel-header">
            <h2>Stream Inspector &amp; Settlement</h2>
            <span className="panel-sub">Pre-loaded with live Preprod stream</span>
          </div>

          <label>Stream Tx Hash</label>
          <div className="input-with-action">
            <input
              className="mono"
              value={streamTxHash}
              onChange={(e) => setStreamTxHash(e.target.value)}
              placeholder="64-char hex tx hash..."
            />
            <button
              type="button"
              className="ghost"
              onClick={() => copyText("streamTx", streamTxHash)}
            >
              {copiedKey === "streamTx" ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="field-row">
            <div>
              <label>Seed UTxO Tx Hash (for final burn or refund)</label>
              <div className="input-with-action">
                <input
                  className="mono"
                  value={seedTxHash}
                  onChange={(e) => setSeedTxHash(e.target.value)}
                  placeholder="64-char hex seed tx..."
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() => copyText("seedTx", seedTxHash)}
                >
                  {copiedKey === "seedTx" ? "Copied" : "Copy"}
                </button>
              </div>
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
            type="button"
            disabled={busy || !provider || !streamTxHash.trim()}
            onClick={() => loadStream()}
          >
            {busy ? "Loading..." : "Fetch Stream On-Chain"}
          </button>

          {streamDatum && (
            <div className="stream-state">
              <div className="stream-meta">
                <span className="mono">
                  Stream UTxO: {shortHash(loadedTxHash, 12, 8)}#{streamUtxo?.input.outputIndex}
                </span>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => copyText("loadedTx", loadedTxHash)}
                  >
                    {copiedKey === "loadedTx" ? "Copied" : "Copy Tx Hash"}
                  </button>
                  <a
                    href={`${explorerBase}/${loadedTxHash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View on Cardanoscan
                  </a>
                </div>
              </div>

              <div className="progress-wrap">
                <div className="progress-legend">
                  <span>Claimed: {claimedPct}%</span>
                  <span>Unlocked: {unlockedPct}%</span>
                </div>
                <div className="progress-track">
                  <div
                    className="progress-unlocked"
                    style={{ width: `${unlockedPct}%` }}
                  />
                  <div
                    className="progress-claimed"
                    style={{ width: `${claimedPct}%` }}
                  />
                </div>
              </div>

              <div className="metrics-grid">
                <div className="metric">
                  <div className="metric-label">Total Locked</div>
                  <div className="metric-value tabular">
                    {toAda(streamDatum.totalAmount)} ADA
                  </div>
                </div>
                <div className="metric">
                  <div className="metric-label">Vested (Time)</div>
                  <div className="metric-value tabular">{toAda(vested)} ADA</div>
                </div>
                <div className="metric">
                  <div className="metric-label">Approved Milestone</div>
                  <div className="metric-value tabular">
                    {toAda(streamDatum.approvedAmount)} ADA
                  </div>
                </div>
                <div className="metric">
                  <div className="metric-label">Claimed</div>
                  <div className="metric-value tabular">
                    {toAda(streamDatum.claimedAmount)} ADA
                  </div>
                </div>
                <div className="metric">
                  <div className="metric-label">Claimable Now</div>
                  <div className="metric-value highlight tabular">
                    {toAda(claimable)} ADA
                  </div>
                </div>
              </div>

              {/* Claim Box */}
              <div className="action-box">
                <h3>Claim Vested or Approved Funds (Provider)</h3>
                <label>Claim Amount (ADA)</label>
                <div className="input-with-action">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={claimAda}
                    onChange={(e) => setClaimAda(e.target.value)}
                  />
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setClaimAda(toAdaInput(claimable))}
                  >
                    Max
                  </button>
                </div>

                <div className="fee-ledger tabular">
                  <div className="fee-row">
                    <span>Gross Claim Amount</span>
                    <span>{toAda(grossClaimLovelace)} ADA</span>
                  </div>
                  <div className="fee-row">
                    <span>Protocol Fee (0.5%)</span>
                    <span>-{toAda(feePreview)} ADA</span>
                  </div>
                  <div className="fee-row total">
                    <span>Net Payout to Provider</span>
                    <span>{toAda(netPreview)} ADA</span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy || !contract || grossClaimLovelace <= 0n}
                  onClick={handleClaim}
                >
                  Claim Funds
                </button>
              </div>

              {/* Approve & Refund */}
              <div className="field-row">
                <div className="action-box">
                  <h3>Approve Milestone (Client)</h3>
                  <label>Approve up to (ADA)</label>
                  <input
                    type="number"
                    min="1"
                    value={approveAda}
                    onChange={(e) => setApproveAda(e.target.value)}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || !contract}
                    onClick={handleApproveMilestone}
                  >
                    Approve Milestone
                  </button>
                </div>

                <div className="action-box">
                  <h3>Recover Unclaimed (Client)</h3>
                  <p style={{ fontSize: "0.8rem", color: "#526075", margin: "0 0 12px" }}>
                    Available after agreement deadline. Burns the Thread NFT and returns remaining funds.
                  </p>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy || !contract}
                    onClick={handleRefund}
                  >
                    Refund After Deadline
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Secondary Column: Create New Stream */}
        <section className="panel">
          <div className="panel-header">
            <h2>Create New Stream</h2>
            <span className="panel-sub">Client escrow setup</span>
          </div>

          <label>Provider Address</label>
          <input
            className="mono"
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

          <div className="field-row">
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
            type="button"
            style={{ width: "100%" }}
            disabled={busy || !contract || !providerAddr.trim()}
            onClick={handleCreateStream}
          >
            Create Stream &amp; Mint Thread NFT
          </button>

          {!wallet && (
            <p style={{ fontSize: "0.8rem", color: "#526075", marginTop: 12 }}>
              Connect a CIP-30 wallet in the header to create streams or sign settlement actions.
            </p>
          )}
        </section>
      </main>

      {statusMsg && (
        <div className={`status-banner ${statusMsg.kind}`}>
          <span>{statusMsg.text}</span>
          {statusMsg.txHash && (
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <button
                type="button"
                className="ghost"
                onClick={() => copyText("statusTx", statusMsg.txHash!)}
              >
                {copiedKey === "statusTx" ? "Copied" : "Copy Tx Hash"}
              </button>
              <a
                href={`${explorerBase}/${statusMsg.txHash}`}
                target="_blank"
                rel="noreferrer"
              >
                Cardanoscan
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
