// 사주 원국 엔진 단위 테스트 (node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSaju, lunarToSolar, solarToLunar, isValidLunarDate, termInstant,
  jdnFromGregorian, dayIndexFromJdn, GAN, ZHI, tenGodOf,
} from '../src/saju-engine.js';

test('음력 → 양력 변환 (KARI 기반 korean-lunar-calendar 대조값)', () => {
  const cases = [
    [[2024, 1, 1, false], '2024-02-10'],
    [[2025, 6, 1, true], '2025-07-25'],
    [[2023, 2, 1, true], '2023-03-22'],
    [[2026, 11, 13, false], '2026-12-21'],
    [[2027, 1, 1, false], '2027-02-07'],
    [[1990, 4, 21, false], '1990-05-15'],
    [[1984, 1, 14, false], '1984-02-15'],
    [[2000, 1, 1, false], '2000-02-05'],
    [[2026, 1, 1, false], '2026-02-17'],
    [[2026, 12, 1, false], '2027-01-08'],
    [[1900, 1, 1, false], '1900-01-31'],
    [[1995, 8, 15, false], '1995-09-09'],
    [[2012, 7, 1, false], '2012-08-18'],
  ];
  for (const [[y, m, d, leap], expected] of cases) {
    const r = lunarToSolar(y, m, d, leap);
    assert.ok(r, `${y}-${m}-${d}${leap ? ' 윤달' : ''} 변환 실패`);
    assert.equal(`${r.year}-${String(r.month).padStart(2, '0')}-${String(r.day).padStart(2, '0')}`, expected);
  }
  // 윤달이 아닌 달을 윤달로 요청하면 무효
  assert.equal(lunarToSolar(2025, 5, 1, true), null);
  assert.equal(isValidLunarDate(2025, 6, 1, true), true);
  assert.equal(isValidLunarDate(2025, 5, 1, true), false);
});

test('양력 → 음력 왕복 변환', () => {
  const r = solarToLunar(2026, 12, 21);
  assert.deepEqual(r, { year: 2026, month: 11, day: 13, isLeap: false });
  assert.deepEqual(solarToLunar(2024, 2, 10), { year: 2024, month: 1, day: 1, isLeap: false });
  assert.equal(solarToLunar(2025, 7, 25).isLeap, true);
});

test('일주 기준: 2000-01-01 = 戊午 (KARI 대조)', () => {
  assert.equal(dayIndexFromJdn(jdnFromGregorian(2000, 1, 1)), 54);
  assert.equal(GAN[54 % 10] + ZHI[54 % 12], '戊午');
  assert.equal(dayIndexFromJdn(jdnFromGregorian(2024, 2, 10)), 40); // 甲辰
  assert.equal(GAN[40 % 10] + ZHI[40 % 12], '甲辰');
  assert.equal(dayIndexFromJdn(jdnFromGregorian(2026, 12, 21)), 5); // 己巳
  assert.equal(GAN[5 % 10] + ZHI[5 % 12], '己巳');
});

test('2024-02-10 (음력 설날) 12:00 → 甲辰 丙寅 甲辰 庚午', () => {
  const r = computeSaju({ calendar: 'solar', birth_date: '2024-02-10', birth_time: '12:00' });
  assert.equal(r.ok, true);
  assert.equal(r.chart.year_pillar, '甲辰');
  assert.equal(r.chart.month_pillar, '丙寅');
  assert.equal(r.chart.day_pillar, '甲辰');
  assert.equal(r.chart.hour_pillar, '庚午');
  assert.equal(r.chart.day_master, '甲');
  assert.equal(r.chart.day_master_element, 'wood');
  assert.deepEqual(r.chart.elements, { wood: 3, fire: 2, earth: 2, metal: 1, water: 0 });
  assert.equal(r.chart.total_chars, 8);
  assert.equal(r.chart.ten_gods['비견'], 2); // 년간 甲 + 월지 본기 甲
  assert.equal(r.chart.ten_gods['식신'], 1); // 월간 丙
  assert.equal(r.chart.ten_gods['상관'], 1); // 시지 본기 丁
  assert.equal(r.chart.ten_gods['편재'], 2); // 년지·일지 본기 戊
  assert.equal(r.chart.ten_gods['편관'], 1); // 시간 庚
  assert.equal(r.chart.pillars.day.stem_ten_god, '일간');
  assert.equal(r.chart.pillars.year.stem_ten_god, '비견');
  assert.equal(r.privacy.sent_to_server, false);
  assert.equal(r.privacy.stored, false);
});

test('음력 2024-01-01 입력은 양력 2024-02-10 과 같은 원국', () => {
  const solar = computeSaju({ calendar: 'solar', birth_date: '2024-02-10', birth_time: '12:00' });
  const lunar = computeSaju({ calendar: 'lunar', birth_date: '2024-01-01', birth_time: '12:00' });
  assert.equal(lunar.ok, true);
  assert.equal(lunar.input.solar_date, '2024-02-10');
  assert.equal(lunar.chart.year_pillar, solar.chart.year_pillar);
  assert.equal(lunar.chart.month_pillar, solar.chart.month_pillar);
  assert.equal(lunar.chart.day_pillar, solar.chart.day_pillar);
  assert.equal(lunar.chart.hour_pillar, solar.chart.hour_pillar);
});

test('절입 시각 경계: 2026 입춘 05:02 KST 전후로 년주·월주가 바뀐다', () => {
  assert.equal(termInstant(2026, 1).month, 2);
  assert.equal(termInstant(2026, 1).day, 4);
  assert.equal(termInstant(2026, 1).hour, 5);
  assert.equal(termInstant(2026, 1).minute, 2);
  const before = computeSaju({ calendar: 'solar', birth_date: '2026-02-04', birth_time: '04:30' });
  const after = computeSaju({ calendar: 'solar', birth_date: '2026-02-04', birth_time: '05:30' });
  assert.equal(before.chart.year_pillar, '乙巳');
  assert.equal(before.chart.month_pillar, '己丑');
  assert.equal(after.chart.year_pillar, '丙午');
  assert.equal(after.chart.month_pillar, '庚寅');
  assert.ok(before.chart.calculation_basis.term_boundary_warning);
});

test('야자시 규칙: 23:00 이후 다음 날 일주(기본) vs 같은 날', () => {
  const next = computeSaju({ calendar: 'solar', birth_date: '2024-02-10', birth_time: '23:30' });
  assert.equal(next.chart.day_pillar, '乙巳');
  assert.equal(next.chart.hour_pillar, '丙子');
  assert.equal(next.chart.calculation_basis.late_jasi_applied, true);
  const same = computeSaju({ calendar: 'solar', birth_date: '2024-02-10', birth_time: '23:30', late_jasi_rule: 'same_day' });
  assert.equal(same.chart.day_pillar, '甲辰');
  assert.equal(same.chart.hour_pillar, '甲子');
  assert.equal(same.chart.calculation_basis.late_jasi_applied, false);
  // 22:59 는 야자시가 아니다
  const late = computeSaju({ calendar: 'solar', birth_date: '2024-02-10', birth_time: '22:30' });
  assert.equal(late.chart.day_pillar, '甲辰');
  assert.equal(late.chart.calculation_basis.late_jasi_applied, false);
});

test('시간 모름: 시주 제외 6글자 계산', () => {
  const r = computeSaju({ calendar: 'solar', birth_date: '2024-02-10', time_unknown: true });
  assert.equal(r.ok, true);
  assert.equal(r.chart.hour_pillar, null);
  assert.equal(r.chart.total_chars, 6);
  assert.deepEqual(r.chart.elements, { wood: 3, fire: 1, earth: 2, metal: 0, water: 0 });
  assert.equal(r.chart.calculation_basis.time_unknown, true);
  assert.ok(r.chart.calculation_basis.time_unknown_assumption.includes('12:00'));
});

test('진태양시 보정 (서울 경도 127°E → 약 -28분)', () => {
  const plain = computeSaju({ calendar: 'solar', birth_date: '1990-05-15', birth_time: '10:00' });
  const tst = computeSaju({ calendar: 'solar', birth_date: '1990-05-15', birth_time: '10:00', true_solar_time: true, longitude: 127.0 });
  assert.equal(plain.chart.calculation_basis.true_solar_time, false);
  assert.equal(tst.chart.calculation_basis.true_solar_time, true);
  const corr = tst.chart.calculation_basis.true_solar_correction_min;
  assert.ok(corr < -20 && corr > -36, `correction=${corr}`);
  assert.equal(plain.chart.year_pillar, '庚午');
  assert.equal(plain.chart.month_pillar, '辛巳');
  assert.equal(plain.chart.day_pillar, '庚辰');
  // 1990-05-15 는 입하(05-06) 이후 망종 전 → 사월(巳)
  assert.equal(plain.chart.month_branch, '巳');
  // 경도 범위 오류
  const bad = computeSaju({ calendar: 'solar', birth_date: '1990-05-15', birth_time: '10:00', true_solar_time: true, longitude: 200 });
  assert.equal(bad.ok, false);
});

test('십성 계산 규칙', () => {
  // 일간 甲(0, wood yang) 기준
  assert.equal(tenGodOf(0, 0), '비견'); // 甲
  assert.equal(tenGodOf(0, 1), '겁재'); // 乙
  assert.equal(tenGodOf(0, 2), '식신'); // 丙
  assert.equal(tenGodOf(0, 3), '상관'); // 丁
  assert.equal(tenGodOf(0, 4), '편재'); // 戊
  assert.equal(tenGodOf(0, 5), '정재'); // 己
  assert.equal(tenGodOf(0, 6), '편관'); // 庚
  assert.equal(tenGodOf(0, 7), '정관'); // 辛
  assert.equal(tenGodOf(0, 8), '편인'); // 壬
  assert.equal(tenGodOf(0, 9), '정인'); // 癸
});

test('잘못된 입력은 ok:false 와 한국어 오류', () => {
  assert.equal(computeSaju({ calendar: 'solar', birth_date: '2024-02-30', birth_time: '12:00' }).ok, false);
  assert.equal(computeSaju({ calendar: 'solar', birth_date: '2024-02-10', birth_time: '25:00' }).ok, false);
  assert.equal(computeSaju({ calendar: 'lunar', birth_date: '2025-05-01', birth_time: '12:00', lunar_leap: true }).ok, false);
  assert.equal(computeSaju({ calendar: 'solar', birth_date: '1899-12-31', birth_time: '12:00' }).ok, false);
});

test('2026-12-21 10:00 → 丙午 庚子 己巳 己巳 (KARI 월주·일주 대조)', () => {
  const r = computeSaju({ calendar: 'solar', birth_date: '2026-12-21', birth_time: '10:00' });
  assert.equal(r.chart.year_pillar, '丙午');
  assert.equal(r.chart.month_pillar, '庚子');
  assert.equal(r.chart.day_pillar, '己巳');
  assert.equal(r.chart.hour_pillar, '己巳');
});
