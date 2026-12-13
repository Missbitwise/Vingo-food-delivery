import { lazy, Suspense } from 'react'
import { useSelector } from 'react-redux'
const UserDashboard = lazy(() => import('../components/UserDashboard'));
const OwnerDashboard = lazy(() => import('../components/OwnerDashboard'));
const DeliveryBoy = lazy(() => import('../components/DeliveryBoy'));

function Home() {
  const { userData } = useSelector((state) => state.user);

  const role = userData ? String(userData.role || userData.user?.role || '').toLowerCase() : 'user';

  return (
    <div className="w-[100vw] min-h-[100vh] pt-[100px] flex flex-col items-center bg-[#fff9f6]">
      <Suspense fallback={<div className="w-full max-w-6xl min-h-[60vh] animate-pulse rounded-3xl bg-orange-50" aria-label="Loading dashboard" />}>
        {role === "user" && <UserDashboard />}
        {role === "owner" && <OwnerDashboard />}
        {(role === "deliveryboy" || role === "delivery") && <DeliveryBoy />}
        {!['user', 'owner', 'deliveryboy', 'delivery'].includes(role) && (
          <div role="alert" className="p-8 text-center text-gray-700">Your account role could not be loaded. Please sign out and sign in again.</div>
        )}
      </Suspense>
    </div>
  );
}
export default Home
