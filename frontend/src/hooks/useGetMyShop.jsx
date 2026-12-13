import { useEffect } from 'react';
import axios from 'axios';
import { useDispatch } from 'react-redux';
import { setMyShopData, setMyShopError, setLoading } from '../redux/ownerSlice';
import { serverUrl } from '../config';

const useGetMyShop = (enabled = true) => {
    const dispatch = useDispatch();

    useEffect(() => {
        if (!enabled) return;
        const fetchMyShop = async () => {
            dispatch(setLoading(true));
            try {
                const response = await axios.get(`${serverUrl}/api/v1/shops/get-my`, {
                    withCredentials: true
                });
                // A null shop is a valid new-owner state; it must end loading.
                dispatch(setMyShopData(response.data ?? null));
            } catch (error) {
                console.error("Error fetching shop data:", error);
                dispatch(setMyShopError(error.response?.data?.message || error.message || 'Unable to load shop profile.'));
            }
        };

        fetchMyShop();
    }, [dispatch, enabled]);
};

export default useGetMyShop;
