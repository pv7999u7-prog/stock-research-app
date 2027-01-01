// HK 研究：手機只看結果。資料由 Mac 算好上傳到 Apps Script＋試算表，App 用密碼讀取。
'use strict';

const APP_VERSION = '1.20.0';
const LS = { cfg: 'sr-cfg', cache: 'sr-cache' };
const TYPES = ['snapshot', 'theme', 'card', 'trade', 'nav', 'monthly', 'report'];
const STALE_MS = 10 * 60 * 1000;   // 超過 10 分鐘沒更新，回到 App 時自動更新

const state = { cfg: null, raw: null, data: null, updated: '', loading: false, error: '', status: null, vapid: '', sub: null, unread: [], focus: false, subChecked: false, lastFetch: 0 };

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 1) => (x == null || isNaN(x) ? '—' : Number(x).toFixed(d));
const sign = (x, d = 1) => { if (x == null || isNaN(x)) return '—'; const v = Number(Number(x).toFixed(d)); return (v > 0 ? '+' : '') + (v === 0 ? (0).toFixed(d) : v.toFixed(d)) + '%'; };
const cls = x => (x == null || Math.abs(x) < .05 ? '' : x > 0 ? 'up' : 'down');   // 顯示成 0.0 的不上色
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
    const rows = (raw && raw[type]) || {}, sets = {}, items = {}, ver = {};
    Object.keys(rows).forEach(key => {   // 段數改變時舊段會留著：同一組＝同名、同段數、同版本
      const m = key.match(/^(.*)#(\d+)\/(\d+)$/), v = +rows[key].version || 0, k = m ? m[1] : key, n = m ? +m[3] : 1, id = JSON.stringify([k, m ? n : 0, v]);
      (sets[id] = sets[id] || { k, n, v, cut: !!m, p: {} }).p[m ? +m[2] : 1] = rows[key].data;
    });
    Object.values(sets).forEach(x => {
      if (Object.keys(x.p).length !== x.n || (x.k in items && ver[x.k] >= x.v)) return;   // 段落不齊就先不顯示；只留最新的一組
      try { items[x.k] = JSON.parse(x.cut ? Array.from({ length: x.n }, (_, i) => JSON.parse(x.p[i + 1])._part).join('') : x.p[1]); ver[x.k] = x.v; } catch (e) { /* 壞資料略過 */ }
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
const route = () => (location.hash || '#home').slice(1).split('?')[0];

function header(title, sub) {
  const busy = state.loading ? '⏳' : '↻';
  const back = /^(stock|card|chain|theme)\/|^settings$/.test(route()) ? '<button class="icon-btn" id="btnBack" aria-label="返回">‹</button>' : '';
  return `<div class="top">${back}<div style="flex:1;min-width:0"><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    <button class="icon-btn" id="btnRefresh" aria-label="更新">${busy}</button>
    <a class="icon-btn" href="#settings" style="display:flex;align-items:center;justify-content:center;text-decoration:none" aria-label="設定">⚙︎</a></div>`;
}
function mktLine() {
  const u = state.data && state.data.snapshot.us;
  return isUS() || route().startsWith('card/US:') ? [u && '美股資料日 ' + esc(u.asof), state.updated && 'App 更新 ' + esc(state.updated)].filter(Boolean).join('・') : updatedLine();
}
function updatedLine() {
  const snap = state.data && state.data.snapshot.latest;
  const parts = [];
  if (snap && snap.asof) parts.push('資料日 ' + esc(snap.asof));
  if (state.updated && !route().includes('/')) parts.push('App 更新 ' + esc(state.updated));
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

// 市場背景：沿用投資總覽早上查好的資料，不另外搜尋
function marketCard() {
  const m = rep('R:market'); if (!m) return '';
  return `<div class="card"><h3>市場背景<span class="r">${esc(m.date)} 早上</span></h3>${m.ix.map(x => kv(esc(x.name), `${Number(x.v).toLocaleString()}（${sign(x.d)}）`, cls(x.d))).join('')}
    <details class="more"><summary class="btn alt" style="text-align:center;list-style:none"><span class="m0">看新聞重點與行事曆 ▾</span><span class="m1">收起 ▴</span></summary>${[['國際', m.us], ['台股', m.tw], ['族群', m.sector], ['接下來', m.ahead]].filter(z => z[1].length).map(z => `<div class="cap" style="margin-top:10px">${z[0]}</div>${li(z[1])}`).join('')}</details>
    <p class="cap">來自投資總覽的盤前報告，只供參考，不影響模擬單。</p></div>`;
}
/* ---------- 各頁 ---------- */
function pageHome() {
  const d = state.data;
  if (!state.cfg || !state.cfg.url) return header('HK 研究') + `<div class="card"><h3>開始使用</h3><p class="msg">到右上角 ⚙︎ 設定，填入 Apps Script 網址與密碼。</p><a class="btn" href="#settings" style="text-align:center;text-decoration:none">前往設定</a></div>`;
  const snap = d && d.snapshot.latest;
  if (!snap) return header('HK 研究', updatedLine()) + `<div class="card"><div class="empty">${state.loading ? '讀取中…' : '還沒有資料。Mac 第一次上傳後，下拉或按 ↻ 更新。'}</div></div>`;
  const R = snap.regime;
  const regime = R
    ? `<div class="light"><span class="dot" style="color:${{ '多頭': 'var(--down)', '盤整': 'var(--warn)', '空頭': 'var(--up)' }[R.state] || 'var(--sub)'};background:currentColor"></span>
        <div><div class="state-big">${esc(R.state)}</div><div class="cap">今天加權 ${sign(R.day_chg * 100)}・只供參考，不影響模擬單換股</div></div></div>
       ${(R.reasons || []).map(x => `<div class="cap">・${esc(x)}</div>`).join('')}`
    : `<div class="light"><span class="dot" style="color:var(--sub);background:currentColor;opacity:.35"></span><div><div class="state-big" style="color:var(--sub)">建置中</div><div class="cap">大盤三態與警示旗標程式上線後顯示（階段 A4）</div></div></div>`;
  const all = Object.values(d.theme);
  return header('HK 研究', updatedLine()) +
    `${realHome()}${snap.ledger ? ledgerCard(snap.ledger) : ''}${US_ON && d.snapshot.us ? ledgerCard(d.snapshot.us.ledger, '美股模擬單 vs SPY') : ''}<div class="card" data-u="regime"><h3>台股大盤狀態</h3>${regime}</div>${marketCard()}
     <div class="card"><h3>族群熱度<span class="r">近 60 日相對 0050</span></h3>
       <div class="cap" style="margin:0 0 4px">最強</div>${themeRows(snap.themesTop.map(t => d.theme[t.id] || t))}
       <div class="cap" style="margin:10px 0 4px">最弱</div>${themeRows(snap.themesBottom.map(t => d.theme[t.id] || t))}
       <a class="btn alt" href="#themes" style="text-align:center;text-decoration:none">看全部 ${all.length} 個族群</a></div>
     <div class="card"><h3>資金群聚</h3>${snap.clusterThemes.length ? snap.clusterThemes.map(n => `<span class="tag ok" style="margin:0 6px 6px 0;font-size:13px">${esc(n)}</span>`).join('') : '<div class="msg">目前沒有族群同時符合三個條件</div>'}
       <p class="cap">條件：相對 0050 強 5% 以上、中大型股至少 3 檔站上季線與年線、至少 1 檔接近 52 週新高。</p></div>
     <div class="card"><h3>待處理</h3>${snap.todo && snap.todo.length ? snap.todo.map(x => `<div class="kv"><span>${esc(x.date || '')}</span><span>${esc(x.text || '')}</span></div>`).join('') : '<div class="msg">沒有</div>'}</div>`;
}

const seg = (l, k) => `<div class="seg">${l.map(([x, t]) => `<a class="${k === x ? 'on' : ''}" href="#${x}">${t}</a>`).join('')}</div>`;
const segThemes = k => seg([['ref', '綜合參考'], ['radar', '題材雷達'], ['chains', '產業鏈'], ['themes', '族群熱度']], k);
const rep = k => state.data && state.data.report[k];
const SUP = { '有': ['有營收支撐', 'ok'], '普通': ['營收普通', ''], '沒有': ['沒有營收支撐', 'warn'] };
const supTag = x => { const [t, c] = SUP[x] || [x, '']; return `<span class="tag ${c}">${esc(t)}</span>`; };
const GR = { '成長放緩': 'gold', '營收衰退': 'warn', '另有故事': '', '成長來源不明': '', '已兌現': 'ok', '純但未兌現': 'gold', '未兌現': 'gold', '股價先跑': 'warn', '沾邊': '', '純度不明': '' };
const li = l => (l || []).filter(x => x && !/(^|：)(null|None|undefined)?$/.test(x)).map(x => `<p class="msg" style="margin:6px 0">・${esc(String(x).replace(/null/g, '「查無」'))}</p>`).join('');
// 綜合參考：R:link 由 Mac 每天算好；只供對照，不影響模擬單
const OP = { '加分': 'ok', '中性': '', '留意': 'warn' }, LB = { '題材帶動': 'ok', '還沒反映': 'gold', '營收衰退': 'warn', '沾邊': 'warn' };
const lk = sid => { const o = rep('R:link'); return o && o.stocks[sid]; };
const lkTags = (sid, all) => { const z = lk(sid); return z ? `${all || z.op !== '中性' ? `<span class="tag ${OP[z.op]}">參考：${esc(z.op)}</span>` : ''}<span class="tag ${LB[z.lab] || ''}">產業鏈：${esc(z.lab)}</span>` : ''; };
const more = (l, f, n = 5, u = '檔') => l.slice(0, n).map(f).join('') + (l.length > n ? `<details class="more"><summary class="btn alt" style="text-align:center;list-style:none"><span class="m0">看其他 ${l.length - n} ${u} ▾</span><span class="m1">收起 ▴</span></summary>${l.slice(n).map(f).join('')}</details>` : '');
/* 右邊：小圖＋當日漲跌（大字）＋一行小字 */
const mv = (z, sub) => `<span style="margin-left:auto"></span>${z && z.sp ? spark(z.sp) : ''}<span style="flex:none;min-width:88px;text-align:right;line-height:1.25">${z && z.day != null ? `<b class="${cls(z.day)}">${sign(z.day)}</b><br>` : ''}<span class="cap" style="white-space:nowrap">${sub}</span></span>`;
const lkRow = z => `<a class="list-item" href="#stock/${esc(z.sid)}"><div style="display:flex;align-items:center"><b>${esc(z.name)}</b><span class="cap" style="margin:0 0 0 8px">${esc(z.sid)}</span>${mv(z, '營收 ' + sign(z.yoy, 0))}</div><div style="margin-top:5px">${lkTags(z.sid)}</div>${z.why.filter(w => w[0] <= 0).map(w => `<div class="cap">${w[0] < 0 ? '－' : '⚠️'} ${esc(w[1])}</div>`).join('')}</a>`;
function pageRef() {
  const o = rep('R:link'); if (!o) return header('綜合參考', updatedLine()) + segThemes('ref') + placeholder('綜合參考', '每個交易日晚上更新，還沒有資料。');
  const S = o.stocks, get = l => l.map(s => S[s]).filter(Boolean), own = get([...new Set(o.ports.flatMap(a => a.hold))]), buy = get([...new Set(o.ports.flatMap(a => a.buy))]), hot = get(o.hot), by = (a, b) => a.pts - b.pts, s = o.score || {};
  const good = hot.filter(z => z.op === '加分').sort((a, b) => b.pts - a.pts), bad = hot.filter(z => z.op === '留意').sort(by);
  const tab = (t, d) => (d && Object.keys(d).length ? `<div class="scroll"><table><tr><th>${t}</th><th>檔數</th><th>平均</th><th>贏的比例</th></tr>${Object.keys(d).map(k => `<tr><td>${esc(k)}</td><td>${d[k].n}</td><td class="${cls(d[k].avg)}">${sign(d[k].avg)}</td><td>${Math.round(d[k].win * 100)}%</td></tr>`).join('')}</table></div>` : '');
  return header('綜合參考', '資料日 ' + esc(o.date)) + segThemes('ref') + `<div class="card"><h3>怎麼看</h3><p class="msg">把營收、毛利率、產業鏈和雷達合起來看。「加分」是好的條件比較多，「留意」是要先查清楚，都不是買賣訊號。大字是最近一個交易日的漲跌，小圖是近半個月走勢（紅漲綠跌），「營收」是月營收年增。</p></div>
    <div class="card"><h3>模擬單持股<span class="r">${own.length} 檔</span></h3>${own.length ? more([...own].sort(by), lkRow, 10) : '<div class="msg">目前沒有持股</div>'}</div>
    ${buy.length ? `<div class="card"><h3>準備買進</h3>${buy.map(lkRow).join('')}</div>` : ''}
    <div class="card"><h3>熱門股：加分<span class="r">${good.length} 檔</span></h3>${good.length ? more(good, lkRow) : '<div class="msg">今天沒有</div>'}<p class="cap">回測裡，熱門又有營收支撐的股票，之後比沒有支撐的好；但直接追熱門股仍輸 0050。</p></div>
    <div class="card"><h3>熱門股：留意<span class="r">${bad.length} 檔</span></h3>${bad.length ? more(bad, lkRow) : '<div class="msg">今天沒有</div>'}</div>
    <div class="card"><h3>這套參考準不準</h3>${kv('已記錄', (s.n || 0) + ' 檔')}${kv('已到期', (s.done || 0) + ' 檔')}${tab('參考', s.op)}${tab('產業鏈', s.lab)}${tab('只看熱門股', s.hotLab)}<p class="cap">記錄後隔天算起 60 個交易日，和 0050 比。${s.done ? '' : '第一批約 2027 年 4 月到期，之前還不知道準不準。'}</p></div>`;
}
function pageStock(id) {
  const z = lk(id); if (!z) return header('綜合參考') + placeholder('沒有這檔的資料', '只整理研究過、熱門或模擬單裡的股票');
  const m = z.gm;
  return header(`${z.name} ${z.sid}`, esc(z.sector || '')) + `<div class="card"><h3>參考判斷</h3><div>${lkTags(id, 1)}${z.hot ? '<span class="tag gold">正在熱門</span>' : ''}</div>${z.why.length ? z.why.map(w => `<p class="msg" style="margin:6px 0"><span class="${cls(w[0])}">${w[0] > 0 ? '＋' : w[0] < 0 ? '－' : '⚠️'}</span> ${esc(w[1])}</p>`).join('') : '<p class="msg">沒有特別好或特別差的地方</p>'}<p class="cap">不是買賣建議；四個模擬帳戶裡只有「參考加強」會用到。</p></div>
    <div class="card"><h3>數字</h3>${z.day == null ? '' : kv('當日漲跌', sign(z.day), cls(z.day))}${z.sp ? `<div class="kv"><span>近半個月</span><span style="display:flex;align-items:center;gap:8px">${spark(z.sp)}<b class="${cls(z.sp[10] - 100)}">${sign(z.sp[10] - 100)}</b></span></div>` : ''}${kv('月營收年增', sign(z.yoy, 0), cls(z.yoy))}${kv('營收支撐', esc(z.sup))}${m ? kv('毛利率 ' + esc(m.q), m.v + '%' + (m.d == null ? '' : `（比去年 ${m.d > 0 ? '+' : ''}${m.d} 點）`), cls(m.d)) : ''}${kv('近 20 天比 0050', sign(z.r20, 0), cls(z.r20))}${kv('近 60 天比 0050', sign(z.r60, 0), cls(z.r60))}</div>
    <div class="card"><h3>產業鏈</h3>${z.chains.length ? z.chains.map(c => `<a class="list-item" href="#chain/${esc(c.id)}"><b>${esc(c.title)}</b><div style="margin-top:4px"><span class="tag ${GR[c.grade]}">${esc(c.grade)}</span><span class="cap">相關產品占營收 ${pur(c)}</span></div><div class="cap">成長來源：${esc(c.driver || '查無')}</div></a>`).join('') : '<div class="msg">還沒研究過。可以請 Claude 補做。</div>'}</div>
    ${(z.news || []).length ? `<div class="card"><h3>近 7 天新聞</h3>${li(z.news)}<p class="cap">來自盤前報告與 Podcast 摘要，AI 整理，可能有錯。</p></div>` : ''}
    ${state.data.card[id] ? `<a class="btn alt" href="#card/${esc(id)}" style="text-align:center;text-decoration:none">看研究卡</a>` : ''}`;
}
const radarRow = x => `<a class="list-item" href="#stock/${esc(x.sid)}"><div style="display:flex;align-items:center"><b>${esc(x.name)}</b><span class="cap" style="margin:0 0 0 8px">${esc(x.sid)}</span>${mv(lk(x.sid), `20 天 <span class="${cls(x.r20)}">${sign(x.r20, 0)}</span>`)}</div><div style="margin-top:5px">${supTag(x.sup)}<span class="tag">營收年增 ${sign(x.yoy, 0)}</span>${x.high ? '<span class="tag ok">營收 12 個月新高</span>' : ''}</div><div style="margin-top:4px">${lkTags(x.sid)}</div></a>`;
function pageRadar() {
  const r = rep('R:radar'); if (!r) return header('題材雷達', updatedLine()) + segThemes('radar') + placeholder('題材雷達', '每個交易日晚上更新，還沒有資料。');
  return header('題材雷達', '資料日 ' + esc(r.date)) + segThemes('radar') + (r.groups.length ? r.groups.map((g, i) => { const n = k => g.filter(x => x.sup === k).length;
    return `<div class="card"><h3>第 ${i + 1} 群<span class="r">${g.length} 檔・${n('有')} 檔有營收支撐</span></h3><div class="cap" style="margin:0 0 6px">主要產業：${esc([...new Set(g.map(x => x.sector))].slice(0, 3).join('、'))}</div>${((rep('R:link') || {}).rdate === r.date && (rep('R:link').themes[i] || []).length) ? `<div class="cap" style="margin:0 0 6px">可能的題材：${rep('R:link').themes[i].map(t => `<a href="#chain/${esc(t.id)}" style="color:var(--tint)">${esc(t.title.split(/[：（]/)[0])}（${t.n} 檔）</a>`).join('、')}</div>` : ''}
      <div style="display:flex" class="cap"><span>股票</span><span style="margin-left:auto">半個月走勢・當天漲跌・20 天比 0050</span></div>
      ${g.slice(0, 3).map(radarRow).join('')}${g.length > 3 ? `<details class="more"><summary class="btn alt" style="text-align:center;list-style:none"><span class="m0">看其他 ${g.length - 3} 檔 ▾</span><span class="m1">收起 ▴</span></summary>${g.slice(3).map(radarRow).join('')}</details>` : ''}</div>`; }).join('') : '<div class="card"><div class="empty">今天沒有明顯一起動的股票群</div></div>')
    + `<p class="cap" style="padding:0 4px 12px">大字是最近一個交易日的漲跌。小字「20 天 +101%」是近 20 個交易日的漲幅比 0050 多 101 個百分點。程式用股價找出一起動的股票，不是買進名單：回測裡，直接買熱門題材股會輸 0050。</p>`;
}
const updRow = u => `<div class="list-item"><div style="display:flex"><b>${esc(u.name)}</b><span class="cap" style="margin:0 0 0 8px">${esc(u.sid)}</span><span class="tag ${u.material ? 'gold' : ''}" style="margin-left:auto">${u.material ? '有變動' : '占比沒變'}</span></div><div class="cap">${esc(u.date)}・${esc(u.why)}・資料：${esc(u.asof)}</div>${li([...u.diff, ...u.note])}${u.outlook && u.outlook !== '查無' ? `<div class="cap">公司展望：${esc(u.outlook)}</div>` : ''}</div>`;
function maintCard() {
  const m = rep('R:maint'); if (!m) return '';
  const row = z => `<a class="list-item" href="#stock/${esc(z.sid)}"><b>${esc(z.name)}</b><span class="cap" style="margin-left:8px">${esc(z.frm)} → ${esc(z.to)}</span><div class="cap">${esc(z.chain.split(/[：（]/)[0])}・營收年增 ${sign(z.yoy, 0)}${z.gm == null ? '' : `・毛利率比去年 ${z.gm > 0 ? '+' : ''}${z.gm} 點`}</div></a>`;
  return `<div class="card"><h3>每週檢驗<span class="r">${esc(m.date)}</span></h3><p class="msg">檢查 ${m.chains} 條，${m.nchg ? `${m.nchg} 家的分級和研究時不同` : '分級都沒有改變'}。${m.did ? `這週更新：${esc(m.did.split(/[：（]/)[0])}` : '都還新，這週沒有重做。'}</p>${m.top ? `<p class="msg">市值前 100 大：${m.top.inn.length || m.top.out.length ? `新進 ${esc(m.top.inn.join('、') || '無')}；掉出 ${esc(m.top.out.join('、') || '無')}` : '沒有變動'}</p>${li(m.top.note)}${m.top.wait.length ? `<div class="cap">觀察中（連續 2 週在榜才研究）：${esc(m.top.wait.join('、'))}</div>` : ''}` : ''}${m.changes.length ? more(m.changes, row, 3) : ''}<p class="cap">每週日用最新營收、股價和毛利率重看一次；最需要更新的那條才請 AI 重做。</p></div>`;
}
function pageChains() {
  const x = rep('C:index'); if (!x) return header('產業鏈', updatedLine()) + segThemes('chains') + placeholder('產業鏈', '研究中，完成一條就會出現一條。');
  const s = x.score;
  return header('產業鏈', `已研究 ${x.chains.length} 條`) + segThemes('chains') + `<div class="card"><h3>預測準不準</h3>${kv('已記錄', s.stocks + ' 檔')}${kv('已到期', s.done + ' 檔')}${s.done ? kv('方向答對', Math.round(s.hit * 100) + '%（歷史平均 ' + Math.round(s.hitBase * 100) + '%、只看去年基期 ' + Math.round((s.hitMech || 0) * 100) + '%）') : ''}<p class="cap">每檔都先寫下「3 個月後營收年增會不會更高」的機率，到期後對答案。${s.done ? '' : '第一批 2027 年 3 月到期。'}</p></div>
    <div class="card" data-u="kb"><h3>產品庫核實<span class="r">共 ${x.kb || 0} 家</span></h3><p class="cap" style="margin:0 0 6px">每天看官方公告；有法說會、財報、股東會或重大消息，就重新核對產品占比。</p>${(x.recent || []).length ? x.recent.slice(0, 3).map(updRow).join('') + (x.recent.length > 3 ? `<details class="more"><summary class="btn alt" style="text-align:center;list-style:none"><span class="m0">看其他 ${x.recent.length - 3} 筆 ▾</span><span class="m1">收起 ▴</span></summary>${x.recent.slice(3).map(updRow).join('')}</details>` : '') : '<div class="msg">還沒有核實紀錄。</div>'}</div>
    ${maintCard()}<div class="card"><h3>產業鏈<span class="r">${x.left ? `還有 ${x.left} 條排隊` : '清單已做完'}</span></h3>${x.chains.map(c => `<a class="list-item" href="#chain/${esc(c.id)}"><b>${esc(c.title)}</b><div class="cap">${esc(c.summary)}</div>${c.ok.length ? `<div class="cap">已兌現：${esc(c.ok.join('、'))}</div>` : ''}${c.wait.length ? `<div class="cap">純但未兌現：${esc(c.wait.join('、'))}</div>` : ''}</a>`).join('')}</div>`;
}
const pur = x => (x.cap ? `${x.purity ? x.purity + '%～' : '最多 '}${x.cap}%（含其他用途）` : x.purity == null ? '查無' : (x.partial ? '至少 ' : '') + x.purity + '%');
const shareTxt = p => (p.share == null ? (p.cat ? `整類 ${Math.round(p.cat)}%` : '占比查無') : Math.round(p.share) + '%' + (!p.stype || p.stype === '公司說法' ? '' : `（${p.stype}）`));
function pageChain(id) {
  const c = rep('C:' + id); if (!c) return header('產業鏈') + placeholder('找不到這條產業鏈', '按 ↻ 更新後再看');
  const ord = ['已兌現', '成長放緩', '純但未兌現', '未兌現', '股價先跑', '營收衰退', '成長來源不明', '純度不明', '另有故事', '沾邊'], L = [...c.companies].sort((a, b) => ord.indexOf(a.grade) - ord.indexOf(b.grade) || (b.purity || 0) - (a.purity || 0));
  const [h1, h2] = c.title.split(/[：（]/); return header(h1, `${esc(c.date)} 研究・營收到 ${esc(c.rev)}`) + `<div class="card"><h3>結論</h3>${h2 ? `<div class="cap" style="margin:0 0 6px">範圍：${esc(h2.replace('）', ''))}</div>` : ''}<p style="margin:0">${esc(c.summary)}</p></div>
    ${c.updates && c.updates.length ? `<div class="card"><h3>研究後的更新</h3>${c.updates.slice(0, 5).map(updRow).join('')}</div>` : ''}
    ${c.confuse && c.confuse.length ? `<div class="card"><h3>容易搞混的地方</h3>${li(c.confuse)}</div>` : ''}
    ${c.parts && c.parts.length ? `<div class="card"><h3>零件拆解</h3>${c.parts.map(p => `<details class="list-item"><summary><b>${esc(p.part)}</b><div class="cap">${esc(p.does)}</div></summary>${li(['升級影響：' + p.upgrade, '全球領先：' + p.leaders, '台廠：' + p.tw, '缺不缺：' + p.scarce])}</details>`).join('')}</div>` : ''}
    <div class="card"><h3>公司<span class="r">點開看產品明細</span></h3>${L.map(x => `<details class="list-item"><summary><b>${esc(x.name)}</b> <span class="cap">${esc(x.sid)}</span><span class="tag ${GR[x.grade]}">${esc(x.grade)}</span><div class="cap">${esc(x.node)}・相關產品占營收 ${pur(x)}</div><div class="cap">營收年增 ${sign(x.yoy, 0)}・近 60 天比 0050 <span class="${cls(x.r60)}">${sign(x.r60, 0)}</span></div></summary>
      <div class="scroll"><table class="t2"><tr><th>產品</th><th>用途</th><th>占營收</th></tr>${x.products.map(p => `<tr><td style="white-space:normal;text-align:left;min-width:130px">${p.theme ? '<b>' + esc(p.part) + '</b>' : esc(p.part)}<div class="cap">${esc(p.what)}</div></td><td style="white-space:normal;text-align:left">${esc(p.use)}</td><td style="white-space:normal">${esc(shareTxt(p))}</td></tr>`).join('')}</table></div>
      ${li([x.why, x.driver ? '成長來源：' + x.driver : '', '競爭力：' + x.edge, '對手：' + x.rivals, '出貨時間：' + x.timing, (x.gm || []).length ? '官方單季毛利率：' + x.gm.map(g => g[0].slice(2) + ' ' + g[1] + '%').join('、') : '', '毛利率趨勢（AI 整理）：' + x.margin])}${x.p_up == null ? '' : `<p class="cap">3 個月後營收年增更高的機率：研究 ${Math.round(x.p_up * 100)}%、歷史平均 ${x.base == null ? '—' : Math.round(x.base * 100) + '%'}。${esc(x.p_why)}</p>`}</details>`).join('')}<p class="cap">粗體產品＝主要用在這個題材。已兌現＝營收成長且由這題材帶動；成長放緩＝由這題材帶動、還在成長，但比過去一年平均慢；另有故事＝有成長，但是別的產品帶動；純但未兌現＝占比高、營收還沒跟上；股價先跑＝營收沒跟上，股價 60 天已比 0050 多漲四成；營收衰退＝做這個題材，但營收正在減少；沾邊＝占營收不到 10%。</p></div>
    <div class="card"><h3>為什麼會受惠</h3>${li(c.logic)}</div><div class="card"><h3>需求證據</h3>${li(c.demand)}</div>
    <div class="card"><h3>最關鍵的環節</h3>${li([c.bottleneck])}<div class="cap">誰受害</div>${li([c.losers])}</div>
    <div class="card"><h3>最弱的地方</h3>${li(c.weak)}</div><div class="card"><h3>之後要盯什麼</h3>${li(c.signals)}</div>
    ${c.fixes.length || c.checks.length ? `<div class="card"><h3>查核修正</h3>${li([...c.fixes, ...c.checks])}</div>` : ''}
    <div class="card"><h3>來源</h3>${c.sources.filter(x => http(x.url)).map(x => `<a class="list-item" style="font-size:13px" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.url)}<div class="cap">${esc(x.date)}</div></a>`).join('')}<p class="cap">AI 可能出錯，請點來源確認。不影響模擬單，也不是買進建議。</p></div>`;
}
function pageThemes() {
  const d = state.data, all = d ? Object.values(d.theme) : [];
  if (!all.length) return header('族群', updatedLine()) + segThemes('themes') + placeholder('族群', '還沒有資料');
  all.sort((a, b) => (b.excess == null ? -999 : b.excess) - (a.excess == null ? -999 : a.excess));
  const maxAbs = Math.max(10, ...all.map(t => Math.abs(t.excess || 0)));
  return header('族群', updatedLine()) + segThemes('themes') + `<div class="card"><h3>族群熱度<span class="r">近 60 日相對 0050</span></h3>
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
    <div class="card"><h3>成分股<span class="r">市值由大到小</span></h3><div class="scroll"><table class="t2">
      <tr><th>代號</th><th>名稱</th><th>市值億</th><th>60日</th><th>動能</th><th>季線</th><th>年線</th><th>距高</th></tr>
      ${t.members.map(m => `<tr><td>${esc(m.code)}</td><td style="${m.big ? 'font-weight:700' : 'color:var(--sub)'}">${esc(m.name)}</td><td>${m.cap == null ? '—' : Math.round(m.cap).toLocaleString()}</td>
        <td class="${cls(m.ret60)}">${sign(m.ret60, 0)}</td><td class="${cls(m.mom)}">${sign(m.mom, 0)}</td><td>${yes(m.above60)}</td><td>${yes(m.above240)}</td>
        <td>${m.dist52 == null ? '—' : sign(m.dist52, 0).replace('+', '')}</td></tr>`).join('')}
    </table></div><p class="cap">動能＝12 個月扣最近 1 個月漲幅；距高＝距 52 週高點；名稱粗體＝中大型（市值 ≥ 300 億且 20 日均成交值 ≥ 3 億），灰色＝未達門檻只觀察。</p></div>`;
}

/* ---------- 台股／美股切換 ---------- */
let market = 'TW';
const US_ON = false;   // 2026-12-25 使用者決定專注台股；要恢復美股改成 true，並重新啟用 Mac 的美股排程
try { market = US_ON && localStorage.getItem('sr-market') === 'US' ? 'US' : 'TW'; } catch (e) {}
const isUS = () => market === 'US';
const inMkt = x => (x.market === 'US') === isUS();
function mktSwitch() {
  if (!US_ON) return '';
  return `<div style="display:flex;gap:8px;margin:0 0 12px">${[['TW', '台股'], ['US', '美股']].map(([k, t]) => `<button class="btn ${market === k ? '' : 'alt'}" data-mkt="${k}" style="flex:1;margin:0;padding:9px">${t}</button>`).join('')}</div>`;
}
function setMarket(k) { market = k; try { localStorage.setItem('sr-market', k); } catch (e) {} }

/* ---------- 模擬單 ---------- */
const STATES = { A: ['基本面好、走勢強', 'ok'], B: ['被大盤拖累，先觀望', 'gold'], C: ['只有自己弱，要查原因', 'warn'], D: ['基本面弱、走勢仍強', 'warn'], E: ['基本面與走勢都弱', 'bad'] };
const stTag = z => (STATES[z] ? `<span class="tag ${STATES[z][1]}">${STATES[z][0]}</span>` : '');
const money = x => (x == null ? '—' : Math.round(x).toLocaleString());
const kv = (k, v, c = '') => `<div class="kv"><span>${k}</span><span class="${c}">${v}</span></div>`;
function ledgerCard(L, title = '台股模擬單 vs 0050') {
  const ben = [{ name: '0050', ...L.bench }, ...(L.bench2 ? [L.bench2] : [])];
  return `<div class="card" data-u="ledger"><h3>${title}<span class="r">${esc(L.start)} 起</span></h3><div class="scroll"><table>
    <tr><th>做法</th><th>累計</th><th>今天</th><th>最大跌幅</th></tr>
    ${L.rows.map(r => `<tr><td><a href="#ledger/${esc(r.id)}" style="color:inherit;text-decoration:none;font-weight:600">${esc(r.name)} <span style="color:var(--sub)">›</span></a></td><td class="${cls(r.ret)}" style="font-weight:700">${sign(r.ret)}</td><td class="${cls(r.day)}">${sign(r.day)}</td><td>${fmt(r.mdd, 1)}%</td></tr>`).join('')}
    ${ben.map(x => `<tr><td style="color:var(--sub)">${esc(x.name)}</td><td class="${cls(x.ret)}">${sign(x.ret)}</td><td class="${cls(x.day)}">${sign(x.day)}</td><td>${fmt(x.mdd, 1)}%</td></tr>`).join('')}</table></div>
    ${L.pending.length ? `<p class="cap" style="margin-top:10px">下個交易日要調整：${L.pending.map(p => `${esc(p.name)} ${p.n} 檔`).join('、')}</p>` : ''}</div>`;
}
// 都從 100 開始。只突出正在看的帳戶；0050 是虛線，其他帳戶淡灰。手指移到圖上會顯示那天的數字
let chartL = null;
function navChart(accts, cur = accts[0]) {
  const L = [...accts.filter(a => a !== cur).map(a => ({ n: a.name, c: '#4a6390', w: 1.3, v: a.nav })), { n: isUS() ? 'SPY' : '0050', c: '#dfe7f3', w: 1.6, dash: '4 3', v: cur.bench }, { n: cur.name, c: 'var(--tint)', w: 2.6, v: cur.nav }]
    .map(l => ({ ...l, v: l.v.map(p => [p[0], p[1] / l.v[0][1] * 100]) }));
  const n = cur.nav.length; chartL = null;
  if (n < 2) return '<div class="empty">下個交易日收盤後開始有走勢</div>';
  const all = L.flatMap(l => l.v.map(p => p[1])), lo = Math.min(...all), hi = Math.max(...all), pad = Math.max(.5, (hi - lo) * .08), a = lo - pad, z = hi + pad;
  const X = i => 34 + i / (n - 1) * 292, Y = v => 8 + (z - v) / (z - a) * 134, me = L[L.length - 1], end = me.v[n - 1][1], md = d => d.slice(5).replace('-', '/');
  const g = [a + (z - a) * .1, (a + z) / 2, a + (z - a) * .9], key = (l, t) => `<span style="white-space:nowrap;margin-right:14px"><svg width="20" height="8" style="vertical-align:middle"><line x1="0" x2="20" y1="4" y2="4" stroke="${l.c}" stroke-width="${l.w}" stroke-dasharray="${l.dash || ''}"/></svg> ${esc(t || l.n)}</span>`;
  chartL = { n, X, me, ben: L[L.length - 2] };
  return `<svg id="navChart" viewBox="0 0 336 162" style="width:100%;display:block;touch-action:pan-y" role="img" aria-label="${esc(me.n)}與${esc(L[L.length - 2].n)}走勢">
    ${g.map(v => `<line x1="34" x2="326" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="29" y="${Y(v) + 3.5}" text-anchor="end" font-size="10.5" fill="var(--sub)">${v.toFixed(z - a < 5 ? 1 : 0)}</text>`).join('')}
    ${L.map(l => `<polyline fill="none" stroke="${l.c}" stroke-width="${l.w}" stroke-dasharray="${l.dash || ''}" stroke-linejoin="round" stroke-linecap="round" points="${l.v.map((p, i) => X(i).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ')}"/>`).join('')}
    <circle cx="${X(n - 1)}" cy="${Y(end).toFixed(1)}" r="4" fill="var(--tint)" stroke="var(--card)" stroke-width="2"/><line id="navX" y1="8" y2="142" stroke="var(--sub)" visibility="hidden"/>
    <text x="34" y="158" font-size="10.5" fill="var(--sub)">${esc(md(me.v[0][0]))}</text><text x="326" y="158" text-anchor="end" font-size="10.5" fill="var(--sub)">${esc(md(me.v[n - 1][0]))}</text></svg>
    <div class="cap" id="navTip" style="min-height:1.45em">起點＝100，手指按在圖上看每天</div>
    <div class="cap">${key(me)}${key(L[L.length - 2])}${L.length > 2 ? key(L[0], '其他帳戶') : ''}</div>`;
}
function bindChart() {
  const s = $('#navChart'), C = chartL; if (!s || !C) return;
  const show = e => {
    const r = s.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 336, i = Math.max(0, Math.min(C.n - 1, Math.round((x - 34) / 292 * (C.n - 1)))), l = $('#navX');
    l.setAttribute('x1', C.X(i)); l.setAttribute('x2', C.X(i)); l.setAttribute('visibility', 'visible');
    $('#navTip').textContent = `${C.me.v[i][0]}　${C.me.n} ${sign(C.me.v[i][1] - 100)}${C.ben.v[i] ? `・${C.ben.n} ${sign(C.ben.v[i][1] - 100)}` : ''}`;
  };
  s.addEventListener('pointerdown', show); s.addEventListener('pointermove', show);
}
const RULES = {
  M: '資金分 4 份，分別在月底、每月第 5、10、15 個交易日換股。輪到的那一份用總分選前 10 名（同產業最多 3 檔），下個交易日收盤換好。名次越前面買越多：第 1 名 14.5%，每名少 1%，第 10 名 5.5%。每份仍是每月換一次，只是不把運氣押在同一天。',
  S: '每 5 個交易日檢查一次。持股掉出前 10、近 20 天沒贏 0050，而且有股票分數高 10 分以上，才先轉 1/3；隔 10 個交易日再看，還成立就再轉 1/3。基本面和走勢都弱就全部賣出；被大盤拖累的先觀望。單檔超過 20% 就減到 15%。',
  V: '選股、比例和換股時間跟每月全換一樣（也分 4 份），但這 10 檔近 60 天波動太大時就少買：波動 40% 只買 50%，其餘留現金；波動低於 20% 就買滿，不借錢。',
  R: '換股時間和每月全換一樣，只換選法：先取原總分前 20 名，再用決策分數選前 10 名（同產業最多 3 檔），分數越高買越多（14.5%～5.5%）。技術面 37、基本面 23、產業鏈 30、雷達 10；技術面和基本面用這 20 檔內的名次計分。成長靠漲價、毛利率又比去年低的，產業鏈分數減半。',
  U1: '把台股「每月全換」搬到美股當對照：走勢占 2/3、季報占 1/3，月底換成前 10 名。用來驗證台股作法能不能照搬。',
  U2: '季報占 2/3（營收年增、加速、獲利驚喜），走勢占 1/3，分散持有 20 檔。每月檢查，掉出前 40 名才賣，換手低。',
  U3: '一半放 QQQ，一半用「財報成長」的選股。QQQ 偏離 50% 超過 5 個百分點才調回。',
  U4: '只從 SPY、QQQ 成分股挑 15 檔當核心，成交越大的公司占越多，單一公司最多約 15%。新興成長公司最多占 20%：先買 1%，之後每份新財報仍達標才加到 2%、4%。新興公司要先過 AI 研究，利空或營收對不上就不買，「留意」的不加碼。',
};
/* 近半個月走勢小圖：起點＝100，漲紅跌綠，虛線是起點 */
function spark(v) {
  if (!v || v.length < 2 || v.some(x => x == null)) return '';
  const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1, X = i => 2 + i / (v.length - 1) * 60, Y = x => 3 + (hi - x) / r * 20, d = v[v.length - 1] - v[0], c = d > 0 ? 'var(--up)' : d < 0 ? 'var(--down)' : 'var(--sub)';
  return `<svg class="spark" viewBox="0 0 66 26" width="66" height="26" style="flex:none" role="img" aria-label="近半個月 ${sign(d)}"><line x1="2" x2="62" y1="${Y(v[0]).toFixed(1)}" y2="${Y(v[0]).toFixed(1)}" stroke="var(--line)" stroke-dasharray="2 2"/><polyline fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="${v.map((x, i) => X(i).toFixed(1) + ',' + Y(x).toFixed(1)).join(' ')}"/><circle cx="62" cy="${Y(v[v.length - 1]).toFixed(1)}" r="2" fill="${c}"/></svg>`;
}
function pageLedger(id) {
  const all = state.data ? (isUS() ? ['US:U1', 'US:U2', 'US:U3', 'US:U4'] : ['M', 'S', 'V', 'R']).map(k => state.data.nav[k]).filter(Boolean) : [];
  if (!all.length) return header('模擬單', mktLine()) + mktSwitch() + placeholder('模擬單', '還沒有資料，按 ↻ 更新');
  const cur = all.find(a => a.id === id) || all[0], b = (cur.bench[cur.bench.length - 1][1] / cur.bench[0][1] - 1) * 100, unit = isUS() ? ' 美元' : ' 元', pre = isUS() ? 'US:' : '';
  return header('模擬單', mktLine()) + mktSwitch() + seg(all.map(a => ['ledger/' + a.id, esc(a.name)]), 'ledger/' + cur.id) + `<div class="card"><h3>${esc(cur.name)}<span class="r">累計報酬</span></h3>
      <div class="hero ${cls(cur.ret)}">${sign(cur.ret)}</div>
      ${stats([[isUS() ? '比 SPY' : '比 0050', ppt(cur.ret - b), cls(cur.ret - b)], ['帳戶淨值', money(cur.value) + unit], ['最大跌幅', fmt(cur.mdd, 1) + '%'], ['股票比例', fmt(cur.expo, 0) + '%']])}
      <div style="margin-top:16px">${navChart(all, cur)}</div>
      <details class="fold"><summary>這個帳戶怎麼買賣 ▾</summary><p class="msg" style="margin:8px 0">${RULES[cur.id]}</p>${kv('累計交易成本', money(cur.cost) + unit)}${cur.tax == null ? '' : kv('累計配息預扣稅', money(cur.tax) + unit)}</details></div>
    ${cur.pending.length ? `<div class="card" data-u="pending"><h3>下個交易日要調整</h3>${cur.pending.map(p => `<a class="list-item" href="#card/${pre}${esc(p.sid)}"><div style="display:flex"><b>${p.to > p.frm ? '買' : '賣'} ${esc(p.name)}</b><span style="margin-left:auto">${fmt(p.frm, 0)}% → ${fmt(p.to, 0)}%</span></div><div class="cap">${esc(p.why)}</div></a>`).join('')}</div>` : ''}
    ${cur.fork ? `<div class="card"><h3>決策分數<span class="r">${cur.picks ? esc(cur.picks.date.slice(5)) + ' 試算' : ''}</span></h3><p class="cap">從 ${esc(cur.fork)} 的每月全換複製而來，12/31 起四份輪流用自己的選法；之後兩者的差距，就是雷達和產業鏈有沒有幫助。</p>${cur.picks ? `<div class="scroll"><table><tr><th>股票</th><th>總分</th><th>技術</th><th>基本</th><th>產業鏈</th><th>雷達</th></tr>${cur.picks.rows.map(z => `<tr><td><a href="#stock/${esc(z.sid)}" style="color:${z.pick ? 'var(--tint)' : 'var(--sub)'}">${z.pick ? '✓ ' : ''}${esc(z.name)}</a></td><td>${fmt(z.pts, 0)}</td>${z.parts.map(x => `<td>${fmt(x, 0)}</td>`).join('')}</tr>`).join('')}</table></div><p class="cap">✓＝今天選股的話會買。分數夠但沒有 ✓，是同產業已滿 3 檔。每天試算，輪到換股的那一份才會真的買賣。</p>` : '<p class="msg">參考資料還沒更新</p>'}</div>` : ''}
    ${cur.notes.length ? `<div class="card"><h3>目前狀況</h3>${cur.notes.map(n => `<div class="cap">・${esc(n)}</div>`).join('')}</div>` : ''}
    <div class="card"><h3>持股<span class="r">${cur.pos.length} 檔</span></h3>${cur.pos.some(p => p.sp) ? `<p class="cap">大字是 ${esc(cur.nav[cur.nav.length - 1][0].slice(5).replace('-', '/'))} 當天漲跌，小圖是近半個月走勢，損益從買進算起。</p>` : ''}${cur.pos.length ? cur.pos.map(p => `<a class="list-item" href="#card/${pre}${esc(p.sid)}"><div style="display:flex;align-items:center"><b style="white-space:nowrap">${esc(p.name)}</b><span class="cap" style="margin:2px 8px 0">${fmt(p.w, 0)}%・${p.em ? '新興公司' : p.rank ? '第 ' + p.rank + ' 名' : p.sid === 'QQQ' ? '核心' : '已出榜'}${p.sw ? '・已轉 ' + p.sw + '/3' : ''}${p.em ? '・第 ' + p.em + '/3 階段' : ''}</span><span style="margin-left:auto"></span>${spark(p.sp)}${p.day == null ? `<span class="${cls(p.pnl)}">${sign(p.pnl)}</span>` : `<span style="flex:none;min-width:78px;text-align:right;line-height:1.25"><b class="${cls(p.day)}">${sign(p.day)}</b><br><span class="cap" style="white-space:nowrap">損益 <span class="${cls(p.pnl)}">${sign(p.pnl)}</span></span></span>`}</div><div style="margin-top:4px">${stTag(p.state)}${isUS() ? '' : lkTags(p.sid)}</div></a>`).join('') : '<div class="msg">目前沒有持股</div>'}</div>
    <div class="card" data-u="trades"><h3>交易紀錄<span class="r">共 ${cur.ntrades} 筆</span></h3>${cur.trades.length ? more(cur.trades, t => `<div class="list-item"><div style="display:flex"><b>${t.side} ${esc(t.name)}</b><span style="margin-left:auto">${isUS() ? fmt(t.q, 2) : money(t.q)} 股 × ${fmt(t.px, 2)}</span></div><div class="cap">${esc(t.d)}・${esc(t.why)}${t.pnl == null ? '' : `・損益 <span class="${cls(t.pnl)}">${t.pnl > 0 ? '+' : ''}${money(t.pnl)}</span>`}</div></div>`, 5, '筆') : '<div class="msg">還沒有成交</div>'}</div>
    <p class="cap" style="padding:0 4px 12px">模擬單不會真的下單。${isUS() ? '每個帳戶 3 萬美元，比照 Firstrade：手續費 0、可買碎股，已扣賣出規費與買賣價差，配息扣 30% 稅後再投入。不含匯率變化與匯款費。' : '每個帳戶 100 萬，以收盤價成交，已扣手續費、證交稅與滑價；配息以再投入計算。'}</p>`;
}

/* ---------- 實際投資（真的證券戶） ----------
   資料列 R:real，由 Mac 算好上傳；金鑰、帳號一律不放進來：
   { date, broker, method, start, err, value, cash, invested, pnl, day, ret, mdd,
     nav: [[日期, 值]], bench: [[日期, 值]]（同期間的 0050）；nav 與 ret 都要先扣掉存提款的影響
     pos: [{ sid, name, q, avg, px, w, day, sp, pnl, ret }], pending: [{ side, name, q, why }], trades: [{ d, side, name, q, px, pnl, why }] } */
const stats = l => `<div class="stats">${l.map(([k, v, c]) => `<div><span>${k}</span><b class="${c || ''}">${v}</b></div>`).join('')}</div>`;
const smoney = x => (x == null ? '—' : (x > 0 ? '+' : '') + money(x));
const benRet = r => (r.bench && r.bench.length ? (r.bench[r.bench.length - 1][1] / r.bench[0][1] - 1) * 100 : null);
function realHome() {
  const r = rep('R:real'); if (!r) return '';
  return `<a class="card" href="#real" style="display:block;color:inherit;text-decoration:none"><h3>實際投資<span class="r">${esc(r.date)} ›</span></h3>${r.err ? `<p class="msg">⚠️ ${esc(r.err)}</p>` : ''}${r.start ? `<div class="hero ${cls(r.ret)}" style="font-size:32px">${sign(r.ret)}</div><div class="cap">總資產 ${money(r.value)} 元・損益 <span class="${cls(r.pnl)}">${smoney(r.pnl)}</span> 元</div>` : `<p class="msg" style="margin:0">已連接${esc(r.broker)}，還沒開始照方式投資</p>`}</a>`;
}
function pageReal() {
  const r = rep('R:real');
  if (!r) return header('實際投資', '真的證券戶，和模擬單分開') + `<div class="card" style="text-align:center;padding:26px 16px"><div style="font-size:20px;font-weight:700">尚未連接證券戶</div><p class="msg" style="margin:8px 0 0">現在沒有任何真實資料，也不會下單。</p></div>
    <div class="card"><h3>連接前要決定的事</h3><ol class="steps"><li>哪一家證券商，API 能不能查庫存和下單</li><li>照哪個方式投資（四個模擬帳戶選一個，或別的做法）</li><li>投入多少錢</li><li>每次下單前，要不要先問你</li></ol><p class="cap">API 金鑰只放在 Mac，不會放進這個 App。</p></div>
    <div class="card"><h3>連接後會顯示</h3><ol class="steps" style="list-style:disc"><li>總資產、現金、累計和當天損益</li><li>從開始那天起，和 0050 比</li><li>每檔持股的成本、現價、損益</li><li>準備下的單和成交紀錄</li></ol></div>`;
  const b = benRet(r), P = r.pos || [], W = r.pending || [], T = r.trades || [];
  return header('實際投資', [r.broker && esc(r.broker), '資料日 ' + esc(r.date)].filter(Boolean).join('・')) + `${r.err ? `<div class="card" data-u="settle"><h3>⚠️ 要注意</h3><p class="msg">${esc(r.err)}</p><p class="cap">下面是最後一次成功讀到的資料。</p></div>` : ''}
    ${r.start ? `<div class="card"><h3>累計報酬<span class="r">${esc(r.start)} 起</span></h3><div class="hero ${cls(r.ret)}">${sign(r.ret)}</div>
      ${stats([['總資產', money(r.value) + ' 元'], ['累計損益', smoney(r.pnl) + ' 元', cls(r.pnl)], ['當天損益', smoney(r.day) + ' 元', cls(r.day)], ['比 0050', b == null || r.ret == null ? '—' : ppt(r.ret - b), b == null || r.ret == null ? '' : cls(r.ret - b)], ['現金', money(r.cash) + ' 元'], ['投入本金', money(r.invested) + ' 元']])}
      ${r.nav && r.nav.length && r.bench && r.bench.length ? `<div style="margin-top:16px">${navChart([{ name: '實際帳戶', nav: r.nav, bench: r.bench }])}</div>` : ''}</div>
    <div class="card"><h3>投資方式</h3>${kv('照哪個方式', esc(r.method || '還沒選'))}${kv('最大跌幅', r.mdd == null ? '—' : fmt(r.mdd, 1) + '%')}</div>` : `<div class="card"><h3>已連接<span class="r">${esc((r.time || '').slice(5))} 讀取</span></h3>${stats([['總資產', money(r.value) + ' 元'], ['可用現金', money(r.cash) + ' 元']])}<p class="cap" style="margin-top:12px">現金是證券戶綁定的交割帳戶餘額，已算進還沒交割的款項。選好方式和投入金額後，才開始算報酬、和 0050 比。目前只查詢，不會下單。</p></div>`}
    ${W.length ? `<div class="card"><h3>準備下的單<span class="r">${W.length} 筆</span></h3>${W.map(o => `<div class="list-item"><div style="display:flex"><b>${esc(o.side)} ${esc(o.name)}</b><span style="margin-left:auto">${money(o.q)} 股</span></div><div class="cap">${esc(o.why)}</div></div>`).join('')}</div>` : ''}
    <div class="card"><h3>持股<span class="r">${P.length} 檔</span></h3>${P.length ? P.map(p => `<a class="list-item" href="#stock/${esc(p.sid)}"><div style="display:flex;align-items:center"><b>${esc(p.name)}</b><span class="cap" style="margin:0 0 0 8px">${fmt(p.w, 0)}%</span>${mv({ ...lk(p.sid), ...p }, `損益 <span class="${cls(p.ret)}">${sign(p.ret)}</span>`)}</div><div class="cap">${money(p.q)} 股・成本 ${fmt(p.avg, 2)}・現價 ${fmt(p.px, 2)}・<span class="${cls(p.pnl)}">${smoney(p.pnl)} 元</span></div></a>`).join('') : '<div class="msg">目前沒有持股</div>'}</div>
    ${r.start ? `<div class="card"><h3>成交紀錄<span class="r">${T.length} 筆</span></h3>${T.length ? more(T, t => `<div class="list-item"><div style="display:flex"><b>${esc(t.side)} ${esc(t.name)}</b><span style="margin-left:auto">${money(t.q)} 股 × ${fmt(t.px, 2)}</span></div><div class="cap">${esc(t.d)}・${esc(t.why)}${t.pnl == null ? '' : `・損益 <span class="${cls(t.pnl)}">${smoney(t.pnl)}</span>`}</div></div>`, 5, '筆') : '<div class="msg">還沒有成交</div>'}</div>` : ''}`;
}

/* ---------- 研究卡 ---------- */
const VERD = { '正常': 'ok', '留意': 'gold', '利空': 'bad' };
const yoyUS = (x, d = 1) => (x == null ? '—' : x >= 300 ? '逾 300%' : sign(x, d));
function cardRow(c, i, a, rk = c.rank) {
  return `<a class="list-item" href="#card/${c.market === 'US' ? 'US:' : ''}${esc(c.sid)}"><div style="display:flex;align-items:center"><b>${rk ? rk + '. ' : ''}${esc(c.name)}</b><span class="cap" style="margin:0 0 0 8px;white-space:nowrap">${esc(c.sid)}${c.held.length ? '・持有' : ''}</span><span style="margin-left:auto"></span>${spark(c.sp)}${c.sp ? `<span style="flex:none;min-width:70px;text-align:right;line-height:1.25"><b class="${cls(c.day)}">${sign(c.day)}</b><br><span class="cap" style="white-space:nowrap">${c.score == null ? '出榜' : fmt(c.score, 0) + ' 分'}</span></span>` : `<span style="padding-left:8px;white-space:nowrap">${c.market === 'US' ? '營收 ' + yoyUS(c.yoy, 0) : c.score == null ? '出榜' : fmt(c.score, 0) + ' 分'}</span>`}</div>
    <div style="margin-top:5px">${stTag(c.state)}${c.news && (c.news.verdict !== '正常' || (c.news.doubts || []).length) ? `<span class="tag ${VERD[c.news.verdict]}">查證：${esc(c.news.verdict)}${(c.news.doubts || []).length ? '・有疑慮' : ''}</span>` : ''}${c.em ? `<span class="tag ok">新興第 ${c.em}/3 階段</span>` : c.scout ? '<span class="tag">研究中，未買</span>' : ''}${c.market === 'US' ? '' : lkTags(c.sid)}</div></a>`;
}
function pageCards() {
  const all = state.data ? Object.values(state.data.card).filter(inMkt) : [];
  if (!all.length) return header('研究卡', mktLine()) + mktSwitch() + placeholder('研究卡', '還沒有資料，按 ↻ 更新');
  const by = (a, b) => (a.rank || 999) - (b.rank || 999), top = all.filter(c => c.top).sort(by), rest = all.filter(c => !c.top).sort(by), st = state.data.snapshot.latest;
  if (isUS()) {
    const f = all.filter(c => c.top2).sort((a, b) => (a.rank2 || 999) - (b.rank2 || 999)), em = all.filter(c => c.em || c.scout), four = all.filter(c => c.top4 && !c.em).sort((a, b) => (a.rank4 || 999) - (b.rank4 || 999)), o = all.filter(c => !c.top && !c.top2 && !c.top4 && !c.em && !c.scout);
    return header('研究卡', mktLine()) + mktSwitch() + `${em.length ? `<div class="card"><h3>新興成長公司<span class="r">先少買、研究過再加</span></h3>${em.map(c => cardRow(c, 0, 0, 0)).join('')}</div>` : ''}${four.length ? `<div class="card"><h3>成分股精選<span class="r">SPY＋QQQ 裡挑</span></h3>${four.map(c => cardRow(c, 0, 0, c.rank4)).join('')}</div>` : ''}<div class="card"><h3>財報成長前 20<span class="r">同產業最多 6 檔</span></h3>${f.map((c, i, a) => cardRow(c, i, a, c.rank2)).join('')}</div>
      <div class="card"><h3>動能前 10<span class="r">同產業最多 3 檔</span></h3>${top.map(c => cardRow(c)).join('')}</div>${o.length ? `<div class="card"><h3>持有但出榜</h3>${o.map(c => cardRow(c)).join('')}</div>` : ''}
      <p class="cap" style="padding:0 4px 12px">股票池：S&P 500 裡成交最熱門的 150 檔，排除近一年殖利率超過 2% 的。只查證要買進或變弱的股票。</p>`;
  }
  return header('研究卡', mktLine()) + mktSwitch() + `<div class="card"><h3>總分前 10 名<span class="r">同產業最多 3 檔</span></h3>${top.map(c => cardRow(c)).join('')}</div>
    ${rest.length ? `<div class="card"><h3>持有但掉出前 10</h3>${rest.map(c => cardRow(c)).join('')}</div>` : ''}
    <p class="cap" style="padding:0 4px 12px">漲跌是最近一個交易日，小圖是近半個月走勢（紅漲綠跌）。總分滿分 100：動能與接近 52 週高點占 2/3，營收年增與加速占 1/3。${st && st.ledger ? '新聞只查要買進或變弱的股票。' : ''}清單不列「參考：中性」和「查證：正常」，點進去看得到。</p>`;
}
const http = u => /^https:\/\//.test(u || '');
function pageCard(id) {
  const c = (US_ON || !/^US:/.test(id)) && state.data && state.data.card[id];
  if (!c) return header('研究卡') + placeholder('找不到這檔', '可能已經掉出前 10 名且沒有持有');
  const n = c.news, pct = (x, d = 1) => (x == null ? '—' : sign(x, d)), us = c.market === 'US';
  return header(`${c.name} ${c.sid}`, us ? mktLine() : updatedLine()) + `<div class="card"><h3>${us ? (c.em ? `新興公司第 ${c.em}/3 階段` : c.scout ? '新興候選，未買' : c.rank4 && !c.rank2 ? `成分股精選第 ${c.rank4} 名` : `動能第 ${c.rank || '—'} 名・財報第 ${c.rank2 || '—'} 名`) : c.rank ? '第 ' + c.rank + ' 名' : '不在排名內'}<span class="r">${c.score == null ? '' : fmt(c.score, 0) + ' 分'}</span></h3><div>${stTag(c.state)}</div>
      ${kv('收盤', fmt(c.px, 2) + `（${pct(c.day)}）`, cls(c.day))}${c.sp ? `<div class="kv"><span>近半個月</span><span style="display:flex;align-items:center;gap:8px">${spark(c.sp)}<b class="${cls(c.sp[c.sp.length - 1] - 100)}">${sign(c.sp[c.sp.length - 1] - 100)}</b></span></div>` : ''}${kv('產業', esc(c.sector || '—'))}${c.listed && (c.em || c.scout) ? kv('上市日', esc(c.listed)) : ''}${kv('持有', c.held.length ? esc(c.held.join('、')) : '沒有')}</div>
    ${!us && lk(id) ? `<div class="card"><h3>綜合參考</h3><div>${lkTags(id, 1)}</div>${lk(id).why.map(w => `<div class="cap">${w[0] > 0 ? '＋' : w[0] < 0 ? '－' : '⚠️'} ${esc(w[1])}</div>`).join('')}<a class="btn alt" href="#stock/${esc(id)}" style="text-align:center;text-decoration:none">看產業鏈與產品</a></div>` : ''}
    <div class="card"><h3>技術面</h3>${kv('12-1 月動能', pct(c.mom, 0), cls(c.mom))}${kv('距 52 週高點', pct(c.near))}${kv('比 60 日線', pct(c.ma60), cls(c.ma60))}${kv(us ? '近 20 天（SPY）' : '近 20 天（0050）', `${pct(c.r20)}（${pct(c.r20b)}）`, cls(c.r20))}</div>
    ${us ? `<div class="card"><h3>基本面<span class="r">${c.filed ? 'SEC 申報 ' + esc(c.filed) : ''}</span></h3>${kv('季營收年增' + (c.qend ? `（到 ${esc(c.qend)}）` : ''), yoyUS(c.yoy), cls(c.yoy))}${kv('比前幾季', c.acc == null ? '—' : (c.acc > 0 ? '加速 +' : '減速 ') + fmt(c.acc, 1) + ' 點', cls(c.acc))}${kv('獲利驚喜', c.sue == null ? '—' : fmt(c.sue, 1), cls(c.sue))}${kv('近一年殖利率', c.yld == null ? '—' : fmt(c.yld, 2) + '%')}<p class="cap">獲利驚喜＝單季淨利比去年多賺的幅度，除以平常的波動；大於 1 算明顯變好，小於 0 是變差。</p></div>` : `<div class="card"><h3>基本面</h3>${kv('月營收年增', pct(c.yoy), cls(c.yoy))}${kv('近 3 月比近 12 月年增', c.acc == null ? '—' : (c.acc > 0 ? '加速 +' : '減速 ') + fmt(c.acc, 1) + ' 點', cls(c.acc))}${kv('同產業營收成長的公司', c.breadth == null ? '—' : fmt(c.breadth, 0) + '%')}</div>
    <div class="card"><h3>法人<span class="r">近 ${c.instDays} 日・張</span></h3>${kv('外資', c.fi == null ? '—' : (c.fi > 0 ? '+' : '') + money(c.fi), cls(c.fi))}${kv('投信', c.it == null ? '—' : (c.it > 0 ? '+' : '') + money(c.it), cls(c.it))}<p class="cap">只供參考，不計入總分。</p></div>`}
    <div class="card" data-u="news"><h3>AI 查證基本面${n ? `<span class="r">${esc(n.date)}</span>` : ''}</h3>${n ? `<div><span class="tag ${VERD[n.verdict]}">${esc(n.verdict)}</span></div><p>${esc(n.summary)}</p>${n.points.map(p => `<div class="cap">・${esc(p)}</div>`).join('')}${n.match === true ? '<p class="cap">✓ 查到的營收年增和官方資料一致</p>' : ''}${(n.doubts || []).length ? `<p class="msg" style="margin-top:10px">還有疑慮${n.round2 ? '（已追查第二輪）' : ''}</p>${n.doubts.map(p => `<div class="cap">・${esc(p)}</div>`).join('')}` : ''}
      ${n.sources.filter(x => http(x.url)).map(x => `<a class="list-item" style="font-size:13px" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.url)}<div class="cap">${esc(x.date)}</div></a>`).join('')}<p class="cap">AI 可能出錯，請點來源確認；${c.em || c.scout ? '新興公司要通過這項研究才會買進或加碼。' : '不影響模擬單換股。'}</p>` : '<div class="msg">未更新。只查要買進或變弱的股票。</div>'}</div>`;
}
/* ---------- 每週檢討 ---------- */
const ppt = x => sign(x, 1).replace('%', '') + ' 點';
function pageReports(id) {
  const all = state.data ? Object.values(state.data.report).filter(r => r.accts && inMkt(r)).sort((a, b) => (a.date < b.date ? 1 : -1)) : [];
  if (!all.length) return header('每週檢討', mktLine()) + mktSwitch() + placeholder('每週檢討', '每週六早上會有一份：本週表現、哪幾檔賺賠最多、換股換得好不好。');
  const r = all.find(x => x.date === id) || all[0], names = l => (l.length ? esc(l.join('、')) : '沒有');
  const con = l => (l.length ? l.map(x => `${esc(x.name)} <span class="${cls(x.pp)}">${ppt(x.pp)}</span>`).join('、') : '沒有');
  return header('每週檢討', `${esc(r.frm)} 到 ${esc(r.date)}・第 ${r.weeks} 週`) + mktSwitch() + `<div class="card" data-u="score"><h3>成績<span class="r">大盤${esc(r.regime)}</span></h3><div class="scroll"><table><tr><th>做法</th><th>本週</th><th>累計</th><th>累計比${isUS() ? ' SPY' : ' 0050'}</th></tr>
      ${r.accts.map(a => `<tr><td>${esc(a.name)}</td><td class="${cls(a.week)}">${sign(a.week)}</td><td class="${cls(a.total)}">${sign(a.total)}</td><td class="${cls(a.exTotal)}">${ppt(a.exTotal)}</td></tr>`).join('')}
      <tr><td>${esc(r.bench.name || '0050')}</td><td class="${cls(r.bench.week)}">${sign(r.bench.week)}</td><td class="${cls(r.bench.total)}">${sign(r.bench.total)}</td><td>—</td></tr></table></div></div>
    ${isUS() ? '' : `<div class="card"><h3>有沒有異常</h3>${r.alerts.length ? r.alerts.map(x => `<p class="msg">⚠️ ${esc(x)}</p>`).join('') : '<p class="msg">沒有，和 0050 的差距在回測的正常範圍內。</p>'}
      ${r.accts.map(a => `<div class="cap">・${esc(a.name)}：正常範圍 ${ppt(a.range[0])} 到 ${ppt(a.range[1])}</div>`).join('')}${r.early ? '<p class="cap">開始不到 13 週，輸贏多半是運氣，先看有沒有出錯，不急著改規則。</p>' : ''}</div>`}
    ${r.accts.map(a => `<div class="card"><h3>${esc(a.name)}</h3><p class="msg">${isUS() ? '持股累計' : ''}賺最多：${con(a.best)}</p><p class="msg">${isUS() ? '持股累計' : ''}賠最多：${con(a.worst)}</p><p class="msg">買進：${names(a.buys)}</p><p class="msg">賣出：${names(a.sells)}</p>${kv('本週交易成本', money(a.cost) + (isUS() ? ' 美元' : ' 元'))}
      ${a.swaps.length ? `<div class="cap" style="margin-top:10px">換股後到現在（換進的比換出的漲得多，就是換對）</div><div class="scroll"><table><tr><th>換股日</th><th>換出</th><th>換進</th><th></th></tr>${a.swaps.map(w => `<tr><td>${esc(w.d.slice(5))}</td><td class="${cls(w.out)}">${sign(w.out)}</td><td class="${cls(w.inn)}">${sign(w.inn)}</td><td>${w.inn > w.out ? '換對' : '換錯'}</td></tr>`).join('')}</table></div>` : ''}
      ${a.weak.length ? `<div class="cap" style="margin-top:10px">要留意的持股</div>${a.weak.map(w => `<a class="list-item" href="#card/${esc(w.sid)}"><b>${esc(w.name)}</b> ${stTag(w.state)}${w.news ? `<span class="tag ${VERD[w.news]}">新聞：${esc(w.news)}</span>` : ''}</a>`).join('')}` : ''}</div>`).join('')}
    ${all.length > 1 ? `<div class="card"><h3>過去的報告</h3>${all.map(x => `<a class="list-item" href="#reports/${esc(x.date)}">${esc(x.date)}</a>`).join('')}</div>` : ''}<p class="cap" style="padding:0 4px 12px">「點」是百分點：賺最多、賠最多是該股讓整個帳戶漲跌多少。</p>`;
}

function pageSettings() {
  const c = state.cfg || {}, st = state.status;
  const pushOk = 'PushManager' in window && 'serviceWorker' in navigator;
  return header('設定') + `<div class="card"><h3>連線</h3>
      <label class="field"><span>Apps Script 網址</span><input id="cfgUrl" value="${esc(c.url || '')}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off"></label>
      <label class="field"><span>密碼</span><input id="cfgKey" type="password" value="${esc(c.key || '')}" autocomplete="current-password"></label>
      <button class="btn" id="cfgSave">儲存並測試</button></div>
    ${securitySection(state.canBio)}
    <div class="card" data-u="push"><h3>通知</h3>
      <p class="cap" style="margin:0 0 10px">每個交易日晚上推一則摘要；要換股、大盤狀態改變、AI 查到利空、資料沒更新時另外通知。</p>
      ${!pushOk ? '<p class="msg">這個瀏覽器不支援推播。iPhone 請先「加入主畫面」，再從主畫面打開。</p>'
        : state.sub ? '<div class="kv"><span>這台裝置</span><span>已開啟</span></div><button class="btn alt" id="pushTest">送一則測試通知</button><button class="btn ghost" id="pushOff">關閉這台裝置的通知</button>'
        : '<button class="btn" id="pushOn">開啟這台裝置的通知</button>'}</div>
    <div class="card" data-u="status"><h3>狀態</h3>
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
  const bk = $('#btnBack'); if (bk) bk.addEventListener('click', () => { if (history.length > 1) history.back(); else location.hash = '#home'; });
  bindChart();
  document.querySelectorAll('[data-mkt]').forEach(b => b.addEventListener('click', () => { setMarket(b.dataset.mkt); const p = route().split('/')[0]; if (route() !== p) location.hash = '#' + p; else render(); }));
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
/* ---------- 未讀 ----------
   收到通知時 sw.js 記下「頁面:卡片」；那張卡片標未讀，點了才消失。清單只存在這台裝置。 */
const UNREAD = 'unread-v1', pageKey = r => (r === 'ledger' ? 'ledger/M' : r);
const tabOf = r => (r.startsWith('ledger') ? 'ledger' : r.startsWith('card') ? 'cards' : r.startsWith('reports') ? 'reports' : r === 'real' ? 'real' : r === 'home' || r === 'settings' ? r : 'ref');
const unreadPages = () => new Set(state.unread.flatMap(x => x.marks.map(m => m.split(':')[0])));
async function loadUnread(quiet) {
  try { const c = await caches.open(UNREAD); state.unread = (await Promise.all((await c.keys()).map(async k => (await c.match(k)).json()))).sort((a, b) => b.at - a.at); } catch (e) { state.unread = []; }
  badge(); if (!quiet && !lock.locked) render();
}
const badge = () => { try { const n = state.unread.length, p = n ? navigator.setAppBadge && navigator.setAppBadge(n) : navigator.clearAppBadge && navigator.clearAppBadge(); if (p) p.catch(() => {}); } catch (e) {} };
async function readMarks(test) {
  const ch = state.unread.filter(x => x.marks.some(test)); if (!ch.length) return;
  ch.forEach(x => { x.marks = x.marks.filter(m => !test(m)); }); state.unread = state.unread.filter(x => x.marks.length); badge();
  const c = await caches.open(UNREAD);
  await Promise.all(ch.map(x => (x.marks.length ? c.put('./__unread/' + x.id, new Response(JSON.stringify(x))) : c.delete('./__unread/' + x.id))));
}
function openTo(hash) { const h = (hash || '#home').split('?')[0]; state.focus = true; loadUnread(true).then(() => { if (location.hash === h) render(); else location.hash = h; }); }
const dot = (el, on) => { if (on && !el.querySelector('.udot')) el.insertAdjacentHTML('beforeend', '<i class="udot" aria-label="未讀"></i>'); };
function showUnread() {
  const app = $('#app'), me = pageKey(route()), P = unreadPages(), here = new Set(state.unread.flatMap(x => x.marks).filter(m => m.startsWith(me + ':')).map(m => m.slice(me.length + 1)));
  app.querySelectorAll('[data-u]').forEach(el => {
    if (!here.has(el.dataset.u)) return;
    here.delete(el.dataset.u); el.classList.add('unread'); el.querySelector('h3').insertAdjacentHTML('beforeend', '<span class="utag">未讀</span>');
    el.addEventListener('click', () => { el.classList.remove('unread'); el.querySelector('.utag').remove(); readMarks(m => m === me + ':' + el.dataset.u).then(dots); }, { once: true });
  });
  // 卡片已經不在這一頁（例如換股做完了）：改在最上面提示，一樣點了才消失
  const gone = state.unread.filter(x => x.marks.some(m => m.startsWith(me + ':') && here.has(m.slice(me.length + 1))));
  const top = app.querySelector('.top'); if (!top) return;
  const busy = state.loading && !state.data;
  if (gone.length && !busy) {
    top.insertAdjacentHTML('afterend', `<div class="card unread" id="ugone"><h3>${esc(gone.map(x => x.title).join('、'))}<span class="utag">未讀</span></h3><div class="cap">這則的內容已經更新或結束了，點一下標為已讀。</div></div>`);
    $('#ugone').addEventListener('click', () => { $('#ugone').remove(); readMarks(m => m.startsWith(me + ':') && here.has(m.slice(me.length + 1))).then(dots); });
  }
  if (me === 'home' && state.unread.length) {
    top.insertAdjacentHTML('afterend', `<div class="card" id="ulist"><h3>未讀通知<span class="r"><button id="uall" class="ulink">全部標為已讀</button></span></h3>${state.unread.slice(0, 6).map(x => `<a class="list-item" data-go="${esc(x.marks[0].split(':')[0])}" href="#${esc(x.marks[0].split(':')[0])}"><div style="display:flex;align-items:center;gap:8px"><b style="min-width:0">${esc(x.title)}</b><span class="cap" style="margin:0 0 0 auto;white-space:nowrap">${new Date(x.at).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ›</span></div></a>`).join('')}</div>`);
    $('#uall').addEventListener('click', () => readMarks(() => true).then(render));
    app.querySelectorAll('#ulist [data-go]').forEach(a => a.addEventListener('click', e => { state.focus = true; if (a.dataset.go === 'home') { e.preventDefault(); focusUnread(); } }));
  }
  dots(); if (state.focus && state.data) setTimeout(focusUnread, 0);
}
// 連到未讀頁面的按鈕、股票列、下方選單都加紅點
function dots() {
  const P = unreadPages(), T = new Set([...P].map(tabOf));
  document.querySelectorAll('.udot').forEach(x => x.remove());
  document.querySelectorAll('#tabs a').forEach(a => dot(a.querySelector('b'), T.has(a.getAttribute('href').slice(1))));
  document.querySelectorAll('#app a[href^="#"]').forEach(a => { if (!a.closest('#ulist') && P.has(pageKey(a.getAttribute('href').slice(1)))) dot(a.querySelector('b') || a, true); });
  const L = $('#ulist'); if (L && !state.unread.length) L.remove();
}
function focusUnread() { const el = document.querySelector('#app .unread'); state.focus = false; if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }

function tabs() {
  const r = route(), on = k => (r === k || r.startsWith(k + '/') || (k === 'ref' && (r.startsWith('theme') || r === 'radar' || r.startsWith('chain') || r.startsWith('stock/'))) || (k === 'cards' && r.startsWith('card/')) ? 'on' : '');
  const I = { home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', ref: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4', cards: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h3', ledger: 'M4 4v16h16M7 15l4-5 3 3 5-7', real: 'M4 7h16v12H4zM4 7l11-3v3M15 13h2', reports: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4' };
  return [['home', '總覽'], ['ref', '參考'], ['cards', '研究卡'], ['ledger', '模擬單'], ['real', '實際投資'], ['reports', '檢討']]
    .map(([k, t]) => `<a href="#${k}" class="${on(k)}"><b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k]}"/></svg></b>${t}</a>`).join('');
}
function render() {
  const app = $('#app'), nav = $('#tabs');
  if (lock.locked) { nav.style.display = 'none'; app.innerHTML = pageLock(); bindLock(); return; }
  nav.style.display = ''; nav.innerHTML = tabs();
  const r = route();
  app.innerHTML = r === 'settings' ? pageSettings() : r === 'themes' ? pageThemes() : r === 'radar' ? pageRadar() : r === 'ref' ? pageRef() : r.startsWith('stock/') ? pageStock(decodeURIComponent(r.slice(6))) : r === 'chains' ? pageChains() : r.startsWith('chain/') ? pageChain(r.slice(6)) : r.startsWith('theme/') ? pageTheme(decodeURIComponent(r.slice(6)))
    : r === 'cards' ? pageCards() : r.startsWith('card/') ? pageCard(decodeURIComponent(r.slice(5))) : r === 'real' ? pageReal() : r.startsWith('ledger') ? pageLedger(r.slice(7)) : r.startsWith('reports') ? pageReports(r.slice(8)) : pageHome();
  bindCommon(); showUnread();
  if (r === 'settings') bindSettings();
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { lock.hiddenAt = Date.now(); return; }
  if (lockEnabled() && lock.hiddenAt && Date.now() - lock.hiddenAt > RELOCK_SEC * 1000) { loadUnread(true); relock(); return; }
  loadUnread();
  if (Date.now() - state.lastFetch > STALE_MS) refresh();
});

(async function init() {
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('sw.js'); } catch (e) {}
    navigator.serviceWorker.addEventListener('message', ev => { if (ev.data && ev.data.type === 'open') openTo(ev.data.hash); if (ev.data && ev.data.type === 'unread') loadUnread(); });
    checkSub();
  }
  if (location.hash.includes('?u=')) { state.focus = true; history.replaceState(null, '', location.hash.split('?')[0]); }
  await loadUnread(true);
  state.canBio = await bioAvailable();
  loadLockRecord();
  if (!lockEnabled()) loadPlain();
  render();
  if (!lock.locked) refresh();
})();
