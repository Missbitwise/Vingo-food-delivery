import { useEffect } from 'react';
import { useDispatch } from 'react-redux';
import axios from 'axios';
import { setCurrentCity, setCurrentState, setCurrentAddress, setCurrentAddressCity } from '../redux/user.Slice';
import { setLocation, setAddress } from '../redux/mapSlice';
import { chooseBrowsingCity, resolveSupportedCity } from '../utils/supportedCity';
import { serverUrl } from '../config';

const useGetCity = () => {
  const dispatch = useDispatch();

  useEffect(() => {
    let active = true;
    const selectedCity = localStorage.getItem('vingo_selected_city');
    const cachedCity = localStorage.getItem('vingo_cached_city');
    const cachedAddress = localStorage.getItem('vingo_cached_address');
    const cachedState = localStorage.getItem('vingo_cached_state');

    // A selected city is always user intent. Do not prompt for or apply GPS.
    if (selectedCity) {
      dispatch(setCurrentCity(selectedCity));
    }
    if (cachedAddress) {
      dispatch(setCurrentAddress(cachedAddress));
      dispatch(setAddress(cachedAddress));
    }
    if (cachedState) dispatch(setCurrentState(cachedState));
    if (selectedCity) return () => { active = false; };

    const detectCity = async () => {
      try {
        const { data: supportedCities } = await axios.get(`${serverUrl}/api/v1/shops/cities`);
        if (!active || !Array.isArray(supportedCities)) return;
        const savedSupportedCity = resolveSupportedCity({ city: cachedCity }, supportedCities);
        if (savedSupportedCity && !localStorage.getItem('vingo_selected_city')) {
          localStorage.setItem('vingo_cached_city', savedSupportedCity);
          dispatch(setCurrentCity(savedSupportedCity));
        } else if (!localStorage.getItem('vingo_selected_city')) {
          dispatch(setCurrentCity(null));
        }
        if (localStorage.getItem('vingo_location_attempted') === 'true') return;
        // Cached browsing selection ranks below GPS and is replaced only when
        // GPS resolves to one of Vingo's actual service cities.
        if (!navigator.geolocation) {
          localStorage.setItem('vingo_location_attempted', 'true');
          return;
        }
        localStorage.setItem('vingo_location_attempted', 'true');
        navigator.geolocation.getCurrentPosition(async ({ coords }) => {
          if (!active) return;
          dispatch(setLocation({ lat: coords.latitude, lon: coords.longitude }));
          try {
            const { data } = await axios.get('https://api.geoapify.com/v1/geocode/reverse', {
              params: { lat: coords.latitude, lon: coords.longitude, format: 'json', apiKey: import.meta.env.VITE_GEOAPIKEY },
            });
            if (!active) return;
            const addressData = data?.results?.[0];
            if (!addressData) return;
            const fullAddress = addressData.formatted || '';
            const detectedCity = resolveSupportedCity(addressData, supportedCities);
            // A manual selection made while geocoding was in progress wins.
            const browsingCity = chooseBrowsingCity({
              manualCity: localStorage.getItem('vingo_selected_city'), detectedCity,
              savedCity: cachedCity, supportedCities,
            });
            if (!localStorage.getItem('vingo_selected_city') && browsingCity) {
              localStorage.setItem('vingo_cached_city', browsingCity);
              dispatch(setCurrentCity(browsingCity));
            }
            if (addressData.state) {
              dispatch(setCurrentState(addressData.state));
              localStorage.setItem('vingo_cached_state', addressData.state);
            }
            const addressCity = addressData.city || addressData.municipality || addressData.county || '';
            dispatch(setCurrentAddressCity(addressCity));
            if (fullAddress) {
              dispatch(setCurrentAddress(fullAddress));
              dispatch(setAddress(fullAddress));
              localStorage.setItem('vingo_cached_address', fullAddress);
            }
          } catch (error) {
            console.warn('Reverse geocoding could not resolve a browsing city:', error);
          }
        }, (geoErr) => {
          // Denial, ignored prompts (timeout), and GPS failures are terminal
          // for automatic prompting; public discovery remains available.
          console.info('Optional location lookup unavailable:', geoErr.code);
        }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 });
      } catch (error) {
        console.warn('Supported cities could not be loaded for location mapping:', error);
      }
    };

    detectCity();
    return () => { active = false; };
  }, [dispatch]);
};

export default useGetCity;
