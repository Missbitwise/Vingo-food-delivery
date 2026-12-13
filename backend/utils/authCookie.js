const maxAge = 7 * 24 * 60 * 60 * 1000;

export const getAuthCookieOptions = (isProduction = process.env.NODE_ENV === "production") => ({
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  path: "/",
  maxAge,
});

export const getClearAuthCookieOptions = (isProduction = process.env.NODE_ENV === "production") => {
  const { httpOnly, secure, sameSite, path } = getAuthCookieOptions(isProduction);
  return { httpOnly, secure, sameSite, path };
};

export const authCookieOptions = getAuthCookieOptions();
export const clearAuthCookieOptions = getClearAuthCookieOptions();
