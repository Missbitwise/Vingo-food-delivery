export const applyApplicationDecisionState = ({ applications, overview, application, status, reason = '', statusFilter }) => {
  const id = String(application._id);
  const wasPending = !application.verificationStatus || application.verificationStatus === 'pending';
  const updated = applications.map((row) => String(row._id) === id
    ? { ...row, verificationStatus: status, verificationReason: status === 'rejected' ? reason : '', ...(row.shop ? { shop: { ...row.shop, verificationStatus: status, verificationReason: status === 'rejected' ? reason : '' } } : {}) }
    : row);
  return {
    applications: statusFilter === 'pending' ? updated.filter((row) => String(row._id) !== id) : updated,
    overview: overview ? {
      ...overview,
      ...(wasPending ? application.role === 'owner'
        ? { pendingOwners: Math.max(0, overview.pendingOwners - 1) }
        : { pendingDeliveryPartners: Math.max(0, overview.pendingDeliveryPartners - 1) } : {}),
      ...(status === 'approved' ? { approvedApplications: overview.approvedApplications + 1 } : { rejectedApplications: overview.rejectedApplications + 1 }),
    } : overview,
  };
};
