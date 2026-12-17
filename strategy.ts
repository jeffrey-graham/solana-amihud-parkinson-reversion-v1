// Amihud Illiquidity-Surge & Parkinson-Range Asymmetric Microstructure Pressure Reversion Engine
// Pure erasable TypeScript for Node 22 (zero external dependencies, strictly deterministic & causal).

import {
  BPS,
  USDC_RAW,
  type BarsState,
  type Batch,
  type OrderInput,
} from './vendor/makefun-bars.ts';

export interface StrategyConfig {
  /** Strictly prior lookback bars [t-L .. t-1] for Parkinson vol, Amihud median, and equilibrium. */
  lookbackBars: number;
  /** Minimum history bars before emitting organic signals. */
  minHistoryBars: number;
  /** Minimum downward single-bar Parkinson z-score shock (triggers when zBar <= -zShockMin). */
  zShockMin: number;
  /** Minimum downward equilibrium dislocation z-score (triggers when zEq <= -zEqMin). */
  zEqMin: number;
  /** Minimum causal Amihud illiquidity impact surge vs prior rolling median. */
  amihudSurgeMin: number;
  /** Minimum cross-asset synchronized downside breadth fraction (share of symbols with zBar <= -breadthZBar). */
  minBreadthDown: number;
  /** Bar z-score cutoff used to measure cross-asset downside breadth synchronization. */
  breadthZBar: number;
  /** Minimum universe-average downward Parkinson shock (triggers when meanZBar <= -meanZMin). */
  meanZMin: number;
  /** Reject persistent orderly downtrends when prior trend z-score <= -bleedTrendMax. */
  bleedTrendMax: number;
  /** Minimum harmonized AMM pool depth (USDC) to avoid concentrated-liquidity vacuum pools. */
  minPoolDepthUsdc: number;
  /** Minimum ratio of current depth to prior rolling median depth (guards against tick-range exit). */
  minDepthRatio: number;
  /** Maximum one-way AMM constant-product impact budget (bps) for position sizing. */
  maxImpactBps: number;
  /** Conservative expected reversion capture fraction of measured price dislocation. */
  reversionCaptureFrac: number;
  /** Minimum expected snapback multiple of round-trip friction (fees + slippage + AMM impact). */
  costHurdleMult: number;
  /** Explicit minimum expected snapback floor (bps) to clear elevated fee regimes (2x/3x). */
  costHurdleFloorBps: number;
  /** Inverse-Parkinson risk-parity target hourly volatility contribution per position (decimal). */
  targetPosVol: number;
  /** Maximum single-symbol weight fraction of equity (bounded by caps.max_weight_bps). */
  maxWeightFrac: number;
  /** Maximum simultaneous open organic positions. */
  maxOpenPositions: number;
  /** Take-profit multiple of entry prior Parkinson sigma. */
  tpSigmaMult: number;
  /** Minimum take-profit target (bps) above entry. */
  minTpBps: number;
  /** Hard catastrophe stop multiple of entry prior Parkinson sigma. */
  stopSigmaMult: number;
  /** Minimum catastrophe stop distance (bps) below entry. */
  minStopBps: number;
  /** Base hold horizon in completed hours (1 = exit at fill bar close -> fills at next open). */
  baseHoldHours: number;
  /** Maximum extended hold hours when hour-1 bounce is constructive. */
  maxHoldHours: number;
  /** Minimum return (bps) at baseHoldHours to qualify for 1-hour convex bounce extension. */
  extendMinRetBps: number;
  /** Minimum bar CLV at baseHoldHours to qualify for bounce extension. */
  extendMinClv: number;
  /** Equilibrium z-score reversion level at which profitable positions harvest early. */
  exitZeqLevel: number;
  /** Minimum profit (bps) required to harvest early on equilibrium reversion. */
  minRevertProfitBps: number;
  /** Post-loss per-symbol cooldown bars to avoid repeated knife-catching in cascades. */
  lossCooldownBars: number;
  /** Equity drawdown threshold where position sizing starts throttling linearly. */
  ddThrottleStart: number;
  /** Equity drawdown threshold where new organic entries halt. */
  ddHalt: number;
  /** Max slippage tolerance (bps) for organic entries. */
  entryMaxSlippageBps: number;
  /** Max slippage tolerance (bps) for exits so stops/time-decays fill reliably. */
  exitMaxSlippageBps: number;
  /** Target minimum confirmed fills for compliance pacing safeguard. */
  complianceMinFills: number;
  /** Scored bar index at which low-cost compliance pacing activates if organic fills lag. */
  complianceStartBar: number;
  /** Small notional (USDC) used only if compliance pacing backstop is needed. */
  complianceNotionalUsdc: number;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  lookbackBars: 18,
  minHistoryBars: 10,
  zShockMin: 3.2,
  zEqMin: 1.15,
  amihudSurgeMin: 3.0,
  minBreadthDown: 0.50,
  breadthZBar: 1.0,
  meanZMin: 1.25,
  bleedTrendMax: 1.9,
  minPoolDepthUsdc: 300_000,
  minDepthRatio: 0.55,
  maxImpactBps: 20,
  reversionCaptureFrac: 0.50,
  costHurdleMult: 1.8,
  costHurdleFloorBps: 110,
  targetPosVol: 0.0018,
  maxWeightFrac: 0.24,
  maxOpenPositions: 6,
  tpSigmaMult: 2.2,
  minTpBps: 80,
  stopSigmaMult: 2.8,
  minStopBps: 130,
  baseHoldHours: 1,
  maxHoldHours: 1,
  extendMinRetBps: 35,
  extendMinClv: 0.35,
  exitZeqLevel: -0.15,
  minRevertProfitBps: 50,
  lossCooldownBars: 0,
  ddThrottleStart: 0.04,
  ddHalt: 0.12,
  entryMaxSlippageBps: 110,
  exitMaxSlippageBps: 300,
  complianceMinFills: 8,
  complianceStartBar: 56,
  complianceNotionalUsdc: 25,
};

interface BarRecord {
  seq: number;
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
  effDepthO: number;
  effDepthC: number;
  amihud: number;
}

interface OpenLot {
  symbol: string;
  entryPrice: number;
  entrySeq: number;
  entrySigmaP: number;
  entryEqPrice: number;
  peakClose: number;
  isCompliance: boolean;
}

interface Candidate {
  symbol: string;
  score: number;
  sigmaP: number;
  eqPrice: number;
  expectedBounceBps: number;
  effDepthC: number;
  desiredUsdc: number;
}

const FOUR_LN2 = 4.0 * Math.LN2;
const SIGMA_FLOOR = 0.0015;
const MAX_HISTORY = 48;

function clampSlipBps(bps: number): number {
  return Math.max(0, Math.min(10_000, Math.round(bps)));
}

function harmonizedDepthUsdc(depths: readonly string[]): number {
  let invSum = 0;
  for (let i = 0; i < depths.length; i++) {
    const d = Number(depths[i]) / Number(USDC_RAW);
    if (!Number.isFinite(d) || d <= 0) return 0;
    invSum += 1.0 / d;
  }
  return invSum > 0 ? 1.0 / invSum : 0;
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

export class AmihudParkinsonReversionBot {
  readonly cfg: StrategyConfig;
  private readonly history = new Map<string, BarRecord[]>();
  private readonly openLots = new Map<string, OpenLot>();
  private readonly cooldownUntil = new Map<string, number>();
  private readonly pendingBuyMeta = new Map<
    string,
    { sigmaP: number; eqPrice: number; isCompliance: boolean }
  >();
  private readonly priceScaleDiv = new Map<string, number>();
  private readonly qtyScaleDiv = new Map<string, number>();
  private peakEquity = 0;
  private confirmedFills = 0;
  private quoteScaleDiv = 1e6;
  private initialized = false;

  constructor(overrides: Partial<StrategyConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...overrides };
  }

  onHello(state: BarsState): void {
    this.initialized = true;
    this.quoteScaleDiv = 10 ** state.hello.capital.quote_scale;
    this.peakEquity = Number(state.equity) / this.quoteScaleDiv;
    this.priceScaleDiv.clear();
    this.qtyScaleDiv.clear();
    for (const s of state.hello.symbols) {
      this.priceScaleDiv.set(s.symbol, 10 ** s.price_scale);
      this.qtyScaleDiv.set(s.symbol, 10 ** s.qty_scale);
    }
  }

  private ensureInit(state: BarsState): void {
    if (!this.initialized) this.onHello(state);
  }

  private ingestFills(state: BarsState, batch: Batch): void {
    for (const f of batch.fills) {
      if (f.status !== 'filled') {
        if (f.side === 'buy') this.pendingBuyMeta.delete(f.symbol);
        continue;
      }
      this.confirmedFills++;
      const pDiv = this.priceScaleDiv.get(f.symbol) ?? 1;
      const fillPrice = Number(f.price) / pDiv;
      if (f.side === 'buy') {
        const meta = this.pendingBuyMeta.get(f.symbol);
        this.pendingBuyMeta.delete(f.symbol);
        const existing = this.openLots.get(f.symbol);
        if (!existing) {
          this.openLots.set(f.symbol, {
            symbol: f.symbol,
            entryPrice: fillPrice,
            entrySeq: batch.seq,
            entrySigmaP: meta?.sigmaP ?? 0.006,
            entryEqPrice: meta?.eqPrice ?? fillPrice,
            peakClose: fillPrice,
            isCompliance: meta?.isCompliance ?? false,
          });
        } else {
          existing.entryPrice = 0.5 * (existing.entryPrice + fillPrice);
          existing.peakClose = Math.max(existing.peakClose, fillPrice);
        }
      } else if (f.side === 'sell') {
        const lot = this.openLots.get(f.symbol);
        if (lot && !lot.isCompliance && fillPrice < lot.entryPrice && this.cfg.lossCooldownBars > 0) {
          this.cooldownUntil.set(f.symbol, batch.seq + this.cfg.lossCooldownBars);
        }
        const pos = state.positions.get(f.symbol);
        if (!pos || pos.qty === 0n) {
          this.openLots.delete(f.symbol);
        }
      }
    }
    for (const sym of [...this.openLots.keys()]) {
      const pos = state.positions.get(sym);
      if (!pos || pos.qty === 0n) this.openLots.delete(sym);
    }
  }

  private ingestBars(batch: Batch): Set<string> {
    const updated = new Set<string>();
    for (const b of batch.bars) {
      const pDiv = this.priceScaleDiv.get(b.symbol);
      const qDiv = this.qtyScaleDiv.get(b.symbol);
      if (pDiv === undefined || qDiv === undefined) continue;
      const o = Number(b.o) / pDiv;
      const h = Number(b.h) / pDiv;
      const l = Number(b.l) / pDiv;
      const c = Number(b.c) / pDiv;
      if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
      const effDepthO = harmonizedDepthUsdc(b.o_depth);
      const effDepthC = harmonizedDepthUsdc(b.c_depth);
      const v = b.v !== null ? Number(b.v) / qDiv : null;

      let hist = this.history.get(b.symbol);
      if (!hist) {
        hist = [];
        this.history.set(b.symbol, hist);
      }
      const prev = hist.length > 0 ? hist[hist.length - 1] : undefined;
      const absRet = prev && prev.c > 0 ? Math.abs(Math.log(c / prev.c)) : Math.abs(Math.log(c / o));
      let amihud = 0;
      if (v !== null && v > 0) {
        const dollarVol = v * c;
        amihud = dollarVol > 0 ? absRet / dollarVol : 0;
      } else {
        amihud = effDepthC > 0 ? absRet / effDepthC : 0;
      }

      hist.push({ seq: batch.seq, t: b.t, o, h, l, c, v, effDepthO, effDepthC, amihud });
      if (hist.length > MAX_HISTORY) hist.shift();
      updated.add(b.symbol);

      const lot = this.openLots.get(b.symbol);
      if (lot && c > lot.peakClose) lot.peakClose = c;
    }
    return updated;
  }

  private computePriorStats(hist: readonly BarRecord[]): {
    sigmaP: number;
    eqPrice: number;
    rBar: number;
    zBar: number;
    zEq: number;
    trendZ: number;
    amihudSurge: number;
    depthRatio: number;
    clv: number;
    lowerWick: number;
  } | null {
    const n = hist.length;
    const minHist = Math.max(4, Math.round(this.cfg.minHistoryBars));
    if (n < minHist + 1) return null;
    const cur = hist[n - 1]!;
    const prev = hist[n - 2]!;
    // Strictly prior window: [start .. n - 2] (NEVER includes current bar n - 1)
    const lookback = Math.max(minHist, Math.round(this.cfg.lookbackBars));
    const start = Math.max(0, n - 1 - lookback);
    const m = n - 1 - start;
    if (m < minHist) return null;

    let parkVarSum = 0;
    let logCloseSum = 0;
    const priorAmihud: number[] = [];
    const priorDepths: number[] = [];
    for (let j = start; j < n - 1; j++) {
      const bj = hist[j]!;
      const hl = bj.h >= bj.l && bj.l > 0 ? Math.log(bj.h / bj.l) : 0;
      parkVarSum += (hl * hl) / FOUR_LN2;
      logCloseSum += Math.log(bj.c);
      priorAmihud.push(bj.amihud);
      priorDepths.push(bj.effDepthC);
    }

    const sigmaP = Math.max(SIGMA_FLOOR, Math.sqrt(parkVarSum / m));
    const eqPrice = Math.exp(logCloseSum / m);
    const rBar = Math.log(cur.c / prev.c);
    const zBar = rBar / sigmaP;
    const zEq = Math.log(cur.c / eqPrice) / (sigmaP * Math.sqrt(m * 0.5));

    const firstPrior = hist[start]!;
    const trendZ =
      m > 1 ? Math.log(prev.c / firstPrior.c) / (sigmaP * Math.sqrt(m - 1)) : 0;

    const medAmihud = medianOf(priorAmihud);
    const amihudSurge = medAmihud > 1e-18 ? cur.amihud / medAmihud : 1.0;

    const medDepth = medianOf(priorDepths);
    const depthRatio = medDepth > 0 ? cur.effDepthC / medDepth : 1.0;

    const rng = cur.h - cur.l;
    const clv = rng > 0 ? (2.0 * cur.c - cur.h - cur.l) / rng : 0;
    const lowerWick = rng > 0 ? (Math.min(cur.o, cur.c) - cur.l) / rng : 0;

    return { sigmaP, eqPrice, rBar, zBar, zEq, trendZ, amihudSurge, depthRatio, clv, lowerWick };
  }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    this.ensureInit(state);
    this.ingestFills(state, batch);
    const updatedSymbols = this.ingestBars(batch);

    const eqUsdc = Number(state.equity) / this.quoteScaleDiv;
    if (eqUsdc > this.peakEquity) this.peakEquity = eqUsdc;
    const dd = this.peakEquity > 0 ? (this.peakEquity - eqUsdc) / this.peakEquity : 0;

    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_bar;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const feeBps = state.hello.fees.fee_bps;
    const slipBps = state.hello.fees.slippage_bps;
    const entrySlip = clampSlipBps(this.cfg.entryMaxSlippageBps);
    const exitSlip = clampSlipBps(this.cfg.exitMaxSlippageBps);

    // Step 1: Strictly prior stats & cross-asset breadth synchronization
    const statsBySym = new Map<string, NonNullable<ReturnType<AmihudParkinsonReversionBot['computePriorStats']>>>();
    let breadthCount = 0;
    let downCount = 0;
    let zBarSum = 0;
    for (const s of state.hello.symbols) {
      const sym = s.symbol;
      if (!updatedSymbols.has(sym)) continue;
      const hist = this.history.get(sym);
      if (!hist) continue;
      const st = this.computePriorStats(hist);
      if (!st) continue;
      statsBySym.set(sym, st);
      breadthCount++;
      zBarSum += st.zBar;
      if (st.zBar <= -this.cfg.breadthZBar) downCount++;
    }
    const breadthDown = breadthCount > 0 ? downCount / breadthCount : 0;
    const meanZBar = breadthCount > 0 ? zBarSum / breadthCount : 0;

    // Step 2: Convex asymmetric harvesting & time-decay exits
    const exitingSymbols = new Set<string>();
    for (const [sym, pos] of state.positions) {
      if (pos.qty <= 0n) continue;
      if (!updatedSymbols.has(sym)) continue;
      if (orders.length >= maxOrders) break;

      const hist = this.history.get(sym);
      const cur = hist && hist.length > 0 ? hist[hist.length - 1] : undefined;
      if (!cur) continue;

      const lot = this.openLots.get(sym);
      const entryPrice = lot ? lot.entryPrice : cur.c;
      const entrySigma = lot ? lot.entrySigmaP : 0.006;
      const hoursHeld = lot ? batch.seq - lot.entrySeq + 1 : 1;
      const retBps = entryPrice > 0 ? ((cur.c / entryPrice) - 1.0) * 10_000 : 0;

      const tpBps = Math.max(this.cfg.minTpBps, this.cfg.tpSigmaMult * entrySigma * 10_000);
      const stopBps = Math.max(this.cfg.minStopBps, this.cfg.stopSigmaMult * entrySigma * 10_000);
      const st = statsBySym.get(sym);
      const barRng = cur.h - cur.l;
      const curClv = barRng > 0 ? (2.0 * cur.c - cur.h - cur.l) / barRng : 0;

      let shouldExit = false;
      if (lot?.isCompliance) {
        shouldExit = hoursHeld >= 1;
      } else if (retBps >= tpBps) {
        shouldExit = true;
      } else if (retBps <= -stopBps) {
        shouldExit = true;
      } else if (st && st.zEq >= this.cfg.exitZeqLevel && retBps >= this.cfg.minRevertProfitBps) {
        shouldExit = true;
      } else if (hoursHeld >= this.cfg.maxHoldHours) {
        shouldExit = true;
      } else if (hoursHeld >= this.cfg.baseHoldHours) {
        const constructive = retBps >= this.cfg.extendMinRetBps && curClv >= this.cfg.extendMinClv;
        if (!constructive) shouldExit = true;
      }

      if (shouldExit && cur.effDepthC < 50_000 && retBps > -stopBps && hoursHeld < this.cfg.maxHoldHours + 2) {
        shouldExit = false;
      }

      if (shouldExit) {
        orders.push({
          side: 'sell',
          symbol: sym,
          qty: pos.qty,
          max_slippage_bps: exitSlip,
        });
        exitingSymbols.add(sym);
      }
    }

    // Step 3: Drawdown governor
    let ddScale = 1.0;
    if (dd >= this.cfg.ddHalt) {
      ddScale = 0.0;
    } else if (dd > this.cfg.ddThrottleStart) {
      const span = Math.max(1e-6, this.cfg.ddHalt - this.cfg.ddThrottleStart);
      ddScale = Math.max(0.25, 1.0 - 0.75 * ((dd - this.cfg.ddThrottleStart) / span));
    }

    const currentOpenCount = state.positions.size;
    const capOpen = Math.min(Math.round(this.cfg.maxOpenPositions), state.hello.caps.max_open_positions);
    let slotsLeft = Math.max(0, capOpen - currentOpenCount);
    let cashLeft = state.cash;
    const boughtThisBar = new Set<string>();

    // Step 4: Screen & proportionally allocate across synchronized Amihud-Parkinson liquidity-vacuum candidates
    if (
      ddScale > 0 &&
      slotsLeft > 0 &&
      breadthDown >= this.cfg.minBreadthDown &&
      meanZBar <= -this.cfg.meanZMin &&
      orders.length < maxOrders
    ) {
      const candidates: Candidate[] = [];
      const baseRtBps = 2 * (feeBps + slipBps);
      const maxWeightBps = BigInt(
        Math.min(
          state.hello.caps.max_weight_bps - 25,
          Math.floor(this.cfg.maxWeightFrac * 10_000),
        ),
      );
      const maxWeightUsdc = Number((maxWeightBps * state.equity) / BPS) / this.quoteScaleDiv;

      for (const s of state.hello.symbols) {
        const sym = s.symbol;
        if (state.positions.has(sym) || exitingSymbols.has(sym)) continue;
        const cool = this.cooldownUntil.get(sym) ?? -1;
        if (batch.seq < cool) continue;

        const st = statsBySym.get(sym);
        const hist = this.history.get(sym);
        if (!st || !hist || hist.length === 0) continue;
        const cur = hist[hist.length - 1]!;

        if (cur.effDepthC < this.cfg.minPoolDepthUsdc) continue;
        if (st.depthRatio < this.cfg.minDepthRatio) continue;
        if (st.zBar > -this.cfg.zShockMin) continue;
        if (st.zEq > -this.cfg.zEqMin) continue;
        if (st.amihudSurge < this.cfg.amihudSurgeMin) continue;
        if (st.trendZ <= -this.cfg.bleedTrendMax) continue;

        const eqGapBps = ((st.eqPrice / cur.c) - 1.0) * 10_000;
        const shockDropBps = Math.max(0, -st.rBar * 10_000);
        const actualDislocBps = Math.max(eqGapBps, shockDropBps);
        const expectedBounceBps = this.cfg.reversionCaptureFrac * actualDislocBps;

        const minRequiredBps = Math.max(
          this.cfg.costHurdleFloorBps,
          this.cfg.costHurdleMult * baseRtBps,
        );
        if (expectedBounceBps < minRequiredBps) continue;

        const score =
          (-st.zBar) * 0.40 +
          (-st.zEq) * 0.35 +
          Math.min(3.0, Math.log1p(st.amihudSurge)) * 0.25 +
          Math.max(0, st.lowerWick) * 0.30;

        // Individual risk-parity & AMM-impact-optimal desired notional
        const rpWeight = Math.min(this.cfg.maxWeightFrac, this.cfg.targetPosVol / st.sigmaP);
        const convScale = Math.min(1.25, Math.max(0.80, 0.72 + 0.14 * score));
        const rpUsdc = eqUsdc * rpWeight * convScale * ddScale;
        const impactBudgetUsdc = cur.effDepthC * (this.cfg.maxImpactBps / 10_000);
        const netEdgeBps = Math.max(0, expectedBounceBps - baseRtBps);
        const ammOptimalUsdc = cur.effDepthC * (netEdgeBps / 40_000);
        const roomUsdc = Number(state.weightRoom(sym)) / this.quoteScaleDiv;
        const desiredUsdc = Math.min(rpUsdc, impactBudgetUsdc, ammOptimalUsdc, maxWeightUsdc, roomUsdc);

        if (desiredUsdc * this.quoteScaleDiv < Number(minNotional)) continue;

        candidates.push({
          symbol: sym,
          score,
          sigmaP: st.sigmaP,
          eqPrice: st.eqPrice,
          expectedBounceBps,
          effDepthC: cur.effDepthC,
          desiredUsdc,
        });
      }

      candidates.sort((a, b) =>
        b.score !== a.score ? b.score - a.score : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0,
      );
      const maxTake = Math.min(candidates.length, slotsLeft, maxOrders - orders.length);
      const selected = candidates.slice(0, maxTake);

      // Proportional basket scaling when simultaneous candidates exceed available cash:
      // spreads notional evenly across pools, reducing quadratic AMM impact and improving asset diversification
      const cashLeftUsdc = Number(cashLeft) / this.quoteScaleDiv;
      const totalDesired = selected.reduce((acc, c) => acc + c.desiredUsdc, 0);
      const basketScale = totalDesired > cashLeftUsdc && totalDesired > 0 ? cashLeftUsdc / totalDesired : 1.0;
      const maxWeightNotional = (maxWeightBps * state.equity) / BPS;

      for (const cand of selected) {
        if (slotsLeft <= 0 || orders.length >= maxOrders) break;
        if (cashLeft < minNotional) break;

        let notional = BigInt(Math.floor(cand.desiredUsdc * basketScale * this.quoteScaleDiv));
        const room = state.weightRoom(cand.symbol);
        if (notional > maxWeightNotional) notional = maxWeightNotional;
        if (notional > room) notional = room;
        if (notional > cashLeft) notional = cashLeft;
        if (notional < minNotional) continue;

        const impactBps = Number(state.impactBps(cand.symbol, notional) ?? 0n);
        const totalRtBps = baseRtBps + 2 * impactBps;
        if (cand.expectedBounceBps < Math.max(this.cfg.costHurdleFloorBps, this.cfg.costHurdleMult * totalRtBps)) {
          continue;
        }

        orders.push({
          side: 'buy',
          symbol: cand.symbol,
          notional_quote_units: notional,
          max_slippage_bps: entrySlip,
        });
        this.pendingBuyMeta.set(cand.symbol, {
          sigmaP: cand.sigmaP,
          eqPrice: cand.eqPrice,
          isCompliance: false,
        });
        boughtThisBar.add(cand.symbol);
        cashLeft -= notional;
        slotsLeft--;
      }
    }

    // Step 5: Strictly confirmed batch.fills-driven compliance pacing backstop
    const scoredElapsed = batch.seq - state.warmupBars;
    const projectedFills = this.confirmedFills + state.positions.size + orders.length;
    if (
      scoredElapsed >= this.cfg.complianceStartBar &&
      projectedFills < this.cfg.complianceMinFills &&
      slotsLeft > 0 &&
      orders.length < maxOrders
    ) {
      const deficit = this.cfg.complianceMinFills - projectedFills;
      const neededBuys = Math.min(2, Math.ceil(deficit / 2), slotsLeft, maxOrders - orders.length);
      const poolRanked: Array<{ symbol: string; depth: number }> = [];
      for (const s of state.hello.symbols) {
        if (state.positions.has(s.symbol) || exitingSymbols.has(s.symbol) || boughtThisBar.has(s.symbol)) continue;
        if (!updatedSymbols.has(s.symbol)) continue;
        const hist = this.history.get(s.symbol);
        const cur = hist && hist.length > 0 ? hist[hist.length - 1] : undefined;
        if (!cur || cur.effDepthC < this.cfg.minPoolDepthUsdc) continue;
        poolRanked.push({ symbol: s.symbol, depth: cur.effDepthC });
      }
      poolRanked.sort((a, b) =>
        b.depth !== a.depth ? b.depth - a.depth : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0,
      );

      for (let i = 0; i < Math.min(neededBuys, poolRanked.length); i++) {
        const sym = poolRanked[i]!.symbol;
        let notional = BigInt(Math.floor(this.cfg.complianceNotionalUsdc * this.quoteScaleDiv));
        const room = state.weightRoom(sym);
        if (notional > room) notional = room;
        if (notional > cashLeft) notional = cashLeft;
        if (notional < minNotional) continue;
        orders.push({
          side: 'buy',
          symbol: sym,
          notional_quote_units: notional,
          max_slippage_bps: exitSlip,
        });
        this.pendingBuyMeta.set(sym, {
          sigmaP: 0.006,
          eqPrice: 0,
          isCompliance: true,
        });
        cashLeft -= notional;
        slotsLeft--;
      }
    }

    return orders;
  }
}
