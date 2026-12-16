import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import axios from 'axios';
import { FaArrowRight, FaBiking, FaStore } from 'react-icons/fa';
import { serverUrl } from '../config';
import { setSelectedCity } from '../redux/user.Slice';
import Hero from '../components/Hero.jsx';
import FoodDiscoveryPreview from '../components/FoodDiscoveryPreview.jsx';

const normalizeCity = (city) => String(city || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');

export default function PublicHome() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { currentCity } = useSelector((state) => state.user);
  const [cities, setCities] = useState([]);
  const [citiesLoaded, setCitiesLoaded] = useState(false);
  const [citiesError, setCitiesError] = useState('');
  const [showAllCities, setShowAllCities] = useState(false);
  const [shops, setShops] = useState([]);
  const [shopsCity, setShopsCity] = useState('');
  const [shopsLoading, setShopsLoading] = useState(true);
  const [shopsError, setShopsError] = useState('');
  const [shopsRetry, setShopsRetry] = useState(0);
  const requestedCity = cities.find((city) => normalizeCity(city) === normalizeCity(currentCity));

  useEffect(() => {
    let active = true;
    axios.get(`${serverUrl}/api/v1/shops/cities`)
      .then(({ data }) => {
        if (!active) return;
        if (!Array.isArray(data)) throw new Error('The supported city list has an unexpected format.');
        setCities(data);
        setCitiesError('');
      })
      .catch((error) => {
        if (active) setCitiesError(error.response?.data?.message || 'Supported cities could not be loaded. Please try again.');
      })
      .finally(() => { if (active) setCitiesLoaded(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    if (!citiesLoaded) return () => { active = false; };

    axios.get(`${serverUrl}/api/v1/shops/all`, { params: requestedCity ? { city: requestedCity, limit: 8 } : { limit: 8 } })
      .then(({ data }) => {
        if (!active) return;
        if (!Array.isArray(data)) throw new Error('The shop list has an unexpected format.');
        setShops(data);
        setShopsCity(requestedCity || '');
        setShopsError('');
      })
      .catch((error) => {
        if (!active) return;
        setShops([]);
        setShopsCity(requestedCity || '');
        setShopsError(error.response?.data?.message || 'Shops could not be loaded. Please try again.');
      })
      .finally(() => { if (active) setShopsLoading(false); });
    return () => { active = false; };
  }, [currentCity, cities, citiesLoaded, shopsRetry, requestedCity]);

  const selectCity = (city) => {
    const supported = cities.find((entry) => normalizeCity(entry) === normalizeCity(city));
    if (!supported) return;
    localStorage.setItem('vingo_selected_city', supported);
    dispatch(setSelectedCity(supported));
    document.getElementById('shops')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const visibleCities = showAllCities ? cities : cities.slice(0, 6);

  return <main className="min-h-screen bg-[#fff9f6] text-[#24211f]">
    <Hero />
    <FoodDiscoveryPreview />

    <section id="shops" className="scroll-mt-6 bg-white px-5 py-16 md:px-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-bold uppercase tracking-[.18em] text-[#ff4d2d]">Local favourites</p>
        <h2 className="mt-2 text-3xl font-black md:text-4xl">{cities.some((city) => normalizeCity(city) === normalizeCity(currentCity)) ? `Best shops in ${currentCity}` : 'Discover shops across supported cities'}</h2>
          </div>
          <button type="button" onClick={() => navigate('/home')} className="font-bold text-[#ff4d2d]">
            Browse food <FaArrowRight className="ml-2 inline" />
          </button>
        </div>

        {shopsLoading || normalizeCity(shopsCity) !== normalizeCity(requestedCity) ? <p className="py-10 text-gray-500" role="status">Finding shops {currentCity ? `in ${currentCity}` : 'across supported cities'}…</p>
          : shopsError ? <div className="rounded-2xl bg-orange-50 p-8 text-gray-700" role="alert">{shopsError}<button type="button" onClick={() => { setShopsLoading(true); setShopsError(''); setShopsRetry((retry) => retry + 1); }} className="ml-3 font-bold text-[#ff4d2d]">Try again</button></div>
            : shops.length ? <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">{shops.map((shop) => <button key={shop._id} type="button" onClick={() => navigate(`/shop/${shop._id}`)} className="overflow-hidden rounded-3xl bg-[#fff9f6] text-left shadow-sm transition hover:-translate-y-1 hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff4d2d]"><img src={shop.image} alt={shop.name} loading="lazy" className="h-48 w-full object-cover"/><div className="p-5"><h3 className="text-lg font-extrabold">{shop.name}</h3><p className="mt-1 text-sm text-gray-500">{shop.address || shop.city}{shop.state ? ` · ${shop.state}` : ''}</p><span className="mt-4 inline-flex items-center gap-2 font-bold text-[#ff4d2d]">View menu <FaArrowRight size={12}/></span></div></button>)}</div>
              : <div className="rounded-2xl bg-[#fff9f6] p-8 text-gray-600">{cities.some((city) => normalizeCity(city) === normalizeCity(currentCity)) ? `No shops are listed in ${currentCity} yet.` : 'No shops are listed yet. Choose a supported city to narrow discovery.'}</div>}
      </div>
    </section>

    <section id="cities" className="scroll-mt-6 px-5 py-16 md:px-10">
      <div className="mx-auto max-w-7xl">
        <p className="font-bold uppercase tracking-[.18em] text-[#ff4d2d]">Where we deliver</p>
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <h2 className="mt-2 text-3xl font-black">Cities with food delivery</h2>
          {cities.length > 6 && <button type="button" aria-expanded={showAllCities} onClick={() => setShowAllCities((visible) => !visible)} className="font-bold text-[#ff4d2d]">{showAllCities ? 'Show Fewer Cities' : 'View All Cities'} <FaArrowRight className="ml-2 inline" /></button>}
        </div>
        {citiesError ? <p className="rounded-2xl bg-white p-6 text-gray-600" role="alert">{citiesError}</p>
          : <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">{visibleCities.map((city) => <button key={city} type="button" aria-pressed={normalizeCity(currentCity) === normalizeCity(city)} onClick={() => selectCity(city)} className={`rounded-2xl border bg-white px-5 py-4 text-left font-semibold transition hover:border-orange-300 ${normalizeCity(currentCity) === normalizeCity(city) ? 'border-orange-400 text-[#ff4d2d]' : 'border-gray-200 text-gray-700'}`}>Order food in {city}</button>)}</div>}
      </div>
    </section>

    <section className="bg-[#fff0e6] px-5 py-16 md:px-10"><div className="mx-auto grid max-w-7xl gap-5 md:grid-cols-2"><article id="partner" className="scroll-mt-6 rounded-3xl bg-white p-8 md:p-10"><FaStore className="text-3xl text-[#ff4d2d]"/><h2 className="mt-5 text-3xl font-black">Become a partner</h2><p className="mt-3 leading-7 text-gray-600">Bring your shop to hungry customers in your city. New shops appear after Vingo approves them.</p><button type="button" onClick={() => navigate('/signup?role=owner')} className="mt-6 rounded-full bg-[#ff4d2d] px-6 py-3 font-bold text-white">Apply as a shopkeeper</button></article><article id="courier" className="scroll-mt-6 rounded-3xl bg-[#25211e] p-8 text-white md:p-10"><FaBiking className="text-3xl text-orange-300"/><h2 className="mt-5 text-3xl font-black">Become a courier</h2><p className="mt-3 leading-7 text-white/70">Deliver great food and make every trip count. Assignments become available after profile approval.</p><button type="button" onClick={() => navigate('/signup?role=deliveryBoy')} className="mt-6 rounded-full bg-white px-6 py-3 font-bold text-[#25211e]">Apply as a delivery partner</button></article></div></section>
    <footer id="contact" className="scroll-mt-6 bg-white px-5 py-10 md:px-10"><div className="mx-auto flex max-w-7xl flex-col justify-between gap-5 sm:flex-row"><div><Link to="/" className="text-2xl font-black text-[#ff4d2d]">Vingo.</Link><p className="mt-2 text-sm text-gray-500">Discover local food, delivered in supported cities.</p><p className="mt-3 text-xs text-gray-400">Courier animation by <a className="underline" href="https://lottiefiles.com/free-animation/delivery-guy-on-bicycle-cycle-and-bike-Tj3Xwlb7Bs" target="_blank" rel="noreferrer">Rizwan Asghar via LottieFiles</a>.</p></div><nav className="flex flex-wrap gap-5 text-sm font-semibold text-gray-600"><a href="#shops">Restaurants</a><a href="#cities">Cities</a><a href="#">Back to top</a><Link to="/signin">Sign in</Link><Link to="/signup">Create account</Link><Link to="/cart">Your cart</Link></nav></div></footer>
  </main>;
}
