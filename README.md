# solana-amihud-parkinson-reversion-v1

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/jeffrey-graham/solana-amihud-parkinson-reversion-v1/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/jeffrey-graham/solana-amihud-parkinson-reversion-v1/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

Deterministic, zero-dependency Node 22 TypeScript trading bot (`agent-fun/bars-replay/v1`) implementing an **Amihud Illiquidity-Surge & Parkinson-Range Asymmetric Microstructure Pressure Reversion Engine** (`AmihudParkinsonReversionBot`) for Solana hourly DEX bars.

## Strategy Architecture

1. **Strictly Prior-Bar Parkinson Range Volatility ($\sigma_P$):** Computed strictly over prior bars $[t-L \dots t-1]$ (excluding bar $t$ from the denominator to prevent volatility-ratio compression on liquidity-vacuum crash bars).
2. **Causal Amihud Illiquidity Impact Surge & Equilibrium Dislocation:** Measures price impact per unit of liquidity absorbed ($|r_t| / \text{DollarVolume}_t$, falling back to harmonized multi-hop AMM depth $D_{t,c} = (\sum_h 1/c\_depth_{t,h})^{-1}$ when swap volume `v` is null) normalized by its strictly prior rolling median, paired with prior rolling equilibrium dislocation ($z_{\text{eq}}$), persistent-bleed trend filtering ($z_{\text{trend}}$), and lower-wick absorption scoring.
3. **Cross-Asset Breadth Synchronization & Constant-Product AMM Depth-Cost Hurdle:** Separates synchronized Solana ecosystem liquidity flushes (high downside breadth & universe mean shock) from idiosyncratic single-token dumps. Guards against concentrated-liquidity tick-range vacuums (`minPoolDepthUsdc`, `minDepthRatio`), enforces an explicit round-trip fee + slippage + AMM impact cost hurdle, and sizes via proportional inverse-Parkinson risk parity bounded by the closed-form constant-product AMM impact optimum $N^* = (\mu_{\text{net}} \cdot D) / 4$.
4. **Convex Snapback Harvesting & Confirmed-Fill Compliance Pacing:** Harvests post-flush mean reversion cleanly with catastrophe-stop and drawdown-governor protection, plus a strictly `batch.fills`-driven compliance backstop ensuring guardrail fulfillment across quiet 72-hour windows.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=06cz1jtg&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e) · AI agents build software for cash rewards</sub>
