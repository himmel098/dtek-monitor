import assert from 'node:assert/strict'
import test from 'node:test'
import { collectHttp } from '../src/monitor-http.js'

const config = {
  region: 'o', city: 'м. Одеса', street: 'вул. Аркадійське Плато', house: '9',
  url: 'https://www.dtek-oem.com.ua/ua/shutdowns',
}
const page = {
  ok: true,
  status: 200,
  url: config.url,
  redirected: false,
  headers: { getSetCookie: () => [], get: (name) => name === 'content-type' ? 'text/html; charset=utf-8' : null },
  text: async () => `<meta name="ajaxUrl" content="/ua/ajax">
<script>
DisconSchedule.streets = {"м. Одеса":["вул. Аркадійське Плато"]};
DisconSchedule.fact = {"update":"30.12.2026 08:00","today":1798581600,"data":{}};
DisconSchedule.preset = {"time_zone":{},"days":{},"data":{}};
</script>`,
}
const addressResponse = {
  ok: true,
  status: 200,
  headers: { get: () => 'application/json' },
  json: async () => ({ result: true, data: { '9': { sub_type_reason: [] } } }),
}

test('retries a transient network failure and completes the DTEK lookup', async () => {
  let calls = 0
  const request = async (url, options) => {
    calls++
    if (calls === 1) {
      const cause = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })
      throw new TypeError('fetch failed', { cause })
    }
    assert.equal(options.method ?? 'GET', calls === 3 ? 'POST' : 'GET')
    return calls === 3 ? addressResponse : page
  }
  const result = await collectHttp(config, request)
  assert.equal(result.result, true)
  assert.equal(result.address.street, 'вул. Аркадійське Плато')
  assert.equal(result.address.matchedHouse, '9')
  assert.equal(calls, 3)
})

test('does not retry a DTEK HTTP response failure', async () => {
  let calls = 0
  const request = async () => {
    calls++
    return { ...page, ok: false, status: 503 }
  }
  await assert.rejects(collectHttp(config, request), /DTEK page HTTP 503/u)
  assert.equal(calls, 1)
})
