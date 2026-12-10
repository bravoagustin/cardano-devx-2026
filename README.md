# PayStream / MilestoneEscrow (`cardano-devx-2026`)

**PayStream** is a B2B milestone escrow and linear payment streaming protocol on Cardano. A **Client** locks funds (ADA) into a smart contract tagged with a unique one-shot **Stream Thread NFT**, combining a time-based linear vesting schedule with explicit milestone approvals. A **Provider** (freelancer, agency, or employee) claims unlocked funds on demand while a **0.5% (`50 bps`)** protocol fee is routed to the protocol treasury on every claim. After the agreement `deadline`, the Client can reclaim any unclaimed remainder.

## Team

| Name | Role |
|---|---|
| **Gabriel Agustín Bravo** | Solo Developer — Protocol Design, Aiken Validators, MeshJS Off-Chain SDK, Frontend |

## Architecture & Code Transparency

```
cardano-devx-2026/
├── Justfile                    # Top-level task orchestration (build, test, frontend, clean)
├── spec/paystream.md           # Protocol specification (actors, assets, state machine, invariants)
├── on-chain/                   # Aiken v1.1.24 (Plutus V3) validators
├── off-chain/                  # MeshJS v2 TypeScript SDK, CLI, and preprod deploy script
├── devnet/                     # Yaci DevKit local chain & E2E integration tests
├── frontend/                   # React + Vite + MeshJS dApp UI targeting preprod
└── blueprint/plutus.json       # CIP-57 Plutus blueprint (interface contract)
```

### Pre-existing / Open-Source Libraries vs. Original Code
* **Project scaffold:** Generated with [`cardano-init`](https://github.com/input-output-hk/cardano-init) (`.env` seam, `Justfile` structure, `devnet/` harness).
* **Smart contract library:** Integrates [`input-output-hk/contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken) (`v0.2.0`), specifically:
  * `contracts_library/authorization.is_authorized` for pluggable `Credential` authorization (`VerificationKey` signatures and `Script` withdraw-0).
  * `contracts_library/vesting/linear.vested_quantity` for floored linear vesting calculations.
* **Original code:**
  * [on-chain/validators/paystream.ak](on-chain/validators/paystream.ak) — `stream_token` one-shot Thread NFT policy and `paystream` spending validator (milestone approvals, protocol fee enforcement, anti-double-satisfaction Thread NFT checks, post-deadline refunds) plus 19 Aiken unit/negative tests.
  * [off-chain/src/contract.ts](off-chain/src/contract.ts), [cli.ts](off-chain/src/cli.ts), [deploy-preprod.ts](off-chain/src/deploy-preprod.ts) — `PayStreamContract` transaction builders and `preprod` deployment helper.
  * [off-chain/src/contract.integration.test.ts](off-chain/src/contract.integration.test.ts) — Full E2E lifecycle test on Yaci DevKit.
  * [frontend/](frontend/) — React + Vite CIP-30 web application for `preprod`.

## Quick Start

### Prerequisites
* `just` (`1.59+`)
* `aiken` (`v1.1.24`)
* `node` (`v22+`) and `npm`
* `yaci-devkit` (`@bloxbean/yaci-devkit@0.12`, Linux/macOS or WSL2 on Windows) + Java 21 for local `devnet` E2E tests

### Build & Test

```bash
just build    # Build Aiken blueprint (blueprint/plutus.json) and off-chain TypeScript library
just test     # Run Aiken unit/fail tests (19 checks), off-chain unit tests, and Yaci DevKit E2E tests
```

### Run Frontend (`preprod`)

1. Copy `frontend/.env.example` to `frontend/.env` and set your **Blockfrost** (`VITE_BLOCKFROST_API_KEY`) or **Koios** configuration (you can also enter/override the API key directly in the UI).
2. Start the frontend with one command:

```bash
just frontend
```

Open `http://localhost:5173` and connect a CIP-30 wallet (Lace, Eternl, or Nami) switched to **Preprod**.

## Preprod Deployment

To verify and deploy an initial PayStream instance to `preprod`:

```bash
cd off-chain
BLOCKFROST_API_KEY=<your-preprod-key> npm run deploy:preprod
```

*(If `MNEMONIC` is not set in `off-chain/.env.local`, the script generates a fresh preprod wallet and prints its address so you can fund it from the [Cardano Preprod Faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/).)*

### Deployed Preprod Identifiers

| Component | Identifier |
|---|---|
| **PayStream Script Address (`preprod`)** | `addr_test1wz9kahrtlcm2nrspjnhjzn6cydu0z8jq6ktrm9fsa58rq0qsssvkn` |
| **Stream Thread NFT Policy ID (initial stream)** | `3af0a3c480595652f9efce8905100acaebfad997d848b52c52c7fb65` |
| **Initial Verification Tx Hash** | [`bcf9fbc2fa39cb9c2e8e543edf072c8001485db0b696f4ffd188e8760308227d`](https://preprod.cardanoscan.io/transaction/bcf9fbc2fa39cb9c2e8e543edf072c8001485db0b696f4ffd188e8760308227d) |
| **Seed UTxO** | `d1ba2be5b4922068ea6ae8cd285a00da2c2807fcbb377266796ac7fea25f4b47#0` |
