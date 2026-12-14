require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Telegraf, Markup } = require('telegraf');
const db = require('./db');

const D = db.data;
const save = db.save;
const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) { console.error('BOT_TOKEN topilmadi'); process.exit(1); }
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean);

const CFG = {
  name: process.env.CAFE_NAME || 'Green Cafe',
  lat: parseFloat(process.env.CAFE_LAT || '40.5030'),
  lng: parseFloat(process.env.CAFE_LNG || '72.3140'),
  address: process.env.CAFE_ADDRESS || '',
  phone: process.env.CAFE_PHONE || '',
  hours: process.env.CAFE_HOURS || '09:00 - 23:00',
  about: process.env.CAFE_ABOUT || '',
  deliveryFee: parseInt(process.env.DELIVERY_FEE || '10000', 10)
};
// admin panelda o'zgartirilgan sozlamalar .env qiymatlaridan ustun turadi
function C() {
  const st = D.settings || {};
  const cfg = { ...CFG, ...st, locSet: st.lat != null };
  if (!Number.isFinite(Number(cfg.lat)) || !Number.isFinite(Number(cfg.lng)) ||
      Number(cfg.lat) < 40.4200 || Number(cfg.lat) > 40.5800 ||
      Number(cfg.lng) < 72.2000 || Number(cfg.lng) > 72.4200) {
    cfg.lat = 40.5030;
    cfg.lng = 72.3140;
    cfg.locSet = false;
  }
  return cfg;
}

// Asosiy adminlar MongoDB yuklangandan keyin bazaga yoziladi.
function seedAdmins() {
  ADMIN_IDS.forEach(id => {
    if (!D.users[id]) D.users[id] = { id: Number(id), name: 'Admin ' + id, role: 'admin', createdAt: Date.now() };
    D.users[id].role = 'admin';
  });
  save();
}

/* ------------------------------ BOT ------------------------------ */
const bot = new Telegraf(BOT_TOKEN);
const openBtn = (text = '🍽 Menyuni ochish') => APP_URL ? Markup.inlineKeyboard([[Markup.button.webApp(text, APP_URL)]]) : undefined;
const contactBtn = () => Markup.keyboard([[Markup.button.contactRequest('📱 Telefon raqamimni yuborish')]])
  .oneTime().resize();

function isUzPhone(value) {
  const digits = String(value || '').replace(/[\s()-]/g, '');
  return /^(?:\+?998)\d{9}$/.test(digits);
}
function normalizedPhone(value) {
  const digits = String(value || '').replace(/[^\d]/g, '');
  return digits.startsWith('998') ? '+' + digits : '+998' + digits;
}
async function sendWebMenu(ctx) {
  return ctx.reply(
    `Assalomu alaykum, ${ctx.from.first_name || 'mehmon'}! 👋\n${C().name} botiga xush kelibsiz.\n\nMenyu, aksiyalar va tez yetkazib berish — hammasi bitta joyda.`,
    openBtn()
  );
}
async function askContact(ctx) {
  return ctx.reply(
    'Xush kelibsiz! Davom etish uchun O‘zbekiston (+998) telefon raqamingizni tugma orqali yuboring.',
    contactBtn()
  );
}
bot.start(async ctx => {
  const user = D.users[String(ctx.from.id)];
  if (user && isUzPhone(user.phone)) return sendWebMenu(ctx);
  return askContact(ctx);
});
bot.command('menu', async ctx => {
  const user = D.users[String(ctx.from.id)];
  if (!user || !isUzPhone(user.phone)) return askContact(ctx);
  return ctx.reply('Menyuni ochish uchun bosing 👇', openBtn());
});
bot.on('contact', async ctx => {
  const contact = ctx.message.contact;
  if (!contact || contact.user_id !== ctx.from.id) {
    return ctx.reply('⚠️ Iltimos, faqat o‘zingizning telefon raqamingizni yuboring.', contactBtn());
  }
  if (!isUzPhone(contact.phone_number)) {
    const existing = D.users[String(ctx.from.id)];
    if (existing) { existing.phone = ''; save(); }
    return ctx.reply("🚫 Kechirasiz, ushbu bot va yetkazib berish xizmati faqat O'zbekiston fuqarolari (+998) uchun mo'ljallangan!");
  }
  const id = String(ctx.from.id);
  const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.username || id;
  const rec = D.users[id] || { id: Number(id), role: ADMIN_IDS.includes(id) ? 'admin' : 'customer', createdAt: Date.now() };
  rec.name = name;
  rec.username = ctx.from.username || '';
  rec.phone = normalizedPhone(contact.phone_number);
  if (ADMIN_IDS.includes(id)) rec.role = 'admin';
  D.users[id] = rec;
  save();
  await ctx.reply('✅ Telefon raqamingiz tasdiqlandi. Rahmat!', Markup.removeKeyboard());
  return sendWebMenu(ctx);
});
bot.on('message', async ctx => {
  const user = D.users[String(ctx.from.id)];
  if (!user || !isUzPhone(user.phone)) return askContact(ctx);
  return ctx.reply('Buyurtma berish uchun menyu tugmasini bosing 👇', openBtn());
});
bot.catch(err => console.error('Bot xatosi:', err.message));

async function notify(id, text, button = true) {
  try { await bot.telegram.sendMessage(id, text, button && APP_URL ? openBtn('📱 Ochish') : undefined); }
  catch (e) { /* foydalanuvchi botni bloklagan bo'lishi mumkin */ }
}
function staffIds(role) {
  const s = new Set(Object.values(D.users).filter(u => u.role === role).map(u => String(u.id)));
  if (role === 'admin') ADMIN_IDS.forEach(i => s.add(i));
  return [...s];
}

/* ------------------------------ HELPERS ------------------------------ */
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

function checkInit(initData) {
  if (!initData) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const h = crypto.createHmac('sha256', secret).update(str).digest('hex');
  if (h !== hash) return null;
  try { return JSON.parse(p.get('user')); } catch (e) { return null; }
}

function auth(req, res, next) {
  const u = checkInit(req.get('x-init-data'));
  if (!u) return bad(res, 'Avtorizatsiya xatosi. Botni Telegram orqali oching.', 401);
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
  let rec = D.users[u.id];
  let changed = false;
  if (!rec) { return bad(res, 'Avval botga /start yuborib, +998 telefon raqamingizni tasdiqlang.', 403); }
  if (!isUzPhone(rec.phone)) return bad(res, 'Avval +998 telefon raqamingizni tasdiqlang.', 403);
  if (rec.name !== name) { rec.name = name; changed = true; }
  if ((rec.username || '') !== (u.username || '')) { rec.username = u.username || ''; changed = true; }
  if (ADMIN_IDS.includes(String(u.id)) && rec.role !== 'admin') { rec.role = 'admin'; changed = true; }
  if (changed) save();
  req.user = rec;
  next();
}
const need = (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : bad(res, 'Ruxsat yo\'q', 403);

function effDisc(p) {
  let d = p.discount || 0;
  D.promos.forEach(pr => { if (pr.active && pr.productId === p.id) d = Math.max(d, pr.percent); });
  return d;
}
const finalPrice = p => Math.round((p.price * (1 - effDisc(p) / 100)) / 100) * 100;
const pubProduct = p => ({ ...p, discount: effDisc(p), final: finalPrice(p) });

function haversine(a, b, c, d) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(c - a), dLng = rad(d - b);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function orderView(o) {
  const v = { ...o, now: Date.now() };
  if (o.courierId) {
    const c = D.users[o.courierId];
    v.courierName = c ? c.name : '';
    if (o.status === 'accepted' && c && c.loc) v.courier = { name: c.name, loc: c.loc };
  }
  return v;
}
const clampEta = n => (Number.isFinite(n) && n >= 60 && n <= 6 * 3600 ? Math.round(n) : null);
const fmtOrderLine = o => o.items.map(i => `${i.name} ×${i.qty}`).join(', ');
const money = n => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm";

/* ------------------------------ API ------------------------------ */
const app = express();
app.use(express.json({ limit: '8mb' }));
app.get('/health', (q, r) => r.send('ok'));
app.use('/uploads', express.static(path.join(db.DIR, 'uploads'), { maxAge: '30d' }));
app.get('/uploads/:name', async (req, res, next) => {
  try {
    const stored = await db.getUpload(req.params.name);
    if (!stored) return next();
    const match = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(stored);
    if (!match) return res.sendStatus(404);
    const type = match[1] === 'jpg' ? 'jpeg' : match[1];
    res.type('image/' + type).send(Buffer.from(match[2], 'base64'));
  } catch (e) { next(e); }
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/me', auth, (req, res) => {
  res.json({ user: { id: req.user.id, name: req.user.name, phone: req.user.phone, role: req.user.role }, cfg: C() });
});

app.get('/api/menu', auth, (req, res) => {
  const products = D.products.map(pubProduct);
  const promos = D.promos.filter(p => p.active).map(p => {
    const prod = D.products.find(x => x.id === p.productId);
    return prod ? { id: p.id, title: p.title, percent: p.percent, product: pubProduct(prod) } : null;
  }).filter(Boolean);
  res.json({ products, promos });
});

/* ---- Mijoz ---- */
app.post('/api/orders', auth, (req, res) => {
  const { items, lat, lng, address, phone, note, etaSec } = req.body || {};
  if (!Array.isArray(items) || !items.length) return bad(res, "Savat bo'sh");
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng))
    return bad(res, 'Manzilni xaritada belgilang');
  if (lat < 40.4200 || lat > 40.5800 || lng < 72.2000 || lng > 72.4200)
    return bad(res, 'Yetkazib berish faqat Marhamat tumani va shahri hududida mavjud.');
  const lines = []; let sub = 0;
  for (const it of items) {
    const p = D.products.find(x => x.id === Number(it.id));
    const q = Math.min(50, Math.max(0, parseInt(it.qty, 10) || 0));
    if (!p || !q) continue;
    const price = finalPrice(p);
    lines.push({ id: p.id, name: p.name, qty: q, price });
    sub += price * q;
  }
  if (!lines.length) return bad(res, 'Mahsulotlar topilmadi');
  const o = {
    id: ++D.seq.order, userId: req.user.id, userName: req.user.name,
    phone: req.user.phone, items: lines, subtotal: sub,
    delivery: C().deliveryFee, total: sub + C().deliveryFee, lat, lng,
    address: String(address || '').slice(0, 300), note: String(note || '').slice(0, 300),
    status: 'new', courierId: null, createdAt: Date.now(),
    acceptedAt: null, deliveredAt: null, cancelledAt: null, etaSec: null, reqEta: clampEta(etaSec)
  };
  D.orders.push(o);
  save();
  const text = `🆕 Yangi buyurtma #${o.id}\n${fmtOrderLine(o)}\n💰 ${money(o.total)}\n📍 ${o.address || 'Xarita nuqtasi'}\n📞 ${o.phone}`;
  staffIds('courier').forEach(id => notify(id, text));
  staffIds('admin').forEach(id => notify(id, text));
  res.json(orderView(o));
});

app.get('/api/orders/mine', auth, (req, res) => {
  res.json(D.orders.filter(o => o.userId === req.user.id).sort((a, b) => b.id - a.id).map(orderView));
});

app.get('/api/orders/:id', auth, (req, res) => {
  const o = D.orders.find(x => x.id === Number(req.params.id));
  if (!o) return bad(res, 'Buyurtma topilmadi', 404);
  const r = req.user.role;
  const ok = r === 'admin' || o.userId === req.user.id ||
    (r === 'courier' && (o.status === 'new' || o.courierId === req.user.id));
  if (!ok) return bad(res, 'Ruxsat yo\'q', 403);
  res.json(orderView(o));
});

app.post('/api/orders/:id/cancel', auth, (req, res) => {
  const o = D.orders.find(x => x.id === Number(req.params.id));
  if (!o) return bad(res, 'Buyurtma topilmadi', 404);
  if (o.userId !== req.user.id && req.user.role !== 'admin') return bad(res, 'Ruxsat yo\'q', 403);
  if (!['new', 'accepted'].includes(o.status)) return bad(res, 'Bu buyurtmani bekor qilib bo\'lmaydi');
  o.status = 'cancelled'; o.cancelledAt = Date.now();
  save();
  if (o.courierId) notify(o.courierId, `❌ Buyurtma #${o.id} bekor qilindi.`);
  if (req.user.id !== o.userId) notify(o.userId, `❌ Buyurtmangiz #${o.id} bekor qilindi.`);
  res.json(orderView(o));
});

/* ---- Kuryer ---- */
app.get('/api/courier/orders', auth, need('courier', 'admin'), (req, res) => {
  const t = req.query.type;
  let list;
  if (t === 'new') list = D.orders.filter(o => o.status === 'new');
  else if (t === 'mine') list = D.orders.filter(o => o.status === 'accepted' && o.courierId === req.user.id);
  else list = D.orders.filter(o => o.status === 'delivered' && o.courierId === req.user.id);
  res.json(list.sort((a, b) => b.id - a.id).map(orderView));
});

app.post('/api/courier/orders/:id/accept', auth, need('courier', 'admin'), (req, res) => {
  const o = D.orders.find(x => x.id === Number(req.params.id));
  if (!o) return bad(res, 'Buyurtma topilmadi', 404);
  if (o.status !== 'new') return bad(res, 'Bu buyurtma allaqachon olingan yoki bekor qilingan');
  const km = haversine(C().lat, C().lng, o.lat, o.lng);
  const fallback = Math.max(300, Math.round(km * 1.3 / 25 * 3600));
  o.status = 'accepted'; o.courierId = req.user.id; o.acceptedAt = Date.now();
  o.etaSec = clampEta(req.body && req.body.etaSec) || o.reqEta || fallback;
  save();
  notify(o.userId, `🛵 Kuryer ${req.user.name} buyurtmangizni #${o.id} oldi.\nTaxminan ${Math.ceil(o.etaSec / 60)} daqiqada yetib boradi.`);
  res.json(orderView(o));
});

app.post('/api/courier/orders/:id/delivered', auth, need('courier', 'admin'), (req, res) => {
  const o = D.orders.find(x => x.id === Number(req.params.id));
  if (!o) return bad(res, 'Buyurtma topilmadi', 404);
  if (o.status !== 'accepted') return bad(res, 'Buyurtma holati mos emas');
  if (o.courierId !== req.user.id && req.user.role !== 'admin') return bad(res, 'Bu sizning buyurtmangiz emas', 403);
  o.status = 'delivered'; o.deliveredAt = Date.now();
  save();
  notify(o.userId, `✅ Buyurtmangiz #${o.id} yetkazildi. Yoqimli ishtaha! 🍽`);
  res.json(orderView(o));
});

app.post('/api/courier/location', auth, need('courier', 'admin'), (req, res) => {
  const { lat, lng } = req.body || {};
  if (typeof lat !== 'number' || typeof lng !== 'number') return bad(res, 'Noto\'g\'ri koordinata');
  req.user.loc = { lat, lng, t: Date.now() };
  res.json({ ok: 1 }); // tez-tez yoziladi, diskka majburan saqlamaymiz
});

/* ---- Admin ---- */
app.put('/api/admin/settings', auth, need('admin'), (req, res) => {
  const b = req.body || {};
  const lat = Number(b.lat), lng = Number(b.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 40.4200 || lat > 40.5800 || lng < 72.2000 || lng > 72.4200) return bad(res, 'Kafe joylashuvi Marhamat hududi ichida bo‘lishi kerak.');
  const fee = Math.round(Number(b.deliveryFee));
  D.settings = {
    lat, lng,
    name: String(b.name || '').trim().slice(0, 50) || CFG.name,
    address: String(b.address || '').trim().slice(0, 200),
    phone: String(b.phone || '').trim().slice(0, 30),
    hours: String(b.hours || '').trim().slice(0, 40),
    about: String(b.about || '').trim().slice(0, 500),
    deliveryFee: fee >= 0 && fee <= 1000000 ? fee : CFG.deliveryFee
  };
  save();
  res.json(C());
});

app.get('/api/admin/orders', auth, need('admin'), (req, res) => {
  res.json(D.orders.slice(-300).sort((a, b) => b.id - a.id).map(orderView));
});

app.get('/api/admin/users', auth, need('admin'), (req, res) => {
  const order = { admin: 0, courier: 1, customer: 2 };
  res.json(Object.values(D.users)
    .map(u => ({ id: u.id, name: u.name || ('ID ' + u.id), username: u.username || '', role: u.role, fixed: ADMIN_IDS.includes(String(u.id)) }))
    .sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name)));
});

app.post('/api/admin/users', auth, need('admin'), (req, res) => {
  const id = String((req.body || {}).id || '').trim();
  const role = (req.body || {}).role;
  if (!/^\d{3,15}$/.test(id)) return bad(res, 'Telegram ID faqat raqamlardan iborat bo\'lishi kerak');
  if (!['admin', 'courier', 'customer'].includes(role)) return bad(res, 'Unvon noto\'g\'ri');
  if (ADMIN_IDS.includes(id)) return bad(res, 'Asosiy adminni o\'zgartirib bo\'lmaydi');
  let u = D.users[id];
  if (!u) u = D.users[id] = { id: Number(id), name: 'ID ' + id, role: 'customer', createdAt: Date.now() };
  u.role = role;
  save();
  const label = { admin: 'Admin', courier: 'Kuryer', customer: 'Mijoz' }[role];
  notify(id, `🎉 Sizga "${label}" unvoni berildi. Botni qayta oching: /start`);
  res.json({ ok: 1 });
});

function readProduct(b) {
  const name = String(b.name || '').trim().slice(0, 80);
  const category = String(b.category || '').trim().slice(0, 40);
  const price = Math.round(Number(b.price));
  const discount = Math.min(90, Math.max(0, Math.round(Number(b.discount) || 0)));
  if (!name || !category || !(price > 0)) return null;
  const image = String(b.image || '').slice(0, 500);
  return { name, category, price, discount, description: String(b.description || '').slice(0, 160), image };
}
app.post('/api/admin/products', auth, need('admin'), (req, res) => {
  const p = readProduct(req.body || {});
  if (!p) return bad(res, 'Nomi, turi va narxini to\'ldiring');
  const rec = { id: ++D.seq.product, ...p };
  D.products.push(rec); save();
  res.json(pubProduct(rec));
});
app.put('/api/admin/products/:id', auth, need('admin'), (req, res) => {
  const rec = D.products.find(x => x.id === Number(req.params.id));
  if (!rec) return bad(res, 'Topilmadi', 404);
  const p = readProduct(req.body || {});
  if (!p) return bad(res, 'Nomi, turi va narxini to\'ldiring');
  Object.assign(rec, p); save();
  res.json(pubProduct(rec));
});
app.delete('/api/admin/products/:id', auth, need('admin'), (req, res) => {
  const id = Number(req.params.id);
  D.products = D.products.filter(x => x.id !== id);
  D.promos = D.promos.filter(x => x.productId !== id);
  save(); res.json({ ok: 1 });
});

app.post('/api/admin/promos', auth, need('admin'), (req, res) => {
  const b = req.body || {};
  const prod = D.products.find(x => x.id === Number(b.productId));
  const percent = Math.round(Number(b.percent));
  if (!prod) return bad(res, 'Mahsulotni tanlang');
  if (!(percent >= 1 && percent <= 90)) return bad(res, 'Chegirma 1 dan 90 gacha bo\'lishi kerak');
  const rec = { id: ++D.seq.promo, productId: prod.id, title: String(b.title || '').trim().slice(0, 60) || `${prod.name} aksiyasi`, percent, active: true };
  D.promos.push(rec); save();
  res.json(rec);
});
app.post('/api/admin/promos/:id/toggle', auth, need('admin'), (req, res) => {
  const r = D.promos.find(x => x.id === Number(req.params.id));
  if (!r) return bad(res, 'Topilmadi', 404);
  r.active = !r.active; save(); res.json(r);
});
app.delete('/api/admin/promos/:id', auth, need('admin'), (req, res) => {
  D.promos = D.promos.filter(x => x.id !== Number(req.params.id));
  save(); res.json({ ok: 1 });
});
app.get('/api/admin/promos', auth, need('admin'), (req, res) => {
  res.json(D.promos.map(r => ({ ...r, productName: (D.products.find(p => p.id === r.productId) || {}).name || '?' })));
});

app.post('/api/admin/upload', auth, need('admin'), async (req, res) => {
  const m = /^data:image\/(png|jpe?g|webp);base64,(.+)$/.exec((req.body || {}).data || '');
  if (!m) return bad(res, 'Rasm formati noto\'g\'ri');
  const ext = m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg';
  const name = crypto.randomBytes(8).toString('hex') + '.' + ext;
  await db.saveUpload(name, `data:image/${ext};base64,${m[2]}`);
  res.json({ url: '/uploads/' + name });
});

/* ------------------------------ START ------------------------------ */
const PORT = process.env.PORT || 3000;
(async () => {
  try {
    await db.init();
    seedAdmins();
    await db.saveNow();
    try { await bot.telegram.setChatMenuButton({ menuButton: { type: 'default' } }); }
    catch (menuError) { console.warn('Telegram menyu tugmasini yangilab bo‘lmadi:', menuError.message); }
    if (APP_URL.startsWith('https://')) {
      app.use(await bot.createWebhook({ domain: new URL(APP_URL).host, path: '/tg-hook' }));
      console.log('Webhook:', APP_URL + '/tg-hook');
    } else {
      bot.launch();
      console.log('Bot polling rejimida ishlamoqda (APP_URL yo\'q)');
    }
  } catch (e) {
    console.error('Ishga tushirish xatosi:', e.message);
    if (!db.mongoose.connection.readyState) process.exit(1);
  }
  app.listen(PORT, () => console.log('Server port', PORT));
  if (APP_URL) setInterval(() => fetch(APP_URL + '/health').catch(() => {}), 10 * 60 * 1000);
})();
async function shutdown(signal) {
  try { await db.saveNow(); } catch (e) { console.error('Yakuniy saqlash xatosi:', e.message); }
  try { bot.stop(signal); } catch (e) {}
  try { await db.mongoose.disconnect(); } catch (e) {}
  process.exit(0);
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
