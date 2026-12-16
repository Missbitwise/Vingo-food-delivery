export const applyBulkApprovalState = ({ applications, overview, result, statusFilter }) => {
  const approvedIds = new Set([...(result.approvedOwnerIds || []), ...(result.approvedDeliveryPartnerIds || [])].map(String));
  const updatedApplications = applications.map((application) => approvedIds.has(String(application._id))
    ? { ...application, verificationStatus: 'approved', verificationReason: '', ...(application.shop ? { shop: { ...application.shop, verificationStatus: 'approved', verificationReason: '' } } : {}) }
    : application);
  return {
    applications: statusFilter === 'pending' ? updatedApplications.filter((application) => !approvedIds.has(String(application._id))) : updatedApplications,
    overview: overview ? {
      ...overview,
      pendingOwners: Math.max(0, overview.pendingOwners - result.approvedOwners),
      pendingDeliveryPartners: Math.max(0, overview.pendingDeliveryPartners - result.approvedDeliveryPartners),
      approvedApplications: overview.approvedApplications + result.approvedOwners + result.approvedDeliveryPartners,
    } : overview,
  };
};
