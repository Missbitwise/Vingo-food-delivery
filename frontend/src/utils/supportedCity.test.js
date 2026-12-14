import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseBrowsingCity, resolveSupportedCity } from './supportedCity.js';

const cities = ['Mumbai', 'Bengaluru', 'Delhi', 'Amritsar'];

test('maps Mira Bhayandar locality to supported Mumbai coverage', () => {
  assert.equal(resolveSupportedCity({ city: 'Mira-Bhayandar', state: 'Maharashtra' }, cities), 'Mumbai');
});

test('maps Bengaluru aliases and Delhi administrative areas', () => {
  assert.equal(resolveSupportedCity({ city: 'Bangalore' }, cities), 'Bengaluru');
  assert.equal(resolveSupportedCity({ county: 'South Delhi' }, cities), 'Delhi');
  assert.equal(resolveSupportedCity({ city: 'Amritsar' }, cities), 'Amritsar');
});

test('does not guess a supported city for unsupported locations', () => {
  assert.equal(resolveSupportedCity({ city: 'Jaipur', state: 'Rajasthan' }, cities), null);
});

test('manual city takes priority over GPS and cannot be silently overwritten', () => {
  assert.equal(chooseBrowsingCity({ manualCity: 'Amritsar', detectedCity: 'Delhi', supportedCities: cities }), 'Amritsar');
});

test('supported GPS city takes priority over a previously cached city', () => {
  assert.equal(chooseBrowsingCity({ detectedCity: 'Bengaluru', savedCity: 'Delhi', supportedCities: cities }), 'Bengaluru');
});

test('denied, ignored, and unavailable location fall back to the saved city or general discovery', () => {
  assert.equal(chooseBrowsingCity({ savedCity: 'Delhi', supportedCities: cities }), 'Delhi');
  assert.equal(chooseBrowsingCity({ supportedCities: cities }), null);
});

test('unsupported GPS location allows a valid manual choice and otherwise stays general', () => {
  assert.equal(chooseBrowsingCity({ detectedCity: 'Jaipur', supportedCities: cities }), null);
  assert.equal(chooseBrowsingCity({ manualCity: 'Amritsar', detectedCity: null, supportedCities: cities }), 'Amritsar');
});
