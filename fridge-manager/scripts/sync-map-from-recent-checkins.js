#!/usr/bin/env node
/**
 * Синхронизация карты с недавними отметками ТП:
 * для холодильников с отметкой в период — installed, GPS из отметки, locationAtDepot: false.
 *
 *   node scripts/sync-map-from-recent-checkins.js --days 2 --city 02 --dry-run
 *   node scripts/sync-map-from-recent-checkins.js --days 2 --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const mongoose = require('mongoose');
const Fridge = require('../models/Fridge');
const Checkin = require('../models/Checkin');
const City = require('../models/City');
const { isLocationNearCity } = require('../lib/cityLocationValidation');
const { invalidateCheckinStatsCache } = require('../lib/checkinStatsCache');

const APPLY = process.argv.includes('--apply');
const daysArg = parseInt(process.argv.find((a, i) => process.argv[i - 1] === '--days') || '2', 10);
const cityArg = process.argv.find((a, i) => process.argv[i - 1] === '--city');
const TIMEZONE = 'Asia/Almaty';

function startOfLocalDaysAgo(days) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parseInt(parts.find((p) => p.type === type)?.value || '0', 10);
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const utcMidnight = Date.UTC(y, m - 1, d - Math.max(0, days - 1));
  return new Date(utcMidnight - 5 * 3600000);
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/fridge_manager');

  const since = startOfLocalDaysAgo(Number.isFinite(daysArg) ? daysArg : 2);
  const cityFilter = cityArg
    ? await City.findOne({
      $or: [{ code: String(cityArg) }, { name: new RegExp(String(cityArg), 'i') }],
    }).lean()
    : null;

  if (cityArg && !cityFilter) {
    console.error('[sync-map] City not found:', cityArg);
    process.exit(1);
  }

  const checkinQuery = {
    visitedAt: { $gte: since },
    fridgeRef: { $exists: true, $ne: null },
    'location.coordinates.0': { $exists: true, $ne: 0 },
    'location.coordinates.1': { $exists: true, $ne: 0 },
  };

  const checkins = await Checkin.find(checkinQuery)
    .select('fridgeRef visitedAt location')
    .sort({ visitedAt: -1 })
    .lean();

  const latestByFridge = new Map();
  for (const c of checkins) {
    const key = String(c.fridgeRef);
    if (!latestByFridge.has(key)) latestByFridge.set(key, c);
  }

  const cityById = new Map(
    (await City.find({}).select('_id code name').lean()).map((c) => [String(c._id), c]),
  );

  const stats = { scanned: latestByFridge.size, updated: 0, skippedCity: 0, skippedScope: 0, skippedFar: 0 };

  for (const [fridgeId, checkin] of latestByFridge) {
    const fridge = await Fridge.findById(fridgeId)
      .select('_id code cityId warehouseStatus locationAtDepot location statusHistory')
      .lean();
    if (!fridge) continue;

    if (cityFilter && String(fridge.cityId) !== String(cityFilter._id)) {
      stats.skippedScope += 1;
      continue;
    }

    const city = cityById.get(String(fridge.cityId));
    if (!city || !isLocationNearCity(checkin.location, city)) {
      stats.skippedFar += 1;
      continue;
    }

    const ws = fridge.warehouseStatus || 'warehouse';
    const coords = fridge.location?.coordinates;
    const hasGps = coords && coords[0] !== 0 && coords[1] !== 0;
    const onMap = (ws === 'installed' || ws === 'moved')
      || ((ws === 'warehouse' || ws === 'returned') && fridge.locationAtDepot === false);

    const needsUpdate = ws === 'warehouse'
      || ws === 'returned'
      || fridge.locationAtDepot !== false
      || !hasGps;

    if (!needsUpdate && onMap) continue;

    stats.updated += 1;
    if (!APPLY) {
      console.log('[sync-map] would update', city.code, fridge.code, 'ws=', ws, '-> installed');
      continue;
    }

    const history = Array.isArray(fridge.statusHistory) ? [...fridge.statusHistory] : [];
    if (ws === 'warehouse' || ws === 'returned') {
      history.push({
        status: 'installed',
        changedAt: new Date(),
        notes: 'Авто: синхронизация карты по отметке ТП',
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
  }

  if (APPLY && stats.updated > 0) {
    invalidateCheckinStatsCache();
  }

  console.log('[sync-map]', JSON.stringify({
    apply: APPLY,
    since: since.toISOString(),
    city: cityFilter?.code || 'all',
    ...stats,
  }, null, 2));

  if (!APPLY) console.log('[sync-map] DRY RUN — add --apply');
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
