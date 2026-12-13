import { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';
import axios from 'axios';
import { serverUrl } from '../config';

const SocketContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export const useSocket = () => useContext(SocketContext);

export const SocketProvider = ({ children }) => {
  const { userData } = useSelector((state) => state.user || {});
  const location = useLocation();
  const [socketSession, setSocketSession] = useState({ userId: null, socket: null });
  const socket = socketSession.userId === userData?._id ? socketSession.socket : null;
  
  const [ownerBadgeCount, setOwnerBadgeCount] = useState(0);
  const [userBadgeCount, setUserBadgeCount] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [notificationUnreadCount, setNotificationUnreadCount] = useState(0);
  const [notificationHasMore, setNotificationHasMore] = useState(false);
  const [notificationPage, setNotificationPage] = useState(1);
  const notificationIdsRef = useRef(new Set());
  const notificationUserIdRef = useRef(null);

  const refreshNotifications = useCallback(async ({ append = false, page = 1 } = {}) => {
    if (userData?.role !== 'user') return;
    const requestedUserId = userData?._id?.toString();
    try {
      const response = await axios.get(`${serverUrl}/api/notifications`, { withCredentials: true, params: { page, limit: 20 } });
      if (notificationUserIdRef.current !== requestedUserId) return;
      const rows = response.data?.notifications || [];
      notificationIdsRef.current = new Set([...notificationIdsRef.current, ...rows.map((row) => row._id)]);
      setNotifications((current) => {
        const merged = append ? [...current, ...rows] : rows;
        return [...new Map(merged.map((row) => [row._id, row])).values()];
      });
      setNotificationUnreadCount(Number(response.data?.unreadCount || 0));
      setNotificationHasMore(Boolean(response.data?.pagination?.hasMore));
      setNotificationPage(page);
    } catch { /* The persistent inbox is fetched again on reconnect or next page load. */ }
  }, [userData?._id, userData?.role]);

  const markNotificationRead = useCallback(async (notificationId) => {
    const requestedUserId = userData?._id?.toString();
    const response = await axios.patch(`${serverUrl}/api/notifications/${notificationId}/read`, {}, { withCredentials: true });
    if (notificationUserIdRef.current !== requestedUserId) return response.data;
    setNotifications((current) => current.map((entry) => entry._id === notificationId ? { ...entry, readAt: entry.readAt || new Date().toISOString() } : entry));
    setNotificationUnreadCount((count) => Math.max(0, count - (notifications.find((entry) => entry._id === notificationId && !entry.readAt) ? 1 : 0)));
    return response.data;
  }, [notifications, userData?._id]);

  const markAllNotificationsRead = useCallback(async () => {
    const requestedUserId = userData?._id?.toString();
    await axios.patch(`${serverUrl}/api/notifications/read-all`, {}, { withCredentials: true });
    if (notificationUserIdRef.current !== requestedUserId) return;
    const readAt = new Date().toISOString();
    setNotifications((current) => current.map((entry) => ({ ...entry, readAt: entry.readAt || readAt })));
    setNotificationUnreadCount(0);
  }, [userData?._id]);

  const loadMoreNotifications = useCallback(() => notificationHasMore ? refreshNotifications({ append: true, page: notificationPage + 1 }) : Promise.resolve(), [notificationHasMore, notificationPage, refreshNotifications]);

  const currentPathRef = useRef(location.pathname);
  useEffect(() => {
    currentPathRef.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    if (!userData?._id) {
      notificationUserIdRef.current = null;
      notificationIdsRef.current.clear();
      // Reset account-scoped inbox state after logout or account switch.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotifications([]);
      setNotificationUnreadCount(0);
      setNotificationHasMore(false);
      setNotificationPage(1);
      return;
    }
    notificationUserIdRef.current = userData._id.toString();
    notificationIdsRef.current.clear();
    setNotifications([]);
    setNotificationUnreadCount(0);
    setNotificationHasMore(false);
    setNotificationPage(1);

    const SOCKET_URL = window.location.hostname === "localhost" 
      ? "http://localhost:8000" 
      : "https://vingo-food-delivery-backend-tbhw.onrender.com";

    let cancelled = false;
    let newSocket;
    const onNewOrderReceived = () => {
      if (currentPathRef.current !== '/dashboard/orders') setOwnerBadgeCount((prev) => prev + 1);
    };
    const onOrderStatusUpdated = () => {
      if (currentPathRef.current !== '/my-orders') setUserBadgeCount((prev) => prev + 1);
    };
    const onNewNotification = (notification) => {
      if (!notification?._id || notificationIdsRef.current.has(notification._id)) return;
      notificationIdsRef.current.add(notification._id);
      setNotifications((current) => [notification, ...current]);
      if (!notification.readAt) setNotificationUnreadCount((count) => count + 1);
    };
    const onSocketConnected = () => { void refreshNotifications(); };
    import('socket.io-client').then(({ io }) => {
      if (cancelled) return;
      newSocket = io(SOCKET_URL, { withCredentials: true });
      setSocketSession({ userId: userData._id.toString(), socket: newSocket });
      newSocket.emit('joinRoom', userData._id.toString());
      newSocket.emit('joinUserRoom', userData._id.toString());
      newSocket.on('newOrderReceived', onNewOrderReceived);
      newSocket.on('orderStatusUpdated', onOrderStatusUpdated);
      newSocket.on('customerNotification', onNewNotification);
      newSocket.on('connect', onSocketConnected);
      void refreshNotifications();
    });

    return () => {
      cancelled = true;
      if (newSocket) {
        newSocket.off('newOrderReceived', onNewOrderReceived);
        newSocket.off('orderStatusUpdated', onOrderStatusUpdated);
        newSocket.off('customerNotification', onNewNotification);
        newSocket.off('connect', onSocketConnected);
        newSocket.disconnect();
      }
    };
  }, [userData?._id, userData?.role, refreshNotifications]);

  // Clear a badge when its destination screen becomes active.
  useEffect(() => {
    // These route-entry resets are intentional state transitions, not render derivations.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (location.pathname === '/dashboard/orders') setOwnerBadgeCount(0);
    if (location.pathname === '/my-orders') setUserBadgeCount(0);
  }, [location.pathname]);

  return (
    <SocketContext.Provider value={{ socket, ownerBadgeCount, userBadgeCount, notifications, notificationUnreadCount, notificationHasMore, refreshNotifications, loadMoreNotifications, markNotificationRead, markAllNotificationsRead }}>
      {children}
    </SocketContext.Provider>
  );
};
