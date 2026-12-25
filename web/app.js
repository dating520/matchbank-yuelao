/* 命運市集・前端。純原生 JS，無框架、無 build。
 * 結構：API 路徑 → 狀態 → DOM 小工具 → 呼叫層（含 mock）→ 表單 → 排盤流程 → 解讀 → 合盤 → 對話 → 初始化。
 * 純渲染函式（el、四柱、八字詳細盤面、紫微盤面、大限→流年、查核）在 render.js，report.html 也用。
 * 原則：畫面上所有命盤內容都從後端回傳的資料渲染，這裡不寫死任何命理內容。 */
'use strict';

// ------------------------------------------------------------------ API 路徑（集中管理）
const API = {
  health: '/api/health',
  cast: '/api/cast',
  castAll: '/api/cast/all',
  reading: '/api/reading',
  readingStream: '/api/reading/stream',
  synastry: '/api/synastry',
  chat: '/api/chat',
  cards: '/api/cards',
  card: (id) => `/api/cards/${encodeURIComponent(id)}`,
  persona: '/api/persona',
  consistency: '/api/consistency',
  usage: '/api/usage',
  schools: '/api/schools',
  llmBackends: '/api/llm/backends',
  llmModels: '/api/llm/models',
  geo: '/api/geo',
  cities: '/api/cities',
};

// 流派開關的中文名（選項文字來自 /api/schools 的 schema；這裡只翻開關本身的名字，沒對到就顯示 key）
const SWITCH_LABELS = {
  bazi: { year_boundary: '年柱換年', month_stem_follows: '月干依據', late_zi: '晚子時', true_solar_time: '真太陽時', minggong_month: '命宮生月', yangren_yin_stems: '陰干羊刃', xusui_boundary: '虛歲', chenggu_year: '稱骨年', strength_method: '旺衰' },
  ziwei: { leap_month: '閏月', sihua_variant: '四化', hour_source: '時支', late_zi: '晚子時', tianma_basis: '天馬' },
  xingming: { stroke_basis: '筆畫', numeral_strokes: '數字字', jiashu: '假數' },
  astrology: { house_system: '宮制' },
  liuren: { yuejiang: '月將換將', guiren: '貴人表' },
};
SWITCH_LABELS.meihua = { hour_source: '時辰', late_zi: '晚子時' };
SWITCH_LABELS.xiaoliuren = { late_zi: '晚子時' };   // 小六壬（12-2 加映）
const SCHOOL_STORE_KEY = 'bof.school';
const LLM_STORE_KEY = 'bof.llm';
// 思考深度的中文（清單本身來自 /api/llm/backends 的 thinking）
const THINKING_LABELS = { default: '預設（依供應商）', off: '關（最便宜、最快）', low: '低', high: '高' };

// 出生地：文字欄＋ datalist（城市表來自 /api/cities）；輸入後打 /api/geo 自動補經度與時區（含台灣日光節約時間）
const MOCK = Boolean(window.MOCK_DATA);          // index.html?mock=1 時為 true
const HTML2CANVAS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';

// ------------------------------------------------------------------ 狀態
const state = {
  charts: { bazi: null, ziwei: null, xingming: null },   // 目前（第一個人）的命盤；姓名學只在填了姓名時有
  xingmingError: null,                   // 姓名學排不出來的原因（非中文、查不到筆畫）
  candidates: null,                      // 紫微缺時辰時的十二時辰候選
  chartSystem: 'bazi',                   // 排盤分頁目前顯示的系統
  readingSystem: 'bazi',
  reading: null,
  consistency: null,                     // 同盤問三次的報告
  synastry: null,
  chat: { sessionId: null },
  persona: null,
  cardCache: new Map(),
  // 流派：meta 是 /api/schools 的回應；name 是選中的流派；overrides 只放使用者改過（與該流派預設不同）的開關；
  // known 是從排盤回傳 chart.school.settings 學到的各流派設定（/api/schools 不給每派的值）
  school: { meta: null, name: 'default', overrides: { bazi: {}, ziwei: {} }, known: {} },
  // AI 設定（自帶金鑰）：mode 'site' 用站台的 AI；'byok' 用使用者自己的金鑰（每次請求帶 llm:{…}，伺服器不保存）
  // backends／thinkingOpts 是 /api/llm/backends 的回應；models／served／label 是驗證（/api/llm/models）後學到的
  llm: { mode: 'site', backend: '', api_key: '', model: '', base_url: '', thinking: 'default', remember: true, backends: [], thinkingOpts: [], models: [], served: '', label: '', verified: false },
  health: null,                          // /api/health 的回應（狀態列用；自帶模式時改顯示自帶）
  healthError: null,
  pillarOrder: 'ymdh',                   // 四柱左右順序：ymdh 年月日時、hdmy 時日月年（台灣傳統）；存在 localStorage
};
state.charts.xiaoliuren = null;          // 小六壬（12-2 加映）：以出生資料的日期時間起課，沒時辰也有（列十二時辰候選）

// ------------------------------------------------------------------ DOM 小工具
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));


/** 極簡 Markdown（知識卡用）：## 標題、- 條列、段落 */
function md(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null; } };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { flush(); out.push(`<h3>${esc(h[2])}</h3>`); continue; }
    const li = line.match(/^[-*]\s+(.*)$/);
    if (li) { (list ??= []).push(`<li>${esc(li[1])}</li>`); continue; }
    flush(); out.push(`<p>${esc(line)}</p>`);
  }
  flush();
  return out.join('');
}

/** 頂部提示列：kind = info | error | ok */
function notice(message, kind = 'info') {
  const box = $('#notice');
  if (!message) { box.hidden = true; return; }
  box.className = `notice ${kind}`;
  box.textContent = message;
  box.hidden = false;
}

/** 切換分頁。每次切換都記進瀏覽器的「上一頁」，iPad 左滑、按返回就能回到剛剛的分頁和位置 */
const tabScroll = {};
let histIdx = 0;
let currentTab = 'cast';
function switchTab(name, opts = {}) {
  if (name !== currentTab) tabScroll[currentTab] = window.scrollY;
  const prev = currentTab;
  $$('.tab').forEach((t) => { const on = t.dataset.tab === name; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); });
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  currentTab = name;
  if (name === prev) return;
  if (!opts.fromHistory) {
    histIdx += 1;
    try { history.pushState({ tab: name, idx: histIdx }, '', `#${name}`); } catch (e) { /* 不支援就算了 */ }
  }
  const back = $('#tab-back');
  if (back) back.hidden = histIdx <= 0;
  // 回到上一頁時捲回原本位置；切到新分頁時捲到分頁列
  if (opts.fromHistory && tabScroll[name] != null) window.scrollTo(0, tabScroll[name]);
  else { const bar = $('.tabs'); if (bar && bar.getBoundingClientRect().top < 0) bar.scrollIntoView({ block: 'start' }); }
}
window.addEventListener('popstate', (e) => {
  const tab = (e.state && e.state.tab) || (location.hash || '').slice(1) || 'cast';
  histIdx = (e.state && e.state.idx) || 0;
  if (document.getElementById(`tab-${tab}`)) switchTab(tab, { fromHistory: true });
});

function setBusy(btn, busy, label) {
  btn.disabled = busy;
  if (busy && label) { btn.dataset.label ??= btn.textContent; btn.textContent = label; }
  else if (!busy && btn.dataset.label) btn.textContent = btn.dataset.label;
}

/** 費用／token 顯示（9-1）：$0.0060、$0；5,190 */
const fmtUsd = (n) => { const v = Number(n); if (!Number.isFinite(v) || v <= 0) return '$0'; return v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(v < 1 ? 3 : 2)}`; };
const fmtTok = (n) => Number(n || 0).toLocaleString('en-US');
/** 解讀的費用列：離線示範・$0 ／ deepseek-flash・$0.0060・in 5,190 / out 1,820 tok */
// 站主模式：網址帶 ?key=… 才顯示查核結果、費用、同盤問三次（客人看不到）
const ADMIN = new URLSearchParams(location.search).has('key');
function costLine(r) {
  if (!ADMIN || !r || !r.backend) return '';
  if (r.backend === 'mock') return '離線示範・$0';
  const u = r.usage || {};
  const parts = [r.model || r.backend, fmtUsd(r.cost_usd)];
  if (u.input_tokens != null || u.output_tokens != null) parts.push(`in ${fmtTok(u.input_tokens)} / out ${fmtTok(u.output_tokens)} tok${u.cache_read_tokens ? `（快取 ${fmtTok(u.cache_read_tokens)}）` : ''}`);
  if (r.byok === true) parts.unshift('🔑 自付');       // 自帶金鑰：費用由使用者的金鑰支付，不計入本站預算
  return parts.join('・');
}

/** 小視窗（今日用量等）：沿用 index.html 的 #card-dialog */
function openDialog(...children) {
  const dlg = $('#card-dialog');
  if (!dlg) return;
  clear($('#card-dialog-body')).append(...children.flat().filter(Boolean));
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

// ------------------------------------------------------------------ 呼叫層
class ApiError extends Error {
  constructor(status, body) {
    super((body && body.message) || `HTTP ${status}`);
    this.status = status;
    this.code = body && body.error;
    this.data = body || {};
  }
}

/** JSON 請求；非 2xx 丟 ApiError（body 依契約為 {error, message, ...}） */
async function request(path, { method = 'GET', body } = {}) {
  if (MOCK) return mockRequest(path, body);
  let res;
  try {
    const headers = body ? { 'Content-Type': 'application/json' } : {};
    const ents = entTokens();
    if (ents.length) headers['X-Entitlement'] = ents.join(',');   // 已購買憑證（付費功能、無限追問用）
    res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new ApiError(0, { error: 'network', message: '連不上後端，請確認服務是否啟動。' });
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { error: 'bad_json', message: text.slice(0, 200) }; }
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

/** 把 API 錯誤翻成使用者看得懂的訊息；需要時辰的 422 交給呼叫端處理 */
function explainError(err) {
  if (!(err instanceof ApiError)) return err.message || String(err);
  if (err.code === 'redraw_limit') return err.message;
  if (err.status === 429) return entValid('unlimited_chat') ? (err.message || '今日 AI 額度已用完，明天再來。') : '今日免費次數已用完，明天再來；或到「加值報告」開通 30 天無限追問。';
  if (err.status === 402) { switchTab('premium'); return err.message || '這是付費功能，請先購買。'; }
  if (err.status === 503) return '月老暫時休息中，請稍後再試。';
  if (err.status === 400 && err.code === 'refused') return err.data.reply || err.message;
  if (err.status === 422 && err.code === 'needs_birth_time' && err.data && err.data.system === 'meihua') return err.message || '梅花易數需要出生時辰。';
  if (err.status === 422 && err.code === 'needs_birth_time') return '紫微斗數需要出生時辰。';
  if (err.status === 422 && err.code === 'liuren_needs_time') { $('#birth-panel').open = true; return '大六壬要用時辰起課，請在出生資料填時間（占事就填問事當下的時間）。'; }
  if (err.status === 422 && (err.code === 'needs_full_name' || err.code === 'bad_name')) { $('#birth-panel').open = true; return err.code === 'needs_full_name' ? '姓名學需要完整姓名，請在出生資料填「姓名」。' : err.message; }
  if (err.status === 400 && err.code === 'bad_school') { const p = $('#school-panel'); if (p) p.open = true; return err.message || '流派設定有誤。'; }
  if (err.status === 400 && err.code === 'bad_llm') { const msg = err.message || 'AI 設定有誤。'; llmShowError(msg); return msg; }
  return err.message;
}

/** mock 模式：依路徑回假資料，模擬網路延遲 */
async function mockRequest(path, body) {
  const M = window.MOCK_DATA;
  await new Promise((r) => setTimeout(r, 250));
  const birthHasTime = (b) => Boolean(b && b.birth_time);
  // 把請求帶的 school／overrides 反映到回傳的 chart.school（mock-data.js 的 schoolFor 會算；沒有就原樣）
  const withSchool = (chart) => {
    if (!chart || typeof M.schoolFor !== 'function') return chart;
    const info = M.schoolFor(body || {});
    if (info && info.error) throw new ApiError(400, { error: 'bad_school', message: info.error });
    return info ? { ...chart, school: info } : chart;
  };
  if (path === API.persona) return M.persona;
  if (path === API.health) return M.health;
  if (path === API.schools) { if (!M.schools) throw new ApiError(404, { error: 'not_found', message: 'mock 沒有 schools' }); return M.schools; }
  if (path === API.llmBackends) { if (!M.llm_backends) throw new ApiError(404, { error: 'not_found', message: 'mock 沒有 llm_backends' }); return M.llm_backends; }
  if (path === API.cities) { if (!Array.isArray(M.cities)) throw new ApiError(404, { error: 'not_found', message: 'mock 沒有 cities' }); return M.cities; }
  if (path.startsWith(API.geo + '?')) {
    const q = new URLSearchParams(path.slice(API.geo.length + 1));
    if (typeof M.geoLookup !== 'function') throw new ApiError(404, { error: 'not_found', message: 'mock 沒有 geo' });
    return M.geoLookup(q.get('place') || '', q.get('date') || '');
  }
  if (path === API.llmModels) {
    const b = body || {};
    const entry = ((M.llm_backends || {}).backends || []).find((x) => x.name === b.backend);
    if (!entry) throw new ApiError(400, { error: 'bad_llm', message: `不支援的供應商：${b.backend || '（空白）'}` });
    if (entry.needs_key && !b.api_key) throw new ApiError(400, { error: 'bad_llm', message: `${entry.label} 需要金鑰` });
    if (b.api_key === 'bad') return { ok: false, backend: b.backend, label: entry.label, model: b.model || entry.default_model, models: [], served: '', error: '401 invalid key' };
    const base = M.llm_models || {};
    const models = (base.backend === b.backend && Array.isArray(base.models) && base.models.length) ? base.models : [{ id: entry.default_model, name: entry.default_model }];
    const model = b.model || entry.default_model;
    return { ...base, ok: true, backend: b.backend, label: entry.label, model, models, served: models.some((m) => m.id === model) ? model : models[0].id, error: '' };
  }
  // 自帶金鑰：解讀／對話回傳標上 byok，backend／model 照請求的 llm 回
  const withByok = (r) => (body && body.llm) ? { ...r, byok: true, backend: body.llm.backend, model: body.llm.model || r.model } : r;
  // 姓名學：有填姓名才有盤（mock 只有一份：陳美玲）
  const hasName = Boolean(body && body.birth && body.birth.full_name && M.xingming);
  const needsName = () => { if (body.system === 'xingming' && !hasName) throw new ApiError(422, { error: 'needs_full_name', message: '姓名學需要完整姓名' }); };
  if (path === API.castAll) {
    const hasTime = birthHasTime(body.birth);
    return { bazi: withSchool(M.bazi), ziwei: hasTime ? withSchool(M.ziwei) : null, ziwei_candidates: hasTime ? null : M.ziwei_candidates,
      xingming: hasName ? withSchool(M.xingming) : null, xingming_error: null,
      meihua: hasTime && M.meihua ? withSchool(M.meihua) : null, meihua_error: hasTime ? null : '梅花易數需要出生時辰：下卦與動爻都要加上時辰數，沒有時辰不硬猜', astrology: M.astrology ? withSchool(M.astrology) : null, xiaoliuren: M.xiaoliuren ? withSchool(M.xiaoliuren) : null, liuren: hasTime ? withSchool(M.liuren) : null, liuren_error: hasTime ? null : '大六壬要用時辰起課（占時）' };
  }
  // 梅花易數：有時辰才有盤（mock 只有一份：小美）
  const meihuaGuard = () => { if (body.system === 'meihua' && !birthHasTime(body.birth)) throw new ApiError(422, { error: 'needs_birth_time', system: 'meihua', message: '梅花易數需要出生時辰：下卦與動爻都要加上時辰數，沒有時辰不硬猜' }); };
  if (path === API.cast && body.system === 'meihua') { meihuaGuard(); return withSchool(M.meihua); }
  if (path === API.reading && body.system === 'meihua') { meihuaGuard(); return withByok(M.reading_meihua); }
  // 西洋占星（12-6）：mock 只有一份（小美）
  if ((path === API.cast || path === API.reading) && body.system === 'astrology' && M.astrology) return path === API.cast ? withSchool(M.astrology) : withByok(M.reading_astrology);
  // 小六壬（12-2 加映）：mock 只有一份（小美 1990-06-15 14:30）
  if (path === API.cast && body.system === 'xiaoliuren') return withSchool(M.xiaoliuren);
  if (path === API.reading && body.system === 'xiaoliuren') return withByok(M.reading_xiaoliuren);
  if (path === API.cast) {
    if (body.system === 'liuren') { if (!birthHasTime(body.birth)) throw new ApiError(422, { error: 'liuren_needs_time', message: '大六壬要用時辰起課' }); return withSchool(M.liuren); }
    if (body.system === 'ziwei' && !birthHasTime(body.birth)) throw new ApiError(422, { error: 'needs_birth_time', message: '紫微斗數需要出生時辰', candidates: M.ziwei_candidates });
    needsName();
    return withSchool({ ziwei: M.ziwei, xingming: M.xingming }[body.system] || M.bazi);
  }
  if (path === API.reading) {
    if (body.system === 'liuren') { if (!birthHasTime(body.birth)) throw new ApiError(422, { error: 'liuren_needs_time', message: '大六壬要用時辰起課' }); return withByok(M.reading_liuren); }
    if (body.system === 'ziwei' && !birthHasTime(body.birth)) throw new ApiError(422, { error: 'needs_birth_time', message: '紫微斗數需要出生時辰', candidates: M.ziwei_candidates });
    needsName();
    return withByok({ ziwei: M.reading_ziwei, xingming: M.reading_xingming }[body.system] || M.reading_bazi);
  }
  if (path === API.synastry) {
    const s = M.synastry;
    return { ...s, a: withSchool(s.a), b: withSchool(s.b), a_ziwei: withSchool(s.a_ziwei), b_ziwei: withSchool(s.b_ziwei) };
  }
  if (path === API.consistency) {
    if (body.system === 'ziwei' && !birthHasTime(body.birth)) throw new ApiError(422, { error: 'needs_birth_time', message: '紫微斗數需要出生時辰', candidates: M.ziwei_candidates });
    await new Promise((r) => setTimeout(r, 900));   // 假裝問了三次
    return M.consistency;
  }
  if (path === API.usage) return M.usage;
  if (path === API.chat) {
    const q = body.message || '';
    const r = M.chat.replies;
    if (/股票|投資|買房|病|藥|官司|訴訟|死/.test(q)) throw new ApiError(400, { error: 'refused', message: '越界問題', reply: r.refuse.reply });
    const pick = /流年|明年|今年|20\d\d/.test(q) ? r.recast : /是什麼|什麼是|意思|解釋/.test(q) ? r.lookup : r.answer;
    return withByok({ session_id: M.chat.session_id, chart_summary: M.chat.chart_summary, ...pick });
  }
  if (path.startsWith(API.cards + '/')) {
    const id = decodeURIComponent(path.slice(API.cards.length + 1));
    if (M.cards[id]) return M.cards[id];
    throw new ApiError(404, { error: 'not_found', message: `找不到知識卡 ${id}` });
  }
  if (path === API.cards) return Object.values(M.cards);
  throw new ApiError(404, { error: 'not_found', message: `mock 沒有 ${path}` });
}

/** 解析 SSE：fetch + ReadableStream，逐個 event 回呼 */
async function readSSE(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const dispatch = (block) => {
    let event = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) onEvent(event, data.join('\n'));
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx).replace(/^\r?\n\r?\n/, '');
      if (block.trim()) dispatch(block);
    }
  }
  if (buffer.trim()) dispatch(buffer);
}

/** 串流解讀：delta 逐段回呼，done 回傳完整 Reading。失敗則丟錯，由呼叫端退回非串流端點。 */
async function streamReading(body, onDelta) {
  if (MOCK) {
    const reading = await mockRequest(API.reading, body);
    for (const sec of reading.sections) {
      for (const ch of `【${sec.title}】${sec.text}\n`) { onDelta(ch); await new Promise((r) => setTimeout(r, 8)); }
    }
    return reading;
  }
  const res = await fetch(API.readingStream, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body) });
  if (!res.ok) {
    let json = null; try { json = await res.json(); } catch { /* 非 JSON */ }
    throw new ApiError(res.status, json);
  }
  if (!res.body || !/text\/event-stream/.test(res.headers.get('content-type') || '')) throw new Error('SSE 不可用');
  let result = null;
  let streamError = null;
  await readSSE(res, (event, data) => {
    if (event === 'delta') { try { onDelta(JSON.parse(data).text || ''); } catch { onDelta(data); } }
    else if (event === 'done') { result = JSON.parse(data); }
    else if (event === 'error') { let j = null; try { j = JSON.parse(data); } catch { j = { message: data }; } streamError = new ApiError(j.status || 500, j); }
  });
  if (streamError) throw streamError;
  if (!result) throw new Error('串流未收到 done');
  return result;
}

/** 知識卡（有快取） */
async function fetchCard(id) {
  if (state.cardCache.has(id)) return state.cardCache.get(id);
  const p = request(API.card(id)).catch((e) => ({ id, error: explainError(e) }));
  state.cardCache.set(id, p);
  return p;
}

// ------------------------------------------------------------------ 出生資料表單
/** 城市表 → <datalist>：每城一個 name 選項，別名各一個（value 別名、label 顯示名） */
async function loadCities() {
  const list = $('#city-list');
  if (!list) return;
  try {
    const cities = await request(API.cities);
    if (!Array.isArray(cities)) return;
    const opts = [];
    for (const c of cities) {
      if (!c || !c.name) continue;
      const label = `${c.name}${c.longitude != null ? '　經度 ' + c.longitude : ''}${c.tz != null ? '　UTC' + (c.tz >= 0 ? '+' : '') + c.tz : ''}`;
      opts.push(el('option', { value: c.name, label }));
      for (const a of (Array.isArray(c.aliases) ? c.aliases : [])) if (a && a !== c.name) opts.push(el('option', { value: a, label }));
    }
    clear(list).append(...opts);
  } catch { /* 舊後端沒有 /api/cities：欄位照樣可自填 */ }
}

/** 出生地 → /api/geo：自動填經度與時區，欄下顯示說明（DST 時淡金）；查不到就顯示 message、不改原值 */
async function geoLookup(form) {
  const input = form.elements.place;
  const note = $('.geo-note', form);
  const place = (input.value || '').trim();
  const setNote = (text, cls) => { if (!note) return; note.textContent = text || ''; note.className = `hint geo-note${cls ? ' ' + cls : ''}`; };
  if (!place) { setNote(''); showDst(form, false); return; }
  const date = form.elements.birth_date.value;
  setNote('查詢中…');
  const seq = (form._geoSeq = (form._geoSeq || 0) + 1);
  try {
    const g = await request(`${API.geo}?place=${encodeURIComponent(place)}${date ? '&date=' + encodeURIComponent(date) : ''}`);
    if (seq !== form._geoSeq) return;                 // 使用者又改了，丟掉舊結果
    if (!g || !g.name) { setNote((g && g.message) || `查不到「${place}」，請手動填經度與時區`, 'miss'); showDst(form, false); return; }
    if (g.longitude != null) form.elements.longitude.value = g.longitude;
    if (g.tz_offset_hours != null) form.elements.tz_offset_hours.value = g.tz_offset_hours;
    // 日光節約時間的年份：出生地下面出現勾選框（預設勾）；取消＝證件時間已是標準時，時區退回 +8
    showDst(form, !!g.dst && g.tz_offset_hours != null, Number(g.tz_offset_hours) - 1);
    const tz = g.tz_offset_hours != null ? `UTC${g.tz_offset_hours >= 0 ? '+' : ''}${g.tz_offset_hours}` : '';
    setNote(g.note || `${g.name}${g.longitude != null ? '・經度 ' + g.longitude : ''}${tz ? '・' + tz : ''}`, g.dst ? 'dst' : 'ok');
    // 查到了就把焦點移開：datalist 的建議選單還開著時，下一次點「排盤」會先被拿去關選單
    if (document.activeElement === form.elements.place) form.elements.place.blur();
  } catch (e) {
    if (seq !== form._geoSeq) return;
    setNote('查不到出生地：' + explainError(e), 'miss');
  }
}

/** 出生地下方的日光節約勾選框：on＝出現並勾選，base＝標準時的時區（台灣 8） */
function showDst(form, on, base) {
  const box = form.elements.dst;
  if (!box) return;
  const label = box.closest('.dst-check');
  label.hidden = !on;
  box.checked = on;
  label.dataset.base = on ? String(base) : '';
}

function setupPlaceField(form) {
  const input = form.elements.place;
  if (!input) return;
  const box = form.elements.dst;
  if (box) {
    // 勾／不勾：時區在「標準時＋1」與「標準時」之間切換，跟送出去的日光節約小時數一致
    box.addEventListener('change', () => {
      const base = Number(box.closest('.dst-check').dataset.base);
      if (Number.isFinite(base)) form.elements.tz_offset_hours.value = box.checked ? base + 1 : base;
    });
    // 手動改時區：以使用者填的為準，收起勾選框
    form.elements.tz_offset_hours.addEventListener('input', () => showDst(form, false));
  }
  input.addEventListener('change', () => geoLookup(form));
  // 日期變了也重查：台灣日光節約時間依出生日而定
  form.elements.birth_date.addEventListener('change', () => { if ((input.value || '').trim()) geoLookup(form); });
}

/** 讀表單 → birth 物件（契約格式；空欄位不送）。place 照送；前端已填經度就以前端為準（後端只在缺經度時補） */
function readBirth(form) {
  const fd = new FormData(form);
  // 真太陽時不在這裡指定：交給流派設定（課程預設開、手錶時間派關）
  const birth = { birth_date: fd.get('birth_date'), tz_offset_hours: Number(fd.get('tz_offset_hours') || 8) };
  const dst = form.elements.dst;
  if (dst && dst.checked && !dst.closest('.dst-check').hidden) birth.dst_hours = 1;
  if (!birth.birth_date) throw new Error('請填出生日期。');
  const name = (fd.get('name') || '').trim();
  if (name) birth.name = name;
  const fullName = (fd.get('full_name') || '').trim();
  if (fullName) birth.full_name = fullName;
  const t = fd.get('birth_time');
  if (t) birth.birth_time = t.slice(0, 5);
  if (fd.get('gender')) birth.gender = fd.get('gender');
  const place = (fd.get('place') || '').trim();
  if (place) birth.place = place;
  const lng = fd.get('longitude');
  if (lng !== '' && lng != null && Number.isFinite(Number(lng))) birth.longitude = Number(lng);
  return birth;
}

/** 顯示用的名字：稱呼 → 姓名 → 預設字 */
function displayName(b, fallback) { return (b && (b.name || (b.full_name || '').replace(/\s+/g, ''))) || fallback; }

/** 合盤用：第二個人不用填稱呼，沒填就叫「你」和「對方」 */
function synA() { const b = readBirth($('#birth-form')); if (!b.name) b.name = displayName(b, '你'); return b; }
function synB() { const b = readBirth($('#birth-form-b')); if (!b.name) b.name = '對方'; return b; }

/** 開新分頁：一頁式報告（report.html），帶目前表單與流派 */
function openReport(form) {
  let birth;
  try { birth = readBirth(form); } catch (e) { notice(e.message, 'error'); $('#birth-panel').open = true; return; }
  const q = new URLSearchParams();
  const fields = { name: birth.name, full_name: birth.full_name, birth_date: birth.birth_date, birth_time: birth.birth_time, gender: birth.gender, place: birth.place, longitude: birth.longitude, tz: birth.tz_offset_hours, dst: birth.dst_hours };
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') q.set(k, String(v));
  const sp = schoolPayload();
  if (sp.school) q.set('school', sp.school);
  if (sp.overrides) q.set('overrides', JSON.stringify(sp.overrides));
  if (MOCK) q.set('mock', '1');
  // 小六壬（12-2 加映）：盤一定印；AI 解讀多花一次，只在正看著小六壬（排盤或解讀分頁選了小六壬）時才加
  if (state.chartSystem === 'xiaoliuren' || state.readingSystem === 'xiaoliuren') q.set('xiaoliuren', '1');
  window.open(`report.html?${q.toString()}`, '_blank', 'noopener');
}

function describeBirth(b) {
  return `${displayName(b, '你')}・${b.birth_date}${b.birth_time ? ' ' + b.birth_time : '（時辰不明）'}${b.place ? '・' + b.place : ''}`;
}

/** 出生日期改成「年／月／日」三個下拉選單（iPad 的日期轉輪很難選年份）。
 *  原本的 birth_date 欄位留著（改成隱藏），選單一變就寫回去，其他程式照舊讀它。 */
function setupDateSelects(form) {
  const input = form.elements.birth_date;
  if (!input || input.dataset.selects) return;
  input.dataset.selects = '1';
  input.type = 'hidden';
  const thisYear = new Date().getFullYear();
  const opt = (v, t) => el('option', { value: v, text: t });
  const y = el('select', { 'aria-label': '出生年' }, opt('', '年'));
  for (let i = thisYear; i >= 1920; i--) y.append(opt(String(i), i > 1911 ? `${i}（民${i - 1911}）` : String(i)));
  const m = el('select', { 'aria-label': '出生月' }, opt('', '月'));
  for (let i = 1; i <= 12; i++) m.append(opt(String(i).padStart(2, '0'), `${i}月`));
  const d = el('select', { 'aria-label': '出生日' }, opt('', '日'));
  const fillDays = () => {
    const n = y.value && m.value ? new Date(Number(y.value), Number(m.value), 0).getDate() : 31;
    const keep = d.value;
    while (d.options.length > 1) d.remove(1);
    for (let i = 1; i <= n; i++) d.append(opt(String(i).padStart(2, '0'), `${i}日`));
    d.value = keep && Number(keep) <= n ? keep : '';
  };
  const write = () => {
    fillDays();
    const v = y.value && m.value && d.value ? `${y.value}-${m.value}-${d.value}` : '';
    if (v !== input.value) { input.value = v; input.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  [y, m, d].forEach((s) => s.addEventListener('change', write));
  input.syncSelects = () => {
    const [yy, mm, dd] = (input.value || '').split('-');
    if (yy && !y.querySelector(`option[value="${yy}"]`)) y.append(opt(yy, yy));
    y.value = yy || ''; m.value = mm || ''; fillDays(); d.value = dd || '';
  };
  input.after(el('span', { class: 'date-selects' }, y, m, d));
  fillDays();
  input.syncSelects();
}

/** 記住第一個人的表單（純方便，失敗就算了） */
function rememberForm(form, key) {
  try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(new FormData(form)))); } catch { /* 忽略 */ }
}
function restoreForm(form, key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (!saved) return;
    for (const [k, v] of Object.entries(saved)) { const f = form.elements[k]; if (f && v !== 'custom') f.value = v; }   // 舊版把「自填經度」存成 custom
  } catch { /* 忽略 */ }
}

// ------------------------------------------------------------------ 流派面板（進階）
/** schema（/api/schools）的兩組開關；沒載到就空物件，面板什麼都不畫 */
const schoolSchema = () => (state.school.meta && state.school.meta.schema) || {};
const schoolList = () => (state.school.meta && Array.isArray(state.school.meta.schools)) ? state.school.meta.schools : [];
const schoolEntry = (name) => schoolList().find((s) => s && s.name === name) || null;

/** 某流派的開關預設值：先用排盤回傳學到的設定（known），沒有就用 schema 的 default */
function schoolBase(name) {
  const schema = schoolSchema();
  const known = state.school.known[name] || {};
  const out = {};
  for (const sys of Object.keys(schema)) {
    out[sys] = {};
    for (const [key, sw] of Object.entries(schema[sys] || {})) {
      const k = known[sys] && known[sys][key];
      out[sys][key] = (k != null && sw && sw.options && k in sw.options) ? k : (sw && sw.default);
    }
  }
  return out;
}

/** 目前的開關值（流派預設 + 使用者覆寫） */
function schoolEffective() {
  const base = schoolBase(state.school.name);
  for (const sys of Object.keys(base)) Object.assign(base[sys], state.school.overrides[sys] || {});
  return base;
}

/** 所有 POST 共用：{school, overrides?}；overrides 只放使用者改過的開關 */
function schoolPayload() {
  const out = {};
  if (state.school.name) out.school = state.school.name;
  const ov = {};
  for (const [sys, map] of Object.entries(state.school.overrides || {})) if (map && Object.keys(map).length) ov[sys] = { ...map };
  if (Object.keys(ov).length) out.overrides = ov;
  return out;
}
const schoolOverrideCount = () => Object.values(state.school.overrides || {}).reduce((n, m) => n + Object.keys(m || {}).length, 0);

/** 畫面上要顯示的「目前選的流派」：{title, summary}（還沒排盤時用 /api/schools 的資料拼） */
function schoolCurrentInfo() {
  const s = schoolEntry(state.school.name) || { title: state.school.name || '課程預設' };
  const n = schoolOverrideCount();
  return { name: state.school.name, title: `${s.title || s.name}${n ? '（改 ' + n + ' 項）' : ''}`, summary: s.description || '' };
}

function saveSchoolPrefs() {
  try { localStorage.setItem(SCHOOL_STORE_KEY, JSON.stringify({ name: state.school.name, overrides: state.school.overrides, known: state.school.known })); } catch { /* 忽略 */ }
}
function loadSchoolPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(SCHOOL_STORE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.name === 'string') state.school.name = saved.name;
    if (saved.overrides && typeof saved.overrides === 'object') state.school.overrides = { bazi: {}, ziwei: {}, ...saved.overrides };
    if (saved.known && typeof saved.known === 'object') state.school.known = saved.known;
  } catch { /* 忽略 */ }
}

/** 四柱排列：主頁、合盤、報告頁共用同一個設定 */
function loadPillarOrder() {
  try { state.pillarOrder = localStorage.getItem(PILLAR_ORDER_KEY) === 'hdmy' ? 'hdmy' : 'ymdh'; } catch { /* 忽略 */ }
}
function setPillarOrder(order) {
  state.pillarOrder = order;
  try { localStorage.setItem(PILLAR_ORDER_KEY, order); } catch { /* 忽略 */ }
  renderChartArea();
  if (state.synastry) renderSynastry(state.synastry);
}

/** 流派或開關變了：命盤會不同 → 對話 session 作廢；提示重新排盤 */
function schoolChanged() {
  state.chat.sessionId = null;
  saveSchoolPrefs();
  renderSchoolBrief();
  const stale = $('#school-stale');
  if (stale) stale.hidden = !(state.charts.bazi || state.charts.ziwei || state.charts.xingming);
  const reset = $('#school-reset');
  if (reset) reset.disabled = schoolOverrideCount() === 0;
  const panel = $('#school-panel');
  if (panel) panel.classList.toggle('customised', schoolOverrideCount() > 0 || state.school.name !== ((state.school.meta && state.school.meta.default) || 'default'));
}

function renderSchoolBrief() {
  const brief = $('#school-brief');
  if (!brief) return;
  const info = schoolCurrentInfo();
  brief.textContent = state.school.meta ? info.title : '';
  const entry = schoolEntry(state.school.name) || {};
  const desc = $('#school-desc'); const src = $('#school-source');
  if (desc) desc.textContent = entry.description || '';
  if (src) src.textContent = entry.source ? `出處：${entry.source}` : '';
}

/** 兩組開關（八字／紫微）：每個開關一個 select，選項文字用 schema.options；與流派預設不同的標成 changed */
function renderSchoolSwitches() {
  const box = $('#school-groups');
  if (!box) return;
  clear(box);
  const schema = schoolSchema();
  const base = schoolBase(state.school.name);
  const titles = { bazi: '八字', ziwei: '紫微', xingming: '姓名學' };
  titles.meihua = '梅花易數';
  titles.astrology = '西洋占星';   // 12-6
  titles.xiaoliuren = '小六壬';
  titles.liuren = '大六壬';                       // 12-7
  for (const sys of Object.keys(schema)) {
    const fields = Object.entries(schema[sys] || {}).filter(([, sw]) => sw && sw.options && typeof sw.options === 'object');
    if (!fields.length) continue;
    box.append(el('fieldset', { class: 'school-group' },
      el('legend', { text: titles[sys] || sys }),
      el('div', { class: 'school-grid' }, fields.map(([key, sw]) => {
        const ov = (state.school.overrides[sys] || {})[key];
        const cur = ov != null ? ov : base[sys][key];
        const sel = el('select', { dataset: { sys, key }, 'aria-label': `${titles[sys] || sys}・${(SWITCH_LABELS[sys] || {})[key] || key}` },
          Object.entries(sw.options).map(([val, label]) => el('option', { value: val, text: String(label) })));
        if (cur != null && cur in sw.options) sel.value = cur;
        sel.classList.toggle('changed', ov != null && ov !== base[sys][key]);
        sel.addEventListener('change', () => {
          const b = schoolBase(state.school.name)[sys][key];
          state.school.overrides[sys] ??= {};
          if (sel.value === b) delete state.school.overrides[sys][key]; else state.school.overrides[sys][key] = sel.value;
          sel.classList.toggle('changed', sel.value !== b);
          schoolChanged();
        });
        return el('label', { class: 'school-switch' },
          el('span', { class: 'sw-name', text: (SWITCH_LABELS[sys] || {})[key] || key, title: `${sys}.${key}` }), sel);
      }))));
  }
  const reset = $('#school-reset');
  if (reset) reset.disabled = schoolOverrideCount() === 0;
}

/** 排盤回傳的 chart.school.settings：沒被覆寫的開關就是該流派的真實預設，記起來（known） */
function learnSchool(chart) {
  const sc = chart && chart.school;
  if (!sc || !sc.settings || typeof sc.settings !== 'object') return;
  const name = String(sc.name || '').replace(/\+custom$/, '');
  if (!name || name !== state.school.name) return;
  const known = state.school.known[name] = state.school.known[name] || {};
  let changed = false;
  for (const [sys, map] of Object.entries(sc.settings)) {
    if (!map || typeof map !== 'object') continue;
    known[sys] = known[sys] || {};
    for (const [key, val] of Object.entries(map)) {
      if ((state.school.overrides[sys] || {})[key] != null) continue;   // 使用者改過的看不出流派預設
      if (known[sys][key] !== val) { known[sys][key] = val; changed = true; }
    }
  }
  if (changed) { saveSchoolPrefs(); renderSchoolSwitches(); }
}

function setupSchoolPanel() {
  const panel = $('#school-panel');
  const sel = $('#school-select');
  if (!panel || !sel) return;
  loadSchoolPrefs();
  const list = schoolList();
  const def = (state.school.meta && state.school.meta.default) || 'default';
  clear(sel).append(...list.map((s) => el('option', { value: s.name, text: s.title || s.name })));
  if (!list.length) { panel.hidden = true; return; }
  if (!schoolEntry(state.school.name)) { state.school.name = schoolEntry(def) ? def : list[0].name; state.school.overrides = { bazi: {}, ziwei: {} }; }
  sel.value = state.school.name;
  sel.addEventListener('change', () => {
    state.school.name = sel.value;
    state.school.overrides = { bazi: {}, ziwei: {} };
    renderSchoolSwitches();
    schoolChanged();
  });
  $('#school-reset').addEventListener('click', () => {
    state.school.overrides = { bazi: {}, ziwei: {} };
    renderSchoolSwitches();
    schoolChanged();
  });
  renderSchoolSwitches();
  renderSchoolBrief();
  if (schoolOverrideCount() || state.school.name !== def) panel.classList.add('customised');
}

async function loadSchools() {
  try {
    const meta = await request(API.schools);
    if (meta && Array.isArray(meta.schools)) state.school.meta = meta;
  } catch { /* 舊後端沒有 /api/schools：面板不顯示，請求也不帶流派 */ }
  if (!state.school.meta) { const p = $('#school-panel'); if (p) p.hidden = true; state.school.name = ''; return; }
  setupSchoolPanel();
}

// ------------------------------------------------------------------ AI 設定（自帶金鑰）
const llmBackendEntry = (name) => state.llm.backends.find((b) => b && b.name === (name ?? state.llm.backend)) || null;
/** 供應商短名：「Gemini（Google）」→「Gemini」 */
const llmShortLabel = (label) => String(label || '').replace(/[（(].*?[）)]/g, '').trim();
/** 自帶模式是否生效（面板有載到供應商清單且選了自帶） */
const llmActive = () => state.llm.mode === 'byok' && state.llm.backends.length > 0;
/** 自帶模式下金鑰是否齊全：需要金鑰的供應商要有金鑰；openai_compatible 不必 */
function llmReady() {
  const entry = llmBackendEntry();
  if (!entry) return false;
  return entry.needs_key === false || Boolean(state.llm.api_key);
}

/** 所有會叫 AI 的 POST 共用：自帶模式且金鑰齊全 → { llm: {backend, api_key, model, base_url, thinking} }；否則 {} */
function llmPayload() {
  if (!llmActive() || !llmReady()) return {};
  const entry = llmBackendEntry() || {};
  return { llm: {
    backend: state.llm.backend,
    api_key: state.llm.api_key || '',
    model: state.llm.model || entry.default_model || '',
    base_url: state.llm.backend === 'openai_compatible' ? (state.llm.base_url || entry.base_url || '') : '',
    thinking: state.llm.thinking || 'default',
  } };
}

/** 按解讀／對話前的守門：自帶模式但金鑰空白 → 不送請求，提示並展開面板 */
function llmGuard() {
  if (!llmActive() || llmReady()) return true;
  llmShowError('請先填金鑰並驗證。');
  notice('自帶金鑰模式：請先填金鑰並驗證。', 'error');
  const key = $('#llm-key'); if (key) key.focus();
  return false;
}

/** 面板內的紅字（400 bad_llm、金鑰空白等），同時展開面板 */
function llmShowError(message) {
  const panel = $('#llm-panel');
  const box = $('#llm-error');
  if (panel) { panel.hidden = false; panel.open = true; }
  if (box) { box.textContent = message || ''; box.hidden = !message; }
}

function saveLlmPrefs() {
  try {
    const s = state.llm;
    const out = { mode: s.mode, backend: s.backend, model: s.model, base_url: s.base_url, thinking: s.thinking, remember: s.remember, served: s.served, label: s.label, verified: s.verified };
    if (s.remember) out.api_key = s.api_key;             // 勾「記住」才存金鑰
    localStorage.setItem(LLM_STORE_KEY, JSON.stringify(out));
  } catch { /* 忽略 */ }
}
function loadLlmPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(LLM_STORE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return;
    const s = state.llm;
    if (saved.mode === 'byok' || saved.mode === 'site') s.mode = saved.mode;
    for (const k of ['backend', 'model', 'base_url', 'thinking', 'served', 'label']) if (typeof saved[k] === 'string') s[k] = saved[k];
    if (typeof saved.remember === 'boolean') s.remember = saved.remember;
    if (s.remember && typeof saved.api_key === 'string') s.api_key = saved.api_key;
    s.verified = saved.verified === true && Boolean(s.api_key || !((llmBackendEntry() || {}).needs_key));
  } catch { /* 忽略 */ }
}
function clearLlmPrefs() {
  try { localStorage.removeItem(LLM_STORE_KEY); } catch { /* 忽略 */ }
}

/** 面板 summary 右側的狀態：「站台預設」或「自帶：Gemini・gemini-2.5-pro」 */
function llmBriefText() {
  if (!llmActive()) return '站台預設';
  const entry = llmBackendEntry() || {};
  const model = state.llm.model || entry.default_model || '';
  return `自帶：${llmShortLabel(state.llm.label || entry.label || state.llm.backend)}${model ? '・' + model : ''}${llmReady() ? '' : '（未填金鑰）'}`;
}

/** 設定變了（模式／供應商／模型…）：對話 session 作廢、存檔、更新摘要與頁首狀態列 */
function llmChanged({ resetSession = true } = {}) {
  if (resetSession) state.chat.sessionId = null;
  saveLlmPrefs();
  const brief = $('#llm-brief'); if (brief) brief.textContent = llmBriefText();
  const panel = $('#llm-panel'); if (panel) panel.classList.toggle('customised', llmActive());
  renderAiStatus();
}

/** 模型 select：驗證後列出可用模型（id＋name＋context_window）；還沒驗證就只有目前選的／預設的那一個 */
function renderLlmModels() {
  const sel = $('#llm-model');
  if (!sel) return;
  const entry = llmBackendEntry() || {};
  const list = state.llm.models.length ? state.llm.models : [];
  const current = state.llm.model || entry.default_model || '';
  const opts = list.map((m) => ({ id: m.id, text: `${m.id}${m.name && m.name !== m.id ? '　' + m.name : ''}${m.context_window ? '　' + Number(m.context_window).toLocaleString('en-US') + ' ctx' : ''}` }));
  if (current && !opts.some((o) => o.id === current)) opts.unshift({ id: current, text: current });
  clear(sel).append(...opts.map((o) => el('option', { value: o.id, text: o.text })));
  if (current) sel.value = current;
  sel.disabled = opts.length === 0;
  const hint = $('#llm-model-hint');
  if (hint) hint.textContent = state.llm.verified && list.length ? `此金鑰可用 ${list.length} 個模型。` : '按「驗證並載入模型」後會列出此金鑰可用的模型。';
}

/** 驗證狀態文字：✓ 金鑰有效・實際服務 xxx／紅字錯誤 */
function renderLlmStatus(text, kind) {
  const box = $('#llm-status');
  if (!box) return;
  box.textContent = text || '';
  box.className = `llm-status${kind ? ' ' + kind : ''}`;
}

/** 依目前供應商調整欄位：base_url 只在 openai_compatible 顯示；不需金鑰的供應商把金鑰欄標成選填 */
function renderLlmFields() {
  const entry = llmBackendEntry() || {};
  const baseField = $('#llm-base-field');
  if (baseField) baseField.hidden = state.llm.backend !== 'openai_compatible';
  const base = $('#llm-base');
  if (base) { base.value = state.llm.base_url || ''; base.placeholder = entry.base_url || 'http://localhost:11434/v1'; }
  const key = $('#llm-key');
  if (key) { key.value = state.llm.api_key || ''; key.placeholder = entry.needs_key === false ? '（此供應商可留空）' : 'sk-…'; }
  const byok = $('#llm-byok'); if (byok) byok.hidden = state.llm.mode !== 'byok';
  renderLlmModels();
  if (state.llm.verified && state.llm.served) renderLlmStatus(`✓ 金鑰有效・實際服務 ${state.llm.served}`, 'ok');
  else renderLlmStatus('', '');
}

/** 驗證並載入模型：POST /api/llm/models */
async function verifyLlm() {
  const btn = $('#llm-verify');
  const entry = llmBackendEntry();
  if (!entry) { renderLlmStatus('請先選供應商。', 'error'); return; }
  if (entry.needs_key !== false && !state.llm.api_key) { renderLlmStatus('請先填金鑰。', 'error'); const k = $('#llm-key'); if (k) k.focus(); return; }
  const body = { backend: state.llm.backend, api_key: state.llm.api_key || '' };
  if (state.llm.model) body.model = state.llm.model;
  if (state.llm.backend === 'openai_compatible') body.base_url = state.llm.base_url || entry.base_url || '';
  setBusy(btn, true, '驗證中…');
  renderLlmStatus('連線中…', '');
  llmShowError('');
  try {
    const r = await request(API.llmModels, { method: 'POST', body });
    if (!r || r.ok !== true) {
      state.llm.verified = false; state.llm.served = '';
      renderLlmStatus(`✗ ${(r && r.error) || '驗證失敗'}`, 'error');
      llmChanged({ resetSession: false });
      return;
    }
    state.llm.models = Array.isArray(r.models) ? r.models.filter((m) => m && m.id) : [];
    state.llm.label = r.label || entry.label || '';
    state.llm.served = r.served || '';
    const pick = r.served || r.model || state.llm.model || entry.default_model || '';
    state.llm.model = pick;
    state.llm.verified = true;
    renderLlmModels();
    renderLlmStatus(`✓ 金鑰有效・實際服務 ${r.served || pick}`, 'ok');
    llmChanged();
  } catch (e) {
    state.llm.verified = false; state.llm.served = '';
    renderLlmStatus(`✗ ${explainError(e)}`, 'error');
    llmChanged({ resetSession: false });
  } finally {
    setBusy(btn, false);
  }
}

function setupLlmPanel() {
  const panel = $('#llm-panel');
  const backendSel = $('#llm-backend');
  if (!panel || !backendSel) return;
  const list = state.llm.backends;
  clear(backendSel).append(...list.map((b) => el('option', { value: b.name, text: b.label || b.name })));
  loadLlmPrefs();
  if (!llmBackendEntry()) { state.llm.backend = list[0].name; state.llm.model = ''; state.llm.models = []; state.llm.verified = false; state.llm.served = ''; }
  backendSel.value = state.llm.backend;
  const entry0 = llmBackendEntry() || {};
  if (!state.llm.model) state.llm.model = entry0.default_model || '';
  if (state.llm.backend === 'openai_compatible' && !state.llm.base_url) state.llm.base_url = entry0.base_url || '';
  // 思考深度
  const thinkSel = $('#llm-thinking');
  const thinkOpts = state.llm.thinkingOpts.length ? state.llm.thinkingOpts : ['default', 'off', 'low', 'high'];
  clear(thinkSel).append(...thinkOpts.map((t) => el('option', { value: t, text: THINKING_LABELS[t] || t })));
  if (!thinkOpts.includes(state.llm.thinking)) state.llm.thinking = thinkOpts[0];
  thinkSel.value = state.llm.thinking;
  // 模式
  $$('input[name=llm_mode]', panel).forEach((r) => {
    r.checked = r.value === state.llm.mode;
    r.addEventListener('change', () => {
      if (!r.checked) return;
      state.llm.mode = r.value;
      renderLlmFields();
      llmShowError('');
      llmChanged();
    });
  });
  // 供應商
  backendSel.addEventListener('change', () => {
    state.llm.backend = backendSel.value;
    const entry = llmBackendEntry() || {};
    state.llm.model = entry.default_model || '';
    state.llm.models = []; state.llm.verified = false; state.llm.served = ''; state.llm.label = entry.label || '';
    state.llm.base_url = state.llm.backend === 'openai_compatible' ? (entry.base_url || '') : '';
    renderLlmFields();
    llmShowError('');
    llmChanged();
  });
  // 金鑰（輸入即記，不等驗證；改了金鑰就要重新驗證）
  const keyInput = $('#llm-key');
  keyInput.addEventListener('input', () => {
    state.llm.api_key = keyInput.value.trim();
    if (state.llm.verified) { state.llm.verified = false; state.llm.served = ''; renderLlmStatus('金鑰已更改，請重新驗證。', ''); }
    llmChanged({ resetSession: false });
  });
  $('#llm-key-toggle').addEventListener('click', (e) => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? '隱藏' : '顯示';
    e.currentTarget.setAttribute('aria-label', show ? '隱藏金鑰' : '顯示金鑰');
  });
  const baseInput = $('#llm-base');
  baseInput.addEventListener('input', () => { state.llm.base_url = baseInput.value.trim(); if (state.llm.verified) { state.llm.verified = false; state.llm.served = ''; renderLlmStatus('端點已更改，請重新驗證。', ''); } llmChanged({ resetSession: false }); });
  thinkSel.addEventListener('change', () => { state.llm.thinking = thinkSel.value; llmChanged(); });
  $('#llm-model').addEventListener('change', (e) => { state.llm.model = e.target.value; llmChanged(); });
  $('#llm-verify').addEventListener('click', verifyLlm);
  // 記住／清除
  const remember = $('#llm-remember');
  remember.checked = state.llm.remember;
  remember.addEventListener('change', () => { state.llm.remember = remember.checked; saveLlmPrefs(); });
  $('#llm-clear').addEventListener('click', () => {
    clearLlmPrefs();
    Object.assign(state.llm, { mode: 'site', backend: list[0].name, api_key: '', model: list[0].default_model || '', base_url: list[0].name === 'openai_compatible' ? (list[0].base_url || '') : '', thinking: thinkOpts[0], remember: true, models: [], served: '', label: '', verified: false });
    backendSel.value = state.llm.backend; thinkSel.value = state.llm.thinking; remember.checked = true;
    if (keyInput.type !== 'password') $('#llm-key-toggle').click();
    $$('input[name=llm_mode]', panel).forEach((r) => { r.checked = r.value === 'site'; });
    renderLlmFields();
    llmShowError('');
    llmChanged();
    clearLlmPrefs();                                   // llmChanged 會存一份預設，清掉讓下次載入乾淨
    notice('已清除自帶金鑰設定，改用站台的 AI。', 'ok');
  });
  renderLlmFields();
  llmChanged({ resetSession: false });
}

async function loadLlmBackends() {
  try {
    const meta = await request(API.llmBackends);
    if (meta && Array.isArray(meta.backends) && meta.backends.length) {
      state.llm.backends = meta.backends.filter((b) => b && b.name);
      state.llm.thinkingOpts = Array.isArray(meta.thinking) ? meta.thinking.filter((t) => typeof t === 'string') : [];
    }
  } catch { /* 舊後端沒有 /api/llm/backends：面板不顯示，請求也不帶 llm */ }
  if (!state.llm.backends.length) { const p = $('#llm-panel'); if (p) p.hidden = true; state.llm.mode = 'site'; return; }
  setupLlmPanel();
}

/** 紫微缺時辰：列十二時辰候選，點選後回填時間並重排 */
function renderCandidates(cands) {
  return el('div', { class: 'card' },
    el('h3', { text: '紫微需要出生時辰' }),
    el('p', { class: 'hint', text: '不硬猜。下面是十二個時辰各自的命宮主星，請用你的個性對照；點一個就把時間填回去重新排盤。' }),
    el('div', { class: 'candidates' }, cands.map((c) => el('button', { type: 'button', class: 'candidate', onclick: () => pickCandidate(c) },
      el('div', {}, el('span', { class: 'hb', text: `${c.hour_branch}時` }), el('span', { class: 'clk', text: c.clock })),
      el('div', { class: 'stars', text: (c.life_major || []).join('、') }),
      el('div', { class: 'fc', text: `命宮${c.life_branch || ''}${c.five_class ? '・' + c.five_class : ''}` }),
    ))),
  );
}

function pickCandidate(c) {
  const start = (c.clock || '').split(/[–-]/)[0].trim();   // "23:00–01:00" → 23:00
  const hh = start.slice(0, 2);
  const form = $('#birth-form');
  form.elements.birth_time.value = `${hh}:30`;
  $('#birth-panel').open = true;
  form.requestSubmit();
}

// ------------------------------------------------------------------ 排盤：流程
/** 客人版：白話解讀下面接著放專業排盤（八字＋有時辰的紫微＋有姓名的姓名學），可收合 */
function proChartsBlock() {
  const parts = [];
  const safe = (f) => { try { return f(); } catch (e) { return null; } };
  if (state.charts.bazi) parts.push(safe(() => renderBazi(state.charts.bazi, { order: state.pillarOrder })));
  if (state.charts.ziwei) parts.push(safe(() => renderZiwei(state.charts.ziwei)));
  if (state.charts.xingming) parts.push(safe(() => renderXingming(state.charts.xingming)));
  const list = parts.filter(Boolean);
  if (!list.length) return el('span');
  return el('details', { class: 'pro-charts', open: true },
    el('summary', {}, el('span', { text: '專業排盤（命理細節）' }), el('small', { class: 'hint', text: '　點這裡收合／展開' })),
    list);
}

/** 客人版：命盤上方的大按鈕。命盤術語多，很多人看完以為「沒結果」，所以直接引導去看白話解讀 */
function readingCta() {
  return el('div', { class: 'card reading-cta no-print' },
    el('p', { class: 'text', text: '命盤排好了！下面是專業排盤資料，看不懂沒關係，請月老用白話告訴你：個性、感情會怎麼發展、容易卡在哪裡。' }),
    el('button', { class: 'btn primary', type: 'button', text: '👉 看月老白話解讀', onclick: () => { switchTab('reading'); autoReading(); } }));
}

function renderChartArea() {
  const area = clear($('#chart-area'));
  const sys = state.chartSystem;
  const chart = state.charts[sys];
  if (!ADMIN && chart) area.append(readingCta());
  if (sys === 'meihua') {                       // 梅花易數：有時辰才有盤；沒有就說明原因
    area.append(chart ? renderMeihua(chart) : el('p', { class: 'empty', text: state.charts.bazi
      ? `梅花易數排不出來：${state.meihuaError || '需要出生時辰'}。在出生資料填「出生時間」，再按「排盤」。` : '填好出生資料後按「排盤」。' }));
    $('#export-png').disabled = !chart;
    $('#print-chart').disabled = !chart;
    return;
  }
  if (sys === 'astrology') {   // 西洋占星（12-6）：只有日期也排得出行星；上升與宮位要時辰＋出生地
    area.append(chart ? renderAstrology(chart) : el('p', { class: 'empty', text: state.charts.bazi ? '尚無此系統的命盤。' : '填好出生資料後按「排盤」。' }));
    $('#export-png').disabled = !chart; $('#print-chart').disabled = !chart;
    return;
  }
  if (sys === 'liuren') {                         // 大六壬（12-7）：有時辰才有課
    area.append(chart ? renderLiuren(chart) : el('p', { class: 'empty', text: state.charts.bazi ? (state.liurenError ? `大六壬起不了課：${state.liurenError}` : '尚無此系統的命盤。') : '填好出生資料後按「排盤」。' }));
    $('#export-png').disabled = !chart;
    $('#print-chart').disabled = !chart;
    return;
  }
  if (chart) area.append(sys === 'bazi' ? renderBazi(chart, { order: state.pillarOrder, onOrder: setPillarOrder }) : { ziwei: renderZiwei, xingming: renderXingming, xiaoliuren: renderXiaoliuren }[sys](chart));
  else if (sys === 'ziwei' && state.candidates) area.append(renderCandidates(state.candidates));
  else if (sys === 'xingming' && state.charts.bazi) area.append(el('p', { class: 'empty', text: state.xingmingError ? `姓名學排不出來：${state.xingmingError}` : '在出生資料填「姓名」，再按「排盤」就會排姓名學。' }));
  else area.append(el('p', { class: 'empty', text: state.charts.bazi ? '尚無此系統的命盤。' : '填好出生資料後按「排盤」。' }));
  const has = Boolean(chart);
  $('#export-png').disabled = !has;
  $('#print-chart').disabled = !has;
}

async function castAll(birth) {
  const btn = $('#cast-btn');
  setBusy(btn, true, '排盤中…');
  notice('');
  try {
    const data = await request(API.castAll, { method: 'POST', body: { birth, ...schoolPayload() } });
    state.charts.bazi = data.bazi || null;
    state.charts.ziwei = data.ziwei || null;
    state.charts.xingming = data.xingming || null;
    state.xingmingError = data.xingming_error || null;
    state.charts.meihua = data.meihua || null;    // 梅花易數：沒時辰時是 null，原因在 meihua_error
    state.meihuaError = data.meihua_error || null;
    state.charts.astrology = data.astrology || null;   // 西洋占星（12-6）
    learnSchool(state.charts.astrology);
    state.charts.liuren = data.liuren || null;    // 大六壬（12-7）
    state.liurenError = data.liuren_error || null;
    learnSchool(state.charts.liuren);
    state.candidates = data.ziwei ? null : (data.ziwei_candidates || null);
    state.chat.sessionId = null;                  // 換了出生資料，對話要重新開 session
    $('#birth-brief').textContent = describeBirth(birth);
    learnSchool(state.charts.bazi); learnSchool(state.charts.ziwei); learnSchool(state.charts.xingming);   // 回填這個流派的真實開關值
    learnSchool(state.charts.meihua);
    state.charts.xiaoliuren = data.xiaoliuren || null;   // 小六壬（12-2 加映）
    learnSchool(state.charts.xiaoliuren);
    const stale = $('#school-stale'); if (stale) stale.hidden = true;
    if (!data.ziwei && state.candidates) {
      state.chartSystem = 'ziwei';
      $$('#chart-system-seg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.system === 'ziwei'));
      notice('已排好八字；紫微需要出生時辰，請在下方對照十二時辰的命宮主星。');
    } else {
      $('#birth-panel').open = false;
    }
    renderChartArea();
    // 客人版：排好盤直接跳到月老白話解讀，不用再自己按（命盤細節還在「排盤」分頁）
    // 沒填出生時間也一樣：八字不需要時辰；紫微的十二時辰對照留在「排盤」分頁，想看的人再去選
    if (!ADMIN) { switchTab('reading'); autoReading(); }
    else switchTab('cast');
  } catch (e) {
    notice(explainError(e), 'error');
  } finally {
    setBusy(btn, false);
  }
}

/** 匯出 PNG：第一次點才載 html2canvas */
async function exportPng() {
  const btn = $('#export-png');
  setBusy(btn, true, '擷取中…');
  try {
    if (!window.html2canvas) {
      await new Promise((resolve, reject) => { const s = el('script', { src: HTML2CANVAS_URL, onload: resolve, onerror: () => reject(new Error('載入 html2canvas 失敗')) }); document.head.append(s); });
    }
    const target = $('#chart-area .card');
    const bg = getComputedStyle(document.body).backgroundColor;
    const canvas = await window.html2canvas(target, { backgroundColor: bg, scale: 2, useCORS: true });
    const a = el('a', { href: canvas.toDataURL('image/png'), download: `${state.chartSystem}-${(state.charts[state.chartSystem].birth || {}).birth_date || 'chart'}.png` });
    document.body.append(a); a.click(); a.remove();
  } catch (e) {
    notice('匯出失敗：' + e.message, 'error');
  } finally {
    setBusy(btn, false);
  }
}

// ------------------------------------------------------------------ 依據標籤（事實 / 知識卡）：解讀、合盤、對話共用

function factDetail(fact, who) {
  return el('div', { class: 'evidence-detail' },
    who && el('span', { class: 'meta', text: who + '・' }),
    el('b', { text: fact.label }), '：', fact.value,
    fact.note && el('div', { class: 'note', text: fact.note }),
    fact.how && el('div', { class: 'how' }, el('span', { class: 'how-label', text: '⚙ 怎麼算的' }), '：', fact.how),   // 6-1：查得到做到底
    hasItems(fact.alternatives) && el('div', { class: 'alts' },                                                        // 換一派會得到什麼
      el('div', { class: 'alts-head' }, el('span', { class: 'school-tag', text: '流派' }), '流派歧見'),
      el('ul', {}, fact.alternatives.map((a) => el('li', {}, el('span', { class: 'alt-label', text: a.label || a.option || a.switch || '' }), '：', el('span', { class: 'alt-value', text: String(a.value ?? '') }))))),
    el('div', { class: 'meta', text: fact.id }));
}

function cardDetail(card) {
  if (card.error) return el('div', { class: 'evidence-detail card-detail' }, el('b', { text: card.id }), '：', card.error);
  const skip = new Set(['id', 'name', 'type', 'system', 'keywords', 'source', 'body', 'content', 'text', 'markdown']);
  const body = card.body ?? card.content ?? card.text ?? card.markdown ?? '';
  return el('div', { class: 'evidence-detail card-detail' },
    el('b', { text: card.name || card.id }), card.type && el('span', { class: 'meta', text: `　${card.type}${card.system ? '・' + card.system : ''}` }),
    el('div', { class: 'md', html: md(body) }),
    Object.entries(card).filter(([k, v]) => !skip.has(k) && typeof v === 'string').map(([k, v]) => el('div', { class: 'md', html: `<h3>${esc(k)}</h3>${md(v)}` })),
    card.source && el('div', { class: 'meta', text: '出處：' + card.source }),
    el('div', { class: 'meta', text: card.id }));
}

/**
 * 依據列：evidence 為 [{key, label, who?, resolve: () => fact|null}]，cards 為 id 陣列。
 * 點標籤在下方展開／收起詳細內容。
 */
function evidenceBar(evidence, cards) {
  if (!ADMIN) {   // 客人版：內文是白話，最後附一行看得懂的盤面依據（不顯示代碼）
    const names = [...new Set((evidence || []).map((ev) => {
      const f = ev.resolve && ev.resolve();
      if (!f || !f.label) return null;
      const v = String(f.value || '').trim();
      return v && v.length <= 12 ? `${f.label} ${v}` : f.label;
    }).filter(Boolean))];
    return names.length ? el('p', { class: 'basis-line', text: '盤面依據：' + names.join('、') }) : null;
  }
  if ((!evidence || !evidence.length) && (!cards || !cards.length)) return null;
  const details = el('div', { class: 'evidence-details' });
  const bar = el('div', { class: 'evidence-bar' }, '依據：');
  const toggle = async (tag, key, build) => {
    const existing = details.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (existing) { existing.remove(); tag.classList.remove('open'); return; }
    const node = await build();
    if (!node) return;
    node.dataset.key = key;
    details.append(node);
    tag.classList.add('open');
  };
  for (const ev of evidence || []) {
    const fact = ev.resolve();
    const tag = el('button', { type: 'button', class: `tag fact${fact ? '' : ' missing'}`, title: fact ? `${fact.label}：${fact.value}` : '目前命盤找不到這條事實' },
      ev.who && el('span', { class: 'who', text: ev.who }), ev.label || ev.key);
    if (fact) tag.addEventListener('click', () => toggle(tag, ev.key, () => factDetail(fact, ev.who)));
    bar.append(tag);
  }
  for (const id of cards || []) {
    const tag = el('button', { type: 'button', class: 'tag card', text: id, title: '知識卡' });
    tag.addEventListener('click', () => toggle(tag, 'card:' + id, async () => cardDetail(await fetchCard(id))));
    bar.append(tag);
  }
  bar.append(details);
  return bar;
}


// ------------------------------------------------------------------ 解讀

function renderReading(reading, target, title) {
  const charts = [state.charts[reading.system], state.charts.bazi, state.charts.ziwei, state.charts.xingming];
  const area = target || clear($('#reading-area'));
  if (title) append(area, el('h2', { class: 'reading-part-title', text: title }));
  const cost = costLine(reading);
  // 流派：解讀本身帶 school 最準；沒有就用這張盤排盤時回傳的，再沒有就用送出時選的
  const school = reading.school || (reading.chart && reading.chart.school) || (state.charts[reading.system] || {}).school || reading._sentSchool;
  append(area,
    el('p', { class: 'subject reading-head' },
      el('span', { text: `${reading.persona ? reading.persona + '・' : ''}${reading.subject || ''}` }),
      schoolTitle(school),
      cost && el('span', { class: 'cost', text: cost, title: reading.usage && reading.usage.cache_read_tokens ? `快取讀取 ${fmtTok(reading.usage.cache_read_tokens)} tok` : null })),
    ADMIN && renderChecks(reading.checks),
    (reading.sections || []).map((s) => el('div', { class: `card section dir-${s.direction || '平'}` },
      el('h3', {}, s.title || s.key, el('span', { class: `dir dir-tag-${s.direction || '平'}`, text: s.direction || '—' })),
      el('p', { class: 'text', text: s.text }),
      evidenceBar((s.evidence || []).map((id) => ({ key: id, label: factLabel(id, charts), resolve: () => findFact(id, charts) })), s.cards))),
    reading.disclaimer && el('p', { class: 'disclaimer', text: reading.disclaimer }),
  );
  $('#print-reading').disabled = false;
}

/** 排好盤後點「解讀」分頁或切換八字／紫微／姓名，就直接請月老解讀；同一份資料同一系統只自動跑一次 */
function autoReading() {
  if (!state.charts.bazi && !state.charts.ziwei && !state.charts.xingming) return;
  const btn = $('#reading-btn');
  if (!btn || btn.disabled) return;
  let birth;
  try { birth = readBirth($('#birth-form')); } catch (e) { return; }
  const key = state.readingSystem + '|' + JSON.stringify(birth);
  state.autoRead = state.autoRead || new Set();
  if (state.autoRead.has(key)) return;
  state.autoRead.add(key);
  requestReading('');
}

async function requestReading(focus) {
  const btn = $('#reading-btn');
  const area = $('#reading-area');
  let birth;
  try { birth = readBirth($('#birth-form')); } catch (e) { notice(e.message, 'error'); return; }
  if (!llmGuard()) return;
  const body = { system: state.readingSystem, birth, ...schoolPayload(), ...llmPayload() };
  if (focus) body.focus = focus;
  const sentSchool = schoolCurrentInfo();
  setBusy(btn, true, '月老思考中…');
  notice('');
  const box = el('div', { class: 'stream-box' });
  // 第一個字出來前先顯示等待提示與秒數，免得客人看到空白以為當掉
  const waitTips = ['月老正在翻你的命書…', '正在對照八字與流年…', '正在把命理術語翻成白話…', '快好了，月老在寫給你的建議…'];
  const waitLine = el('p', { class: 'hint wait-line', text: waitTips[0] + '（通常 20～40 秒）' });
  let sec = 0;
  const timer = setInterval(() => { sec += 1; waitLine.textContent = `${waitTips[Math.min(Math.floor(sec / 10), waitTips.length - 1)]}（已等 ${sec} 秒，通常 20～40 秒）`; }, 1000);
  const stopWait = () => { clearInterval(timer); waitLine.remove(); };
  clear(area).append(el('div', { class: 'card' }, el('h3', { text: '月老正在看你的命盤…' }), waitLine, box));
  const onDelta = (t) => { stopWait(); box.append(t); };
  try {
    let reading;
    try {
      reading = await streamReading(body, onDelta);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400) throw e;      // 後端明確拒絕，不重試
      box.append('\n（月老正在整理解讀，請稍候…）');
      reading = await request(API.reading, { method: 'POST', body });
    }
    stopWait();
    if (reading && typeof reading === 'object' && !reading.school) reading._sentSchool = sentSchool;
    state.reading = reading;
    // 客人版：一顆按鈕看完整份。有出生時間就接著加紫微；有填姓名（且姓名學排得出來）再加姓名學
    const extra = !ADMIN && body.system === 'bazi' ? [
      birth.birth_time && ['ziwei', '紫微斗數的看法', '月老正在看紫微命盤…', '紫微'],
      birth.full_name && state.charts.xingming && ['xingming', '姓名學的看法', '月老正在看你的名字…', '姓名學'],
    ].filter(Boolean) : [];
    renderReading(reading, null, extra.length ? '八字的看法' : null);
    for (const [sys, title, wait, label] of extra) await appendReadingPart(sys, title, wait, label, birth, focus, area);
    if (!ADMIN) { area.append(portraitPromo()); area.append(proChartsBlock()); area.append(moreDetailCard()); }
    appendEventPicks(area);
  } catch (e) {
    stopWait();
    clear(area).append(el('p', { class: 'empty', text: explainError(e) }));
    if (e instanceof ApiError && e.code === 'needs_birth_time') {
      state.candidates = e.data.candidates || state.candidates;
      if (state.candidates) { area.append(renderCandidates(state.candidates)); }
    } else {
      notice(explainError(e), 'error');
    }
  } finally {
    setBusy(btn, false);
  }
}

/** 客人版：八字解讀之後接著放紫微／姓名學的看法；失敗只提示，不影響已顯示的解讀 */
async function appendReadingPart(system, title, wait, label, birth, focus, area) {
  const part = el('div', { class: 'reading-part' }, el('h2', { class: 'reading-part-title', text: title }), el('p', { class: 'hint', text: wait }));
  area.append(part);
  const body = { system, birth, ...schoolPayload(), ...llmPayload() };
  if (focus) body.focus = focus;
  try {
    const z = await request(API.reading, { method: 'POST', body });
    clear(part);
    renderReading(z, part, title);
  } catch (e) {
    clear(part).append(el('h2', { class: 'reading-part-title', text: title }), el('p', { class: 'hint', text: label + '的部分這次沒有完成：' + explainError(e) }));
  }
}

// ------------------------------------------------------------------ 一致性（6-5）：同一張盤問三次
const scoreClass = (s) => { const v = Number(s); return !Number.isFinite(v) ? '' : v >= 0.8 ? 'gold' : v >= 0.6 ? 'grey' : 'bad'; };
const fmtPct = (s) => Number.isFinite(Number(s)) ? Number(s).toFixed(2) : '—';

function renderConsistency(rep) {
  const area = clear($('#consistency-area'));
  const sections = Array.isArray(rep.sections) ? rep.sections : [];
  const runs = Number(rep.runs) || Math.max(1, ...sections.map((s) => (s.directions || []).length));
  const texts = Array.isArray(rep.texts) ? rep.texts : [];
  const ok = rep.ok === true;
  const card = el('div', { class: 'card consistency' },
    el('h3', {}, '同一張盤問三次', el('span', { class: `verdict ${ok ? 'ok' : 'bad'}`, text: ok ? '一致' : '不一致' }), schoolTitle(rep.school || (state.charts[rep.system || state.readingSystem] || {}).school)),
    el('div', { class: 'cons-summary' },
      el('span', {}, el('b', { text: '最低分' }), el('span', { class: `score-val ${scoreClass(rep.worst_score)}`, text: fmtPct(rep.worst_score) })),
      el('span', {}, el('b', { text: '次數' }), `${runs}`),
      rep.backend && el('span', {}, el('b', { text: '後端' }), rep.backend === 'mock' ? '離線示範' : rep.backend),
      el('span', {}, el('b', { text: '費用' }), fmtUsd(rep.cost_usd))),
    el('div', { class: 'tscroll' }, el('table', { class: 'dtable cons-table' },
      el('thead', {}, el('tr', {}, el('th', { text: '段落' }), el('th', { text: '三次方向' }), el('th', { text: '依據相似' }), el('th', { text: '用詞相似' }), el('th', { text: '分數' }))),
      el('tbody', {}, sections.map((s) => el('tr', { class: s.direction_consistent === false ? 'inconsistent' : '' },
        el('td', { class: 'name', text: s.title || s.key || '' }),
        el('td', { class: 'dirs' }, (s.directions || []).map((d) => el('span', { class: `dir dir-tag-${d || '平'}`, text: d || '—' })),
          s.direction_consistent === false && el('span', { class: 'drift', text: '方向飄了' })),
        el('td', { class: 'num', text: fmtPct(s.evidence_similarity) }),
        el('td', { class: 'num', text: fmtPct(s.mention_similarity) }),
        el('td', { class: `num score ${scoreClass(s.score)}`, text: fmtPct(s.score) })))))),
    texts.length > 0 && el('details', { class: 'cons-texts' },
      el('summary', { text: `看${texts.length === 3 ? '三' : texts.length}次的原文` }),
      el('div', { class: 'cons-cols', style: `--runs:${texts.length}` }, texts.map((run, i) => el('div', { class: 'cons-col' },
        el('h4', { text: `第 ${i + 1} 次` }),
        (Array.isArray(run) ? run : [run]).map((t, j) => el('div', { class: 'cons-sec' },
          el('b', { text: (sections[j] && sections[j].title) || `段落 ${j + 1}` }),
          el('p', { text: t ?? '' }))))))),
    rep.note && el('p', { class: 'hint note', text: rep.note }));
  area.append(card);
  return card;
}

async function requestConsistency() {
  const btn = $('#consistency-btn');
  const area = $('#consistency-area');
  let birth;
  try { birth = readBirth($('#birth-form')); } catch (e) { notice(e.message, 'error'); $('#birth-panel').open = true; return; }
  if (!llmGuard()) return;
  const body = { system: state.readingSystem, birth, runs: 3, ...schoolPayload(), ...llmPayload() };
  setBusy(btn, true, '解讀中…（會呼叫三次模型）');
  notice('');
  clear(area).append(el('div', { class: 'card consistency pending' }, el('h3', { text: '同一張盤問三次' }), el('div', { class: 'stream-box', text: '正在把同一張盤拿去問三次，比對方向與依據是否一致…' })));
  try {
    const rep = await request(API.consistency, { method: 'POST', body });
    state.consistency = rep;
    renderConsistency(rep);
  } catch (e) {
    clear(area);
    if (e instanceof ApiError && e.code === 'needs_birth_time') {
      state.candidates = e.data.candidates || state.candidates;
      area.append(el('p', { class: 'empty', text: explainError(e) }));
      if (state.candidates) area.append(renderCandidates(state.candidates));
    } else {
      notice(explainError(e), 'error');
    }
  } finally {
    setBusy(btn, false);
  }
}

// ------------------------------------------------------------------ 合盤
function renderMiniChart(chart, label) {
  if (!chart) return el('div', { class: 'card' }, el('p', { class: 'empty', text: `${label}：無資料` }));
  const p = chart.payload || {};
  const dm = chart.facts.find((f) => f.id === 'bazi.day_master');
  return el('div', { class: 'card' },
    el('h3', {}, `${label}・${(chart.birth && chart.birth.name) || '命主'}`, schoolTitle(chart.school)),
    el('p', { class: 'subject', text: chart.subject }),
    renderPillars(p, { mini: true, chart, order: state.pillarOrder }),
    el('div', { class: 'kv' },
      el('div', {}, el('b', { text: '日主' }), el('span', { text: dm ? dm.value : (p.day_master || '—') })),
      el('div', {}, el('b', { text: '旺衰' }), el('span', { text: (p.strength || {}).label || '—' })),
      el('div', {}, el('b', { text: '喜用' }), el('span', { text: ((p.strength || {}).favourable || []).join('、') || '—' }))),
    warningsBlock(chart.warnings));
}

function renderSynastry(syn, target) {
  const area = clear(target || $('#synastry-area'));
  const who = { a: (syn.a && syn.a.birth && syn.a.birth.name) || '甲方', b: (syn.b && syn.b.birth && syn.b.birth.name) || '乙方' };
  const score = syn.score || {};
  append(area,
    syn.reading && el('div', { class: 'card synastry-reading' }, el('h3', { text: '月老怎麼看你們（白話版）' }), el('p', { class: 'text serif', style: 'white-space: pre-wrap', text: syn.reading })),
    el('h3', { class: 'reading-part-title', text: '合盤依據（命理細節）' }),
    el('div', { class: 'pair' }, renderMiniChart(syn.a, '甲'), renderMiniChart(syn.b, '乙')),
    el('div', { class: 'card' },
      el('div', { class: 'score' },
        el('span', { class: 'net', text: score.net ?? '—' }),
        el('span', { class: 'h', text: `合 ${score.harmony ?? '—'}` }),
        el('span', { class: 't', text: `沖 ${score.tension ?? '—'}` }),
        el('span', { class: 'hint', text: '淨分 = 相合 − 相沖' })),
      syn.summary && el('p', { class: 'text serif', text: syn.summary })),
    (syn.items || []).map((it) => renderSynastryItem(it, syn, who, (w) => [syn[w]])),
    renderZiweiSynastry(syn, who),
  );
  if (!target) appendEventPicks(area);
}

/** 合盤結果下方：近期單身聯誼活動（讀 events.json，北中南各挑最近一場；讀不到或沒有場次就不顯示） */
let eventsCache = null;
async function appendEventPicks(area) {
  try {
    eventsCache = eventsCache || fetch('events.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : []));
    const now = Date.now();
    const list = (await eventsCache).filter((x) => Date.parse(x.ed) > now).sort((a, b) => a.sd.localeCompare(b.sd));
    const picks = [];
    for (const x of list) if (!picks.some((p) => p.region === x.region)) picks.push(x);
    for (const x of list) if (picks.length < 3 && !picks.includes(x)) picks.push(x);
    picks.sort((a, b) => a.sd.localeCompare(b.sd));
    if (!picks.length || !area.isConnected || $('.event-picks', area)) return;
    append(area, el('div', { class: 'card event-picks' },
      el('h3', { text: '想多認識一些人？近期單身聯誼活動' }),
      el('p', { class: 'hint', text: '相親銀行的小組單身活動，在活動通報名；票價與規則以活動通頁面為準。' }),
      el('div', { class: 'event-picks-list' }, picks.slice(0, 3).map((x) => el('a', { class: 'event-pick', href: `/event-${x.id}.html` },
        el('span', { class: 'event-pick-when', text: `${x.region}・${x.when}` }),
        el('b', { text: `${x.area}・${x.name}` }),
        el('span', { class: 'event-pick-sub', text: x.sub }),
        x.offer && el('span', { class: 'event-pick-offer', text: x.offer })))),
      el('p', {}, el('a', { href: '/events.html', text: '看全部場次（北部、中部、南部）›' }))));
  } catch (e) { /* 活動推薦只是加分項，失敗就不顯示 */ }
}

// ------------------------------------------------------------------ 加值報告（付費）
/* 付款走 PAYUNi（昱哲學力有限公司）。付完 PAYUNi 帶回 /api/pay/return，那頁把「購買憑證」存進 localStorage，
 * 之後每個請求都在 X-Entitlement 標頭帶上（見 request()）。憑證由伺服器簽章，前端只讀到期日來顯示。 */
const ENT_KEY = 'matchbank.ent';
const PRODUCT_INFO = {
  deep_synastry: { icon: '💞', need: '需要填「上方第一個人」＋「合盤」分頁裡的第二個人' },
  love_year: { icon: '🗓️', need: '用上方的出生資料；有出生時間會多一份紫微' },
  unlimited_chat: { icon: '💬', need: '開通後到「問月老」分頁直接問，不再受每天次數限制' },
  portrait: { icon: '🎨', need: '用上方的出生資料；有出生時間會多看紫微夫妻宮。不用上傳照片' },
  bundle: { icon: '🎁', need: '一次開通四樣：報告在上方各自按「產生報告」，追問到「問月老」分頁，畫像按「畫出我的另一半」' },
};
function entTokens() { try { const a = JSON.parse(localStorage.getItem(ENT_KEY) || '[]'); return Array.isArray(a) ? a.filter((t) => typeof t === 'string') : []; } catch (e) { return []; } }
function entSave(token) { try { const a = entTokens().filter((t) => t !== token); a.push(token); localStorage.setItem(ENT_KEY, JSON.stringify(a.slice(-10))); } catch (e) {} }
function entBody(t) { try { const b = t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(atob(b + '='.repeat((4 - b.length % 4) % 4))); } catch (e) { return null; } }
/** 前端只用來顯示「已開通、到期日」；真正的檢查在伺服器 */
function entValid(product) {
  let best = null;
  for (const t of entTokens()) { const b = entBody(t); if (b && b.p === product && b.exp * 1000 > Date.now() && (!best || b.exp > best.exp)) best = b; }
  return best;
}
const fmtDate = (sec) => { const d = new Date(sec * 1000); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };

const premium = { products: [], ready: false, sandbox: false, promo: false, promo_end: 0 };

async function loadPremium() {
  try { const r = await request('/api/pay/products'); Object.assign(premium, r); } catch (e) { premium.products = []; }
  renderPremium();
}

function renderPremium() {
  const list = clear($('#premium-products'));
  if (!list) return;
  if (!premium.products.length) { append(list, el('p', { class: 'empty', text: '加值報告暫時無法載入，請稍後再試。' })); return; }
  if (premium.sandbox) append(list, el('p', { class: 'notice error', text: '⚠️ 測試模式：目前連的是 PAYUNi 測試環境，不會真的扣款。' }));
  if (premium.promo && premium.promo_end) append(list, el('p', { class: 'promo-banner', text: `🎉 月老合盤年終下殺：全部每項 NT$99，四合一只要 NT$299，優惠到 ${fmtDate(premium.promo_end - 1)}` }));
  if (entValid('portrait') && !$('#premium-report').childElementCount) { const b = savedPortraitBlock(); if (b) $('#premium-report').append(b); }
  const order = (p) => (p.id === 'portrait' ? 0 : 1);
  for (const p of [...premium.products].sort((a, b) => order(a) - order(b))) {
    const owned = p.includes ? (p.includes.every((i) => entValid(i)) ? entValid(p.includes[0]) : null) : entValid(p.id);
    const info = PRODUCT_INFO[p.id] || {};
    const actions = owned
      ? [el('span', { class: 'owned', text: `✅ 已開通，可用到 ${fmtDate(owned.exp)}` }),
        p.id === 'bundle'
          ? el('span', { class: 'hint', text: '四樣都已開通，請在上方各自使用' })
          : p.id === 'unlimited_chat'
          ? el('button', { class: 'btn primary', type: 'button', text: '去問月老', onclick: () => switchTab('chat') })
          : p.id === 'portrait'
          ? [portraitWantSelect(), el('button', { class: 'btn primary', type: 'button', text: '畫出我的另一半', onclick: (ev) => runPremium('portrait', ev.currentTarget) }), el('span', { class: 'hint', text: '每次購買可畫一次＋重畫一次' })]
          : el('button', { class: 'btn primary', type: 'button', text: '產生報告', onclick: (ev) => runPremium(p.id, ev.currentTarget) })]
      : [el('button', { class: 'btn primary', type: 'button', text: `購買 NT$${p.amount}`, disabled: !premium.ready, title: premium.ready ? null : '線上付款設定中', onclick: (ev) => buyPremium(p.id, ev.currentTarget) })];
    append(list, el('div', { class: `card product${owned ? ' is-owned' : ''}${p.id === 'portrait' ? ' product-portrait' : ''}`, 'data-product': p.id },
      el('h3', {}, `${info.icon || ''} ${p.name}`, el('span', { class: 'price' }, p.compare_at && el('s', { class: 'was', text: `NT$${p.compare_at}` }), `NT$${p.amount}`)),
      el('p', { class: 'text', text: p.desc }),
      info.need && el('p', { class: 'hint', text: info.need }),
      el('div', { class: 'product-actions' }, actions)));
  }
}

async function buyPremium(product, btn, agreed) {
  if (!agreed) {
    // 一按購買就跳出同意視窗，按「同意並前往付款」直接導到 PAYUNi 付款頁
    const p = (premium.products || []).find((x) => x.id === product) || {};
    const close = () => { const dlg = $('#card-dialog'); if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); };
    openDialog(
      el('h3', { text: '付款前請確認' }),
      p.name && el('p', { class: 'agree-item' }, el('b', { text: p.name }), `　NT$${p.amount}`),
      el('ul', { class: 'agree-sum' },
        el('li', { text: '收款單位：昱哲學力有限公司，付款頁會顯示統一金流「練愛線上活動中心」。' }),
        el('li', { text: '線上數位內容，付款後立即開通，不適用 7 天鑑賞期。' }),
        el('li', { text: '30 天內可重複使用；付了款卻無法產生報告，會處理或全額退款。' })),
      el('p', { class: 'hint', text: '按下「同意並前往付款」，即表示你已閱讀並同意購買說明。' }),
      el('div', { class: 'agree-actions' },
        el('button', { class: 'btn primary', type: 'button', text: '同意並前往付款', onclick: () => { close(); buyPremium(product, btn, true); } })));
    return;
  }
  setBusy(btn, true, '前往付款…');
  try {
    const r = await request('/api/pay/create', { method: 'POST', body: { product, agree: true } });
    try { localStorage.setItem('matchbank.pendingTrade', r.trade_no); } catch (e) {}
    const f = el('form', { method: 'POST', action: r.action, style: 'display:none' });
    for (const [k, v] of Object.entries(r.fields)) f.appendChild(el('input', { type: 'hidden', name: k, value: v }));
    document.body.appendChild(f);
    f.submit();
  } catch (e) {
    notice(explainError(e), 'error');
    setBusy(btn, false);
  }
}

async function restorePremium(ev) {
  ev.preventDefault();
  const input = $('#restore-input');
  const tn = (input.value || '').trim().toUpperCase();
  if (!/^YL[A-Z]{2}[0-9A-Z]{6,16}$/.test(tn)) { notice('訂單編號是 YL 開頭的英數字，付款成功頁和 PAYUNi 寄的信裡都有。', 'error'); return; }
  const btn = $('#restore-btn');
  setBusy(btn, true, '查詢中…');
  try {
    const r = await request('/api/pay/restore', { method: 'POST', body: { trade_no: tn } });
    (Array.isArray(r.tokens) && r.tokens.length ? r.tokens : [r.token]).forEach(entSave);
    input.value = '';
    notice('已恢復購買。', 'ok');
    renderPremium();
  } catch (e) { notice(explainError(e), 'error'); } finally { setBusy(btn, false); }
}

function renderPremiumReading(reading, title) {
  if (!reading) return null;
  if (reading.skipped) return el('div', { class: 'card' }, el('h3', { text: title }), el('p', { class: 'hint', text: reading.skipped }));
  return el('div', { class: 'premium-reading' },
    el('h2', { class: 'premium-sub', text: title }),
    ADMIN && renderChecks(reading.checks),
    (reading.sections || []).map((s) => el('div', { class: `card section dir-${s.direction || '平'}` },
      el('h3', {}, s.title || s.key, el('span', { class: `dir dir-tag-${s.direction || '平'}`, text: s.direction || '—' })),
      el('p', { class: 'text', text: s.text }))),
    reading.disclaimer && el('p', { class: 'disclaimer', text: reading.disclaimer }));
}

async function runPremium(product, btn) {
  const area = clear($('#premium-report'));
  let body;
  try {
    if (product === 'deep_synastry') body = { a: synA(), b: synB() };
    else body = { birth: readBirth($('#birth-form')) };
    if (product === 'portrait') { const w = $('#portrait-want'); if (w && w.value) body.want = w.value; }
  } catch (e) {
    notice(product === 'deep_synastry' ? '請先填好兩個人的出生日期（第一個人在上方、第二個人在「合盤」分頁）。' : '請先在上方填好出生資料。', 'error');
    $('#birth-panel').open = true; return;
  }
  setBusy(btn, true, '月老寫報告中（約 1 分鐘）…');
  append(area, el('p', { class: 'empty', text: '月老正在細看你的盤，請稍候約一分鐘，不要關掉這頁…' }));
  try {
    const r = await request(`/api/premium/${product}`, { method: 'POST', body });
    clear(area);
    const nameA = body.a ? displayName(body.a, '你') : displayName(body.birth, '你');
    if (product === 'portrait') {
      append(area, renderPortrait(r, nameA));
      area.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (product === 'love_year') {
      append(area, el('h2', { class: 'premium-title', text: `${nameA}的 ${r.year} 感情流年報告` }),
        renderPremiumReading(r.bazi, '八字看 2027'), renderPremiumReading(r.ziwei, '紫微看 2027'));
    } else {
      const nameB = body.b.name || '乙方';
      const synBox = el('div', {});
      append(area, el('h2', { class: 'premium-title', text: `${nameA} × ${nameB}　深度合盤報告` }), synBox,
        renderPremiumReading(r.a, `${nameA}的感情個性`), renderPremiumReading(r.b, `${nameB}的感情個性`));
      renderSynastry(r.synastry, synBox);
    }
    append(area, el('div', { class: 'product-actions no-print' },
      el('button', { class: 'btn', type: 'button', text: '列印／存 PDF', onclick: () => window.print() })));
    area.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    clear(area);
    notice(explainError(e), 'error');
  } finally { setBusy(btn, false); }
}

/** 顯眼入口：帶到「加值報告」的畫像卡並閃一下 */
function goToPortrait() {
  switchTab('premium');
  const tryScroll = (n) => {
    const c = document.querySelector('.product[data-product="portrait"]');
    if (c) { c.scrollIntoView({ behavior: 'smooth', block: 'center' }); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 2200); }
    else if (n > 0) setTimeout(() => tryScroll(n - 1), 300);
  };
  tryScroll(10);
}

function portraitPromo() {
  const p = (premium.products || []).find((x) => x.id === 'portrait');
  const price = p ? `NT$${p.amount}` : '';
  return el('div', { class: 'card portrait-promo no-print' },
    el('h3', { text: '🎨 想看看「命定的那個人」長什麼樣子嗎？' }),
    el('p', { class: 'text', text: '月老依你的八字配偶星、紫微夫妻宮，畫出最適合你的另一半，還會告訴你在哪裡比較容易遇到。畫好可以存到手機、分享給朋友。不用上傳照片。' }),
    el('button', { class: 'btn primary', type: 'button', text: `畫出我的命定另一半${price ? `（${price}）` : ''}`, onclick: goToPortrait }));
}

/** 畫像卡：想看的另一半是女生還是男生（預設看上方性別的相反） */
function portraitWantSelect() {
  const g = (new FormData($('#birth-form'))).get('gender');
  return el('label', { class: 'hint portrait-want' }, '想看的另一半：',
    el('select', { id: 'portrait-want' },
      el('option', { value: 'female', text: '女生', selected: g !== 'female' }),
      el('option', { value: 'male', text: '男生', selected: g === 'female' })));
}

function renderPortrait(r, name) {
  const src = r.image ? `data:${r.image.mime};base64,${r.image.data}` : null;
  const who = r.want === 'male' ? '他' : '她';
  // 先把分享卡畫好：手機（尤其 iPhone、LINE 內建瀏覽器）要在按下按鈕的當下就拿得到圖，才能分享／儲存
  // 優先用伺服器畫好的整張卡（含文字）；沒有才用手機自己拼
  const card = r.card ? cardFromServer(r.card) : (src ? buildPortraitCard(r, src, name) : null);
  const preview = el('div', { class: 'portrait-card-preview' });
  const rawImg = src ? el('img', { class: 'portrait-img', src, alt: r.title || '命定另一半畫像' }) : null;
  if (card) card.ready.then((c) => {
    if (!c.url) return;
    if (rawImg) rawImg.remove();   // 卡片做好就只顯示卡片，免得畫像出現兩次
    clear(preview).append(el('p', { class: 'hint', text: '👇 這就是你的畫像卡（手機可長按圖片存到相簿）' }), el('img', { class: 'portrait-card-img', src: c.url, alt: '命定另一半畫像卡' }));
    if (c.blob) savePortraitLocal(c.blob, r); else { try { localStorage.setItem('matchbank.portrait', JSON.stringify({ card: c.url, title: r.title || '', at: Date.now() })); } catch (e) { /* 忽略 */ } }
  });
  return el('div', { class: 'card portrait-card' },
    preview,
    el('h2', { class: 'premium-title', text: `${name}的命定另一半` }),
    rawImg || el('p', { class: 'hint', text: r.image_ready ? '畫像這次沒有畫成功，按下方「重畫一次」再試試。' : '畫像功能準備中，先看月老的文字描述。' }),
    el('h3', { class: 'portrait-title', text: r.title || '' }),
    el('p', { class: 'portrait-traits' }, (r.traits || []).map((t) => el('span', { class: 'tag', text: `#${t}` }))),
    el('p', { class: 'text', style: 'white-space: pre-wrap', text: r.description || '' }),
    r.where && el('p', { class: 'text' }, el('b', { text: `在哪裡比較容易遇到${who}：` }), r.where),
    el('p', { class: 'disclaimer', text: '畫像為 AI 依命盤特質創作的虛構插畫，不是真實人物。命理僅供參考。' }),
    el('div', { class: 'product-actions no-print' },
      r.card_pdf_url && el('a', { class: 'btn primary', href: r.card_pdf_url, target: '_blank', rel: 'noopener', text: '📄 下載畫像卡 PDF' }),
      r.card_jpg_url && el('a', { class: 'btn', href: r.card_jpg_url, target: '_blank', rel: 'noopener', text: '🖼️ 開啟畫像卡圖片（長按存相簿）' }),
      !r.card_pdf_url && card && el('button', { class: 'btn primary', type: 'button', text: '儲存／分享畫像卡', onclick: () => savePortraitCard(card) }),
      r.draws_left > 0
        ? el('button', { class: 'btn', type: 'button', text: `重畫一次（還可以重畫 ${r.draws_left} 次）`, onclick: (ev) => runPremium('portrait', ev.currentTarget) })
        : el('span', { class: 'hint', text: r.image ? '已經重畫過了，記得把喜歡的畫像存下來喔。' : '' })));
}

function cardFromServer(c) {
  const url = `data:${c.mime};base64,${c.data}`;
  const card = { url, blob: null, file: null };
  try {
    const bin = atob(c.data); const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    card.blob = new Blob([arr], { type: c.mime });
    try { card.file = new File([card.blob], 'yuelao-portrait.jpg', { type: c.mime }); } catch (e) { card.file = null; }
  } catch (e) { /* 只剩 url 也能長按存 */ }
  card.ready = Promise.resolve(card);
  return card;
}

/** 畫出直式分享卡（畫像＋稱號＋關鍵字＋網址）。回傳 { ready: Promise, blob, url, file } */
function buildPortraitCard(r, src, name) {
  const card = { blob: null, url: null, file: null };
  card.ready = (async () => {
    try {
      // iPhone Safari 對很大的 data: 圖片常常「載入了卻畫不上畫布」：先轉成 Blob 再解碼，確定解碼完才畫
      const srcBlob = await (await fetch(src)).blob();
      let pic;
      if (window.createImageBitmap) {
        try { pic = await createImageBitmap(srcBlob); } catch (e) { pic = null; }
      }
      if (!pic) {
        pic = new Image();
        const u = URL.createObjectURL(srcBlob);
        await new Promise((ok, bad) => { pic.onload = ok; pic.onerror = bad; pic.src = u; });
        if (pic.decode) { try { await pic.decode(); } catch (e) { /* 已載入就好 */ } }
      }
      const pw = pic.naturalWidth || pic.width, ph = pic.naturalHeight || pic.height;
      const W = 1080, H = 1920, cv = document.createElement('canvas'); cv.width = W; cv.height = H;   // 直式 9:16，適合限動與 LINE
      const g = cv.getContext('2d');
      const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#1b1530'); bg.addColorStop(1, '#3a1f2e');
      g.fillStyle = bg; g.fillRect(0, 0, W, H);
      const iw = 640, ix = (W - 640) / 2, iy = 130;
      const h = Math.min(Math.floor(iw * ph / pw), 853);
      const sh = Math.min(ph, Math.floor(pw * h / iw));   // 來源範圍不能超出圖片，Safari 超出 1px 就整張不畫
      const drawPic = () => {
        g.save(); g.beginPath(); if (g.roundRect) g.roundRect(ix, iy, iw, h, 36); else g.rect(ix, iy, iw, h); g.clip();
        g.drawImage(pic, 0, 0, pw, sh, ix, iy, iw, h); g.restore();
      };
      drawPic();
      // 檢查畫像區真的有畫上去（中間一小塊不是單一底色）；沒有就等一下再畫一次
      const blank = () => { const d = g.getImageData(ix + iw / 2 - 20, iy + h / 2 - 20, 40, 40).data; let mn = 255, mx = 0; for (let i = 0; i < d.length; i += 4) { mn = Math.min(mn, d[i]); mx = Math.max(mx, d[i]); } return mx - mn < 3; };
      if (blank()) { await new Promise((ok) => setTimeout(ok, 400)); drawPic(); }
      g.fillStyle = '#e8c77a'; g.textAlign = 'center';
      g.font = 'bold 52px "Noto Serif TC", serif'; g.fillText(`${name}的命定另一半`, W / 2, 90);
      let y = iy + h + 85;
      g.font = 'bold 56px "Noto Serif TC", serif'; g.fillText(r.title || '', W / 2, y, W - 80);
      y += 62; g.fillStyle = '#f3e9dc'; g.font = '38px "Noto Sans TC", sans-serif';
      g.fillText((r.traits || []).map((t) => `#${t}`).join('　'), W / 2, y, W - 80);
      // 文字敘述：逐字換行（中文沒有空白可斷），放不下的最後一行加「…」
      const wrap = (text, maxW) => {
        const lines = []; let line = '';
        for (const ch of String(text || '').replace(/\s+/g, ' ').trim()) {
          if (g.measureText(line + ch).width > maxW && line) { lines.push(line); line = ch.trim(); } else line += ch;
        }
        if (line) lines.push(line);
        return lines;
      };
      const footerTop = H - 150, lh = 50, tx = 90, tw = W - 180;
      g.textAlign = 'left'; g.fillStyle = '#f3e9dc'; g.font = '34px "Noto Sans TC", sans-serif';
      const who = r.want === 'male' ? '他' : '她';
      const whereLines = r.where ? (() => { g.font = '32px "Noto Sans TC", sans-serif'; const l = wrap(`📍 在哪裡容易遇到${who}：${r.where}`, tw); g.font = '34px "Noto Sans TC", sans-serif'; return l; })() : [];
      y += 70;
      const room = Math.floor((footerTop - y - whereLines.length * 46 - (whereLines.length ? 24 : 0)) / lh);
      let desc = wrap(r.description, tw);
      if (desc.length > room) { desc = desc.slice(0, Math.max(room, 1)); const last = desc.length - 1; desc[last] = desc[last].slice(0, -1) + '…'; }
      for (const l of desc) { g.fillText(l, tx, y); y += lh; }
      if (whereLines.length) {
        y += 24; g.fillStyle = '#e8c77a'; g.font = '32px "Noto Sans TC", sans-serif';
        for (const l of whereLines) { g.fillText(l, tx, y); y += 46; }
      }
      g.textAlign = 'center'; g.fillStyle = '#e8c77a'; g.font = '34px "Noto Sans TC", sans-serif';
      g.fillText('月老合盤｜免費測你們合不合', W / 2, H - 90);
      g.fillStyle = '#c9bfd6'; g.font = '30px sans-serif'; g.fillText(location.host, W / 2, H - 45);
      const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.92));
      if (blob) {
        card.blob = blob; card.url = URL.createObjectURL(blob);
        try { card.file = new File([blob], 'yuelao-portrait.jpg', { type: 'image/jpeg' }); } catch (e) { card.file = null; }
      }
    } catch (e) { console.warn('畫像卡製作失敗', e); }
    return card;
  })();
  return card;
}

/** 把最後一張畫像卡存在這支手機（只存做好的 JPG 卡片，約幾百 KB），重開網頁不用重畫就能再存 */
function savePortraitLocal(blob, r) {
  const fr = new FileReader();
  fr.onload = () => { try { localStorage.setItem('matchbank.portrait', JSON.stringify({ card: fr.result, title: r.title || '', at: Date.now() })); } catch (e) { /* 空間不夠就算了 */ } };
  fr.readAsDataURL(blob);
}

function savedPortraitBlock() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem('matchbank.portrait') || 'null'); } catch (e) { s = null; }
  if (!s || !s.card) return null;
  const card = { url: s.card, blob: null, file: null };
  card.ready = fetch(s.card).then((x) => x.blob()).then((b) => { card.blob = b; try { card.file = new File([b], 'yuelao-portrait.jpg', { type: 'image/jpeg' }); } catch (e) { /* 忽略 */ } return card; });
  return el('div', { class: 'card portrait-card' },
    el('h3', { text: '我上次畫的畫像卡' }),
    el('img', { class: 'portrait-card-img', src: s.card, alt: s.title || '命定另一半畫像卡' }),
    el('div', { class: 'product-actions no-print' },
      el('button', { class: 'btn primary', type: 'button', text: '儲存／分享畫像卡', onclick: async () => { await card.ready; savePortraitCard(card); } })));
}

/** 儲存／分享：手機能分享檔案就叫出分享選單（可「儲存影像」到相簿）；
 *  不行（LINE 內建瀏覽器等）就開一張大圖，請客人長按存圖；電腦直接下載。 */
async function savePortraitCard(card) {
  if (!card.blob && !card.url) { notice('畫像卡還在準備，請一秒後再按一次。'); await card.ready; return; }
  const mobile = /iPhone|iPad|iPod|Android|Line\//i.test(navigator.userAgent);
  if (mobile && card.file && navigator.canShare && navigator.canShare({ files: [card.file] })) {
    // 只傳檔案、不帶標題文字：LINE 等 App 收到「檔案＋文字」時常只取文字，對方就看到空白
    try { await navigator.share({ files: [card.file] }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; /* 其他錯誤：改用長按存圖 */ }
  }
  if (!mobile) {
    const a = document.createElement('a'); a.download = '命定另一半畫像卡.jpg'; a.href = card.url;
    document.body.append(a); a.click(); a.remove(); return;
  }
  showPortraitOverlay(card.url);
}

function showPortraitOverlay(url) {
  const close = () => box.remove();
  const box = el('div', { class: 'portrait-overlay no-print', onclick: (ev) => { if (ev.target === box) close(); } },
    el('div', { class: 'portrait-overlay-inner' },
      el('p', { class: 'portrait-overlay-tip', text: '👆 長按下面的圖片，選「儲存圖片」或「加入照片」，就能存到手機相簿' }),
      el('img', { src: url, alt: '命定另一半畫像卡' }),
      el('button', { class: 'btn', type: 'button', text: '關閉', onclick: close })));
  document.body.append(box);
}

/** 網站更新後，開著的舊頁面自動重新整理（回到這個分頁時檢查） */
let PAGE_VERSION = null;
async function checkVersion() {
  try {
    const r = await fetch('/api/version', { cache: 'no-store' }).then((x) => x.json());
    if (PAGE_VERSION === null) PAGE_VERSION = r.version;
    else if (r.version && r.version !== PAGE_VERSION && !document.querySelector('.portrait-card, .premium-reading')) location.reload();
  } catch (e) { /* 離線就算了 */ }
}
checkVersion();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });

/** 新年活動小禮（月老姻緣籤）：兌換碼＋手機末三碼 → 換回憑證 */
const GIFT_STEPS = {
  deep_synastry: { name: '深度合盤報告', how: '先填您的生日，再填對方的生日，就能看報告。', btn: '下一步：填對方的生日' },
  love_year: { name: '2027 感情流年報告', how: '在下面填好生日，再按「看我的報告」。', btn: '看我的報告' },
  unlimited_chat: { name: '30 天無限追問月老', how: '在下面填好生日，再按「開始問月老」。', btn: '開始問月老' },
  bundle: { name: '上上籤感情禮', how: '在下面填好生日，再按「選擇要看的報告」。', btn: '選擇要看的報告' },
};
/** 小禮開通後：最上面說明送了什麼，出生資料下面放一顆按鈕，客人照著按就好 */
function giftOpened(product) {
  const p = Object.prototype.hasOwnProperty.call(GIFT_STEPS, product) ? product : 'bundle';
  const g = GIFT_STEPS[p];
  setLeadUnlocked();   // 領獎時已經留過資料，不再請他填一次
  $$('.gift-box, .gift-next').forEach((n) => n.remove());
  const panel = $('#birth-panel');
  panel.open = true;
  const box = el('div', { class: 'gift-box', role: 'status' }, el('b', { text: `🎁 已為您開通：${g.name}` }), el('p', { text: g.how }));
  panel.before(box);
  const run = (ev) => { switchTab('premium'); $('#premium-report').scrollIntoView({ block: 'center' }); runPremium(p, ev.currentTarget); };
  const go = (ev) => {
    try { readBirth($('#birth-form')); } catch (e) { notice(''); box.lastChild.textContent = '還差一步：請先填好出生日期。'; box.scrollIntoView({ block: 'start' }); return; }
    if (p === 'love_year') run(ev);
    else if (p === 'unlimited_chat') { switchTab('chat'); $('#tab-chat').scrollIntoView({ block: 'start' }); }
    else if (p === 'deep_synastry') { switchTab('synastry'); $('#birth-form-b').scrollIntoView({ block: 'start' }); }
    else { switchTab('premium'); $('#premium-products').scrollIntoView({ block: 'start' }); }
  };
  panel.after(el('div', { class: 'gift-next' }, el('button', { class: 'btn primary', type: 'button', text: g.btn, onclick: go })));
  if (p === 'deep_synastry') {
    $('#birth-form-b').after(el('div', { class: 'gift-next' }, el('button', { class: 'btn primary', type: 'button', text: '看我們的深度合盤報告', onclick: (ev) => {
      try { synB(); } catch (e) { notice('請先填好對方的出生日期。', 'error'); $('#notice').scrollIntoView({ block: 'center' }); return; }
      run(ev);
    } })));
  }
  box.scrollIntoView({ block: 'start' });
}
function openGift(code) {
  const c = el('input', { id: 'gift-code', placeholder: '兌換碼（LOT 開頭）', 'aria-label': '兌換碼', autocomplete: 'off', maxlength: '11', value: code || '' });
  const n = el('input', { id: 'gift-last3', placeholder: '手機末三碼', 'aria-label': '手機末三碼', inputmode: 'numeric', autocomplete: 'off', maxlength: '3' });
  const msg = el('p', { class: 'hint', role: 'alert' });
  const b = el('button', { class: 'btn primary', type: 'submit', text: '打開我的小禮' });
  openDialog(el('h3', { text: '打開新年小禮' }), el('p', { class: 'text', text: '輸入兌換碼和領獎時的手機末三碼。' }),
    el('form', { class: 'inline-form', onsubmit: async (ev) => {
      ev.preventDefault(); msg.textContent = ''; setBusy(b, true, '開通中…');
      try {
        const r = await request('/api/lot/redeem', { method: 'POST', body: { code: c.value.trim(), last3: n.value.trim() } });
        r.tokens.forEach(entSave);
        const dlg = $('#card-dialog'); if (dlg.close) dlg.close(); else dlg.removeAttribute('open');
        giftOpened(r.gift.product); renderPremium();
      } catch (e) { msg.textContent = explainError(e); } finally { setBusy(b, false); }
    } }, c, n, b), msg);
}

function initPremium() {
  const gb = $('#gift-btn');
  if (gb) gb.addEventListener('click', () => openGift(''));
  const form = $('#restore-form');
  if (form) form.addEventListener('submit', restorePremium);
  const qs = new URLSearchParams(location.search);
  if (location.hash === '#portrait') { goToPortrait(); history.replaceState(history.state, '', location.pathname + '#premium'); }
  window.addEventListener('hashchange', () => { if (location.hash === '#portrait') { goToPortrait(); history.replaceState(history.state, '', location.pathname + '#premium'); } });
  if (qs.get('paid') || qs.get('gift') || qs.get('gifted') || location.hash === '#premium') {
    switchTab('premium');
    if (qs.get('gifted')) giftOpened(qs.get('gifted'));
    if (qs.get('gift')) openGift(qs.get('gift').slice(0, 11));
    if (qs.get('gifted') || qs.get('gift')) history.replaceState(history.state, '', location.pathname + '#premium');
    if (qs.get('paid')) {
      notice('付款成功，已開通！' + (qs.get('paid') === 'portrait' ? '按「畫出我的另一半」就能看畫像。' : qs.get('paid') === 'unlimited_chat' ? '到「問月老」分頁就能一直問。' : qs.get('paid') === 'bundle' ? '四樣都開通了：報告按「產生報告」，追問到「問月老」分頁，畫像按「畫出我的另一半」。' : '按「產生報告」就能看。'), 'ok');
      history.replaceState(history.state, '', location.pathname + '#premium');
    }
  }
  loadPremium();
}

/** 相親銀行：留資料解鎖（AI 解讀、合盤、對話）。表單在 Tally，送出後記在這個瀏覽器，下次不用再填。
 *  只帶來源與動作，不把生辰放進網址。Tally 載不進來時改開新分頁，不擋住使用者。 */
const LEAD_FORM_ID = '5Xd9go';
const LEAD_KEY = 'matchbank.lead.unlocked';
function leadUnlocked() { try { return localStorage.getItem(LEAD_KEY) === '1'; } catch (e) { return false; } }
function setLeadUnlocked() { try { localStorage.setItem(LEAD_KEY, '1'); } catch (e) { /* 瀏覽器不給存就這次有效 */ } }
let leadSessionUnlocked = false;
/** 合盤、問月老：先問客人要「留資料免費用」還是「直接付費」，不直接跳表單 */
function ensureLead(action) {
  if (leadSessionUnlocked || leadUnlocked()) return Promise.resolve(true);
  const what = { synastry: '兩人合盤', chat: '問月老' }[action] || '更詳細的解讀';
  const intro = action === 'chat' ? `免費的 ${CHAT_FREE} 題已經問完囉！想繼續問，兩種方式選一種：` : '兩種方式選一種：';
  return new Promise((resolve) => {
    const dlg = $('#card-dialog');
    let picked = null;
    const pick = (v) => { picked = v; dlg.close(); };
    clear($('#card-dialog-body')).append(
      el('h3', { text: `使用「${what}」` }),
      el('p', { class: 'text', text: intro }),
      el('div', { class: 'choose-actions' },
        el('button', { class: 'btn primary', type: 'button', text: '留下聯絡方式，免費使用', onclick: () => pick('lead') }),
        el('button', { class: 'btn', type: 'button', text: '直接付費看加值報告', onclick: () => pick('pay') })));
    dlg.addEventListener('close', async () => {
      if (picked === 'lead') resolve(await openLeadForm(action));
      else { if (picked === 'pay') switchTab('premium'); resolve(false); }
    }, { once: true });
    dlg.showModal();
  });
}

/** 問月老：免費先問 3 題；第 4 題起請客人選「留資料免費用」或「直接付費」。已留資料或買了無限追問就不擋 */
const CHAT_FREE = 3;
const CHAT_FREE_KEY = 'matchbank.chat.free';
let chatFreeSession = 0;
function chatFreeUsed() { try { return Number(localStorage.getItem(CHAT_FREE_KEY) || 0); } catch (e) { return chatFreeSession; } }
async function chatAllowed() {
  if (ADMIN || leadSessionUnlocked || leadUnlocked() || entValid('unlimited_chat')) return true;
  const used = chatFreeUsed();
  if (used < CHAT_FREE) {
    chatFreeSession = used + 1;
    try { localStorage.setItem(CHAT_FREE_KEY, String(used + 1)); } catch (e) { /* 忽略 */ }
    if (used + 1 === CHAT_FREE) notice(`這是最後一題免費提問（共 ${CHAT_FREE} 題）。`, 'info');
    return true;
  }
  return ensureLead('chat');
}

/** 解讀最後的「想看更詳細」卡片：留資料（專人一對一）或直接付費 */
function moreDetailCard() {
  return el('div', {}, loveYearTeaser(), el('div', { class: 'card more-detail' },
    el('h3', { text: '想看更詳細的解讀？' }),
    el('p', { class: 'text', text: '留下聯絡方式，月老老師會一對一幫你看得更仔細；或直接購買加值報告，馬上看深度內容。' }),
    el('div', { class: 'choose-actions' },
      el('button', { class: 'btn primary', type: 'button', text: '留資料，請老師幫我看', onclick: () => openLeadForm('detail') }),
      el('button', { class: 'btn', type: 'button', text: '直接付費看加值報告', onclick: () => switchTab('premium') }))));
}

/** 解讀最後：想知道「接下來感情會怎麼走」的人，導向 2027 感情流年報告 */
function loveYearTeaser() {
  const promo = Date.now() < Date.parse('2027-01-01T00:00:00+08:00');
  return el('div', { class: 'card love-year-teaser' },
    el('h3', { text: '💘 想知道 2027 年感情會發生什麼？' }),
    el('p', { class: 'text', text: '上面是你的大方向。「2027 感情流年報告」會一個月一個月告訴你：哪幾個月桃花比較旺、什麼時候適合主動認識人或更進一步、要小心哪些狀況。' }),
    el('button', { class: 'btn primary', type: 'button', text: promo ? '看 2027 感情流年（限時下殺 NT$99）' : '看 2027 感情流年（NT$299）', onclick: () => switchTab('premium') }));
}

function openLeadForm(action) {
  if (leadSessionUnlocked || leadUnlocked()) {
    if (action === 'detail') { notice('已收到你的資料，老師會盡快聯絡你。', 'info'); return Promise.resolve(true); }
  }
  if (!window.Tally || typeof window.Tally.openPopup !== 'function') {
    window.open(`https://tally.so/r/${LEAD_FORM_ID}?source=yuelao&unlock=${encodeURIComponent(action)}`, '_blank', 'noopener');
    notice('請在新開的視窗留下聯絡方式，送出後回到這裡再按一次。', 'info');
    leadSessionUnlocked = true;          // 下一次按就放行（Tally 腳本被擋時的退路）
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let done = false;
    window.Tally.openPopup(LEAD_FORM_ID, {
      layout: 'modal', width: 520, autoClose: 2500,
      hiddenFields: { source: 'yuelao', unlock: action },
      onSubmit: () => { done = true; leadSessionUnlocked = true; setLeadUnlocked(); },
      onClose: () => resolve(done),
    });
  });
}

/** 合盤比對項目卡；chartsFor(who) 決定 evidence 要去哪幾張盤找事實 */
function renderSynastryItem(it, syn, who, chartsFor) {
  return el('div', { class: `card item k-${it.kind}` },
    el('h3', {}, el('span', { class: `kind kind-${it.kind}`, text: it.kind }), it.title),
    el('p', { class: 'text', text: it.text }),
    evidenceBar((it.evidence || []).map((ev, i) => {
      const charts = chartsFor(ev.who);
      return { key: `${ev.who}:${ev.fact_id}:${i}`, who: who[ev.who] || ev.who, label: factLabel(ev.fact_id, charts), resolve: () => findFact(ev.fact_id, charts) };
    }), it.cards));
}

/** 紫微合盤小節（7-4）：兩人命宮／夫妻宮四格並排 ＋ ziwei_items；任一方缺時辰就只提示一行 */
function renderZiweiSynastry(syn, who) {
  if (!('a_ziwei' in syn) && !('b_ziwei' in syn) && !hasItems(syn.ziwei_items)) return null;   // 舊後端沒這些欄位：整節不顯示
  const az = syn.a_ziwei, bz = syn.b_ziwei;
  const head = el('h3', { class: 'ziwei-syn-title', text: '紫微合盤' });
  if (!az || !bz) return el('div', { class: 'card ziwei-syn' }, head, el('p', { class: 'hint', text: '紫微合盤需要兩人的出生時辰。' }));
  const palace = (chart, name) => ((chart.payload || {}).palaces || []).find((p) => p.name === name) || null;
  const tile = (chart, label, name) => {
    const p = palace(chart, name);
    const stars = (cls, list, title) => Array.isArray(list) && list.length > 0 && el('div', { class: `star-row ${cls}` }, el('span', { class: 'lbl', text: title }), list.map((s) => starWithHua(s, p.hua, null, p.brightness)));
    return el('div', { class: `palace syn-palace${name === '命宮' ? ' life' : ''}` },
      el('div', { class: 'p-head' }, el('span', { class: 'p-name', text: `${label}・${name}` }), el('span', { class: 'p-gz', text: p ? (p.gz || `${p.stem || ''}${p.branch || ''}`) : '' })),
      !p ? el('div', { class: 'major' }, el('span', { class: 'empty-star', text: '資料不足' })) : [
        el('div', { class: 'major' }, hasItems(p.major) ? p.major.map((s) => starWithHua(s, p.hua, null, p.brightness)) : el('span', { class: 'empty-star', text: '空宮' })),
        stars('lucky', p.lucky, '吉'),
        stars('unlucky', p.unlucky, '煞'),
        stars('other', p.other, '雜'),
      ]);
  };
  const items = Array.isArray(syn.ziwei_items) ? syn.ziwei_items : [];
  // evidence 的 who 決定看哪一張紫微盤；找不到再退回同一人的八字盤
  const chartsFor = (w) => [syn[`${w}_ziwei`], syn[w]];
  return [
    el('div', { class: 'card ziwei-syn' },
      head,
      el('p', { class: 'hint', text: '把兩人的命宮與夫妻宮擺在一起看：主星、吉星、煞星與生年四化。' }),
      el('div', { class: 'syn-palaces' },
        tile(az, who.a, '命宮'), tile(az, who.a, '夫妻宮'), tile(bz, who.b, '命宮'), tile(bz, who.b, '夫妻宮')),
      el('div', { class: 'hint legend' }, el('span', { class: 'hua hua-祿', text: '祿' }), ' ', el('span', { class: 'hua hua-權', text: '權' }), ' ', el('span', { class: 'hua hua-科', text: '科' }), ' ', el('span', { class: 'hua hua-忌', text: '忌' }), ' 生年四化・', el('span', { class: 'lucky', text: '吉星' }), '・', el('span', { class: 'unlucky', text: '煞星' })),
      items.length === 0 && el('p', { class: 'hint', text: '兩張紫微盤之間沒有特別的比對結果。' })),
    items.map((it) => renderSynastryItem(it, syn, who, chartsFor)),
  ];
}

async function requestSynastry() {
  const btn = $('#synastry-btn');
  let a, b;
  try { a = synA(); b = synB(); } catch (e) { notice(e.message + '（兩個人的出生日期都要填）', 'error'); return; }
  if (!llmGuard()) return;
  if (!(await ensureLead('synastry'))) return;
  setBusy(btn, true, '合盤中…');
  notice('');
  try {
    const syn = await request(API.synastry, { method: 'POST', body: { a, b, ...schoolPayload(), ...llmPayload() } });
    state.synastry = syn;
    renderSynastry(syn);
  } catch (e) {
    notice(explainError(e), 'error');
  } finally {
    setBusy(btn, false);
  }
}

// ------------------------------------------------------------------ 對話
const ACTION_LABEL = { answer: '直接回答', recast: '重算流年', lookup: '查知識卡', refuse: '婉拒' };
const DEFAULT_SUGGESTIONS = ['我的性格有什麼特質？', '最近有桃花嗎？', '明年適合換工作嗎？', '我的財運怎麼看？', '正官是什麼意思？'];

// 「可以這樣問」：點一下就填進輸入框並送出
function renderSuggestions(list) {
  const box = $('#chat-suggestions');
  if (!box) return;
  box.replaceChildren(el('span', { class: 'hint', text: '可以這樣問：' }),
    ...list.map((q) => el('button', { type: 'button', class: 'chip', text: q, onclick: () => {
      $('#chat-form [name=message]').value = q;
      $('#chat-form').requestSubmit();
    } })));
}

function chatMessage(role, text, extra = {}) {
  const win = $('#chat-window');
  const node = el('div', { class: `msg ${role}` },
    extra.action && el('div', { class: `action ${extra.action}` }, ACTION_LABEL[extra.action] || extra.action,
      extra.byok === true && el('span', { class: 'cost byok', text: '🔑 自付', title: '這則回覆用你自己的金鑰，費用由你支付，不計入本站預算' }),
      ADMIN && Number(extra.cost_usd) > 0 && el('span', { class: 'cost', text: fmtUsd(extra.cost_usd), title: '這則回覆的模型費用' })),
    el('div', { class: 'msg-text', text }),
    (extra.evidence || extra.cards) && evidenceBar(
      (extra.evidence || []).map((id) => ({ key: id, label: factLabel(id, [state.charts.bazi, state.charts.ziwei]), resolve: () => findFact(id, [state.charts.bazi, state.charts.ziwei]) })),
      extra.cards));
  win.append(node);
  win.scrollTop = win.scrollHeight;
  return node;
}

/** 8-3 個資：顯示 session 編號，使用者可一鍵刪除伺服器上的對話與命盤 */
function renderSessionLine() {
  const win = $('#chat-window');
  if (!win || !state.chat.sessionId) return;
  const old = win.querySelector('.session-line'); if (old) old.remove();
  const sid = state.chat.sessionId;
  win.append(el('div', { class: 'msg sys session-line' },
    el('span', { text: `session ${sid}　` }),
    el('button', { type: 'button', class: 'linkish', text: '刪除我的資料', onclick: async () => {
      try {
        await request(`${API.chat}/${encodeURIComponent(sid)}`, { method: 'DELETE' });
        state.chat.sessionId = null;
        chatMessage('sys', '已刪除伺服器上的對話與命盤；下一句會重新開始。');
      } catch (e) { chatMessage('sys', explainError(e)); }
    } })));
  win.scrollTop = win.scrollHeight;
}

async function sendChat(message) {
  const btn = $('#chat-btn');
  const body = { message };
  if (state.chat.sessionId) body.session_id = state.chat.sessionId;
  else {
    try { body.birth = readBirth($('#birth-form')); } catch (e) { notice('對話前請先在上方填好出生資料。', 'error'); $('#birth-panel').open = true; return; }
    Object.assign(body, schoolPayload());          // 第一句才排盤，流派跟著送；之後只靠 session_id
  }
  if (!llmGuard()) return;
  if (!(await chatAllowed())) return;
  Object.assign(body, llmPayload());               // 自帶金鑰：伺服器不保存，所以每一句都要帶
  chatMessage('user', message);
  const pending = chatMessage('bot pending', '…');
  setBusy(btn, true);
  try {
    const r = await request(API.chat, { method: 'POST', body });
    pending.remove();
    const firstReply = !state.chat.sessionId;
    state.chat.sessionId = r.session_id || state.chat.sessionId;
    if (firstReply && r.chart_summary) {
      const cs = r.chart_summary;
      const txt = typeof cs === 'string' ? cs : Object.values(cs).join('　');
      chatMessage('sys', `命盤：${txt}`);
      renderSessionLine();                         // 8-3：session 編號＋「刪除我的資料」
    }
    chatMessage('bot', r.reply, { action: r.action, evidence: r.evidence, cards: r.cards, cost_usd: r.cost_usd, byok: r.byok });
  } catch (e) {
    pending.remove();
    if (e instanceof ApiError && e.status === 400 && e.code === 'refused') chatMessage('bot', e.data.reply || e.message, { action: 'refuse' });
    else chatMessage('sys', explainError(e));
  } finally {
    setBusy(btn, false);
  }
}

async function loadPersona() {
  try {
    const p = await request(API.persona);
    state.persona = p;
    const name = p.name || p.persona || '月老';
    const greeting = p.greeting || p.opening || p.intro || '';
    $('#persona-line').textContent = `${name}${p.title ? '・' + p.title : ''}${greeting ? '：' + greeting : ''}`;
    chatMessage('bot', greeting || `我是${name}。`);
    renderSuggestions(p.suggestions || DEFAULT_SUGGESTIONS);
  } catch (e) {
    $('#persona-line').textContent = explainError(e);
  }
}

// ------------------------------------------------------------------ 初始化
// 解讀後端狀態：讓使用者一眼看出現在是接哪家 AI、哪個模型，還是離線示範
async function loadAiStatus() {
  if (!$('#ai-status')) return;
  try { state.health = await request(API.health); state.healthError = null; }
  catch (e) { state.health = null; state.healthError = e; }
  renderAiStatus();
}

/** 頁首狀態列：自帶金鑰模式顯示自帶（金色）；否則照 /api/health 顯示站台的 AI */
function renderAiStatus() {
  const box = $('#ai-status');
  if (!box) return;
  // 客人只在維護中才看到狀態列；模型名稱只給站主看
  if (!ADMIN) {
    const m = state.health && state.health.maintenance;
    box.hidden = !m;
    if (m) { box.className = 'ai-status down'; box.replaceChildren(el('span', { class: 'dot' }), document.createTextNode('月老暫時休息中，請稍後再來')); }
    return;
  }
  box.hidden = false;
  box.onclick = null; box.style.cursor = '';
  if (llmActive()) {
    const entry = llmBackendEntry() || {};
    const label = llmShortLabel(state.llm.label || entry.label || state.llm.backend);
    const model = state.llm.model || entry.default_model || '';
    let text = `🔑 自帶金鑰：${label}・${model}`;
    if (state.llm.verified && state.llm.served) text += `（實際服務 ${state.llm.served}）`;
    else if (!llmReady()) text += '（尚未填金鑰）';
    else text += '（尚未驗證）';
    box.title = '費用由你的金鑰支付，不計入本站預算；金鑰只存在你的瀏覽器，伺服器不保存。';
    box.className = 'ai-status byok';
    box.replaceChildren(el('span', { class: 'dot' }), document.createTextNode(text));
    return;
  }
  box.title = '解讀後端狀態（來自 /api/health）';
  if (!state.health) {
    box.className = 'ai-status down';
    box.replaceChildren(el('span', { class: 'dot' }), document.createTextNode('連不上後端：' + (state.healthError ? explainError(state.healthError) : '')));
    return;
  }
  {
    const h = state.health;
    let cls = 'offline', text;
    if (h.maintenance) { cls = 'down'; text = '月老暫時休息中（維護模式）'; }
    else if (h.backend && h.backend !== 'mock') {
      cls = 'live';
      const mi = h.model_info || {};
      const served = mi.served || h.model || '';
      const name = mi.served_name || mi.name || '';
      // 例：AI 解讀：DeepSeek・deepseek-flash（DeepSeek-V4.1-Flash）；設定的是別名時標出來
      text = `AI 解讀：${h.provider || h.backend}・${served}${name && name !== served ? `（${name}）` : ''}`;
      if (mi.configured && mi.served && mi.configured !== mi.served) text += `　← 設定 ${mi.configured}`;
      if (mi.error) { cls = 'down'; text = `AI 連線失敗（${h.provider || h.backend}・${h.model}）：${mi.error}`; }
      box.title = [
        mi.configured && `設定的模型：${mi.configured}`,
        mi.served && `實際服務：${mi.served}${mi.served_name ? '（' + mi.served_name + '）' : ''}`,
        mi.context_window && `context window：${Number(mi.context_window).toLocaleString()} tokens`,
        mi.max_output_tokens && `最大輸出：${Number(mi.max_output_tokens).toLocaleString()} tokens`,
        mi.created && `發布：${mi.created}`,
        mi.fingerprint && `system_fingerprint：${mi.fingerprint}`,
        mi.note && mi.note.trim(),
        (mi.available || []).length && '點一下看此金鑰可用的模型',
      ].filter(Boolean).join('\n');
      if ((mi.available || []).length) {
        box.style.cursor = 'pointer';
        box.onclick = () => {
          const list = mi.available.map((m) => `${m.id}${m.name && m.name !== m.id ? '　' + m.name : ''}${m.context_window ? '　' + Number(m.context_window).toLocaleString() + ' ctx' : ''}`);
          notice(`此金鑰可用的模型（${h.provider}）：\n` + list.join('\n') + '\n\n改 .env 的 LLM_MODEL 即可切換', 'ok');
        };
      }
    }
    else text = '離線示範模式：未接 AI 金鑰，解讀由程式依盤面事實組出';
    box.className = `ai-status ${cls}`;
    box.replaceChildren(el('span', { class: 'dot' }), document.createTextNode(text));
  }
}

// 今日用量（9-1）：次數／上限、費用／預算、各模型平均每份費用、最近幾筆
async function showUsage() {
  const link = $('#usage-link');
  if (link) link.setAttribute('aria-busy', 'true');
  try {
    const adminKey = new URLSearchParams(location.search).get('key') || '';
    const u = await request(MOCK ? API.usage : API.usage + '?key=' + encodeURIComponent(adminKey));
    const log = u.cost_log || {};
    const byModel = Object.entries(log.by_model || {});
    const rows = (Array.isArray(log.rows) ? log.rows : []).slice(-5).reverse();
    const kv = (label, value) => el('div', {}, el('b', { text: label }), el('span', { text: value }));
    const hhmm = (t) => { const m = String(t || '').match(/T(\d{2}:\d{2})/); return m ? m[1] : String(t || ''); };
    openDialog(
      el('h3', { text: `今日用量${u.day ? '・' + u.day : ''}` }),
      el('div', { class: 'kv usage-kv' },
        kv('解讀次數', `${u.total_readings ?? '—'} / ${u.cap ?? '—'}`),
        kv('費用', `${fmtUsd(u.cost_usd)} / ${u.budget_usd != null ? '$' + Number(u.budget_usd).toFixed(2) : '—'}`),
        u.per_ip_limit != null && kv('每人上限', `${u.per_ip_limit} 次`),
        u.distinct_ips != null && kv('今日人數', `${u.distinct_ips}`),
        u.maintenance && kv('維護模式', '開啟')),
      el('h4', { class: 'dtitle', text: '各模型平均每份' }),
      byModel.length === 0 ? el('p', { class: 'hint', text: '還沒有任何模型呼叫紀錄（離線示範不計費）。' })
        : el('div', { class: 'tscroll' }, el('table', { class: 'dtable usage-table' },
          el('thead', {}, el('tr', {}, ['模型', '次數', '平均', '合計', 'in / out tok'].map((t) => el('th', { text: t })))),
          el('tbody', {}, byModel.map(([name, m]) => el('tr', {},
            el('td', { class: 'name', text: name }), el('td', { class: 'num', text: m.count ?? '—' }),
            el('td', { class: 'num', text: fmtUsd(m.avg_usd) }), el('td', { class: 'num', text: fmtUsd(m.usd) }),
            el('td', { class: 'num', text: `${fmtTok(m.input_tokens)} / ${fmtTok(m.output_tokens)}` })))))),
      el('h4', { class: 'dtitle', text: '最近 5 筆' }),
      rows.length === 0 ? el('p', { class: 'hint', text: '沒有紀錄。' })
        : el('div', { class: 'tscroll' }, el('table', { class: 'dtable usage-table' },
          el('thead', {}, el('tr', {}, ['時間', '類型', '模型', 'in / out', '費用'].map((t) => el('th', { text: t })))),
          el('tbody', {}, rows.map((r) => el('tr', {},
            el('td', { text: hhmm(r.time) }), el('td', { text: r.kind || '' }), el('td', { class: 'name', text: r.model || r.backend || '' }),
            el('td', { class: 'num', text: `${fmtTok(r.input_tokens)} / ${fmtTok(r.output_tokens)}${Number(r.cache_read_tokens) > 0 ? '＋快取' : ''}` }),
            el('td', { class: 'num', text: fmtUsd(r.usd) })))))),
    );
  } catch (e) {
    notice('讀不到今日用量：' + explainError(e), 'error');
  } finally {
    if (link) link.removeAttribute('aria-busy');
  }
}

function init() {
  if (MOCK) notice('mock 模式：使用 web/mock-data.js 的假資料，不會呼叫後端。', 'ok');
  loadPillarOrder();
  loadAiStatus();
  loadSchools();
  loadLlmBackends();
  const usageLink = $('#usage-link');
  if (usageLink) usageLink.addEventListener('click', (e) => { e.preventDefault(); showUsage(); });
  // 站主看用量：開 /?usage=1&key=<ADMIN_TOKEN>（頁尾不再放連結）
  if (new URLSearchParams(location.search).get('usage') === '1') showUsage();
  const consBtn = $('#consistency-btn');
  if (consBtn && !ADMIN) consBtn.hidden = true;
  // 梅花、占星、小六壬、六壬只給站主看；客人只看八字、紫微、姓名
  if (ADMIN) $$('.admin-only').forEach((e) => { e.hidden = false; });
  if (consBtn) consBtn.addEventListener('click', requestConsistency);

  // 分頁
  try { history.replaceState({ tab: 'cast', idx: 0 }, '', location.pathname + location.search + (location.hash === '#premium' ? '#premium' : '')); } catch (e) { /* 忽略 */ }
  const tabBack = $('#tab-back');
  if (tabBack) tabBack.addEventListener('click', () => history.back());
  $$('.tab').forEach((t) => t.addEventListener('click', () => { switchTab(t.dataset.tab); if (t.dataset.tab === 'reading') autoReading(); }));
  initPremium();
  // 排盤系統切換
  $$('#chart-system-seg .seg-btn').forEach((b) => b.addEventListener('click', () => {
    state.chartSystem = b.dataset.system;
    $$('#chart-system-seg .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    renderChartArea();
  }));
  // 客人版不用選系統：按「請月老解讀」就看八字（有出生時間再加紫微，有填姓名再加姓名學）
  if (!ADMIN) { const seg = $('#reading-system-seg'); if (seg) seg.hidden = true; state.readingSystem = 'bazi'; const sp = $('#school-panel'); if (sp) sp.hidden = true; }
  $$('#reading-system-seg .seg-btn').forEach((b) => b.addEventListener('click', () => {
    state.readingSystem = b.dataset.system;
    $$('#reading-system-seg .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    autoReading();
  }));

  // 表單
  const formA = $('#birth-form');
  const formB = $('#birth-form-b');
  setupPlaceField(formA);
  setupPlaceField(formB);
  loadCities();
  setupDateSelects(formA);
  setupDateSelects(formB);
  restoreForm(formA, 'bof.birth.a');
  restoreForm(formB, 'bof.birth.b');
  formA.elements.birth_date.syncSelects(); formB.elements.birth_date.syncSelects();
  const reportBtn = $('#report-btn');
  if (reportBtn) reportBtn.addEventListener('click', () => openReport(formA));
  formA.addEventListener('submit', (e) => {
    e.preventDefault();
    try { const birth = readBirth(formA); rememberForm(formA, 'bof.birth.a'); castAll(birth); } catch (err) { notice(err.message, 'error'); }
  });
  formB.addEventListener('submit', (e) => { e.preventDefault(); rememberForm(formB, 'bof.birth.b'); requestSynastry(); });
  $('#reading-form').addEventListener('submit', (e) => { e.preventDefault(); requestReading(new FormData(e.target).get('focus').trim()); });
  $('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.elements.message;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    sendChat(text);
  });

  // 匯出／列印
  $('#export-png').addEventListener('click', exportPng);
  $('#print-chart').addEventListener('click', () => { switchTab('cast'); window.print(); });
  $('#print-reading').addEventListener('click', () => { switchTab('reading'); window.print(); });

  // mock 模式幫忙填好資料，方便檢查版面
  if (MOCK && !formA.elements.birth_date.value) {
    const b = window.MOCK_DATA.bazi.birth;
    if (formA.elements.name) formA.elements.name.value = b.name || ''; formA.elements.birth_date.value = b.birth_date; formA.elements.birth_time.value = (b.birth_time || '').slice(0, 5);
    formA.elements.gender.value = b.gender || ''; formA.elements.place.value = b.place || ''; formA.elements.longitude.value = b.longitude ?? '';
    const b2 = window.MOCK_DATA.bazi_b.birth;
    if (formB.elements.name) formB.elements.name.value = b2.name || ''; formB.elements.birth_date.value = b2.birth_date; formB.elements.birth_time.value = (b2.birth_time || '').slice(0, 5);
    formB.elements.gender.value = b2.gender || ''; formB.elements.place.value = b2.place || ''; formB.elements.longitude.value = b2.longitude ?? '';
    formA.elements.birth_date.syncSelects(); formB.elements.birth_date.syncSelects();
  }

  loadPersona();
  renderChartArea();
}

document.addEventListener('DOMContentLoaded', init);
