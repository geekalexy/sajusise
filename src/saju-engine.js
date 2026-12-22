// 사주시세 (SajuSise) — 브라우저·Node 공용 사주 원국 계산 엔진
// 100% 로컬 계산. 입력값을 저장하거나 외부로 전송하지 않는다.
// 월주·년주는 절입 시각(절기) 기준, 일주는 Julian Day Number 기준(2000-01-01 = 戊午).
// 음력→양력 변환 데이터: korean-lunar-calendar 0.4.0 (KARI 기반, MIT)
// 12절 입절 시각: lunar_python 1.5.0 (ShouXing, MIT) — 1900~2100, KST.
import { KOREAN_LUNAR_DATA, LUNAR_BASE_YEAR, LUNAR_MAX_YEAR } from './lunar-data.js';
import { SOLAR_TERMS, SOLAR_TERMS_START_YEAR, SOLAR_TERMS_END_YEAR, SOLAR_TERM_NAMES } from './solar-terms-data.js';

export const GAN = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
export const GAN_KO = ['갑', '을', '병', '정', '무', '기', '경', '신', '임', '계'];
export const ZHI = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
export const ZHI_KO = ['자', '축', '인', '묘', '진', '사', '오', '미', '신', '유', '술', '해'];
export const ELEMENT_KEYS = ['wood', 'fire', 'earth', 'metal', 'water'];
export const ELEMENT_KO = { wood: '목(木)', fire: '화(火)', earth: '토(土)', metal: '금(金)', water: '수(水)' };
export const ELEMENT_SHORT = { wood: '목', fire: '화', earth: '토', metal: '금', water: '수' };

const STEM_ELEMENT = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]; // 목 화 토 금 수
const BRANCH_ELEMENT = [4, 2, 0, 0, 2, 1, 1, 2, 3, 3, 2, 4]; // 子丑寅卯辰巳午未申酉戌亥
// 지지 본기(주 기운) 천간 인덱스: 子癸 丑己 寅甲 卯乙 辰戊 巳丙 午丁 未己 申庚 酉辛 戌戊 亥壬
const BRANCH_MAIN_STEM = [9, 5, 0, 1, 4, 2, 3, 5, 6, 7, 4, 8];
// 12절(월 시작 절기): 소한→축월(1), 입춘→인월(2), ... 대설→자월(0)
const TERM_BRANCH = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0];

const LUNAR_BASE = LUNAR_BASE_YEAR;
const LUNAR_DAYS_SMALL = 29;
const LUNAR_DAYS_BIG = 30;
const SOLAR_MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31, 29];
const SOLAR_LUNAR_DAY_DIFF = 43;

const lunarDayCache = new Map();
const solarDayCache = new Map();

function assertLunarYear(year) {
  if (!Number.isInteger(year) || year < LUNAR_BASE || year > LUNAR_MAX_YEAR) {
    throw new Error(`음력 데이터 범위는 ${LUNAR_BASE}~${LUNAR_MAX_YEAR}년입니다.`);
  }
}

function lunarDataOf(year) {
  assertLunarYear(year);
  return KOREAN_LUNAR_DATA[year - LUNAR_BASE];
}

export function lunarIntercalationMonth(year) {
  return (lunarDataOf(year) >>> 12) & 0x0f;
}

function lunarDays(year, month, isIntercalation) {
  const data = lunarDataOf(year);
  if (month === undefined || isIntercalation === undefined) {
    return (data >>> 17) & 0x1ff;
  }
  if (isIntercalation === true && ((data >>> 12) & 0x0f) === month) {
    return ((data >>> 16) & 0x01) > 0 ? LUNAR_DAYS_BIG : LUNAR_DAYS_SMALL;
  }
  return ((data >>> (12 - month)) & 0x01) > 0 ? LUNAR_DAYS_BIG : LUNAR_DAYS_SMALL;
}

function accumulateYearDays(year, cache, perYearFn) {
  if (cache.has(year)) return cache.get(year);
  let days;
  if (cache.has(year - 1) && year > LUNAR_BASE) {
    days = cache.get(year - 1) + perYearFn(year);
  } else {
    days = 0;
    for (let y = LUNAR_BASE; y <= year; y += 1) days += perYearFn(y);
  }
  cache.set(year, days);
  return days;
}

function lunarDaysBeforeBaseYear(year) {
  return accumulateYearDays(year, lunarDayCache, (y) => lunarDays(y));
}

function lunarDaysBeforeBaseMonth(year, month, isIntercalation) {
  let days = 0;
  if (year >= LUNAR_BASE && month > 0) {
    for (let m = 1; m <= month; m += 1) days += lunarDays(year, m, false);
    if (isIntercalation === true) {
      const im = lunarIntercalationMonth(year);
      if (im > 0 && im < month + 1) days += lunarDays(year, im, true);
    }
  }
  return days;
}

function lunarAbsDays(year, month, day, isIntercalation) {
  let days = lunarDaysBeforeBaseYear(year - 1) + lunarDaysBeforeBaseMonth(year, month - 1, true) + day;
  if (isIntercalation === true && lunarIntercalationMonth(year) === month) {
    days += lunarDays(year, month, false);
  }
  return days;
}

function isSolarLeapYearFromData(data) {
  return ((data >>> 30) & 0x01) > 0;
}

function solarDays(year, month) {
  const data = lunarDataOf(year);
  if (month !== undefined) {
    return month === 2 && isSolarLeapYearFromData(data) ? SOLAR_MONTH_DAYS[12] : SOLAR_MONTH_DAYS[month - 1];
  }
  return isSolarLeapYearFromData(data) ? 366 : 365;
}

function solarDaysBeforeBaseYear(year) {
  return accumulateYearDays(year, solarDayCache, (y) => solarDays(y));
}

function solarDaysBeforeBaseMonth(year, month) {
  let days = 0;
  for (let m = 1; m <= month; m += 1) days += solarDays(year, m);
  return days;
}

function solarAbsDays(year, month, day) {
  return solarDaysBeforeBaseYear(year - 1) + solarDaysBeforeBaseMonth(year, month - 1) + day - SOLAR_LUNAR_DAY_DIFF;
}

export function isValidLunarDate(year, month, day, isLeap = false) {
  try {
    if (![year, month, day].every(Number.isInteger)) return false;
    if (year < 1000 || year > 2050) return false;
    const value = year * 10000 + month * 100 + day;
    if (value < 10000101 || value > 20501118) return false;
    if (!(month > 0 && month < 13) || !(day > 0)) return false;
    if (isLeap && lunarIntercalationMonth(year) !== month) return false;
    return day <= lunarDays(year, month, isLeap);
  } catch {
    return false;
  }
}

/** 음력 → 양력. { year, month, day } 또는 null */
export function lunarToSolar(lunarYear, lunarMonth, lunarDay, isLeap = false) {
  if (!isValidLunarDate(lunarYear, lunarMonth, lunarDay, isLeap)) return null;
  const leap = isLeap === true && lunarIntercalationMonth(lunarYear) === lunarMonth;
  const absDays = lunarAbsDays(lunarYear, lunarMonth, lunarDay, leap);
  const solarYear = absDays < solarAbsDays(lunarYear + 1, 1, 1) ? lunarYear : lunarYear + 1;
  for (let month = 12; month >= 1; month -= 1) {
    const absDaysByMonth = solarAbsDays(solarYear, month, 1);
    if (absDays >= absDaysByMonth) {
      return { year: solarYear, month, day: absDays - absDaysByMonth + 1 };
    }
  }
  return null;
}

/** 양력 → 음력. { year, month, day, isLeap } 또는 null */
export function solarToLunar(solarYear, solarMonth, solarDay) {
  if (!(solarYear >= 1000 && solarYear <= 2050)) return null;
  const absDays = solarAbsDays(solarYear, solarMonth, solarDay);
  const lunarYear = absDays >= lunarAbsDays(solarYear, 1, 1, false) ? solarYear : solarYear - 1;
  for (let month = 12; month >= 1; month -= 1) {
    const absDaysByMonth = lunarAbsDays(lunarYear, month, 1, false);
    if (absDays >= absDaysByMonth) {
      let isLeap = false;
      if (lunarIntercalationMonth(lunarYear) === month) {
        isLeap = absDays >= lunarAbsDays(lunarYear, month, 1, true);
      }
      const lunarDay = absDays - lunarAbsDays(lunarYear, month, 1, isLeap) + 1;
      return { year: lunarYear, month, day: lunarDay, isLeap };
    }
  }
  return null;
}

// ───────────────────────── 절기·일주 계산 ─────────────────────────

function parseYmd(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) return null;
  return { year, month, day };
}

function parseHm(timeStr) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || ''));
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtYmd(p) {
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

function fmtHm(p) {
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

function wallMs(p) {
  return Date.UTC(p.year, p.month - 1, p.day, p.hour || 0, p.minute || 0);
}

function fromWallMs(ms) {
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

export function termInstant(year, termIndex) {
  if (year < SOLAR_TERMS_START_YEAR || year > SOLAR_TERMS_END_YEAR) return null;
  const code = SOLAR_TERMS[year - SOLAR_TERMS_START_YEAR][termIndex];
  if (!code) return null;
  return {
    year,
    month: Number(code.slice(0, 2)),
    day: Number(code.slice(2, 4)),
    hour: Number(code.slice(4, 6)),
    minute: Number(code.slice(6, 8)),
  };
}

function termWallMs(year, termIndex) {
  const t = termInstant(year, termIndex);
  if (!t) return null;
  return wallMs(t);
}

export function jdnFromGregorian(y, m, d) {
  const a = Math.floor((14 - m) / 12);
  const y2 = y + 4800 - a;
  const m2 = m + 12 * a - 3;
  return d + Math.floor((153 * m2 + 2) / 5) + 365 * y2 + Math.floor(y2 / 4) - Math.floor(y2 / 100) + Math.floor(y2 / 400) - 32045;
}

export function dayIndexFromJdn(jdn) {
  return (((jdn + 49) % 60) + 60) % 60;
}

/** 균시차(Equation of Time) 분 단위 근사식 (NOAA) */
export function equationOfTimeMinutes(year, month, day, hour = 12) {
  const start = Date.UTC(year, 0, 1);
  const doy = Math.floor((Date.UTC(year, month - 1, day) - start) / 86400000) + 1;
  const gamma = ((2 * Math.PI) / 365) * (doy - 1 + (hour - 12) / 24);
  return 229.18 * (
    0.000075
    + 0.001868 * Math.cos(gamma)
    - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma)
    - 0.040849 * Math.sin(2 * gamma)
  );
}

export function tenGodOf(dayGanIndex, targetGanIndex) {
  const de = STEM_ELEMENT[dayGanIndex];
  const te = STEM_ELEMENT[targetGanIndex];
  const samePolarity = dayGanIndex % 2 === targetGanIndex % 2;
  if (te === de) return samePolarity ? '비견' : '겁재';
  if (te === (de + 1) % 5) return samePolarity ? '식신' : '상관';
  if (te === (de + 2) % 5) return samePolarity ? '편재' : '정재';
  if (te === (de + 3) % 5) return samePolarity ? '편관' : '정관';
  return samePolarity ? '편인' : '정인';
}

function makePillar(ganIndex, zhiIndex, dayGanIndex, isDayPillar = false) {
  const mainStem = BRANCH_MAIN_STEM[zhiIndex];
  return {
    stem: GAN[ganIndex],
    stem_ko: GAN_KO[ganIndex],
    branch: ZHI[zhiIndex],
    branch_ko: ZHI_KO[zhiIndex],
    pillar: GAN[ganIndex] + ZHI[zhiIndex],
    stem_element: ELEMENT_KEYS[STEM_ELEMENT[ganIndex]],
    branch_element: ELEMENT_KEYS[BRANCH_ELEMENT[zhiIndex]],
    stem_element_ko: ELEMENT_KO[ELEMENT_KEYS[STEM_ELEMENT[ganIndex]]],
    branch_element_ko: ELEMENT_KO[ELEMENT_KEYS[BRANCH_ELEMENT[zhiIndex]]],
    stem_ten_god: isDayPillar ? '일간' : tenGodOf(dayGanIndex, ganIndex),
    branch_main_stem: GAN[mainStem],
    branch_main_stem_ko: GAN_KO[mainStem],
    branch_ten_god: tenGodOf(dayGanIndex, mainStem),
  };
}

export const DISCLAIMER = '사주는 전통 해석 기반 참고 정보이며 의료·법률·투자 판단을 대신하지 않습니다. 이 계산기는 해석·길흉 단정 없이 원국 사실(사주팔자·오행·십성)만 표시합니다.';

/**
 * @param {object} input
 * @param {'solar'|'lunar'} input.calendar
 * @param {string} input.birth_date "YYYY-MM-DD"
 * @param {string|null} [input.birth_time] "HH:MM"
 * @param {boolean} [input.time_unknown]
 * @param {boolean} [input.lunar_leap] 음력 윤달 여부
 * @param {boolean} [input.true_solar_time] 진태양시 보정
 * @param {number} [input.longitude] 출생지 경도(동경, 기본 127.0 = 서울)
 * @param {'next_day'|'same_day'} [input.late_jasi_rule]
 */
export function computeSaju(input = {}) {
  const calendar = input.calendar === 'lunar' ? 'lunar' : 'solar';
  const dateParts = parseYmd(input.birth_date);
  if (!dateParts) return { ok: false, error: '생년월일을 YYYY-MM-DD 형식으로 입력해 주세요.' };

  const timeUnknown = input.time_unknown === true || !input.birth_time;
  let timeParts = null;
  if (!timeUnknown) {
    timeParts = parseHm(input.birth_time);
    if (!timeParts) return { ok: false, error: '출생 시각을 HH:MM 형식으로 입력하거나 "시간 모름"을 선택해 주세요.' };
  }

  // 1) 음력 → 양력
  let solarDate = { ...dateParts };
  let lunarInfo = null;
  if (calendar === 'lunar') {
    const leap = input.lunar_leap === true;
    if (!isValidLunarDate(dateParts.year, dateParts.month, dateParts.day, leap)) {
      return { ok: false, error: '음력 날짜가 유효하지 않습니다(지원 범위 1900~2050년, 윤달은 해당 연도의 윤달만 선택 가능).' };
    }
    const conv = lunarToSolar(dateParts.year, dateParts.month, dateParts.day, leap);
    if (!conv) return { ok: false, error: '음력 날짜를 양력으로 변환할 수 없습니다.' };
    lunarInfo = {
      lunar: `${fmtYmd(dateParts)}${leap ? ' (윤달)' : ''}`,
      solar: fmtYmd(conv),
    };
    solarDate = conv;
  }

  if (solarDate.year < 1900 || solarDate.year > 2100) {
    return { ok: false, error: '지원 범위는 1900~2100년입니다.' };
  }

  // 2) 기준 시각(시간 모름 → 12:00 가정)
  let base = {
    year: solarDate.year,
    month: solarDate.month,
    day: solarDate.day,
    hour: timeUnknown ? 12 : timeParts.hour,
    minute: timeUnknown ? 0 : timeParts.minute,
  };

  // 3) 진태양시 보정
  const trueSolar = input.true_solar_time === true && !timeUnknown;
  let longitude = null;
  let eotMin = null;
  let correctionMin = null;
  let adjusted = { ...base };
  if (trueSolar) {
    longitude = Number.isFinite(Number(input.longitude)) ? Number(input.longitude) : 127.0;
    if (longitude < 124 || longitude > 132) {
      return { ok: false, error: '경도는 대한민국 범위(124~132°E)로 입력해 주세요.' };
    }
    eotMin = equationOfTimeMinutes(base.year, base.month, base.day, base.hour);
    correctionMin = 4 * (longitude - 135) + eotMin;
    adjusted = fromWallMs(wallMs(base) + Math.round(correctionMin * 60000));
  }

  const adjWall = wallMs(adjusted);

  // 4) 년주 (입춘 기준)
  const ipchunMs = termWallMs(adjusted.year, 1); // 2월 입춘
  if (ipchunMs === null) return { ok: false, error: '절기 데이터 범위를 벗어났습니다.' };
  const sajuYear = adjWall < ipchunMs ? adjusted.year - 1 : adjusted.year;
  const yearIdx = (((sajuYear - 1984) % 60) + 60) % 60;
  const yearGan = yearIdx % 10;
  const yearZhi = yearIdx % 12;

  // 5) 월주 (절입 시각 기준)
  const mIdx = adjusted.month - 1; // 0=1월 … 11=12월
  const thisTermMs = termWallMs(adjusted.year, mIdx);
  if (thisTermMs === null) return { ok: false, error: '절기 데이터 범위를 벗어났습니다.' };
  let termYear;
  let termIndex;
  if (adjWall >= thisTermMs) {
    termYear = adjusted.year;
    termIndex = mIdx;
  } else if (mIdx === 0) {
    termYear = adjusted.year - 1;
    termIndex = 11; // 전년도 대설 → 자월
  } else {
    termYear = adjusted.year;
    termIndex = mIdx - 1;
  }
  let termStart = termInstant(termYear, termIndex);
  const monthZhi = TERM_BRANCH[termIndex];
  const monthStep = (monthZhi - 2 + 12) % 12; // 寅월=0
  const monthGan = (2 * (yearGan % 5) + 2 + monthStep) % 10;

  // 다음 절기
  let nextTermYear = termYear;
  let nextTermIndex = termIndex + 1;
  if (nextTermIndex > 11) {
    nextTermIndex = 0;
    nextTermYear += 1;
  }
  const nextTerm = termInstant(nextTermYear, nextTermIndex);

  // 6) 일주 (자정/야자시 규칙)
  const lateJasiRule = input.late_jasi_rule === 'same_day' ? 'same_day' : 'next_day';
  let lateJasiApplied = false;
  let dayParts = { year: adjusted.year, month: adjusted.month, day: adjusted.day };
  let dayJdn = jdnFromGregorian(dayParts.year, dayParts.month, dayParts.day);
  if (!timeUnknown && adjusted.hour === 23 && lateJasiRule === 'next_day') {
    const nextDay = fromWallMs(wallMs({ year: adjusted.year, month: adjusted.month, day: adjusted.day, hour: 0, minute: 0 }) + 86400000);
    dayParts = { year: nextDay.year, month: nextDay.month, day: nextDay.day };
    dayJdn = jdnFromGregorian(dayParts.year, dayParts.month, dayParts.day);
    lateJasiApplied = true;
  }
  const dayIdx = dayIndexFromJdn(dayJdn);
  const dayGan = dayIdx % 10;
  const dayZhi = dayIdx % 12;

  // 7) 시주
  let hourGan = null;
  let hourZhi = null;
  if (!timeUnknown) {
    hourZhi = Math.floor(((adjusted.hour + 1) % 24) / 2);
    hourGan = (2 * (dayGan % 5) + hourZhi) % 10;
  }

  // 8) 기둥 객체
  const pillars = {
    year: makePillar(yearGan, yearZhi, dayGan),
    month: makePillar(monthGan, monthZhi, dayGan),
    day: makePillar(dayGan, dayZhi, dayGan, true),
    hour: timeUnknown ? null : makePillar(hourGan, hourZhi, dayGan),
  };

  // 9) 오행 분포 (천간 4 + 지지 4 본기 오행, 시간 모름이면 6글자)
  const elements = { wood: 0, fire: 0, earth: 0, metal: 0, water: 0 };
  const tenGods = { 비견: 0, 겁재: 0, 식신: 0, 상관: 0, 편재: 0, 정재: 0, 편관: 0, 정관: 0, 편인: 0, 정인: 0 };
  const presentPillars = [pillars.year, pillars.month, pillars.day];
  if (pillars.hour) presentPillars.push(pillars.hour);

  let yang = 0;
  let yin = 0;
  for (const p of presentPillars) {
    const sElem = p.stem_element;
    const bElem = p.branch_element;
    elements[sElem] += 1;
    elements[bElem] += 1;
    const stemIdx = GAN.indexOf(p.stem);
    const branchIdx = ZHI.indexOf(p.branch);
    if (stemIdx % 2 === 0) yang += 1; else yin += 1;
    if (branchIdx % 2 === 0) yang += 1; else yin += 1;
    // 십성: 일간 제외, 천간 + 지지 본기
    if (p !== pillars.day) tenGods[p.stem_ten_god] += 1;
    tenGods[p.branch_ten_god] += 1;
  }
  const totalChars = timeUnknown ? 6 : 8;
  const elementsPct = {};
  for (const k of ELEMENT_KEYS) {
    elementsPct[k] = Math.round((elements[k] / totalChars) * 1000) / 10;
  }

  const dayMasterElement = ELEMENT_KEYS[STEM_ELEMENT[dayGan]];
  const monthBranchKo = ZHI_KO[monthZhi];
  const currentTermName = SOLAR_TERM_NAMES[termIndex];

  // 절입일 경계 참고
  let termBoundaryWarning = null;
  const termDateStr = `${termStart.year}-${pad2(termStart.month)}-${pad2(termStart.day)}`;
  const nextTermDateStr = nextTerm ? `${nextTerm.year}-${pad2(nextTerm.month)}-${pad2(nextTerm.day)}` : null;
  const adjDateStr = `${adjusted.year}-${pad2(adjusted.month)}-${pad2(adjusted.day)}`;
  if (termDateStr === adjDateStr) {
    termBoundaryWarning = timeUnknown
      ? `출생일이 ${currentTermName} 절입일과 같습니다. 시간 모름으로 12:00 기준 ${ZHI_KO[monthZhi]}월로 판정했습니다 — 절입 시각 전후에 따라 월주가 달라질 수 있습니다.`
      : `출생일이 ${currentTermName} 절입일과 같습니다. 절입 시각(${pad2(termStart.hour)}:${pad2(termStart.minute)} KST) 이후이므로 ${ZHI_KO[monthZhi]}월로 계산했습니다.`;
  } else if (nextTerm && nextTermDateStr === adjDateStr) {
    termBoundaryWarning = timeUnknown
      ? `출생일이 ${SOLAR_TERM_NAMES[nextTermIndex]} 절입일과 같습니다. 시간 모름으로 12:00 기준 직전 절기(${currentTermName}) ${ZHI_KO[monthZhi]}월로 판정했습니다 — 절입 시각 전후에 따라 월주가 달라질 수 있습니다.`
      : `출생일이 ${SOLAR_TERM_NAMES[nextTermIndex]} 절입일과 같습니다. 절입 시각(${pad2(nextTerm.hour)}:${pad2(nextTerm.minute)} KST) 전이므로 직전 절기(${currentTermName}) 기준 ${ZHI_KO[monthZhi]}월로 계산했습니다.`;
  }

  const chart = {
    year_pillar: pillars.year.pillar,
    month_pillar: pillars.month.pillar,
    day_pillar: pillars.day.pillar,
    hour_pillar: pillars.hour ? pillars.hour.pillar : null,
    pillars,
    day_master: GAN[dayGan],
    day_master_ko: GAN_KO[dayGan],
    day_master_element: dayMasterElement,
    day_master_element_ko: ELEMENT_KO[dayMasterElement],
    elements,
    elements_pct: elementsPct,
    total_chars: totalChars,
    yin_yang: { yang, yin },
    ten_gods: tenGods,
    ten_gods_method: timeUnknown
      ? '천간(년·월)과 지지 본기(년·월·일) 기준, 일간 제외 — 시간 모름으로 시주 제외'
      : '천간(년·월·시)과 지지 본기(년·월·일·시) 기준, 일간 제외',
    month_branch: ZHI[monthZhi],
    month_branch_ko: monthBranchKo,
    current_term: {
      name: currentTermName,
      at: `${termStart.year}-${pad2(termStart.month)}-${pad2(termStart.day)} ${pad2(termStart.hour)}:${pad2(termStart.minute)} KST`,
    },
    next_term: nextTerm ? {
      name: SOLAR_TERM_NAMES[nextTermIndex],
      at: `${nextTerm.year}-${pad2(nextTerm.month)}-${pad2(nextTerm.day)} ${pad2(nextTerm.hour)}:${pad2(nextTerm.minute)} KST`,
    } : null,
    calculation_basis: {
      month_by: '절입 시각(절기) 기준',
      year_by: '입춘 절입 시각 기준',
      day_by: 'Julian Day Number (2000-01-01 = 戊午)',
      hour_by: '2시간 단위 시지(23:00~00:59 子시)',
      timezone: 'Asia/Seoul (KST, UTC+9)',
      true_solar_time: trueSolar,
      longitude: trueSolar ? longitude : null,
      equation_of_time_min: trueSolar ? Math.round(eotMin * 10) / 10 : null,
      true_solar_correction_min: trueSolar ? Math.round(correctionMin * 10) / 10 : null,
      late_jasi_rule: lateJasiRule,
      late_jasi_applied: lateJasiApplied,
      time_unknown: timeUnknown,
      time_unknown_assumption: timeUnknown ? '12:00 KST 기준(시주 제외)' : null,
      term_boundary_warning: termBoundaryWarning,
      lunar_conversion: lunarInfo,
      solar_terms_source: 'lunar_python 1.5.0 (ShouXing) 1900~2100, KST',
      lunar_calendar_source: 'korean-lunar-calendar 0.4.0 (KARI 기반) 1000~2050',
    },
  };

  const usedInput = {
    calendar,
    birth_date: fmtYmd(dateParts),
    solar_date: fmtYmd(solarDate),
    birth_time: timeUnknown ? null : fmtHm(timeParts),
    time_unknown: timeUnknown,
    lunar_leap: calendar === 'lunar' ? input.lunar_leap === true : null,
    true_solar_time: trueSolar,
    longitude: trueSolar ? longitude : null,
    late_jasi_rule: lateJasiRule,
  };

  const factLines = [
    `일간 ${GAN[dayGan]}${ELEMENT_KO[dayMasterElement]} · 음양 양(陽) ${yang} · 음(陰) ${yin}`,
    `오행 ${ELEMENT_KEYS.map((k) => `${ELEMENT_SHORT[k]} ${elements[k]}`).join(' · ')} (${totalChars}글자 기준)`,
    `월지 ${monthBranchKo}(${ZHI[monthZhi]}) · ${currentTermName} 절입(${chart.current_term.at}) 이후 기준` + (timeUnknown ? ' · 시주 제외(시간 모름)' : ''),
  ];

  return {
    ok: true,
    input: usedInput,
    chart,
    fact_lines: factLines,
    privacy: { sent_to_server: false, stored: false, local_calculation: true },
    disclaimer: DISCLAIMER,
  };
}

/** 브라우저 localStorage 저장 옵션(기본 OFF)을 쓰지 않음을 명시적으로 문서화한 상수 */
export const PRIVACY_NOTE = '이 계산은 브라우저(또는 MCP 호출 시 해당 프로세스) 안에서만 수행되며, 입력한 생년월일·시각은 서버로 전송되거나 어디에도 저장되지 않습니다.';
