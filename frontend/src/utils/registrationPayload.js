const PUBLIC_ROLES = new Set(['user', 'owner', 'deliveryBoy']);

export const buildRegistrationPayload = (role, fields) => {
  if (!PUBLIC_ROLES.has(role)) throw new Error('Choose a supported registration type.');
  const payload = { fullName: fields.fullName, email: fields.email, mobile: fields.mobile, password: fields.password, role };
  if (role === 'owner') Object.assign(payload, {
    shopName: fields.shopName, shopAddress: fields.shopAddress, shopCity: fields.shopCity, shopState: fields.shopState,
  });
  if (role === 'deliveryBoy') Object.assign(payload, {
    address: fields.deliveryAddress, vehicleType: fields.vehicleType,
    vehicleRegistration: fields.vehicleRegistration, ...(fields.identityDocument ? { identityDocument: fields.identityDocument } : {}),
  });
  return payload;
};
