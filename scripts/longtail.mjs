// 주소는 오늘의 가격·순위와 무관하게 서비스 ID와 분류 코드로 고정한다.
const billing = [
  ['single', '사주·운세 건별 결제 가격', ['one_time'], '상품명에 적힌 수량과 풀이 범위를 확인하세요.'],
  ['subscription', '운세 앱 구독료와 광고 제거 비용', ['subscription'], '구독 기간과 자동 갱신 여부는 상품마다 다를 수 있습니다.'],
  ['pass', '만세력·운세 기간권 가격', ['pass'], '기간권은 이용 일수에 따라 총 결제액이 달라집니다.'],
  ['coins', '운세 앱 하트·토큰·촛불 충전 가격', ['coin_pack'], '충전 금액과 풀이 한 번에 드는 금액은 다릅니다. 이용할 때 필요한 수량을 따로 확인하세요.'],
  ['bundle', '사주 묶음 상품 가격과 구성', ['bundle'], '묶음에 포함된 풀이가 필요한 항목인지 먼저 살펴보세요.'],
  ['consult', '사주 상담 건당 가격과 30초 요금', ['per_session', 'per_30s'], '30초 단가와 상담 한 건의 가격은 기준이 달라 직접 비교할 수 없습니다.'],
];

export function menus(service, categories) {
  return categories.filter(({ id }) => {
    const cell = service.categories?.[id];
    return cell?.supported === true && ['A', 'B'].includes(cell.confidence);
  });
}

export function comparisonPages(services, categories) {
  const pages = [];
  const sorted = services.filter(s => ['A', 'B'].includes(s.confidence))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const [i, s] of sorted.entries()) {
    pages.push({ kind: 'service', slug: `service-${s.id}`, h1: `${s.name} 가격과 무료 범위`, providers: [s] });
    for (const c of menus(s, categories)) {
      pages.push({ kind: 'menu', slug: `service-${s.id}-${c.id}`, h1: `${s.name} ${c.name} 가격과 이용 조건`,
        category: c.id, providers: [s] });
    }
    for (const other of sorted.slice(i + 1)) {
      pages.push({ kind: 'pair', slug: `${s.id}-vs-${other.id}`, h1: `${s.name} vs ${other.name} 가격·제공 범위 비교`,
        providers: [s, other] });
    }
  }
  for (const [key, h1, units, guide] of billing) {
    pages.push({ kind: 'billing', slug: `payment-${key}`, h1, units, guide });
  }
  return pages;
}

export function validateSlugs(categories, pages) {
  // 정리표가 없는 카테고리도 과거 주소(301)로 예약한다.
  const reserved = new Set(['index', ...categories.map(c => c.id)]);
  for (const page of pages) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(page.slug) || reserved.has(page.slug)) {
      throw new Error(`잘못되거나 중복된 /q/ 주소: ${page.slug}`);
    }
    if (page.category && !categories.some(c => c.id === page.category)) throw new Error(`알 수 없는 분류: ${page.category}`);
    reserved.add(page.slug);
  }
}

// 가격은 호출자가 최신 스냅샷에서 검증한 행만 받는다. 메뉴 가격으로 충전권 등을 대체하지 않는다.
export function comparisonFacts(pg, categories, eligible, formatWon, units) {
  const cat = categories.find(c => c.id === pg.category);
  const products = eligible.filter(it => pg.units ? pg.units.includes(it.price_type) :
    pg.providers.some(s => s.id === it.service_id) && (!cat || it.category.includes(cat.id)));
  const profiles = (pg.providers || []).map(s => {
    const supported = menus(s, categories).filter(c => s.categories[c.id].availability !== 'preparing');
    const free = supported.filter(c => s.categories[c.id].free === true);
    const prices = products.filter(it => it.service_id === s.id);
    const cell = cat && s.categories[cat.id];
    let freeText = free.length ? free.map(c => c.name).join(', ') : '무료 범위 미확인';
    if (cell) {
      freeText = '무료 여부 미확인';
      if (cell.free === true) freeText = cell.note || '무료 제공 확인';
      if (cell.free === false) freeText = cell.note?.includes('첫 장 무료') ? '첫 장 무료, 전체 풀이 유료' : '전체 풀이 유료';
      if (cell.availability === 'preparing') freeText = '판매 준비 중으로 이용 조건 미확인';
    }
    const priceText = prices.length ? prices.map(it => {
      const labels = [units[it.price_type]];
      if (it.first_purchase_only) labels.push('첫 결제 한정');
      if (it.status === 'unchanged_unverified') labels.push('이전 확인가');
      return `${it.product_name} ${formatWon(it.final_price_krw)}(${labels.join(', ')})`;
    }).join(', ')
      : '확인된 유료 가격이 없습니다.';
    return { service: s, supported, freeText, priceText, count: prices.length };
  });
  let answer, guide;
  if (cat) {
    const profile = profiles[0];
    answer = profile.service.categories[cat.id].availability === 'preparing'
      ? `${profile.service.name}의 ${cat.name} 메뉴는 판매 준비 중으로 기록돼 있습니다. 판매가와 이용 조건은 출시 후 확인이 필요합니다.`
      : `${profile.service.name}의 ${cat.name} 메뉴는 제공이 확인됐습니다. ${profile.freeText}. ${profile.priceText}`;
    guide = '무료 미리보기와 전체 풀이의 범위가 다를 수 있습니다. 가격 미확인은 무료를 뜻하지 않습니다.';
  } else if (pg.kind === 'pair') {
    const [left, right] = profiles;
    const common = left.supported.filter(c => right.supported.includes(c));
    answer = `두 서비스에서 공통으로 확인한 메뉴는 ${common.length ? common.map(c => c.name).join(', ') + '입니다.' : '없습니다.'}`;
    guide = profiles.map(p => `${p.service.name} 무료 범위 — ${p.freeText}`).join(' / ');
  } else if (pg.kind === 'service') {
    const p = profiles[0];
    answer = `${p.service.name}에서 확인한 메뉴는 ${p.supported.length}개입니다. 무료 범위 — ${p.freeText}. 유료 가격 확인 상품은 ${p.count}개입니다.`;
    guide = '무료로 표시한 메뉴에서도 세부 풀이와 추가 이용권은 별도 조건이 있을 수 있습니다.';
  } else {
    const names = [...new Set(products.map(it => it.service_name))];
    answer = names.length ? `${names.join(', ')}에서 ${products.length}개 상품의 가격을 확인했습니다.` : '현재 확인된 상품 가격이 없습니다.';
    guide = pg.guide;
  }
  return { products, profiles, answer, guide };
}
