import axios from 'axios';

/**
 * Normalizes the base API URL so it reliably ends with `/api`
 * and upgrades non-localhost URLs to HTTPS in production.
 */
const getBaseUrl = () => {
  let url = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
  url = url.trim().replace(/\/+$/, '');
  if (
    process.env.NODE_ENV === 'production' &&
    url.startsWith('http://') &&
    !url.includes('localhost') &&
    !url.includes('127.0.0.1')
  ) {
    url = url.replace(/^http:\/\//i, 'https://');
  }
  if (!url.endsWith('/api')) {
    url += '/api';
  }
  return url;
};

export const API_BASE_URL = getBaseUrl();

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 25000
});

api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      const requestUrl = error.config?.url || '';
      if (!requestUrl.includes('/auth/login')) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.dispatchEvent(new Event('staytrack:unauthorized'));
      }
    }
    return Promise.reject(error);
  }
);

/**
 * Fetches a private payment screenshot using Authorization headers and opens it
 * via a short-lived Object URL so private storage links never leak or bypass auth.
 */
export const viewProtectedScreenshot = async (paymentId, type) => {
  const response = await api.get(`/payment/${paymentId}/screenshot`, {
    params: type ? { type } : {},
    responseType: 'blob'
  });
  const blobUrl = URL.createObjectURL(response.data);
  const win = window.open(blobUrl, '_blank', 'noopener,noreferrer');
  if (!win) {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = `payment-proof-${type || 'receipt'}.jpg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
};

export default api;
