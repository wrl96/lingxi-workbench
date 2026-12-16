"use strict";

const nodemailer = require("nodemailer");

async function sendMail(cfg, to, subject, text) {
  if (!cfg?.enabled || !cfg.host) throw new Error("SMTP 未配置");
  if (!/^[^\s<>@,;]+@[^\s<>@,;]+$/.test(to)) throw new Error("收件地址无效");
  const transport = nodemailer.createTransport({
    host: cfg.host, port: cfg.port, secure: !!cfg.ssl,
    requireTLS: !cfg.ssl,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return transport.sendMail({ from: cfg.from, to, subject, text });
}
module.exports = { sendMail };
