'use strict';

const KEY_TD = 'vq_td_key_v1';
const KEY_PAIR = 'vq_pair_v1';
const KEY_TF = 'vq_tf_v1';
const KEY_TRADES = 'vq_trades_v1';
const KEY_LOCKS = 'vq_locks_v1';
const KEY_SNAP = 'vq_last_snap_v1';
const KEY_ALERTS = 'vq_alerts_v1';
const KEY_REQ_LOG = 'vq_td_req_log_v1';
const KEY_COOLDOWN = 'vq_td_cooldown_v1';
const APP_VERSION = 'v2.0.2';

const MAX_PER_MIN = 8;
const MAX_PER_DAY = 800;
const RADAR_INTERVAL_SEC = 60;

const CATEGORIES = {
  forex: ['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CAD', 'USD/CHF', 'NZD/USD', 'EUR/GBP', 'EUR/JPY', 'GBP/JPY', 'USD/CLP', 'USD/MXN'],
  indices: ['SPX', 'NDX', 'DJI', 'DAX', 'UKX', 'N225', 'HSI', 'BVSP'],
  commodities: ['XAU/USD', 'XAG/USD', 'WTI/USD', 'BRENT/USD'],
  stocks: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA']
};
const RADAR_POOL = ['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CAD', 'EUR/JPY', 'GBP/JPY', 'XAU/USD'];

let sessionId = 0;
let autoActive = false;
let radarEnabled = true;
let radarRemSec = RADAR_INTERVAL_SEC;
let radarCursor = 0;
const radarCache = new Map();
const seriesCache = new Map();

let isAnalyzing = false;
let manualWaitingClose = false;
let manualWaitTimer = null;
let autoWaitTimer = null;
let clockTimer = null;
let confirmCloseTimer = null;
let confirmNextCloseTimer = null;
let lastAnalyzedCandleTime = null;
let latestCandles = [];
let audioCtx = null;
let deferredInstallPrompt = null;
let scannerPhase = 0;

function migrateLegacyKeys() {
  const pairs = [
    ['bt27_td_key_v1', KEY_TD],
    ['bt27_pair_v1', KEY_PAIR],
    ['bt27_tf_v1', KEY_TF],
    ['bt27_trades_v1', KEY_TRADES],
    ['bt27_locks_v1', KEY_LOCKS],
    ['bt27_last_snap_v1', KEY_SNAP]
  ];
  for (const [oldK, newK] of pairs) {
    try {
      if (!localStorage.getItem(newK) && localStorage.getItem(oldK)) {
        localStorage.setItem(newK, localStorage.getItem(oldK));
      }
    } catch {}
  }
}

function tfSeconds(tf) {
  return window.VeloraCore ? window.VeloraCore.intervalSeconds(tf) : 300;
}

function loadAlerts() {
  try { return { sound: true, vibration: true, ...JSON.parse(localStorage.getItem(KEY_ALERTS) || '{}') }; }
  catch { return { sound: true, vibration: true }; }
}
function saveAlerts(a) {
  try { localStorage.setItem(KEY_ALERTS, JSON.stringify(a)); } catch {}
}

function loadKey() {
  try { return (localStorage.getItem(KEY_TD) || '').trim(); } catch { return ''; }
}
function saveKey(v) {
  try {
    const c = (v || '').trim();
    if (c) localStorage.setItem(KEY_TD, c);
    else localStorage.removeItem(KEY_TD);
  } catch {}
}

function loadLocks() {
  try { const r = JSON.parse(localStorage.getItem(KEY_LOCKS) || '{}'); return { analyzeLocked: !!r.analyzeLocked, resetLocked: !!r.resetLocked }; }
  catch { return { analyzeLocked: false, resetLocked: false }; }
}
function saveLocks(l) {
  try { localStorage.setItem(KEY_LOCKS, JSON.stringify(l)); } catch {}
}

function loadTrades() {
  try { return JSON.parse(localStorage.getItem(KEY_TRADES) || '[]'); } catch { return []; }
}
function saveTrades(list) {
  try { localStorage.setItem(KEY_TRADES, JSON.stringify(list.slice(0, 150))); } catch {}
}

function saveLastSnap(snap) {
  try { localStorage.setItem(KEY_SNAP, JSON.stringify(snap)); } catch {}
}
function loadLastSnap() {
  try { return JSON.parse(localStorage.getItem(KEY_SNAP) || 'null'); } catch { return null; }
}

function loadReqLog() {
  try { return JSON.parse(localStorage.getItem(KEY_REQ_LOG) || '[]'); } catch { return []; }
}
function saveReqLog(arr) {
  try { localStorage.setItem(KEY_REQ_LOG, JSON.stringify(arr.slice(-1200))); } catch {}
}
function getQuotaStatus(now = Date.now()) {
  const dayAgo = now - 86400000;
  const minAgo = now - 60000;
  const log = loadReqLog().filter((t) => t >= dayAgo);
  const cooldownUntil = Number(localStorage.getItem(KEY_COOLDOWN) || '0');
  const cooldownSec = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
  const usedMin = log.filter((t) => t >= minAgo).length;
  return {
    usedMin,
    maxMin: MAX_PER_MIN,
    usedDay: log.length,
    maxDay: MAX_PER_DAY,
    cooldownSec,
    canRequest: cooldownSec === 0 && usedMin < MAX_PER_MIN && log.length < MAX_PER_DAY
  };
}
function setCooldown(sec = 65) {
  try { localStorage.setItem(KEY_COOLDOWN, String(Date.now() + sec * 1000)); } catch {}
}
function renderQuota() {
  const q = getQuotaStatus();
  const el = document.getElementById('quotaPill');
  if (!el) return;
  el.textContent = q.cooldownSec > 0
    ? `Pausa ${q.cooldownSec}s • ${q.usedDay}/${q.maxDay} día`
    : `${q.usedMin}/${q.maxMin} min • ${q.usedDay}/${q.maxDay} día`;
}

function getActiveSymbol() {
  const q = (document.getElementById('symbolSearch')?.value || '').trim().toUpperCase();
  return q || document.getElementById('pairSelect')?.value || 'EUR/USD';
}

function setConnStatus(ok, text) {
  const ring = document.getElementById('statusRing');
  const sub = document.getElementById('connStatusText');
  if (ring) ring.className = 'pulse-ring' + (ok === true ? ' ok' : (ok === false ? ' err' : ''));
  if (sub) sub.textContent = text;
}
function renderBanner(id, text, type = '', isHtml = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = 'conn-banner' + (type ? ` ${type}` : '');
  if (isHtml) el.innerHTML = text;
  else el.textContent = text;
}

function playSignalTone(signal) {
  const a = loadAlerts();
  if (!a.sound) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    const notes = signal === 'COMPRA' ? [587.33, 783.99, 1046.5] : (signal === 'VENTA' ? [523.25, 392.0, 293.66] : [440, 493.88]);
    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const start = now + i * 0.09;
      osc.type = signal === 'VENTA' ? 'sawtooth' : (signal === 'COMPRA' ? 'triangle' : 'sine');
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(start); osc.stop(start + 0.16);
    });
  } catch {}
}
function triggerVibration(signal) {
  const a = loadAlerts();
  if (!a.vibration || !navigator.vibrate) return;
  try {
    if (signal === 'COMPRA') navigator.vibrate([80, 45, 130]);
    else if (signal === 'VENTA') navigator.vibrate([160, 50, 80, 50, 160]);
    else navigator.vibrate(40);
  } catch {}
}

function updateLocksUI() {
  const locks = loadLocks();
  const btnAnalyze = document.getElementById('btnAnalyze');
  const btnLockAnalyze = document.getElementById('btnLockAnalyze');
  const btnReset = document.getElementById('btnResetStats');
  const btnLockReset = document.getElementById('btnLockReset');
  const btnAuto = document.getElementById('btnAuto');
  const btnRadar = document.getElementById('btnRadarToggle');

  if (btnAnalyze) {
    btnAnalyze.disabled = isAnalyzing || locks.analyzeLocked || autoActive || manualWaitingClose;
    btnAnalyze.classList.toggle('locked', locks.analyzeLocked || autoActive || manualWaitingClose);
  }
  const lbl = document.getElementById('btnAnalyzeText');
  if (lbl) {
    if (isAnalyzing) lbl.textContent = 'Analizando...';
    else if (autoActive) lbl.textContent = 'Auto activo (cierre)';
    else if (manualWaitingClose) lbl.textContent = 'Esperando cierre...';
    else lbl.textContent = 'Analizar al cierre';
  }
  if (btnLockAnalyze) {
    btnLockAnalyze.textContent = locks.analyzeLocked ? '🔒' : '🔓';
    btnLockAnalyze.classList.toggle('on', locks.analyzeLocked);
  }
  if (btnReset) {
    btnReset.disabled = locks.resetLocked;
    btnReset.classList.toggle('locked', locks.resetLocked);
  }
  if (btnLockReset) {
    btnLockReset.textContent = locks.resetLocked ? '🔒' : '🔓';
    btnLockReset.classList.toggle('on', locks.resetLocked);
  }
  if (btnAuto) {
    btnAuto.classList.toggle('on', autoActive);
    btnAuto.textContent = autoActive ? 'Auto: ON' : 'Auto: OFF';
  }
  if (btnRadar) {
    btnRadar.classList.toggle('on', radarEnabled);
    btnRadar.textContent = radarEnabled ? 'Radar 60s: ON' : 'Radar 60s: OFF';
  }
}

function isolateContext(reason) {
  sessionId += 1;
  lastAnalyzedCandleTime = null;
  manualWaitingClose = false;
  if (manualWaitTimer) { clearTimeout(manualWaitTimer); manualWaitTimer = null; }
  if (autoWaitTimer) { clearTimeout(autoWaitTimer); autoWaitTimer = null; }
  if (confirmCloseTimer) { clearTimeout(confirmCloseTimer); confirmCloseTimer = null; }
  if (confirmNextCloseTimer) { clearTimeout(confirmNextCloseTimer); confirmNextCloseTimer = null; }
  updateLocksUI();
  renderBanner('paramsBanner', reason, '');
}

async function fetchCandles(symbol, interval, outputsize, apiKey, { ttlMs = 25000, priority = 'live' } = {}) {
  const key = (apiKey || '').trim();
  if (!key) throw new Error('Falta API Key de Twelve Data');
  const sym = String(symbol || '').trim().toUpperCase();
  const ck = `${sym}|${interval}|${outputsize}`;
  const hit = seriesCache.get(ck);
  if (hit && Date.now() - hit.ts < ttlMs) return hit.candles;

  const q = getQuotaStatus();
  if (q.cooldownSec > 0) throw new Error(`Pausa Twelve Data (${q.cooldownSec}s)`);
  if (q.usedDay >= MAX_PER_DAY) throw new Error('Cupo diario 800/día agotado');
  if (q.usedMin >= MAX_PER_MIN) {
    if (hit) return hit.candles;
    throw new Error(priority === 'radar' ? 'Radar en espera por cuota (8/min)' : 'Límite 8 req/min alcanzado');
  }

  const log = loadReqLog().filter((t) => t >= Date.now() - 86400000);
  log.push(Date.now());
  saveReqLog(log);

  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(interval)}&outputsize=${encodeURIComponent(outputsize)}&apikey=${encodeURIComponent(key)}`;
  const res = await fetch(url, { cache: 'no-store' });
  const data = JSON.parse(await res.text());
  if (res.status === 429 || String(data?.code) === '429') {
    setCooldown(65);
    throw new Error('Límite 429 Twelve Data (pausa 65s)');
  }
  if (!res.ok || data.status === 'error' || data.code) throw new Error(data.message || `HTTP ${res.status}`);
  if (!Array.isArray(data.values) || data.values.length < 15) throw new Error('Historial insuficiente');

  const candles = [...data.values].reverse().map((v) => ({
    time: String(v.datetime),
    open: Number(v.open),
    high: Number(v.high),
    low: Number(v.low),
    close: Number(v.close)
  })).filter((c) => Number.isFinite(c.close) && c.close > 0);

  seriesCache.set(ck, { ts: Date.now(), candles });
  return candles;
}

function evaluatePreviousTrades(trades, pair, tf, closedCandle) {
  if (!closedCandle || !Array.isArray(trades)) return trades;
  return trades.map((t) => {
    if (t.status !== 'PENDIENTE' || t.pair !== pair || t.tf !== tf) return t;
    if (t.targetTime && t.targetTime !== closedCandle.time) return t;
    const entry = Number(t.refClosePrice || 0);
    const close = Number(closedCandle.close || 0);
    if (!entry || !close) return t;
    const diffPct = Math.abs((close - entry) / entry) * 100;
    const thresh = ({ '1min': 0.0025, '2min': 0.003, '5min': 0.0045, '15min': 0.007, '30min': 0.01, '1h': 0.012 })[tf] || 0.0045;
    let status = 'FALLO';
    if (diffPct < thresh) status = 'DOJI';
    else if (t.signal === 'COMPRA' && close > entry) status = 'ACIERTO';
    else if (t.signal === 'VENTA' && close < entry) status = 'ACIERTO';
    return { ...t, status, evalPrice: close, deltaPts: close - entry };
  });
}

function renderStatsAndHistory() {
  const trades = loadTrades();
  let wins = 0, losses = 0, doji = 0;
  for (const t of trades) {
    if (t.status === 'ACIERTO') wins++;
    else if (t.status === 'FALLO') losses++;
    else if (t.status === 'DOJI') doji++;
  }
  const denom = wins + losses;
  document.getElementById('statWins').textContent = String(wins);
  document.getElementById('statLosses').textContent = String(losses);
  document.getElementById('statDoji').textContent = String(doji);
  document.getElementById('statWinrate').textContent = denom ? `${Math.round((wins / denom) * 100)}%` : '0%';
  document.getElementById('histCount').textContent = `${trades.length} registros`;

  const list = document.getElementById('histList');
  if (!trades.length) {
    list.innerHTML = '<div class="brand-sub">Sin análisis registrados.</div>';
    return;
  }
  list.innerHTML = trades.slice(0, 15).map((t) => {
    const dec = Number(t.refClosePrice || 0) < 10 ? 5 : 2;
    const delta = typeof t.deltaPts === 'number' && Number.isFinite(t.deltaPts) ? ` • ${t.deltaPts >= 0 ? '+' : ''}${t.deltaPts.toFixed(dec)}` : '';
    return `<div class="hist-item"><span><strong>${t.signal}</strong> [${t.status}] • ${t.pair} (${t.tf})${delta}</span><span>${t.conf}% • ${t.candleTime}</span></div>`;
  }).join('');
}

function renderHeroContext(candles, signal) {
  const badge = document.getElementById('ctxTrendBadge');
  const ratio = document.getElementById('ctxCandleRatio');
  const volEl = document.getElementById('ctxVolatility');
  const streakEl = document.getElementById('ctxStreak');
  const tape = document.getElementById('heroTape');
  const forecast = document.getElementById('heroForecast');

  if (!Array.isArray(candles) || candles.length < 4) {
    tape.innerHTML = '';
    forecast.textContent = 'Lectura futura esperada: conecta Twelve Data para evaluar tendencia y cierre probable.';
    return;
  }

  const recent = candles.slice(-16);
  let bull = 0, bear = 0, doji = 0, streak = 0, dir = 0;
  const ranges = recent.map((c) => Math.max(1e-9, c.high - c.low));
  const maxR = Math.max(...ranges);

  tape.innerHTML = recent.map((c, idx) => {
    const r = Math.max(1e-9, c.high - c.low);
    const b = Math.abs(c.close - c.open);
    const isDoji = b / r <= 0.06;
    const isBull = c.close >= c.open;
    if (isDoji) doji++; else if (isBull) bull++; else bear++;
    const h = Math.max(18, Math.min(100, Math.round((r / maxR) * 100)));
    const cls = isDoji ? 'doji' : (isBull ? 'bull' : 'bear');
    return `<span class="tape-candle ${cls}${idx === recent.length - 1 ? ' last' : ''}" style="height:${h}%"></span>`;
  }).join('');

  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    const d = c.close >= c.open ? 1 : -1;
    if (dir === 0) { dir = d; streak = 1; } else if (d === dir) streak++; else break;
  }

  badge.className = 'ctx-badge ' + (signal === 'COMPRA' ? 'bull' : (signal === 'VENTA' ? 'bear' : 'wait'));
  badge.textContent = signal === 'COMPRA' ? 'Futura vela: VERDE' : (signal === 'VENTA' ? 'Futura vela: ROJA' : 'Futura vela: PAUSA/DOJI');
  ratio.textContent = `Velas ${recent.length}: ${bull}▲ / ${bear}▼ / ${doji}◈`;
  const avgPct = (ranges.reduce((a, b) => a + b, 0) / ranges.length / Math.max(1e-9, candles.at(-1).close)) * 100;
  volEl.textContent = `Vol: ${avgPct > 0.12 ? 'Alta' : (avgPct > 0.04 ? 'Media' : 'Baja')}`;
  streakEl.textContent = `Racha: ${streak}${dir > 0 ? '▲' : '▼'}`;
  forecast.textContent = `Consenso aplicado sobre vela cerrada • Racha vigente ${streak}${dir > 0 ? '▲' : '▼'}.`;
}

function drawCandlesChart(candles, pair, tf) {
  const canvas = document.getElementById('candlesCanvas');
  const meta = document.getElementById('chartMeta');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#090614';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (!Array.isArray(candles) || candles.length < 2) {
    if (meta) meta.textContent = 'Sin datos';
    return;
  }
  const view = candles.slice(-36);
  const minP = Math.min(...view.map((c) => c.low));
  const maxP = Math.max(...view.map((c) => c.high));
  const span = Math.max(1e-9, maxP - minP);
  const padY = 16, plotH = canvas.height - padY * 2, plotW = canvas.width - 62;
  const step = plotW / view.length;
  const toY = (p) => padY + (1 - (p - minP) / span) * plotH;

  view.forEach((c, i) => {
    const x = 8 + i * step + step / 2;
    const bull = c.close >= c.open;
    const col = bull ? '#2dd4bf' : '#fb7185';
    ctx.strokeStyle = col;
    ctx.beginPath(); ctx.moveTo(x, toY(c.high)); ctx.lineTo(x, toY(c.low)); ctx.stroke();
    ctx.fillStyle = col;
    ctx.fillRect(x - Math.max(2, step * 0.3), Math.min(toY(c.open), toY(c.close)), Math.max(4, step * 0.6), Math.max(2, Math.abs(toY(c.close) - toY(c.open))));
  });
  const last = view.at(-1);
  const dec = last.close < 10 ? 5 : 2;
  if (meta) meta.textContent = `${pair} • ${tf} • ${last.close.toFixed(dec)}`;
}

function drawScannerLoop() {
  const canvas = document.getElementById('scannerCanvas');
  if (canvas) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    scannerPhase += isAnalyzing ? 0.16 : 0.05;
    const action = document.getElementById('heroAction')?.textContent || 'ESPERAR';
    const col = action === 'COMPRA' ? '#2dd4bf' : (action === 'VENTA' ? '#fb7185' : '#22d3ee');
    ctx.fillStyle = '#090614'; ctx.fillRect(0, 0, w, h);
    ctx.beginPath();
    for (let x = 0; x < w; x += 4) {
      const env = Math.sin((x / w) * Math.PI);
      const y = h / 2 + Math.sin(x * 0.05 + scannerPhase) * 18 * env;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.stroke();
  }
  requestAnimationFrame(drawScannerLoop);
}

function renderRadarUI() {
  const pill = document.getElementById('radarCountdown');
  const bar = document.getElementById('radarBar');
  const topPick = document.getElementById('radarTopPick');
  const list = document.getElementById('radarList');

  if (pill) {
    const m = Math.floor(radarRemSec / 60), s = radarRemSec % 60;
    pill.textContent = radarEnabled
      ? `Radar 60s: ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : 'Radar 60s: OFF';
  }
  if (bar) {
    bar.style.width = radarEnabled ? `${Math.round((radarRemSec / RADAR_INTERVAL_SEC) * 100)}%` : '0%';
  }

  const rows = RADAR_POOL.map((sym) => {
    const hit = radarCache.get(sym);
    return { sym, score: hit ? hit.score : -1, decision: hit ? hit.decision : 'EN ESPERA', conf: hit ? hit.conf : 0 };
  }).sort((a, b) => b.score - a.score);

  const best = rows.find((r) => r.score >= 0);
  if (topPick) topPick.textContent = best ? `Mejor: ${best.sym} (${best.decision} ${best.conf}%)` : 'Mejor: --';

  if (list) {
    list.innerHTML = rows.map((r, i) =>
      `<div class="hist-item"><span><strong>#${i + 1} ${r.sym}</strong></span><span>${r.decision} ${r.conf ? r.conf + '%' : ''}</span></div>`
    ).join('');
  }
}

async function rotateRadarOne() {
  renderQuota();
  const key = loadKey();
  const q = getQuotaStatus();
  if (!key || !q.canRequest || q.usedMin >= 6) {
    renderRadarUI();
    return;
  }
  const sym = RADAR_POOL[radarCursor % RADAR_POOL.length];
  radarCursor += 1;
  const tf = document.getElementById('tfSelect')?.value || '5min';
  try {
    const candles = await fetchCandles(sym, tf, 90, key, { ttlMs: 180000, priority: 'radar' });
    const out = window.VeloraConsensus.runConsensus({ candles, pair: sym, tf, auditHistory: loadTrades() });
    radarCache.set(sym, { score: out.attractiveness, decision: out.decision, conf: out.confidence });
  } catch {
    radarCache.set(sym, { score: -1, decision: 'PAUSA', conf: 0 });
  }
  renderQuota();
  renderRadarUI();
}

function applyPredictionToHero(pair, tf, closedCandle, formingCandle, out, trades, mySession, noteSuffix = '') {
  const dec = closedCandle.close < 10 ? 5 : 2;
  const hero = document.getElementById('signalHero');
  hero.className = 'signal-hero ' + (out.decision === 'COMPRA' ? 'state-buy' : (out.decision === 'VENTA' ? 'state-sell' : 'state-wait'));
  document.getElementById('heroPair').textContent = pair;
  document.getElementById('heroTf').textContent = tf;
  document.getElementById('heroPrice').textContent = formingCandle.close.toFixed(dec);
  document.getElementById('heroAction').textContent = out.decision;
  document.getElementById('heroScore').textContent = `${out.score >= 0 ? '+' : ''}${out.score} / ${out.threshold}`;
  document.getElementById('heroBar').style.width = `${out.confidence}%`;
  document.getElementById('heroDetail').textContent = `${out.summary} • Cierre t-1: ${closedCandle.close.toFixed(dec)}${noteSuffix}`;
  document.getElementById('stRsi').textContent = out.rsiAvg.toFixed(1);
  document.getElementById('stPa').textContent = out.pa.summary;

  renderHeroContext(latestCandles, out.decision);
  drawCandlesChart(latestCandles, pair, tf);
  radarCache.set(pair, { score: out.attractiveness, decision: out.decision, conf: out.confidence });
  renderRadarUI();

  if (out.decision === 'COMPRA' || out.decision === 'VENTA') {
    const dup = trades.some((t) => t.pair === pair && t.tf === tf && t.candleTime === closedCandle.time);
    if (!dup) {
      trades.unshift({
        pair, tf, signal: out.decision, conf: out.confidence,
        refClosePrice: closedCandle.close, targetTime: formingCandle.time,
        status: 'PENDIENTE', candleTime: closedCandle.time
      });
    }
  }
  saveLastSnap({ pair, tf, price: formingCandle.close.toFixed(dec), time: closedCandle.time, signal: out.decision, conf: out.confidence, summary: out.summary, candles: latestCandles });
  playSignalTone(out.decision);
  triggerVibration(out.decision);
  setConnStatus(true, `Conectado • ${pair} ${formingCandle.close.toFixed(dec)}`);
  renderBanner('connBanner', `✅ Evaluado tras cierre ${closedCandle.time} (Sesión #${mySession})${noteSuffix}.`, 'ok');
}

async function evaluateAfterCandleClose(mySession, { forceRefresh = false } = {}) {
  if (isAnalyzing) return;
  const key = loadKey();
  const pair = getActiveSymbol();
  const tf = document.getElementById('tfSelect')?.value || '5min';
  if (!key) { setConnStatus(false, 'Falta API Key'); return; }

  isAnalyzing = true;
  updateLocksUI();
  try {
    const ttlMs = forceRefresh ? 0 : 12000;
    const candles = await fetchCandles(pair, tf, 210, key, { ttlMs, priority: 'live' });
    renderQuota();
    if (mySession !== sessionId) return;

    const closedCandle = candles[candles.length - 2] || candles[candles.length - 1];
    const formingCandle = candles[candles.length - 1];
    latestCandles = candles;

    let trades = evaluatePreviousTrades(loadTrades(), pair, tf, closedCandle);
    const isNewCandle = lastAnalyzedCandleTime !== closedCandle.time;
    const out = window.VeloraConsensus.runConsensus({ candles, pair, tf, auditHistory: trades });

    if (isNewCandle || forceRefresh) {
      lastAnalyzedCandleTime = closedCandle.time;
      const suffix = !isNewCandle && forceRefresh ? ' • Vela TD aún sin avanzar (re-evaluada)' : '';
      applyPredictionToHero(pair, tf, closedCandle, formingCandle, out, trades, mySession, suffix);
    } else {
      const dec = closedCandle.close < 10 ? 5 : 2;
      document.getElementById('heroPrice').textContent = formingCandle.close.toFixed(dec);
      drawCandlesChart(candles, pair, tf);
      renderBanner('connBanner', `⏳ Contador en 0 • Twelve Data mantiene cierre ${closedCandle.time}; reintentando...`, '');
    }

    saveTrades(trades);
    renderStatsAndHistory();

    if (manualWaitingClose) {
      manualWaitingClose = false;
      updateLocksUI();
    }
  } catch (err) {
    renderQuota();
    setConnStatus(false, 'Aviso API');
    renderBanner('connBanner', `❌ ${err.message}`, 'err');
  } finally {
    isAnalyzing = false;
    updateLocksUI();
  }
}

function scheduleNextClose(mySession, isAuto) {
  const tf = document.getElementById('tfSelect')?.value || '5min';
  const sec = tfSeconds(tf);
  const remSec = sec - (Math.floor(Date.now() / 1000) % sec);
  renderBanner('paramsBanner', `Esperando cierre de vela actual (${remSec}s) antes de analizar...`, '');

  const fn = async (attempt = 0) => {
    if (mySession !== sessionId) return;
    const prevCandle = lastAnalyzedCandleTime;
    await evaluateAfterCandleClose(mySession, { forceRefresh: true });
    if (mySession !== sessionId) return;

    // Si Twelve Data aún no publicó la vela nueva al segundo +2, reintenta 2 veces más cada 4s
    if (prevCandle && lastAnalyzedCandleTime === prevCandle && attempt < 2) {
      const retryTimer = setTimeout(() => fn(attempt + 1), 4000);
      if (isAuto) autoWaitTimer = retryTimer;
      else manualWaitTimer = retryTimer;
      return;
    }

    if (isAuto && autoActive && mySession === sessionId) {
      scheduleNextClose(mySession, true);
    }
  };

  const delayMs = Math.max(1200, (remSec + 2) * 1000);
  if (isAuto) {
    if (autoWaitTimer) clearTimeout(autoWaitTimer);
    autoWaitTimer = setTimeout(() => fn(0), delayMs);
  } else {
    if (manualWaitTimer) clearTimeout(manualWaitTimer);
    manualWaitingClose = true;
    updateLocksUI();
    manualWaitTimer = setTimeout(() => fn(0), delayMs);
  }
}

function populateCategoryAssets() {
  const cat = document.getElementById('categorySelect')?.value || 'forex';
  const sel = document.getElementById('pairSelect');
  const list = CATEGORIES[cat] || CATEGORIES.forex;
  sel.innerHTML = list.map((s) => `<option value="${s}">${s}</option>`).join('');
  sel.value = list[0];
  document.getElementById('heroPair').textContent = list[0];
}

function startClocks() {
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = setInterval(async () => {
    const tf = document.getElementById('tfSelect')?.value || '5min';
    const sec = tfSeconds(tf);
    const rem = sec - (Math.floor(Date.now() / 1000) % sec);
    const timerEl = document.getElementById('candleTimer');
    if (timerEl) {
      timerEl.textContent = `${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`;
    }
    if ((manualWaitingClose || autoActive) && !isAnalyzing) {
      renderBanner('paramsBanner', `${autoActive ? 'Auto' : 'Manual'}: cierre de vela en ${rem}s • al llegar a 00:00 se actualiza la predicción.`, '');
    }

    if (radarEnabled) {
      radarRemSec -= 1;
      if (radarRemSec <= 0) {
        radarRemSec = RADAR_INTERVAL_SEC;
        await rotateRadarOne();
      }
    } else {
      radarRemSec = RADAR_INTERVAL_SEC;
    }
    renderRadarUI();
    renderQuota();
  }, 1000);
}

function initPwa() {
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  document.getElementById('installStatus').textContent = isStandalone ? 'Instalada en pantalla completa' : 'Úsala como app en pantalla completa';
  document.getElementById('versionStatusText').textContent = `Versión instalada: ${APP_VERSION}`;

  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstallPrompt = e; });
  document.getElementById('btnInstallApp').addEventListener('click', async () => {
    if (deferredInstallPrompt) { deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice.catch(() => {}); deferredInstallPrompt = null; }
    else document.getElementById('installTip').hidden = !document.getElementById('installTip').hidden;
  });
  document.getElementById('btnUninstallApp').addEventListener('click', () => {
    document.getElementById('uninstallTip').hidden = !document.getElementById('uninstallTip').hidden;
  });
  document.getElementById('btnCheckUpdate').addEventListener('click', async () => {
    const status = document.getElementById('versionStatusText');
    status.textContent = 'Buscando actualización...';
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) {
          await r.update();
          if (r.waiting) r.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      const url = new URL(window.location.href);
      url.searchParams.set('v', APP_VERSION);
      url.searchParams.set('t', String(Date.now()));
      window.location.replace(url.toString());
    } catch {
      status.textContent = `Versión instalada: ${APP_VERSION}`;
    }
  });
  document.getElementById('btnPurgeCache').addEventListener('click', async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set('v', APP_VERSION);
    url.searchParams.set('t', String(Date.now()));
    window.location.replace(url.toString());
  });
}

window.addEventListener('DOMContentLoaded', () => {
  migrateLegacyKeys();
  populateCategoryAssets();
  startClocks();
  renderQuota();
  renderRadarUI();
  renderStatsAndHistory();
  drawCandlesChart([], 'EUR/USD', '5min');
  requestAnimationFrame(drawScannerLoop);
  initPwa();

  const savedKey = loadKey();
  if (savedKey) {
    document.getElementById('apiKeyInput').value = savedKey;
    setConnStatus(true, 'Conectado (sesión guardada)');
    renderBanner('connBanner', '✅ API Key restaurada tras recarga. Listo para analizar.', 'ok');
  }
  const snap = loadLastSnap();
  if (snap && Array.isArray(snap.candles) && snap.candles.length >= 4) {
    latestCandles = snap.candles;
    const sp = snap.pair || 'EUR/USD';
    const stf = snap.tf || '5min';
    const spr = snap.price || '-.-----';
    document.getElementById('heroPair').textContent = sp;
    document.getElementById('heroTf').textContent = stf;
    document.getElementById('heroPrice').textContent = spr;
    document.getElementById('heroAction').textContent = snap.signal || 'ESPERAR';
    document.getElementById('heroDetail').textContent = snap.summary || 'Sesión restaurada.';
    const hero = document.getElementById('signalHero');
    if (hero) {
      hero.className = 'signal-hero ' + (snap.signal === 'COMPRA' ? 'state-buy' : (snap.signal === 'VENTA' ? 'state-sell' : 'state-wait'));
    }
    renderHeroContext(snap.candles, snap.signal || 'ESPERAR');
    drawCandlesChart(snap.candles, sp, stf);
    if (savedKey) {
      setConnStatus(true, `Conectado (caché) • ${sp} ${spr}`);
      renderBanner('connBanner', `✅ Sesión y lectura restauradas (${snap.time || 'último cierre'}).`, 'ok');
    }
  }

  const alerts = loadAlerts();
  document.getElementById('btnSoundToggle').classList.toggle('on', !!alerts.sound);
  document.getElementById('btnSoundToggle').textContent = alerts.sound ? '🔊 Sonido: ON' : '🔇 Sonido: OFF';
  document.getElementById('btnVibToggle').classList.toggle('on', !!alerts.vibration);
  document.getElementById('btnVibToggle').textContent = alerts.vibration ? '📳 Vib: ON' : '📴 Vib: OFF';
  updateLocksUI();

  document.getElementById('categorySelect').addEventListener('change', () => {
    populateCategoryAssets();
    isolateContext('Categoría cambiada: contexto aislado.');
  });
  document.getElementById('pairSelect').addEventListener('change', (e) => {
    localStorage.setItem(KEY_PAIR, e.target.value);
    document.getElementById('heroPair').textContent = e.target.value;
    isolateContext('Activo cambiado: ciclo aislado.');
  });
  document.getElementById('symbolSearch').addEventListener('input', () => {
    document.getElementById('heroPair').textContent = getActiveSymbol();
  });
  document.getElementById('tfSelect').addEventListener('change', (e) => {
    localStorage.setItem(KEY_TF, e.target.value);
    document.getElementById('heroTf').textContent = e.target.value;
    isolateContext('Temporalidad cambiada: ciclo aislado.');
  });

  document.getElementById('btnAnalyze').addEventListener('click', () => {
    if (autoActive || loadLocks().analyzeLocked) return;
    isolateContext('Manual: esperando cierre de vela actual...');
    scheduleNextClose(sessionId, false);
  });

  document.getElementById('btnAuto').addEventListener('click', () => {
    autoActive = !autoActive;
    isolateContext(autoActive ? 'Auto activado: esperando cierre de cada vela...' : 'Auto detenido.');
    if (autoActive) scheduleNextClose(sessionId, true);
  });

  document.getElementById('btnRadarToggle').addEventListener('click', async () => {
    radarEnabled = !radarEnabled;
    radarRemSec = RADAR_INTERVAL_SEC;
    updateLocksUI();
    renderRadarUI();
    if (radarEnabled) await rotateRadarOne();
  });
  document.getElementById('btnRadarNow').addEventListener('click', async () => {
    radarRemSec = RADAR_INTERVAL_SEC;
    await rotateRadarOne();
  });

  document.getElementById('btnSoundToggle').addEventListener('click', () => {
    const a = loadAlerts(); a.sound = !a.sound; saveAlerts(a);
    document.getElementById('btnSoundToggle').classList.toggle('on', a.sound);
    document.getElementById('btnSoundToggle').textContent = a.sound ? '🔊 Sonido: ON' : '🔇 Sonido: OFF';
  });
  document.getElementById('btnVibToggle').addEventListener('click', () => {
    const a = loadAlerts(); a.vibration = !a.vibration; saveAlerts(a);
    document.getElementById('btnVibToggle').classList.toggle('on', a.vibration);
    document.getElementById('btnVibToggle').textContent = a.vibration ? '📳 Vib: ON' : '📴 Vib: OFF';
  });

  document.getElementById('btnLockAnalyze').addEventListener('click', () => {
    const l = loadLocks(); l.analyzeLocked = !l.analyzeLocked; saveLocks(l); updateLocksUI();
  });
  document.getElementById('btnLockReset').addEventListener('click', () => {
    const l = loadLocks(); l.resetLocked = !l.resetLocked; saveLocks(l); updateLocksUI();
  });
  document.getElementById('btnResetStats').addEventListener('click', () => {
    if (loadLocks().resetLocked) return;
    saveTrades([]); renderStatsAndHistory();
  });

  document.getElementById('btnConnect').addEventListener('click', async () => {
    const key = (document.getElementById('apiKeyInput').value || '').trim();
    if (!key) { renderBanner('connBanner', 'Ingresa tu API Key.', 'err'); return; }
    saveKey(key);
    renderBanner('connBanner', 'Probando conexión con Twelve Data...', '');
    try {
      const candles = await fetchCandles('EUR/USD', '5min', 35, key, { ttlMs: 15000, priority: 'live' });
      const last = candles.at(-1);
      setConnStatus(true, `Conectado • EUR/USD ${last.close.toFixed(5)}`);
      renderBanner('connBanner', `✅ Conexión OK (${last.time} @ ${last.close.toFixed(5)}).`, 'ok');
      renderQuota();
    } catch (err) {
      setConnStatus(false, 'Error API');
      renderBanner('connBanner', `❌ ${err.message}`, 'err');
      renderQuota();
    }
  });
  document.getElementById('btnClearKey').addEventListener('click', () => {
    saveKey(''); document.getElementById('apiKeyInput').value = '';
    setConnStatus(null, 'Sin conectar');
    renderBanner('connBanner', 'Clave borrada.', '');
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
});
