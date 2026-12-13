import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { FaArrowLeft, FaPhoneAlt, FaUser, FaStoreAlt, FaBox, FaMapMarkerAlt, FaMotorcycle, FaWallet, FaCreditCard } from 'react-icons/fa';
import OrderTrackingMap from '../components/OrderTrackingMap';
import FoodItemImage from '../components/FoodItemImage.jsx';
import { useSocket } from '../context/SocketContext';
import { serverUrl } from '../config';

const OrderTrackingPage = () => {
  const { masterOrderId, subOrderId } = useParams();
  const navigate = useNavigate();
  const { socket } = useSocket();
  
  const [orderData, setOrderData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [riderCoords, setRiderCoords] = useState(null);
  const [trackingAvailable, setTrackingAvailable] = useState(false);
  const assignmentIdRef = useRef(null);
  const [locationUpdatedAt, setLocationUpdatedAt] = useState(null);
  const [locationStale, setLocationStale] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);

  const applyTrackingSnapshot = useCallback((snapshot) => {
    setTrackingAvailable(Boolean(snapshot?.trackingAvailable));
    assignmentIdRef.current = snapshot?.assignmentId || null;
    const location = snapshot?.location;
    if (location && Number.isFinite(Number(location.latitude)) && Number.isFinite(Number(location.longitude))) {
      setRiderCoords([Number(location.latitude), Number(location.longitude)]);
      setLocationUpdatedAt(location.updatedAt || null);
      setLocationStale(Boolean(snapshot.stale));
    } else { setRiderCoords(null); setLocationUpdatedAt(null); setLocationStale(false); }
  }, []);
  const fetchTrackingLocation = useCallback(async () => {
    if (!masterOrderId || !subOrderId) return;
    try {
      const response = await axios.get(`${serverUrl}/api/orders/tracking-location/${masterOrderId}/${subOrderId}`, { withCredentials: true });
      if (response.data.success) applyTrackingSnapshot(response.data);
    } catch (error) { if (error.response?.status === 404) setTrackingAvailable(false); }
  }, [masterOrderId, subOrderId, applyTrackingSnapshot]);
  const fetchTargetOrderDetails = useCallback(async () => {
    try {
      const res = await axios.get(`${serverUrl}/api/orders/user-history`, { withCredentials: true });
      if (res.data.success) {
        const master = res.data.orders.find((order) => order._id.toString() === masterOrderId.toString());
        const subOrder = master?.shopOrders.find((sub) => sub._id.toString() === subOrderId.toString());
        if (subOrder) setOrderData({ ...subOrder, deliveryBoy: subOrder.deliveryBoy || null, deliveryAddress: master.deliveryAddress, totalPaid: master.totalAmount, paymentMethod: master.paymentMethod, createdAt: master.createdAt });
      }
    } catch (error) { console.error('Error pulling tracking page data:', error); }
    finally { setLoading(false); }
  }, [masterOrderId, subOrderId]);
  useEffect(() => {
    const timer = setTimeout(() => { void fetchTargetOrderDetails(); }, 0);
    return () => clearTimeout(timer);
  }, [fetchTargetOrderDetails]);
  useEffect(() => {
    const timer = setTimeout(() => { void fetchTrackingLocation(); }, 0);
    return () => clearTimeout(timer);
  }, [fetchTrackingLocation]);
  useEffect(() => {
    if (!socket) return undefined;
    const trackingRequest = { masterOrderId, subOrderId };
    const subscribe = () => {
      setSocketConnected(true);
      socket.emit('joinOrderTrackingRoom', trackingRequest, (ack) => {
        if (ack?.success) { assignmentIdRef.current = ack.assignmentId; setTrackingAvailable(true); }
      });
      fetchTrackingLocation();
    };
    const onDisconnect = () => setSocketConnected(false);
    const onStatus = (data) => {
      if (String(data.subOrderId) !== String(subOrderId)) return;
      setOrderData((previous) => previous ? { ...previous, status: data.newStatus || data.status, deliveryBoy: data.deliveryBoy || previous.deliveryBoy } : previous);
      if (data.newStatus === 'Driver Assigned' || data.status === 'Driver Assigned') subscribe();
      if (data.newStatus === 'Delivered' || data.status === 'Delivered') { setTrackingAvailable(false); setRiderCoords(null); }
    };
    const onLocation = (data) => {
      if (String(data.subOrderId) !== String(subOrderId) || (assignmentIdRef.current && String(data.assignmentId) !== String(assignmentIdRef.current))) return;
      const location = data.location;
      if (!location || !Number.isFinite(Number(location.latitude)) || !Number.isFinite(Number(location.longitude))) return;
      assignmentIdRef.current = data.assignmentId; setTrackingAvailable(true);
      setRiderCoords([Number(location.latitude), Number(location.longitude)]);
      setLocationUpdatedAt(location.updatedAt || new Date().toISOString()); setLocationStale(false);
    };
    const onStopped = (data) => {
      if (String(data.subOrderId) !== String(subOrderId)) return;
      setTrackingAvailable(false); setRiderCoords(null); setLocationUpdatedAt(null); setLocationStale(false);
    };
    socket.on('connect', subscribe); socket.on('disconnect', onDisconnect);
    socket.on('orderStatusUpdated', onStatus); socket.on('riderLocationUpdated', onLocation); socket.on('riderLocationStopped', onStopped);
    if (socket.connected) queueMicrotask(subscribe);
    return () => {
      if (assignmentIdRef.current) socket.emit('leaveOrderTrackingRoom', { assignmentId: assignmentIdRef.current });
      socket.off('connect', subscribe); socket.off('disconnect', onDisconnect); socket.off('orderStatusUpdated', onStatus);
      socket.off('riderLocationUpdated', onLocation); socket.off('riderLocationStopped', onStopped);
    };
  }, [socket, masterOrderId, subOrderId, fetchTrackingLocation]);
  useEffect(() => {
    if (!locationUpdatedAt) return undefined;
    const updateStaleState = () => setLocationStale(Date.now() - new Date(locationUpdatedAt).getTime() > 30_000);
    updateStaleState(); const timer = setInterval(updateStaleState, 5_000); return () => clearInterval(timer);
  }, [locationUpdatedAt]);

  if (loading) return <div className="text-center py-20 font-bold text-gray-500">Loading live radar stream...</div>;
  if (!orderData) return <div className="text-center py-20 text-gray-400">Tracking file could not be verified.</div>;

  const isCOD = orderData.paymentMethod === "COD" || orderData.paymentMethod === "Cash on Delivery";

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 min-h-screen bg-gray-50 mt-[50px]">
      
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 bg-white p-4 rounded-2xl border border-gray-100 shadow-sm">
        <button 
          onClick={() => navigate('/my-orders')}
          className="flex items-center gap-2 text-sm font-bold text-gray-600 hover:text-gray-900 bg-gray-100 hover:bg-gray-200 px-4 py-2 rounded-xl transition-colors cursor-pointer border-none outline-none w-fit"
        >
          <FaArrowLeft size={14} /> Back to My Orders
        </button>
        
        <div className="flex items-center gap-3">
          <div className={`flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-black uppercase tracking-wider border ${
            isCOD 
              ? "bg-amber-50 text-amber-700 border-amber-200" 
              : "bg-emerald-50 text-emerald-700 border-emerald-200"
          }`}>
            {isCOD ? <FaWallet /> : <FaCreditCard />}
            Mode: {isCOD ? "Cash on Delivery" : "Online Secured Payment"}
          </div>
          <div className="text-right hidden sm:block">
            <span className="text-xs text-gray-400 font-mono block">Sub-Order ID: {subOrderId}</span>
            <span className="text-xs font-bold text-emerald-600 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-100">
              {!trackingAvailable ? (orderData.deliveryBoy ? 'Tracking unavailable' : 'Waiting for rider') : !riderCoords ? 'Waiting for rider location' : !socketConnected || locationStale ? 'Last location may be stale' : 'Live Tracking Active'}
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1 space-y-6">
          
          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm">
            <h2 className="text-xs font-black text-gray-400 tracking-wider uppercase mb-4 flex items-center gap-1.5">
              <FaMotorcycle className="text-orange-500" /> Delivery Agent Details
            </h2>
            {orderData.deliveryBoy ? (
              <div className="flex items-center justify-between bg-gray-50 p-4 rounded-2xl border border-gray-100">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-orange-500 text-white rounded-full flex items-center justify-center font-bold text-lg shadow-md">
                    {(orderData.deliveryBoy.name || orderData.deliveryBoy.fullName)?.charAt(0).toUpperCase() || <FaUser size={16} />}
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-gray-800">{orderData.deliveryBoy.name || orderData.deliveryBoy.fullName}</h4>
                    <p className="text-xs text-gray-400 font-medium">{orderData.deliveryBoy.phone || 'Phone number unavailable'}</p>
                  </div>
                </div>
                {orderData.deliveryBoy.phone && <a
                  href={`tel:${orderData.deliveryBoy.phone}`}
                  aria-label={`Call ${orderData.deliveryBoy.name || orderData.deliveryBoy.fullName}`}
                  className="w-10 h-10 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl flex items-center justify-center transition-colors shadow-md"
                ><FaPhoneAlt size={14} /></a>}
              </div>
            ) : (
              <div className="text-center py-4 bg-amber-50/50 border border-amber-100 rounded-2xl text-amber-700 text-xs font-bold animate-pulse">
                Waiting for rider to accept request...
              </div>
            )}
          </div>

          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm space-y-4">
            <div>
              <h2 className="text-xs font-black text-gray-400 tracking-wider uppercase mb-3 flex items-center gap-1.5">
                <FaStoreAlt /> Pick up Location
              </h2>
              <h3 className="text-sm font-extrabold text-gray-800">{orderData.shop?.name || 'Partner Shop'}</h3>
              <p className="text-xs text-gray-400 leading-relaxed mt-1">{orderData.shop?.address || orderData.shop?.text || 'Store Location Address'}</p>
            </div>
            <hr className="border-gray-100" />
            <div>
              <h2 className="text-xs font-black text-gray-400 tracking-wider uppercase mb-3 flex items-center gap-1.5">
                <FaMapMarkerAlt /> Drop off Destination
              </h2>
              <p className="text-xs text-gray-700 font-bold leading-relaxed">{orderData.deliveryAddress?.text}</p>
            </div>
          </div>

          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm space-y-4">
            <h2 className="text-xs font-black text-gray-400 tracking-wider uppercase flex items-center gap-1.5">
              <FaBox /> Items Package
            </h2>
            <div className="space-y-2.5 max-h-[180px] overflow-y-auto pr-1">
              {orderData.shopOrderItems?.map((itemObj, idx) => (
                <div key={idx} className="flex justify-between items-center bg-gray-50/60 p-2.5 rounded-xl border border-gray-100/50">
                  <div className="flex items-center gap-2.5">
                    <FoodItemImage imageUrl={itemObj.item?.image} shopImageUrl={orderData.shop?.image} alt={itemObj.item?.name || 'Food item'} className="w-9 h-9 rounded-lg object-cover border" />
                    <div>
                      <p className="text-xs font-bold text-gray-800">{itemObj.item?.name || 'Item Name'}</p>
                      <p className="text-[10px] text-gray-400">Qty: {itemObj.quantity}</p>
                    </div>
                  </div>
                  <span className="text-xs font-bold text-gray-700">₹{itemObj.price * itemObj.quantity}</span>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-gray-100 space-y-1.5 text-xs">
              <div className="flex justify-between text-gray-500 font-medium">
                <span>Subtotal Amount Due</span>
                <span>₹{orderData.totalPaid || 0}</span>
              </div>
              <div className="flex justify-between items-center bg-gray-50 p-2 rounded-xl mt-1">
                <span className="font-extrabold text-gray-800">Payment Ledger Status</span>
                <span className={`px-2.5 py-0.5 rounded-md font-black uppercase text-[10px] tracking-wide border ${
                  isCOD 
                    ? "bg-amber-100 text-amber-800 border-amber-200" 
                    : "bg-emerald-100 text-emerald-800 border-emerald-200"
                }`}>
                  {isCOD ? "Pending COD Collection" : "Paid & Verified"}
                </span>
              </div>
            </div>
          </div>

        </div>

        <div className="lg:col-span-2 h-[500px] lg:h-auto min-h-[500px] bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden relative">
          <div className="absolute z-[500] top-3 left-3 rounded-xl bg-white/95 px-3 py-2 text-xs font-semibold text-gray-600 shadow" role="status">
            {!trackingAvailable ? 'Waiting for an accepted delivery assignment.' : !riderCoords ? "Waiting for the rider's first location." : !socketConnected ? 'Connection lost. Showing the last saved location.' : locationStale ? 'Rider location is stale. Waiting for an update.' : 'Rider location is live.'}
            {locationUpdatedAt && <span className="block mt-1 text-[10px] font-normal">Last update: {new Date(locationUpdatedAt).toLocaleTimeString()}</span>}
            {!socketConnected && <button type="button" className="ml-2 underline" onClick={fetchTrackingLocation}>Refresh location</button>}
          </div>
          <OrderTrackingMap
            customerCoords={orderData.deliveryAddress?.lat != null && orderData.deliveryAddress?.lon != null && Number.isFinite(Number(orderData.deliveryAddress.lat)) && Number.isFinite(Number(orderData.deliveryAddress.lon)) ? [Number(orderData.deliveryAddress.lat), Number(orderData.deliveryAddress.lon)] : null}
            initialRiderCoords={riderCoords}
            pickupAddress={[orderData.shop?.address, orderData.shop?.text, orderData.shop?.city].filter(Boolean).join(', ')}
            destinationAddress={orderData.deliveryAddress?.text}
          />
        </div>

      </div>
    </div>
  );
};

export default OrderTrackingPage;
