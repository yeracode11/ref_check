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

test('getSalesHeadMapManagerIds: вся команда, выбранный супервайзер, чужой игнорируется', async (t) => {
  const { getSalesHeadMapManagerIds } = require('../lib/salesTeam');
  const head = { role: 'sales_head', id: '6a2622580bb4acb6ad3b915a' };
  const members = [
    { _id: '6a8d1b6093774003fb8fa7c6', username: '02-BC1-101' },
    { _id: '6a8d1b7a93774003fb8fa8d6', username: '02-BC1-201' },
  ];
  t.mock.method(User, 'find', () => {
    const q = { select: () => q, sort: () => q, lean: async () => members };
    return q;
  });
  assert.strictEqual((await getSalesHeadMapManagerIds(head, '')).length, 4);
  assert.deepStrictEqual(
    await getSalesHeadMapManagerIds(head, '6a8d1b7a93774003fb8fa8d6'),
    ['6a8d1b7a93774003fb8fa8d6', '02-BC1-201'],
  );
  assert.strictEqual((await getSalesHeadMapManagerIds(head, 'someone-else')).length, 4);
});
