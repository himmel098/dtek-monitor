import test from "node:test"
import assert from "node:assert/strict"
import { planAlert } from "../src/alerts.js"

const today = "2026-11-20", tomorrow = "2026-11-21"
const at = (clock = "07:00:00") => new Date(`${today}T${clock}Z`)
const day = (date, end = "10:00", status = "available") => ({ date, status, intervals: [{ start: "09:00", end, status: "off" }] })
const result = (daily = [day(today)], extra) => ({
  result: true, address: { region: "o", city: "Одеса", street: "<тест>", house: "1" },
  scheduleDate: today, updatedAt: { daily: "20.11.2026 08:00" },
  flags: { showTableFact: true, showTableSchedule: true },
  groups: [{ id: "1.1", name: "1.1", daily }], ...extra,
})
const seed = () => planAlert(result(), null, at()).state

test("first run and metadata-only refresh stay silent", () => {
  assert.equal(planAlert(result(), null, at()).message, null)
  assert.equal(planAlert(result(undefined, { updatedAt: { daily: "20.11.2026 09:00" } }), seed(), at()).message, null)
})

test("moves preserve the template and the exact 30-minute boundary", () => {
  const changed = result([day(today, "10:30")])
  const { message } = planAlert(changed, seed(), at("08:30:00"))
  assert.match(message, /09:00–10:00 → 09:00–10:30/u)
  assert.match(message, /&lt;тест&gt;/u)
  assert.doesNotMatch(planAlert(changed, seed(), at("08:31:00")).message, /09:00–10:00/u)
  assert.equal(planAlert(changed, seed(), at("09:01:00")).message, null)
})

test("stale, hidden and partial observations cannot replace the baseline", () => {
  const changed = [day(today, "11:00")]
  let state = seed()
  for (const input of [result(changed, { updatedAt: { daily: "19.11.2026 22:00" } }),
    result(changed, { flags: { showTableFact: false, showTableSchedule: true } }),
    result([day(today, "11:00", "partial")])]) {
    const plan = planAlert(input, state, at())
    assert.equal(plan.message, null)
    state = plan.state
  }
  assert.match(planAlert(result(changed), state, at()).message, /09:00–10:00 → 09:00–11:00/u)
})

test("tomorrow publication is emitted once and is compared by date after midnight", () => {
  const published = result([day(today), day(tomorrow, "12:00")])
  const plan = planAlert(published, seed(), at())
  assert.match(plan.message, /Опубліковано добовий графік/u)
  assert.equal(planAlert(published, plan.state, at()).message, null)
  const rollover = result([day(tomorrow, "12:00")], { scheduleDate: tomorrow, updatedAt: { daily: "21.11.2026 00:00" } })
  assert.equal(planAlert(rollover, plan.state, at("22:00:00")).message, null)
})

test("all non-stabilization notices notify, and their ending is reported once", () => {
  const outage = (sub_type) => result(undefined, { currentOutage: { reported: true, data: { sub_type } } })
  assert.equal(planAlert(outage("Стабілізаційне"), seed(), at()).message, null)
  assert.match(planAlert(outage("Невідоме"), seed(), at()).message, /Повідомлення ДТЕК/u)
  const plan = planAlert(outage("Екстрене"), seed(), at())
  assert.match(plan.message, /Аварійна подія/u)
  const ended = planAlert(result(), plan.state, at())
  assert.match(ended.message, /Аварійну подію завершено/u)
  assert.equal(planAlert(result(), ended.state, at()).message, null)
})

const now = new Date('2026-12-04T17:55:00Z')
const notice = { sub_type: 'Модернізація мереж для підвищення надійності', start_date: '12:01 04.12.2026', end_date: '20:00 04.12.2026', type: '1', sub_type_reason: ['GPV4.1'], voluntarily: null, cek: null }
const base = () => ({ result: true, address: { region: 'o', city: 'м. Одеса', street: 'вул. Аркадійське Плато', house: '9' }, scheduleDate: '2026-12-04', updatedAt: { daily: '04.12.2026 18:09' }, flags: { showTableFact: true, showTableSchedule: true }, groups: [], currentOutage: { reported: false, data: {} } })
const withNotice = (data = notice) => ({ ...base(), currentOutage: { reported: true, data } })
const baseline = () => planAlert(base(), null, now).state

test('real DTEK modernization record notifies with reason and exact dates', () => {
  const {message} = planAlert(withNotice(), baseline(), now)
  assert.match(message, /Планові роботи/)
  for (const text of [notice.sub_type, notice.start_date, notice.end_date]) assert.ok(message.includes(text))
  assert.doesNotMatch(message, /Аварійна подія/)
})
test('unchanged planned work is silent', () => {
  const first = planAlert(withNotice(), baseline(), now)
  assert.equal(planAlert(withNotice(), first.state, now).message, null)
})
test('changed end time notifies', () => {
  const previous = planAlert(withNotice(), baseline(), now).state
  assert.match(planAlert(withNotice({...notice, end_date: '21:00 04.12.2026'}), previous, now).message, /21:00 04.12.2026/)
})
test('existing event state does not swallow maintenance notice', () => {
  const previous = baseline()
  assert.match(planAlert(withNotice(), previous, now).message, /Планові роботи/)
})
test('first ever run remains silent', () => {
  assert.equal(planAlert(withNotice(), null, now).message, null)
})
test('removed notice does not claim confirmed restoration', () => {
  const previous = planAlert(withNotice(), baseline(), now).state
  const {message} = planAlert(base(), previous, now)
  assert.match(message, /Повідомлення про відключення знято/)
  assert.doesNotMatch(message, /живлення відновлено|Аварійну подію/)
})
test('planned works independent from hidden/stale daily schedule', () => {
  const result = withNotice(); result.flags = {}; result.updatedAt.daily = null
  assert.match(planAlert(result, baseline(), now).message, /Планові роботи/)
})
test('stabilization notices remain silent', () => {
  for (const sub_type of ['Стабілізаційне відключення', 'СТАБІЛІЗАЦІЙНЕ']) {
    assert.equal(planAlert(withNotice({...notice, sub_type}), baseline(), now).message, null)
  }
})
test('emergency repair is not mislabeled as planned', () => {
  const {message} = planAlert(withNotice({...notice, sub_type: 'Аварійні ремонтні роботи'}), baseline(), now)
  assert.match(message, /Аварійна подія/); assert.doesNotMatch(message, /Планові роботи/)
})
test('explicit planned repair notifies', () => {
  assert.match(planAlert(withNotice({...notice, sub_type: 'Планові ремонтні роботи'}), baseline(), now).message, /Планові роботи/)
})

test('unknown and other non-stabilization types notify without allowlist', () => {
  for (const sub_type of ['Невідомий статус', 'Ремонт кабелю', 'Інша причина']) {
    const {message} = planAlert(withNotice({...notice, sub_type}), baseline(), now)
    assert.match(message, /Повідомлення ДТЕК/); assert.ok(message.includes(sub_type))
  }
})
test('stabilization keyword in type is also filtered', () => {
  assert.equal(planAlert(withNotice({...notice, type: 'Стабілізаційне'}), baseline(), now).message, null)
})
test('changed start and reason both notify', () => {
  const previous = planAlert(withNotice(), baseline(), now).state
  for (const changed of [{...notice, start_date: '13:00 04.12.2026'}, {...notice, sub_type: 'Ремонт кабелю'}]) {
    assert.ok(planAlert(withNotice(changed), previous, now).message)
  }
})

const twoGroups = (first = [day(today)], second = [day(today, "12:00")]) => result(undefined, {
  groups: [{ id: "4.1", name: "4.1", daily: first }, { id: "4.2", name: "4.2", daily: second }],
})
const twoGroupSeed = () => planAlert(twoGroups(), null, at()).state
const groupSections = (message) => message.split("🔢 Черга ").slice(1)

test("a change in either group shows both current schedules in source order", () => {
  for (const changedGroup of [0, 1]) {
    const input = twoGroups()
    input.groups[changedGroup].daily[0].intervals[0].end = "13:00"
    const plan = planAlert(input, twoGroupSeed(), at())
    const sections = groupSections(plan.message)
    assert.equal(sections.length, 2)
    assert.match(sections[0], /^<b>4\.1<\/b>/u)
    assert.match(sections[1], /^<b>4\.2<\/b>/u)
    assert.match(sections[changedGroup], /Час відключення змінено/u)
    assert.doesNotMatch(sections[1 - changedGroup], /змінено|Додано|Скасовано/u)
    assert.match(sections[0], new RegExp(`Чинні відключення:</b> 09:00–${changedGroup === 0 ? "13:00" : "10:00"}`, "u"))
    assert.match(sections[1], new RegExp(`Чинні відключення:</b> 09:00–${changedGroup === 1 ? "13:00" : "12:00"}`, "u"))
    assert.equal(planAlert(input, plan.state, at()).message, null)
    assert.deepEqual(plan.state.dates[today].map(([id]) => id), ["4.1", "4.2"])
  }
})

test("both changed groups retain their edits and have exactly one blank separator", () => {
  const { message } = planAlert(twoGroups([day(today, "11:00")], [day(today, "13:00")]), twoGroupSeed(), at())
  assert.equal((message.match(/Час відключення змінено/gu) ?? []).length, 2)
  assert.match(message, /09:00–11:00\n\n🔢 Черга <b>4\.2<\/b>/u)
  assert.doesNotMatch(message, /\n\n\n🔢/u)
})

test("two groups without schedule changes stay silent, including on first run", () => {
  assert.equal(planAlert(twoGroups(), null, at()).message, null)
  assert.equal(planAlert(twoGroups(), twoGroupSeed(), at()).message, null)
})

test("an unchanged group with no outages is explicitly shown as none", () => {
  const empty = [{ date: today, status: "available", intervals: [] }]
  const previous = planAlert(twoGroups([day(today)], empty), null, at()).state
  const { message } = planAlert(twoGroups([day(today, "11:00")], empty), previous, at())
  assert.match(message, /🔢 Черга <b>4\.2<\/b>\n🔴 <b>Чинні відключення:<\/b> немає/u)
})

test("possible outages for an unchanged group are retained before the blank separator", () => {
  const input = twoGroups()
  input.groups[0].daily[0].intervals.push({ start: "14:00", end: "15:00", status: "possible_off" })
  const previous = planAlert(input, null, at()).state
  input.groups[1].daily[0].intervals[0].end = "13:00"
  const { message } = planAlert(input, previous, at())
  assert.match(message, /Можливі відключення:<\/b> 14:00–15:00\n\n🔢 Черга <b>4\.2<\/b>/u)
  assert.doesNotMatch(groupSections(message)[0], /Додано|змінено/u)
})

test("the unchanged group observes the exact end-plus-30-minutes boundary", () => {
  const input = twoGroups(undefined, [day(today, "13:00")])
  for (const [clock, expected] of [["08:30:00", "09:00–10:00"], ["08:30:01", "немає"]]) {
    const { message } = planAlert(input, twoGroupSeed(), at(clock))
    assert.match(groupSections(message)[0], new RegExp(`Чинні відключення:</b> ${expected}`, "u"))
  }
})

test("tomorrow-only edits show both tomorrow groups, not an unchanged date", () => {
  const initial = twoGroups([day(today), day(tomorrow)], [day(today, "12:00"), day(tomorrow, "12:00")])
  const previous = planAlert(initial, null, at()).state
  const input = structuredClone(initial)
  input.groups[1].daily[1].intervals[0].end = "13:00"
  const { message } = planAlert(input, previous, at("18:00:00"))
  assert.match(message, /21 листопада/u)
  assert.doesNotMatch(message, /20 листопада/u)
  assert.equal(groupSections(message).length, 2)
  assert.match(groupSections(message)[0], /09:00–10:00/u)
})

test("publishing tomorrow for one group includes the other available group", () => {
  const initial = twoGroups([day(today), day(tomorrow)], [day(today, "12:00")])
  const previous = planAlert(initial, null, at()).state
  const input = structuredClone(initial)
  input.groups[1].daily.push(day(tomorrow, "12:00"))
  const plan = planAlert(input, previous, at())
  assert.equal(groupSections(plan.message).length, 2)
  assert.doesNotMatch(groupSections(plan.message)[0], /Опубліковано/u)
  assert.match(groupSections(plan.message)[1], /Опубліковано добовий графік/u)
  assert.equal(planAlert(input, plan.state, at()).message, null)
})

test("unavailable or unknown peer schedules are not mislabeled as no outages", () => {
  for (const peer of [[], [day(today, "12:00", "unavailable")], [day(today, "12:00", "partial")],
    [{ date: today, status: "available", intervals: [{ start: "09:00", end: "12:00", status: "unknown" }] }]]) {
    const plan = planAlert(twoGroups([day(today, "11:00")], peer), twoGroupSeed(), at())
    assert.match(groupSections(plan.message)[1], /Чинні відключення:<\/b> дані недоступні/u)
    assert.doesNotMatch(groupSections(plan.message)[1], /немає|09:00–12:00/u)
    assert.deepEqual(new Map(plan.state.dates[today]).get("4.2"), new Map(twoGroupSeed().dates[today]).get("4.2"))
    assert.equal(planAlert(twoGroups(undefined, peer), twoGroupSeed(), at()).message, null)
  }
})

test("hidden or stale multi-group snapshots stay silent and retain baseline", () => {
  for (const extra of [{ updatedAt: { daily: "19.11.2026 23:00" } },
    { flags: { showTableFact: false, showTableSchedule: true } },
    { flags: { showTableFact: true, showTableSchedule: false } }]) {
    const input = { ...twoGroups([day(today, "11:00")]), ...extra }
    const previous = twoGroupSeed()
    const plan = planAlert(input, previous, at())
    assert.equal(plan.message, null)
    assert.deepEqual(plan.state.dates, previous.dates)
  }
})
