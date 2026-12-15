import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaArrowRight } from 'react-icons/fa';
import { useSelector } from 'react-redux';
import useFoodDiscovery from '../hooks/useFoodDiscovery';
import CategoryCard from './CategoryCard';
import FoodItemImage from './FoodItemImage';
import CitySelector from './CitySelector';

export default function FoodDiscoveryPreview() {
  const navigate = useNavigate();
  const { currentCity } = useSelector((state) => state.user);
  const { items, loading, error, tryAgain } = useFoodDiscovery(currentCity);
  const categories = useMemo(() => {
    const grouped = new Map();
    items.forEach((item) => {
      if (!item.category) return;
      const current = grouped.get(item.category) || { category: item.category, image: item.image, imageName: item.name, count: 0 };
      if (!current.image && item.image) current.image = item.image;
      current.count += 1;
      grouped.set(item.category, current);
    });
    return [...grouped.values()].sort((left, right) => left.category.localeCompare(right.category));
  }, [items]);
  const dishes = items.slice(0, 8);

  return (
    <section className="bg-[#fff9f6] px-5 py-16 md:px-10 md:py-20" aria-labelledby="food-discovery-title">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-bold uppercase tracking-[.18em] text-[#ff4d2d]">Made for a good appetite</p>
            <h2 id="food-discovery-title" className="mt-2 text-3xl font-black md:text-4xl">Find your next favourite</h2>
            <p className="mt-2 text-gray-600">Browse dishes and cuisines{currentCity ? `, with availability in ${currentCity}` : ' from Vingo’s supported cities'}.</p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <CitySelector currentCity={currentCity} />
            <button type="button" onClick={() => navigate('/discover')} className="font-bold text-[#ff4d2d]">Explore all food <FaArrowRight className="ml-2 inline" /></button>
          </div>
        </div>

        {loading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6" role="status" aria-label="Loading food categories">{Array.from({ length: 6 }, (_, index) => <div key={index} className="aspect-square animate-pulse rounded-2xl bg-orange-100" />)}</div>
          : error ? <div className="rounded-2xl bg-white p-6 text-gray-700" role="alert">{error}<button type="button" onClick={tryAgain} className="ml-3 font-bold text-[#ff4d2d]">Try again</button></div>
            : categories.length ? <div className="-mx-1 flex gap-4 overflow-x-auto px-1 pb-4">{categories.map((category) => <div key={category.category} className="relative"><CategoryCard data={category} onClick={() => navigate(`/discover?category=${encodeURIComponent(category.category)}`)} /><span className="sr-only">{category.count} dishes</span></div>)}</div>
              : <p className="rounded-2xl bg-white p-6 text-gray-600">Food categories will appear here when the catalogue is available.</p>}

        {!loading && !error && dishes.length > 0 && <div className="mt-9">
          <div className="mb-4 flex items-center justify-between"><h3 className="text-xl font-extrabold">Dishes to discover</h3><button type="button" onClick={() => navigate('/discover')} className="text-sm font-bold text-[#ff4d2d]">View all <FaArrowRight className="ml-1 inline" size={11} /></button></div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {dishes.map((item) => <button key={item._id || item.catalogueKey || item.name} type="button" onClick={() => item.shop?._id ? navigate(`/shop/${item.shop._id}`) : navigate(`/discover?search=${encodeURIComponent(item.name)}`)} className="overflow-hidden rounded-2xl bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff4d2d]">
              <FoodItemImage imageUrl={item.image} name={item.name} alt={item.name} className="aspect-[4/3] w-full object-cover" />
              <span className="block px-3 pb-3 pt-2"><span className="block truncate font-bold text-gray-800">{item.name}</span><span className="mt-1 block text-xs text-gray-500">{item.category}</span></span>
            </button>)}
          </div>
        </div>}
      </div>
    </section>
  );
}
