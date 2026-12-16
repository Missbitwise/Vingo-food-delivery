import { sendApplicationEmail } from "../utils/mail.js";

const adminEmail = () => String(process.env.ADMIN_EMAIL || "urmilarajapurkar953@gmail.com").trim().toLowerCase();
const appUrl = () => String(process.env.FRONTEND_URL || process.env.CLIENT_ORIGINS?.split(",")[0] || "").trim().replace(/\/$/, "");

export const notifyAdminOfApplication = ({ role, user, shop }, sendMail = sendApplicationEmail) => {
  const kind = role === "owner" ? "owner" : "delivery partner";
  const url = `${appUrl()}/admin?tab=${role === "owner" ? "owners" : "delivery"}`;
  const details = [
    `Applicant: ${user.fullName}`,
    `Email: ${user.email}`,
    `Phone: ${user.mobile}`,
    ...(role === "owner" ? [`Shop: ${shop.name}`, `Address: ${shop.address}`, `City: ${shop.city}`] : [`Address: ${user.deliveryProfile?.address}`, `Vehicle: ${user.deliveryProfile?.vehicleType} (${user.deliveryProfile?.vehicleRegistration})`]),
    `Submitted: ${new Date(user.createdAt || Date.now()).toISOString()}`,
    `Status: pending`,
  ];
  return Promise.resolve().then(() => sendMail({ to: adminEmail(), subject: `New ${kind} application`, heading: `New ${kind} application`, lines: details, actionLabel: "Review application", actionUrl: url })).catch(() => {});
};

export const notifyApplicantOfDecision = ({ user, approved, reason }, sendMail = sendApplicationEmail) => {
  const status = approved ? "approved" : "rejected";
  const details = [
    `Hello ${user.fullName},`,
    approved
      ? (user.role === "owner" ? "Your shop has been approved and is now eligible to appear to customers." : "Your delivery partner profile has been approved. You can now accept delivery assignments.")
      : `Your ${user.role === "owner" ? "shop" : "delivery partner"} application was rejected. Reason: ${reason}`,
  ];
  return Promise.resolve().then(() => sendMail({ to: user.email, subject: `Application ${status}`, heading: `Your Vingo application was ${status}`, lines: details, actionLabel: "Sign in to Vingo", actionUrl: `${appUrl()}/signin` })).catch(() => {});
};
