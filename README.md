# PayStream / MilestoneEscrow (`cardano-devx-2026`)

> **Executive Summary:** **PayStream** is a B2B milestone escrow and linear payment streaming protocol built on Cardano (Plutus V3). A **Client** locks ADA into a smart contract tagged with a unique one-shot **Stream Thread NFT**, combining a time-based linear vesting schedule with explicit milestone approvals. A **Provider** (freelancer, agency, or contractor) claims unlocked funds on demand while an immutable **0.5% (`50 bps`)** protocol fee is enforced on-chain to the protocol treasury on every `Claim`. After `deadline`, the Client can reclaim any unclaimed remainder.

---

## 1. Purpose & Problem Solved

Cross-border B2B services, freelance contracts, and crypto payroll suffer from a structural counterparty trust gap:
- **Upfront payment risk:** If a Client pays 100% upfront, the Provider may delay or fail to deliver.
- **Post-delivery payment risk:** If a Provider delivers first, the Client may withhold or delay settlement.
- **Limitations of pure linear vesting:** Pure time-based vesting cannot release funds early when a Provider completes a deliverable ahead of schedule, nor does it pair naturally with milestone-gated B2B agreements.

**PayStream** solves this with a **hybrid unlock model** (`max(vested_by_time, client_approved_milestone)`):
- Funds unlock predictably over `[start_time, end_time]` via linear vesting.
- The Client can accelerate payouts at any time by signing `ApproveMilestone` for completed deliverables.
- If the engagement ends or expires past `deadline`, the Client recovers remaining unclaimed funds via `Refund`.

---

## Live UI Preview

![PayStream Live UI on Cardano Preprod](assets/Screenshot%202026-12-10%20215918.png)

---

## 2. How It Was Built (Technical Architecture)

```
cardano-devx-2026/
├── Justfile                    # Top-level orchestration (build, test, frontend, clean)
├── spec/paystream.md           # Protocol specification (actors, assets, datum/redeemer, invariants)
├── on-chain/                   # Aiken v1.1.24 (Plutus V3) validators
├── off-chain/                  # MeshJS v2 TypeScript SDK, CLI, and preprod deploy script
├── devnet/                     # Yaci DevKit local chain & E2E integration tests
├── frontend/                   # React + Vite + MeshJS dApp UI targeting preprod
└── blueprint/plutus.json       # CIP-57 Plutus blueprint (on-chain -> off-chain contract)
```

### UTxO & Thread NFT Lifecycle

```mermaid
flowchart TD
    Seed["Seed UTxO<br/>(Client)"] -->|"CreateStream<br/>+1 PAYSTREAM NFT"| Active["Active Stream UTxO"]
    Active -->|"ApproveMilestone<br/>(Client sig)"| Active
    Active -->|"Partial Claim<br/>(Provider sig · 0.5% fee → Treasury)"| Active
    Active -->|"Final Claim<br/>(0.5% fee → Treasury · -1 NFT)"| Closed["Stream Closed"]
    Active -->|"Refund after deadline<br/>(Client sig · -1 NFT)"| Refunded["Funds Returned<br/>to Client"]
```

### On-Chain (Aiken v1.1.24 / Plutus V3)
Implemented in [on-chain/validators/paystream.ak](on-chain/validators/paystream.ak) and specified in [spec/paystream.md](spec/paystream.md):
- **`stream_token(utxo_ref)` (One-Shot Minting Policy):** Consumes a seed UTxO on creation to mint exactly `1` unique **Stream Thread NFT** (`PAYSTREAM`). The Thread NFT stays in the continuing script UTxO across partial `Claim` and `ApproveMilestone` transitions and must be burned (`-1`) on final `Claim` or `Refund`. Because only one UTxO per stream can ever hold that NFT, the validator is immune to multi-input **double satisfaction** attacks.
- **`paystream(treasury_pkh, fee_bps)` (Spending Validator):**
  - Integrates [`input-output-hk/contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken) (`v0.2.0`):
    - `contracts_library/authorization.is_authorized` for pluggable `Credential` authorization (supports both `VerificationKey` signatures and `Script` withdraw-0 for multisigs/DAOs).
    - `contracts_library/vesting/linear.vested_quantity` for floored linear vesting over `[start_time, end_time]`.
  - **On-chain protocol fee enforcement:** Every `Claim` computes `fee = amount * fee_bps / 10000` (`50 bps` = `0.5%`) and verifies that `tx.outputs` pays at least `fee` lovelace to `treasury_pkh`.
  - **Strict time-lock checks:** `Claim` reads the finite `validity_range.lower_bound`, and `Refund` requires `interval.is_entirely_after(validity_range, deadline)` where `start_time < end_time < deadline`.

### Off-Chain & Testing (MeshJS v2 + Vitest + Yaci DevKit)
- **`PayStreamContract` ([off-chain/src/contract.ts](off-chain/src/contract.ts)):** Framework-agnostic TypeScript SDK consuming [blueprint/plutus.json](blueprint/plutus.json) with builders for `createStream`, `approveMilestone`, `claim`, and `refund`.
- **Verification Coverage:**
  - **19 Aiken checks** ([on-chain/validators/paystream.ak](on-chain/validators/paystream.ak)): 7 positive tests + 12 negative (`fail`) tests covering missing seed UTxO, invalid mint amounts, missing Client/Provider signatures, early claims, over-claiming, omitted protocol fee, missing Thread NFT on continuation, missing NFT burn on close, and premature refunds.
  - **3 Off-chain unit tests** ([off-chain/src/contract.test.ts](off-chain/src/contract.test.ts)): blueprint bundling, one-shot policy ID / script address derivation, and `feeBps` validation.
  - **4 Vitest + Yaci DevKit E2E tests** ([off-chain/src/contract.integration.test.ts](off-chain/src/contract.integration.test.ts) & [devnet/integration.test.mjs](devnet/integration.test.mjs)): full on-chain round-trip on a live local Yaci DevKit node (`createStream` with Thread NFT -> `approveMilestone` -> partial `claim` with treasury fee -> final `claim` with NFT burn -> post-deadline `refund`).

### Frontend & Live Preprod (`just frontend`)
- Built with **React + Vite + TypeScript + MeshJS** in [frontend/](frontend/).
- **Zero-friction Preprod access:** Defaults to `KoiosProvider` via a Vite proxy (`/api/koios` in [frontend/vite.config.ts](frontend/vite.config.ts)) so public Preprod queries work without browser CORS issues or mandatory API keys, while allowing users to switch to Blockfrost or enter custom API keys in the collapsible **Network & RPC Settings** drawer.
- **CIP-30 Wallet Support:** Connects to Lace, Eternl, or Nami on Preprod.
- **Pre-loaded Live Stream Inspector:** Pre-populated with the deployed Preprod stream (`bcf9fbc2...#0`) so anyone can inspect live on-chain state with one click, view the pre-sign fee ledger (`Gross`, `0.5% Fee`, `Net Payout`), copy hashes, and open transactions on Cardanoscan.

---

## 3. Monetization Model

PayStream captures revenue directly at the settlement layer:
- **Protocol Take-Rate (`0.5%` / `50 bps`):** Hardcoded as an immutable validator parameter (`fee_bps`) and verified on-chain on every `Claim` transaction, routing fees directly to `treasury_pkh` without off-chain billing or trust assumptions.
- **Enterprise / Payroll SaaS Tier (Roadmap):** Batch stream creation, multi-sig/DAO treasury authorization (already supported by `contracts_library/authorization`), and accounting CSV/PDF exports for B2B finance teams.

---

## 4. Code Transparency

* **Project scaffold:** Generated with [`cardano-init`](https://github.com/input-output-hk/cardano-init) (`.env` seam, `Justfile` orchestration, `devnet/` harness).
* **Open-source contract library:** [`input-output-hk/contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken) (`v0.2.0`) — `contracts_library/authorization` and `contracts_library/vesting/linear`.
* **Original project code:**
  * [spec/paystream.md](spec/paystream.md)
  * [on-chain/validators/paystream.ak](on-chain/validators/paystream.ak)
  * [off-chain/src/contract.ts](off-chain/src/contract.ts), [off-chain/src/cli.ts](off-chain/src/cli.ts), [off-chain/src/deploy-preprod.ts](off-chain/src/deploy-preprod.ts), [off-chain/src/contract.integration.test.ts](off-chain/src/contract.integration.test.ts)
  * [frontend/](frontend/)

---

## 5. Team

| Name | Role |
|---|---|
| **Gabriel Agustín Bravo** | Solo Developer — Protocol Design, Aiken Validators, MeshJS Off-Chain SDK, Frontend |

---

## 6. Quick Verification Steps

### Prerequisites
* `just` (`1.59+`), `aiken` (`v1.1.24`), `node` (`v22+`), `npm`
* `yaci-devkit` (`@bloxbean/yaci-devkit@0.12`, Linux/macOS or WSL2) + Java 21 for local `devnet` E2E tests

### 1. Build & Run Full Test Suite (On-Chain + Off-Chain + Yaci DevKit E2E)
```bash
just build    # Compiles Aiken blueprint (blueprint/plutus.json) and off-chain TypeScript SDK
just test     # Runs 19 Aiken checks, 3 off-chain unit tests, and Yaci DevKit E2E tests
```

### 2. Launch Frontend & Inspect Live Preprod Stream
```bash
just frontend # Starts Vite dev server on http://localhost:5173 targeting Cardano Preprod
```
1. Open `http://localhost:5173`.
2. Click **"Fetch Stream On-Chain"** in **Stream Inspector & Settlement** (pre-loaded with the live Preprod stream `bcf9fbc2...0308227d`).
3. Optionally click **"Connect Wallet (CIP-30)"** (Lace / Eternl / Nami on Preprod) to create new streams or sign `ApproveMilestone`, `Claim`, or `Refund`.

---

## 7. Deployed Preprod Identifiers

| Component | Identifier |
|---|---|
| **PayStream Script Address (`preprod`)** | [`addr_test1wz9kahrtlcm2nrspjnhjzn6cydu0z8jq6ktrm9fsa58rq0qsssvkn`](https://preprod.cardanoscan.io/address/addr_test1wz9kahrtlcm2nrspjnhjzn6cydu0z8jq6ktrm9fsa58rq0qsssvkn) |
| **Stream Thread NFT Policy ID (initial stream)** | [`3af0a3c480595652f9efce8905100acaebfad997d848b52c52c7fb65`](https://preprod.cardanoscan.io/tokenPolicy/3af0a3c480595652f9efce8905100acaebfad997d848b52c52c7fb65) |
| **Initial Verification Tx Hash** | [`bcf9fbc2fa39cb9c2e8e543edf072c8001485db0b696f4ffd188e8760308227d`](https://preprod.cardanoscan.io/transaction/bcf9fbc2fa39cb9c2e8e543edf072c8001485db0b696f4ffd188e8760308227d) |
| **Seed UTxO** | `d1ba2be5b4922068ea6ae8cd285a00da2c2807fcbb377266796ac7fea25f4b47#0` |
