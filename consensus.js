'use strict';
(function (root) {
  function getCore(ctx) {
    if (ctx && ctx.VeloraCore) return ctx.VeloraCore;
    if (typeof require === 'function') return require('./core.js');
    return null;
  }

  function getPA(ctx) {
    if (ctx && ctx.VeloraPriceAction) return ctx.VeloraPriceAction;
    if (typeof require === 'function') return require('./priceAction.js');
    return null;
  }

  function runConsensus({ candles, pair = 'EUR/USD', tf = '5min', auditHistory = [], higherTfCandles = [] }) {
    const Core = getCore(root);
    const PA = getPA(root);
    const closes = candles.map((c) => c.close);
    const last = candles.at(-1);

    const r7 = Core ? Core.rsi(closes, 7) : 50;
    const r14 = Core ? Core.rsi(closes, 14) : 50;
    const r21 = Core ? Core.rsi(closes, 21) : 50;
    const rsiAvg = (r7 + r14 + r21) / 3;

    const macd = Core ? Core.macd(closes) : { hist: 0 };
    const dmi = Core ? Core.dmi(candles, 14) : { adx: 20, pdi: 50, mdi: 50 };
    const bb = Core ? Core.bollinger(closes, 20, 2) : null;
    const pa = PA ? PA.detectPriceActionPatterns(candles) : { score: 0, summary: 'N/A' };

    let techScore = 0;
    if (Core && closes.length >= 20) {
      const e9 = Core.ema(closes, Math.min(9, closes.length)).at(-1) ?? last.close;
      const e21 = Core.ema(closes, Math.min(21, closes.length)).at(-1) ?? last.close;
      const e50 = Core.ema(closes, Math.min(50, closes.length)).at(-1) ?? last.close;
      techScore += last.close >= e9 ? 8 : -8;
      techScore += e9 >= e21 ? 10 : -10;
      techScore += last.close >= e50 ? 10 : -10;
    }
    if (rsiAvg <= 32) techScore += 12;
    else if (rsiAvg >= 68) techScore -= 12;
    techScore += macd.hist > 0 ? 8 : (macd.hist < 0 ? -8 : 0);
    if (dmi.adx >= 20) techScore += dmi.pdi >= dmi.mdi ? 8 : -8;
    if (bb) {
      if (last.close <= bb.lower) techScore += 6;
      else if (last.close >= bb.upper) techScore -= 6;
    }

    let htfScore = 0;
    if (Array.isArray(higherTfCandles) && higherTfCandles.length) {
      const scores = higherTfCandles.map((hc) => {
        if (!Array.isArray(hc) || hc.length < 10) return 0;
        const cCloses = hc.map((x) => x.close);
        const ema10 = Core ? (Core.ema(cCloses, Math.min(10, cCloses.length)).at(-1) ?? cCloses.at(-1)) : cCloses.at(-1);
        return cCloses.at(-1) >= ema10 ? 18 : -18;
      });
      htfScore = scores.reduce((a, b) => a + b, 0) / scores.length;
    }

    const scoped = (auditHistory || []).filter((x) => x.pair === pair && x.tf === tf && x.status && x.status !== 'PENDIENTE');
    const wins = scoped.filter((x) => x.status === 'ACIERTO').length;
    const losses = scoped.filter((x) => x.status === 'FALLO').length;
    const histBonus = (wins + losses >= 4) ? ((wins / (wins + losses)) - 0.5) * 24 : 0;

    const totalScore = Math.round(techScore * 0.45 + pa.score * 0.35 + htfScore * 0.2 + histBonus);
    const threshold = 24;
    let decision = 'ESPERAR';
    if (totalScore >= threshold) decision = 'COMPRA';
    else if (totalScore <= -threshold) decision = 'VENTA';

    const confidence = Math.min(95, Math.max(12, Math.round(50 + Math.min(45, Math.abs(totalScore) * 1.1))));
    const attractiveness = Math.round(confidence + Math.abs(pa.score) * 0.4 + (dmi.adx >= 20 ? 10 : 0) + histBonus * 0.5);

    return {
      decision,
      confidence,
      attractiveness,
      score: totalScore,
      threshold,
      rsiAvg,
      pa,
      adx: dmi.adx,
      htfScore,
      summary: `${pa.summary} • RSI(7/14/21) ${rsiAvg.toFixed(1)} • ADX ${dmi.adx.toFixed(0)} • HTF ${htfScore >= 0 ? '+' : ''}${htfScore.toFixed(0)}`
    };
  }

  root.VeloraConsensus = { runConsensus };
  if (typeof module !== 'undefined' && module.exports) module.exports = { runConsensus };
})(typeof globalThis !== 'undefined' ? globalThis : this);
