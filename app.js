// HK 研究：手機只看結果。資料由 Mac 算好上傳到 Apps Script＋試算表，App 用密碼讀取。
'use strict';

const APP_VERSION = '1.0.0';
const LS = { cfg: 'sr-cfg', cache: 'sr-cache' };
const TYPES = ['snapshot', 'theme', 'card', 'trade', 'nav', 'monthly', 'report'];
const STALE_MS = 10 * 60 * 1000;   // 超過 10 分鐘沒更新，回到 App 時自動更新

const state = { cfg: null, raw: null, data: null, updated: '', loading: false, error: '', status: null, vapid: '', sub: null, subChecked: false, lastFetch: 0 };

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 1) => (x == null || isNaN(x) ? '—' : Number(x).toFixed(d));
const sign = (x, d = 1) => { if (x == null || isNaN(x)) return '—'; const v = Number(Number(x).toFixed(d)); return (v > 0 ? '+' : '') + (v === 0 ? (0).toFixed(d) : v.toFixed(d)) + '%'; };
const cls = x => (x == null ? '' : x > 0 ? 'up' : x < 0 ? 'down' : '');
const nowText = () => new Date().toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

let toastTimer = 0;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- 資料 ---------- */
// raw 的格式：{type: {key: {version, updated, data}}}；parseAll 把切段的資料接回並解析 JSON
function parseAll(raw) {
  const out = {};
  TYPES.forEach(type => {
    const rows = (raw && raw[type]) || {}, parts = {}, items = {};
    Object.keys(rows).forEach(key => {
      const m = key.match(/^(.*)#(\d+)\/(\d+)$/);
      if (m) { (parts[m[1]] = parts[m[1]] || { n: +m[3], p: {} }).p[+m[2]] = rows[key].data; return; }
      try { items[key] = JSON.parse(rows[key].data); } catch (e) { /* 壞資料略過 */ }
    });
    Object.keys(parts).forEach(k => {
      const x = parts[k]; if (Object.keys(x.p).length !== x.n) return;   // 段落不齊就先不顯示
      try { items[k] = JSON.parse(Array.from({ length: x.n }, (_, i) => JSON.parse(x.p[i + 1])._part).join('')); } catch (e) {}
    });
    out[type] = items;
  });
  return out;
}

async function api(action, payload) {
  if (!state.cfg || !state.cfg.url) throw new Error('請先到設定填 Apps Script 網址與密碼');
  const res = await fetch(state.cfg.url, { method: 'POST', body: JSON.stringify({ key: state.cfg.key, action, payload: payload || {} }), headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
  let j; try { j = await res.json(); } catch (e) { throw new Error('後端沒有回應正確格式（可能尚未授權部署）'); }
  if (!j.ok) throw new Error(j.error === 'unauthorized' ? '密碼不對' : j.error || '讀取失敗');
  return j;
}

async function refresh(manual) {
  if (!state.cfg || !state.cfg.url || lock.locked || state.loading) return;
  state.loading = true; state.error = ''; render();
  try {
    const since = {};
    TYPES.forEach(t => { since[t] = {}; Object.entries((state.raw && state.raw[t]) || {}).forEach(([k, v]) => { since[t][k] = v.version; }); });
    const j = await api('read', { since });
    const raw = state.raw || {};
    TYPES.forEach(t => {
      const d = j.data[t] || { keys: [], rows: [] }, cur = raw[t] || {}, next = {};
      d.keys.forEach(k => { if (cur[k]) next[k] = cur[k]; });   // 後端已刪除的就丟掉
      d.rows.forEach(r => { next[r.key] = { version: r.version, updated: r.updated, data: r.data }; });
      raw[t] = next;
    });
    state.raw = raw; state.data = parseAll(raw); state.status = j.status; state.vapid = j.vapid || '';
    state.updated = nowText(); state.lastFetch = Date.now();
    await persist();
    if (manual) toast('已更新');
  } catch (e) { state.error = e.message; if (manual) toast(e.message); }
  state.loading = false; render();
}

function loadPlain() {
  try { state.cfg = JSON.parse(localStorage.getItem(LS.cfg) || 'null'); } catch (e) { state.cfg = null; }
  try {
    const c = JSON.parse(localStorage.getItem(LS.cache) || 'null');
    if (c) { state.raw = c.raw; state.updated = c.updated; state.data = parseAll(c.raw); }
  } catch (e) {}
}

/* ---------- 畫面元件 ---------- */
const route = () => (location.hash || '#home').slice(1);

function header(title, sub) {
  const busy = state.loading ? '⏳' : '↻';
  return `<div class="top"><div style="flex:1"><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    <button class="icon-btn" id="btnRefresh" aria-label="更新">${busy}</button>
    <a class="icon-btn" href="#settings" style="display:flex;align-items:center;justify-content:center;text-decoration:none" aria-label="設定">⚙︎</a></div>`;
}
function updatedLine() {
  const snap = state.data && state.data.snapshot.latest;
  const parts = [];
  if (snap && snap.asof) parts.push('資料日 ' + esc(snap.asof));
  if (state.updated) parts.push('App 更新 ' + esc(state.updated));
  if (state.error) parts.push(`<span class="err">${esc(state.error)}</span>`);
  return parts.join('・');
}
// 相對 0050 的橫條：中線＝0，紅＝強於 0050、綠＝弱於 0050（台股紅漲綠跌）
function bar(x, maxAbs) {
  if (x == null) return '<div class="bar-track"><span class="mid"></span></div>';
  const w = Math.min(50, Math.abs(x) / maxAbs * 50), color = x >= 0 ? 'var(--up)' : 'var(--down)';
  const pos = x >= 0 ? `left:50%;width:${w}%` : `left:${50 - w}%;width:${w}%`;
  return `<div class="bar-track"><span class="mid"></span><i style="${pos};background:${color}"></i></div>`;
}
const themeTags = t => (t.cluster ? '<span class="tag ok">資金群聚</span>' : '') + (t.cycle ? '<span class="tag gold">循環</span>' : '');
function themeRows(list) {
  const maxAbs = Math.max(10, ...list.map(t => Math.abs(t.excess || 0)));
  return list.map(t => `<a class="bar-row" href="#theme/${esc(t.id)}" style="color:inherit;text-decoration:none">
    <span class="nm">${esc(t.name)}</span>${bar(t.excess, maxAbs)}<span class="num ${cls(t.excess)}">${sign(t.excess)}</span></a>`).join('');
}
const placeholder = (title, text) => `<div class="card"><h3>${title}</h3><div class="empty">${text}</div></div>`;

/* ---------- 各頁 ---------- */
function pageHome() {
  const d = state.data;
  if (!state.cfg || !state.cfg.url) return header('HK 研究') + `<div class="card"><h3>開始使用</h3><p class="msg">到右上角 ⚙︎ 設定，填入 Apps Script 網址與密碼。</p><a class="btn" href="#settings" style="text-align:center;text-decoration:none">前往設定</a></div>`;
  const snap = d && d.snapshot.latest;
  if (!snap) return header('HK 研究', updatedLine()) + `<div class="card"><div class="empty">${state.loading ? '讀取中…' : '還沒有資料。Mac 第一次上傳後，下拉或按 ↻ 更新。'}</div></div>`;
  const R = snap.regime;
  const regime = R
    ? `<div class="light"><span class="dot" style="color:${{ '多頭': 'var(--down)', '盤整': 'var(--warn)', '空頭': 'var(--up)' }[R.state] || 'var(--sub)'};background:currentColor"></span>
        <div><div class="state-big">${esc(R.state)}</div><div class="cap">主動部位上限 ${Math.round((R.active_cap || 0) * 100)}%${R.pause_new_buys ? '・暫停新開倉' : ''}</div></div></div>
       ${(R.reasons || []).map(x => `<div class="cap">・${esc(x)}</div>`).join('')}`
    : `<div class="light"><span class="dot" style="color:var(--sub);background:currentColor;opacity:.35"></span><div><div class="state-big" style="color:var(--sub)">建置中</div><div class="cap">大盤三態與警示旗標程式上線後顯示（階段 A4）</div></div></div>`;
  const all = Object.values(d.theme);
  return header('HK 研究', updatedLine()) +
    `<div class="card"><h3>大盤狀態</h3>${regime}</div>
     <div class="card"><h3>族群熱度<span class="r">近 60 日相對 0050</span></h3>
       <div class="cap" style="margin:0 0 4px">最強</div>${themeRows(snap.themesTop.map(t => d.theme[t.id] || t))}
       <div class="cap" style="margin:10px 0 4px">最弱</div>${themeRows(snap.themesBottom.map(t => d.theme[t.id] || t))}
       <a class="btn alt" href="#themes" style="text-align:center;text-decoration:none">看全部 ${all.length} 個族群</a></div>
     <div class="card"><h3>資金群聚</h3>${snap.clusterThemes.length ? snap.clusterThemes.map(n => `<span class="tag ok" style="margin:0 6px 6px 0;font-size:13px">${esc(n)}</span>`).join('') : '<div class="msg">目前沒有族群同時符合三個條件</div>'}
       <p class="cap">條件：相對 0050 強 5% 以上、中大型股至少 3 檔站上季線與年線、至少 1 檔接近 52 週新高。</p></div>
     ${snap.ledger ? '' : placeholder('模擬單 vs 0050', '選股機制定案、模擬單開始後顯示')}
     <div class="card"><h3>待處理</h3>${snap.todo && snap.todo.length ? snap.todo.map(x => `<div class="kv"><span>${esc(x.date || '')}</span><span>${esc(x.text || '')}</span></div>`).join('') : '<div class="msg">沒有</div>'}</div>`;
}

function pageThemes() {
  const d = state.data, all = d ? Object.values(d.theme) : [];
  if (!all.length) return header('族群', updatedLine()) + placeholder('族群', '還沒有資料');
  all.sort((a, b) => (b.excess == null ? -999 : b.excess) - (a.excess == null ? -999 : a.excess));
  const maxAbs = Math.max(10, ...all.map(t => Math.abs(t.excess || 0)));
  return header('族群', updatedLine()) + `<div class="card"><h3>族群熱度<span class="r">近 60 日相對 0050</span></h3>
    ${all.map(t => `<a class="list-item" href="#theme/${esc(t.id)}">
      <div style="display:flex;align-items:center"><b style="font-weight:600">${esc(t.name)}</b>${themeTags(t)}<span class="num ${cls(t.excess)}" style="margin-left:auto">${sign(t.excess)}</span></div>
      <div style="margin:6px 0 2px">${bar(t.excess, maxAbs)}</div>
      <div class="cap">60 日 ${sign(t.ret60)}・站上季線 ${fmt(t.breadth60, 0)}%・中大型站上季年線 ${fmt(t.bigUp, 0)}/${fmt(t.bigN, 0)}・龍頭 ${esc(t.leader)}</div></a>`).join('')}</div>`;
}

function pageTheme(id) {
  const t = state.data && state.data.theme[id];
  if (!t) return header('族群') + placeholder('找不到這個族群', '可能已在族群字典改版時移除');
  const yes = b => (b ? '✓' : '');
  return header(t.name, updatedLine()) + `<div class="card"><h3>需求機制${themeTags(t)}</h3><p style="margin:0">${esc(t.mechanism)}</p><p class="cap">供應鏈位置：${esc(t.layer)}${t.cycle ? '・景氣循環族群：本益比要反過來看' : ''}</p></div>
    <div class="card"><h3>熱度</h3>
      <div class="kv"><span>相對 0050（60 日）</span><span class="${cls(t.excess)}">${sign(t.excess)}</span></div>
      <div class="kv"><span>族群 60 日報酬</span><span class="${cls(t.ret60)}">${sign(t.ret60)}</span></div>
      <div class="kv"><span>站上季線比例</span><span>${fmt(t.breadth60, 0)}%</span></div>
      <div class="kv"><span>中大型站上季線與年線</span><span>${fmt(t.bigUp, 0)} / ${fmt(t.bigN, 0)}</span></div>
      <div class="kv"><span>接近 52 週新高</span><span>${fmt(t.nearHigh, 0)} 檔</span></div></div>
    <div class="card"><h3>成分股<span class="r">市值由大到小</span></h3><div class="scroll"><table>
      <tr><th>代號</th><th>名稱</th><th>市值億</th><th>60日</th><th>動能</th><th>季線</th><th>年線</th><th>距高</th></tr>
      ${t.members.map(m => `<tr><td>${esc(m.code)}</td><td style="${m.big ? 'font-weight:700' : 'color:var(--sub)'}">${esc(m.name)}</td><td>${m.cap == null ? '—' : Math.round(m.cap).toLocaleString()}</td>
        <td class="${cls(m.ret60)}">${sign(m.ret60, 0)}</td><td class="${cls(m.mom)}">${sign(m.mom, 0)}</td><td>${yes(m.above60)}</td><td>${yes(m.above240)}</td>
        <td>${m.dist52 == null ? '—' : sign(m.dist52, 0).replace('+', '')}</td></tr>`).join('')}
    </table></div><p class="cap">動能＝12 個月扣最近 1 個月漲幅；距高＝距 52 週高點；名稱粗體＝中大型（市值 ≥ 300 億且 20 日均成交值 ≥ 3 億），灰色＝未達門檻只觀察。</p></div>`;
}

const pageCards = () => header('研究卡', updatedLine()) + placeholder('研究卡', '選股機制定案後，每月研究的候選與持有股票會在這裡（論點、證偽條件、紅隊意見、追蹤紀錄）。');
const pageLedger = () => header('模擬單', updatedLine()) + placeholder('模擬單', '選股機制定案後開始。會顯示持倉、交易紀錄、每月對帳 0050。');
const pageReports = () => header('報告', updatedLine()) + placeholder('報告', '週報、月報、季報會放在這裡。');

function pageSettings() {
  const c = state.cfg || {}, st = state.status;
  const pushOk = 'PushManager' in window && 'serviceWorker' in navigator;
  return header('設定') + `<div class="card"><h3>連線</h3>
      <label class="field"><span>Apps Script 網址</span><input id="cfgUrl" value="${esc(c.url || '')}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off"></label>
      <label class="field"><span>密碼</span><input id="cfgKey" type="password" value="${esc(c.key || '')}" autocomplete="current-password"></label>
      <button class="btn" id="cfgSave">儲存並測試</button></div>
    ${securitySection(state.canBio)}
    <div class="card"><h3>通知</h3>
      <p class="cap" style="margin:0 0 10px">每天晚上 Mac 算完推一則每日摘要；大盤狀態改變、警示旗標、研究卡證偽條件觸發時立即推播。</p>
      ${!pushOk ? '<p class="msg">這個瀏覽器不支援推播。iPhone 請先「加入主畫面」，再從主畫面打開。</p>'
        : state.sub ? '<div class="kv"><span>這台裝置</span><span>已開啟</span></div><button class="btn alt" id="pushTest">送一則測試通知</button><button class="btn ghost" id="pushOff">關閉這台裝置的通知</button>'
        : '<button class="btn" id="pushOn">開啟這台裝置的通知</button>'}</div>
    <div class="card"><h3>狀態</h3>
      <div class="kv"><span>App 版本</span><span>${APP_VERSION}</span></div>
      <div class="kv"><span>後端版本</span><span>${st ? st.scriptVersion : '—'}</span></div>
      <div class="kv"><span>Mac 最後上傳</span><span>${esc(st ? st.lastPublish || '—' : '—')}</span></div>
      <div class="kv"><span>最後推播</span><span>${esc(st ? st.lastPush || '—' : '—')}</span></div>
      <div class="kv"><span>開啟通知的裝置</span><span>${st ? st.devices.length : '—'}</span></div>
      <div class="kv"><span>App 更新</span><span>${esc(state.updated || '—')}</span></div>
      <button class="btn ghost" id="clearCache">清除這台裝置的快取資料</button></div>`;
}

/* ---------- 綁定事件 ---------- */
function bindCommon() {
  const r = $('#btnRefresh'); if (r) r.addEventListener('click', () => refresh(true));
}
function bindSettings() {
  $('#cfgSave').addEventListener('click', async () => {
    const url = $('#cfgUrl').value.trim(), key = $('#cfgKey').value.trim();
    if (!/^https:\/\/script\.google\.com\//.test(url) || !key) { toast('請填正確的網址與密碼'); return; }
    const old = state.cfg; state.cfg = { url, key };
    try { await api('status'); } catch (e) { state.cfg = old; toast('測試失敗：' + e.message); return; }
    if (lockEnabled()) await rewrapPassword(key);
    await persist(); toast('✓ 已連線'); await refresh();
  });
  bindSecurity();
  const on = $('#pushOn'); if (on) on.addEventListener('click', subscribe);
  const off = $('#pushOff'); if (off) off.addEventListener('click', unsubscribe);
  const test = $('#pushTest'); if (test) test.addEventListener('click', async () => { try { toast((await api('test')).message); } catch (e) { toast(e.message); } });
  $('#clearCache').addEventListener('click', async () => {
    if (!confirm('清除後要重新讀取資料（設定與密碼保留）。確定嗎？')) return;
    state.raw = null; state.data = null; state.updated = ''; await persist(); render(); refresh(true);
  });
}

/* ---------- 推播訂閱 ---------- */
const b64key = s => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); };
async function checkSub() {
  try { const reg = await navigator.serviceWorker.getRegistration(); state.sub = reg ? await reg.pushManager.getSubscription() : null; }
  catch (e) { state.sub = null; }
  state.subChecked = true; if (route() === 'settings') render();
}
async function subscribe() {
  const perm = await Notification.requestPermission();   // iOS 要在按鈕事件裡第一個呼叫
  if (perm !== 'granted') { toast('沒有允許通知；可到 iPhone 設定 → 通知 → HK 研究 打開'); return; }
  if (!state.vapid) { toast('還沒讀到通知金鑰，請先按 ↻ 更新'); return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(state.vapid) });
    const device = (/iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : '電腦') + ' ' + new Date().toLocaleDateString('zh-TW');
    toast('✓ ' + (await api('sub', { sub: sub.toJSON(), device })).message);
    state.sub = sub; render();
  } catch (e) { toast('開啟失敗：' + e.message); }
}
async function unsubscribe() {
  try {
    const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
    if (sub) { await api('unsub', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    state.sub = null; toast('✓ 已關閉這台裝置的通知'); render();
  } catch (e) { toast('關閉失敗：' + e.message); }
}

/* ---------- 主畫面 ---------- */
function tabs() {
  const r = route(), on = k => (r === k || r.startsWith(k + '/') || (k === 'themes' && r.startsWith('theme/')) ? 'on' : '');
  return [['home', '◉', '總覽'], ['themes', '▤', '族群'], ['cards', '❏', '研究卡'], ['ledger', '≋', '模擬單'], ['reports', '☰', '報告']]
    .map(([k, i, t]) => `<a href="#${k}" class="${on(k)}"><b>${i}</b>${t}</a>`).join('');
}
function render() {
  const app = $('#app'), nav = $('#tabs');
  if (lock.locked) { nav.style.display = 'none'; app.innerHTML = pageLock(); bindLock(); return; }
  nav.style.display = ''; nav.innerHTML = tabs();
  const r = route();
  app.innerHTML = r === 'settings' ? pageSettings() : r === 'themes' ? pageThemes() : r.startsWith('theme/') ? pageTheme(decodeURIComponent(r.slice(6)))
    : r === 'cards' ? pageCards() : r === 'ledger' ? pageLedger() : r === 'reports' ? pageReports() : pageHome();
  bindCommon();
  if (r === 'settings') bindSettings();
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { lock.hiddenAt = Date.now(); return; }
  if (lockEnabled() && lock.hiddenAt && Date.now() - lock.hiddenAt > RELOCK_SEC * 1000) { relock(); return; }
  if (Date.now() - state.lastFetch > STALE_MS) refresh();
});

(async function init() {
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('sw.js'); } catch (e) {}
    navigator.serviceWorker.addEventListener('message', ev => { if (ev.data && ev.data.type === 'open') location.hash = ev.data.hash || '#home'; });
    checkSub();
  }
  state.canBio = await bioAvailable();
  loadLockRecord();
  if (!lockEnabled()) loadPlain();
  render();
  if (!lock.locked) refresh();
})();
