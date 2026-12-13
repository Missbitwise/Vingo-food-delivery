import { useEffect } from 'react';
import { useDispatch } from 'react-redux';
import axios from 'axios';
import { setCurrentCity, setCurrentState, setCurrentAddress, setCurrentAddressCity } from '../redux/user.Slice';
import { setLocation, setAddress } from '../redux/mapSlice';

const useGetCity = () => {
  const dispatch = useDispatch();

  useEffect(() => {
    const selectedCity = localStorage.getItem('vingo_selected_city');
    const cachedCity = localStorage.getItem('vingo_cached_city');
    const cachedAddress = localStorage.getItem('vingo_cached_address');
    const cachedState = localStorage.getItem('vingo_cached_state');

    if (selectedCity) dispatch(setCurrentCity(selectedCity));
    else if (cachedCity) dispatch(setCurrentCity(cachedCity));
    if (cachedAddress) {
      dispatch(setCurrentAddress(cachedAddress));
      dispatch(setAddress(cachedAddress));
    }
    if (cachedState) dispatch(setCurrentState(cachedState));

    // Existing city/address data is sufficient for browsing; only request GPS
    // and reverse geocoding when the visitor has no saved city yet.
    if (selectedCity || cachedCity) return;

    const fetchLocation = async () => {
      try {
        navigator.geolocation.getCurrentPosition(async (position) => {
          const { latitude, longitude } = position.coords;

          dispatch(setLocation({ lat: latitude, lon: longitude }));

          const response = await axios.get(
            `https://api.geoapify.com/v1/geocode/reverse?lat=${latitude}&lon=${longitude}&format=json&apiKey=${import.meta.env.VITE_GEOAPIKEY}`
          );

          if (response.data && response.data.results && response.data.results.length > 0) {
            const addressData = response.data.results[0]; 
            const fullAddress = addressData.formatted;
            const finalCity = addressData.city || addressData.county || "";

            // GPS supplies the initial browsing city only. A manual selection
            // remains authoritative across navigation and refreshes.
            if (!localStorage.getItem('vingo_selected_city') && finalCity) {
              dispatch(setCurrentCity(finalCity));
            }
            dispatch(setCurrentState(addressData.state));
            dispatch(setCurrentAddress(fullAddress)); 
            dispatch(setCurrentAddressCity(addressData.city || addressData.county || ""));
            dispatch(setAddress(fullAddress));   
            
            if (finalCity) localStorage.setItem('vingo_cached_city', finalCity);
            if (fullAddress) localStorage.setItem('vingo_cached_address', fullAddress);
            if (addressData.state) localStorage.setItem('vingo_cached_state', addressData.state);
          }
        }, (geoErr) => {
          console.warn("Geolocation access denied/failed:", geoErr);
          if (!localStorage.getItem('vingo_selected_city') && !localStorage.getItem('vingo_cached_city')) {
            dispatch(setCurrentCity("Unknown Location"));
          }
        });
      } catch (error) {
        console.error("Error fetching city:", error);
      }
    };

    fetchLocation();
  }, [dispatch]);
};

export default useGetCity;
