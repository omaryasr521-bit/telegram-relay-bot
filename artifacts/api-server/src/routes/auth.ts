import { Router, type IRouter } from "express";
import { Api } from "telegram";
import {
  ensureConnected,
  getApiCredentials,
  isUserbotAuthorized,
  persistSession,
} from "../telegram/userbot";
import {
  setPending,
  getPending,
  clearPending,
} from "../telegram/login-state";
import { bootstrapTelegram } from "../telegram/runner";

const router: IRouter = Router();

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>تسجيل دخول بوت التحكم</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Tahoma, sans-serif;
      background: linear-gradient(135deg, #1e3a8a, #0f172a);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0;
      color: #f1f5f9;
    }
    .card {
      background: #1e293b;
      padding: 32px;
      border-radius: 16px;
      box-shadow: 0 25px 50px rgba(0,0,0,0.5);
      width: 100%;
      max-width: 420px;
    }
    h1 { margin: 0 0 8px; font-size: 24px; }
    p.sub { color: #94a3b8; margin: 0 0 24px; font-size: 14px; line-height: 1.6; }
    .step { display: none; }
    .step.active { display: block; }
    label { display: block; margin-bottom: 8px; font-size: 14px; color: #cbd5e1; }
    input {
      width: 100%;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid #334155;
      background: #0f172a;
      color: #f8fafc;
      font-size: 16px;
      margin-bottom: 16px;
      direction: ltr;
      text-align: center;
      letter-spacing: 2px;
    }
    button {
      width: 100%;
      padding: 12px;
      background: #3b82f6;
      color: white;
      border: none;
      border-radius: 10px;
      font-size: 16px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.2s;
    }
    button:hover:not(:disabled) { background: #2563eb; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .msg { padding: 12px; border-radius: 8px; margin-bottom: 16px; font-size: 14px; }
    .msg.error { background: #7f1d1d; color: #fecaca; }
    .msg.ok { background: #14532d; color: #bbf7d0; }
    .small { font-size: 13px; color: #94a3b8; margin-top: 8px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🤖 تسجيل دخول بوت التحكم</h1>
    <p class="sub">تسجيل دخول لمرة واحدة لحساب تيليجرام الذي سيدير عملية النقل</p>
    <div id="msg"></div>

    <div class="step active" id="step-phone">
      <label>رقم تيليجرام (مع رمز الدولة)</label>
      <input type="tel" id="phone" placeholder="+9665XXXXXXXX" />
      <button onclick="sendCode()">إرسال الكود</button>
    </div>

    <div class="step" id="step-code">
      <label>أدخل الكود اللي وصلك من تيليجرام</label>
      <input type="text" id="code" placeholder="12345" maxlength="10" />
      <button onclick="verifyCode()">تحقق</button>
      <div class="small">الكود وصل لتيليجرامك في رسالة من Telegram</div>
    </div>

    <div class="step" id="step-2fa">
      <label>كلمة مرور التحقق بخطوتين</label>
      <input type="password" id="password" placeholder="كلمة المرور" />
      <button onclick="verifyPassword()">دخول</button>
    </div>

    <div class="step" id="step-done">
      <div class="msg ok">✅ تم تسجيل الدخول بنجاح! النظام يبدأ الآن. يمكنك إغلاق هذه الصفحة.</div>
      <button onclick="window.location.reload()">تحديث</button>
    </div>
  </div>

  <script>
    function show(stepId) {
      document.querySelectorAll('.step').forEach(s => s.classList.remove('active'));
      document.getElementById(stepId).classList.add('active');
    }
    function setMsg(text, cls) {
      const m = document.getElementById('msg');
      if (!text) { m.innerHTML = ''; return; }
      m.innerHTML = '<div class="msg ' + cls + '">' + text + '</div>';
    }
    async function api(path, body) {
      const r = await fetch('/api/auth/' + path, {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify(body)
      });
      return r.json();
    }
    async function sendCode() {
      setMsg('', '');
      const phone = document.getElementById('phone').value.trim();
      if (!phone) return setMsg('أدخل رقم الهاتف', 'error');
      const r = await api('start', { phone });
      if (r.ok) { show('step-code'); setMsg('تم إرسال الكود. تفقّد رسائل تيليجرام', 'ok'); }
      else setMsg(r.error || 'خطأ', 'error');
    }
    async function verifyCode() {
      setMsg('', '');
      const code = document.getElementById('code').value.trim();
      if (!code) return setMsg('أدخل الكود', 'error');
      const r = await api('verify', { code });
      if (r.ok) show('step-done');
      else if (r.needsPassword) { show('step-2fa'); setMsg('حسابك محمي بكلمة مرور إضافية', 'ok'); }
      else setMsg(r.error || 'خطأ', 'error');
    }
    async function verifyPassword() {
      setMsg('', '');
      const password = document.getElementById('password').value;
      if (!password) return setMsg('أدخل كلمة المرور', 'error');
      const r = await api('password', { password });
      if (r.ok) show('step-done');
      else setMsg(r.error || 'خطأ', 'error');
    }
    fetch('/api/auth/status').then(r => r.json()).then(s => {
      if (s.authorized) show('step-done');
    });
  </script>
</body>
</html>`;

router.get("/auth/login", (_req, res) => {
  res.type("html").send(LOGIN_PAGE);
});

router.get("/auth/status", async (_req, res) => {
  try {
    const authorized = await isUserbotAuthorized();
    const creds = getApiCredentials();
    res.json({ authorized, hasCredentials: !!creds });
  } catch (err) {
    res.status(500).json({
      authorized: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

router.post("/auth/start", async (req, res) => {
  try {
    const phone = String(req.body?.phone || "").trim();
    if (!phone) {
      res.status(400).json({ ok: false, error: "phone required" });
      return;
    }
    const creds = getApiCredentials();
    if (!creds) {
      res.status(500).json({ ok: false, error: "API credentials not set" });
      return;
    }
    const client = await ensureConnected();
    if (!client) {
      res.status(500).json({ ok: false, error: "Userbot init failed" });
      return;
    }
    const result = await client.sendCode(
      { apiId: creds.apiId, apiHash: creds.apiHash },
      phone,
    );
    setPending({
      phoneNumber: phone,
      phoneCodeHash: result.phoneCodeHash,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    res.json({ ok: true });
  } catch (err) {
    req.log?.error({ err }, "auth/start failed");
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

router.post("/auth/verify", async (req, res) => {
  try {
    const code = String(req.body?.code || "").trim();
    const pending = getPending();
    if (!pending) {
      res.status(400).json({ ok: false, error: "ابدأ من جديد، الجلسة منتهية" });
      return;
    }
    if (!code) {
      res.status(400).json({ ok: false, error: "code required" });
      return;
    }
    const client = await ensureConnected();
    if (!client) {
      res.status(500).json({ ok: false, error: "Userbot init failed" });
      return;
    }
    try {
      await client.invoke(
        new Api.auth.SignIn({
          phoneNumber: pending.phoneNumber,
          phoneCodeHash: pending.phoneCodeHash,
          phoneCode: code,
        }),
      );
      await persistSession();
      clearPending();
      void bootstrapTelegram();
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("SESSION_PASSWORD_NEEDED")) {
        res.json({ ok: false, needsPassword: true });
        return;
      }
      throw err;
    }
  } catch (err) {
    req.log?.error({ err }, "auth/verify failed");
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

router.post("/auth/password", async (req, res) => {
  try {
    const password = String(req.body?.password || "");
    if (!password) {
      res.status(400).json({ ok: false, error: "password required" });
      return;
    }
    const client = await ensureConnected();
    if (!client) {
      res.status(500).json({ ok: false, error: "Userbot init failed" });
      return;
    }
    await client.signInWithPassword(
      {
        apiId: getApiCredentials()!.apiId,
        apiHash: getApiCredentials()!.apiHash,
      },
      {
        password: async () => password,
        onError: async (err: Error) => {
          throw err;
        },
      },
    );
    await persistSession();
    clearPending();
    void bootstrapTelegram();
    res.json({ ok: true });
  } catch (err) {
    req.log?.error({ err }, "auth/password failed");
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

export default router;
