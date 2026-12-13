const configuredServerUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '');

export const serverUrl = configuredServerUrl || (import.meta.env.DEV
  ? ''
  : 'https://vingo-food-delivery-backend-tbhw.onrender.com');
