import { VersionedTransaction } from "@solana/web3.js";
import { connection, wallet } from "../../config";
import { ISwapHashResponse, SwapParam } from "../../utils/types";
import { JitoBundleService } from "./jito/jito";
import { getSwapAmountByTxHash, isRunning, isWorkingTime, simulateTxn } from "../../utils/utils";
import { raydiumSwap } from "./raydium/raydiumSwap";
import { pumpfunSwap } from "./pumpfun/pumpfunSwap";
import logger from "../../logs/logger";
import { tokenClose } from "./tokenClose";
import { getCachedSolPrice } from "../sniper/getBlock";

export async function confirmVtxn(txn: VersionedTransaction) {
  const rawTxn = txn.serialize();
  const jitoBundleInstance = new JitoBundleService();
  const txHash = await jitoBundleInstance.sendTransaction(rawTxn);
  // const txRlt = await connection.confirmTransaction(txHash);
  // if (txRlt.value.err) return null;
  const txRlt = await jitoBundleInstance.getTxnStatus(txHash);
  if(!txRlt)
    return null;
  return { txHash };
}

export const swap = async (
  swapParam: SwapParam
): Promise<ISwapHashResponse | null> => {
  try {
    let vTxn;
    let inAmount = 0; // without decimals
    let outAmount = 0; // without decimals
    let price = 0;

    let swapResponse = await pumpfunSwap(swapParam);

    if (swapResponse) {
      vTxn = swapResponse?.vTxn;
      inAmount = swapResponse?.inAmount;
      outAmount = swapResponse?.outAmount;
      price = Number(swapParam.pumpData?.price);
    } else if (!swapParam.is_buy) {
      console.log("[ - ] token is in raydium");
      swapResponse = await raydiumSwap(swapParam);
      if (swapResponse) {
        vTxn = swapResponse?.vTxn;
        inAmount = swapResponse?.inAmount;
        outAmount = swapResponse?.outAmount;
        price = Number(swapResponse?.price);
      }else{
        throw new Error("- failed making raydium swap txn");
      }
    }
    if (!vTxn)
      throw new Error("Can't make raydium swap txn");
    vTxn.sign([wallet]);
    let flag = false;
    if (swapParam.is_buy && isRunning() && isWorkingTime()) flag = true;
    else if (!swapParam.is_buy) flag = true;
    if (flag) {
      await simulateTxn(vTxn);
      const sent_t = Date.now();
      const result = await confirmVtxn(vTxn);
      if (!result) 
        throw new Error("Can't confirm txn");
      const { txHash } = result;
      console.log(`✅ >>> ${swapParam.is_buy ? 'BUY' : 'SELL'} <<< | ${swapParam.mint} | ⏱️ ${Date.now() - sent_t}ms, Sent at ${sent_t} | 🔍 https://solscan.io/tx/${txHash}`);

      // get swap amount and price from the txn hash
      if(swapParam.isSellAll)
        return txHash;

      const swapAmount = await getSwapAmountByTxHash(txHash);
      if(!swapAmount)
        throw new Error("Can't get swap amount")
      let inAmount = 0; // without decimals
      let outAmount = 0; // without decimals
      let price = 0;
      if(swapParam.is_buy) {
        inAmount = swapAmount?.solAmount
        outAmount = swapAmount?.tokenAmount
        price = inAmount / outAmount;
      }else 
      // if(!is_buy && !isSellAll) 
        {
        inAmount = swapAmount?.tokenAmount
        outAmount = swapAmount?.solAmount
        price = outAmount / inAmount;
      }
      price *= getCachedSolPrice();
      return { txHash, price, inAmount, outAmount };
      // return { txHash, price, inAmount, outAmount };
    }
    return null;
  } catch (e: any) {
    console.error('- Error while running swap function', e.message);
    return null;
  }
};
