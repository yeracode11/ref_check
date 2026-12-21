#!/usr/bin/env node
/**
 * Удаление пакета холодильников Алматы по списку кодов (склад, дубли импорта).
 *
 *   node scripts/delete-almaty-codes-batch.js --dry-run
 *   node scripts/delete-almaty-codes-batch.js --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const mongoose = require('mongoose');
const Fridge = require('../models/Fridge');
const Checkin = require('../models/Checkin');
const Repair = require('../models/Repair');
const City = require('../models/City');
const { invalidateCityCheckinIdsCache } = require('../lib/cityScope');
const { invalidateCheckinStatsCache } = require('../lib/checkinStatsCache');

const APPLY = process.argv.includes('--apply');
const DRY = process.argv.includes('--dry-run') || !APPLY;

const DELETE_CODES = [
  '29181125011', '29181125095', '29341125017', '29181125010', '29341125040',
  '29261125037', '29261125097', '29341125057', '29261125092', '29341125074',
  '29181125099', '29341125029', '35411225062', '29261125093', '29341125069',
  '29261125062', '29341125044', '29341125019', '29181125080', '35251225068',
  '35331225070', '29341125006', '29261125051', '29181125071', '29261125065',
  '35331225051', '29181125043', '35411225047', '35411225018', '29261125089',
  '29341125033', '29181125061', '29261125074', '29261125061', '35331225010',
  '35411225012', '29261125068', '29341125039', '35331225048', '35331225007',
  '29181125072', '35331225037',
];

async function main() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/fridge_manager';
  await mongoose.connect(uri);

  const city = await City.findOne({ $or: [{ code: '02' }, { name: /^Алмат/i }] }).lean();
  if (!city) {
    console.error('City Алматы not found');
    process.exit(1);
  }

  const uniqueCodes = [...new Set(DELETE_CODES.map((c) => String(c).trim()).filter(Boolean))];
  const filter = { cityId: city._id, code: { $in: uniqueCodes } };
  const fridges = await Fridge.find(filter).select('_id code name address warehouseStatus').lean();
  const ids = fridges.map((f) => f._id);
  const codes = fridges.map((f) => f.code);

  console.log(`[delete-almaty-codes] City: ${city.name}`);
  console.log(`[delete-almaty-codes] Requested codes: ${uniqueCodes.length}, matched: ${fridges.length}`);
  if (fridges.length !== uniqueCodes.length) {
    const found = new Set(codes);
    const missing = uniqueCodes.filter((c) => !found.has(c));
    console.log('[delete-almaty-codes] Missing codes:', missing);
  }

  if (!ids.length) {
    await mongoose.disconnect();
    return;
  }

  const [checkins, repairs] = await Promise.all([
    Checkin.countDocuments({ fridgeRef: { $in: ids } }),
    Repair.countDocuments({ fridgeId: { $in: ids } }),
  ]);
  console.log(`[delete-almaty-codes] Related checkins: ${checkins}, repairs: ${repairs}`);
  console.log('[delete-almaty-codes] Sample:', fridges.slice(0, 5).map((f) => f.code));

  // Safety: never touch similar codes in other cities (e.g. 029181125071 in Shymkent)
  const otherCity = await Fridge.find({
    cityId: { $ne: city._id },
    code: { $in: uniqueCodes },
  }).select('code cityId').populate('cityId', 'name').lean();
  if (otherCity.length) {
    console.error('[delete-almaty-codes] ABORT: codes exist in other cities:', otherCity);
    process.exit(1);
  }

  if (DRY) {
    console.log('[delete-almaty-codes] DRY RUN — add --apply to delete');
    await mongoose.disconnect();
    return;
  }

  const checkinDel = await Checkin.deleteMany({ fridgeRef: { $in: ids } });
  const repairDel = await Repair.deleteMany({ fridgeId: { $in: ids } });
  const fridgeDel = await Fridge.deleteMany(filter);

  invalidateCityCheckinIdsCache(city._id);
  invalidateCheckinStatsCache();

  console.log('[delete-almaty-codes] Deleted:', {
    checkins: checkinDel.deletedCount,
    repairs: repairDel.deletedCount,
    fridges: fridgeDel.deletedCount,
  });

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
