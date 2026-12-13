export const PAYMENT_VERIFY_TIMEOUT_MS = 20_000;

export const requestPaymentVerification = (httpClient, url, payload, config = {}) => httpClient.post(
  url,
  payload,
  { ...config, timeout: PAYMENT_VERIFY_TIMEOUT_MS },
);

export const isVerifiedPaymentResponse = (response) => Boolean(
  response?.success
  && response.paymentStatus === "Paid"
  && response.order
  && response.order.paymentStatus === "Paid",
);
