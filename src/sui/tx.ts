import type { SuiGrpcClient } from "@mysten/sui/grpc";
import type { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import type { SuiClientTypes } from "@mysten/sui/client";

export const SUI_COIN_TYPE = "0x2::sui::SUI";

/** Min SUI we keep aside for gas when deciding which coin to spend. */
export const GAS_BUFFER_MIST = 50_000_000n; // 0.05 SUI

interface CoinRef {
  objectId: string;
  version: string;
  digest: string;
  balance: string;
}

async function listAllCoins(
  client: SuiGrpcClient,
  owner: string,
  coinType: string,
): Promise<CoinRef[]> {
  const out: CoinRef[] = [];
  let cursor: string | null | undefined = undefined;
  // Loop until exhausted
  while (true) {
    const page: SuiClientTypes.ListCoinsResponse = await client.listCoins({
      owner,
      coinType,
      cursor,
    });
    for (const c of page.objects) {
      out.push({
        objectId: c.objectId,
        version: c.version,
        digest: c.digest,
        balance: c.balance,
      });
    }
    if (!page.hasNextPage) break;
    cursor = page.cursor;
  }
  return out;
}

export interface TxResultSummary {
  digest: string;
  success: boolean;
  error: string | null;
  balanceChanges: SuiClientTypes.BalanceChange[];
}

function summarize<I extends { effects: true; balanceChanges: true }>(
  result: SuiClientTypes.TransactionResult<I>,
): TxResultSummary {
  if (result.$kind === "Transaction") {
    const tx = result.Transaction;
    return {
      digest: tx.digest,
      success: tx.status.success,
      error: tx.status.success ? null : tx.status.error.message,
      balanceChanges: tx.balanceChanges ?? [],
    };
  }
  const tx = result.FailedTransaction;
  return {
    digest: tx.digest,
    success: false,
    error: tx.status.success ? "failed" : tx.status.error.message,
    balanceChanges: tx.balanceChanges ?? [],
  };
}

/**
 * Transfer `amount` of `coinType` from the keypair's address to `recipient`.
 * Gas is paid in SUI from one of the owner's own SUI coins.
 */
export async function buildAndSubmitTransfer(
  client: SuiGrpcClient,
  keypair: Ed25519Keypair,
  args: {
    coinType: string;
    amount: bigint;
    recipient: string;
  },
): Promise<TxResultSummary> {
  const { coinType, amount, recipient } = args;
  if (amount <= 0n) throw new Error("amount must be > 0");

  const owner = keypair.toSuiAddress();
  const tx = new Transaction();
  tx.setSender(owner);

  if (coinType === SUI_COIN_TYPE) {
    const suiCoins = await listAllCoins(client, owner, SUI_COIN_TYPE);
    if (suiCoins.length === 0) throw new Error("no SUI coins available");

    suiCoins.sort((a, b) => (BigInt(b.balance) > BigInt(a.balance) ? 1 : -1));
    const gasCoin = suiCoins.find((c) => BigInt(c.balance) >= GAS_BUFFER_MIST);
    if (!gasCoin) {
      throw new Error(
        `insufficient SUI for gas: largest coin is ${suiCoins[0]!.balance} mist, need ${GAS_BUFFER_MIST}`,
      );
    }
    tx.setGasPayment([
      { objectId: gasCoin.objectId, version: gasCoin.version, digest: gasCoin.digest },
    ]);

    const sourceCoins = suiCoins.filter((c) => c.objectId !== gasCoin.objectId);
    const totalSource = sourceCoins.reduce((acc, c) => acc + BigInt(c.balance), 0n);
    if (totalSource < amount) {
      throw new Error(
        `insufficient non-gas SUI balance: have ${totalSource} mist available for transfer, need ${amount}`,
      );
    }

    if (sourceCoins.length === 1) {
      const [split] = tx.splitCoins(tx.object(sourceCoins[0]!.objectId), [amount]);
      tx.transferObjects([split!], recipient);
    } else {
      const primary = tx.object(sourceCoins[0]!.objectId);
      tx.mergeCoins(
        primary,
        sourceCoins.slice(1).map((c) => tx.object(c.objectId)),
      );
      const [split] = tx.splitCoins(primary, [amount]);
      tx.transferObjects([split!], recipient);
    }
  } else {
    const coins = await listAllCoins(client, owner, coinType);
    const total = coins.reduce((acc, c) => acc + BigInt(c.balance), 0n);
    if (total < amount) {
      throw new Error(
        `insufficient ${coinType} balance: have ${total}, need ${amount}`,
      );
    }
    const suiCoins = await listAllCoins(client, owner, SUI_COIN_TYPE);
    const gasCoin = suiCoins.find((c) => BigInt(c.balance) >= GAS_BUFFER_MIST);
    if (!gasCoin) {
      throw new Error("insufficient SUI for gas at this deposit address");
    }
    tx.setGasPayment([
      { objectId: gasCoin.objectId, version: gasCoin.version, digest: gasCoin.digest },
    ]);

    const primary = tx.object(coins[0]!.objectId);
    if (coins.length > 1) {
      tx.mergeCoins(
        primary,
        coins.slice(1).map((c) => tx.object(c.objectId)),
      );
    }
    const [split] = tx.splitCoins(primary, [amount]);
    tx.transferObjects([split!], recipient);
  }

  const result = await client.signAndExecuteTransaction({
    transaction: tx,
    signer: keypair,
    include: { effects: true, balanceChanges: true },
  });
  return summarize(result);
}

/**
 * Sign and submit raw, externally-built transaction bytes (e.g. returned by Cetus aggregator).
 */
export async function signAndSubmitBytes(
  client: SuiGrpcClient,
  keypair: Ed25519Keypair,
  txBytes: Uint8Array,
): Promise<TxResultSummary> {
  const { signature } = await keypair.signTransaction(txBytes);
  const result = await client.executeTransaction({
    transaction: txBytes,
    signatures: [signature],
    include: { effects: true, balanceChanges: true },
  });
  return summarize(result);
}
