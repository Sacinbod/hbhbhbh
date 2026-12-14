const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(path.join(DIR, 'uploads'), { recursive: true });

const data = {
  users: {},
  products: [],
  promos: [],
  orders: [],
  settings: {},
  seq: { order: 0, product: 0, promo: 0 }
};

function model(name, collection, keyName) {
  const schema = new mongoose.Schema({
    [keyName]: { type: String, required: true, unique: true },
    data: { type: mongoose.Schema.Types.Mixed, required: true }
  }, { versionKey: false, collection });
  return mongoose.models[name] || mongoose.model(name, schema);
}

const UserDoc = model('CafeUser', 'cafe_users', 'id');
const ProductDoc = model('CafeProduct', 'cafe_products', 'id');
const PromoDoc = model('CafePromo', 'cafe_promos', 'id');
const OrderDoc = model('CafeOrder', 'cafe_orders', 'id');
const MetaDoc = model('CafeMeta', 'cafe_meta', 'key');
const UploadDoc = mongoose.models.CafeUpload || mongoose.model('CafeUpload',
  new mongoose.Schema({
    name: { type: String, unique: true, required: true },
    data: { type: String, required: true }
  }, { versionKey: false, collection: 'cafe_uploads' }));

const seedProducts = [
  ['Kola 0.5L', 'Salqin ichimlik', 8000, 0, 'Muzdek va gazlangan'],
  ['Limonli ayron', 'Salqin ichimlik', 12000, 10, 'Yangi limon va yalpiz bilan'],
  ['Cappuccino', 'Issiq ichimlik', 22000, 0, 'Quyuq sutli ko‘pik'],
  ['Klassik burger', 'Fastfood', 38000, 15, 'Mol go‘shti, pishloq, yangi sabzavot'],
  ['Lavash', 'Fastfood', 32000, 0, 'Tovuq go‘shti va sous bilan'],
  ['Sezar salati', 'Yengil taom', 30000, 0, 'Tovuq, parmezan, kruton'],
  ['Cheesecake', 'Shirinlik', 26000, 0, 'Nyu-York uslubida']
];

let writeQueue = Promise.resolve();
let saveTimer = null;

async function init() {
  if (!process.env.MONGO_URL) throw new Error('MONGO_URL .env da topilmadi.');
  await mongoose.connect(process.env.MONGO_URL);

  const [users, products, promos, orders, meta] = await Promise.all([
    UserDoc.find({}).lean(),
    ProductDoc.find({}).lean(),
    PromoDoc.find({}).lean(),
    OrderDoc.find({}).lean(),
    MetaDoc.findOne({ key: 'main' }).lean()
  ]);

  data.users = Object.fromEntries(users.map(x => [String(x.id), x.data]));
  data.products = products.map(x => x.data);
  data.promos = promos.map(x => x.data);
  data.orders = orders.map(x => x.data);
  if (meta && meta.data) {
    data.settings = meta.data.settings || {};
    data.seq = meta.data.seq || data.seq;
  }

  let needsInitialSave = false;
  const hasMongoData = users.length || products.length || promos.length || orders.length || meta;
  const legacyFile = path.join(DIR, 'db.json');
  if (!hasMongoData && fs.existsSync(legacyFile)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
      Object.assign(data, legacy);
      needsInitialSave = true;
      console.log('Eski db.json ma’lumotlari MongoDB Atlas ga ko‘chirilmoqda…');
    } catch (err) {
      console.error('Eski db.json faylini o‘qib bo‘lmadi:', err.message);
    }
  }

  if (!data.products.length) {
    seedProducts.forEach(([name, category, price, discount, description], i) =>
      data.products.push({ id: i + 1, name, category, price, discount, description, image: '' }));
    data.seq.product = data.products.length;
    needsInitialSave = true;
  }
  data.users ||= {};
  data.promos ||= [];
  data.orders ||= [];
  data.settings ||= {};
  data.seq ||= { order: 0, product: 0, promo: 0 };
  data.seq.order = Math.max(data.seq.order || 0, ...data.orders.map(x => Number(x.id) || 0));
  data.seq.product = Math.max(data.seq.product || 0, ...data.products.map(x => Number(x.id) || 0));
  data.seq.promo = Math.max(data.seq.promo || 0, ...data.promos.map(x => Number(x.id) || 0));

  // Legacy uploads are copied once into MongoDB so existing menu photos survive restarts.
  for (const product of data.products) {
    const match = /^\/uploads\/([^/?#]+)$/.exec(product.image || '');
    if (!match) continue;
    const file = path.join(DIR, 'uploads', path.basename(match[1]));
    if (fs.existsSync(file)) {
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.png' ? 'png' : ext === '.webp' ? 'webp' : 'jpeg';
      await saveUpload(match[1], `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}`);
    }
  }

  if (needsInitialSave) await persist();
  return data;
}

function bulkOps(rows, keyName) {
  return rows.map(row => ({
    replaceOne: {
      filter: { [keyName]: String(row.id) },
      replacement: { [keyName]: String(row.id), data: row },
      upsert: true
    }
  }));
}

function persist() {
  const snapshot = {
    users: Object.entries(data.users).map(([id, value]) => ({ id, ...value })),
    products: data.products.slice(),
    promos: data.promos.slice(),
    orders: data.orders.slice(),
    settings: data.settings || {},
    seq: data.seq || {}
  };

  writeQueue = writeQueue.then(async () => {
    const jobs = [
      snapshot.users.length ? UserDoc.bulkWrite(bulkOps(snapshot.users, 'id')) : Promise.resolve(),
      snapshot.products.length ? ProductDoc.bulkWrite(bulkOps(snapshot.products, 'id')) : Promise.resolve(),
      snapshot.promos.length ? PromoDoc.bulkWrite(bulkOps(snapshot.promos, 'id')) : Promise.resolve(),
      snapshot.orders.length ? OrderDoc.bulkWrite(bulkOps(snapshot.orders, 'id')) : Promise.resolve(),
      MetaDoc.findOneAndUpdate(
        { key: 'main' },
        { $set: { data: { settings: snapshot.settings, seq: snapshot.seq } } },
        { upsert: true, new: true }
      ).exec()
    ];
    await Promise.all(jobs);
    await ProductDoc.deleteMany({ id: { $nin: snapshot.products.map(x => String(x.id)) } });
    await PromoDoc.deleteMany({ id: { $nin: snapshot.promos.map(x => String(x.id)) } });
  });
  return writeQueue;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    persist().catch(err => console.error('MongoDB saqlash xatosi:', err.message));
  }, 100);
}

async function saveNow() {
  clearTimeout(saveTimer);
  await persist();
}

async function saveUpload(name, content) {
  await UploadDoc.findOneAndUpdate({ name }, { $set: { data: content } }, { upsert: true }).exec();
}
async function getUpload(name) {
  const doc = await UploadDoc.findOne({ name }).lean();
  return doc ? doc.data : null;
}

module.exports = { data, save, saveNow, init, saveUpload, getUpload, DIR, mongoose };
