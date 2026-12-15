import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { serverUrl } from '../config';

export default function useFoodDiscovery(city) {
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  const path = city && city !== 'Unknown Location' ? '/api/item/city-items' : '/api/item/catalogue';
  const params = useMemo(() => city && city !== 'Unknown Location' ? { city } : {}, [city]);
  const requestKey = `${path}:${city || 'all'}:${retry}`;

  useEffect(() => {
    let active = true;
    axios.get(`${serverUrl}${path}`, { params })
      .then(({ data }) => {
        if (!active) return;
        if (!Array.isArray(data)) throw new Error('The food catalogue has an unexpected format.');
        const visibleItems = params.city
          ? data.filter((item) => item._id && item.isAvailable !== false)
          : data.filter((item) => item._id);
        setResult({ key: requestKey, items: visibleItems.map((item) => ({
          ...item,
          available: item.available ?? item.isAvailable !== false,
        })), error: '' });
      })
      .catch((requestError) => {
        if (!active) return;
        setResult({ key: requestKey, items: [], error: requestError.response?.data?.message || 'Food discovery could not be loaded. Please try again.' });
      });
    return () => { active = false; };
  }, [params, path, requestKey]);

  const tryAgain = useCallback(() => setRetry((value) => value + 1), []);
  const loading = result?.key !== requestKey;
  return { items: loading ? [] : result.items, loading, error: loading ? '' : result.error, tryAgain };
}
