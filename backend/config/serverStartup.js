/** Start accepting HTTP traffic only after MongoDB and all model indexes are ready. */
export const listenAfterDatabaseReady = async ({ server, port, connectDB, onReady = () => {}, onFailure = () => {} }) => {
  const ready = await connectDB();
  if (!ready) {
    onFailure();
    return false;
  }
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.listen(port, () => {
      server.off("error", onError);
      resolve();
    });
  });
  onReady();
  return true;
};
