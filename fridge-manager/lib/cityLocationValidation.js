const {
  DEFAULT_CITY_FILTER_KM,
  resolveCityMapCenter,
  getCityFilterRadiusKm,
  isPointInCityMapRegion,
  haversineKm,
} = require('./cityMapCenters');

function extractLatLng(location) {
  const coords = location?.coordinates;
  if (!coords || coords.length < 2) return null;
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

function isLocationNearCity(location, cityDoc, maxKm) {
  const point = extractLatLng(location);
  if (!point) return false;
  const center = resolveCityMapCenter(cityDoc?.name, cityDoc?.code);
  if (!center) return true;
  return isPointInCityMapRegion(point.lat, point.lng, center, maxKm ?? getCityFilterRadiusKm(center));
}

function getCityFilterRadiusKmForCity(cityDoc) {
  const center = resolveCityMapCenter(cityDoc?.name, cityDoc?.code);
  if (!center) return DEFAULT_CITY_FILTER_KM;
  return getCityFilterRadiusKm(center);
}

module.exports = {
  DEFAULT_CITY_FILTER_KM,
  getCityFilterRadiusKm: getCityFilterRadiusKmForCity,
  isLocationNearCity,
  haversineKm,
  extractLatLng,
};
