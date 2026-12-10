use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound, PositiveInfinity, after, is_entirely_after}
use cardano/address.{Address, Credential, VerificationKey}
use cardano/assets.{AssetName, PolicyId, from_asset, from_lovelace, lovelace_of, merge}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/authorization
use contracts_library/vesting/linear

// ============================================================================
// Types
// ============================================================================

/// Redeemer for the one-shot stream Thread NFT minting policy.
pub type StreamMintAction {
  Mint
  Burn
}

/// Inline datum stored in every active PayStream UTxO.
pub type PayStreamDatum {
  stream_policy: PolicyId,
  stream_name: AssetName,
  client: Credential,
  provider: Credential,
  total_amount: Int,
  claimed_amount: Int,
  start_time: Int,
  end_time: Int,
  deadline: Int,
  approved_amount: Int,
}

/// Redeemer for spending a PayStream UTxO.
pub type PayStreamAction {
  ApproveMilestone { new_approved_amount: Int }
  Claim { amount: Int }
  Refund
}

// ============================================================================
// Minting Policy: One-Shot Stream Thread NFT
// ============================================================================

/// Ensures each PayStream instance has a globally unique Thread NFT tied to
/// `utxo_ref`. Only 1 token can ever be minted under this policy.
validator stream_token(utxo_ref: OutputReference) {
  mint(rdmr: StreamMintAction, policy_id: PolicyId, tx: Transaction) {
    let Transaction { inputs, mint, .. } = tx
    expect [Pair(_asset_name, amount)] =
      mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()
    when rdmr is {
      Mint -> {
        expect Some(_) =
          list.find(inputs, fn(input) { input.output_reference == utxo_ref })
        amount == 1
      }
      Burn -> amount == -1
    }
  }

  else(_) {
    fail
  }
}

// ============================================================================
// Spending Validator: PayStream / MilestoneEscrow
// ============================================================================

fn find_continuing_output(
  outputs: List<Output>,
  script_address: Address,
  stream_policy: PolicyId,
  stream_name: AssetName,
) -> Output {
  expect [cont] =
    list.filter(
      outputs,
      fn(out) {
        out.address == script_address && assets.quantity_of(
          out.value,
          stream_policy,
          stream_name,
        ) == 1
      },
    )
  cont
}

fn lovelace_paid_to_pkh(outputs: List<Output>, pkh: VerificationKeyHash) -> Int {
  let target = address.from_verification_key(pkh)
  list.foldl(
    outputs,
    0,
    fn(out, acc) {
      if out.address == target {
        acc + lovelace_of(out.value)
      } else {
        acc
      }
    },
  )
}

fn nft_burned(
  tx: Transaction,
  stream_policy: PolicyId,
  stream_name: AssetName,
) -> Bool {
  assets.quantity_of(tx.mint, stream_policy, stream_name) == -1
}

/// Guards escrowed B2B / payroll funds with linear vesting (`contracts-library`)
/// and client-approved milestones, enforcing a protocol fee (`fee_bps`) to
/// `treasury_pkh` and Thread NFT uniqueness against double satisfaction.
validator paystream(treasury_pkh: VerificationKeyHash, fee_bps: Int) {
  spend(
    datum_opt: Option<PayStreamDatum>,
    rdmr: PayStreamAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum_opt
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    let own_output = own_input.output

    // Enforce Thread NFT presence in the spent UTxO.
    expect
      assets.quantity_of(own_output.value, datum.stream_policy, datum.stream_name) == 1

    // Protocol fee sanity check (0% to 10%).
    expect fee_bps >= 0 && fee_bps <= 1000

    when rdmr is {
      ApproveMilestone { new_approved_amount } -> {
        expect
          authorization.is_authorized(
            datum.client,
            tx.extra_signatories,
            tx.withdrawals,
          )
        expect
          new_approved_amount > datum.approved_amount && new_approved_amount <= datum.total_amount

        let cont =
          find_continuing_output(
            tx.outputs,
            own_output.address,
            datum.stream_policy,
            datum.stream_name,
          )
        let expected_datum: Data =
          PayStreamDatum { ..datum, approved_amount: new_approved_amount }

        cont.reference_script == None && cont.datum == InlineDatum(
          expected_datum,
        ) && lovelace_of(cont.value) >= lovelace_of(own_output.value)
      }

      Claim { amount } -> {
        expect
          authorization.is_authorized(
            datum.provider,
            tx.extra_signatories,
            tx.withdrawals,
          )
        expect datum.start_time < datum.end_time
        expect datum.end_time < datum.deadline
        expect datum.total_amount > 0
        expect datum.claimed_amount >= 0 && datum.claimed_amount < datum.total_amount

        expect Finite(now) = tx.validity_range.lower_bound.bound_type

        let vested =
          linear.vested_quantity(
            datum.total_amount,
            datum.start_time,
            datum.end_time,
            now,
          )
        let raw_unlocked =
          if datum.approved_amount > vested {
            datum.approved_amount
          } else {
            vested
          }
        let unlocked =
          if raw_unlocked > datum.total_amount {
            datum.total_amount
          } else {
            raw_unlocked
          }
        let claimable = unlocked - datum.claimed_amount
        expect amount > 0 && amount <= claimable

        // Enforce protocol fee to treasury_pkh.
        let fee = amount * fee_bps / 10000
        let fee_ok =
          if fee > 0 {
            lovelace_paid_to_pkh(tx.outputs, treasury_pkh) >= fee
          } else {
            True
          }
        expect fee_ok

        let new_claimed = datum.claimed_amount + amount
        let remaining = datum.total_amount - new_claimed

        if remaining > 0 {
          let cont =
            find_continuing_output(
              tx.outputs,
              own_output.address,
              datum.stream_policy,
              datum.stream_name,
            )
          let expected_datum: Data =
            PayStreamDatum { ..datum, claimed_amount: new_claimed }
          cont.reference_script == None && cont.datum == InlineDatum(
            expected_datum,
          ) && lovelace_of(cont.value) >= lovelace_of(own_output.value) - amount
        } else {
          nft_burned(tx, datum.stream_policy, datum.stream_name)
        }
      }

      Refund -> {
        expect
          authorization.is_authorized(
            datum.client,
            tx.extra_signatories,
            tx.withdrawals,
          )
        expect datum.start_time < datum.end_time
        expect datum.end_time < datum.deadline
        expect is_entirely_after(tx.validity_range, datum.deadline)
        nft_burned(tx, datum.stream_policy, datum.stream_name)
      }
    }
  }

  else(_) {
    fail
  }
}

// ============================================================================
// Tests
// ============================================================================

const client_pkh: VerificationKeyHash =
  #"11111111111111111111111111111111111111111111111111111111"

const provider_pkh: VerificationKeyHash =
  #"22222222222222222222222222222222222222222222222222222222"

const treasury_pkh_const: VerificationKeyHash =
  #"33333333333333333333333333333333333333333333333333333333"

const attacker_pkh: VerificationKeyHash =
  #"99999999999999999999999999999999999999999999999999999999"

const test_stream_policy: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_stream_name: AssetName = "PAYSTREAM"

const test_fee_bps = 50

fn mock_ref(idx: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: idx,
  }
}

fn script_addr() -> Address {
  address.from_script(#"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
}

fn base_datum() -> PayStreamDatum {
  PayStreamDatum {
    stream_policy: test_stream_policy,
    stream_name: test_stream_name,
    client: VerificationKey(client_pkh),
    provider: VerificationKey(provider_pkh),
    total_amount: 100_000_000,
    claimed_amount: 0,
    start_time: 1000,
    end_time: 2000,
    deadline: 3000,
    approved_amount: 0,
  }
}

fn stream_input(datum: PayStreamDatum, lovelace: Int) -> Input {
  let d: Data = datum
  Input {
    output_reference: mock_ref(0),
    output: Output {
      address: script_addr(),
      value: merge(
        from_lovelace(lovelace),
        from_asset(test_stream_policy, test_stream_name, 1),
      ),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

fn stream_output(datum: PayStreamDatum, lovelace: Int) -> Output {
  let d: Data = datum
  Output {
    address: script_addr(),
    value: merge(
      from_lovelace(lovelace),
      from_asset(test_stream_policy, test_stream_name, 1),
    ),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn pkh_output(pkh: VerificationKeyHash, lovelace: Int) -> Output {
  Output {
    address: address.from_verification_key(pkh),
    value: from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn range_from(t: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(t), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: PositiveInfinity, is_inclusive: True },
  }
}

// --- Mint tests ---

test success_mint_stream_token() {
  let seed = mock_ref(0)
  let seed_in =
    Input {
      output_reference: seed,
      output: pkh_output(client_pkh, 5_000_000),
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_in],
      mint: from_asset(test_stream_policy, test_stream_name, 1),
    }
  stream_token.mint(seed, Mint, test_stream_policy, tx)
}

test success_burn_stream_token() {
  let seed = mock_ref(0)
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_stream_policy, test_stream_name, -1),
    }
  stream_token.mint(seed, Burn, test_stream_policy, tx)
}

test fail_mint_without_seed_utxo() fail {
  let seed = mock_ref(0)
  let other_in =
    Input {
      output_reference: mock_ref(1),
      output: pkh_output(client_pkh, 5_000_000),
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [other_in],
      mint: from_asset(test_stream_policy, test_stream_name, 1),
    }
  stream_token.mint(seed, Mint, test_stream_policy, tx)
}

test fail_mint_wrong_amount() fail {
  let seed = mock_ref(0)
  let seed_in =
    Input {
      output_reference: seed,
      output: pkh_output(client_pkh, 5_000_000),
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_in],
      mint: from_asset(test_stream_policy, test_stream_name, 2),
    }
  stream_token.mint(seed, Mint, test_stream_policy, tx)
}

// --- ApproveMilestone tests ---

test success_approve_milestone() {
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, approved_amount: 40_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [stream_output(d1, 102_000_000)],
      extra_signatories: [client_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    ApproveMilestone { new_approved_amount: 40_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_approve_milestone_without_client_sig() fail {
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, approved_amount: 40_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [stream_output(d1, 102_000_000)],
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    ApproveMilestone { new_approved_amount: 40_000_000 },
    mock_ref(0),
    tx,
  )
}

// --- Claim tests ---

test success_partial_claim_vested() {
  // At t=1500 (50% of [1000, 2000]), 50_000_000 is vested.
  // Claim 50_000_000 -> fee = 250_000 (0.5%), remaining = 50_000_000.
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, claimed_amount: 50_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [
        stream_output(d1, 52_000_000),
        pkh_output(treasury_pkh_const, 250_000),
        pkh_output(provider_pkh, 49_750_000),
      ],
      validity_range: range_from(1500),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 50_000_000 },
    mock_ref(0),
    tx,
  )
}

test success_claim_milestone_early() {
  // Before start_time (t=500), vested=0, but client approved 30_000_000.
  // Fee = 150_000.
  let d0 = PayStreamDatum { ..base_datum(), approved_amount: 30_000_000 }
  let d1 = PayStreamDatum { ..d0, claimed_amount: 30_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [
        stream_output(d1, 72_000_000),
        pkh_output(treasury_pkh_const, 150_000),
        pkh_output(provider_pkh, 29_850_000),
      ],
      validity_range: range_from(500),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 30_000_000 },
    mock_ref(0),
    tx,
  )
}

test success_final_claim_burns_nft() {
  let d0 = PayStreamDatum { ..base_datum(), claimed_amount: 50_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 52_000_000)],
      outputs: [
        pkh_output(treasury_pkh_const, 250_000),
        pkh_output(provider_pkh, 51_750_000),
      ],
      mint: from_asset(test_stream_policy, test_stream_name, -1),
      validity_range: range_from(2000),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 50_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_claim_without_provider_sig() fail {
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, claimed_amount: 50_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [
        stream_output(d1, 52_000_000),
        pkh_output(treasury_pkh_const, 250_000),
        pkh_output(attacker_pkh, 49_750_000),
      ],
      validity_range: range_from(1500),
      extra_signatories: [attacker_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 50_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_claim_before_start_no_approval() fail {
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, claimed_amount: 10_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [
        stream_output(d1, 92_000_000),
        pkh_output(treasury_pkh_const, 50_000),
      ],
      validity_range: range_from(500),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 10_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_claim_over_vested_amount() fail {
  // At t=1500, only 50_000_000 is vested; trying to claim 60_000_000 must fail.
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, claimed_amount: 60_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [
        stream_output(d1, 42_000_000),
        pkh_output(treasury_pkh_const, 300_000),
      ],
      validity_range: range_from(1500),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 60_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_claim_missing_protocol_fee() fail {
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, claimed_amount: 50_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [
        stream_output(d1, 52_000_000),
        pkh_output(provider_pkh, 50_000_000),
      ],
      validity_range: range_from(1500),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 50_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_claim_missing_continuing_nft() fail {
  let d0 = base_datum()
  let d1 = PayStreamDatum { ..d0, claimed_amount: 50_000_000 }
  let d1_data: Data = d1
  let bad_cont =
    Output {
      address: script_addr(),
      value: from_lovelace(52_000_000),
      datum: InlineDatum(d1_data),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [bad_cont, pkh_output(treasury_pkh_const, 250_000)],
      validity_range: range_from(1500),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 50_000_000 },
    mock_ref(0),
    tx,
  )
}

test fail_claim_final_without_burn() fail {
  let d0 = PayStreamDatum { ..base_datum(), claimed_amount: 50_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 52_000_000)],
      outputs: [
        pkh_output(treasury_pkh_const, 250_000),
        pkh_output(provider_pkh, 51_750_000),
      ],
      validity_range: range_from(2000),
      extra_signatories: [provider_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Claim { amount: 50_000_000 },
    mock_ref(0),
    tx,
  )
}

// --- Refund tests ---

test success_refund_after_deadline() {
  let d0 = base_datum()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [pkh_output(client_pkh, 102_000_000)],
      mint: from_asset(test_stream_policy, test_stream_name, -1),
      validity_range: after(3001),
      extra_signatories: [client_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Refund,
    mock_ref(0),
    tx,
  )
}

test fail_refund_before_deadline() fail {
  let d0 = base_datum()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [pkh_output(client_pkh, 102_000_000)],
      mint: from_asset(test_stream_policy, test_stream_name, -1),
      validity_range: after(2500),
      extra_signatories: [client_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Refund,
    mock_ref(0),
    tx,
  )
}

test fail_refund_without_client_sig() fail {
  let d0 = base_datum()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [pkh_output(attacker_pkh, 102_000_000)],
      mint: from_asset(test_stream_policy, test_stream_name, -1),
      validity_range: after(3000),
      extra_signatories: [attacker_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Refund,
    mock_ref(0),
    tx,
  )
}

test fail_refund_without_burn() fail {
  let d0 = base_datum()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(d0, 102_000_000)],
      outputs: [pkh_output(client_pkh, 102_000_000)],
      validity_range: after(3001),
      extra_signatories: [client_pkh],
    }
  paystream.spend(
    treasury_pkh_const,
    test_fee_bps,
    Some(d0),
    Refund,
    mock_ref(0),
    tx,
  )
}
