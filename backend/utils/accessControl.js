export const ownerShopFilter = (ownerId) => ({ owner: ownerId });
export const customerOrderFilter = (customerId) => ({ user: customerId });
export const ownedItemFilter = (itemId, shopId) => ({ _id: itemId, shop: shopId });
export const ownedSubOrderFilter = (masterOrderId, subOrderId, ownerId, status) => ({
  _id: masterOrderId,
  shopOrders: { $elemMatch: { _id: subOrderId, owner: ownerId, ...(status ? { status } : {}) } },
});
export const customerReviewOrderFilter = (userId, subOrderId, itemId) => ({
  user: userId,
  shopOrders: { $elemMatch: {
    _id: subOrderId,
    status: { $in: ["Completed", "Delivered"] },
    shopOrderItems: { $elemMatch: { item: itemId } },
  } },
});
export const broadcastAssignmentClaimFilter = (assignmentId, riderId) => ({
  _id: assignmentId, status: "broadcasted", broadcastStatus: "sent", assignedTo: null, broadcasted: riderId,
  $or: [{ acceptanceExpiresAt: { $gt: new Date() } }, { acceptanceExpiresAt: { $exists: false } }],
});
export const availableAssignmentsFilter = (riderId) => ({
  status: "broadcasted", broadcastStatus: "sent", assignedTo: null, broadcasted: riderId,
  $or: [{ acceptanceExpiresAt: { $gt: new Date() } }, { acceptanceExpiresAt: { $exists: false } }],
});
export const canAdvanceShopOrder = (currentStatus, nextStatus) =>
  currentStatus === "Pending" && nextStatus === "Accepted"
  || currentStatus === "Pending" && nextStatus === "Preparing"
  || currentStatus === "Accepted" && nextStatus === "Preparing"
  || currentStatus === "Preparing" && nextStatus === "Ready for pickup"
  || currentStatus === "Preparing" && nextStatus === "Out for Delivery"
  || currentStatus === "Ready for pickup" && nextStatus === "Out for Delivery";
