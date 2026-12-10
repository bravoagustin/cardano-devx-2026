# PayStream / MilestoneEscrow Protocol

## Overview

**PayStream** is a B2B milestone escrow and linear payment streaming protocol on Cardano. A **Client** locks funds (ADA) into a script UTxO tagged with a unique one-shot **Stream Thread NFT**, defining a linear vesting schedule (`start_time` to `end_time`), a `deadline` for recovery, and an optional milestone approval amount. A **Provider** can claim funds as they vest over time or as milestones are approved by the Client, while a **Protocol Treasury** automatically receives a `fee_bps` (default `50` bps = `0.5%`) fee on each claim. After `deadline`, the Client can refund any unclaimed remainder.

## Actors

| Actor | Role |
|---|---|
| **Client** | Creates the stream, locks funds, optionally approves early milestones (`ApproveMilestone`), and can recover unclaimed funds after `deadline` (`Refund`). |
| **Provider** | Claims vested or milestone-approved funds (`Claim`). |
| **Protocol Treasury** | Receives the protocol fee (`fee_bps / 10000` of each claimed amount) on every `Claim` transaction. |

## Assets

- **Stream Thread NFT**: A single unique native token minted under `stream_token(utxo_ref)` when a stream is created.
  - Policy ID: hash of `stream_token` applied to the seed `OutputReference`.
  - Asset Name: `stream_name` (e.g. `"PAYSTREAM"`).
  - Kept inside the active stream UTxO across `ApproveMilestone` and partial `Claim` transitions, and burned on final `Claim` (`remaining == 0`) or `Refund`.

## Validators

### 1. `stream_token` (Minting Policy)

Parameters:
- `utxo_ref: OutputReference`: seed UTxO that must be spent on mint.

Redeemer:
- `StreamMintAction = Mint | Burn`

Rules:
- `Mint`: `utxo_ref` is present in `tx.inputs`, and `tx.mint` under `policy_id` mints exactly one asset with quantity `+1`.
- `Burn`: `tx.mint` under `policy_id` burns exactly one asset with quantity `-1`.

### 2. `paystream` (Spending Validator)

Parameters:
- `treasury_pkh: VerificationKeyHash`: payment key hash of the protocol treasury.
- `fee_bps: Int`: protocol fee in basis points (`0 <= fee_bps <= 1000`, e.g. `50` = `0.5%`).

Datum (`PayStreamDatum`, inline):
- `stream_policy: PolicyId`
- `stream_name: AssetName`
- `client: Credential`
- `provider: Credential`
- `total_amount: Int`
- `claimed_amount: Int`
- `start_time: Int` (POSIX ms)
- `end_time: Int` (POSIX ms)
- `deadline: Int` (POSIX ms)
- `approved_amount: Int`

Redeemer (`PayStreamAction`):
- `ApproveMilestone { new_approved_amount: Int }`
- `Claim { amount: Int }`
- `Refund`

Rules:
- **Thread NFT presence**: Every spend must consume an input carrying `1` unit of `(datum.stream_policy, datum.stream_name)`.
- **Authorization**: Uses `contracts_library/authorization.is_authorized` for `datum.client` and `datum.provider` (supports both `VerificationKey` signatures and `Script` withdraw-0).
- **`ApproveMilestone`**:
  - Authorized by `datum.client`.
  - `datum.approved_amount < new_approved_amount <= datum.total_amount`.
  - Produces a continuing output at the same script address with `reference_script == None`, the Thread NFT, lovelace `>= input_lovelace`, and inline datum `{ ..datum, approved_amount: new_approved_amount }`.
- **`Claim`**:
  - Authorized by `datum.provider`.
  - Valid schedule: `start_time < end_time < deadline`, `total_amount > 0`, `0 <= claimed_amount < total_amount`.
  - `validity_range.lower_bound` is `Finite(now)`.
  - `vested = contracts_library/vesting/linear.vested_quantity(total_amount, start_time, end_time, now)`.
  - `unlocked = min(total_amount, max(vested, approved_amount))`.
  - `claimable = unlocked - claimed_amount`, with `0 < amount <= claimable`.
  - `fee = amount * fee_bps / 10000`. If `fee > 0`, total lovelace sent to `address.from_verification_key(treasury_pkh)` must be `>= fee`.
  - If `remaining = total_amount - (claimed_amount + amount) > 0`: continuing output at the same script address must carry `reference_script == None`, the Thread NFT, lovelace `>= input_lovelace - amount`, and inline datum `{ ..datum, claimed_amount: claimed_amount + amount }`.
  - If `remaining == 0`: Thread NFT must be burned (`-1` in `tx.mint`).
- **`Refund`**:
  - Authorized by `datum.client`.
  - Valid schedule: `start_time < end_time < deadline`.
  - `interval.is_entirely_after(tx.validity_range, datum.deadline)`.
  - Thread NFT must be burned (`-1` in `tx.mint`).

## Security Invariants

1. **Uniqueness & Anti-Double-Satisfaction**: Each stream is bound to a one-shot Thread NFT. Only one UTxO per stream can ever hold that NFT, preventing multi-input double satisfaction.
2. **Monotonicity & No Over-Release**: `claimed_amount` strictly increases on `Claim` and never exceeds `max(vested(now), approved_amount)` or `total_amount`.
3. **Protocol Fee Enforcement**: Every `Claim` enforces the immutable `fee_bps` transfer to `treasury_pkh`.
4. **Time-Lock Safety**: `Claim` uses the transaction's finite lower bound (`now`), and `Refund` is only possible strictly after `deadline` (`end_time < deadline`).

## Implementation

- On-chain validators: `on-chain/validators/paystream.ak` (composing `input-output-hk/contracts-library-aiken` `authorization` and `vesting/linear`).
- Off-chain bindings: `off-chain/src/contract.ts` (MeshJS).
- Blueprint: `blueprint/plutus.json`.
