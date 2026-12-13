const CITY_ALIASES = {
  bengaluru: 'bangalore', bombay: 'mumbai', calcutta: 'kolkata', madras: 'chennai',
  'new delhi': 'delhi', gurugram: 'gurgaon', cochin: 'kochi', trivandrum: 'thiruvananthapuram',
  baroda: 'vadodara', mangaluru: 'mangalore', mysore: 'mysuru', trichy: 'tiruchirappalli',
  tiruchirapalli: 'tiruchirappalli', vishakhapatnam: 'visakhapatnam', vizag: 'visakhapatnam',
  allahabad: 'prayagraj', belgaum: 'belagavi', 'chhatrapati sambhajinagar': 'aurangabad',
};

export const normalizeCity = (city) => {
  const key = String(city || '').trim().toLocaleLowerCase('en-IN');
  return CITY_ALIASES[key] || key;
};

export const isCartItemFromDifferentCity = (item, selectedCity) => {
  const selectedCityKey = normalizeCity(selectedCity);
  if (!selectedCityKey) return false;

  return [item?.discoveryCity, item?.shop?.city]
    .filter(Boolean)
    .some((itemCity) => normalizeCity(itemCity) !== selectedCityKey);
};
