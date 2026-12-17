const protectedReturnPaths = ['/checkout', '/order-placed', '/my-orders', '/dashboard/orders', '/delivery/dashboard', '/delivery-history', '/create-edit-shop', '/add-item', '/edit-item/', '/order-tracking/'];

export function getSafeReturnLocation(candidate) {
  if (!candidate || typeof candidate !== 'object' || typeof candidate.pathname !== 'string') return null;
  const { pathname, search = '', hash = '' } = candidate;
  if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.includes('\\') || pathname === '/signin' || pathname === '/signup') return null;
  if (!protectedReturnPaths.some((path) => pathname === path || pathname.startsWith(path))) return null;
  return { pathname, search: typeof search === 'string' ? search : '', hash: typeof hash === 'string' ? hash : '' };
}

export function getRoleHome(user) {
  const role = String(user?.role || user?.user?.role || '').toLowerCase();
  if (role === 'admin') return '/admin';
  if (role === 'owner') return '/home';
  if (role === 'delivery' || role === 'deliveryboy') return '/delivery/dashboard';
  return '/home';
}
