import { lazy, Suspense, useEffect } from 'react';
import { Route, Routes, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import Nav from './components/Nav';
import useGetCurrentUser from './hooks/useGetCurrentUser';
import { useSelector } from 'react-redux';
import axios from 'axios';
import { useDispatch } from 'react-redux';
import { setUserData } from './redux/user.Slice';
import { setMyShopData } from './redux/ownerSlice';
import useGetCity from './hooks/useGetCity';
import useGetMyShop from './hooks/useGetMyShop';
import useUpdateLocation from './hooks/useUpdateLocation';
import { SocketProvider } from './context/SocketContext';
import { getRoleHome } from './utils/authNavigation';

const SignUp = lazy(() => import('./pages/signUp'));
const SignIn = lazy(() => import('./pages/signIn'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const Home = lazy(() => import('./pages/Home'));
const UserDashboard = lazy(() => import('./components/UserDashboard'));
const CreateEditShop = lazy(() => import('./pages/CreateEditShop'));
const AddItem = lazy(() => import('./pages/AddItem'));
const EditItem = lazy(() => import('./pages/EditItem'));
const Cart = lazy(() => import('./pages/Cart'));
const CheckOut = lazy(() => import('./pages/CheckOut'));
const OrderPlaced = lazy(() => import('./pages/OrderPlaced'));
const UserOrderPage = lazy(() => import('./pages/UserOrderPage'));
const OwnerOrderPage = lazy(() => import('./pages/OwnerOrderPage'));
const DeliveryBoy = lazy(() => import('./components/DeliveryBoy'));
const OrderTrackingPage = lazy(() => import('./pages/OrderTrackingPage'));
const ShopDetails = lazy(() => import('./components/ShopDetails'));
const SearchPage = lazy(() => import('./components/SearchPage'));
const DeliveryHistory = lazy(() => import('./pages/DeliveryHistory'));
const PublicHome = lazy(() => import('./pages/PublicHome'));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));

function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { userData, loading } = useSelector((state) => state.user);
  const userRoleCleaned = String(userData?.role || userData?.user?.role || '').toLowerCase();
  const isOwner = userRoleCleaned === 'owner';
  const isDeliveryBoy = userRoleCleaned === 'delivery' || userRoleCleaned === 'deliveryboy';
  const isAdmin = userRoleCleaned === 'admin';

  useGetCurrentUser();
  useGetCity();
  useGetMyShop(isOwner);
  useUpdateLocation();

  useEffect(() => {
    if (!userData) return undefined;
    const interceptorId = axios.interceptors.response.use(
      (response) => response,
      (error) => {
        if (error.response?.status === 401) {
          dispatch(setUserData(null));
          dispatch(setMyShopData(null));
          const protectedPath = ['/checkout', '/order-placed', '/my-orders', '/dashboard/orders', '/delivery/dashboard', '/delivery-history', '/create-edit-shop', '/add-item', '/edit-item/'].some((path) => location.pathname.startsWith(path)) || location.pathname.startsWith('/order-tracking/');
          if (protectedPath) navigate('/signin', { replace: true, state: { from: location } });
        }
        return Promise.reject(error);
      }
    );
    return () => axios.interceptors.response.eject(interceptorId);
  }, [userData, location, navigate, dispatch]);

  const hideNavPaths = ['/create-edit-shop', '/checkout', '/order-placed', '/my-orders', '/dashboard/orders'];

  useEffect(() => {
    if (!loading && userData && isDeliveryBoy && location.pathname === '/home') {
      navigate('/delivery/dashboard', { replace: true });
    }
  }, [userData, loading, isDeliveryBoy, location.pathname, navigate]);

  useEffect(() => {
    if (!loading && userData && isAdmin && location.pathname !== '/admin') navigate('/admin', { replace: true });
  }, [userData, loading, isAdmin, location.pathname, navigate]);

  useEffect(() => {
    if (!loading && userData && location.pathname === '/') navigate(getRoleHome(userData), { replace: true });
  }, [userData, loading, location.pathname, navigate]);

  const shouldHideNav = hideNavPaths.includes(location.pathname) || location.pathname === '/admin' || location.pathname.startsWith('/order-tracking');

  const requireAuth = (element, allowedRoles = ['user', 'owner', 'delivery', 'deliveryboy']) => {
    if (loading) return <div className="min-h-[50vh] animate-pulse bg-[#fff9f6]" aria-label="Checking session" />;
    if (!userData) return <Navigate to="/signin" replace state={{ from: location }} />;
    if (!allowedRoles.includes(userRoleCleaned)) return <Navigate to="/" replace />;
    return element;
  };

  return (
    <SocketProvider>
      <Toaster
        position="top-center"
        containerStyle={{ top: 95, zIndex: 999999 }}
        toastOptions={{ style: { zIndex: 999999 } }}
      />
      {location.pathname !== '/' && !shouldHideNav && <Nav />}
      <Suspense fallback={<div className="min-h-[50vh] animate-pulse bg-[#fff9f6]" aria-label="Loading page" />}>
        <Routes>
          <Route path="/" element={loading ? <div className="min-h-screen animate-pulse bg-[#fff9f6]" aria-label="Checking session" /> : userData ? <Navigate to={getRoleHome(userData)} replace /> : <PublicHome />} />
          <Route path="/signup" element={!loading && !userData ? <SignUp /> : loading ? <div className="min-h-[50vh] animate-pulse bg-[#fff9f6]" aria-label="Checking session" /> : <Navigate to={getRoleHome(userData)} replace />} />
          <Route path="/signin" element={!loading && !userData ? <SignIn /> : loading ? <div className="min-h-[50vh] animate-pulse bg-[#fff9f6]" aria-label="Checking session" /> : <Navigate to={getRoleHome(userData)} replace />} />
          <Route path="/home" element={userData && isDeliveryBoy ? <Navigate to="/delivery/dashboard" replace /> : <Home />} />
          <Route path="/discover" element={<UserDashboard />} />
          <Route path="/create-edit-shop" element={requireAuth(<CreateEditShop />, ['owner'])} />
          <Route path="/add-item" element={requireAuth(<AddItem />, ['owner'])} />
          <Route path="/edit-item/:itemId" element={requireAuth(<EditItem />, ['owner'])} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/cart" element={<Cart />} />
          <Route path="/checkout" element={requireAuth(<CheckOut />, ['user'])} />
          <Route path="/order-placed" element={requireAuth(<OrderPlaced />, ['user'])} />
          <Route path="/my-orders" element={requireAuth(<UserOrderPage currentUser={userData} />, ['user'])} />
          <Route path="/dashboard/orders" element={requireAuth(<OwnerOrderPage currentOwnerId={userData?._id} />, ['owner'])} />
          <Route path="/delivery/dashboard" element={requireAuth(<DeliveryBoy />, ['delivery', 'deliveryboy'])} />
          <Route path="/order-tracking/:masterOrderId/:subOrderId" element={requireAuth(<OrderTrackingPage />, ['user'])} />
          <Route path="/shop/:shopId" element={<ShopDetails />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/delivery-history" element={requireAuth(<DeliveryHistory />, ['delivery', 'deliveryboy'])} />
          <Route path="/admin" element={requireAuth(<AdminDashboard />, ['admin'])} />
          <Route path="*" element={<div>404 - Not Found</div>} />
        </Routes>
      </Suspense>
    </SocketProvider>
  );
}

export default App;
