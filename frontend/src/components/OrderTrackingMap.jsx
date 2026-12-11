import { useEffect } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';

const ForceMapInvalidate = () => {
  const map = useMap();
  useEffect(() => {
    if (map) {
      setTimeout(() => {
        map.invalidateSize({ animate: true });
      }, 300); 
    }
  }, [map]);
  return null;
};

const AutoPanPerspective = ({ riderCoords, customerCoords }) => {
  const map = useMap();
  useEffect(() => {
    if (Array.isArray(riderCoords) && Array.isArray(customerCoords)) {
      const bounds = L.latLngBounds([riderCoords, customerCoords]);
      map.fitBounds(bounds, { padding: [50, 50], maxZoom: 15, animate: true, duration: 1.2 });
    }
  }, [riderCoords, customerCoords, map]);
  return null;
};

const OrderTrackingMap = ({ customerCoords, initialRiderCoords }) => {
  
  const bikeIcon = new L.Icon({
    iconUrl: 'https://cdn-icons-png.flaticon.com/512/3198/3198336.png', 
    iconSize: [38, 38],
    iconAnchor: [19, 38],
    popupAnchor: [0, -34]
  });

  const customerIcon = new L.Icon({
    iconUrl: 'https://cdn-icons-png.flaticon.com/512/1216/1216844.png', 
    iconSize: [34, 34],
    iconAnchor: [17, 34],
    popupAnchor: [0, -30]
  });

  const hasRiderPosition = Array.isArray(initialRiderCoords) && initialRiderCoords.length === 2 && initialRiderCoords.every((value) => Number.isFinite(Number(value)));
  const hasCustomerPosition = Array.isArray(customerCoords) && customerCoords.length === 2 && customerCoords.every((value) => Number.isFinite(Number(value)));
  const validRiderPos = hasRiderPosition ? initialRiderCoords : null;
  const validCustomerPos = hasCustomerPosition ? customerCoords : null;
  const mapCenter = validRiderPos || validCustomerPos;
  if (!mapCenter) return <div className="h-full min-h-[500px] flex items-center justify-center bg-gray-50 text-sm text-gray-500">Map coordinates are not available for this delivery yet.</div>;

  return (
    <div className="w-full h-full relative min-h-[500px]">
      <MapContainer 
        center={mapCenter}
        zoom={14} 
        scrollWheelZoom={true}
        style={{ height: "100%", width: "100%" }}
      >
        <TileLayer
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        />
        
        <AutoPanPerspective riderCoords={validRiderPos} customerCoords={validCustomerPos} />
        <ForceMapInvalidate />

        {validRiderPos && <Marker position={validRiderPos} icon={bikeIcon}><Popup>Your delivery partner</Popup></Marker>}
        {validCustomerPos && <Marker position={validCustomerPos} icon={customerIcon}><Popup>Delivery destination</Popup></Marker>}
        {validRiderPos && validCustomerPos && <Polyline positions={[validRiderPos, validCustomerPos]} pathOptions={{ color: '#f97316', weight: 4, dashArray: '10, 10', lineCap: 'round', lineJoin: 'round' }} />}
      </MapContainer>
    </div>
  );
};

export default OrderTrackingMap;
