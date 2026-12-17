import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import FoodItemImage from '../components/FoodItemImage.jsx';
import { FaStore, FaUser, FaPhone, FaMapMarkerAlt, FaClock, FaCircle, FaBell } from 'react-icons/fa';

import { useSocket } from '../context/SocketContext';
import { serverUrl } from '../config';
import toast from 'react-hot-toast';
import AppDialog from '../components/AppDialog.jsx';

const OwnerOrderPage = () => {
  const [shopOrders, setShopOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [newLiveIndicator, setNewLiveIndicator] = useState(0); 
  
  const [localStatuses, setLocalStatuses] = useState({});
  const [dispatchStatuses, setDispatchStatuses] = useState({});
  const [isSavingMap, setIsSavingMap] = useState({});
  const [rejectingOrder, setRejectingOrder] = useState(null);

  const { socket } = useSocket();

  const fetchOwnerOrders = useCallback(async () => {
    try {
      const res = await axios.get(`${serverUrl}/api/orders/owner-dashboard`, { withCredentials: true });
      if (res.data.success) {
        const formattedOrders = res.data.orders.map(order => {
          const rawMethod = order.paymentMethod || order.paymentMode || "Online Payment";
          const isCOD = String(rawMethod).toLowerCase().includes('cod') || String(rawMethod).toLowerCase().includes('cash');
          return { ...order, paymentMethod: isCOD ? "Cash on Delivery" : "Online Payment" };
        });
        setShopOrders(formattedOrders);
        setDispatchStatuses(Object.fromEntries(formattedOrders
          .filter((order) => order.status === 'Out for Delivery')
          .map((order) => [order.subOrderId, order.deliveryBoy ? 'Rider assigned' : 'Finding a rider'])));
        const statusMap = {};
        formattedOrders.forEach(order => { statusMap[order.subOrderId] = order.status === 'Accepted' ? 'Preparing' : order.status === 'Ready for pickup' ? 'Out for Delivery' : order.status || "Pending"; });
        setLocalStatuses(statusMap);
      }
    } catch (err) {
      console.error("Error sourcing metrics database:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void fetchOwnerOrders(); }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchOwnerOrders]);

  useEffect(() => {
    if (!socket) return;

    socket.off('newOrderReceived');

    const onAssignmentAssigned = (data) => {
      setDispatchStatuses((previous) => ({ ...previous, [data.subOrderId]: 'Rider assigned' }));
    };
    const onAssignmentReassigning = (data) => {
      setDispatchStatuses((previous) => ({ ...previous, [data.subOrderId]: 'Finding another rider' }));
    };
    const onOrderStatusUpdated = (data) => {
      const updatedStatus = data.newStatus || data.status || data.orderStatus;
      if (!updatedStatus || !data.subOrderId) return;
      setShopOrders((previous) => previous.map((entry) => String(entry.subOrderId) === String(data.subOrderId) ? { ...entry, status: updatedStatus } : entry));
      setLocalStatuses((previous) => ({ ...previous, [data.subOrderId]: updatedStatus }));
    };
    socket.on('deliveryAssignmentAssigned', onAssignmentAssigned);
    socket.on('deliveryAssignmentReassigning', onAssignmentReassigning);
    socket.on('orderStatusUpdated', onOrderStatusUpdated);

    const onNewOrderReceived = (incomingOrder) => {
      const rawPayment = 
        incomingOrder.paymentMethod || 
        incomingOrder.paymentMode || 
        "Online Payment";

      let cleanPaymentString = "Online Payment";
      if (rawPayment) {
        const normalized = String(rawPayment).toLowerCase();
        if (normalized.includes('cod') || normalized.includes('cash')) {
          cleanPaymentString = "Cash on Delivery";
        }
      }

      const mappedLiveOrder = {
        ...incomingOrder,
        paymentMethod: cleanPaymentString,
        paymentMode: cleanPaymentString
      };
      
      setNewLiveIndicator(prev => prev + 1);
      setShopOrders(prev => prev.some((entry) => String(entry.subOrderId) === String(incomingOrder.subOrderId)) ? prev.map((entry) => String(entry.subOrderId) === String(incomingOrder.subOrderId) ? { ...entry, ...mappedLiveOrder } : entry) : [mappedLiveOrder, ...prev]);
      
      setLocalStatuses(prev => ({ 
        ...prev, 
        [incomingOrder.subOrderId]: incomingOrder.status || "Pending" 
      }));
    };
    socket.on('newOrderReceived', onNewOrderReceived);
    const onReconnect = () => { void fetchOwnerOrders(); };
    socket.on('connect', onReconnect);

    return () => {
      socket.off('newOrderReceived', onNewOrderReceived);
      socket.off('connect', onReconnect);
      socket.off('deliveryAssignmentAssigned', onAssignmentAssigned);
      socket.off('deliveryAssignmentReassigning', onAssignmentReassigning);
      socket.off('orderStatusUpdated', onOrderStatusUpdated);
    };
  }, [socket, fetchOwnerOrders]);

  const handleDropdownSelection = (subOrderId, selectedValue) => {
    setLocalStatuses(prev => ({
      ...prev,
      [subOrderId]: selectedValue
    }));
  };

  const handleCommitStatusUpdate = async (masterOrderId, subOrderId, requestedStatus) => {
    const targetStatus = requestedStatus || localStatuses[subOrderId];
    setIsSavingMap(prev => ({ ...prev, [subOrderId]: true }));
    try {
      const order = shopOrders.find((item) => String(item.subOrderId) === String(subOrderId));
      const transitions = targetStatus === 'Out for Delivery' && order?.status === 'Preparing' ? ['Ready for pickup', 'Out for Delivery'] : [targetStatus];
      let res;
      for (const status of transitions) {
        res = await axios.put(`${serverUrl}/api/orders/update-status`, { masterOrderId, subOrderId, status }, { withCredentials: true });
      }

      if (res.data.success) {
        setShopOrders((prev) =>
          prev.map((item) =>
            item.subOrderId === subOrderId ? { ...item, status: res.data.status || targetStatus } : item
          )
        );
        setLocalStatuses((previous) => ({ ...previous, [subOrderId]: res.data.status || targetStatus }));
        if ((res.data.status || targetStatus) === 'Out for Delivery') {
          setDispatchStatuses((previous) => ({ ...previous, [subOrderId]: res.data.dispatchPending ? 'Retry queued' : 'Finding a rider' }));
        } else {
          setDispatchStatuses((previous) => { const next = { ...previous }; delete next[subOrderId]; return next; });
        }

      }
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || "Failed to save status changes securely.");
      void fetchOwnerOrders();
    } finally {
      setIsSavingMap(prev => ({ ...prev, [subOrderId]: false }));
    }
  };

  const handleRejectOrder = (order) => setRejectingOrder(order);

  const confirmRejectOrder = async () => {
    const order = rejectingOrder;
    if (!order || isSavingMap[order.subOrderId]) return;
    setIsSavingMap((previous) => ({ ...previous, [order.subOrderId]: true }));
    try {
      await axios.post(`${serverUrl}/api/orders/reject-suborder`, { masterOrderId: order.masterOrderId, subOrderId: order.subOrderId }, { withCredentials: true });
      setShopOrders((previous) => previous.map((entry) => entry.subOrderId === order.subOrderId ? { ...entry, status: "Rejected" } : entry));
      setLocalStatuses((previous) => ({ ...previous, [order.subOrderId]: "Rejected" }));
    } catch (error) {
      toast.error(error.response?.data?.message || "This order could not be rejected. Refresh and try again.");
      void fetchOwnerOrders();
    } finally {
      setIsSavingMap((previous) => ({ ...previous, [order.subOrderId]: false }));
      setRejectingOrder(null);
    }
  };

  const formatOrderTime = (timestampString) => {
    if (!timestampString) return "Just now";
    const dateObj = new Date(timestampString);
    return dateObj.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  };

  const getBadgeStyle = (status) => {
    switch(status) {
      case 'Preparing': return 'bg-orange-50 text-orange-700 border-orange-200';
      case 'Ready for pickup': return 'bg-orange-50 text-orange-700 border-orange-200';
      case 'Accepted': return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'Out for Delivery': return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'Completed': return 'bg-green-50 text-green-700 border-green-200';
      case 'Rejected':
      case 'Cancelled': return 'bg-red-50 text-red-700 border-red-200';
      default: return 'bg-amber-50 text-amber-700 border-amber-200';
    }
  };

  if (loading) return <div className="text-center py-20 font-black text-gray-400">Loading Incoming Shop Orders...</div>;

  return (
    <div className="max-w-5xl mx-auto p-4 md:p-8 min-h-screen bg-neutral-50 font-sans mt-[80px]">
      
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-b pb-4 border-neutral-200 mb-8 gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-[#ff4d2d] rounded-2xl text-white shadow-md shadow-orange-500/20">
            <FaStore size={22} />
          </div>
          <div>
            <h1 className="text-2xl font-black text-neutral-800 tracking-tight">My Kitchen Orders</h1>
            <p className="text-xs text-neutral-400 font-medium">Manage order tracks and update preparation status stages live</p>
          </div>
        </div>

        {newLiveIndicator > 0 && (
          <button 
            onClick={() => setNewLiveIndicator(0)}
            className="bg-red-500 text-white flex items-center gap-2 px-4 py-2 rounded-2xl text-xs font-black animate-bounce shadow-lg shadow-red-500/20 hover:bg-red-600 transition-all"
          >
            <FaBell className="animate-pulse" />
            <span>{newLiveIndicator} New Orders Received! Click to Clear</span>
          </button>
        )}
      </div>

      {shopOrders.length === 0 ? (
        <div className="text-center bg-white p-16 rounded-[2rem] border border-neutral-200/60 text-neutral-400 font-bold shadow-sm">
          No items ordered from your shop location yet.
        </div>
      ) : (
        <div className="space-y-6">
          {shopOrders.map((order) => {
            const currentChosenStatus = localStatuses[order.subOrderId] || (order.status === 'Accepted' ? 'Preparing' : order.status === 'Ready for pickup' ? 'Out for Delivery' : order.status || 'Pending');
            const hasUnsavedChanges = currentChosenStatus !== order.status;
            const isCurrentlySaving = isSavingMap[order.subOrderId] || false;

            const orderSubTotal = Number(order.subTotal || 0);
            const displayTotal = orderSubTotal >= 500 ? orderSubTotal : orderSubTotal + 40;

            return (
              <div 
                key={order.subOrderId} 
                className={`bg-white rounded-3xl border transition-all duration-300 p-6 relative overflow-hidden ${
                  hasUnsavedChanges ? 'border-orange-300 ring-2 ring-orange-500/5 shadow-md' : 'border-neutral-200/70 shadow-sm'
                }`}
              >
                <div className="absolute top-0 left-0 right-0 h-1.5 bg-neutral-100" />

                <div className="flex flex-col md:flex-row md:justify-between md:items-start border-b border-neutral-100 pb-4 mb-4 gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-base font-black text-neutral-800">
                      <FaUser className="text-neutral-400" size={14} />
                      <h2>{order.customer?.fullName || order.customer?.name || "Customer Account"}</h2>
                    </div>
                    <p className="text-xs text-neutral-400 font-medium">{order.customer?.email}</p>
                    {order.customer?.phone && (
                      <div className="flex items-center gap-1 text-xs text-neutral-500 pt-0.5">
                        <FaPhone size={10} className="text-neutral-400" /> <span>{order.customer.phone}</span>
                      </div>
                    )}
                  </div>

                  <div className="max-w-xs md:text-right space-y-1.5">
                    <div className="flex items-center md:justify-end gap-1 text-xs text-neutral-600 font-bold">
                      <FaMapMarkerAlt className="text-orange-500 shrink-0" size={12} />
                      <span className="truncate">{order.deliveryAddress?.text}</span>
                    </div>
                    <div className="flex items-center md:justify-end gap-1 text-[11px] font-semibold text-neutral-400">
                      <FaClock size={11} className="text-neutral-300" />
                      <span>Ordered: {formatOrderTime(order.createdAt)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 items-center mb-6">
                  {order.items && order.items.map((itemGroup, idx) => {
                    const name = itemGroup.item?.name || "Menu Item";
                    const image = itemGroup.item?.image;
                    return (
                      <div 
                        key={idx} 
                        className="inline-flex flex-col items-center p-3 bg-neutral-50 rounded-2xl border border-neutral-200/50 text-center min-w-[120px] max-w-[140px]"
                      >
                        <FoodItemImage imageUrl={image} shopImageUrl={order.shop?.image} alt={name} className="w-16 h-16 rounded-xl object-cover shadow-sm border border-white" />
                        <span className="text-xs font-extrabold text-neutral-800 truncate w-full mt-2">{name}</span>
                        <span className="text-[10px] text-neutral-400 font-bold mt-0.5">
                          Qty: {itemGroup.quantity} <span className="text-neutral-300">×</span> ₹{Number(itemGroup.price || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="bg-neutral-50 rounded-2xl p-4 flex flex-wrap justify-between items-center gap-4 border border-neutral-100">
                  <div className="flex gap-4 items-center flex-wrap">
                    <div className="text-xs text-neutral-500">
                      Payment Method: 
                      <strong className="text-neutral-700 block uppercase text-[10px] tracking-wider mt-0.5">
                        {order.paymentMethod}
                      </strong>
                    </div>
                    
                    <div className="text-xs text-neutral-500 border-l pl-4 border-neutral-200">
                      Total Amount: 
                      <strong className="text-base font-black text-neutral-800 block">
                        ₹{Number(displayTotal).toLocaleString('en-IN')}
                      </strong>
                      {orderSubTotal >= 500 && (
                        <span className="text-[9px] text-emerald-600 font-bold block tracking-wide">
                          FREE DELIVERY APPLIED
                        </span>
                      )}
                    </div>
                    
                    <div className="text-xs text-neutral-500 border-l pl-4 border-neutral-200 flex items-center gap-2">
                      <span>Current Status:</span> 
                      <span className={`px-3 py-1 font-extrabold rounded-full text-[11px] border flex items-center gap-1.5 ${getBadgeStyle(order.status)}`}>
                        <FaCircle size={6} className={order.status === 'Preparing' ? 'animate-pulse' : ''} />
                        {order.status || 'Pending'}
                      </span>
                    </div>
                    {order.status === 'Out for Delivery' && (
                      <div className="text-xs text-neutral-500 border-l pl-4 border-neutral-200">
                        Dispatch:
                        <strong className="block text-[10px] uppercase tracking-wider mt-0.5 text-orange-700">
                          {dispatchStatuses[order.subOrderId] || (order.deliveryBoy ? 'Rider assigned' : 'Finding a rider')}
                        </strong>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-3 ml-auto sm:ml-0">
                    {order.status === 'Pending' ? <>
                      <button type="button" disabled={isCurrentlySaving} onClick={() => handleCommitStatusUpdate(order.masterOrderId, order.subOrderId, 'Preparing')} className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50">{isCurrentlySaving ? 'Saving...' : 'Accept Order'}</button>
                      <button type="button" disabled={isCurrentlySaving} onClick={() => handleRejectOrder(order)} className="rounded-xl border border-red-200 px-4 py-2 text-xs font-black text-red-700 hover:bg-red-50 disabled:opacity-50">Reject Order</button>
                    </> : ['Accepted', 'Preparing', 'Ready for pickup'].includes(order.status) ? <>
                    <div className="flex items-center gap-1.5">
                      <label className="text-[11px] font-black uppercase tracking-wider text-neutral-400">Change To:</label>
                      <select
                        value={currentChosenStatus}
                        onChange={(e) => handleDropdownSelection(order.subOrderId, e.target.value)}
                        className="bg-white border border-neutral-200 rounded-xl px-3 py-2 text-xs font-bold text-neutral-700 shadow-sm focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition-all cursor-pointer"
                      >
                        <option value="Preparing">Preparing</option>
                        <option value="Out for Delivery">Out for Delivery</option>
                      </select>
                    </div>

                    {hasUnsavedChanges && <button
                      disabled={isCurrentlySaving}
                      onClick={() => handleCommitStatusUpdate(order.masterOrderId, order.subOrderId)}
                      className="px-4 py-2 rounded-xl bg-orange-500 text-xs font-black text-white shadow-md shadow-orange-500/10 hover:bg-orange-600 active:scale-95 disabled:opacity-50"
                    >
                      {isCurrentlySaving ? "Saving..." : "Update Status"}
                    </button>}
                    </> : null}
                  </div>
                </div>

              </div>
            );
          })}
        </div>
      )}
      {rejectingOrder && <AppDialog title="Reject this pending order?" description="The customer will receive a full eligible refund. This action cannot be undone." cancelLabel="Keep order" confirmLabel="Confirm rejection" danger loading={Boolean(isSavingMap[rejectingOrder.subOrderId])} onCancel={() => setRejectingOrder(null)} onConfirm={() => void confirmRejectOrder()} />}
    </div>
  );
};

export default OwnerOrderPage;
