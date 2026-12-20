const test = require('node:test');
const assert = require('node:assert');
const User = require('../models/User');
const { getSalesHeadTeamManagerIds, withTeamCheckinFilter } = require('../lib/salesTeam');

test('withTeamCheckinFilter: без команды фильтр не меняется', () => {
  const f = { fridgeId: { $in: ['1'] } };
  assert.strictEqual(withTeamCheckinFilter(f, null), f);
});

test('withTeamCheckinFilter: пустой фильтр → только команда', () => {
  assert.deepStrictEqual(withTeamCheckinFilter({}, ['a']), { managerId: { $in: ['a'] } });
});

test('withTeamCheckinFilter: город + команда через $and', () => {
  const f = { fridgeId: { $in: ['1'] } };
  assert.deepStrictEqual(withTeamCheckinFilter(f, ['a']), {
    $and: [f, { managerId: { $in: ['a'] } }],
  });
});

test('getSalesHeadTeamManagerIds: не НОП → null', async () => {
  assert.strictEqual(await getSalesHeadTeamManagerIds({ role: 'manager', id: '6a2622580bb4acb6ad3b915a' }), null);
  assert.strictEqual(await getSalesHeadTeamManagerIds(null), null);
});

test('getSalesHeadTeamManagerIds: НОП без команды → null, с командой → _id и логины', async (t) => {
  const head = { role: 'sales_head', id: '6a2622580bb4acb6ad3b915a' };
  let members = [];
  t.mock.method(User, 'find', (query) => {
    assert.deepStrictEqual(query, { salesHeadId: head.id });
    return { select: () => ({ lean: async () => members }) };
  });
  assert.strictEqual(await getSalesHeadTeamManagerIds(head), null);
  members = [{ _id: '6a8d1b6093774003fb8fa7c6', username: '02-BC1-101' }];
  assert.deepStrictEqual(await getSalesHeadTeamManagerIds(head), ['6a8d1b6093774003fb8fa7c6', '02-BC1-101']);
});

test('getTeamCheckinStatsByFridge: пустая команда → пустая карта', async () => {
  const { getTeamCheckinStatsByFridge } = require('../lib/salesTeam');
  assert.strictEqual((await getTeamCheckinStatsByFridge(null)).size, 0);
  assert.strictEqual((await getTeamCheckinStatsByFridge([])).size, 0);
});

test('getTeamCheckinStatsByFridge: последняя отметка команды по fridgeRef, с кэшем', async (t) => {
  const Checkin = require('../models/Checkin');
  const { getTeamCheckinStatsByFridge, invalidateTeamCheckinStatsCache } = require('../lib/salesTeam');
  invalidateTeamCheckinStatsCache();
  let calls = 0;
  t.mock.method(Checkin, 'aggregate', (pipeline) => {
    calls += 1;
    assert.deepStrictEqual(pipeline[0].$match.managerId, { $in: ['02-BC1-101'] });
    return {
      option: async () => [
        { _id: 'f1', lastVisit: new Date('2026-12-01'), lastFridgeCondition: 'working', totalCheckins: 3 },
      ],
    };
  });
  const stats = await getTeamCheckinStatsByFridge(['02-BC1-101']);
  assert.strictEqual(stats.get('f1').totalCheckins, 3);
  await getTeamCheckinStatsByFridge(['02-BC1-101']);
  assert.strictEqual(calls, 1);
  invalidateTeamCheckinStatsCache();
});

test('getMapScopeManagerIds: супервайзер НОП → только свои id, без НОП → null', async (t) => {
  const { getMapScopeManagerIds } = require('../lib/salesTeam');
  let me = { _id: '6a8d1b6093774003fb8fa7c6', username: '02-BC1-101', salesHeadId: '6a2622580bb4acb6ad3b915a' };
  t.mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => me }) }));
  const user = { role: 'manager', id: '6a8d1b6093774003fb8fa7c6', username: '02-BC1-101' };
  assert.deepStrictEqual(await getMapScopeManagerIds(user), ['6a8d1b6093774003fb8fa7c6', '02-BC1-101']);
  me = { ...me, salesHeadId: null };
  assert.strictEqual(await getMapScopeManagerIds(user), null);
  assert.strictEqual(await getMapScopeManagerIds({ role: 'accountant', id: '6a8d1b6093774003fb8fa7c6' }), null);
});
