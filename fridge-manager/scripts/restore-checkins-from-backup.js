#!/usr/bin/env node
/**
 * Восстановление отметок из коллекции-бэкапа (после mongorestore во временную коллекцию).
 * Вставляет только отсутствующие записи, затем синхронизирует карту (installed + GPS).
 *
 * Подготовка на сервере:
 *   docker exec fridge-mongodb mongorestore --gzip --archive=/backups/fridge_manager_YYYY-MM-DD.gz \
 *     --nsInclude='fridge_manager.checkins' --nsFrom='fridge_manager.checkins' \
 *     --nsTo='fridge_manager.checkins_restore_src'
 *
 *   node scripts/restore-checkins-from-backup.js \
 *     --source checkins_restore_src --from 2026-08-17 --to 2026-08-19 --city 02 --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const mongoose = require('mongoose');
const Checkin = require('../models/Checkin');
const Fridge = require('../models/Fridge');
const City = require('../models/City');
const { getNextSequence } = require('../models/Counter');
const { isLocationNearCity } = require('../lib/cityLocationValidation');
const { invalidateCheckinStatsCache } = require('../lib/checkinStatsCache');

const APPLY = process.argv.includes('--apply');
const sourceCol = process.argv.find((a, i) => process.argv[i - 1] === '--source') || 'checkins_restore_src';
const fromArg = process.argv.find((a, i) => process.argv[i - 1] === '--from');
const toArg = process.argv.find((a, i) => process.argv[i - 1] === '--to');
const cityArg = process.argv.find((a, i) => process.argv[i - 1] === '--city');
const TIMEZONE = 'Asia/Almaty';

function parseLocalDateStart(isoDate) {
  return new Date(`${isoDate}T00:00:00+05:00`);
}

function parseLocalDateEnd(isoDate) {
  const start = parseLocalDateStart(isoDate);
  start.setDate(start.getDate() + 1);
  return start;
}


async function syncFridgeFromCheckin(fridge, checkin, city) {
  if (!fridge || !checkin?.location?.coordinates) return false;
  if (!isLocationNearCity(checkin.location, city)) return false;

  const ws = fridge.warehouseStatus || 'warehouse';
  const coords = fridge.location?.coordinates;
  const hasGps = coords && coords[0] !== 0 && coords[1] !== 0;
  const needsUpdate = ws === 'warehouse' || ws === 'returned' || fridge.locationAtDepot !== false || !hasGps;
  if (!needsUpdate) return false;

  const history = Array.isArray(fridge.statusHistory) ? [...fridge.statusHistory] : [];
  if (ws === 'warehouse' || ws === 'returned') {
    history.push({
      status: 'installed',
      changedAt: new Date(),
      notes: 'Авто: восстановление карты по отметке из бэкапа',
    });
  }

  await Fridge.updateOne(
    { _id: fridge._id },
    {
      $set: {
        location: checkin.location,
        locationAtDepot: false,
        warehouseStatus: ws === 'moved' ? 'moved' : 'installed',
        ...(history.length ? { statusHistory: history } : {}),
      },
    },
  );
  return true;
}

async function main() {
  if (!fromArg || !toArg) {
    console.error('Usage: --source COL --from YYYY-MM-DD --to YYYY-MM-DD [--city CODE] [--apply]');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/fridge_manager');
  const db = mongoose.connection.db;
  const src = db.collection(sourceCol);

  const from = parseLocalDateStart(fromArg);
  const to = parseLocalDateEnd(toArg);

  const cityFilter = cityArg
    ? await City.findOne({
      $or: [{ code: String(cityArg) }, { name: new RegExp(String(cityArg), 'i') }],
    }).lean()
    : null;

  if (cityArg && !cityFilter) {
    console.error('[restore-checkins] City not found:', cityArg);
    process.exit(1);
  }

  let cityFridgeIds = null;
  if (cityFilter) {
    cityFridgeIds = new Set(
      (await Fridge.find({ cityId: cityFilter._id }).select('_id').lean()).map((f) => String(f._id)),
    );
  }

  const cityById = new Map(
    (await City.find({}).select('_id code name').lean()).map((c) => [String(c._id), c]),
  );

  const backupRows = await src.find({
    visitedAt: { $gte: from, $lt: to },
    fridgeRef: { $exists: true, $ne: null },
  }).toArray();

  const stats = {
    backupRows: backupRows.length,
    inserted: 0,
    skippedExists: 0,
    skippedScope: 0,
    skippedNoFridge: 0,
    fridgesSynced: 0,
  };

  const latestByFridge = new Map();

  for (const row of backupRows) {
    if (cityFridgeIds && !cityFridgeIds.has(String(row.fridgeRef))) {
      stats.skippedScope += 1;
      continue;
    }

    const exists = await Checkin.findOne({ _id: row._id }).select('_id').lean();
    if (exists) {
      stats.skippedExists += 1;
    } else {
      const fridge = await Fridge.findById(row.fridgeRef).lean();
      if (!fridge) {
        stats.skippedNoFridge += 1;
        continue;
      }

      if (APPLY) {
        let numericId = row.id;
        if (numericId == null) {
          numericId = await getNextSequence('checkin');
        } else {
          const idTaken = await Checkin.findOne({ id: numericId }).select('_id').lean();
          if (idTaken) numericId = await getNextSequence('checkin');
        }

        const doc = { ...row, id: numericId };
        delete doc.__v;
        await Checkin.create(doc);
      }
      stats.inserted += 1;
    }

    const key = String(row.fridgeRef);
    if (!latestByFridge.has(key) || row.visitedAt > latestByFridge.get(key).visitedAt) {
      latestByFridge.set(key, row);
    }
  }

  for (const [fridgeId, checkinRow] of latestByFridge) {
    const fridge = await Fridge.findById(fridgeId).lean();
    if (!fridge) continue;
    const city = cityById.get(String(fridge.cityId));
    if (!city) continue;

    if (APPLY) {
      const synced = await syncFridgeFromCheckin(fridge, checkinRow, city);
      if (synced) stats.fridgesSynced += 1;
    } else {
      const ws = fridge.warehouseStatus || 'warehouse';
      if (ws === 'warehouse' || ws === 'returned' || fridge.locationAtDepot !== false) {
        stats.fridgesSynced += 1;
        console.log('[restore-checkins] would sync fridge', city.code, fridge.code);
      }
    }
  }

  if (APPLY && (stats.inserted > 0 || stats.fridgesSynced > 0)) {
    invalidateCheckinStatsCache();
  }

  console.log('[restore-checkins]', JSON.stringify({
    apply: APPLY,
    source: sourceCol,
    from: fromArg,
    to: toArg,
    city: cityFilter?.code || 'all',
    timezone: TIMEZONE,
    ...stats,
  }, null, 2));

  if (!APPLY) console.log('[restore-checkins] DRY RUN — add --apply');
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
