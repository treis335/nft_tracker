require('dotenv').config();
const axios = require('axios');
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs').promises;

// ==================== CONFIGURATION ====================
const NFT_CONTRACT_ADDRESS = '0xfd566b048d7ea241ebd4d28a3d60a9eaaaa29a718dfff52f2ff4ca8581363b85';
const NFT_EVENT_TYPE = `${NFT_CONTRACT_ADDRESS}::crystara_blindbox_v1::LootboxPurchaseInitiatedEvent`;
const API_BASE_URL = 'https://rpc-mainnet.supra.com/rpc/v1';
const POLLING_INTERVAL_MS = 5000;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN2;
const SUPRA_COIN_DECIMALS = 1e8;

if (!TELEGRAM_BOT_TOKEN) {
  console.error('[NFTMintBot] Error: TELEGRAM_BOT_TOKEN2 not defined in .env');
  process.exit(1);
}
const bot = new TelegramBot(TELEGRAM_BOT_TOKEN, { polling: true });

let botId = null;
bot.getMe()
  .then(me => { botId = me.id; console.log(`[NFTMintBot] Bot ID: ${botId}`); })
  .catch(err => console.error('[NFTMintBot] Failed to get bot info:', err.message));

let processedMintEventIds = new Set();
const CHAT_IDS_FILE = './nftChatIds.json';
let pendingImageUploads = {};

// ==================== ESCAPE FUNCTIONS ====================
function escapeMarkdownV2(text) {
  if (typeof text !== 'string') text = String(text);
  // Escapa todos os caracteres reservados do MarkdownV2
  return text.replace(/([_*[\]()~`>#+\-=|{}.!])/g, '\\$1');
}

function escapeHtml(text) {
  if (typeof text !== 'string') text = String(text);
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
             .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatCollectionName(collection) {
  return collection.toLowerCase().replace(/\s+/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function formatAmount(amount, decimals) {
  const num = Number(amount);
  if (isNaN(num)) return '0';
  return (num / decimals).toFixed(2);
}

// ==================== ADMIN CHECK ====================
async function isAdmin(chatId, userId) {
  if (chatId === userId) return true;
  try {
    const member = await bot.getChatMember(chatId, userId);
    return ['creator', 'administrator'].includes(member.status);
  } catch {
    return false;
  }
}

// ==================== CHAT MANAGEMENT (with topic support) ====================
async function loadChatIds() {
  try {
    const data = await fs.readFile(CHAT_IDS_FILE, 'utf8');
    if (!data.trim()) return [];
    return JSON.parse(data);
  } catch {
    await fs.writeFile(CHAT_IDS_FILE, JSON.stringify([], null, 2));
    return [];
  }
}

async function saveChatIds(configs) {
  await fs.writeFile(CHAT_IDS_FILE, JSON.stringify(configs, null, 2));
}

async function updateChatIds(chatId, action, collection = null, imageFileId = null, mediaType = null, topicId = null) {
  const configs = await loadChatIds();
  let cfg = configs.find(c => c.chatId === chatId);
  if (!cfg) {
    cfg = { chatId, isSubscribed: false, collection: null, imageFileId: null, mediaType: null, topicId: null };
    configs.push(cfg);
  }

  if (action === 'subscribe') {
    if (!cfg.isSubscribed) {
      cfg.isSubscribed = true;
      cfg.collection = collection || 'Lucky Legends';
      if (topicId !== undefined) cfg.topicId = topicId;
      await saveChatIds(configs);
      return true;
    }
    return false;
  } else if (action === 'unsubscribe') {
    if (cfg.isSubscribed) {
      cfg.isSubscribed = false;
      cfg.collection = null;
      cfg.imageFileId = null;
      cfg.mediaType = null;
      cfg.topicId = null;
      await saveChatIds(configs);
      return true;
    }
    return false;
  } else if (action === 'setcollection' && cfg.isSubscribed) {
    cfg.collection = collection;
    await saveChatIds(configs);
    return true;
  } else if (action === 'setimage' && cfg.isSubscribed) {
    if (cfg.collection === null) return false;
    cfg.imageFileId = imageFileId;
    cfg.mediaType = mediaType;
    await saveChatIds(configs);
    return true;
  } else if (action === 'all') {
    if (!cfg.isSubscribed) cfg.isSubscribed = true;
    cfg.collection = null;
    cfg.imageFileId = null;
    cfg.mediaType = null;
    if (topicId !== undefined) cfg.topicId = topicId;
    await saveChatIds(configs);
    return true;
  } else if (action === 'settopic') {
    cfg.topicId = topicId;
    await saveChatIds(configs);
    return true;
  }
  return false;
}

// ==================== TOPIC WRAPPER ====================
async function getEffectiveTopicId(chatId, incomingTopicId = null) {
  const configs = await loadChatIds();
  const cfg = configs.find(c => c.chatId === chatId);
  if (cfg?.topicId) return cfg.topicId;
  if (incomingTopicId) {
    await updateChatIds(chatId, 'settopic', null, null, null, incomingTopicId);
    return incomingTopicId;
  }
  return null;
}

async function sendMessage(chatId, text, extra = {}) {
  const incomingTopicId = extra._incomingTopicId || null;
  delete extra._incomingTopicId;
  const topicId = await getEffectiveTopicId(chatId, incomingTopicId);
  if (topicId) extra.message_thread_id = topicId;
  return bot.sendMessage(chatId, text, extra);
}

async function sendPhoto(chatId, photo, extra = {}) {
  const incomingTopicId = extra._incomingTopicId || null;
  delete extra._incomingTopicId;
  const topicId = await getEffectiveTopicId(chatId, incomingTopicId);
  if (topicId) extra.message_thread_id = topicId;
  return bot.sendPhoto(chatId, photo, extra);
}

async function sendAnimation(chatId, animation, extra = {}) {
  const incomingTopicId = extra._incomingTopicId || null;
  delete extra._incomingTopicId;
  const topicId = await getEffectiveTopicId(chatId, incomingTopicId);
  if (topicId) extra.message_thread_id = topicId;
  return bot.sendAnimation(chatId, animation, extra);
}

async function sendSticker(chatId, sticker, extra = {}) {
  const incomingTopicId = extra._incomingTopicId || null;
  delete extra._incomingTopicId;
  const topicId = await getEffectiveTopicId(chatId, incomingTopicId);
  if (topicId) extra.message_thread_id = topicId;
  return bot.sendSticker(chatId, sticker, extra);
}

// ==================== WELCOME ====================
bot.on('new_chat_members', async (msg) => {
  if (!msg.new_chat_members || !Array.isArray(msg.new_chat_members) || !botId) return;
  if (!msg.new_chat_members.some(m => m && m.id === botId)) return;

  const chatId = msg.chat.id;
  const incomingTopicId = msg.message_thread_id || null;
  const welcome = `
<b>👋 Hello! I'm LuckyNFTBot.</b>

I've been added to this group! 🎉

To start receiving <b>NFT mint notifications</b> on Supra, an <b>admin</b> must use:

<code>/luckynft_subscribe &lt;collection&gt;</code>

Example: <code>/luckynft_subscribe Lucky Legends</code>

👉 <b>Admin commands:</b>
/luckynft_subscribe &lt;collection&gt;
/luckynft_all
/luckynft_unsubscribe
/luckynft_setcollection &lt;collection&gt;
/luckynft_setimage
/luckynft_resettopic

💡 Use /luckynft_setimage to add a custom image.

🍀 <b>LuckyPowerBots</b> | <a href="https://t.me/lucky_supra">Telegram</a> | <a href="https://x.com/LuckyTokenz">X</a>
  `;
  await sendMessage(chatId, welcome, { parse_mode: 'HTML', _incomingTopicId: incomingTopicId });
});

// ==================== COMMANDS ====================
bot.onText(/\/luckynft_start/, async (msg) => {
  const chatId = msg.chat.id;
  const incomingTopicId = msg.message_thread_id || null;
  if (incomingTopicId) {
    const configs = await loadChatIds();
    const cfg = configs.find(c => c.chatId === chatId);
    if (!cfg || !cfg.topicId) await updateChatIds(chatId, 'settopic', null, null, null, incomingTopicId);
  }
  const text = escapeMarkdownV2(
    '🌟 Welcome to LuckyNFTBot! 🎨\n\n' +
    'This bot sends real‑time notifications for NFT mints.\n\n' +
    '- Use /luckynft_subscribe <collection> to track a specific collection.\n' +
    '- Use /luckynft_all to track all collections (no images).\n' +
    '- Use /luckynft_unsubscribe to stop notifications.\n' +
    '- Use /luckynft_setcollection <collection> to change the monitored collection.\n' +
    '- Use /luckynft_setimage to upload a custom image.\n' +
    '- Use /luckynft_help for all commands.'
  );
  await sendMessage(chatId, text, { parse_mode: 'MarkdownV2', _incomingTopicId: incomingTopicId });
});

bot.onText(/\/luckynft_help/, async (msg) => {
  const chatId = msg.chat.id;
  const incomingTopicId = msg.message_thread_id || null;
  const text = escapeMarkdownV2(
    '📜 Commands 📜\n\n' +
    '/luckynft_start - Welcome\n' +
    '/luckynft_subscribe <collection> - Subscribe\n' +
    '/luckynft_all - Subscribe to all collections\n' +
    '/luckynft_unsubscribe - Unsubscribe\n' +
    '/luckynft_setcollection <collection> - Change collection\n' +
    '/luckynft_setimage - Upload custom image\n' +
    '/luckynft_resettopic - Clear topic preference\n\n' +
    '⚠️ Admin only for configuration in groups.'
  );
  await sendMessage(chatId, text, { parse_mode: 'MarkdownV2', _incomingTopicId: incomingTopicId });
});

bot.onText(/\/luckynft_subscribe(?:\s+(.+))?/, async (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const incomingTopicId = msg.message_thread_id || null;

  if (msg.chat.type !== 'private' && !(await isAdmin(chatId, userId))) {
    return sendMessage(chatId, '⛔ Only group admins can use this command.', { _incomingTopicId: incomingTopicId });
  }

  const collection = match[1]?.trim() || 'Lucky Legends';
  if (incomingTopicId) {
    const configs = await loadChatIds();
    const cfg = configs.find(c => c.chatId === chatId);
    if (!cfg || !cfg.topicId) await updateChatIds(chatId, 'settopic', null, null, null, incomingTopicId);
  }

  const ok = await updateChatIds(chatId, 'subscribe', collection, null, null, incomingTopicId);
  if (ok) {
    const msgText = escapeMarkdownV2(`✅ Subscribed to *${collection}*! Use /luckynft_setimage to add an image.`);
    await sendMessage(chatId, msgText, { parse_mode: 'MarkdownV2', _incomingTopicId: incomingTopicId });
  } else {
    await sendMessage(chatId, '⚠️ Already subscribed.', { _incomingTopicId: incomingTopicId });
  }
});

bot.onText(/\/luckynft_unsubscribe/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const incomingTopicId = msg.message_thread_id || null;

  if (msg.chat.type !== 'private' && !(await isAdmin(chatId, userId))) {
    return sendMessage(chatId, '⛔ Only group admins can use this command.', { _incomingTopicId: incomingTopicId });
  }

  const ok = await updateChatIds(chatId, 'unsubscribe');
  await sendMessage(chatId, ok ? '❌ Unsubscribed.' : '⚠️ Not subscribed.', { _incomingTopicId: incomingTopicId });
});

bot.onText(/\/luckynft_setcollection (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const incomingTopicId = msg.message_thread_id || null;

  if (msg.chat.type !== 'private' && !(await isAdmin(chatId, userId))) {
    return sendMessage(chatId, '⛔ Only group admins can use this command.', { _incomingTopicId: incomingTopicId });
  }

  const collection = match[1].trim();
  const configs = await loadChatIds();
  const cfg = configs.find(c => c.chatId === chatId);
  if (!cfg || !cfg.isSubscribed) {
    return sendMessage(chatId, '⚠️ Subscribe first with /luckynft_subscribe or /luckynft_all.', { _incomingTopicId: incomingTopicId });
  }

  const ok = await updateChatIds(chatId, 'setcollection', collection);
  if (ok) {
    const msgText = escapeMarkdownV2(`Collection set to *${collection}*.`);
    await sendMessage(chatId, msgText, { parse_mode: 'MarkdownV2', _incomingTopicId: incomingTopicId });
  } else {
    await sendMessage(chatId, 'Error setting collection.', { _incomingTopicId: incomingTopicId });
  }
});

bot.onText(/\/luckynft_setimage/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const incomingTopicId = msg.message_thread_id || null;

  if (msg.chat.type !== 'private' && !(await isAdmin(chatId, userId))) {
    return sendMessage(chatId, '⛔ Only group admins can use this command.', { _incomingTopicId: incomingTopicId });
  }

  const configs = await loadChatIds();
  const cfg = configs.find(c => c.chatId === chatId);
  if (!cfg || !cfg.isSubscribed || cfg.collection === null) {
    return sendMessage(chatId, '⚠️ Subscribe with /luckynft_subscribe <collection> first (not /luckynft_all).', { _incomingTopicId: incomingTopicId });
  }

  pendingImageUploads[chatId] = { action: 'setimage' };
  const msgText = escapeMarkdownV2(`Send a photo, GIF, or sticker for *${cfg.collection}*.`);
  await sendMessage(chatId, msgText, { parse_mode: 'MarkdownV2', _incomingTopicId: incomingTopicId });
});

bot.onText(/\/luckynft_all/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const incomingTopicId = msg.message_thread_id || null;

  if (msg.chat.type !== 'private' && !(await isAdmin(chatId, userId))) {
    return sendMessage(chatId, '⛔ Only group admins can use this command.', { _incomingTopicId: incomingTopicId });
  }

  if (incomingTopicId) {
    const configs = await loadChatIds();
    const cfg = configs.find(c => c.chatId === chatId);
    if (!cfg || !cfg.topicId) await updateChatIds(chatId, 'settopic', null, null, null, incomingTopicId);
  }

  const ok = await updateChatIds(chatId, 'all', null, null, null, incomingTopicId);
  if (ok) {
    const msgText = escapeMarkdownV2('🌟 Subscribed to *all collections* (text‑only).');
    await sendMessage(chatId, msgText, { parse_mode: 'MarkdownV2', _incomingTopicId: incomingTopicId });
  } else {
    await sendMessage(chatId, '⚠️ Already subscribed.', { _incomingTopicId: incomingTopicId });
  }
});

bot.onText(/\/luckynft_resettopic/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const incomingTopicId = msg.message_thread_id || null;

  if (msg.chat.type !== 'private' && !(await isAdmin(chatId, userId))) {
    return sendMessage(chatId, '⛔ Only group admins can use this command.', { _incomingTopicId: incomingTopicId });
  }

  await updateChatIds(chatId, 'settopic', null, null, null, null);
  await sendMessage(chatId, '🧹 Topic preference cleared.', { _incomingTopicId: incomingTopicId });
});

// ==================== IMAGE HANDLERS ====================
bot.on('photo', async (msg) => {
  const chatId = msg.chat.id;
  const pending = pendingImageUploads[chatId];
  if (!pending || pending.action !== 'setimage') return;
  const incomingTopicId = msg.message_thread_id || null;

  const configs = await loadChatIds();
  const cfg = configs.find(c => c.chatId === chatId);
  if (!cfg || cfg.collection === null) {
    await sendMessage(chatId, 'Error: Use /luckynft_setcollection first.', { _incomingTopicId: incomingTopicId });
    delete pendingImageUploads[chatId];
    return;
  }

  const fileId = msg.photo[msg.photo.length - 1].file_id;
  const ok = await updateChatIds(chatId, 'setimage', cfg.collection, fileId, 'photo');
  delete pendingImageUploads[chatId];
  await sendMessage(chatId, ok ? '✅ Photo set!' : '❌ Error.', { _incomingTopicId: incomingTopicId });
});

bot.on('animation', async (msg) => {
  const chatId = msg.chat.id;
  const pending = pendingImageUploads[chatId];
  if (!pending || pending.action !== 'setimage') return;
  const incomingTopicId = msg.message_thread_id || null;

  const configs = await loadChatIds();
  const cfg = configs.find(c => c.chatId === chatId);
  if (!cfg || cfg.collection === null) {
    await sendMessage(chatId, 'Error: Use /luckynft_setcollection first.', { _incomingTopicId: incomingTopicId });
    delete pendingImageUploads[chatId];
    return;
  }

  const fileId = msg.animation.file_id;
  const ok = await updateChatIds(chatId, 'setimage', cfg.collection, fileId, 'animation');
  delete pendingImageUploads[chatId];
  await sendMessage(chatId, ok ? '✅ GIF set!' : '❌ Error.', { _incomingTopicId: incomingTopicId });
});

bot.on('sticker', async (msg) => {
  const chatId = msg.chat.id;
  const pending = pendingImageUploads[chatId];
  if (!pending || pending.action !== 'setimage') return;
  const incomingTopicId = msg.message_thread_id || null;

  const configs = await loadChatIds();
  const cfg = configs.find(c => c.chatId === chatId);
  if (!cfg || cfg.collection === null) {
    await sendMessage(chatId, 'Error: Use /luckynft_setcollection first.', { _incomingTopicId: incomingTopicId });
    delete pendingImageUploads[chatId];
    return;
  }

  const fileId = msg.sticker.file_id;
  const ok = await updateChatIds(chatId, 'setimage', cfg.collection, fileId, 'sticker');
  delete pendingImageUploads[chatId];
  await sendMessage(chatId, ok ? '✅ Sticker set!' : '❌ Error.', { _incomingTopicId: incomingTopicId });
});

// ==================== NFT MONITORING ====================
async function getLatestBlockHeight() {
  try {
    const res = await axios.get(`${API_BASE_URL}/block`);
    return res.data.height;
  } catch { return null; }
}

async function fetchMintEvents() {
  try {
    const height = await getLatestBlockHeight();
    if (!height) return [];
    const start = Math.max(1, height - 9);
    const res = await axios.get(`${API_BASE_URL}/events/${NFT_EVENT_TYPE}`, { params: { start, end: height + 1 } });
    const events = res.data.data || [];
    return events.filter(e => {
      const id = `${e.guid.account_address}:${e.guid.creation_number}:${e.data.timestamp}`;
      if (processedMintEventIds.has(id)) return false;
      processedMintEventIds.add(id);
      return true;
    });
  } catch { return []; }
}

async function sendMintEventToGroups(event) {
  const configs = await loadChatIds();
  for (const cfg of configs) {
    if (!cfg.isSubscribed) continue;
    if (cfg.collection !== null && formatCollectionName(cfg.collection) !== formatCollectionName(event.data.collection_name)) continue;

    const amount = formatAmount(event.data.price, SUPRA_COIN_DECIMALS);
    const buyerShort = `${event.data.buyer.slice(0,6)}...${event.data.buyer.slice(-4)}`;
    const timestamp = new Date(Number(event.data.timestamp)/1000).toLocaleString('en-GB', { timeZone: 'Europe/Lisbon' });

    const msg = `
<b>✨ NEW MINT ALERT! 🎉</b>

🌌 <b>Collection</b>: ${escapeHtml(event.data.collection_name)}
🎨 <b>NFT ID</b>: #${escapeHtml(event.data.nonce)}
📦 <b>Quantity</b>: ${escapeHtml(event.data.quantity)} NFT${event.data.quantity > 1 ? 's' : ''}
💰 <b>Price</b>: ${escapeHtml(amount)} SUPRA
👨‍🚀 <b>Buyer</b>: ${escapeHtml(buyerShort)}
⏰ <b>Minted At</b>: ${escapeHtml(timestamp)} (WEST)

🔥 <b>Don't miss out!</b> 🚀
<i>Powered by @Lucky_Supra</i>
    `;
    const keyboard = {
      inline_keyboard: [[
        { text: '🛒 Mint', url: `https://crystara.trade/marketplace/${formatCollectionName(event.data.collection_name)}` },
        { text: '🐦 X', url: 'https://x.com/LuckyTokenz' }
      ]]
    };

    try {
      if (cfg.collection === null || !cfg.imageFileId || !cfg.mediaType) {
        await sendMessage(cfg.chatId, msg, { parse_mode: 'HTML', reply_markup: keyboard });
      } else if (cfg.mediaType === 'photo') {
        await sendPhoto(cfg.chatId, cfg.imageFileId, { caption: msg, parse_mode: 'HTML', reply_markup: keyboard });
      } else if (cfg.mediaType === 'animation') {
        await sendAnimation(cfg.chatId, cfg.imageFileId, { caption: msg, parse_mode: 'HTML', reply_markup: keyboard });
      } else if (cfg.mediaType === 'sticker') {
        await sendSticker(cfg.chatId, cfg.imageFileId);
        await sendMessage(cfg.chatId, msg, { parse_mode: 'HTML', reply_markup: keyboard });
      }
    } catch (err) {
      console.error(`Send error to ${cfg.chatId}:`, err.message);
    }
  }
}

async function processMintEvents() {
  const events = await fetchMintEvents();
  for (const e of events) {
    console.log(`New mint: ${e.data.collection_name} #${e.data.nonce}`);
    await sendMintEventToGroups(e);
  }
}

setInterval(async () => {
  try { await processMintEvents(); } catch (err) { console.error(err.message); }
}, POLLING_INTERVAL_MS);

console.log('🚀 LuckyNFTBot started with topic support & fixed MarkdownV2 escaping.');