export const buildAssignmentAcceptPayload = (job) => {
  if (!job?.assignmentId) return null;

  return {
    assignmentId: job.assignmentId,
    ...(job.subOrderId ? { shopOrderId: job.subOrderId } : {}),
  };
};
