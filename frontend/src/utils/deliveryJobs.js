export const upsertDeliveryJob = (jobs, incomingJob) => {
  if (!incomingJob?.assignmentId) return jobs;
  const assignmentId = String(incomingJob.assignmentId);
  const existingIndex = jobs.findIndex((job) => String(job.assignmentId) === assignmentId);
  if (existingIndex < 0) return [incomingJob, ...jobs];
  return jobs.map((job, index) => index === existingIndex ? { ...job, ...incomingJob } : job);
};

export const reconcileDeliveryJobs = (apiJobs, liveUpdates, requestRevision, activeAssignmentId) => {
  const latestJobs = new Map((apiJobs || [])
    .filter((job) => job?.assignmentId)
    .map((job) => [String(job.assignmentId), job]));

  for (const [assignmentId, update] of liveUpdates) {
    if (update.revision <= requestRevision) continue;
    if (update.removed) latestJobs.delete(assignmentId);
    else latestJobs.set(assignmentId, update.job);
  }

  if (activeAssignmentId) latestJobs.delete(String(activeAssignmentId));
  return [...latestJobs.values()];
};
