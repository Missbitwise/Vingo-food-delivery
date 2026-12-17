import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { FcGoogle } from "react-icons/fc";
import axios from 'axios';
import toast from 'react-hot-toast';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth } from '../../firebase';
import { useDispatch } from 'react-redux';
import { setUserData } from '../redux/user.Slice';
import { serverUrl } from '../config';
import { buildRegistrationPayload } from '../utils/registrationPayload';
import { buildRegistrationFormData } from '../utils/registrationFormData';
import { getRoleHome, getSafeReturnLocation } from '../utils/authNavigation';
import SearchableCitySelect from '../components/SearchableCitySelect.jsx';

function SignUp() {
  const primaryColor = "#ff4d2d";
  const bgColor = "#fff9f6";

  const [searchParams] = useSearchParams();
  const location = useLocation();
  const returnTo = getSafeReturnLocation(location.state?.from);
  const requestedRole = searchParams.get('role');
  const [role, setRole] = useState(['owner', 'deliveryBoy'].includes(requestedRole) ? requestedRole : 'user');
  const navigate = useNavigate();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [shopName, setShopName] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [shopState, setShopState] = useState('');
  const [shopCity, setShopCity] = useState('');
  const [shopImage, setShopImage] = useState(null);
  const [supportedCities, setSupportedCities] = useState([]);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [vehicleType, setVehicleType] = useState('');
  const [vehicleRegistration, setVehicleRegistration] = useState('');
  const [identityDocument, setIdentityDocument] = useState('');
  const [loading, setLoading] = useState(false);
  const dispatch = useDispatch();

  useEffect(() => {
    if (role !== 'owner') return;
    axios.get(`${serverUrl}/api/v1/shops/cities`).then(({ data }) => setSupportedCities(Array.isArray(data) ? data : [])).catch(() => setSupportedCities([]));
  }, [role]);

  const handleSignUp = async () => {
    if (!fullName || !email || !mobile || !password) {
      return toast.error("Please fill all fields");
    }
    if (role === 'owner' && (!shopName || !shopAddress || !shopCity || !shopState || !shopImage)) return toast.error('Complete the shop details and choose a shop image.');
    if (role === 'deliveryBoy' && (!deliveryAddress || !vehicleType || !vehicleRegistration)) return toast.error('Complete your address and vehicle details.');
    setLoading(true);
    const loadingToast = toast.loading("Creating account...");
    try {
      const payload = buildRegistrationPayload(role, { fullName, email, mobile, password, shopName, shopAddress, shopCity, shopState, deliveryAddress, vehicleType, vehicleRegistration, identityDocument });
      let requestBody = payload;
      if (role === 'owner' || role === 'deliveryBoy') {
        requestBody = buildRegistrationFormData(payload, role === 'owner' ? shopImage : undefined);
      }
      const result = await axios.post(`${serverUrl}/api/auth/signup`, requestBody, { withCredentials: true });
      const userProfile = result.data.user || result.data.data || result.data;
      dispatch(setUserData(userProfile));
      toast.success(result.data.message || "Account created!", { id: loadingToast, duration: 8000 });
      navigate(role === 'user' ? (returnTo || getRoleHome(userProfile)) : getRoleHome(userProfile), { replace: true });
    } catch (error) {
      toast.error(error.response?.data?.message || "Registration failed", { id: loadingToast });
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAuth = async () => {
    if (!mobile) return toast.error("Please enter mobile number first.");
    setLoading(true);
    const loadingToast = toast.loading("Authenticating...");
    try {
      const provider = new GoogleAuthProvider();
      const result = await signInWithPopup(auth, provider);
      const googleCredential = GoogleAuthProvider.credentialFromResult(result);
      const idToken = googleCredential?.idToken;
      if (!idToken) throw new Error("Google did not return an ID token.");
      
      const response = await axios.post(`${serverUrl}/api/auth/google-auth`, {
        idToken
      }, { withCredentials: true });
      const userProfile = response.data.user || response.data.data || response.data;
      dispatch(setUserData(userProfile));
      navigate(getSafeReturnLocation(returnTo) || getRoleHome(userProfile), { replace: true });
      toast.success("Welcome!", { id: loadingToast });
      navigate(returnTo, { replace: true });
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || "Google Auth failed", { id: loadingToast });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className='min-h-screen w-full flex items-center justify-center p-4' style={{ backgroundColor: bgColor }}>
      <div className='bg-white rounded-xl shadow-lg w-full max-w-md p-8 border border-gray-200'>
        <h1 className='text-3xl font-bold mb-2' style={{ color: primaryColor }}>Vingo</h1>
        <p className='text-gray-600 mb-6'>Create your Vingo account to get started.</p>

        <fieldset className='mb-6'>
          <legend className='mb-2 text-sm font-bold uppercase tracking-wide text-gray-500'>I want to join as</legend>
          <div className='flex gap-2'>{[['user', 'Customer'], ['owner', 'Shopkeeper'], ['deliveryBoy', 'Delivery Partner']].map(([value, label]) => <button key={value} type='button' onClick={() => setRole(value)} aria-pressed={role === value} className={`flex-1 rounded-lg border-2 px-2 py-2 text-xs font-bold sm:text-sm ${role === value ? 'border-[#ff4d2d] bg-[#ff4d2d] text-white' : 'border-gray-200 text-gray-700'}`}>{label}</button>)}</div>
        </fieldset>

        {/* Input Fields */}
        <div className='space-y-4 mb-6'>
          <div>
            <label className='block text-gray-700 font-medium mb-1'>Full Name</label>
            <input type="text" className='w-full border rounded-lg px-3 py-2 focus:outline-none' value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder='Enter Name' />
          </div>
          <div>
            <label className='block text-gray-700 font-medium mb-1'>Email</label>
            <input type="email" className='w-full border rounded-lg px-3 py-2 focus:outline-none' value={email} onChange={(e) => setEmail(e.target.value)} placeholder='Enter Email' />
          </div>
          <div>
            <label className='block text-gray-700 font-medium mb-1'>Mobile</label>
            <input type="text" className='w-full border rounded-lg px-3 py-2 focus:outline-none' value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder='Enter Mobile' />
          </div>
          <div>
            <label className='block text-gray-700 font-medium mb-1'>Password</label>
            <input type="password" className='w-full border rounded-lg px-3 py-2 focus:outline-none' value={password} onChange={(e) => setPassword(e.target.value)} placeholder='Enter Password' />
          </div>
          {role === 'owner' && <>
            <div><label className='mb-1 block font-medium text-gray-700'>Shop / Restaurant Name</label><input className='w-full rounded-lg border px-3 py-2' value={shopName} onChange={(e) => setShopName(e.target.value)} maxLength={160} /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>Shop Address</label><input className='w-full rounded-lg border px-3 py-2' value={shopAddress} onChange={(e) => setShopAddress(e.target.value)} maxLength={500} /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>Supported City</label><SearchableCitySelect cities={supportedCities} value={shopCity} onChange={setShopCity} label='Search supported shop cities' /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>State</label><input className='w-full rounded-lg border px-3 py-2' value={shopState} onChange={(e) => setShopState(e.target.value)} maxLength={120} /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>Shop Image</label><input type='file' accept='image/jpeg,image/png,image/webp,image/avif,image/gif' className='w-full rounded-lg border px-3 py-2' onChange={(e) => setShopImage(e.target.files?.[0] || null)} /></div>
            <p className='rounded-lg bg-amber-50 p-3 text-sm text-amber-800'>Your account can be used right away. Your shop stays hidden from customers until Vingo approves it.</p>
          </>}
          {role === 'deliveryBoy' && <>
            <div><label className='mb-1 block font-medium text-gray-700'>Home Address</label><textarea className='w-full rounded-lg border px-3 py-2' value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} maxLength={500} /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>Vehicle Type</label><input className='w-full rounded-lg border px-3 py-2' value={vehicleType} onChange={(e) => setVehicleType(e.target.value)} maxLength={80} placeholder='e.g. Motorcycle, bicycle' /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>Vehicle Registration</label><input className='w-full rounded-lg border px-3 py-2' value={vehicleRegistration} onChange={(e) => setVehicleRegistration(e.target.value)} maxLength={40} /></div>
            <div><label className='mb-1 block font-medium text-gray-700'>Identity Document Number (optional)</label><input className='w-full rounded-lg border px-3 py-2' value={identityDocument} onChange={(e) => setIdentityDocument(e.target.value)} maxLength={80} /></div>
            <p className='rounded-lg bg-amber-50 p-3 text-sm text-amber-800'>You can log in after signup. Delivery assignments become available after Vingo approves your profile.</p>
          </>}
        </div>
        <button
          disabled={loading}
          className={`w-full text-white font-bold py-3 rounded-lg mb-4 transition-all ${loading ? 'opacity-70' : 'hover:brightness-110'}`}
          style={{ backgroundColor: primaryColor }}
          onClick={handleSignUp}
        >
          {loading ? "Creating Account..." : "Sign Up"}
        </button>

        {role === 'user' && <button
          disabled={loading}
          onClick={handleGoogleAuth}
          className="flex items-center justify-center gap-3 w-full bg-white border border-gray-300 rounded-lg py-2.5 hover:bg-gray-50 mb-6"
        >
          <FcGoogle size={20} />
          <span className='font-medium'>Sign Up with Google</span>
        </button>}

        <p className='text-center text-gray-600'>
          Already have an account? <span className="text-[#ff4d2d] font-bold cursor-pointer hover:underline" onClick={() => navigate('/signin', { state: returnTo ? { from: returnTo } : {} })}>Sign In</span>
        </p>
      </div>
    </div>
  );
}

export default SignUp;
