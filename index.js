require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const express = require('express');
const fs = require('fs');
const path = require('path');

const ORDERS_FILE = path.join(__dirname, 'orders.json');

// Active order sessions: Map<userId, { step, email, orderNumber, robloxUsername, channelId }>
const activeSessions = new Map();

// --- Save/load functions ---
function loadOrders() {
  if (!fs.existsSync(ORDERS_FILE)) return [];
  const data = fs.readFileSync(ORDERS_FILE, 'utf-8');
  try {
    return JSON.parse(data);
  } catch {
    return [];
  }
}

function saveOrders(orders) {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2), 'utf-8');
}

// --- Fetch Roblox avatar ---
async function getRobloxAvatar(username) {
  try {
    // Get userId from username
    const userRes = await fetch('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
    });
    const userData = await userRes.json();
    if (!userData.data || userData.data.length === 0) return null;

    const userId = userData.data[0].id;

    // Get avatar headshot
    const thumbRes = await fetch(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=false`
    );
    const thumbData = await thumbRes.json();
    if (!thumbData.data || thumbData.data.length === 0) return null;

    return thumbData.data[0].imageUrl;
  } catch (err) {
    console.error('Error fetching Roblox avatar:', err.message);
    return null;
  }
}

// --- Discord client ---
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Message, Partials.Channel],
});

client.once('ready', () => {
  console.log(`✅ Bot online as ${client.user.tag}`);
});

// --- Conversation flow to create order ---
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;

  const userId = message.author.id;

  // If user already has an active session, process the response
  if (activeSessions.has(userId)) {
    const session = activeSessions.get(userId);

    // Ensure user is responding in the same channel
    if (session.channelId !== message.channel.id) return;

    // Cancel command
    if (message.content.toLowerCase() === '!cancel') {
      activeSessions.delete(userId);
      await message.reply('❌ Order cancelled.');
      return;
    }

    if (session.step === 'email') {
      session.email = message.content.trim();
      session.step = 'orderNumber';
      await message.reply('📦 **Order Number:**\nPlease enter your order number:');
      return;
    }

    if (session.step === 'orderNumber') {
      session.orderNumber = message.content.trim();
      session.step = 'robloxUsername';
      await message.reply('🧑 **Roblox Username:**\nPlease enter your Roblox username:');
      return;
    }

    if (session.step === 'robloxUsername') {
      session.robloxUsername = message.content.trim();
      activeSessions.delete(userId);

      // Fetch Roblox avatar
      const avatarUrl = await getRobloxAvatar(session.robloxUsername);
      const submittedAt = new Date().toLocaleString('en-US');

      // Create the order embed
      const orderEmbed = new EmbedBuilder()
        .setTitle('New Order Submitted!')
        .setDescription(
          `📧 **Email**\n${session.email}\n\n` +
          `📦 **Order Number**\n${session.orderNumber}\n\n` +
          `🧑 **Roblox Username**\n${session.robloxUsername}\n\n` +
          `🕐 **Submitted at**\n${submittedAt}`
        )
        .setColor(0x2b2d31)
        .setFooter({ text: 'Roblox Digital Orders System' });

      if (avatarUrl) {
        orderEmbed.setThumbnail(avatarUrl);
      }

      // Save the order
      const orderData = {
        email: session.email,
        orderNumber: session.orderNumber,
        robloxUsername: session.robloxUsername,
        submittedAt,
        userId,
        channelId: message.channel.id,
        guildId: message.guild?.id || '',
        status: 'pending',
        createdAt: new Date().toISOString(),
      };

      const orders = loadOrders();
      orders.push(orderData);
      saveOrders(orders);

      // Management buttons
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`order_respond_${orders.length - 1}`)
          .setLabel('📝 Respond to Order')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`order_done_${orders.length - 1}`)
          .setLabel('✅ Mark as Completed')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`order_cancel_${orders.length - 1}`)
          .setLabel('❌ Cancel Order')
          .setStyle(ButtonStyle.Danger),
      );

      await message.channel.send({ embeds: [orderEmbed], components: [row] });
      console.log(`📦 Order created: ${session.orderNumber} by ${message.author.tag}`);
      return;
    }
  }

  // Any message starts the order flow (if no active session)
  activeSessions.set(userId, {
    step: 'email',
    email: null,
    orderNumber: null,
    robloxUsername: null,
    channelId: message.channel.id,
  });

  await message.reply(
    '📋 **New Order — Let\'s create your order!**\n\n' +
    '📧 **Email:**\nPlease enter your email:\n\n' +
    '_Type `!cancel` at any time to cancel._'
  );
});

// --- Button and modal interactions ---
client.on('interactionCreate', async (interaction) => {
  // Button: Respond to order (opens modal)
  if (interaction.isButton() && interaction.customId.startsWith('order_respond_')) {
    const orderIndex = parseInt(interaction.customId.replace('order_respond_', ''));

    const modal = new ModalBuilder()
      .setCustomId(`order_modal_${orderIndex}`)
      .setTitle('Respond to Order');

    const responseInput = new TextInputBuilder()
      .setCustomId('response_text')
      .setLabel('Your response to the customer')
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('E.g.: Order processed! Your item has been sent to...')
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(responseInput));
    await interaction.showModal(modal);
  }

  // Button: Mark as completed
  if (interaction.isButton() && interaction.customId.startsWith('order_done_')) {
    const orderIndex = parseInt(interaction.customId.replace('order_done_', ''));
    const orders = loadOrders();
    const order = orders[orderIndex];

    if (order) {
      order.status = 'completed';
      order.completedAt = new Date().toISOString();
      order.completedBy = interaction.user.tag;
      saveOrders(orders);

      const embed = new EmbedBuilder()
        .setTitle('✅ Order Completed')
        .setDescription(`Order **${order.orderNumber || orderIndex}** marked as completed by ${interaction.user}.`)
        .setColor(0x57f287);

      await interaction.reply({ embeds: [embed] });
    } else {
      await interaction.reply({ content: '⚠️ Order not found in records.', ephemeral: true });
    }
  }

  // Button: Cancel order
  if (interaction.isButton() && interaction.customId.startsWith('order_cancel_')) {
    const orderIndex = parseInt(interaction.customId.replace('order_cancel_', ''));
    const orders = loadOrders();
    const order = orders[orderIndex];

    if (order) {
      order.status = 'cancelled';
      order.cancelledAt = new Date().toISOString();
      order.cancelledBy = interaction.user.tag;
      saveOrders(orders);

      const embed = new EmbedBuilder()
        .setTitle('❌ Order Cancelled')
        .setDescription(`Order **${order.orderNumber || orderIndex}** was cancelled by ${interaction.user}.`)
        .setColor(0xed4245);

      await interaction.reply({ embeds: [embed] });
    } else {
      await interaction.reply({ content: '⚠️ Order not found in records.', ephemeral: true });
    }
  }

  // Modal: Receive response
  if (interaction.isModalSubmit() && interaction.customId.startsWith('order_modal_')) {
    const orderIndex = parseInt(interaction.customId.replace('order_modal_', ''));
    const responseText = interaction.fields.getTextInputValue('response_text');

    const orders = loadOrders();
    const order = orders[orderIndex];

    if (order) {
      order.response = responseText;
      order.respondedAt = new Date().toISOString();
      order.respondedBy = interaction.user.tag;
      order.status = 'responded';
      saveOrders(orders);

      const embed = new EmbedBuilder()
        .setTitle('💬 Response Sent')
        .setDescription(
          `**Order:** ${order.orderNumber || orderIndex}\n` +
          `**Roblox:** ${order.robloxUsername || 'N/A'}\n` +
          `**Response:** ${responseText}`
        )
        .setColor(0x5865f2)
        .setFooter({ text: `Respondido por ${interaction.user.tag}` });

      await interaction.reply({ embeds: [embed] });
    } else {
      await interaction.reply({ content: '⚠️ Order not found.', ephemeral: true });
    }
  }
});

// --- Login ---
const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('❌ DISCORD_TOKEN not found! Create a .env file with your bot token.');
  process.exit(1);
}
client.login(token);

// --- Web server for claim page ---
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// API endpoint to receive orders from the website
app.post('/api/claim', async (req, res) => {
  const { email, orderNumber, robloxUsername } = req.body;

  if (!email || !orderNumber || !robloxUsername) {
    return res.status(400).json({ error: 'All fields are required.' });
  }

  const channelId = process.env.ORDERS_CHANNEL_ID;
  if (!channelId) {
    return res.status(500).json({ error: 'Orders channel not configured.' });
  }

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel) {
      return res.status(500).json({ error: 'Discord channel not found.' });
    }

    // Fetch Roblox avatar
    const avatarUrl = await getRobloxAvatar(robloxUsername);
    const submittedAt = new Date().toLocaleString('en-US');

    // Create order embed
    const orderEmbed = new EmbedBuilder()
      .setTitle('New Order Submitted!')
      .setDescription(
        `📧 **Email**\n${email}\n\n` +
        `📦 **Order Number**\n${orderNumber}\n\n` +
        `🧑 **Roblox Username**\n${robloxUsername}\n\n` +
        `🕐 **Submitted at**\n${submittedAt}`
      )
      .setColor(0x2b2d31)
      .setFooter({ text: 'Roblox Digital Orders System — Website' });

    if (avatarUrl) {
      orderEmbed.setThumbnail(avatarUrl);
    }

    // Save order
    const orderData = {
      email,
      orderNumber,
      robloxUsername,
      submittedAt,
      source: 'website',
      channelId,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    const orders = loadOrders();
    orders.push(orderData);
    saveOrders(orders);

    // Management buttons
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`order_respond_${orders.length - 1}`)
        .setLabel('📝 Respond to Order')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`order_done_${orders.length - 1}`)
        .setLabel('✅ Mark as Completed')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`order_cancel_${orders.length - 1}`)
        .setLabel('❌ Cancel Order')
        .setStyle(ButtonStyle.Danger),
    );

    await channel.send({ embeds: [orderEmbed], components: [row] });
    console.log(`🌐 Web order created: ${orderNumber} (${robloxUsername})`);

    res.json({ success: true, message: 'Order submitted successfully!' });
  } catch (err) {
    console.error('Error processing web order:', err.message);
    res.status(500).json({ error: 'Failed to submit order.' });
  }
});

app.listen(PORT, () => {
  console.log(`🌐 Claim page running at http://localhost:${PORT}`);
});
