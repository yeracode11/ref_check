#!/usr/bin/env node
/**
 * Привязать ТП/супервайзеров к НОП (поле User.salesHeadId).
 * НОП с привязанной командой видит только отметки своей команды; остальные НОП не меняются.
 *
 * По умолчанию — пробный запуск (ничего не пишет). Для записи добавьте --apply.
 *
 *   node scripts/assign-sales-head-team.js --head nop02 --users 02-BC1-101,02-BC1-201
 *   node scripts/assign-sales-head-team.js --head nop02 --users-file team.txt --apply
 *   node scripts/assign-sales-head-team.js --head nop02 --replace --users ... --apply
 *     (--replace — отвязать от этого НОП всех, кого нет в списке)
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const mongoose = require('mongoose');
const User = require('../models/User');

function parseArgs(argv) {
  const args = { apply: false, replace: false, users: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--replace') args.replace = true;
    else if (a === '--head') args.head = argv[++i];
    else if (a === '--users') args.users.push(...String(argv[++i] || '').split(','));
    else if (a === '--users-file') {
      args.users.push(...fs.readFileSync(argv[++i], 'utf8').split(/[\n,]/));
    }
  }
  args.users = [...new Set(args.users.map((u) => u.trim()).filter(Boolean))];
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.head || !args.users.length) {
    console.error('Нужно: --head <логин НОП> --users a,b,c [--apply] [--replace]');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/fridge_manager');

  const head = await User.findOne({ username: args.head }).lean();
  if (!head) throw new Error(`НОП ${args.head} не найден`);
  if (head.role !== 'sales_head') throw new Error(`${args.head} не НОП (role=${head.role})`);

  const users = await User.find({ username: { $in: args.users } }).lean();
  const found = new Set(users.map((u) => u.username));
  const missing = args.users.filter((u) => !found.has(u));
  if (missing.length) throw new Error(`Не найдены логины: ${missing.join(', ')}`);

  const problems = [];
  users.forEach((u) => {
    if (u.role !== 'manager') problems.push(`${u.username}: роль ${u.role}, ожидается manager`);
    if (head.cityId && u.cityId && String(u.cityId) !== String(head.cityId)) {
      problems.push(`${u.username}: другой город, чем у ${head.username}`);
    }
    if (u.salesHeadId && String(u.salesHeadId) !== String(head._id)) {
      problems.push(`${u.username}: уже привязан к другому НОП (${u.salesHeadId})`);
    }
  });
  if (problems.length) throw new Error(`Проверка не пройдена:\n  ${problems.join('\n  ')}`);

  const toAssign = users.filter((u) => String(u.salesHeadId || '') !== String(head._id));
  let toUnassign = [];
  if (args.replace) {
    toUnassign = await User.find({
      salesHeadId: head._id,
      username: { $nin: args.users },
    }).select('username').lean();
  }

  console.log(`НОП: ${head.username} (${head._id})`);
  console.log(`В списке: ${users.length}; привязать: ${toAssign.length}; уже привязаны: ${users.length - toAssign.length}`);
  toAssign.forEach((u) => console.log(`  + ${u.username}`));
  toUnassign.forEach((u) => console.log(`  - ${u.username}`));

  if (!args.apply) {
    console.log('Пробный запуск: ничего не записано. Добавьте --apply.');
  } else {
    if (toAssign.length) {
      const r = await User.updateMany(
        { _id: { $in: toAssign.map((u) => u._id) } },
        { $set: { salesHeadId: head._id } },
      );
      console.log(`Привязано: ${r.modifiedCount}`);
    }
    if (toUnassign.length) {
      const r = await User.updateMany(
        { _id: { $in: toUnassign.map((u) => u._id) } },
        { $set: { salesHeadId: null } },
      );
      console.log(`Отвязано: ${r.modifiedCount}`);
    }
    const team = await User.find({ salesHeadId: head._id }).select('username').sort({ username: 1 }).lean();
    console.log(`Команда ${head.username} (${team.length}): ${team.map((u) => u.username).join(', ')}`);
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message || err);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
