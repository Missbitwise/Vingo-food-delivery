export const buildRegistrationFormData = (payload, shopImage) => {
  const formData = new FormData();
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value !== 'string') throw new TypeError(`Registration field ${key} must be a string.`);
    formData.append(key, value);
  }
  if (shopImage) formData.append('shopImage', shopImage);
  return formData;
};
