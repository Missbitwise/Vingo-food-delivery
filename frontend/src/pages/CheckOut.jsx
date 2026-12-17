import { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { FaMapMarkerAlt, FaMoneyBillWave, FaCreditCard, FaCrosshairs, FaSpinner } from 'react-icons/fa';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import axios from 'axios';
import { serverUrl } from '../config';
import { clearCart, setSelectedCity } from '../redux/user.Slice';
import FoodItemImage from '../components/FoodItemImage.jsx';
import { isCartItemFromDifferentCity } from '../utils/cartAvailability.js';
import { isVerifiedPaymentResponse, requestPaymentVerification } from '../utils/paymentVerification.js';
import SearchableCitySelect from '../components/SearchableCitySelect.jsx';

const canonicalCity = (value) => {
  const name = value?.trim().toLocaleLowerCase("en-IN");
  const aliases = { bengaluru: "bangalore", bombay: "mumbai", calcutta: "kolkata", madras: "chennai", "new delhi": "delhi", gurugram: "gurgaon", cochin: "kochi", trivandrum: "thiruvananthapuram", baroda: "vadodara", mangaluru: "mangalore", mysore: "mysuru", trichy: "tiruchirappalli", tiruchirapalli: "tiruchirappalli", vishakhapatnam: "visakhapatnam", vizag: "visakhapatnam", allahabad: "prayagraj", belgaum: "belagavi", "chhatrapati sambhajinagar": "aurangabad" };
  return aliases[name] || name;
};

const CheckOut = () => {
  const { cartItem, currentAddress, userData } = useSelector((state) => state.user);
  
  const navigate = useNavigate();
  const dispatch = useDispatch();
  
  const [deliveryAddress, setDeliveryAddress] = useState(() => { try { return JSON.parse(localStorage.getItem('vingo_checkout_draft') || '{}').deliveryAddress || ''; } catch { return ''; } });
  const [selectedCity, setSelectedCityLocal] = useState(() => { try { return JSON.parse(localStorage.getItem('vingo_checkout_draft') || '{}').selectedCity || localStorage.getItem('vingo_selected_city') || ''; } catch { return localStorage.getItem('vingo_selected_city') || ''; } });
  const [supportedCities, setSupportedCities] = useState([]);
  const [paymentMethod, setPaymentMethod] = useState(() => { try { return JSON.parse(localStorage.getItem('vingo_checkout_draft') || '{}').paymentMethod || 'COD'; } catch { return 'COD'; } });
  const [loading, setLoading] = useState(false);
  const [paymentPending, setPaymentPending] = useState(false);
  const [pendingVerification, setPendingVerification] = useState(null);
  const [locating, setLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const [deliveryCoordinates, setDeliveryCoordinates] = useState(() => { try { return JSON.parse(localStorage.getItem('vingo_checkout_draft') || '{}').deliveryCoordinates || null; } catch { return null; } });
  const [serverPricing, setServerPricing] = useState(null);
  const submittingRef = useRef(false);
  const onlineCheckoutAttemptRef = useRef(null);
  const codCheckoutAttemptRef = useRef(null);
  const razorpayCallbackWatchdogRef = useRef(null);
  const pendingVerificationRef = useRef(null);

  useEffect(() => () => window.clearTimeout(razorpayCallbackWatchdogRef.current), []);

  useEffect(() => {
    localStorage.setItem('vingo_checkout_draft', JSON.stringify({ deliveryAddress, selectedCity, paymentMethod, deliveryCoordinates }));
  }, [deliveryAddress, selectedCity, paymentMethod, deliveryCoordinates]);

  useEffect(() => {
    if (currentAddress) {
      // Synchronize the saved address from Redux without deriving or changing the selected city.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDeliveryAddress(currentAddress);
      setDeliveryCoordinates(null);
    }
  }, [currentAddress]);

  useEffect(() => {
    let active = true;
    axios.get(`${serverUrl}/api/v1/shops/cities`)
      .then(({ data }) => { if (active && Array.isArray(data)) setSupportedCities(data); })
      .catch((error) => console.error("Supported city list could not be loaded:", error));
    return () => { active = false; };
  }, []);

  const subtotal = cartItem.reduce((acc, item) => acc + item.price * item.quantity, 0);
  const hasForeignCartItems = cartItem.some((item) => isCartItemFromDifferentCity(item, selectedCity));
  
  const uniqueShops = [...new Set(cartItem.map((item) => {
    const shop = item.shop?._id || item.shop || item.shopId?._id || item.shopId;
    return shop ? String(shop) : "";
  }).filter(Boolean))];
  const totalShopsCount = uniqueShops.length > 0 ? uniqueShops.length : 1;
  
  const estimatedDeliveryFee = subtotal >= 500 ? 0 : totalShopsCount * 40;
  const displaySubtotal = serverPricing?.subtotal ?? subtotal;
  const deliveryFee = serverPricing?.deliveryFee ?? estimatedDeliveryFee;
  const displayShopCount = serverPricing?.shopCount ?? totalShopsCount;
  const total = serverPricing?.total ?? (displaySubtotal + deliveryFee);

  const handleSelectedCityChange = (event) => {
    const city = event.target.value;
    setSelectedCityLocal(city);
    setServerPricing(null);
    localStorage.setItem('vingo_selected_city', city);
    dispatch(setSelectedCity(city));
    if (city && deliveryCoordinates) setDeliveryCoordinates(null);
  };

  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      setLocationMessage("Location is unavailable in this browser. Enter your delivery address manually.");
      return;
    }
    setLocating(true);
    setLocationMessage("Requesting your current location…");
    setDeliveryCoordinates(null);
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      try {
        const { latitude, longitude } = coords;
        const response = await axios.get("https://api.geoapify.com/v1/geocode/reverse", {
          params: { lat: latitude, lon: longitude, format: "json", apiKey: import.meta.env.VITE_GEOAPIKEY },
        });
        const result = response.data?.results?.[0];
        if (!result?.formatted) {
          setLocationMessage("We couldn't determine a readable address for your location. Enter it manually.");
          return;
        }
        const resolvedCity = result.city || result.town || result.village || result.municipality || result.county || "";
        setDeliveryAddress(result.formatted);
        setDeliveryCoordinates({ lat: Number(latitude), lon: Number(longitude) });
        setLocationMessage(resolvedCity
          ? (canonicalCity(resolvedCity) === canonicalCity(selectedCity)
            ? "Current address added. Review or edit it before placing your order."
            : `Your current location is in ${resolvedCity}. Your selected delivery city remains ${selectedCity || "unselected"}; verify the address before placing the order.`)
          : "Address added, but its city could not be identified. Verify it matches your selected delivery city.");
      } catch (error) {
        console.error("Reverse geocoding error:", error);
        setLocationMessage("We couldn't look up your address. Enter it manually or try again.");
      } finally {
        setLocating(false);
      }
    }, (error) => {
      const messages = {
        1: "Location permission was denied. Allow location access in your browser, or enter the address manually.",
        2: "Your current location is unavailable. Check your device's location settings or enter the address manually.",
        3: "The location request timed out. Try again or enter the address manually.",
      };
      setLocationMessage(messages[error.code] || "We couldn't get your current location. Enter the address manually.");
      setLocating(false);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  };

  const validateDeliveryAddress = () => {
    if (deliveryAddress.trim().length < 5) {
      toast.error("Enter a complete delivery address, including the street or locality.");
      return false;
    }
    if (!selectedCity || !supportedCities.some((city) => canonicalCity(city) === canonicalCity(selectedCity))) {
      toast.error("Choose a currently supported delivery city.");
      return false;
    }
    return true;
  };

  const handlePlaceOrder = async () => {
    if (submittingRef.current) return;
    if (paymentPending) {
      toast("Payment confirmation is pending. Please check My Orders; do not pay again.");
      return;
    }
    if (!cartItem || cartItem.length === 0) {
      return toast.error("Your cart is empty.");
    }

    if (!selectedCity || !supportedCities.some((city) => canonicalCity(city) === canonicalCity(selectedCity))) return toast.error("Select a supported city before placing your order.");
    if (!validateDeliveryAddress()) return;
    if (cartItem.some((item) => isCartItemFromDifferentCity(item, selectedCity))) {
      return toast.error(`Your cart contains food from a different city. Empty it and add items from ${selectedCity}.`);
    }

    const baseOrderPayload = {
      items: cartItem.map((item) => ({
        product: item._id,
        shop: item.shop?._id || item.shop || item.shopId?._id || item.shopId,
        quantity: item.quantity,
      })),
      deliveryAddress: {
        text: deliveryAddress.trim(),
        city: selectedCity,
        ...(deliveryCoordinates ? deliveryCoordinates : {}),
      },
      selectedCity,
      totalAmount: total,
    };

    submittingRef.current = true;
    setLoading(true);
    try {
      const { data } = await axios.post(`${serverUrl}/api/orders/validate-city`, baseOrderPayload, { withCredentials: true });
      if (!data?.success || !data.pricing) throw new Error(data?.message || "Your cart could not be validated.");
      setServerPricing(data.pricing);
      const pricedPayload = { ...baseOrderPayload, totalAmount: data.pricing.total };
      if (paymentMethod === 'Online') {
        await handleOnlinePaymentFlow(pricedPayload);
      } else {
        await handleCodPaymentFlow(pricedPayload);
      }
    } catch (error) {
      console.error("Checkout validation failed:", error);
      toast.error(error.response?.data?.message || error.message || "Could not validate your order. Please try again.");
      setLoading(false);
      submittingRef.current = false;
    }
  };

  const confirmOnlinePayment = async (paymentAttemptId, paymentResponse) => {
    pendingVerificationRef.current = { paymentAttemptId, paymentResponse };
    setPendingVerification(pendingVerificationRef.current);
    setPaymentPending(false);
    setLoading(true);
    try {
      console.info("Razorpay success callback received; verifying payment.", { paymentAttemptId });
      const verifyRes = await requestPaymentVerification(axios, `${serverUrl}/api/payment/verify`, {
        paymentAttemptId,
        razorpay_order_id: paymentResponse.razorpay_order_id,
        razorpay_payment_id: paymentResponse.razorpay_payment_id,
        razorpay_signature: paymentResponse.razorpay_signature,
      }, { withCredentials: true });

      if (!isVerifiedPaymentResponse(verifyRes.data)) {
        throw new Error(verifyRes.data?.message || "Payment could not be verified yet.");
      }
      pendingVerificationRef.current = null;
      setPendingVerification(null);
      onlineCheckoutAttemptRef.current = null;
      setPaymentPending(false);
      toast.success("Online payment captured & order placed!");
      localStorage.removeItem('vingo_checkout_draft');
      dispatch(clearCart());
      navigate('/order-placed', { state: { orders: [verifyRes.data.order] } });
    } catch (err) {
      const definitiveFailure = err.response?.data?.code === "PAYMENT_FAILED";
      console.error("Online payment verification did not confirm settlement.", {
        paymentAttemptId,
        status: err.response?.status,
        code: err.response?.data?.code || err.code || "UNKNOWN",
      });
      if (definitiveFailure) {
        pendingVerificationRef.current = null;
        setPendingVerification(null);
        setPaymentPending(false);
        toast.error(err.response?.data?.message || "Razorpay reports that this payment failed.");
      } else {
        setPaymentPending(true);
        toast("Payment confirmation is pending. Do not pay again; retry verification or check My Orders.");
      }
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  };

  /*
   * Address entry is manual by default. Browser geolocation is optional and
   * only adds coordinates after reverse geocoding succeeds.
   */

  const handleCodPaymentFlow = async (payload) => {
    setLoading(true);
    try {
      const finalPayload = { ...payload, paymentMethod: 'COD' };
      const fingerprint = JSON.stringify(finalPayload);
      if (!codCheckoutAttemptRef.current || codCheckoutAttemptRef.current.fingerprint !== fingerprint) {
        const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        codCheckoutAttemptRef.current = { fingerprint, key: `checkout-${id}` };
      }
      console.log("🚀 Placing COD Order payload:", finalPayload);

      const response = await axios.post(`${serverUrl}/api/orders/place`, finalPayload, {
        withCredentials: true,
        headers: { "Idempotency-Key": codCheckoutAttemptRef.current.key },
      });

      if (response.data.success) {
        toast.success("Order placed successfully!");
        localStorage.removeItem('vingo_checkout_draft');
        dispatch(clearCart());
        navigate('/order-placed', { state: { orders: response.data.orders } });
      } else {
        toast.error(response.data?.message || "Your order could not be placed. Your cart is unchanged.");
      }
    } catch (error) {
      console.error("COD completion failed:", error);
      toast.error(error.response?.data?.message || "Something went wrong while placing your order. Your cart is unchanged.");
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  };

  const handleOnlinePaymentFlow = async (payload) => {
    setLoading(true);
    try {
      const fingerprint = JSON.stringify(payload);
      if (!onlineCheckoutAttemptRef.current || onlineCheckoutAttemptRef.current.fingerprint !== fingerprint) {
        const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        onlineCheckoutAttemptRef.current = { fingerprint, key: `checkout-${id}` };
      }
      const { data } = await axios.post(`${serverUrl}/api/payment/checkout`, payload, {
        withCredentials: true,
        headers: { "Idempotency-Key": onlineCheckoutAttemptRef.current.key },
      });

      if (!data || !data.razorpayOrder) {
        throw new Error("Failed to initialize Razorpay transaction token reference.");
      }
      if (!data.paymentAttemptId) {
        throw new Error("Payment setup did not return a payment attempt reference.");
      }

      const { razorpayOrder } = data;
      if (data.pricing) setServerPricing(data.pricing);
      const razorpayKeyId = data.keyId || import.meta.env.VITE_RAZORPAY_KEY_ID;
      if (!razorpayKeyId) throw new Error("Razorpay checkout is not configured.");

      const options = {
        key: razorpayKeyId,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        name: "Vingo",
        description: "Secure Order Checkout",
        order_id: razorpayOrder.id,
        handler: async function (paymentResponse) {
          window.clearTimeout(razorpayCallbackWatchdogRef.current);
          await confirmOnlinePayment(data.paymentAttemptId, paymentResponse);
        },
        prefill: {
          name: userData?.fullName || userData?.name || "",
          email: userData?.email || "",
          contact: userData?.phone || ""
        },
        theme: {
          color: "#ff4d2d"
        },
        modal: {
          ondismiss: function () {
            window.clearTimeout(razorpayCallbackWatchdogRef.current);
            setLoading(false);
            submittingRef.current = false;
          }
        }
      };

      const razorpayModal = new window.Razorpay(options);
      razorpayModal.open();
      razorpayCallbackWatchdogRef.current = window.setTimeout(() => {
        setPaymentPending(true);
        setLoading(false);
      }, 120_000);

    } catch (error) {
      console.error("Online launch route failed:", error);
      toast.error(error.response?.data?.message || "Failed initializing payment gateway infrastructure.");
      setLoading(false);
      submittingRef.current = false;
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-8">
      <div className="max-w-2xl mx-auto bg-white rounded-3xl shadow-sm border border-gray-100 p-6">
        <h1 className="text-2xl font-bold mb-6">Checkout</h1>
        <p className="-mt-3 mb-6 text-sm text-gray-500">
          Browsing restaurants in <strong className="text-gray-800">{selectedCity || "no selected city"}</strong>. Select a supported delivery city and enter the recipient's complete street address.
        </p>
        {hasForeignCartItems && (
          <div className="mb-6 flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
            <span>Your cart includes food from another city. Empty it before ordering in {selectedCity}.</span>
            <button type="button" onClick={() => dispatch(clearCart())} className="font-bold text-[#ff4d2d]">Empty cart</button>
          </div>
        )}

        <div className="mb-8">
          <div className="flex items-center gap-2 text-gray-800 font-bold mb-3">
            <FaMapMarkerAlt className="text-orange-500" />
            <span>Delivery Location</span>
          </div>
          
          <button
            type="button"
            onClick={handleUseCurrentLocation}
            disabled={locating}
            className="mb-3 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-wait disabled:bg-blue-300"
          >
            {locating ? <FaSpinner className="animate-spin" aria-hidden="true" /> : <FaCrosshairs aria-hidden="true" />}
            Use Current Location
          </button>
          {locationMessage && <p className="mb-3 text-sm text-gray-600" role="status" aria-live="polite">{locationMessage}</p>}

          <label htmlFor="delivery-address" className="mb-1 block text-sm font-semibold text-gray-700">Delivery address</label>
          <textarea
            id="delivery-address"
            value={deliveryAddress}
            onChange={(event) => {
              setDeliveryAddress(event.target.value);
              setDeliveryCoordinates(null);
              setLocationMessage("");
            }}
            placeholder="House/flat number, building or society, street/area, locality, state, PIN code, landmark (optional)"
            rows={4}
            required
            minLength={5}
            className="w-full resize-y rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700 focus:border-orange-500 focus:outline-none"
          />
          <label htmlFor="delivery-city" className="mb-1 mt-3 block text-sm font-semibold text-gray-700">Delivery city</label>
          <SearchableCitySelect cities={supportedCities} value={selectedCity} onChange={(city) => handleSelectedCityChange({ target: { value: city } })} />
        </div>

        <div className="mb-8">
          <h2 className="font-bold mb-4">Payment Method</h2>
          <div className="grid grid-cols-2 gap-4">
            <div 
              onClick={() => setPaymentMethod('COD')}
              className={`cursor-pointer p-4 rounded-2xl border-2 flex items-center gap-3 transition-all ${paymentMethod === 'COD' ? 'border-orange-500 bg-orange-50' : 'border-gray-100'}`}
            >
              <div className="bg-green-100 p-2 rounded-lg text-green-600"><FaMoneyBillWave /></div>
              <div>
                <p className="font-bold text-sm">Cash on Delivery</p>
                <p className="text-[10px] text-gray-500">Pay at your doorstep</p>
              </div>
            </div>
            <div 
              onClick={() => setPaymentMethod('Online')}
              className={`cursor-pointer p-4 rounded-2xl border-2 flex items-center gap-3 transition-all ${paymentMethod === 'Online' ? 'border-orange-500 bg-orange-50' : 'border-gray-100'}`}
            >
              <div className="bg-purple-100 p-2 rounded-lg text-purple-600"><FaCreditCard /></div>
              <div>
                <p className="font-bold text-sm">UPI / Cards</p>
                <p className="text-[10px] text-gray-500">Secure online payment</p>
              </div>
            </div>
          </div>
        </div>

        <div className="mb-8">
          <h2 className="font-bold mb-4">Order Summary</h2>
          <div className="space-y-3 border-t border-b border-dashed border-gray-200 py-4 text-sm">
            {cartItem.map(item => (
               <div key={item._id} className="flex items-center justify-between gap-3">
                 <div className="flex min-w-0 items-center gap-3">
                   <FoodItemImage
                     imageUrl={item.image}
                     shopImageUrl={item.shop?.image}
                     alt={item.name}
                     className="h-10 w-10 shrink-0 rounded-lg object-cover"
                   />
                   <span className="truncate text-gray-600">{item.name} × {item.quantity}</span>
                 </div>
                 <span className="font-medium">₹{item.price * item.quantity}</span>
               </div>
            ))}
            <div className="flex justify-between pt-2">
              <span className="text-gray-500">Subtotal</span>
              <span className="font-bold">₹{displaySubtotal}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">
                Delivery Fee {displayShopCount > 1 && deliveryFee > 0 && `(${displayShopCount} Shops)`}
              </span>
              {deliveryFee === 0 ? (
                <span className="text-green-600 font-black tracking-wide bg-green-50 px-2 py-0.5 rounded text-xs uppercase">FREE</span>
              ) : (
                <span className="font-bold text-gray-800">₹{deliveryFee}</span>
              )}
            </div>
          </div>
          <div className="flex justify-between mt-4">
            <span className="text-lg font-bold text-red-500">Total</span>
            <span className="text-xl font-black text-red-500">₹{total}</span>
          </div>
        </div>

        {paymentPending ? (
          <div className="w-full rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center text-sm text-amber-900" role="status" aria-live="polite">
            <p className="font-bold">Payment confirmation is still pending.</p>
            <p className="mt-1">Do not pay again. Razorpay verification or the payment webhook may still update your order.</p>
            {pendingVerification && (
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  const pending = pendingVerification;
                  if (pending) void confirmOnlinePayment(pending.paymentAttemptId, pending.paymentResponse);
                }}
                className="mt-3 rounded-xl bg-amber-100 px-4 py-2 font-bold hover:bg-amber-200 disabled:opacity-60"
              >
                {loading ? "Checking Payment..." : "Retry Verification"}
              </button>
            )}
            <button type="button" onClick={() => navigate('/my-orders')} className="mt-3 rounded-xl bg-amber-100 px-4 py-2 font-bold hover:bg-amber-200">
              Check My Orders
            </button>
          </div>
        ) : (
          <button
            onClick={handlePlaceOrder}
            disabled={loading || hasForeignCartItems}
            className="w-full bg-[#ff4d2d] text-white py-4 rounded-2xl font-bold shadow-lg active:scale-95 transition-all disabled:bg-gray-400"
          >
            {loading ? "Processing Order..." : paymentMethod === 'Online' ? "Pay and Place Order" : "Place Order"}
          </button>
        )}
      </div>
    </div>
  );
};

export default CheckOut;
