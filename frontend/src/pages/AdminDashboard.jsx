import { useCallback, useEffect, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useDispatch } from 'react-redux';
import { setUserData } from '../redux/user.Slice';
import { serverUrl } from '../config';
import { applyBulkApprovalState } from '../utils/bulkApprovalState';
import { applyApplicationDecisionState } from '../utils/applicationDecisionState';
import AppDialog from '../components/AppDialog.jsx';

const cardClass = 'rounded-2xl border border-orange-100 bg-white p-5 shadow-sm';

export default function AdminDashboard() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [overview, setOverview] = useState(null);
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkPreview, setBulkPreview] = useState(null);
  const [rejectingApplication, setRejectingApplication] = useState(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [rejectionError, setRejectionError] = useState('');
  const [search, setSearch] = useState('');
  const tab = searchParams.get('tab') === 'delivery' ? 'deliveryBoy' : 'owner';
  const statusFilter = searchParams.get('status') || 'pending';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [stats, rows] = await Promise.all([
        axios.get(`${serverUrl}/api/admin/overview`, { withCredentials: true }),
        axios.get(`${serverUrl}/api/admin/applications`, { params: { role: tab, status: statusFilter }, withCredentials: true }),
      ]);
      setOverview(stats.data);
      setApplications(rows.data.applications || []);
    } catch (error) { toast.error(error.response?.data?.message || 'Could not load admin applications.'); }
    finally { setLoading(false); }
  }, [tab, statusFilter]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; };
  }, [load]);

  const decide = async (application, status, reason = '') => {
    const cleanReason = reason.trim();
    if (status === 'rejected' && !cleanReason) {
      setRejectionError('Enter a reason before rejecting this application.');
      return;
    }
    setBusyId(String(application._id));
    try {
      await axios.patch(`${serverUrl}/api/admin/applications/${application._id}`, { status, ...(status === 'rejected' ? { reason: cleanReason } : {}) }, { withCredentials: true });
      if (status === 'rejected') {
        setApplications((current) => applyApplicationDecisionState({ applications: current, overview: null, application, status, reason: cleanReason, statusFilter }).applications);
        setOverview((current) => applyApplicationDecisionState({ applications: [], overview: current, application, status, reason: cleanReason, statusFilter }).overview);
        setRejectingApplication(null);
        setRejectionReason('');
        setRejectionError('');
        toast.success('Application rejected successfully.');
      } else {
        toast.success('Application approved successfully.');
        await load();
      }
    } catch (error) { toast.error(error.response?.data?.message || 'Could not update this application. Please try again.'); }
    finally { setBusyId(''); }
  };

  const openRejectionDialog = (application) => {
    setRejectingApplication(application);
    setRejectionReason('');
    setRejectionError('');
  };

  const closeRejectionDialog = () => {
    if (busyId) return;
    setRejectingApplication(null);
    setRejectionReason('');
    setRejectionError('');
    toast('Rejection cancelled. No changes were made.');
  };

  const bulkApprove = async () => {
    setBulkBusy(true);
    try {
      const previewResponse = await axios.get(`${serverUrl}/api/admin/applications/bulk-approve-preview`, { withCredentials: true });
      const preview = previewResponse.data;
      if (!preview.shops && !preview.deliveryPartners) {
        toast('There are no pending shops or delivery partners to approve.');
        return;
      }
      setBulkPreview(preview);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Bulk approval failed. Please refresh and try again.');
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmBulkApprove = async () => {
    if (!bulkPreview || bulkBusy) return;
    setBulkBusy(true);
    try {
      const { data } = await axios.post(`${serverUrl}/api/admin/applications/bulk-approve`, { shopIds: bulkPreview.shopIds, deliveryPartnerIds: bulkPreview.deliveryPartnerIds }, { withCredentials: true });
      setApplications((current) => applyBulkApprovalState({ applications: current, overview: null, result: data, statusFilter }).applications);
      setOverview((current) => applyBulkApprovalState({ applications: [], overview: current, result: data, statusFilter }).overview);
      setBulkPreview(null);
      toast.success(`Approved ${data.approvedShops} shops and ${data.approvedDeliveryPartners} delivery partners.`);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Bulk approval failed. Please refresh and try again.');
    } finally {
      setBulkBusy(false);
    }
  };

  const logout = async () => {
    try { await axios.post(`${serverUrl}/api/user/logout`, {}, { withCredentials: true }); }
    finally { dispatch(setUserData(null)); navigate('/', { replace: true }); }
  };

  const stats = overview ? [
    ['Customers', overview.customers], ['Owners', overview.owners], ['Delivery partners', overview.deliveryPartners],
    ['Pending owners', overview.pendingOwners], ['Pending delivery partners', overview.pendingDeliveryPartners],
    ['Approved applications', overview.approvedApplications], ['Rejected applications', overview.rejectedApplications],
  ] : [];

  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visibleApplications = normalizedSearch ? applications.filter((application) => {
    const shop = application.shop || {};
    const delivery = application.deliveryProfile || {};
    const searchable = [application.fullName, application.email, application.mobile, shop.name, shop.address, shop.city, shop.state, delivery.address, delivery.vehicleType, delivery.vehicleRegistration, delivery.identityDocument].filter(Boolean).join(' ').toLocaleLowerCase();
    return searchable.includes(normalizedSearch);
  }) : applications;

  return <main className='min-h-screen bg-[#fff9f6] px-4 py-8 text-[#24211f] md:px-8'>
    <header className='mx-auto mb-8 flex max-w-7xl items-center justify-between rounded-2xl bg-white p-5 shadow-sm'>
      <div><p className='text-sm font-bold uppercase tracking-widest text-[#ff4d2d]'>Vingo Administration</p><h1 className='mt-1 text-2xl font-black'>Application review</h1></div>
      <button type='button' onClick={logout} className='rounded-lg border px-4 py-2 text-sm font-semibold hover:bg-gray-50'>Sign out</button>
    </header>
    <div className='mx-auto max-w-7xl'>
      <section className='mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>{stats.map(([label, value]) => <div key={label} className={cardClass}><p className='text-sm text-gray-500'>{label}</p><p className='mt-2 text-3xl font-black'>{value}</p></div>)}</section>
      <section className='overflow-hidden rounded-2xl border border-orange-100 bg-white shadow-sm'>
        <div className='flex flex-wrap items-center justify-between gap-4 border-b p-5'>
          <h2 className='text-xl font-bold'>Applications</h2>
          <button type='button' onClick={() => void bulkApprove()} disabled={bulkBusy || loading} className='rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:cursor-wait disabled:opacity-50'>{bulkBusy ? 'Preparing approval…' : 'Bulk approve all pending'}</button>
          <label className='sr-only' htmlFor='application-search'>Search owners, shops, or delivery partners</label>
          <input id='application-search' type='search' value={search} onChange={(event) => setSearch(event.target.value)} placeholder={tab === 'owner' ? 'Search owner, shop, email, city…' : 'Search delivery partner, email, vehicle…'} className='min-w-56 flex-1 rounded-lg border px-3 py-2 text-sm outline-none focus:border-[#ff4d2d] focus:ring-2 focus:ring-orange-100' />
          <div className='flex flex-wrap gap-2'>{[['owner', 'Shopkeepers'], ['delivery', 'Delivery partners']].map(([value, label]) => <button key={value} type='button' onClick={() => setSearchParams({ tab: value, status: statusFilter })} className={`rounded-lg px-4 py-2 text-sm font-bold ${searchParams.get('tab') === value || (!searchParams.get('tab') && value === 'owner') ? 'bg-[#ff4d2d] text-white' : 'bg-gray-100 text-gray-700'}`}>{label}</button>)}<select aria-label='Filter applications by status' value={statusFilter} onChange={(event) => setSearchParams({ tab: tab === 'owner' ? 'owners' : 'delivery', status: event.target.value })} className='rounded-lg border px-3 py-2 text-sm'><option value='pending'>Pending</option><option value='approved'>Approved</option><option value='rejected'>Rejected</option><option value='all'>All statuses</option></select></div>
        </div>
        {loading ? <p className='p-8 text-gray-500'>Loading applications…</p> : visibleApplications.length === 0 ? <p className='p-8 text-gray-500'>{normalizedSearch ? 'No applications match your search.' : 'There are no applications in this category.'}</p> : <div className='divide-y'>{visibleApplications.map((application) => <article key={application._id} className='grid gap-5 p-5 lg:grid-cols-[1fr_auto]'>
          <div>
            <div className='flex flex-wrap items-center gap-2'><h3 className='text-lg font-bold'>{application.fullName}</h3><span className='rounded-full bg-amber-100 px-3 py-1 text-xs font-bold capitalize text-amber-900'>{application.verificationStatus || 'pending'}</span></div>
            <p className='mt-2 text-sm text-gray-600'>{application.email} · {application.mobile}</p>
            <p className='mt-1 text-xs text-gray-500'>Submitted {new Date(application.createdAt).toLocaleString()}</p>
            {tab === 'owner' ? <div className='mt-4 flex flex-wrap items-start gap-4'>{application.shop?.image && <img src={application.shop.image} alt='' className='h-24 w-32 rounded-lg object-cover'/>}<div><p className='font-semibold'>{application.shop?.name || 'Shop details unavailable'}</p><p className='text-sm text-gray-600'>{application.shop?.address}</p><p className='text-sm text-gray-600'>{application.shop?.city}, {application.shop?.state}</p></div></div> : <div className='mt-3 space-y-1 text-sm text-gray-700'><p>Address: {application.deliveryProfile?.address}</p><p>Vehicle: {application.deliveryProfile?.vehicleType} · {application.deliveryProfile?.vehicleRegistration}</p><p>Identity document: {application.deliveryProfile?.identityDocument || 'Not supplied'}</p></div>}
            {application.verificationReason && <p className='mt-2 text-sm text-red-700'>Previous rejection: {application.verificationReason}</p>}
          </div>
          <div className='flex items-start gap-2 lg:justify-end'>{(application.verificationStatus || 'pending') === 'pending' && <><button type='button' disabled={Boolean(busyId)} onClick={() => void decide(application, 'approved')} className='rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50'>Approve</button><button type='button' disabled={Boolean(busyId)} onClick={() => openRejectionDialog(application)} className='rounded-lg border border-red-200 px-4 py-2 text-sm font-bold text-red-700 disabled:opacity-50'>Reject</button></>}</div>
        </article>)}</div>}
      </section>
    </div>
    {bulkPreview && <AppDialog title="Approve all pending applications?" description={`This will approve ${bulkPreview.shops} shops (${bulkPreview.shopStatuses.pending} pending, ${bulkPreview.shopStatuses.legacyUnmarked} legacy) and ${bulkPreview.deliveryPartners} delivery partners (${bulkPreview.deliveryPartnerStatuses.pending} pending, ${bulkPreview.deliveryPartnerStatuses.legacyUnmarked} legacy).`} cancelLabel="Cancel" confirmLabel="Confirm approval" loading={bulkBusy} onCancel={() => setBulkPreview(null)} onConfirm={() => void confirmBulkApprove()} />}
    {rejectingApplication && <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4' onMouseDown={(event) => { if (event.target === event.currentTarget) closeRejectionDialog(); }}>
      <section role='dialog' aria-modal='true' aria-labelledby='rejection-dialog-title' className='w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl'>
        <h2 id='rejection-dialog-title' className='text-xl font-bold'>Reject application</h2>
        <p className='mt-2 text-sm text-gray-600'>Enter a clear reason for {rejectingApplication.fullName}'s application. The applicant will be able to see this reason.</p>
        <label htmlFor='rejection-reason' className='mt-5 block text-sm font-semibold'>Rejection reason</label>
        <textarea id='rejection-reason' autoFocus maxLength={1000} rows={4} value={rejectionReason} onChange={(event) => { setRejectionReason(event.target.value); if (rejectionError) setRejectionError(''); }} className='mt-2 w-full rounded-lg border p-3 text-sm outline-none focus:border-[#ff4d2d] focus:ring-2 focus:ring-orange-100' placeholder='Explain what needs to be corrected…' />
        <div className='mt-1 flex justify-between text-xs text-gray-500'><span role='alert' className='text-red-700'>{rejectionError}</span><span>{rejectionReason.length}/1000</span></div>
        <div className='mt-5 flex justify-end gap-3'>
          <button type='button' disabled={Boolean(busyId)} onClick={closeRejectionDialog} className='rounded-lg border px-4 py-2 text-sm font-semibold disabled:opacity-50'>Cancel</button>
          <button type='button' disabled={Boolean(busyId)} onClick={() => void decide(rejectingApplication, 'rejected', rejectionReason)} className='rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:cursor-wait disabled:opacity-50'>{busyId === String(rejectingApplication._id) ? 'Rejecting…' : 'Confirm rejection'}</button>
        </div>
      </section>
    </div>}
  </main>;
}
