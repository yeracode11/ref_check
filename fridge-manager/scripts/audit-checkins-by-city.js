#!/usr/bin/env node
/**
 * Аудит отметок по городам: удалены ли checkins или просто не было визитов ТП.
 *
 *   node scripts/audit-checkins-by-city.js --since 2026-08-10
 *   node scripts/audit-checkins-by-city.js --since 2026-08-10 --code N4716824073
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const mongoose = require('mongoose');
const City = require('../models/City');
const Fridge = require('../models/Fridge');
const Checkin = require('../models/Checkin');

const sinceArg = process.argv.find((a, i) => process.argv[i - 1] === '--since') || '2026-08-10';
const codeArg = process.argv.find((a, i) => process.argv[i - 1] === '--code');
const BACKUP_COL = process.argv.find((a, i) => process.argv[i - 1] === '--backup') || 'checkins_bak18';

async function auditFridge(db, fridge) {
  const city = await City.findById(fridge.cityId).lean();
  const since = new Date(`${sinceArg}T00:00:00+05:00`);
  const after11 = new Date('2026-08-11T00:00:00+05:00');

  const cur = await Checkin.find({ fridgeRef: fridge._id }).sort({ visitedAt: -1 }).lean();
  const bakCol = db.collection(BACKUP_COL);
  const hasBak = !!(await bakCol.findOne({}, { projection: { _id: 1 } }));
  const bak = hasBak
    ? await bakCol.find({ fridgeRef: fridge._id }).sort({ visitedAt: -1 }).toArray()
    : [];

  const missing = hasBak
    ? bak.filter((b) => !cur.some((c) => String(c._id) === String(b._id)))
    : [];

  return {
    code: fridge.code,
    city: city?.name,
    cityCode: city?.code,
    address: fridge.address,
    warehouseStatus: fridge.warehouseStatus,
    totalCheckins: cur.length,
    visits: cur.map((c) => c.visitedAt.toISOString().slice(0, 10)),
    afterSince: cur.filter((c) => c.visitedAt >= since).length,
    beforeAug11_noAfter: cur.some((c) => c.visitedAt < after11)
      && !cur.some((c) => c.visitedAt >= after11),
    backupTotal: bak.length,
    deletedFromBackup: missing.length,
    deletedVisits: missing.map((c) => c.visitedAt.toISOString().slice(0, 10)),
  };
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/fridge_manager');
  const db = mongoose.connection.db;
  const since = new Date(`${sinceArg}T00:00:00+05:00`);
  const after11 = new Date('2026-08-11T00:00:00+05:00');
  const hasBak = !!(await db.collection(BACKUP_COL).findOne({}, { projection: { _id: 1 } }));

  if (codeArg) {
    const fridge = await Fridge.findOne({
      $or: [{ code: codeArg }, { number: codeArg }, { code: new RegExp(`^${codeArg}$`, 'i') }],
    }).lean();
    if (!fridge) {
      console.error('Fridge not found:', codeArg);
      process.exit(1);
    }
    console.log(JSON.stringify(await auditFridge(db, fridge), null, 2));
    await mongoose.disconnect();
    return;
  }

  const cities = await City.find({}).select('_id code name').sort({ code: 1 }).lean();
  const report = {
    since: sinceArg,
    backupCollection: hasBak ? BACKUP_COL : null,
    globalMissingSinceSince: 0,
    globalOrphansSinceSince: 0,
    cities: [],
    totals: {
      fridgesHadCheckinBeforeAug11_noAfter: 0,
      actuallyDeletedAfterAug11: 0,
    },
  };

  if (hasBak) {
    let batch = [];
    const cursor = db.collection(BACKUP_COL).find({ visitedAt: { $gte: since } }, { projection: { _id: 1 } });
    for await (const doc of cursor) {
      batch.push(doc._id);
      if (batch.length >= 5000) {
        const found = await Checkin.countDocuments({ _id: { $in: batch } });
        report.globalMissingSinceSince += batch.length - found;
        batch = [];
      }
    }
    if (batch.length) {
      const found = await Checkin.countDocuments({ _id: { $in: batch } });
      report.globalMissingSinceSince += batch.length - found;
    }
  }

  report.globalOrphansSinceSince = (await Checkin.aggregate([
    { $match: { visitedAt: { $gte: since }, fridgeRef: { $exists: true, $ne: null } } },
    { $lookup: { from: 'fridges', localField: 'fridgeRef', foreignField: '_id', as: 'f' } },
    { $match: { f: { $size: 0 } } },
    { $count: 'n' },
  ]))[0]?.n || 0;

  for (const city of cities) {
    const oids = (await Fridge.find({ cityId: city._id }).select('_id').lean()).map((f) => f._id);
    if (!oids.length) continue;

    const daily = await Checkin.aggregate([
      { $match: { fridgeRef: { $in: oids }, visitedAt: { $gte: since } } },
      { $project: { day: { $dateToString: { format: '%Y-%m-%d', date: '$visitedAt', timezone: 'Asia/Almaty' } } } },
      { $group: { _id: '$day', n: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);

    const installed = await Fridge.find({ cityId: city._id, warehouseStatus: { $in: ['installed', 'moved'] } }).select('_id').lean();
    let staleNoAfter = 0;
    let deletedAfter = 0;

    for (const f of installed) {
      const before = await Checkin.countDocuments({ fridgeRef: f._id, visitedAt: { $lt: after11 } });
      const after = await Checkin.countDocuments({ fridgeRef: f._id, visitedAt: { $gte: after11 } });
      if (before > 0 && after === 0) {
        staleNoAfter++;
        if (hasBak) {
          const bakAfter = await db.collection(BACKUP_COL).countDocuments({
            fridgeRef: f._id,
            visitedAt: { $gte: after11 },
          });
          if (bakAfter > 0) deletedAfter += 1;
        }
      }
    }

    report.totals.fridgesHadCheckinBeforeAug11_noAfter += staleNoAfter;
    report.totals.actuallyDeletedAfterAug11 += deletedAfter;

    report.cities.push({
      code: city.code,
      name: city.name,
      checkinsSinceSince: daily.reduce((s, d) => s + d.n, 0),
      daily: Object.fromEntries(daily.map((d) => [d._id, d.n])),
      installedNoVisitAfterAug11: staleNoAfter,
      deletedCheckinsAfterAug11: deletedAfter,
    });
  }

  console.log(JSON.stringify(report, null, 2));
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
