const mongoose = require('mongoose');
const User = require('../models/User');

const TEAM_STATS_TTL_MS = parseInt(process.env.CHECKIN_STATS_CACHE_TTL_MS || '120000', 10);
/** @type {Map<string, { stats: Map<string, object>, at: number }>} */
const teamStatsCache = new Map();

/**
 * Команда НОП: ТП/супервайзеры, у которых в профиле salesHeadId = этот НОП.
 * Если у НОП нет привязанных сотрудников — возвращает null (видит весь город, как раньше).
 * Иначе — список значений managerId (ObjectId строкой + username: в старых отметках хранился логин).
 */
async function getSalesHeadTeamManagerIds(user) {
  if (!user || user.role !== 'sales_head' || !user.id) return null;
  if (!mongoose.isValidObjectId(String(user.id))) return null;
  const members = await User.find({ salesHeadId: user.id }).select('_id username').lean();
  if (!members.length) return null;
  const ids = new Set();
  members.forEach((m) => {
    ids.add(String(m._id));
    if (m.username) ids.add(m.username);
  });
  return [...ids];
}

/**
 * Чьи отметки показывать на карте:
 * - НОП с командой → отметки команды;
 * - ТП/супервайзер, привязанный к НОП → только свои отметки;
 * - остальные → null (карта как раньше).
 */
async function getMapScopeManagerIds(user) {
  if (!user) return null;
  if (user.role === 'sales_head') return getSalesHeadTeamManagerIds(user);
  if (user.role === 'manager' && user.id && mongoose.isValidObjectId(String(user.id))) {
    const me = await User.findById(user.id).select('_id username salesHeadId').lean();
    if (!me || !me.salesHeadId) return null;
    return [String(me._id), me.username].filter(Boolean);
  }
  return null;
}

/** Добавляет к фильтру отметок ограничение по команде НОП (если команда задана). */
function withTeamCheckinFilter(filter, teamManagerIds) {
  if (!teamManagerIds) return filter;
  const teamCond = { managerId: { $in: teamManagerIds } };
  if (!filter || Object.keys(filter).length === 0) return teamCond;
  return { $and: [filter, teamCond] };
}

/**
 * Последняя отметка команды по каждому холодильнику (fridgeRef → { lastVisit, lastFridgeCondition, totalCheckins }).
 * Нужна карте НОП: показываем только точки, где отмечалась команда, и цвет по её последней отметке.
 */
async function getTeamCheckinStatsByFridge(teamManagerIds) {
  if (!teamManagerIds || !teamManagerIds.length) return new Map();
  const key = [...teamManagerIds].sort().join('|');
  const cached = teamStatsCache.get(key);
  if (cached && Date.now() - cached.at < TEAM_STATS_TTL_MS) return cached.stats;

  // require здесь, чтобы не тянуть модель Checkin в тесты, где она не нужна
  const Checkin = require('../models/Checkin');
  const { aggregateOptions } = require('./mongoQueryLimits');
  const rows = await Checkin.aggregate([
    { $match: { managerId: { $in: teamManagerIds }, fridgeRef: { $ne: null } } },
    { $sort: { visitedAt: -1 } },
    {
      $group: {
        _id: '$fridgeRef',
        lastVisit: { $first: '$visitedAt' },
        lastFridgeCondition: { $first: '$fridgeCondition' },
        totalCheckins: { $sum: 1 },
      },
    },
  ]).option(aggregateOptions());

  const stats = new Map();
  rows.forEach((row) => {
    stats.set(String(row._id), {
      lastVisit: row.lastVisit ?? null,
      lastFridgeCondition: row.lastFridgeCondition ?? null,
      totalCheckins: row.totalCheckins || 0,
    });
  });
  teamStatsCache.set(key, { stats, at: Date.now() });
  return stats;
}

function invalidateTeamCheckinStatsCache() {
  teamStatsCache.clear();
}

module.exports = {
  getSalesHeadTeamManagerIds,
  withTeamCheckinFilter,
  getTeamCheckinStatsByFridge,
  invalidateTeamCheckinStatsCache,
  getMapScopeManagerIds,
};
