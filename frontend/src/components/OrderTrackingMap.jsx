import { useEffect, useRef, useState } from 'react';

let mapsApiPromise;

const loadGoogleMaps = (apiKey) => {
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (!apiKey) return Promise.reject(new Error('Google Maps API key is not configured.'));
  if (!mapsApiPromise) {
    mapsApiPromise = new Promise((resolve, reject) => {
      const callbackName = `vingoMapsReady_${Date.now()}`;
      window[callbackName] = () => {
        delete window[callbackName];
        resolve(window.google.maps);
      };
      const script = document.createElement('script');
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&callback=${callbackName}`;
      script.async = true;
      script.defer = true;
      script.onerror = () => {
        delete window[callbackName];
        mapsApiPromise = null;
        reject(new Error('Google Maps could not be loaded.'));
      };
      document.head.appendChild(script);
    });
  }
  return mapsApiPromise;
};

const validCoords = (coords) => Array.isArray(coords) && coords.length === 2
  && coords.every((value) => Number.isFinite(Number(value)));

const distanceMeters = (a, b) => {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitude = (point) => typeof point.lat === 'function' ? point.lat() : point.lat;
  const longitude = (point) => typeof point.lng === 'function' ? point.lng() : point.lng;
  const latitudeDelta = radians(latitude(b) - latitude(a));
  const longitudeDelta = radians(longitude(b) - longitude(a));
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(latitude(a))) * Math.cos(radians(latitude(b))) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
};

const OrderTrackingMap = ({ customerCoords, initialRiderCoords, pickupAddress, destinationAddress }) => {
  const mapElementRef = useRef(null);
  const mapRef = useRef(null);
  const riderMarkerRef = useRef(null);
  const destinationMarkerRef = useRef(null);
  const pickupMarkerRef = useRef(null);
  const directionsRendererRef = useRef(null);
  const hasInitialBoundsRef = useRef(false);
  const hasProvisionalCenterRef = useRef(false);
  const [mapError, setMapError] = useState('');
  const [eta, setEta] = useState('');
  const [mapReady, setMapReady] = useState(false);
  const resolvedAddressRef = useRef(new Map());
  const lastRouteRequestRef = useRef(null);
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  const riderLatitude = initialRiderCoords?.[0];
  const riderLongitude = initialRiderCoords?.[1];
  const destinationLatitude = customerCoords?.[0];
  const destinationLongitude = customerCoords?.[1];

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps(apiKey).then((maps) => {
      if (cancelled || !mapElementRef.current) return;
      mapRef.current = new maps.Map(mapElementRef.current, {
        center: { lat: 20.5937, lng: 78.9629 },
        zoom: 13,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: true,
      });
      riderMarkerRef.current = new maps.Marker({ map: mapRef.current, title: 'Delivery rider', label: { text: 'R', color: '#fff' }, visible: false });
      destinationMarkerRef.current = new maps.Marker({ map: mapRef.current, title: 'Delivery destination', label: { text: 'D', color: '#fff' }, visible: false });
      pickupMarkerRef.current = new maps.Marker({ map: mapRef.current, title: 'Pickup location', label: { text: 'P', color: '#fff' }, visible: false });
      directionsRendererRef.current = new maps.DirectionsRenderer({ map: mapRef.current, suppressMarkers: true, preserveViewport: true, polylineOptions: { strokeColor: '#f97316', strokeWeight: 5 } });
      setMapReady(true);
    }).catch((error) => { if (!cancelled) setMapError(error.message); });
    return () => { cancelled = true; };
  }, [apiKey]);

  useEffect(() => {
    let cancelled = false;
    const maps = window.google?.maps;
    const map = mapRef.current;
    if (!maps || !map || !mapReady) return undefined;

    const resolvePoint = (coords, address) => {
      if (validCoords(coords)) return Promise.resolve({ lat: Number(coords[0]), lng: Number(coords[1]) });
      if (!address) return Promise.resolve(null);
      if (!resolvedAddressRef.current.has(address)) {
        resolvedAddressRef.current.set(address, new Promise((resolve) => new maps.Geocoder().geocode({ address }, (results, status) => {
          resolve(status === 'OK' && results?.[0] ? results[0].geometry.location : null);
        })));
      }
      return resolvedAddressRef.current.get(address);
    };

    const update = async () => {
      const [rider, destination, pickup] = await Promise.all([
        resolvePoint([riderLatitude, riderLongitude]),
        resolvePoint([destinationLatitude, destinationLongitude], destinationAddress),
        resolvePoint(null, pickupAddress),
      ]);
      if (cancelled) return;
      const markerUpdates = [
        [riderMarkerRef.current, rider],
        [destinationMarkerRef.current, destination],
        [pickupMarkerRef.current, pickup],
      ];
      markerUpdates.forEach(([marker, position]) => {
        if (!marker) return;
        marker.setPosition(position);
        marker.setVisible(Boolean(position));
      });

      if (!hasInitialBoundsRef.current && rider && destination) {
        const bounds = new maps.LatLngBounds();
        if (rider) bounds.extend(rider);
        if (destination) bounds.extend(destination);
        if (pickup) bounds.extend(pickup);
        map.fitBounds(bounds, 64);
        hasInitialBoundsRef.current = true;
      } else if (!hasInitialBoundsRef.current && !hasProvisionalCenterRef.current && (rider || destination)) {
        map.setCenter(rider || destination);
        hasProvisionalCenterRef.current = true;
      }

      if (rider && destination) {
        const origin = { lat: typeof rider.lat === 'function' ? rider.lat() : rider.lat, lng: typeof rider.lng === 'function' ? rider.lng() : rider.lng };
        const previousRoute = lastRouteRequestRef.current;
        const destinationKey = `${destination.lat()},${destination.lng()}`;
        const movedMeters = previousRoute && previousRoute.destination === destinationKey
          ? distanceMeters(previousRoute.origin, rider)
          : Infinity;
        if (!previousRoute || previousRoute.destination !== destinationKey || movedMeters >= 500 || Date.now() - previousRoute.requestedAt >= 30_000) {
          lastRouteRequestRef.current = { origin, destination: destinationKey, requestedAt: Date.now() };
          new maps.DirectionsService().route({ origin: rider, destination, travelMode: maps.TravelMode.DRIVING }, (result, status) => {
            if (cancelled) return;
            if (status === 'OK' && result) {
              directionsRendererRef.current?.setDirections(result);
              const leg = result.routes?.[0]?.legs?.[0];
              setEta(leg?.duration?.text ? `Estimated drive: ${leg.duration.text}` : '');
            } else {
              directionsRendererRef.current?.set('directions', null);
              setEta('');
            }
          });
        }
      } else {
        directionsRendererRef.current?.set('directions', null);
        setEta('');
      }
    };
    update();
    return () => { cancelled = true; };
  }, [mapReady, riderLatitude, riderLongitude, destinationLatitude, destinationLongitude, pickupAddress, destinationAddress]);

  return (
    <div className="relative h-full min-h-[500px] w-full">
      <div ref={mapElementRef} className="h-full min-h-[500px] w-full" role="application" aria-label="Live delivery map" />
      {eta && <div className="absolute bottom-4 left-4 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-gray-700 shadow">{eta}</div>}
      {mapError && <div className="absolute inset-0 flex items-center justify-center bg-gray-50 px-6 text-center text-sm text-gray-600">{mapError}</div>}
    </div>
  );
};

export default OrderTrackingMap;
