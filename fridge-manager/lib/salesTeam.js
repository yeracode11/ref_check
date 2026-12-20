const mongoose = require('mongoose');
const User = require('../models/User');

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

/** Добавляет к фильтру отметок ограничение по команде НОП (если команда задана). */
function withTeamCheckinFilter(filter, teamManagerIds) {
  if (!teamManagerIds) return filter;
  const teamCond = { managerId: { $in: teamManagerIds } };
  if (!filter || Object.keys(filter).length === 0) return teamCond;
  return { $and: [filter, teamCond] };
}

module.exports = {
  getSalesHeadTeamManagerIds,
  withTeamCheckinFilter,
};
