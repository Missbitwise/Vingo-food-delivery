import React, { useRef, useState, useEffect } from 'react';
import CategoryCard from './CategoryCard.jsx';
import { categories } from '../category.js';
import { FaChevronLeft, FaChevronRight, FaStar, FaBiking, FaStoreSlash, FaPlus, FaMinus, FaShoppingCart, FaTimes } from 'react-icons/fa';
import axios from 'axios';
import { useSelector, useDispatch } from 'react-redux'; 
import { serverUrl } from '../config'; 
import { addToCart, decrementQuantity } from '../redux/user.Slice.js'; 
import FoodItemImage from './FoodItemImage.jsx';
import { useNavigate, useSearchParams } from 'react-router-dom';

const ShopSkeleton = () => (
  <div className="animate-pulse flex flex-col w-full">
    <div className="h-52 md:h-60 bg-gray-200 rounded-3xl w-full"></div>
    <div className="h-5 bg-gray-200 rounded w-2/3 mt-4"></div>
    <div className="h-4 bg-gray-200 rounded w-1/3 mt-2"></div>
  </div>
);

const ItemSkeleton = () => (
  <div className="animate-pulse bg-white rounded-3xl p-3 border border-gray-100 shadow-sm w-full">
    <div className="h-44 bg-gray-200 rounded-2xl w-full"></div>
    <div className="h-5 bg-gray-200 rounded w-3/4 mt-4"></div>
    <div className="h-3 bg-gray-200 rounded w-1/2 mt-1"></div>
    <div className="flex justify-between items-center mt-4">
      <div className="h-5 bg-gray-200 rounded w-1/4"></div>
      <div className="h-8 bg-gray-200 rounded-2xl w-1/3"></div>
    </div>
  </div>
);

function UserDashboard() {
  const scrollRef = useRef(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  
  const rawSearch = searchParams.get('search');
  const searchQuery = (rawSearch && rawSearch !== "null") ? rawSearch.toLowerCase().trim() : "";

  const [showLeft, setShowLeft] = useState(false);
  const [showRight, setShowRight] = useState(true);
  const [allShops, setAllShops] = useState([]);
  const [loading, setLoading] = useState(true);
  const [shopsError, setShopsError] = useState("");
  const [suggestedItems, setSuggestedItems] = useState([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState(null);

  const dispatch = useDispatch();
  const { currentCity, cartItem } = useSelector((state) => state.user || { cartItem: [] });

  const getItemQty = (itemId) => {
    const item = cartItem.find((i) => i._id === itemId);
    return item ? item.quantity : 0;
  };

  const checkScroll = () => {
    if (scrollRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = scrollRef.current;
      setShowLeft(scrollLeft > 5);
      setShowRight(scrollLeft < scrollWidth - clientWidth - 5);
    }
  };

  useEffect(() => {
    const currentRef = scrollRef.current;
    if (currentRef) {
      checkScroll();
      currentRef.addEventListener('scroll', checkScroll);
    }
    return () => currentRef?.removeEventListener('scroll', checkScroll);
  }, []);

  const scroll = (direction) => {
    const amount = window.innerWidth < 768 ? 250 : 450;
    scrollRef.current.scrollBy({ left: direction === 'left' ? -amount : amount, behavior: 'smooth' });
  };

  useEffect(() => {
    let active = true;
    const fetchHomeData = async () => {
      if (!currentCity || currentCity === "Unknown Location") {
        setAllShops([]);
        setShopsError("");
        setSuggestedItems([]);
        setLoading(false);
        setItemsLoading(false);
        return;
      }

      setLoading(true);
      setItemsLoading(true);
      setShopsError("");
      try {
        const { data } = await axios.get(`${serverUrl}/api/v1/shops/city-home`, { params: { city: currentCity } });
        if (!active) return;
        setAllShops(Array.isArray(data?.shops) ? data.shops : []);
        setSuggestedItems(Array.isArray(data?.catalogue) ? data.catalogue : []);
      } catch (error) {
        if (active) {
          console.error("Dashboard Fetch Error:", error);
          setShopsError("Shops could not be loaded. Please try again.");
        }
      } finally {
        if (active) {
          setLoading(false);
          setItemsLoading(false);
        }
      }
    };
    fetchHomeData();
    return () => { active = false; };
  }, [currentCity]);

  let filteredItems = (selectedCategory && selectedCategory !== "null")
    ? suggestedItems.filter(item => item.category?.toLowerCase() === selectedCategory.toLowerCase())
    : suggestedItems;

  if (searchQuery) {
    filteredItems = filteredItems.filter(item => 
      item.name?.toLowerCase().includes(searchQuery) || 
      item.category?.toLowerCase().includes(searchQuery) ||
      item.shop?.name?.toLowerCase().includes(searchQuery)
    );
  }

  return (
    <div className='w-full flex flex-col items-center bg-[#fff9f6] pb-20 px-4 pt-11 -mt-10 relative z-10'>
      <div className="w-full max-w-6xl">
        <div className="flex justify-between items-center mb-5">
          <h1 className='text-gray-800 text-2xl font-bold'>Inspiration for your first order</h1>
          {selectedCategory && selectedCategory !== "null" && (
            <button 
              onClick={() => setSelectedCategory(null)}
              className="flex items-center gap-1.5 text-xs font-bold text-[#ff4d2d] bg-orange-50 px-3 py-1.5 rounded-full hover:bg-orange-100 transition-colors"
            >
              Show All Items <FaTimes size={10} />
            </button>
          )}
        </div>

        <div className='relative group'>
          {showLeft && (
            <button onClick={() => scroll('left')} className='absolute left-[-15px] top-1/2 -translate-y-1/2 z-20 p-3 rounded-full bg-white shadow-xl text-[#ff4d2d]'><FaChevronLeft /></button>
          )}
          <div ref={scrollRef} className='flex overflow-x-auto gap-4 py-4 no-scrollbar scroll-smooth'>
            {categories?.map((cate, i) => {
              const isSelected = selectedCategory?.toLowerCase() === cate.category?.toLowerCase();
              return (
                <div 
                  key={i} 
                  className={`rounded-2xl transition-all duration-300 shrink-0 ${
                    isSelected ? 'ring-4 ring-[#ff4d2d] scale-95 shadow-inner' : 'hover:scale-105'
                  }`}
                >
                  <CategoryCard 
                    data={cate} 
                    onClick={() => setSelectedCategory(isSelected ? null : cate.category)} 
                  />
                </div>
              );
            })}
          </div>
          {showRight && (
            <button onClick={() => scroll('right')} className='absolute right-[-15px] top-1/2 -translate-y-1/2 z-20 p-3 rounded-full bg-white shadow-xl text-[#ff4d2d]'><FaChevronRight /></button>
          )}
        </div>
      </div>

      <div className="w-full max-w-6xl mt-12">
        <h1 className='text-gray-800 text-2xl font-bold mb-6 capitalize'>
          {currentCity && currentCity !== "Unknown Location" ? `Best shops in ${currentCity}` : "Choose a city to browse Vingo"}
        </h1>
        <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-8'>
          {loading ? (
            <>
              <ShopSkeleton />
              <ShopSkeleton />
              <ShopSkeleton />
            </>
          ) : shopsError ? (
            <div className="col-span-full text-center py-10 text-red-600" role="alert">{shopsError}</div>
          ) : allShops.length > 0 ? (
            allShops.map((shop) => (
              <div 
                key={shop._id} 
                onClick={() => navigate(`/shop/${shop._id}`)} 
                className='group cursor-pointer'
              >
                <div className='relative h-52 md:h-60 rounded-3xl overflow-hidden shadow-md'>
                  <img src={shop.image} alt={shop.name} loading="lazy" decoding="async" className='w-full h-full object-cover group-hover:scale-110 transition-transform duration-700' />
                  <div className='absolute bottom-3 left-3 bg-white/90 px-3 py-1 rounded-full flex items-center gap-1 text-sm font-bold'><FaStar className='text-green-600' /> 4.2</div>
                </div>
                <div className='mt-4'>
                  <h3 className='text-xl font-extrabold text-gray-800'>{shop.name}</h3>
                  <p className='text-gray-500 text-sm flex items-center gap-2 mt-1'><FaBiking className='text-[#ff4d2d]' /> {shop.address || shop.city}</p>
                  {shop.address && <p className="text-gray-400 text-xs mt-1">{shop.city}{shop.state ? `, ${shop.state}` : ""}</p>}
                </div>
              </div>
            ))
          ) : (
            <div className="col-span-full text-center py-10 text-gray-500">
               <FaStoreSlash className="mx-auto mb-2 text-gray-300" size={40}/> 
               {currentCity && currentCity !== "Unknown Location"
                 ? "Sorry! Vingo is not available in this city yet."
                 : "Choose a city from the location selector to see available restaurants."}
            </div>
          )}
        </div>
      </div>

      <div className="w-full max-w-6xl mt-12">
        <h1 className='text-gray-800 text-2xl font-bold mb-6 flex items-center gap-2'>
          {searchQuery 
            ? `Search results for "${searchQuery}" near ${currentCity || 'you'}` 
            : (selectedCategory && selectedCategory !== "null") ? `${selectedCategory} Options` : "Suggested items"
          }
        </h1>
        <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6'>
          {itemsLoading ? (
            <>
              <ItemSkeleton />
              <ItemSkeleton />
              <ItemSkeleton />
              <ItemSkeleton />
            </>
          ) : filteredItems.length > 0 ? (
            filteredItems.map((item) => {
              const itemQty = item._id ? getItemQty(item._id) : 0;
              return (
                <div 
                  key={item.catalogueKey || item.name} 
                  className="group bg-white rounded-3xl p-3 border border-transparent shadow-sm hover:shadow-xl hover:border-[#ff4d2d]/40 hover:-translate-y-1.5 transition-all duration-300 cursor-pointer"
                >
                  <div className="relative h-44 w-full rounded-2xl overflow-hidden">
                    <FoodItemImage imageUrl={item.image} shopImageUrl={item.shop?.image} alt={item.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                    {item.foodType && <div className={`absolute top-2 right-2 px-2 py-1 rounded-full text-[10px] font-bold shadow-sm ${item.foodType === 'veg' ? 'bg-green-50/90 text-green-600' : 'bg-red-50/90 text-red-600'}`}>
                      {item.foodType}
                    </div>}
                  </div>

                  <div className="mt-4">
                    <h3 className="font-extrabold text-gray-800 truncate group-hover:text-[#ff4d2d] transition-colors">{item.name}</h3>
                    <p className="text-xs text-gray-400 font-medium">{item.available ? item.shop?.name || "Partner Shop" : "Vingo catalogue item"}</p>
                    
                    <div className="flex justify-between items-center mt-4">
                      {item.available && <span className="text-sm font-black text-[#ff4d2d]">{String.fromCharCode(0x20b9)}{item.price}</span>}
                      {item.available ? <div className="flex items-center bg-[#ff4d2d] text-white rounded-2xl overflow-hidden shadow-sm">
                        <button 
                          onClick={(e) => { e.stopPropagation(); dispatch(decrementQuantity(item._id)); }}
                          className="p-2 hover:bg-[#e64429] transition-colors cursor-pointer"
                        >
                          <FaMinus size={10} />
                        </button>
                        <span className="px-1 font-bold text-xs min-w-[18px] text-center">{itemQty}</span>
                        <button 
                          onClick={(e) => { e.stopPropagation(); dispatch(addToCart(item)); }}
                          className="p-2 border-r border-white/20 hover:bg-[#e64429] transition-colors cursor-pointer"
                        >
                          <FaPlus size={10} />
                        </button>
                        <div className="p-2 bg-[#ff4d2d]"><FaShoppingCart size={12} /></div>
                      </div> : <span className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700" role="status">{currentCity && currentCity !== "Unknown Location" ? "Currently unavailable in your city" : "Choose a city to check availability"}</span>}
                    </div>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="col-span-full text-center py-12 text-gray-400 text-sm">
              {searchQuery 
                ? `No approved dishes match "${searchQuery}".`
                : `No approved dishes match this selection.`
              }
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export default UserDashboard;
