import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import FoodItemImage from '../components/FoodItemImage.jsx';
import axios from 'axios';
import { 
  FaClock, FaMapMarkerAlt, FaCheckCircle, FaPizzaSlice,
  FaTruck, FaStoreAlt, FaMoneyBillWave, FaCreditCard, FaStar 
} from 'react-icons/fa';

import { useSocket } from '../context/SocketContext';
import { serverUrl } from '../config';
import toast from 'react-hot-toast';
import AppDialog from '../components/AppDialog.jsx';

const ItemRatingWidget = ({ itemId, subOrderId }) => {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleRatingSubmit = async (selectedRating) => {
    setRating(selectedRating);
    setSubmitting(true);
    try {
      const res = await axios.post(
        `${serverUrl}/api/orders/rate-item`,
        { itemId, subOrderId, rating: selectedRating },
        { withCredentials: true }
      );
      if (res.data.success) {
        setIsSubmitted(true);
      }
    } catch (err) {
      console.error("Failed to submit item rating feedback:", err);
    } finally {
      setSubmitting(false);
    }
  };

  if (isSubmitted) {
    return (
      <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-100 flex items-center gap-1 mt-1 w-fit">
        <FaCheckCircle size={10} /> Rated {rating} Stars!
      </span>
    );
  }

  return (
    <div className="mt-1.5">
      <p className="text-[10px] uppercase tracking-wider font-extrabold text-gray-400 mb-0.5">Rate this Item:</p>
      <div className="flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            disabled={submitting}
            className="bg-transparent border-none outline-none p-0 m-0 cursor-pointer transition-transform duration-100 hover:scale-125 disabled:opacity-50"
            onClick={() => handleRatingSubmit(star)}
            onMouseEnter={() => setHover(star)}
            onMouseLeave={() => setHover(0)}
          >
            <FaStar
              size={13}
              className={`transition-colors duration-150 ${
                star <= (hover || rating) ? 'text-amber-400' : 'text-gray-200'
              }`}
            />
          </button>
        ))}
      </div>
    </div>
  );
};

const UserOrderPage = () => {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [cancellationRequest, setCancellationRequest] = useState(null);
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const navigate = useNavigate();
  
  const { socket } = useSocket();

  const handleCancelSubOrder = async (masterOrder, shopOrder) => {
    const accepted = Number(shopOrder.cancellationChargePercentage) === 50;
    const isCod = checkIfCOD(masterOrder.paymentMethod);
    const explanation = isCod
      ? (accepted ? "A cancellation charge equal to 50% of this shop's food subtotal will be recorded as outstanding. No automatic collection will be attempted." : "No refund is due because cash was not collected.")
      : (accepted ? "A cancellation charge equal to 50% of this shop's food subtotal applies. The remaining eligible paid amount, including its allocated delivery fee, will be refunded." : "The eligible paid amount for this shop order, including its allocated delivery fee, will be refunded.");
    setCancellationRequest({ masterOrder, shopOrder, explanation });
  };

  const confirmCancellation = async () => {
    if (!cancellationRequest || cancellationBusy) return;
    const { masterOrder, shopOrder } = cancellationRequest;
    setCancellationBusy(true);
    try {
      const response = await axios.post(`${serverUrl}/api/orders/cancel-suborder`, {
        masterOrderId: masterOrder._id,
        subOrderId: shopOrder._id,
      }, { withCredentials: true });
      const cancellation = response.data.cancellation;
      setOrders((previous) => previous.map((entry) => entry._id !== masterOrder._id ? entry : {
        ...entry,
        shopOrders: entry.shopOrders.map((sub) => String(sub._id) === String(shopOrder._id)
          ? { ...sub, status: "Cancelled", cancellation, customerCancellationEligible: false } : sub),
      }));
      const money = (paise) => `₹${(Number(paise || 0) / 100).toFixed(2)}`;
      toast.success(cancellation.status === "cancellation_amount_outstanding"
        ? `Order cancelled. Outstanding cancellation amount: ${money(cancellation.cancellationChargePaise)}. It will not be collected automatically.`
        : cancellation.status === "pending"
          ? `Order cancelled. Refund pending: ${money(cancellation.refundAmountPaise)}. Cancellation charge: ${money(cancellation.cancellationChargePaise)}.`
          : "Order cancelled. No refund applies.");
    } catch (error) {
      toast.error(error.response?.data?.message || "This shop order could not be cancelled. Refresh the order and try again.");
    } finally {
      setCancellationBusy(false);
      setCancellationRequest(null);
    }
  };

  const checkIfCOD = (methodString) => {
    if (!methodString) return false;
    const normalized = String(methodString).toLowerCase();
    return normalized.includes('cod') || normalized.includes('cash');
  };

  const fetchUserOrders = useCallback(async (showLoadingState = false) => {
    if (showLoadingState) setLoading(true);
    try {
      const res = await axios.get(`${serverUrl}/api/orders/user-history`, { withCredentials: true });
      if (res.data.success) setOrders(res.data.orders);
    } catch (err) {
      console.error("Error loading history records:", err);
    } finally {
      if (showLoadingState) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void fetchUserOrders(true); }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchUserOrders]);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void fetchUserOrders(false);
    };
    const interval = window.setInterval(refreshIfVisible, 15_000);
    window.addEventListener('focus', refreshIfVisible);
    window.addEventListener('pageshow', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshIfVisible);
      window.removeEventListener('pageshow', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [fetchUserOrders]);

  useEffect(() => {
    if (!socket) return;
    const onOrderStatusUpdated = (data) => {
      const targetStatus = data?.newStatus || data?.status || data?.orderStatus;
      const targetMasterId = data?.masterOrderId || data?.orderId;
      const targetSubOrderId = data?.subOrderId;
      if (!targetStatus || !targetMasterId || !targetSubOrderId) return;
      setOrders((previous) => previous.map((order) => {
        if (String(order._id) !== String(targetMasterId)) return order;
        return {
          ...order,
          shopOrders: (order.shopOrders || []).map((shopOrder) => String(shopOrder._id) === String(targetSubOrderId)
            ? { ...shopOrder, status: targetStatus, deliveryBoy: data.deliveryBoy !== undefined ? data.deliveryBoy : shopOrder.deliveryBoy }
            : shopOrder),
          paymentMethod: data.paymentMethod || order.paymentMethod,
        };
      }));
      window.setTimeout(() => { void fetchUserOrders(false); }, 300);
    };
    const onSocketConnected = () => { void fetchUserOrders(false); };
    socket.on('orderStatusUpdated', onOrderStatusUpdated);
    socket.on('connect', onSocketConnected);
    const refreshTimer = socket.connected ? window.setTimeout(() => { void fetchUserOrders(false); }, 0) : null;
    return () => {
      if (refreshTimer) window.clearTimeout(refreshTimer);
      socket.off('orderStatusUpdated', onOrderStatusUpdated);
      socket.off('connect', onSocketConnected);
    };
  }, [socket, fetchUserOrders]);
const getStatusBadge = (status) => {
  const normalizedStatus = status ? String(status) : 'Pending';
  
  const styles = {
    Pending: 'bg-amber-50 text-amber-700 border-amber-200',
    Accepted: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Preparing: 'bg-orange-50 text-orange-700 border-orange-200 animate-pulse', 
    'Ready for pickup': 'bg-orange-50 text-orange-700 border-orange-200',
    Kitchen: 'bg-orange-50 text-orange-700 border-orange-200 animate-pulse',
    'Driver Assigned': 'bg-blue-50 text-blue-700 border-blue-200',
    'Out for Delivery': 'bg-blue-50 text-blue-700 border-blue-200 animate-pulse',
    'On Way': 'bg-blue-50 text-blue-700 border-blue-200 animate-pulse',
    Completed: 'bg-neutral-100 text-neutral-600 border-neutral-300',
    Delivered: 'bg-neutral-100 text-neutral-600 border-neutral-300',
    Cancelled: 'bg-red-50 text-red-700 border-red-200',
    Rejected: 'bg-red-50 text-red-700 border-red-200'
  };

  return `px-3 py-1 rounded-full text-xs font-bold border ${styles[normalizedStatus] || styles.Pending}`;
};

  const renderTrackingTimeline = (currentStatus) => {
    const safeStatus = currentStatus ? String(currentStatus) : 'Pending';
    const normalizedStatus = safeStatus.toLowerCase();
    if (normalizedStatus === 'cancelled' || normalizedStatus === 'rejected') {
      return (
        <div className="max-w-xl mx-auto my-6 px-4" role="status">
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-center text-sm font-bold text-red-700">
            {normalizedStatus === 'rejected' ? 'Order rejected by the shop' : 'Order cancelled'}
          </div>
        </div>
      );
    }

    const stages = [
      { icon: FaClock, label: 'Placed' },
      { icon: FaPizzaSlice, label: 'Kitchen' },
      { icon: FaTruck, label: 'On Way' },
      { icon: FaCheckCircle, label: 'Delivered' }
    ];
    const statusStage = {
      pending: 0,
      accepted: 0,
      preparing: 1,
      'ready for pickup': 1,
      kitchen: 1,
      'driver assigned': 2,
      'out for delivery': 2,
      'on way': 2,
      delivered: 3,
      completed: 3,
    };
    const currentIdx = statusStage[normalizedStatus] ?? 0;

    return (
      <div className="flex items-center justify-between max-w-xl mx-auto my-6 px-4">
        {stages.map((stage, idx) => {
          const Icon = stage.icon;
          
          const isDone = idx <= currentIdx;
          const isActive = idx === currentIdx;

          return (
            <div key={idx} className="flex items-center flex-1 last:flex-none">
              <div className="flex flex-col items-center relative">
                <div 
                  className={`w-10 h-10 rounded-full flex items-center justify-center border-2 transition-all duration-500 ${
                    isDone
                      ? 'bg-orange-500 border-orange-500 text-white shadow-md shadow-orange-500/20'
                      : 'bg-white border-gray-200 text-gray-300'
                  } ${isActive ? 'ring-4 ring-orange-100' : ''}`}
                >
                  <Icon size={14} />
                </div>
                <span className={`text-[10px] font-black mt-1.5 transition-colors duration-300 ${
                  isDone ? 'text-orange-600' : 'text-gray-400'
                }`}>
                  {stage.label}
                </span>
              </div>
              
              {idx < stages.length - 1 && (
                <div className="flex-1 h-1 mx-2 rounded-full bg-gray-100 overflow-hidden relative -mt-3">
                  <div 
                    className={`absolute top-0 left-0 bottom-0 transition-all duration-700 ${
                      'bg-orange-500'
                    }`}
                    style={{ width: idx < currentIdx ? '100%' : '0%' }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  if (loading) return <div className="text-center py-20 font-bold text-gray-500">Loading Order Records...</div>;

  return (
    <div className="max-w-4xl mx-auto p-4 md:p-8 min-h-screen bg-gray-50 mt-[80px]">
      <h1 className="text-2xl font-black text-gray-800 mb-6 flex items-center gap-2">
        <FaClock className="text-orange-500" /> My Orders Tracking System
      </h1>

      {orders.length === 0 ? (
        <div className="text-center bg-white p-12 rounded-3xl shadow-sm border text-gray-400 font-medium">
          You haven't placed any orders yet.
        </div>
      ) : (
        <div className="space-y-6">
          {orders.map((masterOrder) => {
            const isCOD = checkIfCOD(masterOrder.paymentMethod);

            const trackableSubOrder = masterOrder.shopOrders?.find(sub => 
              sub.deliveryBoy && ['Driver Assigned', 'Out for Delivery', 'On Way'].includes(sub.status)
            );

            const isEverythingDelivered = masterOrder.shopOrders?.every(sub => 
              ['Completed', 'Delivered'].includes(sub.status)
            );

            return (
              <div key={masterOrder._id} className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden">
                
                <div className="bg-gray-50/60 p-4 border-b border-gray-100 flex flex-wrap justify-between items-center text-xs text-gray-500 gap-2">
                  <div>
                    ID: <span className="font-mono text-gray-700">{masterOrder._id}</span>
                  </div>
                  <div className="font-semibold text-gray-700">
                    {new Date(masterOrder.createdAt).toLocaleString('en-IN')}
                  </div>
                </div>

                <div className="p-5 space-y-8">
                  {masterOrder.shopOrders?.map((shopOrder) => {
                    const isSubOrderDelivered = ['Completed', 'Delivered'].includes(shopOrder.status);
                    const cancellable = shopOrder.customerCancellationEligible === true;

                    return (
                      <div key={shopOrder._id} className="border-b border-gray-100 last:border-0 pb-6 last:pb-0">
                        
                        <div className="flex justify-between items-center mb-3">
                          <div className="flex items-center gap-2">
                            {shopOrder.shop?.image ? (
                              <img src={shopOrder.shop.image} className="w-8 h-8 rounded-lg object-cover" alt="" />
                            ) : (
                              <div className="w-8 h-8 bg-neutral-100 rounded-lg flex items-center justify-center text-neutral-400"><FaStoreAlt size={14}/></div>
                            )}
                            <h3 className="text-sm font-extrabold text-gray-800">{shopOrder.shop?.name || 'Partner Shop'}</h3>
                          </div>
                          <span className={getStatusBadge(shopOrder.status)}>
                            {shopOrder.status || 'Pending'}
                          </span>
                        </div>

                        {cancellable && (
                          <button type="button" onClick={() => handleCancelSubOrder(masterOrder, shopOrder)} className="mb-3 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50">
                            Cancel this shop order
                          </button>
                        )}
                        {shopOrder.cancellation && (
                          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                            {shopOrder.status}. Refund status: {shopOrder.cancellation.status?.replaceAll("_", " ") || "not applicable"}.
                            {` Eligible amount ₹${(Number(shopOrder.cancellation.originalAmountPaise || 0) / 100).toFixed(2)}; delivery fee ₹${(Number(shopOrder.cancellation.allocatedDeliveryFeePaise || 0) / 100).toFixed(2)}; cancellation charge ₹${(Number(shopOrder.cancellation.cancellationChargePaise || 0) / 100).toFixed(2)}; refund ₹${(Number(shopOrder.cancellation.refundAmountPaise || 0) / 100).toFixed(2)}.`}
                          </p>
                        )}

                        {renderTrackingTimeline(shopOrder.status || 'Pending')}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pl-2 mt-4">
                          {shopOrder.shopOrderItems?.map((itemObj, idx) => (
                            <div key={idx} className="flex gap-3 items-center bg-gray-50/50 p-2.5 rounded-xl border border-gray-100/50 justify-between">
                              <div className="flex gap-3 items-center">
                                <FoodItemImage imageUrl={itemObj.item?.image} shopImageUrl={shopOrder.shop?.image} alt={itemObj.item?.name || 'Food item'} className="w-12 h-12 rounded-xl object-cover border" />
                                <div>
                                  <p className="text-xs font-bold text-gray-800">{itemObj.item?.name || 'Menu Item'}</p>
                                  <p className="text-[11px] text-gray-400">Qty: <span className="text-gray-700 font-bold">{itemObj.quantity}</span> × ₹{itemObj.price}</p>
                                  
                                  {isSubOrderDelivered && (
                                    <ItemRatingWidget 
                                      itemId={itemObj.item?._id || itemObj.item} 
                                      subOrderId={shopOrder._id} 
                                    />
                                  )}
                                </div>
                              </div>
                              <span className="text-xs font-bold text-gray-700 self-start mt-1">₹{itemObj.price * itemObj.quantity}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="bg-gradient-to-r from-orange-50/20 to-transparent px-5 py-4 border-t border-gray-100 flex flex-col gap-4">
                  <div className="flex flex-wrap justify-between items-center gap-3">
                    <div className="text-xs text-gray-500 flex items-center gap-1.5 max-w-sm truncate">
                      <FaMapMarkerAlt className="text-gray-400" />
                      <span>To: <strong>{masterOrder.deliveryAddress?.text}</strong></span>
                    </div>
                    
                    <div className="flex items-center gap-4 flex-wrap sm:flex-nowrap">
                      {!isEverythingDelivered && trackableSubOrder && (
                        <button 
                          onClick={() => navigate(`/order-tracking/${masterOrder._id}/${trackableSubOrder._id}`)}
                          className="flex items-center gap-1.5 text-xs font-bold text-white bg-gradient-to-r from-orange-500 to-red-500 hover:from-orange-600 hover:to-red-600 px-4 py-2 rounded-xl transition-all cursor-pointer select-none relative z-30 shadow-md shadow-orange-500/20 animate-pulse border-none"
                        >
                          <FaTruck size={12} className="animate-bounce" />
                          <span>Track Delivery Boy</span>
                        </button>
                      )}

                      <div className="flex items-center gap-3">
                        <span className={`flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-black border tracking-wide uppercase transition-all ${
                          isCOD 
                            ? 'bg-amber-50 text-amber-700 border-amber-200/70' 
                            : 'bg-green-50 text-green-700 border-green-200/70'
                        }`}>
                          {isCOD ? <FaMoneyBillWave size={11} /> : <FaCreditCard size={11} />}
                          {isCOD ? "COD" : "Prepaid"}
                        </span>

                        <div className="text-sm text-gray-800 font-bold whitespace-nowrap">
                          {isCOD ? "Total to Pay:" : "Total Paid:"} <span className="text-lg font-black text-[#ff4d2d]">₹{masterOrder.totalAmount}</span>
                        </div>
                      </div>

                    </div>
                  </div>
                </div>

              </div>
            );
          })}
        </div>
      )}
      {cancellationRequest && <AppDialog title={`Cancel ${cancellationRequest.shopOrder.shop?.name || 'this shop order'}?`} description={cancellationRequest.explanation} cancelLabel="Keep order" confirmLabel="Confirm cancellation" danger loading={cancellationBusy} onCancel={() => setCancellationRequest(null)} onConfirm={() => void confirmCancellation()} />}
    </div>
  );
};

export default UserOrderPage;
