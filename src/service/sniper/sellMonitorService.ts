import { LiquidityPoolKeys } from "@raydium-io/raydium-sdk";
import { START_TXT, wallet } from "../../config";
import { ITransaction, SniperTxns } from "../../models/SniperTxns";
import { getPumpTokenPriceUSD, getTokenBalance } from "../pumpfun/pumpfun";
import { getWalletTokens } from "../assets/assets";
import { SniperBotConfig } from "../setting/botConfigClass";
import logger from "../../logs/logger";
import { sellTokenSwap } from "../../utils/utils";
import { TOKEN_DECIMALS, TOTAL_SUPPLY } from "../../utils/constants";
import { MarketCapMonitor } from "./mcMonitor";

// const SELL_MORNITOR_CYCLE = SniperBotConfig.getSellIntervalTime();
const SELL_MORNITOR_CYCLE = 10 * 1000;

const tokenSellingStep: Map<string, number> = new Map();
const tokenCreatedTime: Map<string, number> = new Map();

const poolKeyMap: Map<string, LiquidityPoolKeys> = new Map();
export function getPoolKeyMap(mint: string) {
  const poolKey = poolKeyMap.get(mint);
  // console.log("poolKeyMap is", poolKey?.id.toBase58());
  return poolKey;
}
export function setPoolKeyMap(mint: string, poolKey: LiquidityPoolKeys) {
  poolKeyMap.set(mint, poolKey);
  const pid = getPoolKeyMap(mint)?.id;
  // console.log("poolKeyMap is updated", pid);
}

let botSellConfig = SniperBotConfig.getSellConfig();

const tokenMonitorThread2Sell = async (mint: string) => {
  const tokenTxns = await SniperTxns.find({ mint: mint }).sort({ date: -1 });
  const buyTx: ITransaction = tokenTxns.filter((txn) => txn.swap === "BUY")[0];
  const investedPrice_usd = Number(buyTx?.swapPrice_usd);
  const investedAmount = Number(buyTx?.swapAmount) * 10 ** TOKEN_DECIMALS; //3.123412
  if (!investedPrice_usd) return;

  const selling_step = tokenTxns.length - 1;
  tokenSellingStep.set(mint, selling_step);
  const mcMonitor = new MarketCapMonitor(botSellConfig.mcChange.percentValue, botSellConfig.mcChange.duration); // 10% threshold
  
  async function MonitorThread() {
    try {
      const now = Date.now();
      const curTokenAmount = await getTokenBalance(
        // with decimals
        wallet.publicKey.toBase58(),
        mint
      );
      if (curTokenAmount === 0) {
        console.log(` - token amount is 0. ${mint}`);
        tokenSellingStep.delete(mint);
        return;
      }

      if (!tokenCreatedTime.get(mint)) {
        const buyTxn = await SniperTxns.findOne({ mint, swap: "BUY" });
        if (!buyTxn) {
          console.log(` - buy txn not found. ${mint}`);
          tokenSellingStep.delete(mint);
          return;
        }
        tokenCreatedTime.set(mint, buyTxn.txTime);
      }

      const selling_step = tokenSellingStep.get(mint) || 0;
      if (selling_step >= 4) {
        console.log(` - selling step is larger than 4. ${mint}`);
        tokenSellingStep.delete(mint);
        return;
      }

      const { price: currentPrice_usd } = await getPumpTokenPriceUSD(mint);
      const currentMC_usd = currentPrice_usd * TOTAL_SUPPLY;

      // const just_now = Math.floor(now / 1000);
      if(Date.now() % 180000 === 0) 
        logger.info(`________________at ${Date.now()}, ${mint} | Price: ${currentPrice_usd.toFixed(9)}/${investedPrice_usd.toFixed(9)}________________`);

      const shouldSell = mcMonitor.updateMC(currentMC_usd);
      if(shouldSell){
        console.log(` - 💯 sell ${mint} because of MC change is less than setting value, ${Date.now()}`);
        const txHash = await sellTokenSwap(mint, curTokenAmount, true, false);
        
        if (txHash) {
          logger.info(` - sold all ${mint}`);
          tokenSellingStep.delete(mint);
          return;
        };
      }
      // Auto sell tokens if MC < $7K and age > 48h
      const createdTime = tokenCreatedTime.get(mint) || 0;
      if (
        currentMC_usd < 7000 &&
        now - createdTime > 2 * 24 * 60 * 60 * 1000
      ) {
        console.log(` - 💯 sell ${mint} because of MC < $7K and age > 48h`);
        const txHash = await sellTokenSwap(mint, curTokenAmount, true, false);
        if (txHash) {
          logger.info(` - sold all ${mint}`);
          tokenSellingStep.delete(mint);
          return;
        };
      }

      const sellRules = botSellConfig.saleRules;

      const raisePercent = (currentPrice_usd / investedPrice_usd - 1) * 100;
      if (
        raisePercent < 0 &&
        Math.abs(raisePercent) > botSellConfig.lossExitPercent
      ) {
        logger.info(` - 💯 sell cuz low price: ${mint}`);
        const txHash = await sellTokenSwap(mint, curTokenAmount, true, false);
        if (txHash) {
          logger.info(` - sold all ${mint}`);
          tokenSellingStep.delete(mint);
          return;
        };
      }
      const chk_step = tokenSellingStep.get(mint) || 0;
      const sellSumPercent = sellRules.reduce(
        (acc, rule) => acc + rule.percent,
        0
      );
      /*
        step1: 50 %
        step2: 50 %   <------ chk_step
        step3: 0 %  }
        step4: 0 %  } some of this is remainPercent = 0
        */
      if (raisePercent >= sellRules[chk_step].revenue) {
        const sellPercent = sellRules[chk_step].percent;
        let remainPercent = 0;
        for (let i = chk_step + 1; i < 4; i++)
          remainPercent += sellRules[i].percent;

        let sellAmount = 0;
        if (remainPercent === 0 && sellSumPercent === 100)
          sellAmount = curTokenAmount; // sell all in this step
        else
          sellAmount = Math.min(
            (investedAmount * sellPercent) / 100,
            investedAmount
          );

        if (sellAmount === 0) {
          logger.info(` - ${mint} sell amount is 0`);
          tokenSellingStep.delete(mint);
          return;
        }
        logger.info(
          `[ sell ] ${mint} sellstep: ${chk_step + 1}, ${sellPercent}%`
        );
        const isAlert = chk_step === 3 ? true : false;
        const txHash = await sellTokenSwap(mint, sellAmount, isAlert, false);

        if (txHash) {
          tokenSellingStep.set(mint, chk_step + 1);
        }
      }
      setTimeout(MonitorThread, 0);
    } catch (error: any) {
      console.log("[ sellService Interval ]", error);
      setTimeout(MonitorThread, 0);
    }
  }
  MonitorThread();
};

export const sellMonitorService = async () => {
  logger.info(START_TXT.sell);
  async function monitorLoop() {
    try {
      botSellConfig = SniperBotConfig.getSellConfig();
      const tokens = await getWalletTokens(wallet.publicKey);
      await Promise.all(
        tokens.map(async (token) => {
          if (tokenSellingStep.get(token.mint) === undefined && token.amount > 0) {
            tokenMonitorThread2Sell(token.mint);
          }
        })
      );
      setTimeout(monitorLoop, SELL_MORNITOR_CYCLE);
    } catch (error:any) {
      logger.error("[ sellMonitorService ]" + error);
      setTimeout(monitorLoop, SELL_MORNITOR_CYCLE);
    }
  }
  monitorLoop();
};
