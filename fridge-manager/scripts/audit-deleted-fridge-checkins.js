#!/usr/bin/env node
/**
 * Полный аудит: удалённые холодильники и «осиротевшие» отметки (fridgeRef без холодильника).
 *
 *   node scripts/audit-deleted-fridge-checkins.js --city 02
 *   node scripts/audit-deleted-fridge-checkins.js --city 02 --since 2026-08-10
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const mongoose = require('mongoose');
const Fridge = require('../models/Fridge');
const Checkin = require('../models/Checkin');
const City = require('../models/City');

const cityArg = process.argv.find((a, i) => process.argv[i - 1] === '--city') || '02';
const sinceArg = process.argv.find((a, i) => process.argv[i - 1] === '--since');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/fridge_manager');
  const db = mongoose.connection.db;

  const city = await City.findOne({
    $or: [{ code: String(cityArg) }, { name: new RegExp(String(cityArg), 'i') }],
  }).lean();
  if (!city) {
    console.error('City not found:', cityArg);
    process.exit(1);
  }

  const since = sinceArg ? new Date(`${sinceArg}T00:00:00+05:00`) : new Date('2026-08-10T00:00:00+05:00');

  const bakCol = db.collection('fridges_bak18');
  const hasBackup = !!(await bakCol.findOne({}, { projection: { _id: 1 } }));
  const curIds = new Set(
    (await Fridge.find({ cityId: city._id }).select('_id').lean()).map((f) => String(f._id)),
  );

  let deletedFridges = [];
  if (hasBackup) {
    deletedFridges = (await bakCol.find({ cityId: city._id }).toArray())
      .filter((f) => !curIds.has(String(f._id)));
  }

  const delIds = deletedFridges.map((f) => f._id);

  const orphanMatch = {
    fridgeRef: { $exists: true, $ne: null },
    visitedAt: { $gte: since },
  };
  if (delIds.length) {
    // all orphans in city scope via backup fridge metadata
  }

  const orphans = await Checkin.aggregate([
    { $match: orphanMatch },
    {
      $lookup: {
        from: 'fridges',
        localField: 'fridgeRef',
        foreignField: '_id',
        as: 'fridge',
      },
    },
    { $match: { fridge: { $size: 0 } } },
    { $sort: { visitedAt: -1 } },
  ]);

  const cityOrphans = [];
  for (const c of orphans) {
    let meta = null;
    if (hasBackup) {
      meta = await bakCol.findOne({ _id: c.fridgeRef });
    }
    if (meta && String(meta.cityId) !== String(city._id)) continue;
    if (!meta && delIds.length) {
      const inDeleted = delIds.some((id) => String(id) === String(c.fridgeRef));
      if (!inDeleted) continue;
    }
    cityOrphans.push({ checkin: c, fridge: meta });
  }

  const byDay = {};
  for (const row of cityOrphans) {
    const day = row.checkin.visitedAt.toISOString().slice(0, 10);
    byDay[day] = (byDay[day] || 0) + 1;
  }

  const checkinsOnDeleted = delIds.length
    ? await Checkin.find({ fridgeRef: { $in: delIds } }).sort({ visitedAt: -1 }).lean()
    : [];

  const recentOnDeleted = checkinsOnDeleted.filter((c) => c.visitedAt >= since);

  const almFridgeIds = [...curIds].map((id) => new mongoose.Types.ObjectId(id));
  const d17 = new Date('2026-08-17T00:00:00+05:00');
  const d19 = new Date('2026-08-19T00:00:00+05:00');
  const aug1718 = await Checkin.countDocuments({
    fridgeRef: { $in: almFridgeIds },
    visitedAt: { $gte: d17, $lt: d19 },
  });

  const report = {
    city: { code: city.code, name: city.name },
    since: since.toISOString().slice(0, 10),
    deletedFridges: deletedFridges.length,
    deletedFridgesAllWarehouse: deletedFridges.every((f) => (f.warehouseStatus || 'warehouse') === 'warehouse'),
    orphanCheckinsSinceSince: cityOrphans.length,
    orphanCheckinsByDay: byDay,
    checkinsOnDeletedFridgesTotal: checkinsOnDeleted.length,
    checkinsOnDeletedFridgesSinceSince: recentOnDeleted.length,
    aug17_18CheckinsOnLiveFridges: aug1718,
    samples: {
      recentOrphans: cityOrphans.slice(0, 10).map(({ checkin: c, fridge: f }) => ({
        checkinId: c.id,
        visitedAt: c.visitedAt,
        fridgeId: c.fridgeId,
        deletedFridgeCode: f?.code,
        deletedFridgeAddress: f?.address,
        warehouseStatus: f?.warehouseStatus,
      })),
      recentOnDeleted: recentOnDeleted.slice(0, 5).map((c) => ({
        checkinId: c.id,
        visitedAt: c.visitedAt,
        fridgeRef: String(c.fridgeRef),
      })),
    },
  };

  console.log(JSON.stringify(report, null, 2));
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
