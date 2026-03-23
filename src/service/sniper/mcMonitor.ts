interface mcData {
  timestamp: number;
  mc: number;
}

export class MarketCapMonitor {
  private mcHistory: mcData[];
  private readonly changeThreshold: number;
  private readonly timeWindow: number = 5; // 5 seconds in milliseconds

  constructor(changeThresholdPercent: number, duration: number) {
    this.mcHistory = [];
    this.changeThreshold = changeThresholdPercent / 100;
    this.timeWindow = duration;
  }

  updateMC(mc: number): boolean {
    const currentTime = Date.now();
    this.mcHistory.push({ timestamp: currentTime, mc });
    // Clean up old entries
    this.cleanOldEntries(currentTime);

    // Get the oldest marketcap within our time window
    const oldestMC = this.getOldestMC(currentTime);
    if (!oldestMC) return false;
    const mcChange = (mc - oldestMC.mc) / oldestMC.mc;
    if (mcChange >= this.changeThreshold) return false;
    else return true;
  }

  private cleanOldEntries(currentTime: number) {
    this.mcHistory = this.mcHistory.filter(
      (data) => currentTime - data.timestamp < this.timeWindow * 1000
    );
  }

  private getOldestMC(currentTime: number): mcData | null {
    if (this.mcHistory.length === 0) return null;
    const lastOne = this.mcHistory[0];
    if(Math.abs(Math.abs(currentTime - lastOne.timestamp) - this.timeWindow * 1000) > 1000) return null;
    return this.mcHistory[0];
  }
}
