const fs = require('fs');
const path = require('path');
const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(path.join(DIR, 'uploads'), { recursive: true });
const FILE = path.join(DIR, 'db.json');

const data = { users: {}, products: [], promos: [], orders: [], settings: {}, seq: { order: 0, product: 0, promo: 0 } };
try { Object.assign(data, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}

if (!data.products.length) {
  const seed = [
    ['Kola 0.5L', 'Salqin ichimlik', 8000, 0, 'Muzdek va gazlangan'],
    ['Limonli ayron', 'Salqin ichimlik', 12000, 10, 'Yangi limon va yalpiz bilan'],
    ['Cappuccino', 'Issiq ichimlik', 22000, 0, 'Quyuq sutli ko\'pik'],
    ['Klassik burger', 'Fastfood', 38000, 15, 'Mol go\'shti, pishloq, yangi sabzavot'],
    ['Lavash', 'Fastfood', 32000, 0, 'Tovuq go\'shti va sous bilan'],
    ['Sezar salati', 'Yengil taom', 30000, 0, 'Tovuq, parmezan, kruton'],
    ['Cheesecake', 'Shirinlik', 26000, 0, 'Nyu-York uslubida']
  ];
  seed.forEach(([name, category, price, discount, description]) =>
    data.products.push({ id: ++data.seq.product, name, category, price, discount, description, image: '' }));
}

let t = null;
function save() {
  clearTimeout(t);
  t = setTimeout(() => {
    fs.writeFile(FILE + '.tmp', JSON.stringify(data), (e) => { if (!e) fs.rename(FILE + '.tmp', FILE, () => {}); });
  }, 300);
}
function saveNow() { fs.writeFileSync(FILE, JSON.stringify(data)); }
process.on('SIGTERM', () => { try { saveNow(); } catch (e) {} process.exit(0); });
module.exports = { data, save, DIR };
