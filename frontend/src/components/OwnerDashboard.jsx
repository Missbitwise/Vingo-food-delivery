import Nav from './Nav'; 
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { FaUtensils, FaPen, FaPlus } from "react-icons/fa"; 
import OwnerItemCard from './OwnerItemCard';

function OwnerDashboard() { 
  const { myShopData, loading, error } = useSelector((state) => state.owner);
  const { userData } = useSelector((state) => state.user);
  const navigate = useNavigate();

  const shopExists = !!(myShopData && (myShopData._id || myShopData.id));
  const verificationStatus = myShopData?.verificationStatus || userData?.verificationStatus || 'pending';

  if (loading) {
    return (
      <div className='w-full h-screen flex flex-col items-center justify-center bg-[#fff9f6]'>
        <div className='w-12 h-12 border-4 border-[#ff4d2d] border-t-transparent rounded-full animate-spin mb-4'></div>
        <p className='text-gray-500 font-medium'>Loading your dashboard...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className='w-full min-h-screen flex flex-col items-center justify-center gap-4 bg-[#fff9f6] px-6 text-center'>
        <p className='text-gray-700 font-medium'>We couldn’t load your shop dashboard. {error}</p>
        <button className='bg-[#ff4d2d] text-white px-6 py-2 rounded-lg font-bold' onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className='w-full min-h-screen bg-[#fff9f6] flex flex-col items-center pb-10'>
      <Nav />
      <div className="h-[20px]"></div>

      {!shopExists ? (
        <div className='flex justify-center items-center p-4 sm:p-6 w-full mt-10'>
          <div className='w-full max-w-md bg-white shadow-lg rounded-2xl p-8 border border-gray-100 hover:shadow-xl transition-shadow duration-300'>
            <div className='flex flex-col items-center text-center'>
              {verificationStatus !== 'approved' && <p className='mb-5 rounded-lg bg-amber-50 p-3 text-sm text-amber-900' role='status'>Your owner account is awaiting shop verification. Finish your shop details to submit the application.</p>}
              <FaUtensils className='text-[#ff4d2d] w-16 h-16 sm:w-20 sm:h-20 mb-4' />
              <h2 className='text-2xl font-bold text-gray-800 mb-2'>Add Your Restaurant</h2>
              <p className='text-gray-500 mb-6'>Join our platform and reach more customers.</p>
              <button 
                className='bg-[#ff4d2d] text-white px-8 py-3 rounded-xl font-bold hover:bg-[#e64429] transition-colors w-full'
                onClick={() => navigate('/create-edit-shop')}
              >
                Get Started
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className='w-full flex flex-col items-center gap-6 px-4 sm:px-6 animate-in fade-in duration-500'>
          <h1 className='text-2xl sm:text-3xl text-gray-900 flex items-center gap-3 mt-2 text-center font-bold capitalize'>
            <FaUtensils className='text-[#ff4d2d] w-10 h-10' />
            Welcome to {myShopData.name}
          </h1>

          {verificationStatus !== 'approved' && <div className={`w-full max-w-3xl rounded-xl border p-4 text-sm ${verificationStatus === 'rejected' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`} role='status'>
            <strong>{verificationStatus === 'rejected' ? 'Shop application needs attention' : 'Shop awaiting verification'}</strong>
            <p className='mt-1'>{verificationStatus === 'rejected' ? (myShopData?.verificationReason || 'Your shop is not visible to customers while its application is rejected.') : 'Your account has been created successfully! Your shop is currently awaiting verification. Once your shop is verified and approved by Vingo, it will become visible to customers.'}</p>
          </div>}

          <div className='bg-white shadow-lg rounded-xl overflow-hidden border border-orange-100 w-full max-w-3xl relative'>
            <div 
              className='absolute top-4 right-4 bg-[#ff4d2d] text-white p-2 rounded-full shadow-md hover:bg-orange-600 transition-colors cursor-pointer z-10'
              onClick={() => navigate("/create-edit-shop")}
            >
              <FaPen size={20} />
            </div>

            <img 
              src={myShopData.image} 
              alt={myShopData.name} 
              className='w-full h-48 sm:h-64 object-cover' 
              onError={(e) => { e.target.src = 'https://via.placeholder.com/800x400?text=No+Image+Available'; }}
            />

            <div className='p-4 sm:p-6'>
              <h1 className='text-xl sm:text-2xl font-bold text-gray-800 mb-2'>{myShopData.name}</h1>
              <p className='text-gray-500 text-sm'>{myShopData.city}, {myShopData.state}</p>
              <p className='text-gray-500 text-sm mb-4'>{myShopData.address}</p>
            </div>
          </div>

          {verificationStatus === 'approved' && <div className='w-full max-w-3xl mt-4'>
            <div className='flex justify-between items-center mb-6'>
              <h3 className="text-xl font-bold text-gray-800">Your Menu</h3>
              <button 
                onClick={() => navigate("/add-item")}
                className='flex items-center gap-2 bg-[#ff4d2d] text-white px-4 py-2 rounded-lg text-sm font-bold shadow-md hover:bg-orange-600'
              >
                <FaPlus size={12}/> Add Item
              </button>
            </div>

            {(!myShopData.items || myShopData.items.length === 0) ? (
              <div className='w-full bg-white shadow-lg rounded-2xl p-8 text-center'>
                <p className='text-gray-600 mb-6'>Your menu is currently empty.</p>
                <button 
                  className='bg-[#ff4d2d] text-white px-8 py-2.5 rounded-full font-medium'
                  onClick={() => navigate("/add-item")}
                >
                  Add Your First Item
                </button>
              </div>
            ) : (
              <div className='flex flex-col gap-4'>
                {myShopData.items.map((item, index) => (
                  <OwnerItemCard key={item._id || index} data={item} shopImageUrl={myShopData.image} />
                ))}
              </div>
            )}
          </div>}
        </div>
      )}
    </div>
  );
}

export default OwnerDashboard;
