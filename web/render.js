/* 命運市集・純渲染層。index.html 與 report.html 共用：這裡的函式只吃後端回傳的資料、回傳 DOM 節點，
 * 不碰頁面上的 id、不打 API、不存狀態（互動只限節點內部的展開／收合）。
 * 原則同 app.js：畫面上所有命盤內容都從資料渲染，這裡不寫死任何命理內容。 */
'use strict';

// ------------------------------------------------------------------ DOM 小工具
/** 建立元素：el('div', {class:'x', text:'…', onclick}, child1, child2…) */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === '') continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}
const clear = (node) => { node.replaceChildren(); return node; };
/** append 的平坦化版本：接受陣列與 null/false（DOM 原生 append 不會攤平陣列） */
const append = (node, ...children) => { for (const c of children.flat(Infinity)) if (c != null && c !== false) node.append(c); return node; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 「MM-DD HH:MM」：節氣、交運時間用；非 ISO 字串就原樣回傳 */
function shortTime(iso) {
  const m = String(iso ?? '').match(/^\d{4}-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/);
  return m ? `${m[1]}-${m[2]}${m[3] ? ' ' + m[3] : ''}` : String(iso ?? '');
}
const hasItems = (a) => Array.isArray(a) && a.length > 0;
const nonEmpty = (o) => o && typeof o === 'object' && Object.keys(o).length > 0;
/** 「庚子［壁上土］」：干支加納音（納音缺就只有干支） */
const gzNayin = (o) => o && o.gz ? `${o.gz}${o.nayin ? `［${o.nayin}］` : ''}` : null;
/** 分數顯示：3.25 → 3.25、1 → 1、-0.8 → −0.8 */
const fmtScore = (n) => { const v = Number(n); return Number.isFinite(v) ? String(Math.round(v * 100) / 100).replace('-', '−') : String(n ?? ''); };
const BRANCHES12 = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

// ------------------------------------------------------------------ 事實
/** 從命盤清單找事實 id */
function findFact(id, charts) {
  for (const c of charts) {
    if (!c) continue;
    const f = (c.facts || []).find((x) => x.id === id);
    if (f) return f;
  }
  return null;
}
/** 事實 id 顯示用短標籤：有命盤就用 label，沒有就顯示 id */
const factLabel = (id, charts) => { const f = findFact(id, charts); return f ? f.label : id; };

// ------------------------------------------------------------------ 流派標註（盤面）
/** 某幾條事實若有流派歧見 → 「派」角標，hover 顯示各派的結果 */
function schoolMark(chart, ids) {
  if (!chart || !Array.isArray(chart.facts)) return null;
  const list = Array.isArray(ids) ? ids : [ids];
  const dep = new Set(((chart.payload || {}).school_dependent) || []);
  const lines = [];
  for (const id of list) {
    const f = chart.facts.find((x) => x && x.id === id);
    if (!f) continue;
    const alts = Array.isArray(f.alternatives) ? f.alternatives : [];
    if (!alts.length && !dep.has(id)) continue;
    for (const a of alts) lines.push(`${list.length > 1 ? f.label + '　' : ''}${a.label || a.option || a.switch || ''}：${a.value ?? ''}`);
    if (!alts.length) lines.push(`${f.label}：受流派設定影響`);
  }
  if (!lines.length) return null;
  return el('span', { class: 'school-mark', text: '派', title: `流派歧見\n${lines.join('\n')}`, 'aria-label': `流派歧見：${lines.join('；')}` });
}

/** 卡片標題旁的流派名，hover 顯示一行摘要 */
function schoolTitle(school) {
  if (!school || typeof school !== 'object' || !school.title) return null;
  return el('span', { class: 'school-title', text: school.title, title: school.summary || school.source || '' });
}

function warningsBlock(list) {
  if (!list || !list.length) return null;
  return el('div', { class: 'warnings' }, list.map((w) => el('div', { text: '⚠ ' + w })));
}

// ------------------------------------------------------------------ 八字
const PILLAR_KEY = { 年柱: 'year', 月柱: 'month', 日柱: 'day', 時柱: 'hour' };
/** 四柱左右順序：ymdh＝年月日時；hdmy＝時日月年（台灣傳統排法，由右往左讀才是年月日時；大運、流年、流月也跟著由右往左）。
 * 使用者的選擇由 app.js 存在 localStorage（PILLAR_ORDER_KEY），報告頁沿用；這裡只照傳進來的值排。 */
const PILLAR_ORDERS = { ymdh: ['年柱', '月柱', '日柱', '時柱'], hdmy: ['時柱', '日柱', '月柱', '年柱'] };
const PILLAR_ORDER_KEY = 'bof.pillarOrder';
const pillarNames = (order) => PILLAR_ORDERS[order] || PILLAR_ORDERS.ymdh;

/** 四柱排列切換鈕；onChange 收到 'ymdh' 或 'hdmy'。匯出 PNG、列印時不出現 */
function pillarOrderSwitch(order, onChange) {
  const btn = (key, text, title) => el('button', {
    type: 'button', class: `seg-btn${key === order ? ' active' : ''}`, 'aria-pressed': String(key === order), title, text,
    onclick: () => { if (key !== order) onChange(key); },
  });
  return el('span', { class: 'seg pillar-order', role: 'group', 'aria-label': '四柱排列', 'data-html2canvas-ignore': 'true' },
    btn('ymdh', '年月日時', '由左到右：年柱、月柱、日柱、時柱'),
    btn('hdmy', '時日月年', '台灣傳統排法：四柱由左到右是時柱、日柱、月柱、年柱，大運、流年、流月也由右往左排'));
}

/** 四柱橫排；mini 用於合盤縮小版；order 見 PILLAR_ORDERS */
function renderPillars(payload, { mini = false, chart = null, order = 'ymdh' } = {}) {
  const byName = Object.fromEntries((payload.pillars || []).map((p) => [p.name, p]));
  return el('div', { class: 'pillars' }, pillarNames(order).map((name) => {
    const p = byName[name];
    if (!p) return el('div', { class: 'pillar missing' }, el('div', { class: 'pname', text: name }), el('div', { class: 'glyph', text: '資料不足' }), !mini && el('div', { class: 'elem', text: '時辰不明' }));
    const isDay = name === '日柱';
    return el('div', { class: `pillar${isDay ? ' day' : ''}` },
      schoolMark(chart, `bazi.pillar.${PILLAR_KEY[name]}`),
      el('div', { class: 'pname', text: name }),
      el('div', { class: `god${isDay ? ' dm' : ''}`, text: p.stem_god || '' }),
      el('div', { class: 'glyphs' },
        el('span', { class: 'glyph stem', text: p.stem }),
        el('span', { class: 'glyph branch', text: p.branch })),
      el('div', { class: 'elem', text: `${p.stem_elem || ''}${p.branch_elem || ''}${p.zodiac ? '・' + p.zodiac : ''}` }),
      !mini && el('div', { class: 'hidden' },
        (p.hidden_stems || []).map((h, i) => el('span', { text: `${h}${p.hidden_gods && p.hidden_gods[i] ? ' ' + p.hidden_gods[i] : ''}` }))),
    );
  }));
}

/** 目前走的大運：有交運日期就用日期判定，否則用虛歲 */
function currentDayun(chart) {
  const p = chart.payload || {};
  const age = p.age;
  const todayIso = (chart.cast_at || new Date().toISOString()).slice(0, 10);
  return (p.dayun || []).find((d) => d.start_date
    ? (todayIso >= d.start_date && todayIso < (String(Number(d.start_date.slice(0, 4)) + 10) + d.start_date.slice(4)))   // 以交運日期判定
    : (age != null && d.start_age <= age && age < d.end_age)) || null;
}

/** 摘要列：日主／旺衰／喜用／目前大運／真太陽時／月令。旺衰格可點，展開 strengthBlock（若有） */
function renderBaziKv(chart, current, strengthBlock) {
  const p = chart.payload || {};
  const s = p.strength || {};
  const kv = (label, value, factId) => el('div', {}, el('b', { text: label }, factId && schoolMark(chart, factId)), el('span', { text: value ?? '—' }));
  const strengthKv = el('div', { class: strengthBlock ? 'kv-toggle' : '', role: strengthBlock ? 'button' : null, tabindex: strengthBlock ? '0' : null, title: strengthBlock ? '點開看旺衰判定依據' : null },
    el('b', { text: '旺衰' }, schoolMark(chart, 'bazi.strength')), el('span', { text: s.label ?? '—' }),
    strengthBlock && el('small', { class: 'kv-more', text: '依據 ▾' }));
  if (strengthBlock) {
    const toggle = () => { strengthBlock.open = !strengthBlock.open; };
    strengthKv.addEventListener('click', toggle);
    strengthKv.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  }
  return el('div', { class: 'kv' },
    kv('日主', p.day_master ? `${p.day_master}${(chart.facts.find((f) => f.id === 'bazi.day_master') || {}).value?.slice(1) ?? ''}` : null, 'bazi.day_master'),
    strengthKv,
    kv('喜用', (s.favourable || []).join('、'), 'bazi.favourable'),
    kv('目前大運', current
      ? `${current.gz}（${Math.round(current.start_age)}–${Math.round(current.end_age)} 歲）`
      : (p.dayun && p.dayun.length && p.age < p.dayun[0].start_age)
        ? `尚未起運（${p.dayun[0].start_age} 歲起運，第一步 ${p.dayun[0].gz}）`   // 起運前：不是資料不足
        : '資料不足', 'bazi.dayun.current'),
    p.true_solar_time && kv('真太陽時', `${p.true_solar_time}${p.solar_correction_min != null ? `（${p.solar_correction_min > 0 ? '+' : ''}${Math.round(p.solar_correction_min)} 分）` : ''}`),
    p.month_term && kv('月令', p.month_term),
  );
}

/** 旺衰判定依據的逐項分數：優先 payload.strength.notes，沒有就把 bazi.strength 事實的 note 以「；」切開 */
function strengthNotes(chart, s) {
  if (hasItems(s.notes)) return s.notes.map((n) => String(n));
  const f = (chart.facts || []).find((x) => x && x.id === 'bazi.strength');
  if (!f || !f.note) return [];
  return String(f.note).split(/；|;/).map((t) => t.trim()).filter(Boolean);
}

/**
 * 旺衰 v2（可稽核）：比例條（生扶 vs 耗洩，各類分數）、逐項分數、用神／調候／月令格局／忌神。
 * v1（或舊後端）只列 notes。回傳 <details>，由摘要列的「旺衰」格或自己的 summary 展開。
 */
function renderStrength(chart, { open = false } = {}) {
  const p = chart.payload || {};
  const s = p.strength || {};
  const v2 = s.method === 'score_v2' || (s.method == null && nonEmpty(s.support_by) && nonEmpty(s.drain_by));
  const notes = strengthNotes(chart, s);
  if (!v2 && !notes.length) return null;
  const blocks = [];
  if (v2) {
    const sup = Number(s.support) || 0, dr = Number(s.drain) || 0, tot = sup + dr;
    const pct = tot ? Math.round((sup / tot) * 100) : 50;
    const cats = (obj) => Object.entries(obj || {}).map(([k, v]) => el('span', { class: 'scat' }, el('b', { text: k }), fmtScore(v)));
    blocks.push(el('div', { class: 'ratio' },
      el('div', { class: 'ratio-bar', role: 'img', 'aria-label': `生扶 ${fmtScore(sup)}，耗洩 ${fmtScore(dr)}` },
        el('span', { class: 'seg support', style: `width:${pct}%`, text: pct >= 16 ? `生扶 ${fmtScore(sup)}` : '' }),
        el('span', { class: 'seg drain', style: `width:${100 - pct}%`, text: (100 - pct) >= 16 ? `耗洩 ${fmtScore(dr)}` : '' })),
      el('div', { class: 'ratio-cats' },
        el('div', { class: 'cats support' }, el('i', { text: '生扶' }), cats(s.support_by)),
        el('div', { class: 'cats drain' }, el('i', { text: '耗洩' }), cats(s.drain_by))),
      s.ratio != null && el('div', { class: 'hint', text: `比例 ${s.ratio}＝生扶 ÷（生扶＋耗洩）；≥0.58 身強、≤0.42 身弱、其間中和${s.cong ? '；無根且 <0.22 疑從格' : ''}` }),
    ));
  }
  if (notes.length) blocks.push(el('ul', { class: 'issues snotes' }, notes.map((n) => el('li', { text: n }))));
  if (v2) {
    const rows = [];
    const row = (label, value, note, factId) => (value || note) && rows.push(el('div', { class: 'drow' },
      el('b', { text: label }, factId && schoolMark(chart, factId)),
      el('span', {}, value && el('strong', { text: value }), note && el('small', { class: 'hint', text: note }))));
    row('用神', s.yongshen, s.yongshen_why, 'bazi.yongshen');
    row('調候', s.tiaohou || (s.tiaohou_note ? '不急' : null), s.tiaohou_note, 'bazi.tiaohou');
    row('格局', s.pattern, s.pattern_note, 'bazi.pattern');
    if (hasItems(s.avoid)) row('忌神', s.avoid.join('、'), null, null);
    if (rows.length) blocks.push(el('div', { class: 'dkv strength-kv' }, rows));
  }
  if (s.disclaimer) blocks.push(el('p', { class: 'hint', text: s.disclaimer }));
  return el('details', { class: 'strength-notes', open: open || null },
    el('summary', {}, el('span', { class: 'stitle', text: '旺衰判定依據' }), el('span', { class: `ver ${v2 ? 'v2' : 'v1'}`, text: v2 ? 'v2 可稽核' : 'v1 簡化', title: v2 ? '月令旺相休囚死、藏干加權通根、透干，每一項分數都列出來' : '課程用的簡化計分法' })),
    el('div', { class: 'strength-body' }, blocks));
}

/** 大運一列（最多 8 步）；order 'hdmy' 時由右往左排（用版面方向，手機折成兩排也照順序） */
function renderDayunRow(p, current, order = 'ymdh') {
  return p.dayun && p.dayun.length
    ? el('div', { class: `dayun-row${order === 'hdmy' ? ' rtl' : ''}` }, p.dayun.slice(0, 8).map((d) => el('div', { class: `dayun${d === current ? ' current' : ''}` },
      el('span', { class: 'gz', text: d.gz }),
      `${Math.round(d.start_age)}歲`, el('br'), `${d.start_year}`,
      d === current && el('div', { text: '目前' }))))
    : el('p', { class: 'hint', text: '資料不足（性別未填，無法定大運方向）' });
}

/** 流年三格（bazi.liunian.YYYY 事實）；order 'hdmy' 時由右往左排 */
function renderLiunianRow(chart, order = 'ymdh') {
  const liunian = chart.facts.filter((f) => /^bazi\.liunian\.\d{4}$/.test(f.id)).slice(0, 3);
  const currentYear = (chart.facts.find((f) => f.id === 'bazi.liunian.current') || {}).value;
  return el('div', { class: `liunian-row${order === 'hdmy' ? ' rtl' : ''}` }, liunian.map((f) => {
    const year = f.id.slice(-4);
    const [gz, gods] = String(f.value).split('・');
    return el('div', { class: `liunian${gz === currentYear ? ' current' : ''}` },
      el('div', { class: 'y', text: `${year}${gz === currentYear ? '・今年' : ''}` }),
      el('span', { class: 'gz', text: gz }), gods || '',
      f.note && el('div', { class: 'hint', text: f.note }));
  }));
}

/** 八字卡片；有 onOrder 就在標題旁放四柱排列切換鈕 */
function renderBazi(chart, { order = 'ymdh', onOrder = null } = {}) {
  const p = chart.payload || {};
  const current = currentDayun(chart);
  const strengthBlock = renderStrength(chart);
  return el('div', { class: 'card' },
    el('h3', { class: onOrder ? 'with-switch' : null }, '八字命盤', schoolTitle(chart.school), onOrder && pillarOrderSwitch(order, onOrder)),
    el('p', { class: 'subject', text: chart.subject }),
    renderPillars(p, { chart, order }),
    warningsBlock(chart.warnings),
    renderBaziKv(chart, current, strengthBlock),
    strengthBlock,
    el('h3', { text: '大運' }),
    renderDayunRow(p, current, order),
    el('h3', { text: '流年' }),
    renderLiunianRow(chart, order),
    renderBaziDetail(chart, current, order),
  );
}

/** 黃曆（lunar-python 提供，文字為簡體照顯示）：有 almanac 才渲染 */
function renderAlmanac(a) {
  if (!nonEmpty(a)) return null;
  const tags = (list, cls) => hasItems(list) && el('div', { class: 'alm-tags' }, list.map((t) => el('span', { class: `stag ${cls}`, text: t })));
  const row = (label, node) => node ? el('div', { class: 'drow' }, el('b', { text: label }), el('span', {}, node)) : null;
  const rows = [
    row('星宿', a.xiu && el('span', {}, a.xiu, a.xiu_luck && el('span', { class: `luck ${a.xiu_luck === '吉' ? 'good' : 'bad'}`, text: a.xiu_luck }))),
    row('建除', a.zhixing),
    row('彭祖', hasItems(a.pengzu) && a.pengzu.map((t) => el('div', { class: 'pengzu', text: t }))),
    row('宜', tags(a.day_yi, 'yi')),
    row('忌', tags(a.day_ji, 'ji')),
    row('吉神', tags(a.jishen, 'yi')),
    row('凶煞', tags(a.xiongsha, 'ji')),
    row('方位', nonEmpty(a.positions) && Object.entries(a.positions).map(([k, v]) => el('span', { class: 'pos' }, el('i', { text: k }), v))),
    row('胎息', a.taixi), row('身宮', a.shengong), row('命宮', a.mingong),
  ].filter(Boolean);
  if (!rows.length) return null;
  return [
    el('h4', { class: 'dtitle' }, '黃曆', el('small', { class: 'hint', text: '（lunar-python 提供）' })),
    el('div', { class: 'dkv almanac' }, rows),
    a.source && el('p', { class: 'hint source', text: `來源：${a.source}` }),
  ];
}

/**
 * 詳細盤面：農曆／節氣／起運、四柱加列、地支關係、神煞總表、大運×流年、流月、稱骨、黃曆。
 * 每一塊都只在資料存在時才渲染，缺欄位就整塊不顯示（後端欄位可能逐步加上）。
 * 放在同一張 .card 內，匯出 PNG 與列印自然包含。
 */
function renderBaziDetail(chart, currentDayunObj, pillarOrder = 'ymdh') {
  const p = chart.payload || {};
  const blocks = [];
  const h4 = (text) => el('h4', { class: 'dtitle', text });
  const godPair = (o) => [o.stem_god, o.branch_god].filter(Boolean).join('／');

  // 1. 基本：農曆、節氣、起運、胎元、命宮
  const basics = [];
  const row = (label, value, factId) => value && basics.push(el('div', { class: 'drow' }, el('b', { text: label }, factId && schoolMark(chart, factId)), el('span', { text: value })));
  row('農曆', p.lunar && p.lunar.text, 'bazi.lunar');
  if (p.terms && (p.terms.prev || p.terms.next)) {
    const t = (x) => x && x.name ? `${x.name} ${shortTime(x.time)}`.trim() : null;
    row('節氣', [t(p.terms.prev), t(p.terms.next)].filter(Boolean).join(' ～ '), 'bazi.terms');
  }
  row('起運', p.qiyun && p.qiyun.text, 'bazi.qiyun');
  row('胎元', gzNayin(p.taiyuan), 'bazi.taiyuan');
  row('命宮', gzNayin(p.minggong), 'bazi.minggong');
  if (basics.length) blocks.push(h4('基本'), el('div', { class: 'dkv' }, basics));

  // 2. 四柱加列：納音、空亡、十二長生、神煞（四欄對應上面四柱的左右順序）
  const order = pillarNames(pillarOrder);
  const byName = Object.fromEntries((p.pillars || []).map((x) => [x.name, x]));
  const extRows = [
    ['納音', (x) => x.nayin, 'nayin'],
    ['空亡', (x) => x.kongwang, 'kongwang'],
    ['長生', (x) => x.changsheng, 'changsheng'],
    ['神煞', (x) => hasItems(x.shensha) ? x.shensha.map((s) => el('span', { class: 'stag', text: s })) : null, null],
  ].filter(([, get]) => order.some((n) => byName[n] && get(byName[n])));
  if (extRows.length) {
    blocks.push(h4('四柱'), el('div', { class: 'tscroll' }, el('table', { class: 'dtable pillar-ext' },
      el('thead', {}, el('tr', {}, el('th', { text: '' }), order.map((n) => el('th', { class: n === '日柱' ? 'day' : '', text: n.slice(0, 1) })))),
      el('tbody', {}, extRows.map(([label, get, prefix]) => el('tr', {},
        el('th', { text: label }, label === '神煞' && schoolMark(chart, 'bazi.shensha')),
        order.map((n) => {
          const x = byName[n]; const v = x ? get(x) : null;
          return el('td', { class: n === '日柱' ? 'day' : '' }, v == null ? '—' : v, prefix && schoolMark(chart, `bazi.${prefix}.${PILLAR_KEY[n]}`));
        })))))));
  }

  // 3. 地支關係：合／會＝金，沖／刑／害／破＝硃砂
  if (hasItems(p.relations)) {
    blocks.push(h4('刑沖合會'), el('ul', { class: 'drel' }, p.relations.map((r) => el('li', {},
      r.kind && el('span', { class: `kind kind-${r.kind}`, text: r.kind }),
      el('span', { text: r.text || '' }),
      hasItems(r.pillars) && el('small', { class: 'hint', text: `（${r.pillars.join('・')}）` })))));
  }

  // 4. 神煞總表
  if (hasItems(p.shensha)) {
    blocks.push(el('h4', { class: 'dtitle' }, '神煞', schoolMark(chart, 'bazi.shensha')), el('div', { class: 'tscroll' }, el('table', { class: 'dtable shensha-table' },
      el('thead', {}, el('tr', {}, ['名稱', '落點', '依據'].map((t) => el('th', { text: t })))),
      el('tbody', {}, p.shensha.map((s) => el('tr', {},
        el('td', { class: 'name', text: s.name || '' }), el('td', { text: s.where || '' }), el('td', { class: 'basis', text: s.basis || '' })))))));
  }

  // 5. 大運 × 流年：每個大運一欄，欄下縱列 10 個流年；目前大運欄與今年高亮；時日月年排法時大運由右往左
  const thisYear = (p.liuyue && p.liuyue.year) || (chart.cast_at ? Number(String(chart.cast_at).slice(0, 4)) : new Date().getFullYear());
  if (hasItems(p.dayun)) {
    const dayun = p.dayun.slice(0, 10);
    const rows = Math.max(0, ...dayun.map((d) => (d.liunian || []).length));
    const isCur = (d) => d === currentDayunObj;
    const age = (d) => d.start_age != null && d.end_age != null ? `${Math.round(d.start_age)}–${Math.round(d.end_age)} 歲` : (d.start_age != null ? `${Math.round(d.start_age)} 歲起` : '');
    blocks.push(h4('大運・流年'), el('div', { class: `tscroll${pillarOrder === 'hdmy' ? ' rtl' : ''}` }, el('table', { class: 'dtable dl-table', style: `--cols:${dayun.length}` },
      el('thead', {}, el('tr', {}, dayun.map((d) => el('th', { class: isCur(d) ? 'current' : '' },
        el('div', { class: 'gz', text: d.gz || '' }),
        el('div', { class: 'age', text: age(d) }),
        godPair(d) && el('div', { class: 'gods', text: godPair(d) }),
        d.changsheng && el('div', { class: 'cs', text: d.changsheng }),
        hasItems(d.shensha) && el('div', { class: 'tags' }, d.shensha.map((s) => el('span', { class: 'stag', text: s }))),
        isCur(d) && el('div', { class: 'now', text: '目前' }))))),
      rows > 0 && el('tbody', {}, Array.from({ length: rows }, (_, i) => el('tr', {}, dayun.map((d) => {
        const y = (d.liunian || [])[i];
        if (!y) return el('td', { class: isCur(d) ? 'cur-col' : '' });
        const cur = y.year === thisYear;
        return el('td', { class: `${isCur(d) ? 'cur-col' : ''}${cur ? ' cur-year' : ''}` },
          el('span', { class: 'y', text: y.year ?? '' }), el('span', { class: 'gz', text: y.gz || '' }),
          el('span', { class: 'gods', text: godPair(y) }));
      }))))),
    ), hasItems(dayun) && el('p', { class: 'scroll-hint', text: '← 表格可左右滑動 →' }));
  }

  // 6. 流月（時日月年排法時由右往左）
  if (p.liuyue && hasItems(p.liuyue.months)) {
    blocks.push(h4(`流月${p.liuyue.year ? `・${p.liuyue.year}` : ''}`), el('div', { class: `liuyue${pillarOrder === 'hdmy' ? ' rtl' : ''}` }, p.liuyue.months.map((m) => el('div', { class: 'ly' },
      el('div', { class: 'term', text: m.term || '' }), el('div', { class: 'gz', text: m.gz || '' }), el('div', { class: 'gods', text: godPair(m) })))));
  }

  // 7. 稱骨
  const c = p.chenggu;
  if (nonEmpty(c) && (c.text || c.verse || c.total_qian != null)) {
    const parts = nonEmpty(c.parts) ? [['年', c.parts.year], ['月', c.parts.month], ['日', c.parts.day], ['時', c.parts.hour]].filter(([, v]) => v != null) : [];
    const verse = String(c.verse || '').replace(/([。！？；])/g, '$1\n').split('\n').map((s) => s.trim()).filter(Boolean);
    blocks.push(el('h4', { class: 'dtitle' }, '稱骨', schoolMark(chart, 'bazi.chenggu')), el('div', { class: 'chenggu' },
      el('div', { class: 'weight', text: c.text || `${c.total_qian} 錢` }),
      parts.length > 0 && el('div', { class: 'parts' }, parts.map(([k, v]) => el('span', {}, el('b', { text: k }), `${v} 錢`))),
      verse.length > 0 && el('div', { class: 'verse' }, verse.map((line) => el('div', { text: line }))),
      c.note && el('div', { class: 'hint', text: c.note })));
  }

  // 8. 黃曆（可選）
  const alm = renderAlmanac(p.almanac);
  if (alm) blocks.push(...alm.filter(Boolean));

  if (!blocks.length) return null;
  return el('details', { class: 'detail', open: true }, el('summary', { text: '詳細盤面' }), el('div', { class: 'detail-body' }, blocks));
}

// ------------------------------------------------------------------ 紫微
// 十二宮固定位置（4×4，行/列從 1 起算）
const ZIWEI_POS = { 巳: [1, 1], 午: [1, 2], 未: [1, 3], 申: [1, 4], 辰: [2, 1], 酉: [2, 4], 卯: [3, 1], 戌: [3, 4], 寅: [4, 1], 丑: [4, 2], 子: [4, 3], 亥: [4, 4] };
// 廟旺利陷的顏色分組：廟旺＝綠、陷不＝硃砂、其餘灰
const BRIGHT_CLASS = { 廟: 'good', 旺: 'good', 陷: 'bad', 不: 'bad' };

/** 四化標籤有流派歧見時（ziwei.hua.化X 的 alternatives）：{化科: "庚壬年天府化科：天府（在財帛宮）"} */
function huaAltTitles(chart) {
  const out = {};
  for (const f of (chart && chart.facts) || []) {
    const m = f && typeof f.id === 'string' && f.id.match(/^ziwei\.hua\.(化[祿權科忌])$/);
    if (m && Array.isArray(f.alternatives) && f.alternatives.length) out[m[1]] = `流派歧見\n${f.alternatives.map((a) => `${a.label || a.option || ''}：${a.value ?? ''}`).join('\n')}`;
  }
  return out;
}

/** 星名＋廟旺（可選，右上角小字）＋生年四化角標（實心）＋自化（空心「自忌」）＋對宮化入（虛線「入祿」）。
 *  zi：{ self: 本宮的 self_hua, inward: inward_hua, from: 對宮宮名 }，沒給就不畫自化 */
function starWithHua(star, hua, huaAlts, brightness, zi = null) {
  const h = hua && hua[star];
  const alt = h && huaAlts && huaAlts[h];
  const b = brightness && brightness[star];
  const sh = zi && zi.self && zi.self[star];
  const ih = zi && zi.inward && zi.inward[star];
  return el('span', {}, star,
    b && el('sup', { class: `bri ${BRIGHT_CLASS[b] || 'mid'}`, text: b, title: `廟旺：${b}` }),
    h && el('span', { class: `hua hua-${h.replace('化', '')}${alt ? ' alt' : ''}`, text: h.replace('化', ''), title: alt || null }),
    sh && el('span', { class: `zihua zh-${sh.replace('化', '')}`, text: `自${sh.replace('化', '')}`, title: `${star}自${sh}：本宮宮干化出、落在本宮（離心自化，飛星派）` }),
    ih && el('span', { class: `zihua in zh-${ih.replace('化', '')}`, text: `入${ih.replace('化', '')}`, title: `${star}${ih}：對宮${zi.from || ''}的宮干化入（向心自化，飛星派）` }));
}

function renderPalace(p, lifeBranch, chart, { compact = false } = {}) {
  const [row, col] = ZIWEI_POS[p.branch] || [1, 1];
  const huaAlts = huaAltTitles(chart);
  const isLife = p.branch === lifeBranch;
  const bright = nonEmpty(p.brightness) ? p.brightness : null;
  const oppBranch = BRANCHES12[(BRANCHES12.indexOf(p.branch) + 6) % 12];
  const opp = ((chart && chart.payload && chart.payload.palaces) || []).find((x) => x.branch === oppBranch);
  const zi = { self: p.self_hua, inward: p.inward_hua, from: opp ? `${opp.name}（${opp.stem || ''}干）` : '' };
  const star = (s) => starWithHua(s, p.hua, huaAlts, bright, zi);
  const adj = Array.isArray(p.adjective_stars) ? p.adjective_stars.filter(Boolean) : [];
  const shown = adj.slice(0, 4), rest = adj.slice(4);
  return el('div', { class: `palace${isLife ? ' life' : ''}`, style: `grid-row:${row};grid-column:${col}` },
    el('div', { class: 'p-head' },
      el('span', { class: 'p-name', text: p.name }, schoolMark(chart, isLife ? ['ziwei.life_palace', `ziwei.palace.${p.name}`] : `ziwei.palace.${p.name}`)),
      el('span', { class: 'p-gz', text: p.gz || `${p.stem || ''}${p.branch}` })),
    el('div', { class: 'major' }, (p.major && p.major.length) ? p.major.map(star) : el('span', { class: 'empty-star', text: '空宮' })),
    Array.isArray(p.lucky) && p.lucky.length > 0 && el('div', { class: 'star-row lucky' }, p.lucky.map(star)),
    Array.isArray(p.unlucky) && p.unlucky.length > 0 && el('div', { class: 'star-row unlucky' }, p.unlucky.map(star)),
    Array.isArray(p.other) && p.other.length > 0 && el('div', { class: 'star-row other' }, p.other.map(star)),
    !compact && shown.length > 0 && el('div', { class: 'p-adj', title: adj.join('、') },
      shown.map((s) => el('span', { text: s })), rest.length > 0 && el('span', { class: 'more', text: `+${rest.length}` })),
    (p.changsheng || p.boshi) && el('div', { class: 'p-tags' },
      p.changsheng && el('span', { class: 'ptag cs', text: p.changsheng, title: '十二長生' }),
      p.boshi && el('span', { class: 'ptag bs', text: p.boshi, title: '博士十二神' })),
    el('div', { class: 'p-foot' },
      el('span', { text: p.daxian ? `${p.daxian[0]}–${p.daxian[1]}` : '' }),
      (p.is_body || p.is_laiyin) && el('span', { class: 'p-marks' },
        p.is_laiyin && el('span', { class: 'laiyin-mark', text: '來因', title: LAIYIN_TITLE }),
        p.is_body && el('span', { class: 'body-mark', text: '身' }))),
  );
}
const LAIYIN_TITLE = '來因宮：宮干與生年天干相同的一宮（欽天四化／北派的說法；子、丑兩宮不取）';

/** x-iztro 格局膠囊：名稱＋宮位；破格加刪除線 */
function renderPatterns(enrich) {
  if (!nonEmpty(enrich) || !hasItems(enrich.patterns)) return null;
  return el('div', { class: 'patterns' },
    el('span', { class: 'lbl', text: '格局（x-iztro）', title: enrich.source || '' }),
    enrich.patterns.filter((pt) => pt && pt.name).map((pt) => el('span', {
      class: `ptn${pt.broken ? ' broken' : ''}`,
      title: `${pt.broken ? '破格' : '成格'}${hasItems(pt.stars) ? '：' + pt.stars.join('、') : ''}`,
    }, pt.name, pt.palace && el('small', { text: pt.palace }))));
}

/** 四化四顆：星名＋色標＋落宮 */
function sihuaTags(o) {
  if (!hasItems(o.sihua)) return null;
  return el('div', { class: 'sihua' }, o.sihua.map((h) => {
    const s = String(h); const k = s.slice(-2); const key = s.slice(-1); const star = s.slice(0, -2);
    const land = o.sihua_landing && o.sihua_landing[k];
    return el('span', { class: 'sh' }, star || s, el('span', { class: `hua hua-${key}`, text: key }), land && el('small', { text: land }));
  }));
}

/** 歲前／將前十二神兩列（12 個支→神） */
function renderTwelveGods(ln) {
  const rows = [['歲前', ln.suiqian], ['將前', ln.jiangqian]].filter(([, m]) => nonEmpty(m));
  if (!rows.length) return null;
  return el('div', { class: 'ln-gods' }, rows.map(([label, map]) => el('div', { class: 'gods-row' },
    el('b', { text: label }),
    el('div', { class: 'gods-cells' }, (BRANCHES12.every((b) => b in map) ? BRANCHES12 : Object.keys(map)).map((b) => el('span', { class: 'g' }, el('i', { text: b }), map[b] || ''))))));
}

/** 一張流年卡；interactive 時點卡片展開歲前／將前 */
function renderLiunianCard(ln, thisYear, { interactive = true, godsOpen = false } = {}) {
  const cur = ln.current === true || ln.year === thisYear;
  const gods = renderTwelveGods(ln);
  if (gods) gods.hidden = !godsOpen;
  const card = el('div', { class: `ln${cur ? ' current' : ''}${gods && interactive ? ' clickable' : ''}`, role: gods && interactive ? 'button' : null, tabindex: gods && interactive ? '0' : null },
    el('div', { class: 'ln-head' }, el('span', { class: 'y', text: `${ln.year ?? ''}${cur ? '・今年' : ''}` }), ln.age != null && el('span', { class: 'age', text: `${ln.age} 歲` })),
    el('div', { class: 'gz', text: ln.gz || '' }),
    ln.taisui_palace && el('div', { class: 'tai', text: `太歲入${ln.taisui_palace}${ln.branch ? '（' + ln.branch + '）' : ''}` }),
    sihuaTags(ln),
    nonEmpty(ln.flow_stars) && el('div', { class: 'flow' }, Object.entries(ln.flow_stars).map(([k, v]) => el('span', {}, el('i', { text: k.replace(/^流/, '') }), v))),
    gods);
  if (gods && interactive) {
    const toggle = () => { gods.hidden = !gods.hidden; card.classList.toggle('open', !gods.hidden); };
    card.addEventListener('click', toggle);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  }
  return card;
}

const daxianAges = (dx) => hasItems(dx.ages) ? `${dx.ages[0]}–${dx.ages[1]} 歲` : '';
const daxianYears = (dx) => hasItems(dx.years) ? `${dx.years[0]}–${dx.years[1]}` : '';
const daxianTitle = (dx) => `${dx.palace || ''} ${dx.gz || ''}大限 ${daxianAges(dx)} ${daxianYears(dx)}\n大限四化（${dx.stem || ''}干）\n${(dx.sihua || []).map((h) => `${h}${dx.sihua_landing && dx.sihua_landing[String(h).slice(-2)] ? ' → ' + dx.sihua_landing[String(h).slice(-2)] : ''}`).join('\n')}`.trim();

/** 大限 → 流年面板：12 個大限膠囊（點一個展開 10 個流年卡；流年卡再點開歲前／將前） */
function renderLuckPanel(luck, { year = null } = {}) {
  if (!nonEmpty(luck) || !hasItems(luck.daxian)) return null;
  const thisYear = year || new Date().getFullYear();
  const lnArea = el('div', { class: 'ln-area' });
  const row = el('div', { class: 'dx-row' });
  let active = null;
  const show = (dx, btn) => {
    if (active) { active.classList.remove('open'); active.setAttribute('aria-expanded', 'false'); }
    active = btn; btn.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
    clear(lnArea).append(
      el('div', { class: 'dx-detail' },
        el('b', { text: `${dx.palace || ''}・${dx.gz || ''}大限` }), el('span', { class: 'hint', text: `${daxianAges(dx)}　${daxianYears(dx)}${dx.changsheng ? '　' + dx.changsheng : ''}` }),
        hasItems(dx.sihua) && el('span', { class: 'lbl', text: `大限四化（${dx.stem || ''}干）` }), sihuaTags(dx)),
      el('div', { class: 'ln-grid' }, (dx.liunian || []).map((ln) => renderLiunianCard(ln, thisYear))),
    );
  };
  let first = null, cur = null;
  for (const dx of luck.daxian) {
    const btn = el('button', { type: 'button', class: `dx${dx.current ? ' current' : ''}`, title: daxianTitle(dx), 'aria-expanded': 'false' },
      el('span', { class: 'pal', text: dx.palace || '' }),
      el('span', { class: 'gz', text: dx.gz || '' }),
      el('span', { class: 'age', text: daxianAges(dx).replace(' 歲', '') }),
      dx.changsheng && el('span', { class: 'cs', text: dx.changsheng }));
    btn.addEventListener('click', () => show(dx, btn));
    row.append(btn);
    first ??= [dx, btn];
    if (dx.current && !cur) cur = [dx, btn];
  }
  const def = cur || first;
  if (def) show(def[0], def[1]);
  const meta = [luck.forward === true ? '順行' : luck.forward === false ? '逆行' : null, luck.start_age != null ? `${luck.start_age} 歲起第一大限` : null, luck.age_now != null ? `今年虛歲 ${luck.age_now}` : null].filter(Boolean).join('・');
  return el('div', { class: 'luck' },
    el('h4', { class: 'dtitle' }, '大限 → 流年', meta && el('small', { class: 'hint', text: meta })),
    row, lnArea,
    el('p', { class: 'hint', text: '點大限看十個流年；點流年卡看歲前／將前十二神。' }));
}

/** 報告用：目前大限＋今年流年（不可互動、十二神直接展開） */
function renderLuckNow(luck, { year = null } = {}) {
  if (!nonEmpty(luck) || !hasItems(luck.daxian)) return null;
  const thisYear = year || new Date().getFullYear();
  const dx = luck.daxian.find((d) => d.current) || luck.daxian.find((d) => (d.liunian || []).some((l) => l.year === thisYear)) || null;
  if (!dx) return null;
  const ln = (dx.liunian || []).find((l) => l.current === true) || (dx.liunian || []).find((l) => l.year === thisYear) || null;
  return el('div', { class: 'luck luck-now' },
    el('div', { class: 'dx-detail' },
      el('b', { text: `目前大限：${dx.palace || ''}・${dx.gz || ''}` }), el('span', { class: 'hint', text: `${daxianAges(dx)}　${daxianYears(dx)}${dx.changsheng ? '　' + dx.changsheng : ''}` }),
      hasItems(dx.sihua) && el('span', { class: 'lbl', text: `大限四化（${dx.stem || ''}干）` }), sihuaTags(dx)),
    ln && el('div', { class: 'ln-grid one' }, renderLiunianCard(ln, thisYear, { interactive: false, godsOpen: true })));
}

/** 紫微 4×4 盤面（含中央資訊區）；compact 時不列雜曜 */
function renderZiweiGrid(chart, { compact = false } = {}) {
  const p = chart.payload || {};
  const lunar = p.lunar || {};
  const bodyPalace = (p.palaces || []).find((x) => x.is_body);
  const laiyin = (p.palaces || []).find((x) => x.is_laiyin);
  const cur = chart.facts.find((f) => f.id === 'ziwei.daxian.current');
  const row = (...pairs) => el('div', { class: 'row' }, pairs.filter(([, v]) => v != null && v !== '').map(([k, v, id]) => el('span', {}, el('b', { text: k }, id && schoolMark(chart, id)), v)));
  const huaAlts = huaAltTitles(chart);
  const huaTag = (h) => el('span', { class: `hua hua-${h}${huaAlts['化' + h] ? ' alt' : ''}`, text: h, title: huaAlts['化' + h] || null });
  return el('div', { class: 'ziwei-wrap' }, el('div', { class: `ziwei-grid${compact ? ' compact' : ''}` },
    (p.palaces || []).map((pl) => renderPalace(pl, p.life_branch, chart, { compact })),
    el('div', { class: 'ziwei-center' },
      el('div', { class: 'who', text: (chart.birth && chart.birth.name) || '命主' }),
      row(['農曆', lunar.year_gz ? `${lunar.year_gz}年${lunar.is_leap ? '閏' : ''}${lunar.raw_month ?? lunar.month}月${lunar.day}日${p.hour_branch ? ' ' + p.hour_branch + '時' : ''}` : null, 'ziwei.lunar']),
      row(['五行局', p.five_class, 'ziwei.five_class'], ['虛歲', p.age]),
      row(['命主', p.soul_star, 'ziwei.soul_star'], ['身主', p.body_star, 'ziwei.body_star']),
      row(['命宮', p.life_branch, 'ziwei.life_palace'], ['身宮', bodyPalace ? `${bodyPalace.name}（${p.body_branch}）` : p.body_branch, 'ziwei.body_palace']),
      laiyin && row(['來因宮', `${laiyin.name}（${laiyin.gz || laiyin.stem + laiyin.branch}）`, 'ziwei.laiyin_palace']),
      cur && row(['目前大限', cur.value, 'ziwei.daxian.current']),
      el('div', { class: 'hint' }, huaTag('祿'), ' ', huaTag('權'), ' ', huaTag('科'), ' ', huaTag('忌'), ' 生年四化', schoolMark(chart, ['ziwei.hua.化祿', 'ziwei.hua.化權', 'ziwei.hua.化科', 'ziwei.hua.化忌']), '・', el('span', { class: 'lucky', text: '吉星' }), '・', el('span', { class: 'unlucky', text: '煞星' })),
      renderPatterns(p.enrich),
    ),
  ));
}

/** 盤面標示說明：框線顏色分派別（各派通用／三合派／飛星派），字色是祿權科忌。範例用的就是盤上同一套樣式 */
function renderZiweiLegend() {
  const tag = (cls, text) => el('span', { class: cls, text });
  const row = (school, cls, ...items) => el('div', { class: `zl-row ${cls}` }, el('b', { text: school }), el('span', { class: 'zl-items' }, items));
  const item = (sample, text) => el('span', { class: 'zl-item' }, sample, text);
  return el('div', { class: 'ziwei-legend' },
    row('各派通用', 'common',
      item([tag('hua hua-祿', '祿'), tag('hua hua-權', '權'), tag('hua hua-科', '科'), tag('hua hua-忌', '忌')], '生年四化（實心色塊）'),
      item(tag('body-mark', '身'), '身宮'),
      item(null, '宮干、主星、吉星、煞星、大限四化、流年四化')),
    row('三合派', 'sanhe',
      item(el('sup', { class: 'bri good', text: '廟' }), '廟旺（星名右上小字）'),
      item(tag('ptn', '祿馬交馳'), '格局（x-iztro）'),
      item(null, '大限→流年的流曜、歲前／將前')),
    row('飛星派', 'feixing',
      item(tag('laiyin-mark', '來因'), '來因宮：宮干＝生年天干'),
      item(tag('zihua zh-忌', '自忌'), '自化：本宮宮干化本宮的星'),
      item(tag('zihua in zh-祿', '入祿'), '對宮化入：對宮宮干化本宮的星')),
    row('流派設定', 'school',
      item(tag('school-mark', '派'), '換一派這格會不同（滑過去看另一派）')),
    el('p', { class: 'zl-note', text: '紫色框＝飛星派才用的標示，三合派一般不論；四化的顏色（綠祿、黃權、藍科、紅忌）在哪一派都一樣。' }));
}

function renderZiwei(chart) {
  const p = chart.payload || {};
  const thisYear = chart.cast_at ? Number(String(chart.cast_at).slice(0, 4)) : null;
  return el('div', { class: 'card' },
    el('h3', {}, '紫微斗數命盤', schoolTitle(chart.school)),
    el('p', { class: 'subject', text: chart.subject }),
    renderZiweiGrid(chart),
    renderZiweiLegend(),
    el('p', { class: 'scroll-hint', text: '命盤可左右滑動' }),
    warningsBlock(chart.warnings),
    renderLuckPanel(p.luck, { year: thisYear }),
    ('luck' in p && p.luck == null) && el('p', { class: 'hint', text: '大限 → 流年：需要性別才能定大限方向，請在出生資料填性別。' }),
  );
}

// ------------------------------------------------------------------ 姓名學
const XM_LUCK_CLASS = { 吉: 'ji', 半吉: 'banji', 凶: 'xiong' };
const XM_BAZI_CLASS = { 喜用: 'fav', 忌: 'avoid', 閒: 'idle' };

/** 姓名學盤面：每個字的筆畫 → 五格 → 三才與三運 → 八字配合；筆畫怎麼算的可展開。bare：報告用，不帶標題列 */
function renderXingming(chart, { bare = false } = {}) {
  const p = chart.payload || {};
  const fact = (id) => (chart.facts || []).find((f) => f.id === id) || {};
  const chars = el('div', { class: 'xm-chars' }, (p.chars || []).map((c, i) => el('div', { class: `xm-char ${c.role === '姓' ? 'sur' : ''}`, title: c.how },
    el('span', { class: 'xm-glyph', text: c.char }),
    el('span', { class: 'xm-role', text: c.role }),
    el('span', { class: 'xm-strokes' }, `${c.strokes} 畫`, schoolMark(chart, `xingming.char.${i + 1}`)))));
  const grids = el('div', { class: 'xm-grids' }, (p.grids || []).map((g) => el('div', { class: `xm-grid g-${g.id}`, title: g.formula },
    el('b', {}, g.name, schoolMark(chart, `xingming.ge.${g.id}`)),
    el('span', { class: 'xm-num', text: g.shuli !== g.number ? `${g.number}→${g.shuli}` : String(g.number) }),
    el('span', { class: 'xm-elem', text: `${g.element}・${g.yinyang}` }),
    el('span', {},
      el('span', { class: `xm-luck ${XM_LUCK_CLASS[g.luck] || ''}`, text: g.luck }),
      g.bazi && el('span', { class: `xm-bazi ${XM_BAZI_CLASS[g.bazi] || ''}`, text: g.bazi, title: '這一格的五行對八字喜用' })),
    el('small', { class: 'xm-role-note', text: (g.role || '').split('：')[0] }))));
  const rel = p.relations || {};
  const kv = (label, value, factId) => el('div', {}, el('b', { text: label }, factId && schoolMark(chart, factId)), el('span', { text: value ?? '—' }));
  const bz = p.bazi || {};
  const how = el('details', { class: 'xm-how', open: bare },
    el('summary', { text: '筆畫與五格怎麼算的' }),
    el('ul', {},
      (p.chars || []).map((c) => el('li', {}, el('b', { text: `${c.char}（${c.role}）${c.strokes} 畫` }), '：', c.how)),
      (p.grids || []).map((g) => el('li', {}, el('b', { text: `${g.name} ${g.number}` }), '：', g.formula, '；', g.role))),
    p.split_note && el('p', { class: 'hint', text: p.split_note }),
    el('p', { class: 'hint', text: fact('xingming.ge.ren').how || '' }));
  return el('div', { class: 'card xingming' },
    !bare && el('h3', {}, '姓名學', schoolTitle(chart.school)),
    !bare && el('p', { class: 'subject', text: chart.subject }),
    warningsBlock(chart.warnings),
    chars,
    grids,
    el('div', { class: 'kv' },
      kv('三才', p.sancai ? `${p.sancai}（天・人・地）` : null, 'xingming.sancai'),
      ['成功運', '基礎運', '社交運'].map((k, i) => rel[k] && kv(k, `${rel[k].kind}・${rel[k].text}`, `xingming.yun.${['success', 'base', 'social'][i]}`)),
      kv('八字喜用', bz.favourable ? `${bz.favourable.join('、')}（忌 ${(bz.avoid || []).join('、') || '無'}）` : null, 'xingming.bazi.favourable'),
      kv('人格對八字', fact('xingming.bazi.link').value, 'xingming.bazi.link')),
    how);
}

// ------------------------------------------------------------------ 小六壬（12-2 加映）
const XL_LUCK_CLASS = { 吉: 'ji', 凶: 'xiong' };

/** 小六壬盤面：六宮一排，標出月上、日上、時上各落哪一宮 → 三步怎麼數的 → 本課、三宮走勢、宜忌。bare：報告用，不帶標題列 */
function renderXiaoliuren(chart, { bare = false } = {}) {
  const p = chart.payload || {};
  const fact = (id) => (chart.facts || []).find((f) => f.id === id) || {};
  const steps = p.steps || [];
  const marks = {};                                  // 宮名 → ['月', '日', '時']
  for (const s of steps) (marks[s.palace] ??= []).push(String(s.label || '').slice(0, 1));
  const palaces = el('div', { class: 'xl-palaces' }, (p.palaces || []).map((g) => el('div', {
    class: `xl-palace ${XL_LUCK_CLASS[g.luck] || ''}${g.name === p.result ? ' result' : ''}${marks[g.name] ? ' landed' : ''}`,
    title: `${g.name}：${g.omen}；${g.meaning}`,
  },
    el('span', { class: 'xl-name', text: g.name }),
    el('span', { class: `xl-luck ${XL_LUCK_CLASS[g.luck] || ''}`, text: g.luck }),
    el('small', { class: 'xl-attr', text: `${g.element}・${g.direction}・${g.god}` }),
    el('span', { class: 'xl-marks' }, (marks[g.name] || []).map((m) => el('span', { class: 'xl-mark', text: m, title: `${m}上落在${g.name}` }))))));
  const stepRow = (id) => {
    const f = fact(id);
    return f.id && el('li', {}, el('b', {}, f.label, schoolMark(chart, id)), el('span', { class: 'xl-val', text: f.value }), f.note && el('small', { text: f.note }));
  };
  const kv = (label, id, withNote = false) => { const f = fact(id); return f.id && el('div', {}, el('b', { text: label }, schoolMark(chart, id)), el('span', { text: f.value + (withNote && f.note ? `（${f.note}）` : ''), title: f.note || null })); };
  const res = fact('xiaoliuren.result');
  const how = el('details', { class: 'xm-how xl-how', open: bare },
    el('summary', { text: '每一步怎麼數的' }),
    el('ul', {}, ['xiaoliuren.hour', 'xiaoliuren.lunar', 'xiaoliuren.step.month', 'xiaoliuren.step.day', 'xiaoliuren.step.hour', 'xiaoliuren.result', 'xiaoliuren.path']
      .map((id) => fact(id)).filter((f) => f.id && f.how).map((f) => el('li', {}, el('b', { text: f.label }), '：',
        f.how.startsWith(f.label + '：') ? f.how.slice(f.label.length + 1) : f.how))));   // how 開頭已寫標題的，不要印兩次
  return el('div', { class: 'card xiaoliuren' },
    !bare && el('h3', {}, '小六壬', schoolTitle(chart.school)),
    !bare && el('p', { class: 'subject', text: chart.subject }),
    warningsBlock(chart.warnings),
    palaces,
    el('div', { class: 'kv' }, kv('起課時刻', 'xiaoliuren.moment'), kv('時辰', 'xiaoliuren.hour', true), kv('農曆月日', 'xiaoliuren.lunar', true)),
    el('ol', { class: 'xl-steps' }, stepRow('xiaoliuren.step.month'), stepRow('xiaoliuren.step.day'), stepRow('xiaoliuren.step.hour')),
    el('div', { class: `xl-result ${XL_LUCK_CLASS[p.luck] || ''}` },
      el('b', {}, '本課', schoolMark(chart, 'xiaoliuren.result')), el('span', { class: 'xl-res', text: res.value || '—' }), res.note && el('small', { text: res.note })),
    el('div', { class: 'kv' }, kv('三宮走勢', 'xiaoliuren.path'), kv('宜忌', 'xiaoliuren.advice'),
      hasItems(p.candidates) && kv('十二時辰候選', 'xiaoliuren.candidates')),
    how);
}

// ------------------------------------------------------------------ 大六壬（12-7）
/** 大六壬盤面：天地盤（地盤固定在外圈，格內是天盤上神與天將）→ 四課 → 三傳；起課每一步可展開。bare：報告用，不帶標題列 */
function renderLiuren(chart, { bare = false } = {}) {
  const p = chart.payload || {};
  const fact = (id) => (chart.facts || []).find((f) => f.id === id) || {};
  const yj = p.yuejiang || {};
  const chuan = Array.isArray(p.chuan) ? p.chuan : [];
  const chuanAt = {};
  chuan.forEach((c, i) => { (chuanAt[c.branch] = chuanAt[c.branch] || []).push('初中末'[i]); });
  const genTag = (g, good) => el('span', { class: `lr-gen ${good ? 'good' : 'bad'}`, text: g, title: good ? '吉將' : '凶將' });
  const head = (text, ids) => el('h4', { class: 'lr-head' }, text, schoolMark(chart, ids));
  const plate = el('div', { class: 'lr-plate' },
    (p.plate || []).map((x) => {
      const [row, col] = ZIWEI_POS[x.ground] || [1, 1];
      return el('div', { class: `lr-cell${chuanAt[x.sky] ? ' in-chuan' : ''}${x.general === '貴人' ? ' gui' : ''}${x.ground === p.occupy ? ' occupy' : ''}`,
        style: `grid-row:${row};grid-column:${col}`, title: `地盤${x.ground}上是${x.sky}，乘${x.general}` },
        genTag(x.general, x.good),
        el('span', { class: 'lr-sky', text: x.sky }),
        el('span', { class: 'lr-ground', text: `地${x.ground}${x.ground === p.occupy ? '・占時' : ''}` }),
        chuanAt[x.sky] && el('span', { class: 'lr-tag', text: `${chuanAt[x.sky].join('')}傳` }));
    }),
    el('div', { class: 'lr-center' },
      el('div', { class: 'who', text: (chart.birth && chart.birth.name) || '起課' }),
      el('div', {}, `${p.day_gz || ''}日・${yj.branch || ''}將（${yj.name || ''}）加${p.occupy || ''}時`),
      el('div', { class: 'lr-kind' }, p.kind || '', schoolMark(chart, 'liuren.kind')),
      el('div', { class: 'hint', text: p.men ? `九宗門第 ${p.men_no} 門「${p.men}」` : '' }),
      el('div', { class: 'lr-chuan-line', text: chuan.map((c) => c.branch).join('　') })));
  // 四課：傳統由右往左寫（第一課在最右）
  const courses = el('div', { class: 'lr-courses' }, (p.courses || []).slice().reverse().map((c) => el('div', { class: 'lr-course', title: `${c.name}：上神${c.upper}${c.upper_elem}、下${c.lower}${c.lower_elem}，${c.relation}` },
    genTag(c.general, c.good),
    el('span', { class: 'lr-up', text: c.upper }),
    el('span', { class: 'lr-lo', text: c.lower }),
    el('small', { text: c.name }),
    el('span', { class: `lr-rel${/剋|克|賊/.test(c.relation) ? ' ke' : ''}`, text: c.relation }))));
  const chuanRows = el('div', { class: 'lr-chuan' }, chuan.map((c) => el('div', { class: 'lr-chuan-row', title: c.why },
    el('b', { text: `${c.pos}（${c.role}）` }),
    el('span', { class: 'lr-cb', text: c.branch }),
    el('span', { class: 'lr-elem', text: c.elem }),
    genTag(c.general, c.good_general),
    el('span', { class: 'lr-lq', text: `${c.liuqin}（${c.relation}）` }),
    el('small', { class: 'lr-why', text: c.why }))));
  const kv = (label, value, id) => el('div', {}, el('b', { text: label }, id && schoolMark(chart, id)), el('span', { text: value ?? '—' }));
  const how = el('details', { class: 'xm-how', open: bare },
    el('summary', { text: '怎麼起課的（每一步）' }),
    el('ol', {}, (p.steps || []).map((s) => el('li', { text: s }))),
    el('p', { class: 'hint', text: fact('liuren.yuejiang').how || '' }),
    el('p', { class: 'hint', text: fact('liuren.kind').how || '' }),
    el('p', { class: 'hint', text: fact('liuren.guiren').how || '' }));
  return el('div', { class: 'card liuren' },
    !bare && el('h3', {}, '大六壬', schoolTitle(chart.school)),
    !bare && el('p', { class: 'subject', text: chart.subject }),
    warningsBlock(chart.warnings),
    el('div', { class: 'kv' },
      kv('起課時刻', fact('liuren.moment').value, 'liuren.moment'),
      kv('月將', fact('liuren.yuejiang').value, 'liuren.yuejiang'),
      kv('占時', fact('liuren.occupy').value, 'liuren.occupy'),
      kv('貴人', fact('liuren.guiren').value, 'liuren.guiren')),
    head('天地盤', 'liuren.plate'), plate,
    head('四課', ['liuren.ke.1', 'liuren.ke.2', 'liuren.ke.3', 'liuren.ke.4']), courses,
    head('三傳', ['liuren.chuan.chu', 'liuren.chuan.zhong', 'liuren.chuan.mo']), chuanRows,
    el('p', { class: 'hint', text: fact('liuren.moment').note || '' }),
    how);
}

// ------------------------------------------------------------------ 解讀查核（解讀、報告共用）
function renderChecks(checks) {
  if (!checks) return null;
  const names = { chart_check: '命盤對照', citation_check: '引用查核', boundary_check: '邊界查核', consistency_check: '一致性' };
  const entries = Object.entries(checks).filter(([k, v]) => k.endsWith('_check') && v && typeof v === 'object');
  const issues = entries.flatMap(([k, v]) => (v.issues || []).map((i) => ({ check: names[k] || k, ...i })));
  return el('div', { class: 'card' },
    el('div', { class: 'checks' },
      entries.map(([k, v]) => el('span', { class: `check ${v.ok ? 'ok' : 'bad'}`, text: `${v.ok ? '✓' : '✗'} ${names[k] || k}` })),
      el('span', { class: 'check-summary', text: checks.summary || (checks.passed ? '全部通過' : '有未通過項目') })),
    issues.length > 0 && el('ul', { class: 'issues' }, issues.map((i) => el('li', {},
      el('code', { text: i.check }), i.section ? `　段落「${i.section}」` : '', i.sentence ? `　句子：「${i.sentence}」` : '', i.rule ? `　規則：${i.rule}` : '',
      (!i.section && !i.sentence && !i.rule) ? '　' + JSON.stringify(i) : ''))));
}

// ------------------------------------------------------------------ 梅花易數
const MH_YAO = ['初', '二', '三', '四', '五', '上'];

/** 一個卦的六爻（上爻畫在最上面）。moving：本卦的動爻 1–6；roles：{upper:'體', lower:'用'}，標在上下卦旁 */
function mhHexagram(g, { moving = 0, roles = null, title = '' } = {}) {
  const lines = (g && Array.isArray(g.lines)) ? g.lines : [];
  const rows = [];
  for (let i = 5; i >= 0; i -= 1) {
    const yang = lines[i] === 1;
    const mv = moving === i + 1;
    rows.push(el('div', { class: `mh-line ${yang ? 'yang' : 'yin'}${mv ? ' moving' : ''}`, title: `${MH_YAO[i]}爻・${yang ? '陽' : '陰'}${mv ? '・動爻' : ''}` },
      yang ? el('span', { class: 'seg' }) : [el('span', { class: 'seg' }), el('span', { class: 'seg' })],
      mv && el('span', { class: 'mh-dot', text: '動' })));
  }
  const tri = (pos) => el('div', { class: 'mh-tri' }, rows.slice(pos === 'upper' ? 0 : 3, pos === 'upper' ? 3 : 6),
    roles && roles[pos] && el('span', { class: `mh-role ${roles[pos] === '體' ? 'ti' : 'yong'}`, text: roles[pos] }));
  return el('div', { class: 'mh-gua' },
    el('b', { class: 'mh-gua-title', text: title }),
    el('div', { class: 'mh-lines' }, tri('upper'), tri('lower')),
    el('span', { class: 'mh-gua-name', text: g ? g.name : '—' }),
    el('small', { class: 'mh-gua-sub', text: g ? `上${g.upper}下${g.lower}・第 ${g.num} 卦` : '' }));
}

/** 梅花易數盤面：起卦算式（可逐步驗算）→ 本卦／互卦／變卦 → 體用生剋 → 每一步怎麼算的。bare：報告用，不帶標題列 */
function renderMeihua(chart, { bare = false } = {}) {
  const p = chart.payload || {};
  const fact = (id) => (chart.facts || []).find((f) => f.id === id) || {};
  const val = (id) => fact(id).value || '—';
  const roles = p.yong_pos === '上卦' ? { upper: '用', lower: '體' } : { upper: '體', lower: '用' };
  const step = (label, ids, ...parts) => el('li', {}, el('b', { text: label }, schoolMark(chart, ids)), '：', ...parts);
  const steps = el('ol', { class: 'mh-steps' },
    step('起卦時間', 'meihua.lunar', val('meihua.lunar'), el('small', { class: 'mh-note', text: fact('meihua.lunar').note || '' })),
    step('上卦', ['meihua.sum.upper', 'meihua.upper'], fact('meihua.sum.upper').note || '', '；', fact('meihua.upper').note || '', ' → ', el('b', { class: 'mh-val', text: val('meihua.upper') })),
    step('下卦', ['meihua.sum.lower', 'meihua.lower'], fact('meihua.sum.lower').note || '', '；', fact('meihua.lower').note || '', ' → ', el('b', { class: 'mh-val', text: val('meihua.lower') })),
    step('動爻', 'meihua.moving', fact('meihua.moving').note || '', ' → ', el('b', { class: 'mh-val', text: val('meihua.moving') })));
  const guas = el('div', { class: 'mh-guas' },
    mhHexagram(p.ben, { moving: p.moving, roles, title: '本卦' }),
    mhHexagram(p.hu, { title: '互卦・過程' }),
    mhHexagram(p.bian, { title: '變卦・結局' }));
  const kv = (id) => el('div', {}, el('b', { text: fact(id).label || id }, schoolMark(chart, id)),
    el('span', { text: val(id) }), fact(id).note && el('small', { class: 'mh-note', text: fact(id).note }));
  const seen = new Set();
  const how = el('details', { class: 'mh-how', open: bare },
    el('summary', { text: '每一步怎麼算的' }),
    el('ul', {}, (chart.facts || []).filter((f) => f.how && !seen.has(f.how) && seen.add(f.how)).map((f) => el('li', {}, el('b', { text: f.label }), '：', f.how))));
  return el('div', { class: 'card meihua' },
    !bare && el('h3', {}, '梅花易數', schoolTitle(chart.school)),
    !bare && el('p', { class: 'subject', text: chart.subject }),
    warningsBlock(chart.warnings),
    steps,
    guas,
    el('div', { class: 'kv mh-kv' }, ['meihua.ti', 'meihua.yong', 'meihua.tiyong', 'meihua.tiyong.hu', 'meihua.tiyong.bian', 'meihua.liunian'].map(kv)),
    how);
}

// ------------------------------------------------------------------ 西洋占星（12-6）
const ASTRO_ASPECT_CLASS = { trine: 'harm', sextile: 'harm', square: 'hard', opposition: 'hard', conjunction: 'conj' };

/** 西洋占星本命盤：行星位置表（含上升、天頂）→ 十二宮 → 相位 → 怎麼算的。不畫星盤圓圖。bare：報告用，不帶標題列 */
function renderAstrology(chart, { bare = false } = {}) {
  const p = chart.payload || {};
  const fact = (id) => (chart.facts || []).find((f) => f.id === id) || {};
  const ang = p.angles;
  const houseLabel = (n) => (p.houses || []).find((h) => h.num === n)?.label || (n ? `第${n}宮` : '—');
  const planetRow = (x) => el('tr', { class: 'astro-planet', title: fact(`astro.planet.${x.key}`).note || '' },
    el('td', { class: 'name' }, x.name, schoolMark(chart, `astro.planet.${x.key}`)),
    el('td', { text: `${x.sign}座` }), el('td', { class: 'num', text: x.deg }), el('td', { class: 'num', text: `${Number(x.lon).toFixed(2)}°` }),
    el('td', { text: x.house ? houseLabel(x.house) : '—' }), el('td', { class: x.retrograde ? 'retro' : '', text: x.retrograde ? '℞ 逆行' : '' }));
  const angleRow = (key, label) => ang && el('tr', { class: 'astro-angle', title: fact(`astro.angle.${key}`).note || '' },
    el('td', { class: 'name', text: label }), el('td', { text: `${ang[key].sign}座` }), el('td', { class: 'num', text: ang[key].deg }),
    el('td', { class: 'num', text: `${Number(ang[key].lon).toFixed(2)}°` }), el('td', { text: '' }), el('td', { text: '' }));
  const planets = el('div', { class: 'dtable-wrap' }, el('table', { class: 'dtable astro-table' },
    el('thead', {}, el('tr', {}, ['', '星座', '度數', '黃經', '宮位', ''].map((t) => el('th', { text: t })))),
    el('tbody', {}, (p.planets || []).map(planetRow), angleRow('asc', '上升 ASC'), angleRow('mc', '天頂 MC'))));
  const zh = Object.fromEntries((p.planets || []).map((x) => [x.key, x.name]));
  const houses = hasItems(p.houses) && el('div', { class: 'dtable-wrap' }, el('table', { class: 'dtable astro-houses' },
    el('thead', {}, el('tr', {}, ['宮', p.house_system === 'placidus' ? '宮頭' : '星座', '主題', '宮內行星', '守護星'].map((t) => el('th', { text: t })))),
    el('tbody', {}, p.houses.map((h) => el('tr', {},
      el('td', { class: 'name' }, h.label, schoolMark(chart, `astro.house.${h.num}`)),
      el('td', { text: p.house_system === 'placidus' ? `${h.sign}座 ${h.deg}` : `${h.sign}座` }), el('td', { text: h.topic }),
      el('td', { text: (h.planets || []).map((k) => zh[k]).join('、') || '—' }), el('td', { text: zh[h.ruler] || '' }))))));
  const aspects = hasItems(p.aspects) && el('div', { class: 'dtable-wrap' }, el('table', { class: 'dtable astro-aspects' },
    el('thead', {}, el('tr', {}, ['相位', '兩顆星', '實際夾角', `離正相位（容許 ${p.orb ?? 6}°）`].map((t) => el('th', { text: t })))),
    el('tbody', {}, [...p.aspects].sort((a, b) => a.orb - b.orb).map((a) => el('tr', { class: `astro-aspect ${ASTRO_ASPECT_CLASS[a.type] || ''}` },
      el('td', { class: 'name', text: `${a.name}（${a.angle}°）` }), el('td', { text: `${zh[a.a]}－${zh[a.b]}` }),
      el('td', { class: 'num', text: `${Number(a.sep).toFixed(2)}°` }), el('td', { class: 'num', text: `${Number(a.orb).toFixed(2)}°` }))))));
  const kv = (label, value, factId) => el('div', {}, el('b', { text: label }, factId && schoolMark(chart, factId)), el('span', { text: value ?? '—' }));
  const how = el('details', { class: 'astro-how', open: bare },
    el('summary', { text: '黃經、上升、宮位、相位怎麼算的' }),
    el('ul', {}, ['astro.planet.sun', 'astro.angle.asc', 'astro.angle.mc', 'astro.house_system', 'astro.moment'].map((id) => fact(id).how && el('li', {}, el('b', { text: fact(id).label }), '：', fact(id).how)),
      hasItems(p.aspects) && el('li', {}, el('b', { text: '相位' }), '：', fact(`astro.aspect.${p.aspects[0].id}`).how || '')));
  return el('div', { class: 'card astrology' },
    !bare && el('h3', {}, '西洋占星本命盤', schoolTitle(chart.school)),
    !bare && el('p', { class: 'subject', text: chart.subject }),
    warningsBlock(chart.warnings),
    el('div', { class: 'kv' },
      kv('上升', ang ? `${ang.asc.sign}座 ${ang.asc.deg}` : '需要時辰與出生地', 'astro.angle.asc'),
      kv('天頂', ang ? `${ang.mc.sign}座 ${ang.mc.deg}` : '—', 'astro.angle.mc'),
      kv('命主星', fact('astro.chart_ruler').value, 'astro.chart_ruler'),
      kv('宮制', p.house_system_zh || '—', 'astro.house_system'),
      kv('出生時刻', fact('astro.moment').value)),
    el('h4', { text: '行星位置' }), planets,
    houses && el('h4', { text: '十二宮' }), houses,
    aspects && el('h4', { text: `主要相位（${p.aspects.length} 組）` }), aspects,
    how);
}
