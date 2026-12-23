// HK 研究：Apps Script 後端（綁定試算表）
// Mac 寫（publish／notify）、App 讀（read／card）。所有請求都是 POST，body 要帶 key（密碼）。
// repo 裡的 KEY 是佔位字；部署時才換成真密碼（真密碼不進 Git）。
const KEY = '請改成密碼';
const SCRIPT_VERSION = 2;
const PUSH_SUBJECT = 'https://pv7999u7-prog.github.io/stock-research-app/';
const MAX_CELL = 49000;
// type → 分頁名稱（Mac 送什麼 type，就寫進哪個分頁）
const SHEETS = { snapshot: '快照', theme: '族群', card: '研究卡', trade: '交易', nav: '淨值', monthly: '月報', report: '報告' };
const HEAD = ['key', 'version', 'updated', 'data'];

function doGet() {
  return ContentService.createTextOutput('HK 研究後端 v' + SCRIPT_VERSION + ' 正常');
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents) || {}; } catch (err) {}
  const expected = String(KEY).trim();
  if (!expected || expected.startsWith('請改成') || String(body.key || '').trim() !== expected) return json({ ok: false, error: 'unauthorized' });
  const fn = ACTIONS[body.action];
  if (!fn) return json({ ok: false, error: '不認得的動作：' + body.action });
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    const out = fn(body.payload || {});
    return json(Object.assign({ ok: true, scriptVersion: SCRIPT_VERSION }, out));
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

const json = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
const now = () => Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss');
const props = () => PropertiesService.getScriptProperties();

function sheetOf(type) {
  const name = SHEETS[type];
  if (!name) throw new Error('不認得的資料類型：' + type);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName(name);
  if (!s) {
    s = ss.insertSheet(name);
    s.getRange('A:D').setNumberFormat('@');
    s.getRange(1, 1, 1, HEAD.length).setValues([HEAD]);
    s.setFrozenRows(1);
  }
  return s;
}

function rowsOf(type) {
  const s = sheetOf(type), last = s.getLastRow();
  if (last < 2) return [];
  return s.getRange(2, 1, last - 1, 4).getDisplayValues().map(r => ({ key: r[0], version: Number(r[1]) || 0, updated: r[2], data: r[3] }));
}

const ACTIONS = {
  // Mac：寫入或覆寫一筆（同 key 版本比較新才寫；同版本重送不重複，可安全重試）
  // payload = {type, key, version, data（JSON 字串，≤ 49000 字；超過由 Mac 切段，key 加上 #1/3 這類尾碼）}
  publish(p) {
    const type = String(p.type || ''), key = String(p.key || '').slice(0, 120), version = Number(p.version) || 0, data = String(p.data || '');
    if (!key || !version) throw new Error('缺少 key 或 version');
    if (data.length > MAX_CELL) throw new Error('資料太大，請切段');
    try { JSON.parse(data); } catch (err) { throw new Error('data 不是 JSON'); }
    const s = sheetOf(type), last = s.getLastRow();
    const keys = last > 1 ? s.getRange(2, 1, last - 1, 2).getDisplayValues() : [];
    const i = keys.findIndex(r => r[0] === key);
    if (i >= 0 && Number(keys[i][1]) >= version) return { message: `略過 ${type}/${key}（已有相同或較新版本）`, skipped: true };
    const row = i >= 0 ? i + 2 : last + 1;
    s.getRange(row, 1, 1, 4).setNumberFormat('@').setValues([[key, String(version), now(), data]]);
    props().setProperty('last-publish', now() + ' ' + type + '/' + key);
    return { message: `已寫入 ${type}/${key}` };
  },
  // Mac：一次寫入多筆（同一分頁一次讀、一次寫，比逐筆快很多）。payload.rows = [{type, key, version, data}]
  publishMany(p) {
    const rows = p.rows || [], byType = {}, out = { written: 0, skipped: 0 };
    rows.forEach(r => {
      const data = String(r.data || '');
      if (!r.key || !Number(r.version)) throw new Error('缺少 key 或 version');
      if (data.length > MAX_CELL) throw new Error('資料太大，請切段：' + r.key);
      JSON.parse(data);
      (byType[r.type] = byType[r.type] || []).push(r);
    });
    Object.keys(byType).forEach(type => {
      const s = sheetOf(type), last = s.getLastRow();
      const cur = last > 1 ? s.getRange(2, 1, last - 1, 4).getDisplayValues() : [];
      const idx = {}; cur.forEach((r, i) => { idx[r[0]] = i; });
      byType[type].forEach(r => {
        const key = String(r.key).slice(0, 120), ver = Number(r.version), i = idx[key];
        if (i != null && Number(cur[i][1]) >= ver) { out.skipped++; return; }
        const row = [key, String(ver), now(), String(r.data)];
        if (i != null) cur[i] = row; else { idx[key] = cur.length; cur.push(row); }
        out.written++;
      });
      if (cur.length) s.getRange(2, 1, cur.length, 4).setNumberFormat('@').setValues(cur);
    });
    props().setProperty('last-publish', now() + ' ' + out.written + ' 筆');
    return { message: `寫入 ${out.written} 筆、略過 ${out.skipped} 筆`, written: out.written, skipped: out.skipped };
  },
  // Mac：刪除一筆（例如族群改版後移除的族群）
  remove(p) {
    const s = sheetOf(String(p.type || '')), last = s.getLastRow(), key = String(p.key || '');
    const keys = last > 1 ? s.getRange(2, 1, last - 1, 1).getDisplayValues().map(r => r[0]) : [];
    const i = keys.indexOf(key);
    if (i < 0) return { message: '沒有這筆：' + key };
    s.deleteRow(i + 2);
    return { message: '已刪除 ' + key };
  },
  // App：讀取比手上新的資料。payload.since = {type: {key: version}}；不帶就全部回傳（研究卡與報告只回摘要以外的全文也一起回，量不大）
  read(p) {
    const since = p.since || {}, out = {};
    Object.keys(SHEETS).forEach(type => {
      const seen = since[type] || {};
      const rows = rowsOf(type);
      out[type] = { keys: rows.map(r => r.key), rows: rows.filter(r => r.version > (Number(seen[r.key]) || 0)) };
    });
    return { data: out, vapid: vapid().publicKey, status: statusInfo() };
  },
  status() { return statusInfo(); },
  // 推播：Mac 呼叫。kind = daily（每日摘要）／event（突發事件）
  notify(p) {
    const kind = p.kind === 'event' ? 'event' : 'daily';
    const msg = { title: String(p.title || 'HK 研究').slice(0, 60), body: String(p.body || '').slice(0, 300), url: String(p.url || './'), tag: 'sr-' + kind + '-' + (p.tag || Date.now()) };
    return { message: pushAll(msg, kind) };
  },
  sub(p) {
    const x = p.sub || {}, keys = x.keys || {};
    if (!/^https:\/\//.test(x.endpoint || '') || !keys.p256dh || !keys.auth) throw new Error('通知訂閱資料不完整');
    const subs = getSubs().filter(s => s.endpoint !== x.endpoint);
    subs.push({ endpoint: x.endpoint, p256dh: keys.p256dh, auth: keys.auth, device: String(p.device || '').slice(0, 40), at: now() });
    setSubs(subs.slice(-5));
    return { message: '已開啟這台裝置的通知' };
  },
  unsub(p) { setSubs(getSubs().filter(s => s.endpoint !== p.endpoint)); return { message: '已關閉這台裝置的通知' }; },
  test() { return { message: pushAll({ title: 'HK 研究 通知測試', body: '收到這則，代表每日摘要與突發事件通知會送到這台裝置。', url: './', tag: 'sr-test' }, 'test') }; }
};

function statusInfo() {
  const p = props();
  return {
    scriptVersion: SCRIPT_VERSION, lastPublish: p.getProperty('last-publish') || '', lastPush: p.getProperty('last-push') || '',
    devices: getSubs().map(s => ({ device: s.device || '', at: s.at || '', id: s.endpoint.slice(-12) }))
  };
}

/* ---------- 推播（webpush.js 提供 wpVapidKeys、wpRequest） ---------- */
function prim() {
  const toB = a => a.map(x => ((x & 255) > 127 ? (x & 255) - 256 : x & 255));
  const fromB = a => Array.from(a, x => x & 255);
  return {
    toB,
    hmac: (k, d) => fromB(Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_256, toB(d), toB(k))),
    sha256: d => fromB(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, toB(d))),
    random: n => {
      let out = [];
      while (out.length < n) out = out.concat(fromB(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + Date.now() + Math.random())));
      return out.slice(0, n);
    }
  };
}
function vapid() {
  let v = props().getProperty('SR_VAPID');
  if (!v) { v = JSON.stringify(wpVapidKeys(prim())); props().setProperty('SR_VAPID', v); }
  return JSON.parse(v);
}
const getSubs = () => JSON.parse(props().getProperty('SR_SUBS') || '[]');
const setSubs = a => props().setProperty('SR_SUBS', JSON.stringify(a));
function pushAll(msg, kind) {
  const subs = getSubs();
  if (!subs.length) return '還沒有裝置開啟通知';
  const v = vapid(), pr = prim(), payload = JSON.stringify(msg);
  const reqs = subs.map(s => { const r = wpRequest(s, payload, v, pr, PUSH_SUBJECT); r.payload = pr.toB(r.payload); return r; });
  const res = UrlFetchApp.fetchAll(reqs), keep = [], codes = [];
  res.forEach((r, i) => { const c = r.getResponseCode(); codes.push(c); if (c !== 404 && c !== 410) keep.push(subs[i]); });
  if (keep.length !== subs.length) setSubs(keep);
  props().setProperty('last-push', now() + ' ' + kind + ' ' + codes.join(','));
  return `已送出 ${subs.length} 台裝置（${codes.join('、')}）`;
}

// 部署後第一次：在編輯器執行這個函式完成授權（試算表、對外連線、指令碼屬性）
function setup() {
  Object.keys(SHEETS).forEach(sheetOf);
  vapid();
  const ss = SpreadsheetApp.getActiveSpreadsheet(), first = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  return '設定完成';
}
