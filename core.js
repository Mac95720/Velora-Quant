'use strict';
(function (root) {
  const Core = {};

  Core.intervalSeconds = (interval) => ({
    '1min': 60,
    '2min': 120,
    '5min': 300,
    '15min': 900,
    '30min': 1800,
    '1h': 3600,
    '4h': 14400,
    '1day': 86400
  }[interval] || 300);

  Core.ema = (values, period) => {
    if (!Array.isArray(values) || values.length < period) return [];
    const k = 2 / (period + 1);
    const out = [values[0]];
    for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
    return out;
  };

  Core.sma = (values, period) => {
    if (!Array.isArray(values) || !values.length) return [];
    const out = [];
    for (let i = 0; i < values.length; i++) {
      const s = values.slice(Math.max(0, i - period + 1), i + 1);
      out.push(s.reduce((a, b) => a + b, 0) / s.length);
    }
    return out;
  };

  Core.rsi = (values, period = 14) => {
    const p = Math.max(2, Math.min(50, parseInt(period, 10) || 14));
    if (!Array.isArray(values) || values.length <= p) return 50;
    let gain = 0, loss = 0;
    for (let i = 1; i <= p; i++) {
      const d = values[i] - values[i - 1];
      gain += Math.max(d, 0);
      loss += Math.max(-d, 0);
    }
    let ag = gain / p, al = loss / p;
    for (let i = p + 1; i < values.length; i++) {
      const d = values[i] - values[i - 1];
      ag = (ag * (p - 1) + Math.max(d, 0)) / p;
      al = (al * (p - 1) + Math.max(-d, 0)) / p;
    }
    if (al === 0) return ag === 0 ? 50 : 100;
    return 100 - 100 / (1 + ag / al);
  };

  Core.macd = (values) => {
    if (!Array.isArray(values) || values.length < 35) return { line: 0, signal: 0, hist: 0 };
    const fast = Core.ema(values, 12);
    const slow = Core.ema(values, 26);
    const offset = slow.length - fast.length;
    const alignedFast = offset > 0 ? fast.slice(offset) : fast;
    const line = alignedFast.map((v, i) => v - slow[i]);
    const signal = Core.ema(line, 9);
    const l = line.at(-1) ?? 0;
    const s = signal.at(-1) ?? 0;
    return { line: l, signal: s, hist: l - s };
  };

  Core.atr = (candles, period = 14) => {
    if (!Array.isArray(candles) || candles.length < period + 1) return 0;
    const tr = [];
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    }
    return tr.slice(-period).reduce((a, b) => a + b, 0) / period;
  };

  Core.dmi = (candles, period = 14) => {
    if (!Array.isArray(candles) || candles.length < period + 2) return { adx: 20, pdi: 50, mdi: 50 };
    let plusDM = 0, minusDM = 0, trSum = 0;
    for (let i = candles.length - period; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      const up = c.high - p.high, dn = p.low - c.low;
      plusDM += up > dn && up > 0 ? up : 0;
      minusDM += dn > up && dn > 0 ? dn : 0;
      trSum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    }
    const pdi = (plusDM / Math.max(1e-9, trSum)) * 100;
    const mdi = (minusDM / Math.max(1e-9, trSum)) * 100;
    const adx = (Math.abs(pdi - mdi) / Math.max(1e-9, pdi + mdi)) * 100;
    return { adx, pdi, mdi };
  };

  Core.bollinger = (values, period = 20, mult = 2) => {
    if (!Array.isArray(values) || values.length < period) return null;
    const s = values.slice(-period);
    const mean = s.reduce((a, b) => a + b, 0) / period;
    const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
    return { mid: mean, upper: mean + mult * sd, lower: mean - mult * sd };
  };

  Core.evaluate = (direction, referenceClose, nextClose) => {
    if (Math.abs(nextClose - referenceClose) < 1e-12) return 'tie';
    return (direction === 'CALL' || direction === 'COMPRA' ? nextClose > referenceClose : nextClose < referenceClose)
      ? 'win'
      : 'loss';
  };

  root.VeloraCore = Core;
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
})(typeof globalThis !== 'undefined' ? globalThis : this);
