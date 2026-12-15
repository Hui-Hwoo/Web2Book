// Sends the admin a plain-text email through Cloudflare Email Routing.
import { EmailMessage } from "cloudflare:email";

const header = (s) => String(s).replace(/[\r\n]+/g, " ").slice(0, 200);

export async function notifyAdmin(env, { subject, text }) {
  if (!env.NOTIFY || !env.ADMIN_EMAIL || !env.NOTIFY_FROM) return false;
  const raw = [
    `From: Web2Book <${header(env.NOTIFY_FROM)}>`,
    `To: ${header(env.ADMIN_EMAIL)}`,
    `Subject: ${header(subject)}`,
    `Message-ID: <${crypto.randomUUID()}@${header(env.NOTIFY_FROM.split("@")[1] || "web2book")}>`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    text.replace(/\r?\n/g, "\r\n"),
  ].join("\r\n");
  await env.NOTIFY.send(new EmailMessage(env.NOTIFY_FROM, env.ADMIN_EMAIL, raw));
  return true;
}
