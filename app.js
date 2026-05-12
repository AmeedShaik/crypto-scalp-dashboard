/* ═══════════════════════════════════════════════════════════════════
 *  CRYPTO SCALP DASHBOARD — Binance Public Spot API
 *  REST:  warm-up historical klines (200 bars × 5 TFs)
 *  WS:    live kline streams, 1 per timeframe
 *  Auto-failover between api.binance.com and data-api.binance.vision
 * ═══════════════════════════════════════════════════════════════════ */

const TFS = ['1m', '5m', '15m', '1h', '4h'];
const TF_LABEL = { '1m':'1M', '5m':'5M', '15m':'15M', '1h':'1H', '4h':'4H' };
const KLINE_LIMIT = 200;

const REST_HOSTS = [
  'https://api.binance.com',
  'https://data-api.binance.vision',  // geo-open read-only mirror
  'https://api1.binance.com',
  'https://api2.binance.com',
  'https://api3.binance.com',
];
const WS_HOSTS = [
  'wss://stream.binance.com:9443',
  'wss://data-stream.binance.vision',
];
let restHostIdx = 0;
let wsHostIdx   = 0;

// ── STATE
let currentPair   = 'BTCUSDT';
let sockets       = {};      // tf -> WebSocket
let klines        = {};      // tf -> array of bars
let rsiValues     = {};      // tf -> RSI
let atrValues     = {};      // tf -> ATR
let ema20_1h      = null;
let lastPrice     = null;
let prevPrice     = null;
let openPrice24h  = null;
let volume24h     = null;
let tradeOpen     = false;
let tradeDir      = null;
let entryPrice    = null;
let stopLoss      = null;
let takeProfit    = null;
let candleData    = [];

// ── UTILS
function decimalsFor(sym) {
  const map = {
    BTCUSDT: 2, ETHUSDT: 2, BNBUSDT: 2, SOLUSDT: 2,
    AVAXUSDT: 2, LINKUSDT: 3,
    XRPUSDT: 4, ADAUSDT: 4, MATICUSDT: 4,
    DOGEUSDT: 5,
  };
  return map[sym] ?? 2;
}

function formatVolume(v) {
  if (v == null) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  return v.toFixed(0);
}

function setBadge(text, mode = 'ok') {
  const badge = document.getElementById('liveBadge');
  const wrap  = badge.closest('.live-badge');
  badge.textContent = text;
  wrap.classList.remove('error', 'warn');
  if (mode === 'error') wrap.classList.add('error');
  else if (mode === 'warn') wrap.classList.add('warn');
}

// ── INDICATORS (Wilder's RSI + ATR, simple EMA)
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgG = gain / period;
  let avgL = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ?  d : 0;
    const l = d < 0 ? -d : 0;
    avgG = (avgG * (period - 1) + g) / period;
    avgL = (avgL * (period - 1) + l) / period;
  }
  if (avgL === 0) return 100;
  const rs = avgG / avgL;
  return 100 - 100 / (1 + rs);
}

function calcATR(ohlc, period = 14) {
  if (ohlc.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < ohlc.length; i++) {
    const h = ohlc[i].h, l = ohlc[i].l, pc = ohlc[i - 1].c;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let atr = 0;
  for (let i = 0; i < period; i++) atr += trs[i];
  atr /= period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function calcEMA(closes, period = 20) {
  if (closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

// ── UI: RSI GRID INIT
function initRsiGrid() {
  const grid = document.getElementById('rsiGrid');
  grid.innerHTML = TFS.map(tf => `
    <div class="rsi-card" id="card_${tf}">
      <div class="rsi-tf">${TF_LABEL[tf]}</div>
      <div class="gauge-wrap">
        <svg viewBox="0 0 90 90">
          <path class="gauge-track" d="M 10 70 A 35 35 0 0 1 80 70" stroke-linecap="round"/>
          <path class="gauge-fill" id="gfill_${tf}"
                d="M 10 70 A 35 35 0 0 1 80 70"
                stroke="${tf === '1m' || tf === '5m' ? '#4d9fff' : '#00e87a'}"
                stroke-dashoffset="141.4"/>
        </svg>
      </div>
      <div class="rsi-val" id="rval_${tf}">—</div>
      <div class="rsi-signal neutral" id="rsig_${tf}">NEUTRAL</div>
    </div>
  `).join('');
}

function updateGauge(tf, value) {
  const fill = document.getElementById(`gfill_${tf}`);
  const val  = document.getElementById(`rval_${tf}`);
  const sig  = document.getElementById(`rsig_${tf}`);
  const card = document.getElementById(`card_${tf}`);
  if (!fill) return;
  const arc = 141.4;
  const offset = arc - (Math.max(0, Math.min(100, value)) / 100) * arc;

  let color, sigClass, sigText;
  if (value <= 30) {
    color = 'var(--green)'; sigClass = 'os'; sigText = 'OVERSOLD';
    card.className = 'rsi-card oversold';
  } else if (value >= 70) {
    color = 'var(--red)'; sigClass = 'ob'; sigText = 'OVERBOUGHT';
    card.className = 'rsi-card overbought';
  } else {
    color = (tf === '1m' || tf === '5m') ? 'var(--blue)' : 'var(--muted)';
    sigClass = 'neutral'; sigText = 'NEUTRAL';
    card.className = 'rsi-card';
  }

  fill.style.strokeDashoffset = offset;
  fill.style.stroke = color;
  val.textContent = value.toFixed(1);
  val.style.color = color;
  sig.textContent = sigText;
  sig.className = `rsi-signal ${sigClass}`;
}

function renderCandles() {
  const strip = document.getElementById('candleStrip');
  strip.innerHTML = candleData.map(c =>
    `<div class="candle-bar" style="height:${c.h}px;background:${c.bull ? 'var(--green)' : 'var(--red)'};opacity:${0.5 + c.h / 36}"></div>`
  ).join('');
}

// ── RECOMPUTE FROM KLINES
function recompute() {
  TFS.forEach(tf => {
    const arr = klines[tf];
    if (!arr || arr.length < 20) return;
    const closes = arr.map(k => k.c);
    const rsi = calcRSI(closes, 14);
    if (rsi !== null) { rsiValues[tf] = rsi; updateGauge(tf, rsi); }
    const atr = calcATR(arr, 14);
    if (atr !== null) atrValues[tf] = atr;
  });

  if (klines['1h']) {
    ema20_1h = calcEMA(klines['1h'].map(k => k.c), 20);
  }

  if (klines['1m']) {
    const last24 = klines['1m'].slice(-24);
    candleData = last24.map(k => {
      const range = Math.max(1e-9, k.h - k.l);
      const bodyPct = Math.abs(k.c - k.o) / range;
      return { bull: k.c >= k.o, h: 8 + bodyPct * 28 };
    });
    renderCandles();

    prevPrice = lastPrice;
    lastPrice = klines['1m'][klines['1m'].length - 1].c;
    updateHeaderPrice();
  }
}

function updateHeaderPrice() {
  if (lastPrice == null) return;
  const dp = decimalsFor(currentPair);
  const el = document.getElementById('headerPrice');
  el.textContent = lastPrice.toFixed(dp);
  el.className = 'price-value';
  if (prevPrice != null && lastPrice !== prevPrice) {
    el.classList.add(lastPrice > prevPrice ? 'up' : 'down');
  }

  if (openPrice24h != null) {
    const ch  = lastPrice - openPrice24h;
    const pct = (ch / openPrice24h) * 100;
    const chEl = document.getElementById('headerChange');
    chEl.textContent = `${ch >= 0 ? '+' : ''}${ch.toFixed(dp)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) 24h`;
    chEl.className = 'price-change ' + (ch >= 0 ? 'up' : 'down');
  }

  if (volume24h != null) {
    document.getElementById('volVal').textContent = formatVolume(volume24h) + ' ' + currentPair.replace('USDT','');
  }
}

// ── SIGNAL BOX
function updateSignal(direction, confluenceCount) {
  const box  = document.getElementById('signalBox');
  const text = document.getElementById('signalText');
  const tier = document.getElementById('signalTier');
  const dots = [0,1,2,3,4].map(i => document.getElementById(`cd${i}`));

  dots.forEach((d, i) => {
    d.className = `conf-dot${i < confluenceCount ? ` active ${direction}` : ''}`;
  });

  if (direction === 'long') {
    box.className = 'signal-box long';
    text.className = 'signal-text long';
    text.textContent = 'LONG ▲';
    tier.textContent = confluenceCount >= 4 ? '⭐ TIER 1 — HIGH CONVICTION' :
                       confluenceCount >= 3 ? '⭐ TIER 2 — STRONG SETUP'    :
                                              '⚡ TIER 3 — MODERATE';
  } else if (direction === 'short') {
    box.className = 'signal-box short';
    text.className = 'signal-text short';
    text.textContent = 'SHORT ▼';
    tier.textContent = confluenceCount >= 4 ? '⭐ TIER 1 — HIGH CONVICTION' :
                       confluenceCount >= 3 ? '⭐ TIER 2 — STRONG SETUP'    :
                                              '⚡ TIER 3 — MODERATE';
  } else {
    box.className = 'signal-box wait';
    text.className = 'signal-text wait';
    text.textContent = 'WAIT';
    tier.textContent = '— NO SETUP DETECTED —';
  }
}

// ── TRADE LEVELS (5m ATR based)
function updateLevels(dir) {
  if (lastPrice == null || !atrValues['5m']) return;
  const price = lastPrice;
  const atr5  = atrValues['5m'];
  const sl    = dir === 'long' ? price - atr5 * 2.5 : price + atr5 * 2.5;
  const tp    = dir === 'long' ? price + atr5       : price - atr5;
  const dp    = decimalsFor(currentPair);

  entryPrice = price; stopLoss = sl; takeProfit = tp; tradeDir = dir;

  document.getElementById('lvlEntry').textContent = price.toFixed(dp);
  document.getElementById('lvlSL').textContent    = sl.toFixed(dp);
  document.getElementById('lvlTP').textContent    = tp.toFixed(dp);
  document.getElementById('lvlRR').textContent    = '0.4 : 1';  // reward:risk
  document.getElementById('atrVal').textContent   = atr5.toFixed(dp);

  const volPct = (atr5 / price) * 100;
  document.getElementById('atrBarFill').style.width = `${Math.min(100, volPct * 40)}%`;
}

// ── EXIT MONITOR (1H EMA20 ± ATR1h)
function updateExit() {
  if (lastPrice == null || ema20_1h == null || !atrValues['1h']) return;
  const dp    = decimalsFor(currentPair);
  const close = lastPrice;
  const ema   = ema20_1h;
  const atrTh = atrValues['1h'];
  const dist  = Math.abs(close - ema);

  document.getElementById('exitClose').textContent = close.toFixed(dp);
  document.getElementById('exitEma').textContent   = ema.toFixed(dp);
  document.getElementById('exitAtr').textContent   = atrTh.toFixed(dp);
  document.getElementById('exitDist').textContent  = dist.toFixed(dp);

  const status = document.getElementById('exitStatus');
  if (!tradeOpen) {
    status.className = 'exit-status hold';
    status.textContent = '⏸ NO POSITION';
    return;
  }
  const exitNow = tradeDir === 'long'
    ? close < ema - atrTh
    : close > ema + atrTh;
  if (exitNow) {
    status.className = 'exit-status close';
    status.textContent = '🔴 MARKET CLOSE — EXIT NOW';
  } else {
    status.className = 'exit-status hold';
    status.textContent = '⏸ HOLD POSITION';
  }
}

// ── SESSIONS (crypto is 24/7 — kept as liquidity context)
function updateSessions() {
  const h = new Date().getUTCHours();
  const sessions = [
    { name: 'ASIAN',   utc: '00–06 UTC', active: h >= 0  && h < 6  },
    { name: 'LONDON',  utc: '08–10 UTC', active: h >= 8  && h < 10 },
    { name: 'NY OPEN', utc: '13–15 UTC', active: h >= 13 && h < 15 },
    { name: 'OVERLAP', utc: '13–17 UTC', active: h >= 13 && h < 17 },
  ];
  document.getElementById('sessionCards').innerHTML = sessions.map(s => `
    <div class="session-card ${s.active ? 'active' : ''}">
      <div class="session-name">${s.name}</div>
      <div class="session-time">${s.utc}</div>
      <div class="session-badge">${s.active ? '✅ ACTIVE' : '○ WAITING'}</div>
    </div>
  `).join('');
}

// ── LOG
function addLog(msg, type = 'info') {
  const list  = document.getElementById('logList');
  const now   = new Date().toLocaleTimeString();
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `<div class="log-time">${now} — ${currentPair}</div><div class="log-msg">${msg}</div>`;
  list.prepend(entry);
  while (list.children.length > 80) list.removeChild(list.lastChild);
}

// ── EVALUATE SIGNAL
function evaluate() {
  const osCount = Object.values(rsiValues).filter(v => v <= 30).length;
  const obCount = Object.values(rsiValues).filter(v => v >= 70).length;
  const totalTF = Object.keys(rsiValues).length;

  if (totalTF < TFS.length) {
    updateSignal(null, 0);
    updateExit();
    return;
  }

  if (osCount >= 3 && !tradeOpen) {
    updateSignal('long', osCount);
    updateLevels('long');
    tradeOpen = true;
    const dp = decimalsFor(currentPair);
    addLog(`🟢 LONG — ${osCount}/5 TFs oversold · Entry ${entryPrice?.toFixed(dp)} · SL ${stopLoss?.toFixed(dp)} · TP ${takeProfit?.toFixed(dp)}`, 'long');
  } else if (obCount >= 3 && !tradeOpen) {
    updateSignal('short', obCount);
    updateLevels('short');
    tradeOpen = true;
    const dp = decimalsFor(currentPair);
    addLog(`🔴 SHORT — ${obCount}/5 TFs overbought · Entry ${entryPrice?.toFixed(dp)} · SL ${stopLoss?.toFixed(dp)} · TP ${takeProfit?.toFixed(dp)}`, 'short');
  } else if (tradeOpen) {
    const activeCount = tradeDir === 'long' ? osCount : obCount;
    updateSignal(tradeDir, Math.max(activeCount, 1));
    if (activeCount < 2) {
      addLog('⬛ Confluence lost — monitoring exit', 'exit');
      tradeOpen = false;
      updateSignal(null, 0);
    }
  } else {
    updateSignal(null, 0);
  }

  updateExit();
}

// ── BINANCE REST (with host failover)
async function fetchKlines(symbol, interval) {
  let lastErr;
  for (let attempt = 0; attempt < REST_HOSTS.length; attempt++) {
    const host = REST_HOSTS[(restHostIdx + attempt) % REST_HOSTS.length];
    const url  = `${host}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${KLINE_LIMIT}`;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const raw = await r.json();
      restHostIdx = (restHostIdx + attempt) % REST_HOSTS.length;
      return raw.map(k => ({
        t: k[0],
        o: parseFloat(k[1]),
        h: parseFloat(k[2]),
        l: parseFloat(k[3]),
        c: parseFloat(k[4]),
        v: parseFloat(k[5]),
      }));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error('All REST hosts failed');
}

async function fetch24h(symbol) {
  for (let attempt = 0; attempt < REST_HOSTS.length; attempt++) {
    const host = REST_HOSTS[(restHostIdx + attempt) % REST_HOSTS.length];
    try {
      const r = await fetch(`${host}/api/v3/ticker/24hr?symbol=${symbol}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      return {
        open:   parseFloat(d.openPrice),
        last:   parseFloat(d.lastPrice),
        volume: parseFloat(d.volume),
      };
    } catch (_) {}
  }
  return null;
}

async function warmup(symbol) {
  addLog(`⏳ Fetching ${symbol} history…`, 'info');
  setBadge('LOADING', 'warn');
  try {
    const [klineResults, ticker24h] = await Promise.all([
      Promise.all(TFS.map(tf => fetchKlines(symbol, tf))),
      fetch24h(symbol),
    ]);
    TFS.forEach((tf, i) => { klines[tf] = klineResults[i]; });

    if (ticker24h) {
      openPrice24h = ticker24h.open;
      volume24h    = ticker24h.volume;
    }

    recompute();
    evaluate();
    setBadge('LIVE — BINANCE', 'ok');
    addLog(`✅ ${KLINE_LIMIT} bars × 5 TFs loaded via ${new URL(REST_HOSTS[restHostIdx]).host}`, 'info');
  } catch (e) {
    setBadge('REST ERROR', 'error');
    addLog(`⚠️ ${e.message} — Binance may be blocked in your region`, 'exit');
  }
}

// ── BINANCE WEBSOCKETS (one per timeframe, with host failover)
function openSockets(symbol) {
  closeSockets();
  const lower = symbol.toLowerCase();

  TFS.forEach(tf => {
    const connect = () => {
      const host = WS_HOSTS[wsHostIdx % WS_HOSTS.length];
      const ws = new WebSocket(`${host}/ws/${lower}@kline_${tf}`);

      ws.onopen = () => {
        if (tf === '1m') addLog(`🔌 WS online @ ${new URL(host).host}`, 'info');
      };

      ws.onmessage = ev => {
        const msg = JSON.parse(ev.data);
        const k   = msg.k;
        if (!k) return;
        const bar = {
          t: k.t,
          o: parseFloat(k.o),
          h: parseFloat(k.h),
          l: parseFloat(k.l),
          c: parseFloat(k.c),
          v: parseFloat(k.v),
        };
        const arr = klines[tf];
        if (!arr || !arr.length) return;
        const last = arr[arr.length - 1];
        if (bar.t === last.t) {
          arr[arr.length - 1] = bar;
        } else if (bar.t > last.t) {
          arr.push(bar);
          if (arr.length > KLINE_LIMIT) arr.shift();
        }
        if (tf === '1m' || k.x) {
          recompute();
          evaluate();
        }
      };

      ws.onerror = () => {
        setBadge('WS ERROR', 'error');
      };

      ws.onclose = () => {
        if (currentPair.toLowerCase() === lower) {
          // Try the other host next time, reconnect in 2.5s
          wsHostIdx = (wsHostIdx + 1) % WS_HOSTS.length;
          setTimeout(() => {
            if (currentPair.toLowerCase() === lower) connect();
          }, 2500);
        }
      };

      sockets[tf] = ws;
    };
    connect();
  });
}

function closeSockets() {
  Object.values(sockets).forEach(ws => {
    try { ws.onclose = null; ws.close(); } catch (_) {}
  });
  sockets = {};
}

// ── PAIR SWITCH
async function changePair() {
  currentPair = document.getElementById('pairSelect').value;
  tradeOpen = false; tradeDir = null;
  entryPrice = stopLoss = takeProfit = null;
  rsiValues = {}; atrValues = {}; klines = {};
  ema20_1h = null; lastPrice = null; prevPrice = null;
  openPrice24h = null; volume24h = null;

  ['lvlEntry','lvlSL','lvlTP','lvlRR','atrVal','exitClose','exitEma','exitAtr','exitDist','headerPrice','headerChange','volVal']
    .forEach(id => { const el = document.getElementById(id); if (el) el.textContent = '—'; });
  document.getElementById('atrBarFill').style.width = '0%';
  document.getElementById('headerPrice').className = 'price-value';
  document.getElementById('headerChange').className = 'price-change';
  updateSignal(null, 0);

  TFS.forEach(tf => {
    const v = document.getElementById(`rval_${tf}`); if (v) v.textContent = '—';
    const s = document.getElementById(`rsig_${tf}`); if (s) { s.textContent = 'NEUTRAL'; s.className = 'rsi-signal neutral'; }
    const c = document.getElementById(`card_${tf}`); if (c) c.className = 'rsi-card';
    const f = document.getElementById(`gfill_${tf}`); if (f) f.style.strokeDashoffset = 141.4;
  });

  addLog(`🔄 Switched to ${currentPair}`, 'info');
  setBadge('CONNECTING', 'warn');
  closeSockets();
  await warmup(currentPair);
  openSockets(currentPair);
}

// ── CLOCK / SESSIONS TICK
function tickClock() {
  document.getElementById('clock').textContent = new Date().toLocaleTimeString();
  updateSessions();
}

// ── BOOT
document.getElementById('pairSelect').addEventListener('change', changePair);

initRsiGrid();
updateSessions();
tickClock();
setInterval(tickClock, 1000);

(async () => {
  await warmup(currentPair);
  openSockets(currentPair);
})();
