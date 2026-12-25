// 사주시세 (SajuSise) — 프론트엔드 (정적 HTML + JSON API fetch + 로컬 원국 계산)
// 외부 라이브러리 없음. 모든 데이터는 /api/v1/*.json 에서 읽는다.
import { computeSaju, ELEMENT_KEYS, ELEMENT_KO } from './saju-engine.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const TYPE_LABELS = {
  A: '종합 운세 앱', B: 'AI 사주·리포트 웹', C: '전화·상담 중개', D: '무료(포털·금융)', E: '자사(동일 기준 편입)',
};
const SOURCE_TYPE_LABELS = {
  official_page: '공식 페이지', app_store: '앱스토어 공개 목록', play_store: '플레이스토어 공개 목록',
  notice: '공지', community: '제3자·커뮤니티 인용', partner: '제휴사 제공',
};
const CONFIDENCE_DESC = {
  A: '공식 페이지·공식 스토어 직접 열어 확인(항목별 확인 시각 기준)',
  B: '검색 결과로 확인한 공식 페이지/스토어 공개 목록(스니펫 기준)',
  C: '제3자 비교 사이트 인용(공식 재확인 필요) — 최저가 계산 제외',
  D: '미확인 — 수집 예정',
};
const PENDING = '<span class="pending">수집 예정</span>';

const state = {
  meta: null,
  services: [],
  serviceMap: new Map(),
  prices: null,
  benefitsMap: new Map(),
  categoryMap: new Map(),
  taxonomy: [],
  activeCats: [],
  price: { category: 'all', type: 'all', band: 'all', sort: 'final_asc' },
  benefitSelected: [],
  cat: { type: 'all', band: 'all', freeOnly: false, categories: new Set() },
  activeTab: 'prices',
};

// ───────────────────────── 유틸 ─────────────────────────
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function fmtWon(n) {
  if (typeof n !== 'number') return '—';
  if (n === 0) return '무료';
  return n.toLocaleString('ko-KR') + '원';
}
function fmtWonPlain(n) { return typeof n === 'number' ? n.toLocaleString('ko-KR') + '원' : '—'; }
function svcById(id) { return state.serviceMap.get(id); }
function catName(id) { const c = state.categoryMap.get(id); return c ? c.name : id; }
function inBand(price, band, isFree = false) {
  if (typeof price !== 'number') return false;
  if (band === 'under_10000') return price <= 10000;
  if (band === '10000_20000') return price > 10000 && price <= 20000;
  if (band === '20000_40000') return price > 20000 && price < 40000;
  if (band === 'over_40000') return price >= 40000;
  return true;
}
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
async function fetchJson(path) {
  const res = await fetch(new URL(path, document.baseURI).toString(), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path} (${res.status})`);
  return res.json();
}

// ───────────────────────── 데이터 로드 ─────────────────────────
async function boot() {
  try {
    const [meta, servicesRes, prices, benefits, categories] = await Promise.all([
      fetchJson('api/v1/meta.json'),
      fetchJson('api/v1/services.json'),
      fetchJson('api/v1/prices/today.json'),
      fetchJson('api/v1/benefits.json'),
      fetchJson('api/v1/categories.json'),
    ]);
    state.meta = meta;
    state.services = servicesRes.items;
    state.serviceMap = new Map(state.services.map((s) => [s.id, s]));
    state.prices = prices;
    state.benefitsMap = new Map(benefits.items.map((b) => [b.service_id, b]));
    state.categoryMap = new Map(categories.taxonomy.map((c) => [c.id, c]));
    state.taxonomy = categories.taxonomy;
    state.activeCats = categories.taxonomy.filter((c) => state.services.some((s) => s.categories?.[c.id]?.supported === true));
    state.benefitSelected = ['wunari', 'myeongmun', 'shinhanlife'].filter((id) => state.serviceMap.has(id));
  } catch (err) {
    $('#price-table-wrap').innerHTML = `<div class="table-empty">데이터를 불러오지 못했습니다.<br>${esc(err.message)}<br>로컬 서버(<code>node scripts/serve.mjs</code>)로 열었는지 확인해 주세요.</div>`;
    return;
  }

  populatePriceCategoryOptions();
  bindTabs();
  bindPriceFilters();
  bindBenefitControls();
  bindCategoryControls();
  bindChartForm();
  bindFloatingCta();
  bindQuickLinks();

  renderPriceTable();
  renderBenefits();
  renderServiceList();
  renderCategoryChips();
  renderMatrix();

  const hash = location.hash.replace('#', '');
  if (['prices', 'benefits', 'categories', 'chart'].includes(hash)) {
    switchTab(hash, { updateHash: false, scroll: false });
  } else {
    switchTab('prices', { updateHash: false, scroll: false });
  }
}

// ───────────────────────── 탭 ─────────────────────────
function bindTabs() {
  $$('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const tabs = $$('.tab');
      const idx = tabs.indexOf(btn);
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      switchTab(next.dataset.tab);
    });
  });
}
function switchTab(tab, { updateHash = true, scroll = true } = {}) {
  if (!['prices', 'benefits', 'categories', 'chart'].includes(tab)) return;
  state.activeTab = tab;
  document.body.dataset.tab = tab;
  $$('.tab').forEach((btn) => {
    const on = btn.dataset.tab === tab;
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
  // 탭 패널만 숨긴다 — #guide·#basis·#popular·#faq 는 .panel 이지만 탭 패널이 아니다
  $$('.panel[role="tabpanel"]').forEach((p) => { p.hidden = p.id !== `panel-${tab}`; });
  if (updateHash) {
    try { history.replaceState(null, '', `#${tab}`); } catch { /* file:// 등 */ }
  }
  if (scroll) {
    const y = $('.tabs').getBoundingClientRect().top + window.scrollY - 62;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  }
}

// ───────────────────────── ① 일별 시세표 ─────────────────────────
function populatePriceCategoryOptions() {
  const sel = $('#price-category');
  sel.innerHTML = '<option value="all">전체 카테고리</option>' + state.activeCats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
}
function bindPriceFilters() {
  $('#price-category').addEventListener('change', (e) => { state.price.category = e.target.value; renderPriceTable(); });
  $('#price-type').addEventListener('change', (e) => { state.price.type = e.target.value; renderPriceTable(); });
  $('#price-band').addEventListener('change', (e) => { state.price.band = e.target.value; renderPriceTable(); });
  $('#price-sort').addEventListener('change', (e) => { state.price.sort = e.target.value; renderPriceTable(); });
}
function syncPriceControls() {
  $('#price-category').value = state.price.category;
  $('#price-type').value = state.price.type;
  $('#price-band').value = state.price.band;
  $('#price-sort').value = state.price.sort;
}
function filterPrices() {
  const f = state.price;
  let list = state.prices.items.slice();
  if (f.category !== 'all') list = list.filter((it) => Array.isArray(it.category) && it.category.includes(f.category));
  if (f.type !== 'all') list = list.filter((it) => svcById(it.service_id)?.type === f.type);
  if (f.band !== 'all') list = list.filter((it) => inBand(it.final_price_krw, f.band, it.price_type === 'free'));
  const order = new Map(state.services.map((s, i) => [s.id, i]));
  const priceOf = (v) => (typeof v === 'number' ? v : Number.POSITIVE_INFINITY);
  if (f.sort === 'final_asc') {
    list.sort((a, b) => priceOf(a.final_price_krw) - priceOf(b.final_price_krw) || (order.get(a.service_id) - order.get(b.service_id)));
  } else if (f.sort === 'list_asc') {
    list.sort((a, b) => priceOf(a.list_price_krw) - priceOf(b.list_price_krw) || priceOf(a.final_price_krw) - priceOf(b.final_price_krw));
  } else {
    list.sort((a, b) => (order.get(a.service_id) - order.get(b.service_id)) || priceOf(a.final_price_krw) - priceOf(b.final_price_krw));
  }
  return list;
}
function confidenceBadge(conf, title) {
  const c = String(conf || 'd').toLowerCase();
  return `<span class="badge badge-${c}" title="${esc(title || CONFIDENCE_DESC[conf] || '')}">${esc(conf)}</span>`;
}
function priceRowHtml(it) {
  const svc = svcById(it.service_id);
  const badges = [];
  if (it.availability === 'preparing') badges.push('<span class="badge badge-prep">판매 준비중</span>');
  if (it.price_type === 'free') badges.push('<span class="badge badge-free">무료</span>');
  if (it.first_purchase_only) badges.push('<span class="badge badge-first">첫 결제 한정</span>');
  if (it.coin_based) badges.push('<span class="badge badge-coin">코인·토큰 충전</span>');
  if ((!it.category || it.category.length === 0) && it.price_type !== 'free') badges.push('<span class="badge badge-extra">앱 부가상품</span>');
  const disc = it.discount_pct != null ? `<span class="disc-pct">${it.discount_pct}% 할인</span>` : '';
  const listCell = it.list_price_krw != null ? `<span class="list-price">${fmtWon(it.list_price_krw)}</span>${disc}` : '<span class="pending">—</span>';
  const finalCell = it.price_type === 'free'
    ? '<span class="final-price">무료</span>'
    : `${typeof it.final_price_krw === 'number' ? `<span class="final-price">${fmtWon(it.final_price_krw)}</span>` : '<span class="pending">수집 예정</span>'}${it.confidence === 'C' ? '<span class="recheck" title="제3자 인용 — 최저가 계산 제외">재확인</span>' : ''}`;
  let changeCell;
  if (it.change_krw === null || it.change_krw === undefined) changeCell = '<span class="badge badge-new" title="첫 스냅샷 — 전일 비교 없음">신규</span>';
  else if (it.change_krw === 0) changeCell = '<span class="pending">변동 없음</span>';
  else changeCell = `<strong>${it.change_krw < 0 ? '▼' : '▲'} ${Math.abs(it.change_krw).toLocaleString('ko-KR')}원</strong>`;
  const verified = it.last_verified_at ? `${it.last_verified_at.slice(5, 10)}` : '—';
  return `<tr data-product="${esc(it.product_id)}" tabindex="0" aria-label="${esc(it.service_name)} ${esc(it.product_name)} 상세 보기">
    <td><div class="svc-cell"><span class="svc-name">${esc(it.service_name)}</span><span class="svc-badges">${svc ? `<span class="badge badge-type" title="${esc(svc.type_label)}">${esc(svc.type)}</span>` : ''}${confidenceBadge(it.confidence)}${svc && svc.related_party ? '<span class="badge badge-rel" title="운영사 마이크루의 자사 서비스 — 동일 기준 1개 항목">관계사</span>' : ''}</span></div></td>
    <td><div class="prod-cell"><span class="prod-name">${esc(it.product_name)}</span><span class="prod-badges">${badges.join('')}</span></div></td>
    <td class="num">${finalCell}</td>
    <td class="num">${listCell}</td>
    <td><span class="unit-cell">${esc(it.unit)}</span></td>
    <td>${changeCell}</td>
    <td><span class="verified-cell" title="${esc(it.last_verified_at || '')}">${esc(verified)}</span></td>
    <td><a class="src-link" href="${esc(it.source_url)}" target="_blank" rel="noopener noreferrer">원문 ↗<span class="src-type">${esc(SOURCE_TYPE_LABELS[it.source_type] || it.source_type || '')}</span></a></td>
  </tr>`;
}
function renderPriceTable() {
  const wrap = $('#price-table-wrap');
  const rows = filterPrices();
  const total = state.prices.items.length;
  $('#price-count').textContent = `${rows.length}개 상품 표시 / 전체 ${total}개 · 서비스 ${state.services.length}곳 · 기준일 ${state.prices.as_of_date}`;
  if (rows.length === 0) {
    wrap.innerHTML = `<div class="table-empty">조건에 맞는 상품이 없습니다. 필터를 바꿔 보세요.<br><button type="button" class="btn-small" id="price-reset">필터 초기화</button></div>`;
    const btn = $('#price-reset');
    if (btn) btn.addEventListener('click', () => { state.price = { category: 'all', type: 'all', band: 'all', sort: 'final_asc' }; syncPriceControls(); renderPriceTable(); });
    return;
  }
  wrap.innerHTML = `<table class="price-table">
    <caption>일별 시세표 — 실결제가·표시가·전일 대비 (${esc(state.prices.as_of_date)} 기준)</caption>
    <thead><tr>
      <th scope="col">서비스</th><th scope="col">상품</th><th scope="col" class="num">실결제가</th><th scope="col" class="num">표시가</th>
      <th scope="col">단위</th><th scope="col">전일</th><th scope="col">확인</th><th scope="col">출처</th>
    </tr></thead>
    <tbody>${rows.map(priceRowHtml).join('')}</tbody>
  </table>`;
  $$('tr[data-product]', wrap).forEach((tr) => {
    tr.addEventListener('click', (ev) => { if (ev.target.closest('a')) return; openProductSheet(tr.dataset.product); });
    tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openProductSheet(tr.dataset.product); } });
  });
}

// ───────────────────────── 시트·모달 공통 ─────────────────────────
function openSheet(innerHtml, onMount) {
  const root = $('#sheet-root');
  const prevFocus = document.activeElement;
  root.innerHTML = `<div class="sheet-backdrop"><div class="sheet" role="dialog" aria-modal="true" tabindex="-1">${innerHtml}</div></div>`;
  const backdrop = $('.sheet-backdrop', root);
  const sheet = $('.sheet', root);
  const close = () => {
    root.innerHTML = '';
    document.removeEventListener('keydown', onKey);
    if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-close]')) close();
  });
  sheet.querySelectorAll('[data-action="close"]').forEach((b) => b.addEventListener('click', close));
  if (onMount) onMount(sheet, close);
  const closeBtn = sheet.querySelector('.sheet-close');
  if (closeBtn) closeBtn.focus();
  return close;
}

// ───────────────────────── 혜택 포맷터 ─────────────────────────
function freeTodayHtml(svc) {
  const v = svc.benefits.free_scope?.free_today_fortune;
  return v === true ? '<span class="val-yes">무료</span>' : v === false ? '<span class="val-no">없음</span>' : PENDING;
}
function freeManseyeokHtml(svc) {
  const v = svc.benefits.free_scope?.free_manseyeok;
  return v === true ? '<span class="val-yes">무료</span>' : v === false ? '<span class="val-no">없음</span>' : PENDING;
}
function freeDepthHtml(svc) {
  const b = svc.benefits.free_scope || {};
  const parts = [];
  if (b.free_preview_scope) parts.push(`<strong>${esc(b.free_preview_scope)}</strong>`);
  if (b.free_today_fortune === true) parts.push('오늘의 운세 무료');
  if (b.free_manseyeok === true) parts.push('만세력 무료');
  if (b.free_questions_per_day != null) parts.push(`무료 질문 ${esc(b.free_questions_per_day)}회/일`);
  if (b.signup_bonus) parts.push(`가입 보너스: ${esc(b.signup_bonus)}`);
  if (Array.isArray(b.free_other) && b.free_other.length) parts.push(b.free_other.map(esc).join(' · '));
  return parts.length ? parts.join('<br>') : PENDING;
}
function firstPurchaseHtml(svc) {
  const p = svc.benefits.first_purchase || {};
  const parts = [];
  if (p.welcome_coupon_krw != null) parts.push(`웰컴 쿠폰 ${fmtWon(p.welcome_coupon_krw)}`);
  if (p.welcome_discount_pct != null) parts.push(`첫 결제 ${esc(p.welcome_discount_pct)}% 할인`);
  if (p.first_charge_bonus) parts.push(esc(p.first_charge_bonus));
  if (p.conditions) parts.push(esc(p.conditions));
  return parts.length ? parts.join('<br>') : PENDING;
}
function eventsHtml(svc) {
  const e = svc.benefits.events || {};
  const parts = [];
  if (e.lucky_pouch) parts.push(esc(e.lucky_pouch));
  for (const k of ['attendance', 'attendance_reward', 'referral', 'gift', 'promo_room']) {
    if (e[k] != null) parts.push(esc(e[k]));
  }
  return parts.length ? parts.join('<br>') : PENDING;
}
function subscriptionHtml(svc) {
  const s = svc.benefits.subscription || {};
  const parts = [];
  if (s.subscription_available === true) {
    parts.push(`구독 ${s.subscription_price_krw != null ? fmtWon(s.subscription_price_krw) + '/월' : '있음'}${s.auto_renew === true ? ' · 자동갱신' : ''}`);
  } else if (s.subscription_available === false) {
    parts.push('구독 없음');
  }
  if (s.ad_free_option_note) parts.push(esc(s.ad_free_option_note));
  else if (s.ad_free_option_krw != null) parts.push(`광고 제거 ${fmtWon(s.ad_free_option_krw)}`);
  return parts.length ? parts.join('<br>') : PENDING;
}
function reportFormatHtml(svc) {
  const r = svc.benefits.report_format || {};
  const parts = [];
  if (r.chapters_summary) parts.push(`분량 <strong>${esc(r.chapters_summary)}</strong>`);
  if (r.char_count_summary) parts.push(esc(r.char_count_summary));
  if (r.per_product) parts.push(Object.entries(r.per_product).map(([k, v]) => `${esc(k)} ${esc(v)}`).join(' · '));
  if (r.note) parts.push(esc(r.note));
  return parts.length ? parts.join('<br>') : PENDING;
}
function rereadHtml(svc) {
  const r = svc.benefits.report_format || {};
  const parts = [];
  if (r.pdf_save === true) parts.push('PDF 저장 가능');
  else if (r.pdf_save === false) parts.push('PDF 저장 불가');
  if (r.reread_period_days != null) parts.push(`재열람 ${esc(r.reread_period_days)}일`);
  if (r.expiry_days != null) parts.push(`${esc(r.expiry_days)}일 후 만료`);
  if (r.audio === true) parts.push('음성 제공');
  return parts.length ? parts.join(' · ') : PENDING;
}
function supportHtml(svc) {
  const s = svc.benefits.support || {};
  const parts = [];
  if (s.one_on_one_question != null) parts.push(`1:1 질문 ${esc(s.one_on_one_question)}회`);
  if (s.followup_chat === true) parts.push('후속 채팅');
  if (s.phone_consult === true) parts.push('전화 상담');
  if (s.cs_hours) parts.push(`CS ${esc(s.cs_hours)}`);
  return parts.length ? parts.join(' · ') : PENDING;
}
function phoneConsultHtml(svc) {
  const v = svc.benefits.support?.phone_consult;
  return v === true ? '있음' : v === false ? '없음' : PENDING;
}
function timeUnknownHtml(svc) {
  const v = svc.time_unknown_supported;
  if (v === true) return '지원';
  if (v === false) return '<span class="val-no">미지원</span> (시진 선택 필수)';
  return PENDING;
}
function refundHtml(svc) {
  const r = svc.benefits.refund || {};
  const parts = [];
  if (r.summary) parts.push(esc(r.summary));
  if (r.refund_before_generation != null) parts.push(`생성 전 ${esc(r.refund_before_generation)}`);
  if (r.refund_after_generation != null) parts.push(`생성 후 ${esc(r.refund_after_generation)}`);
  if (r.policy_url) parts.push(`<a href="${esc(r.policy_url)}" target="_blank" rel="noopener noreferrer">환불 규정 ↗</a>`);
  return parts.length ? parts.join('<br>') : PENDING;
}
const COMPARE_ROWS = [
  { key: 'free_depth', label: '무료 체험 깊이', render: freeDepthHtml },
  { key: 'free_today', label: '오늘의 운세 무료', render: freeTodayHtml },
  { key: 'free_manseyeok', label: '만세력 무료', render: freeManseyeokHtml },
  { key: 'first_purchase', label: '첫 결제·쿠폰', render: firstPurchaseHtml },
  { key: 'events', label: '이벤트·복주머니', render: eventsHtml },
  { key: 'subscription', label: '구독', render: subscriptionHtml },
  { key: 'report_format', label: '리포트 분량', render: reportFormatHtml },
  { key: 'reread', label: '재열람·PDF', render: rereadHtml },
  { key: 'support', label: '사후 지원', render: supportHtml },
  { key: 'phone', label: '전화 상담', render: phoneConsultHtml },
  { key: 'time_unknown', label: '시간 모름 지원', render: timeUnknownHtml },
  { key: 'refund', label: '환불', render: refundHtml },
];

// ───────────────────────── ② 혜택 비교 ─────────────────────────
function bindBenefitControls() {}
function toggleBenefitService(id) {
  const arr = state.benefitSelected;
  const idx = arr.indexOf(id);
  if (idx >= 0) {
    if (arr.length <= 1) { toast('최소 1곳은 선택해야 합니다.'); return; }
    arr.splice(idx, 1);
  } else {
    if (arr.length >= 3) {
      const removed = arr.shift();
      toast(`최대 3곳까지 비교합니다. ${svcById(removed)?.name || ''} 선택이 해제되었습니다.`);
    }
    arr.push(id);
  }
  renderBenefits();
}
function ensureBenefitSelected(id) {
  const arr = state.benefitSelected;
  if (arr.includes(id)) return;
  if (arr.length >= 3) arr.shift();
  arr.push(id);
}
function renderBenefits() {
  const chips = $('#benefit-chips');
  chips.innerHTML = state.services.map((s) => {
    const on = state.benefitSelected.includes(s.id);
    return `<button type="button" class="chip" data-svc="${esc(s.id)}" aria-pressed="${on ? 'true' : 'false'}" title="${esc(s.type_label)}">
      ${esc(s.name)}<span class="chip-type">${esc(s.type)}</span>${s.related_party ? '<span class="badge badge-rel">관계사</span>' : ''}
    </button>`;
  }).join('');
  $$('.chip[data-svc]', chips).forEach((btn) => btn.addEventListener('click', () => toggleBenefitService(btn.dataset.svc)));

  const sel = state.benefitSelected.map((id) => svcById(id)).filter(Boolean);
  const compare = $('#benefit-compare');
  if (sel.length === 0) {
    compare.innerHTML = '<div class="table-empty">비교할 서비스를 선택해 주세요.</div>';
    return;
  }
  const headCells = sel.map((s) => {
    const b = state.benefitsMap.get(s.id);
    return `<th scope="col"><div class="compare-head">
      <span class="name">${esc(s.name)}</span>
      <span class="svc-badges"><span class="badge badge-type" title="${esc(s.type_label)}">${esc(s.type)}</span>${confidenceBadge(s.confidence)}${s.related_party ? '<span class="badge badge-rel">관계사</span>' : ''}</span>
      <span class="op">${esc(s.operator || '운영사 수집 예정')}</span>
      ${b?.time_unknown_supported === false ? '<span class="badge badge-prep">시간 모름 미지원</span>' : ''}
    </div></th>`;
  }).join('');
  const bodyRows = COMPARE_ROWS.map((row) => `<tr>
    <td class="crit">${esc(row.label)}</td>
    ${sel.map((s) => `<td>${row.render(s)}</td>`).join('')}
  </tr>`).join('');
  compare.innerHTML = `<table class="compare-table">
    <caption>선택한 서비스의 혜택 항목 비교 (최대 3곳)</caption>
    <thead><tr><th scope="col">기준</th>${headCells}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>`;
}

function renderServiceList() {
  const list = $('#service-list');
  list.innerHTML = state.services.map((s) => {
    const badges = [
      `<span class="badge badge-type" title="${esc(s.type_label)}">${esc(s.type)}</span>`,
      confidenceBadge(s.confidence),
      s.related_party ? '<span class="badge badge-rel" title="운영사 마이크루의 자사 서비스 — 동일 기준 1개 항목">관계사</span>' : '',
      s.time_unknown_supported === false ? '<span class="badge badge-prep">시간 모름 미지원</span>' : '',
    ].join('');
    return `<article class="service-card" data-service="${esc(s.id)}">
      <div class="service-card-head"><strong>${esc(s.name)}</strong>${badges}</div>
      <p class="op">${esc(s.operator || '운영사 수집 예정')} · ${esc(s.type_label)}</p>
      <p class="summary">${esc(s.summary)}</p>
      <div class="actions"><button type="button" class="btn-small" data-open-service="${esc(s.id)}">상세 보기</button></div>
    </article>`;
  }).join('');
  $$('[data-open-service]', list).forEach((btn) => btn.addEventListener('click', () => openServiceModal(btn.dataset.openService)));
}

// 서비스 공식 페이지(website_url)가 확인된 경우에만 바로가기 버튼을 보여 준다.
// website_url 이 없으면 출처 글(블로그 등)을 서비스 페이지처럼 안내하지 않는다.
function serviceGoBtn(svc) {
  if (!svc || !svc.website_url) return '';
  return `<a class="btn-primary btn-go" href="${esc(svc.website_url)}" target="_blank" rel="noopener noreferrer" data-action="go-service">${esc(svc.name)} 바로가기 ↗</a>`;
}

function openProductSheet(productId) {
  const it = state.prices.items.find((x) => x.product_id === productId);
  if (!it) return;
  const svc = svcById(it.service_id);
  const benefitRows = COMPARE_ROWS.slice(0, 9).map((r) => `<div class="mini-row"><span class="k">${esc(r.label)}</span><span class="v">${r.render(svc)}</span></div>`).join('');
  const breakdown = [
    ['표시가', it.list_price_krw != null ? fmtWon(it.list_price_krw) : '—'],
    ['즉시 할인', it.instant_discount_krw != null ? '-' + fmtWon(it.instant_discount_krw) : '—'],
    ['쿠폰', it.coupon_krw ? '-' + fmtWon(it.coupon_krw) : '—'],
    ['결제 단위', it.unit],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
  const html = `
    <div class="sheet-handle" aria-hidden="true"></div>
    <button type="button" class="sheet-close" data-close aria-label="닫기">×</button>
    <p class="sheet-eyebrow">${esc(it.service_name)} · ${esc(svc?.type_label || '')}</p>
    <h2 class="sheet-title">${esc(it.product_name)}</h2>
    <div class="sheet-badges">
      ${confidenceBadge(it.confidence)}
      ${svc?.related_party ? '<span class="badge badge-rel">관계사 · 동일 기준 1개 항목</span>' : ''}
      ${it.availability === 'preparing' ? '<span class="badge badge-prep">판매 준비중</span>' : ''}
      ${it.price_type === 'free' ? '<span class="badge badge-free">무료</span>' : ''}
      ${it.first_purchase_only ? '<span class="badge badge-first">첫 결제 한정</span>' : ''}
      ${it.coin_based ? '<span class="badge badge-coin">코인·토큰 충전</span>' : ''}
    </div>
    <p class="sheet-price">${fmtWon(it.final_price_krw)}${it.discount_pct != null ? `<small>${it.discount_pct}% 할인</small>` : ''}<small>실결제가</small></p>
    <dl class="price-breakdown">${breakdown}</dl>
    ${serviceGoBtn(svc) ? `<div class="sheet-cta">${serviceGoBtn(svc)}</div>` : ''}
    ${it.note ? `<p class="sheet-note">${esc(it.note)}</p>` : ''}
    <div class="sheet-section">
      <h3>확인·출처</h3>
      <ul class="kv">
        <li><span class="k">신뢰 등급</span><span class="v">${esc(it.confidence)} — ${esc(CONFIDENCE_DESC[it.confidence] || '')}</span></li>
        <li><span class="k">최종 확인</span><span class="v">${esc(it.last_verified_at)}</span></li>
        <li class="src-row"><span class="k">출처</span><span class="v"><a class="source-link" href="${esc(it.source_url)}" target="_blank" rel="noopener noreferrer">${esc(it.source_url)} ↗</a> (${esc(SOURCE_TYPE_LABELS[it.source_type] || it.source_type)})</span></li>
        ${it.category?.length ? `<li><span class="k">분류</span><span class="v">${it.category.map((c) => esc(catName(c))).join(', ')}</span></li>` : '<li><span class="k">분류</span><span class="v">앱 부가 상품 (사주 리포트 아님)</span></li>'}
      </ul>
    </div>
    <div class="sheet-section">
      <h3>${esc(it.service_name)} 혜택 요약 <small style="font-weight:600;color:var(--muted)">(확인된 사실만)</small></h3>
      <div class="mini-grid">${benefitRows}</div>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn-ghost" data-action="add-benefit" data-service="${esc(it.service_id)}">혜택 비교에 추가</button>
      <button type="button" class="btn-ghost" data-action="close">닫기</button>
    </div>`;
  openSheet(html, (sheet, close) => {
    const addBtn = sheet.querySelector('[data-action="add-benefit"]');
    addBtn?.addEventListener('click', () => {
      ensureBenefitSelected(it.service_id);
      close();
      switchTab('benefits');
      renderBenefits();
      toast(`${it.service_name} 혜택 비교에 추가했습니다.`);
    });
  });
}

function openServiceModal(serviceId) {
  const s = svcById(serviceId);
  if (!s) return;
  const rows = COMPARE_ROWS.map((r) => `<div class="mini-row"><span class="k">${esc(r.label)}</span><span class="v">${r.render(s)}</span></div>`).join('');
  const catItems = Object.entries(s.categories || {}).map(([id, c]) => {
    let price;
    if (c.free === true) price = '무료';
    else if (c.availability === 'preparing') price = `판매 준비중${c.min_final_price_krw != null ? ' · ' + fmtWon(c.min_final_price_krw) : ''}`;
    else if (c.min_final_price_krw != null) price = fmtWon(c.min_final_price_krw);
    else price = '가격 미확인';
    return `<li><strong>${esc(catName(id))}</strong> — ${esc(price)}${c.confidence === 'C' ? ' (C · 재확인 필요)' : ''}${c.note ? `<br><span class="pending">${esc(c.note)}</span>` : ''}</li>`;
  }).join('');
  const html = `
    <div class="sheet-handle" aria-hidden="true"></div>
    <button type="button" class="sheet-close" data-close aria-label="닫기">×</button>
    <p class="sheet-eyebrow">${esc(s.type_label)} · ${esc(s.operator || '운영사 수집 예정')}</p>
    <h2 class="sheet-title">${esc(s.name)}</h2>
    <div class="sheet-badges">
      <span class="badge badge-type">타입 ${esc(s.type)}</span>
      ${confidenceBadge(s.confidence)}
      ${s.related_party ? '<span class="badge badge-rel">관계사 · 동일 기준 1개 항목</span>' : ''}
    </div>
    ${s.related_party && s.related_party_note ? `<p class="sheet-note">${esc(s.related_party_note)}</p>` : ''}
    <p class="sheet-note">${esc(s.summary)}</p>
    ${serviceGoBtn(s) ? `<div class="sheet-cta">${serviceGoBtn(s)}</div>` : ''}
    <div class="sheet-section">
      <h3>혜택 7축 — 같은 기준 비교</h3>
      <div class="mini-grid">${rows}</div>
    </div>
    <div class="sheet-section">
      <h3>지원 사주 종류</h3>
      <ul class="notes-list">${catItems || '<li>수집 예정</li>'}</ul>
    </div>
    <div class="sheet-section">
      <h3>메모</h3>
      <ul class="notes-list">${(s.notes || []).map((n) => `<li>${esc(n)}</li>`).join('') || '<li>수집 예정</li>'}</ul>
    </div>
    <div class="sheet-section">
      <h3>출처</h3>
      <ul class="kv">
        <li><span class="k">최종 확인</span><span class="v">${esc(s.last_verified_at)}</span></li>
        <li class="src-row"><span class="k">출처 링크</span><span class="v">${(s.source_urls || []).map((u) => `<a class="source-link" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)} ↗</a>`).join('<br>')}</span></li>
      </ul>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn-ghost" data-action="add-benefit" data-service="${esc(s.id)}">혜택 비교에 추가</button>
      <button type="button" class="btn-ghost" data-action="close">닫기</button>
    </div>`;
  openSheet(html, (sheet, close) => {
    sheet.querySelector('[data-action="add-benefit"]')?.addEventListener('click', () => {
      ensureBenefitSelected(s.id);
      close();
      switchTab('benefits');
      renderBenefits();
      toast(`${s.name} 혜택 비교에 추가했습니다.`);
    });
  });
}

// ───────────────────────── ③ 사주 종류 ─────────────────────────
function bindCategoryControls() {
  $('#cat-type').addEventListener('change', (e) => { state.cat.type = e.target.value; renderMatrix(); });
  $('#cat-band').addEventListener('change', (e) => { state.cat.band = e.target.value; renderMatrix(); });
  $('#cat-free-only').addEventListener('change', (e) => { state.cat.freeOnly = e.target.checked; renderMatrix(); });
}
function syncCatControls() {
  $('#cat-type').value = state.cat.type;
  $('#cat-band').value = state.cat.band;
  $('#cat-free-only').checked = state.cat.freeOnly;
}
function renderCategoryChips() {
  const wrap = $('#cat-chips');
  wrap.innerHTML = state.activeCats.map((c) => `<button type="button" class="chip chip-cat" data-cat="${esc(c.id)}" aria-pressed="${state.cat.categories.has(c.id) ? 'true' : 'false'}" title="${esc(c.full_name)}">${esc(c.name)}</button>`).join('');
  $$('.chip-cat', wrap).forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.dataset.cat;
    if (state.cat.categories.has(id)) state.cat.categories.delete(id); else state.cat.categories.add(id);
    renderCategoryChips();
    renderMatrix();
  }));
}
function matrixCellHtml(svc, catId) {
  const c = svc.categories?.[catId];
  if (!c || c.supported !== true) return '<span class="mx-none" title="지원 여부 미확인(수집 예정)">—</span>';
  const conf = c.confidence || svc.confidence;
  const confTag = conf === 'C' ? '<span class="mx-conf" title="제3자 인용 — 최저가 계산 제외">C</span>' : '';
  const title = esc(c.note || '');
  if (c.availability === 'preparing') {
    return `<span class="mx-cell mx-prep" title="${title}">준비중${c.min_final_price_krw != null ? ' ' + fmtWonPlain(c.min_final_price_krw) : ''}</span>`;
  }
  if (c.free === true) return `<span class="mx-cell mx-free" title="${title}">무료${confTag}</span>`;
  if (c.min_final_price_krw != null) return `<span class="mx-cell mx-price" title="${title}">${fmtWonPlain(c.min_final_price_krw)}${confTag}</span>`;
  return `<span class="mx-cell mx-unknown" title="${title}">가격 미확인</span>`;
}
function filteredMatrixServices() {
  const f = state.cat;
  const selected = [...f.categories];
  return state.services.filter((s) => {
    if (f.type !== 'all' && s.type !== f.type) return false;
    const cells = selected.length
      ? selected.map((c) => [c, s.categories?.[c]]).filter(([, v]) => v && v.supported === true)
      : Object.entries(s.categories || {}).filter(([, v]) => v && v.supported === true);
    if (selected.length > 0 && cells.length === 0) return false;
    if (f.freeOnly && !cells.some(([, v]) => v.free === true)) return false;
    if (f.band !== 'all' && !cells.some(([, v]) => v.min_final_price_krw != null && inBand(v.min_final_price_krw, f.band, v.free === true))) return false;
    return true;
  });
}
function renderMatrix() {
  const wrap = $('#cat-matrix');
  const rows = filteredMatrixServices();
  const selected = [...state.cat.categories];
  const cols = selected.length
    ? state.taxonomy.filter((c) => state.cat.categories.has(c.id))
    : state.activeCats;
  $('#cat-count').textContent = `${rows.length}곳 표시 / 전체 ${state.services.length}곳 · 카테고리 ${cols.length}개${selected.length ? ' 선택' : ' (지원 확인된 전체)'}`;
  if (rows.length === 0) {
    wrap.innerHTML = `<div class="table-empty">조건에 맞는 서비스가 없습니다.<br><button type="button" class="btn-small" id="cat-reset">필터 초기화</button></div>`;
    $('#cat-reset')?.addEventListener('click', () => {
      state.cat = { type: 'all', band: 'all', freeOnly: false, categories: new Set() };
      syncCatControls(); renderCategoryChips(); renderMatrix();
    });
    return;
  }
  const minWidth = 140 + cols.length * 92;
  const head = cols.map((c) => `<th scope="col" title="${esc(c.full_name)}">${esc(c.name)}</th>`).join('');
  const body = rows.map((s) => `<tr data-service="${esc(s.id)}" tabindex="0" aria-label="${esc(s.name)} 상세 보기">
      <td><div class="svc-cell"><span class="svc-name">${esc(s.name)}</span><span class="svc-badges"><span class="badge badge-type" title="${esc(s.type_label)}">${esc(s.type)}</span>${s.related_party ? '<span class="badge badge-rel">관계사</span>' : ''}</span></div></td>
      ${cols.map((c) => `<td class="cat-col">${matrixCellHtml(s, c.id)}</td>`).join('')}
    </tr>`).join('');
  wrap.innerHTML = `<table class="matrix-table" style="min-width:${minWidth}px">
    <caption>서비스 × 사주 종류 — 지원 여부와 최저 실결제가</caption>
    <thead><tr><th scope="col">서비스</th>${head}</tr></thead>
    <tbody>${body}</tbody>
  </table>`;
  $$('tr[data-service]', wrap).forEach((tr) => {
    tr.addEventListener('click', () => openServiceModal(tr.dataset.service));
    tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openServiceModal(tr.dataset.service); } });
  });
}

// ───────────────────────── ④ 내 원국 ─────────────────────────
function bindChartForm() {
  const form = $('#chart-form');
  const dateInput = $('#birth-date');
  const timeInput = $('#birth-time');
  const timeUnknown = $('#time-unknown');
  const trueSolar = $('#true-solar');
  const longitude = $('#longitude');
  const errorBox = $('#chart-error');

  const syncCalendar = () => {
    const cal = form.querySelector('input[name="calendar"]:checked')?.value || 'solar';
    $('#lunar-leap-field').hidden = cal !== 'lunar';
  };
  const syncTimeUnknown = () => {
    timeInput.disabled = timeUnknown.checked;
    if (timeUnknown.checked) timeInput.removeAttribute('required');
  };
  const syncTrueSolar = () => { longitude.disabled = !trueSolar.checked; };
  const clearError = () => { errorBox.hidden = true; errorBox.textContent = ''; };
  const showError = (msg) => { errorBox.textContent = msg; errorBox.hidden = false; };

  $$('input[name="calendar"]', form).forEach((r) => r.addEventListener('change', () => { syncCalendar(); clearError(); }));
  timeUnknown.addEventListener('change', () => { syncTimeUnknown(); clearError(); });
  trueSolar.addEventListener('change', () => { syncTrueSolar(); clearError(); });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    clearError();
    const calendar = form.querySelector('input[name="calendar"]:checked')?.value || 'solar';
    const birthDate = dateInput.value;
    if (!birthDate) { showError('생년월일을 입력해 주세요.'); dateInput.focus(); return; }
    const unknown = timeUnknown.checked;
    let birthTime = null;
    if (!unknown) {
      birthTime = timeInput.value;
      if (!birthTime) { showError('출생 시각을 입력하거나 "시간 모름"을 선택해 주세요.'); timeInput.focus(); return; }
    }
    const result = computeSaju({
      calendar,
      birth_date: birthDate,
      birth_time: birthTime,
      time_unknown: unknown,
      lunar_leap: calendar === 'lunar' && $('#lunar-leap').value === 'leap',
      true_solar_time: trueSolar.checked && !unknown,
      longitude: trueSolar.checked ? Number(longitude.value) : undefined,
      late_jasi_rule: $('#late-jasi').checked ? 'next_day' : 'same_day',
    });
    renderChartResult(result);
  });

  $('#chart-reset').addEventListener('click', () => {
    form.reset();
    $('#lunar-leap').value = 'flat';
    trueSolar.checked = false;
    longitude.value = '127.0';
    timeUnknown.checked = false;
    $('#late-jasi').checked = true;
    timeInput.disabled = false;
    syncCalendar(); syncTimeUnknown(); syncTrueSolar(); clearError();
    $('#chart-result').innerHTML = '';
  });

  syncCalendar(); syncTimeUnknown(); syncTrueSolar();
}

function renderChartResult(res) {
  const container = $('#chart-result');
  if (!res || res.ok !== true) {
    container.innerHTML = `<p class="form-error" role="alert">${esc(res?.error || '계산할 수 없습니다. 입력값을 확인해 주세요.')}</p>`;
    return;
  }
  const c = res.chart;
  const b = c.calculation_basis;
  const inp = res.input;
  const positions = [['년주', c.pillars.year], ['월주', c.pillars.month], ['일주', c.pillars.day], ['시주', c.pillars.hour]];
  const pillarCards = positions.map(([pos, p]) => {
    if (!p) {
      return `<div class="pillar-card"><p class="pillar-pos">${pos}</p><div class="pillar-missing">시간 모름<br>시주 제외</div></div>`;
    }
    return `<div class="pillar-card">
      <p class="pillar-pos">${pos}</p>
      <p class="pillar-god">${esc(p.stem_ten_god)}</p>
      <p class="pillar-stem el-${esc(p.stem_element)}">${esc(p.stem)}</p>
      <p class="pillar-god">${esc(p.branch_ten_god)}</p>
      <p class="pillar-branch el-${esc(p.branch_element)}">${esc(p.branch)}</p>
    </div>`;
  }).join('');
  const elemRows = ELEMENT_KEYS.map((k) => `<div class="elem-row">
      <span class="elem-label">${esc(ELEMENT_KO[k])}</span>
      <span class="bar-track" role="img" aria-label="${esc(ELEMENT_KO[k])} ${c.elements[k]}개 ${c.elements_pct[k]}%"><span class="bar-fill bar-${esc(k)}" style="width:${Math.max(0, c.elements_pct[k])}%"></span></span>
      <span class="elem-value">${c.elements[k]}개 · ${c.elements_pct[k]}%</span>
    </div>`).join('');
  const tenOrder = ['비견', '겁재', '식신', '상관', '편재', '정재', '편관', '정관', '편인', '정인'];
  const tenChips = tenOrder.filter((g) => c.ten_gods[g] > 0).map((g) => `<span class="ten-god-chip">${g} ${c.ten_gods[g]}</span>`).join('') || PENDING;

  const basisItems = [];
  basisItems.push(inp.calendar === 'lunar'
    ? `달력: 음력 ${esc(inp.birth_date)}${inp.lunar_leap ? ' (윤달)' : ''} → 양력 <strong>${esc(inp.solar_date)}</strong>`
    : `달력: 양력 ${esc(inp.birth_date)}`);
  basisItems.push(`출생 시각: ${inp.time_unknown ? '모름 (시주 제외 · 12:00 기준으로 절입 판정)' : esc(inp.birth_time) + ' KST'}`);
  basisItems.push(`년주: 입춘 절입 시각 기준 · 월주: ${esc(c.current_term.name)} 절입(${esc(c.current_term.at)}) 이후 → ${esc(c.month_branch_ko)}(${esc(c.month_branch)})월`);
  if (c.next_term) basisItems.push(`다음 절기: ${esc(c.next_term.name)} ${esc(c.next_term.at)}`);
  basisItems.push('일주: Julian Day Number 기준 (2000-01-01 = 戊午)');
  basisItems.push(`야자시: ${b.late_jasi_rule === 'next_day' ? '23:00 이후 다음 날 일주 적용' : '자정 기준(야자시 미적용)'}${b.late_jasi_applied ? ' — 이 입력에 적용됨' : ''}`);
  basisItems.push(b.true_solar_time
    ? `진태양시: 적용 (경도 ${esc(b.longitude)}°E · 보정 ${esc(b.true_solar_correction_min)}분 = 경도 보정 + 균시차 ${esc(b.equation_of_time_min)}분)`
    : '진태양시: 미적용');
  basisItems.push(`시간대: ${esc(b.timezone)} · 절기 데이터: ${esc(b.solar_terms_source)}`);
  if (inp.calendar === 'lunar') basisItems.push(`음력 변환: ${esc(b.lunar_calendar_source)}`);
  basisItems.push(`오행 분포는 천간·지지 본기 오행 ${c.total_chars}글자 기준 · 십성은 ${esc(c.ten_gods_method)}`);

  const freeTodayCount = state.services.filter((s) => s.categories?.today?.free === true).length;
  const newyearPaidCount = state.services.filter((s) => {
    const cell = s.categories?.newyear;
    return cell && cell.supported === true && cell.confidence !== 'C' && (cell.min_final_price_krw > 0 || cell.free !== true);
  }).length;
  const phoneCount = state.services.filter((s) => s.categories?.phone_consult?.supported === true).length;

  container.innerHTML = `
    <div class="fact-card">
      <p class="fact-eyebrow">사실 요약 3줄 <span class="badge badge-free">무료</span><span class="badge badge-new">서버 전송 0건</span></p>
      <ul class="fact-lines">${res.fact_lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
    </div>
    <p class="result-title">사주팔자 (원국) — ${inp.time_unknown ? '3주 6글자 (시주 제외)' : '4주 8글자'}</p>
    <div class="pillar-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">${pillarCards}</div>
    <p class="result-title">오행 분포 <span style="font-weight:600;color:var(--muted)">(천간·지지 본기 ${c.total_chars}글자)</span></p>
    <div class="elem-bars">${elemRows}</div>
    <p class="result-title">십성 요약</p>
    <div class="ten-god-chips">${tenChips}</div>
    <p class="table-help">${esc(c.ten_gods_method)}</p>
    <details class="advanced">
      <summary>계산 기준·한계 (펼쳐 보기)</summary>
      <div class="advanced-body">
        <ul class="basis-list">${basisItems.map((x) => `<li>${x}</li>`).join('')}</ul>
        ${b.term_boundary_warning ? `<div class="warn-box">${esc(b.term_boundary_warning)}</div>` : ''}
      </div>
    </details>
    <p class="privacy-inline">이 결과는 브라우저에서만 계산됐습니다. 서버 전송 0건 · 저장 없음 (localStorage 저장 옵션 기본 OFF).</p>
    <div class="match-box">
      <h4>조건에 맞는 서비스 보기</h4>
      <p class="table-help">원국 특성이 아니라 아래에서 고른 조건(카테고리·가격대·무료 여부)으로 거르는 링크입니다. 특정 서비스를 추천하지 않습니다.</p>
      <div class="match-actions">
        <button type="button" class="match-btn" data-match="free-today">오늘의 운세 무료로 보는 곳 (${freeTodayCount}곳) →</button>
        <button type="button" class="match-btn" data-match="newyear">2027 신년운세 최저가순 보기 (유료 확인 ${newyearPaidCount}곳) →</button>
        <button type="button" class="match-btn" data-match="phone">전화·1:1 상담 최저가 보기 (${phoneCount}곳) →</button>
        <button type="button" class="match-btn" data-match="under10k">유료 리포트 1만원 이하 보기 →</button>
        <button type="button" class="match-btn" data-match="benefits">혜택 비교에서 무료 범위·시간 모름 지원 확인 →</button>
      </div>
      <p class="table-help">시간(시주) 모름 지원 여부는 확인된 곳이 신한라이프(시진 선택 필수 — '모름' 없음, 미지원)뿐이며, 나머지는 '수집 예정'입니다. 확인되지 않은 서비스를 지원/미지원으로 단정하지 않습니다.</p>
    </div>
    <p class="table-help">${esc(res.disclaimer)}</p>`;

  $$('[data-match]', container).forEach((btn) => btn.addEventListener('click', () => handleMatch(btn.dataset.match)));
}

function handleMatch(kind) {
  if (kind === 'free-today') {
    state.cat = { type: 'all', band: 'all', freeOnly: true, categories: new Set(['today']) };
    syncCatControls(); renderCategoryChips(); renderMatrix();
    switchTab('categories');
    toast('오늘의 운세 무료 서비스로 필터했습니다.');
  } else if (kind === 'newyear') {
    state.price = { category: 'newyear', type: 'all', band: 'all', sort: 'final_asc' };
    syncPriceControls(); renderPriceTable();
    switchTab('prices');
    toast('2027 신년운세 · 실결제가 낮은순으로 필터했습니다.');
  } else if (kind === 'phone') {
    state.price = { category: 'phone_consult', type: 'all', band: 'all', sort: 'final_asc' };
    syncPriceControls(); renderPriceTable();
    switchTab('prices');
    toast('전화·1:1 상담 · 실결제가 낮은순으로 필터했습니다.');
  } else if (kind === 'under10k') {
    state.price = { category: 'all', type: 'all', band: 'under_10000', sort: 'final_asc' };
    syncPriceControls(); renderPriceTable();
    switchTab('prices');
    toast('1만원 이하 상품으로 필터했습니다.');
  } else if (kind === 'benefits') {
    state.benefitSelected = ['shinhanlife', 'hellobot', 'wunari'];
    renderBenefits();
    switchTab('benefits');
    toast('혜택 비교 탭을 열었습니다.');
  }
}

function bindQuickLinks() {
  $$('[data-quick]').forEach((el) => {
    el.addEventListener('click', (ev) => {
      ev.preventDefault();
      const tab = el.dataset.quick;
      switchTab(tab);
      if (tab === 'chart') {
        setTimeout(() => {
          const form = $('#chart-form');
          if (form) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
      }
    });
  });
}

function bindFloatingCta() {
  $('#floating-cta')?.addEventListener('click', () => {
    switchTab('chart');
    setTimeout(() => {
      const form = $('#chart-form');
      if (form) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  });
}

boot();
