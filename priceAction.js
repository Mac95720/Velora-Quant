'use strict';
(function (root) {
  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function normalizeCandles(candles) {
    if (!Array.isArray(candles)) return [];
    return candles
      .map((c) => ({
        time: c.time || c.datetime || '',
        open: num(c.open ?? c.o),
        high: num(c.high ?? c.h),
        low: num(c.low ?? c.l),
        close: num(c.close ?? c.c)
      }))
      .filter((c) => c.high > 0 && c.low > 0 && c.close > 0);
  }

  function detectPriceActionPatterns(rawCandles) {
    const list = normalizeCandles(rawCandles);
    const patterns = [];
    let score = 0;

    if (list.length < 3) {
      return { score: 0, bias: 'NEUTRO', structure: 'Sin datos', patterns: ['Datos insuficientes'], summary: 'Datos insuficientes' };
    }

    const n = list.length;
    const cur = list[n - 1];
    const prev = list[n - 2];
    const prev2 = list[n - 3];

    const range = Math.max(1e-9, cur.high - cur.low);
    const body = Math.abs(cur.close - cur.open);
    const upperWick = cur.high - Math.max(cur.open, cur.close);
    const lowerWick = Math.min(cur.open, cur.close) - cur.low;
    const bodyRatio = body / range;
    const isBull = cur.close >= cur.open;
    const prevBull = prev.close >= prev.open;

    const minBodyNoise = Math.max(1e-9, cur.close * 0.00004);
    if (bodyRatio <= 0.06 && body <= minBodyNoise * 2.2) {
      patterns.push('Doji estricto');
    } else if (lowerWick / range >= 0.45 && lowerWick >= body * 1.6) {
      score += isBull ? 12 : 6;
      patterns.push(isBull ? 'Martillo alcista' : 'Pin bar alcista');
    } else if (upperWick / range >= 0.45 && upperWick >= body * 1.6) {
      score -= !isBull ? 12 : 6;
      patterns.push(!isBull ? 'Estrella fugaz' : 'Pin bar bajista');
    } else if (bodyRatio >= 0.68) {
      score += isBull ? 8 : -8;
      patterns.push(isBull ? 'Marubozu alcista' : 'Marubozu bajista');
    } else {
      score += isBull ? 4 : -4;
      patterns.push(isBull ? 'Vela alcista' : 'Vela bajista');
    }

    if (!prevBull && isBull && cur.close > prev.open && cur.open <= prev.close * 1.001) {
      score += 11;
      patterns.push('Envolvente alcista');
    } else if (prevBull && !isBull && cur.close < prev.open && cur.open >= prev.close * 0.999) {
      score -= 11;
      patterns.push('Envolvente bajista');
    }

    if (isBull && prevBull && prev2.close >= prev2.open && cur.close > prev.close && prev.close > prev2.close) {
      score += 12;
      patterns.push('3 soldados blancos');
    } else if (!isBull && !prevBull && prev2.close < prev2.open && cur.close < prev.close && prev.close < prev2.close) {
      score -= 12;
      patterns.push('3 cuervos negros');
    }

    const win = list.slice(-Math.min(120, n));
    const sh = [], sl = [];
    for (let i = 2; i < win.length - 2; i++) {
      if (win[i].high > win[i - 1].high && win[i].high > win[i + 1].high) sh.push(win[i].high);
      if (win[i].low < win[i - 1].low && win[i].low < win[i + 1].low) sl.push(win[i].low);
    }

    let structure = 'Consolidación';
    if (sh.length >= 2 && sl.length >= 2) {
      const hh = sh.at(-1) > sh.at(-2), hl = sl.at(-1) > sl.at(-2);
      const lh = sh.at(-1) < sh.at(-2), ll = sl.at(-1) < sl.at(-2);
      if (hh && hl) { structure = 'BOS Alcista'; score += 10; }
      else if (lh && ll) { structure = 'BOS Bajista'; score -= 10; }
      else if (hh && !hl) { structure = 'CHoCH Expansión'; score += 4; }
      else if (ll && !hh) { structure = 'CHoCH Debilidad'; score -= 4; }
    }

    const clamped = Math.max(-40, Math.min(40, score));
    const bias = clamped >= 8 ? 'COMPRA' : (clamped <= -8 ? 'VENTA' : 'NEUTRO');
    const uniquePatterns = [...new Set([structure, ...patterns])];
    return { score: clamped, bias, structure, patterns: uniquePatterns, summary: uniquePatterns.join(' • ') };
  }

  root.VeloraPriceAction = { detectPriceActionPatterns, detectPatterns: detectPriceActionPatterns };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { detectPriceActionPatterns, detectPatterns: detectPriceActionPatterns };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
