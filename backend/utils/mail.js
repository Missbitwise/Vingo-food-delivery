import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import logger from "../config/logger.js";
dotenv.config();

const transporter = nodemailer.createTransport({
  service: "Gmail",
  auth: {
    user: process.env.EMAIL,
    pass: process.env.PASS,
  },
});

export const isEmailConfigured = () => Boolean(process.env.EMAIL && process.env.PASS);

export const sendCustomerNotificationMail = async (to, { title, message, eventKey }) => {
  if (!isEmailConfigured()) return { skipped: true };
  const escapedTitle = String(title || "Order update").replace(/[&<>\"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]);
  const escapedMessage = String(message || "").replace(/[&<>\"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]);
  try {
    return await transporter.sendMail({
      from: process.env.EMAIL,
      to,
      subject: `Vingo: ${title}`,
      text: `${title}\n\n${message}\n\nView your order in the Vingo app.`,
      html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222"><main style="max-width:560px;margin:24px auto;padding:24px;border:1px solid #eee;border-radius:12px"><h1 style="color:#ff4d2d;font-size:22px">${escapedTitle}</h1><p>${escapedMessage}</p><p>Open the Vingo app for the latest order details.</p></main></body></html>`,
      messageId: `<${String(eventKey).replace(/[^a-zA-Z0-9_.-]/g, "_")}@wingo.local>`,
    });
  } catch (error) {
    logger.error("Customer notification email delivery failed", { event: "customer.notification.email_failed", error: { name: error.name, code: error.code, responseCode: error.responseCode } });
    throw error;
  }
};

export const sendOtpMail = async (to, otp) => {
try {
  await transporter.sendMail({
    from: process.env.EMAIL,
    to,
    subject: "Your OTP for Password Reset",
    text: `Your OTP for password reset is: ${otp}. It is valid for 10 minutes.`,
  });
} catch (error) {
  logger.error("Password reset email delivery failed", { error: { name: error.name, code: error.code, responseCode: error.responseCode } });
  throw error;
}
}
