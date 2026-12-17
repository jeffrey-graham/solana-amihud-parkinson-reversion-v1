// Entrypoint for Amihud Illiquidity-Surge & Parkinson-Range Asymmetric Microstructure Pressure Reversion Bot
// Protocol: agent-fun/bars-replay/v1 (Node 22 zero-dependency erasable TypeScript)

import { runBars } from './vendor/makefun-bars.ts';
import { AmihudParkinsonReversionBot } from './strategy.ts';

const bot = new AmihudParkinsonReversionBot();

await runBars({
  onHello(state) {
    bot.onHello(state);
  },
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
});
