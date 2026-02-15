require('dotenv').config();
const {
    Client,
    GatewayIntentBits,
    EmbedBuilder,
    WebhookClient,
    ButtonBuilder,
    ButtonStyle,
    ActionRowBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    StringSelectMenuBuilder,
    SlashCommandBuilder,
    PermissionFlagsBits,
    Collection,
    AttachmentBuilder
} = require('discord.js');
const admin = require('firebase-admin');
const crypto = require('crypto');
const fs = require('fs');
const axios = require('axios');
const path = require('path');

admin.initializeApp({
    credential: admin.credential.cert(require('./serviceAccount.json'))
});
const db = admin.firestore();

// Cache untuk user keys
const userKeyCache = new Collection();
const cooldowns = new Collection();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.DirectMessages
    ],
    partials: ['CHANNEL']
});

const PREFIX = "!";
const WEBHOOK_URL = "";
const webhook = WEBHOOK_URL ? new WebhookClient({ url: WEBHOOK_URL }) : null;
const KEY_PREFIX = "NATEIRAHUB";
const SCRIPT_URL = "";
const PREMIUM_ROLE_ID = "1399640132113404086";
const STAFF_ROLE_ID = "1454785895755681855";
const WHITELIST_SCRIPT_LINK = "https://discord.com/channels/1383392957201125426/1454780908858245373";
const SCRIPTS_DIR = "./scripts"; // Direktori untuk menyimpan script files
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || ""; // GitHub Personal Access Token

let latestPanelMessageId = null;
let latestPanelChannelId = null;

// Buat folder scripts jika belum ada
if (!fs.existsSync(SCRIPTS_DIR)) {
    fs.mkdirSync(SCRIPTS_DIR, { recursive: true });
}

// Optimasi generate key (fast + top-level crypto)
function generateKey() {
    const bytes = crypto.randomBytes(9); // 9 bytes → 18 hex chars → 3 grup 6 chars
    return `${KEY_PREFIX}-${bytes.toString('hex').toUpperCase().match(/.{1,6}/g).join('-')}`;
}

// Helper: dapatkan key aktif user dari cache atau Firestore
async function getUserActiveKeys(discordTag) {
    const cached = userKeyCache.get(discordTag);
    if (cached && cached.expires > Date.now()) {
        return cached.keys;
    }

    const snapshot = await db.collection('keys')
        .where('usedByDiscord', '==', discordTag)
        .get();

    const keys = [];
    snapshot.forEach(doc => keys.push(doc.id));

    userKeyCache.set(discordTag, {
        keys,
        expires: Date.now() + 120000 // 2 menit
    });

    return keys;
}

// Log action (tetap sama, tapi lebih ringkas)
async function logAction(title, executorTag, target, action, extra = "") {
    if (!webhook) return;
    const embed = new EmbedBuilder()
        .setTitle(title)
        .addFields(
            { name: "Executor", value: executorTag, inline: true },
            { name: "Target", value: target || "-", inline: true },
            { name: "Action", value: action, inline: true },
            { name: "Extra", value: extra || "-", inline: true },
            { name: "Time", value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: false }
        )
        .setColor(
            /Redeem/i.test(action) ? "#00ffff" :
                /Reset/i.test(action) ? "#ffa500" :
                    /Script/i.test(action) ? "#ff00ff" :
                        /Role/i.test(action) ? "#ffff00" :
                            /Add/i.test(action) ? "#00ff00" :
                                "#ff0000"
        )
        .setTimestamp();

    try {
        await webhook.send({ embeds: [embed] });
    } catch (err) {
        console.error("Webhook error:", err);
    }
}

// Safe reply helper to avoid "already replied" errors
async function safeReply(interaction, opts) {
    try {
        const options = typeof opts === 'string' ? { content: opts, ephemeral: true } : opts;
        if (!interaction.deferred && !interaction.replied) return await interaction.reply(options);
        if (interaction.deferred && !interaction.replied) return await interaction.editReply(options);
        return await interaction.followUp(Object.assign({ ephemeral: true }, options));
    } catch (err) {
        console.error('Reply error:', err);
        try { await interaction.followUp({ content: 'Terjadi error saat mengirim pesan.', ephemeral: true }); } catch (e) { }
    }
}

// Global error handlers
process.on('unhandledRejection', (reason, p) => {
    console.error('Unhandled Rejection at:', p, 'reason:', reason);
    if (webhook) webhook.send({ content: `Unhandled Rejection: ${String(reason)}` }).catch(() => { });
});
process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
    if (webhook) webhook.send({ content: `Uncaught Exception: ${err.message}` }).catch(() => { });
});

client.on('error', (err) => console.error('Client error:', err));
client.on('shardError', (err) => console.error('Shard error:', err));

client.once('ready', async () => {
    console.log(`Bot ${client.user.tag} online & optimized!`);
    client.user.setActivity('NateiraHub On Top', { type: 4 });

    const commands = [
        new SlashCommandBuilder()
            .setName('genkey')
            .setDescription('Generate key baru')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addIntegerOption(opt => opt
                .setName('jumlah')
                .setDescription('Jumlah key yang ingin di-generate (default: 1)')
                .setRequired(false)
                .setMinValue(1)
                .setMaxValue(100)
            )
            .addIntegerOption(opt => opt
                .setName('expire')
                .setDescription('Expire dalam hari (kosongkan untuk permanent)')
                .setRequired(false)
                .setMinValue(1)
            )
            .addUserOption(opt => opt
                .setName('user')
                .setDescription('User untuk dikirim key via DM (opsional)')
                .setRequired(false)
            ),

        new SlashCommandBuilder()
            .setName('whitelist')
            .setDescription('Kelola whitelist + auto generate key')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addSubcommand(sub => sub
                .setName('add')
                .setDescription('Tambah user ke whitelist')
                .addUserOption(opt => opt.setName('user').setDescription('User').setRequired(true))
            )
            .addSubcommand(sub => sub
                .setName('remove')
                .setDescription('Hapus user dari whitelist')
                .addUserOption(opt => opt.setName('user').setDescription('User').setRequired(true))
            )
            .addSubcommand(sub => sub
                .setName('list')
                .setDescription('Lihat daftar whitelist')
            ),

        new SlashCommandBuilder()
            .setName('blacklist')
            .setDescription('Kelola blacklist user')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addSubcommand(sub => sub
                .setName('add')
                .setDescription('Tambah user ke blacklist dan hapus semua key mereka')
                .addUserOption(opt => opt.setName('user').setDescription('User yang akan diblacklist').setRequired(true))
                .addStringOption(opt => opt.setName('reason').setDescription('Alasan blacklist (opsional)').setRequired(false))
            )
            .addSubcommand(sub => sub
                .setName('remove')
                .setDescription('Hapus user dari blacklist')
                .addUserOption(opt => opt.setName('user').setDescription('User').setRequired(true))
            )
            .addSubcommand(sub => sub
                .setName('list')
                .setDescription('Lihat daftar blacklist')
            ),

        new SlashCommandBuilder()
            .setName('removekey')
            .setDescription('Hapus semua key dari user tertentu')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addUserOption(opt => opt
                .setName('user')
                .setDescription('User yang semua key-nya akan dihapus')
                .setRequired(true)
            ),

        new SlashCommandBuilder()
            .setName('deletekey')
            .setDescription('Hapus key tertentu tanpa tahu siapa pemiliknya')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption(opt => opt
                .setName('key')
                .setDescription('Key yang akan dihapus (contoh: NATEIRAHUB-ABC123-DEF456-GHI789)')
                .setRequired(true)
            ),

        new SlashCommandBuilder()
            .setName('updatescript')
            .setDescription('Update script yang sudah ada dengan file baru')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addAttachmentOption(opt => opt
                .setName('file')
                .setDescription('File script baru (.lua, .txt, .js)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('target_file')
                .setDescription('Nama file yang akan diupdate (cek dengan /listscripts)')
                .setRequired(true)
            ),

        new SlashCommandBuilder()
            .setName('listscripts')
            .setDescription('Lihat daftar file script yang tersedia')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder()
            .setName('uploadscript')
            .setDescription('Upload script baru ke server')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addAttachmentOption(opt => opt
                .setName('file')
                .setDescription('File script (.lua, .txt, .js)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('name')
                .setDescription('Nama file (opsional, default: nama file asli)')
                .setRequired(false)
            ),

        new SlashCommandBuilder()
            .setName('updatefromgithub')
            .setDescription('Update script dari GitHub repository')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption(opt => opt
                .setName('github_url')
                .setDescription('URL file GitHub (bisa raw atau blob)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('file_name')
                .setDescription('Nama file target yang akan diupdate (cek dengan /listscripts)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('github_token')
                .setDescription('GitHub Personal Access Token (opsional, untuk private repo)')
                .setRequired(false)
            ),

        new SlashCommandBuilder()
            .setName('pushtogithub')
            .setDescription('Push/update file script ke GitHub repository')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption(opt => opt
                .setName('file_name')
                .setDescription('Nama file lokal yang akan dipush (cek dengan /listscripts)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('github_repo')
                .setDescription('Format: username/repository')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('github_path')
                .setDescription('Path di GitHub (contoh: scripts/main.lua)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('github_token')
                .setDescription('GitHub token (opsional, pakai global token jika kosong)')
                .setRequired(false)
            )
            .addStringOption(opt => opt
                .setName('branch')
                .setDescription('Branch name (default: main)')
                .setRequired(false)
            )
            .addStringOption(opt => opt
                .setName('commit_message')
                .setDescription('Commit message (default: Update script)')
                .setRequired(false)
            ),

        new SlashCommandBuilder()
            .setName('setupgithub')
            .setDescription('Setup GitHub auto-push untuk script tertentu')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption(opt => opt
                .setName('file_name')
                .setDescription('Nama file yang akan di-setup auto-push')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('github_repo')
                .setDescription('Format: username/repository')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('github_path')
                .setDescription('Path di GitHub (contoh: scripts/main.lua)')
                .setRequired(true)
            )
            .addStringOption(opt => opt
                .setName('branch')
                .setDescription('Branch name (default: main)')
                .setRequired(false)
            ),

        new SlashCommandBuilder()
            .setName('resetallhwid')
            .setDescription('Reset HWID semua key atau key tertentu')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption(opt => opt
                .setName('key')
                .setDescription('Key tertentu (kosongkan untuk reset semua)')
                .setRequired(false)
            )
    ];

    await client.application.commands.set(commands);
    console.log("Slash commands registered!");
});

// =============== SATU INTERACTION HANDLER SAJA (lebih cepat) ===============
client.on('interactionCreate', async (interaction) => {
    try {
        // Slash Command: /genkey
        if (interaction.isChatInputCommand() && interaction.commandName === 'genkey') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const jumlah = interaction.options.getInteger('jumlah') || 1;
            const expire = interaction.options.getInteger('expire');
            const targetUser = interaction.options.getUser('user');

            const isPermanent = !expire;
            const batch = db.batch();
            const keys = [];

            for (let i = 0; i < jumlah; i++) {
                const key = generateKey();
                keys.push(key);
                batch.set(db.collection('generated_keys').doc(key), {
                    createdBy: interaction.user.tag,
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    expiresInDays: isPermanent ? null : expire,
                    status: 'pending'
                });
            }

            await batch.commit();

            // Buat file TXT
            const fileName = `keys_${Date.now()}.txt`;
            const filePath = `/tmp/${fileName}`;
            const fileContent = keys.join('\n');
            fs.writeFileSync(filePath, fileContent);

            const attachment = new AttachmentBuilder(filePath, { name: fileName });

            const embed = new EmbedBuilder()
                .setTitle("✅ KEYS GENERATED")
                .addFields(
                    { name: "Total Keys", value: `${keys.length}`, inline: true },
                    { name: "Type", value: isPermanent ? "**PERMANENT**" : `**${expire} Hari**`, inline: true },
                    { name: "Created By", value: interaction.user.tag, inline: true }
                )
                .setColor("#00ff00")
                .setTimestamp();

            await interaction.editReply({ embeds: [embed], files: [attachment] });

            // Kirim ke DM user jika ada
            if (targetUser) {
                targetUser.send({
                    content: `Kamu mendapat ${keys.length} key dari **${interaction.user.tag}**`,
                    embeds: [embed],
                    files: [new AttachmentBuilder(filePath, { name: fileName })]
                }).then(() => {
                    interaction.followUp({ content: `✅ Key berhasil dikirim ke DM ${targetUser.tag}`, ephemeral: true });
                }).catch(() => {
                    interaction.followUp({ content: `❌ Gagal kirim DM ke ${targetUser.tag} (DM mungkin ditutup)`, ephemeral: true });
                });
            }

            // Hapus file temp
            fs.unlinkSync(filePath);

            await logAction("KEYS GENERATED", interaction.user.tag, targetUser?.tag || "Channel", "Generate", `Jumlah: ${jumlah}, Type: ${isPermanent ? 'Permanent' : `${expire} hari`}`);
        }

        // Slash Command: /whitelist
        if (interaction.isChatInputCommand() && interaction.commandName === 'whitelist') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });
            const sub = interaction.options.getSubcommand();

            if (sub === 'add') {
                const targetUser = interaction.options.getUser('user');
                const targetTag = targetUser.tag;
                const whitelistRef = db.collection('whitelist').doc(targetUser.id);

                if ((await whitelistRef.get()).exists) {
                    return interaction.editReply({ content: `${targetTag} sudah di whitelist!` });
                }

                const newKey = generateKey();
                const batch = db.batch();

                batch.set(db.collection('keys').doc(newKey), {
                    used: false,
                    alreadyRedeem: true,
                    usedByDiscord: targetTag,
                    hwid: "",
                    usedAt: admin.firestore.FieldValue.serverTimestamp(),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    whitelisted: true
                });

                batch.set(whitelistRef, {
                    userId: targetUser.id,
                    discordTag: targetTag,
                    key: newKey,
                    addedBy: interaction.user.tag,
                    addedAt: admin.firestore.FieldValue.serverTimestamp()
                });

                await batch.commit();

                await logAction("WHITELIST + KEY", interaction.user.tag, targetTag, "Whitelist Add", `Key: ${newKey}`);

                // Auto role
                if (interaction.guild) {
                    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
                    if (member && !member.roles.cache.has(PREMIUM_ROLE_ID)) {
                        await member.roles.add(PREMIUM_ROLE_ID);
                        await logAction("ROLE DIBERIKAN", interaction.user.tag, targetTag, "Auto Role (Whitelist)");
                    }
                }

                await interaction.channel.send(`<@${targetUser.id}> You have been whitelisted! You can access the script via this message --> ${WHITELIST_SCRIPT_LINK}`);
                return interaction.editReply({ content: `Sukses whitelist ${targetTag} + role otomatis jika ada di server.` });
            }

            if (sub === 'remove') {
                const targetUser = interaction.options.getUser('user');
                const targetTag = targetUser.tag;
                const doc = await db.collection('whitelist').doc(targetUser.id).get();
                if (!doc.exists) return interaction.editReply({ content: `${targetTag} tidak di whitelist!` });

                await doc.ref.delete();
                await logAction("WHITELIST REMOVE", interaction.user.tag, targetTag, "Remove");
                return interaction.editReply({ content: `Berhasil hapus ${targetTag} dari whitelist.` });
            }

            if (sub === 'list') {
                const snapshot = await db.collection('whitelist').get();
                if (snapshot.empty) return interaction.editReply({ content: "Whitelist kosong!" });

                const list = snapshot.docs.map(doc => {
                    const d = doc.data();
                    return `• **${d.discordTag}** → \`${d.key || "No Key"}\``;
                }).join('\n');

                const embed = new EmbedBuilder()
                    .setTitle("WHITELIST LIST")
                    .setDescription(list || "Kosong")
                    .setColor("#7289da")
                    .setFooter({ text: `Total: ${snapshot.size}` })
                    .setTimestamp();

                return interaction.editReply({ embeds: [embed] });
            }
        }

        // Slash Command: /blacklist
        if (interaction.isChatInputCommand() && interaction.commandName === 'blacklist') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });
            const sub = interaction.options.getSubcommand();

            if (sub === 'add') {
                const targetUser = interaction.options.getUser('user');
                const reason = interaction.options.getString('reason') || "Tidak ada alasan";
                const targetTag = targetUser.tag;
                const blacklistRef = db.collection('blacklist').doc(targetUser.id);

                if ((await blacklistRef.get()).exists) {
                    return interaction.editReply({ content: `${targetTag} sudah di blacklist!` });
                }

                // Cari semua key milik user ini
                const keysSnapshot = await db.collection('keys')
                    .where('usedByDiscord', '==', targetTag)
                    .get();

                const batch = db.batch();
                let deletedKeys = 0;

                // Hapus semua key user
                keysSnapshot.forEach(doc => {
                    batch.delete(doc.ref);
                    deletedKeys++;
                });

                // Hapus dari whitelist jika ada
                const whitelistDoc = await db.collection('whitelist').doc(targetUser.id).get();
                if (whitelistDoc.exists) {
                    batch.delete(whitelistDoc.ref);
                }

                // Tambahkan ke blacklist
                batch.set(blacklistRef, {
                    userId: targetUser.id,
                    discordTag: targetTag,
                    reason: reason,
                    addedBy: interaction.user.tag,
                    addedAt: admin.firestore.FieldValue.serverTimestamp(),
                    keysDeleted: deletedKeys
                });

                await batch.commit();

                // Hapus role premium jika ada
                if (interaction.guild) {
                    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
                    if (member && member.roles.cache.has(PREMIUM_ROLE_ID)) {
                        await member.roles.remove(PREMIUM_ROLE_ID);
                        await logAction("ROLE DIHAPUS", interaction.user.tag, targetTag, "Blacklist (Role Removed)");
                    }
                }

                userKeyCache.delete(targetTag); // invalidate cache

                await logAction("USER BLACKLISTED", interaction.user.tag, targetTag, "Blacklist Add", `Reason: ${reason} | Keys deleted: ${deletedKeys}`);

                return interaction.editReply({
                    content: `✅ **${targetTag}** telah diblacklist!\n📊 **${deletedKeys} key** telah dihapus.\n📝 Alasan: ${reason}`
                });
            }

            if (sub === 'remove') {
                const targetUser = interaction.options.getUser('user');
                const targetTag = targetUser.tag;
                const doc = await db.collection('blacklist').doc(targetUser.id).get();

                if (!doc.exists) {
                    return interaction.editReply({ content: `${targetTag} tidak ada di blacklist!` });
                }

                await doc.ref.delete();
                await logAction("BLACKLIST REMOVE", interaction.user.tag, targetTag, "Remove from Blacklist");

                return interaction.editReply({ content: `✅ Berhasil hapus **${targetTag}** dari blacklist.` });
            }

            if (sub === 'list') {
                const snapshot = await db.collection('blacklist').get();
                if (snapshot.empty) return interaction.editReply({ content: "Blacklist kosong!" });

                const list = snapshot.docs.map(doc => {
                    const d = doc.data();
                    return `• **${d.discordTag}**\n  └ Reason: ${d.reason}\n  └ By: ${d.addedBy}\n  └ Keys deleted: ${d.keysDeleted || 0}`;
                }).join('\n\n');

                const embed = new EmbedBuilder()
                    .setTitle("⛔ BLACKLIST")
                    .setDescription(list || "Kosong")
                    .setColor("#ff0000")
                    .setFooter({ text: `Total: ${snapshot.size}` })
                    .setTimestamp();

                return interaction.editReply({ embeds: [embed] });
            }
        }

        // Slash Command: /removekey
        if (interaction.isChatInputCommand() && interaction.commandName === 'removekey') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const targetUser = interaction.options.getUser('user');
            const targetTag = targetUser.tag;

            // Hapus semua key user
            const keysSnapshot = await db.collection('keys')
                .where('usedByDiscord', '==', targetTag)
                .get();

            if (keysSnapshot.empty) {
                return interaction.editReply({ content: `**${targetTag}** tidak memiliki key aktif!` });
            }

            const batch = db.batch();
            const deletedKeys = [];
            keysSnapshot.forEach(doc => {
                deletedKeys.push(doc.id);
                batch.delete(doc.ref);
            });
            await batch.commit();

            userKeyCache.delete(targetTag); // invalidate cache

            await logAction("ALL KEYS REMOVED", interaction.user.tag, targetTag, "Remove All Keys", `Total: ${keysSnapshot.size} keys`);

            return interaction.editReply({
                content: `✅ **${keysSnapshot.size} key** milik **${targetTag}** telah dihapus semua.\n\`\`\`${deletedKeys.join('\n')}\`\`\``
            });
        }

        // Slash Command: /deletekey
        if (interaction.isChatInputCommand() && interaction.commandName === 'deletekey') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const keyToDelete = interaction.options.getString('key').trim().toUpperCase();

            // Cek di collection 'keys'
            const keyDoc = await db.collection('keys').doc(keyToDelete).get();

            if (keyDoc.exists) {
                const keyData = keyDoc.data();
                const owner = keyData.usedByDiscord || "Unknown";

                await keyDoc.ref.delete();
                userKeyCache.delete(owner); // invalidate cache

                await logAction("KEY DELETED", interaction.user.tag, owner, "Delete Key", `Key: ${keyToDelete}`);

                return interaction.editReply({
                    content: `✅ Key \`${keyToDelete}\` telah dihapus.\n👤 Pemilik sebelumnya: **${owner}**`
                });
            }

            // Cek di collection 'generated_keys' (pending)
            const pendingDoc = await db.collection('generated_keys').doc(keyToDelete).get();

            if (pendingDoc.exists) {
                const pendingData = pendingDoc.data();
                const creator = pendingData.createdBy || "Unknown";

                await pendingDoc.ref.delete();

                await logAction("PENDING KEY DELETED", interaction.user.tag, creator, "Delete Pending Key", `Key: ${keyToDelete}`);

                return interaction.editReply({
                    content: `✅ Pending key \`${keyToDelete}\` telah dihapus.\n👤 Dibuat oleh: **${creator}**`
                });
            }

            return interaction.editReply({ content: `❌ Key \`${keyToDelete}\` tidak ditemukan!` });
        }

        // Slash Command: /uploadscript
        if (interaction.isChatInputCommand() && interaction.commandName === 'uploadscript') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const attachment = interaction.options.getAttachment('file');
            const customName = interaction.options.getString('name');

            // Validasi ekstensi file
            const allowedExtensions = ['.lua', '.txt', '.js', '.luau'];
            const fileExt = path.extname(attachment.name).toLowerCase();

            if (!allowedExtensions.includes(fileExt)) {
                return interaction.editReply({
                    content: `❌ File harus berformat: ${allowedExtensions.join(', ')}\nFile kamu: ${fileExt}`
                });
            }

            // Tentukan nama file
            const fileName = customName ?
                (customName.includes('.') ? customName : `${customName}${fileExt}`) :
                attachment.name;

            const filePath = path.join(SCRIPTS_DIR, fileName);

            try {
                // Download file dari Discord
                const response = await axios.get(attachment.url, { responseType: 'arraybuffer' });
                fs.writeFileSync(filePath, response.data);

                // Simpan metadata ke Firestore
                await db.collection('scripts').doc(fileName).set({
                    fileName: fileName,
                    uploadedBy: interaction.user.tag,
                    uploadedAt: admin.firestore.FieldValue.serverTimestamp(),
                    fileSize: attachment.size,
                    originalUrl: attachment.url,
                    source: 'upload'
                });

                await logAction("SCRIPT UPLOADED", interaction.user.tag, fileName, "Upload Script", `Size: ${(attachment.size / 1024).toFixed(2)} KB`);

                return interaction.editReply({
                    content: `✅ Script **${fileName}** berhasil diupload!\n📊 Size: ${(attachment.size / 1024).toFixed(2)} KB\n📁 Path: \`${filePath}\``
                });
            } catch (error) {
                console.error('Upload error:', error);
                return interaction.editReply({ content: `❌ Gagal upload script: ${error.message}` });
            }
        }

        // Slash Command: /updatescript
        if (interaction.isChatInputCommand() && interaction.commandName === 'updatescript') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const attachment = interaction.options.getAttachment('file');
            const targetFile = interaction.options.getString('target_file');

            // Validasi ekstensi file
            const allowedExtensions = ['.lua', '.txt', '.js', '.luau'];
            const fileExt = path.extname(attachment.name).toLowerCase();

            if (!allowedExtensions.includes(fileExt)) {
                return interaction.editReply({
                    content: `❌ File harus berformat: ${allowedExtensions.join(', ')}\nFile kamu: ${fileExt}`
                });
            }

            const filePath = path.join(SCRIPTS_DIR, targetFile);

            // Cek apakah target file ada
            if (!fs.existsSync(filePath)) {
                return interaction.editReply({
                    content: `❌ File **${targetFile}** tidak ditemukan!\n\nGunakan \`/listscripts\` untuk melihat file yang tersedia.`
                });
            }

            try {
                // Backup file lama
                const backupPath = path.join(SCRIPTS_DIR, `${targetFile}.backup`);
                fs.copyFileSync(filePath, backupPath);

                // Download dan replace file
                const response = await axios.get(attachment.url, { responseType: 'arraybuffer' });
                fs.writeFileSync(filePath, response.data);

                // Update metadata di Firestore
                const scriptMetadata = await db.collection('scripts').doc(targetFile).get();
                const scriptData = scriptMetadata.exists ? scriptMetadata.data() : {};

                await db.collection('scripts').doc(targetFile).set({
                    fileName: targetFile,
                    updatedBy: interaction.user.tag,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    fileSize: attachment.size,
                    originalUrl: attachment.url,
                    source: 'update'
                }, { merge: true });

                await logAction("SCRIPT UPDATED", interaction.user.tag, targetFile, "Update Script", `Size: ${(attachment.size / 1024).toFixed(2)} KB`);

                // Hapus backup setelah sukses
                fs.unlinkSync(backupPath);

                let responseMessage = `✅ Script **${targetFile}** berhasil diupdate!\n📊 Size: ${(attachment.size / 1024).toFixed(2)} KB\n📁 Path: \`${filePath}\`\n\n`;

                // Auto push ke GitHub jika ada config
                if (scriptData.githubRepo && scriptData.githubPath) {
                    if (!GITHUB_TOKEN) {
                        responseMessage += `\n⚠️ **GitHub token belum di-set!**\nTambahkan \`GITHUB_TOKEN\` di file \`.env\``;
                        return interaction.editReply({ content: responseMessage });
                    }

                    try {
                        // Baca file content yang baru
                        const fileContent = fs.readFileSync(filePath);
                        const base64Content = fileContent.toString('base64');

                        const branch = scriptData.githubBranch || 'main';
                        const apiUrl = `https://api.github.com/repos/${scriptData.githubRepo}/contents/${scriptData.githubPath}`;

                        const headers = {
                            'Authorization': `token ${GITHUB_TOKEN}`,
                            'Accept': 'application/vnd.github.v3+json',
                            'Content-Type': 'application/json'
                        };

                        // Get current file SHA
                        let fileSha = null;
                        try {
                            const checkResponse = await axios.get(apiUrl, {
                                headers: headers,
                                params: { ref: branch }
                            });
                            fileSha = checkResponse.data.sha;
                        } catch (err) {
                            if (err.response?.status !== 404) throw err;
                        }

                        const requestBody = {
                            message: `Update ${targetFile} via NateiraHub Bot by ${interaction.user.tag}`,
                            content: base64Content,
                            branch: branch
                        };

                        if (fileSha) {
                            requestBody.sha = fileSha;
                        }

                        // Push ke GitHub
                        const githubResponse = await axios.put(apiUrl, requestBody, { headers: headers });

                        await db.collection('scripts').doc(targetFile).update({
                            lastPushAt: admin.firestore.FieldValue.serverTimestamp(),
                            lastCommitSha: githubResponse.data.commit.sha
                        });

                        await logAction("AUTO PUSHED TO GITHUB", interaction.user.tag, targetFile, "Auto Push", `Repo: ${scriptData.githubRepo}`);

                        const githubUrl = `https://github.com/${scriptData.githubRepo}/blob/${branch}/${scriptData.githubPath}`;
                        responseMessage += `\n🔄 **Auto-pushed to GitHub:**\n`;
                        responseMessage += `📦 Repo: \`${scriptData.githubRepo}\`\n`;
                        responseMessage += `📁 Path: \`${scriptData.githubPath}\`\n`;
                        responseMessage += `🔗 URL: ${githubUrl}\n`;
                        responseMessage += `🔐 SHA: \`${githubResponse.data.commit.sha.substring(0, 7)}\``;

                    } catch (githubError) {
                        console.error('Auto GitHub push error:', githubError);
                        responseMessage += `\n⚠️ **GitHub auto-push failed:**\n${githubError.message}\n\nFile lokal sudah terupdate, tapi gagal push ke GitHub.`;
                    }
                } else {
                    responseMessage += `\nℹ️ *Tidak ada GitHub config. Gunakan \`/setupgithub\` untuk auto-push.*`;
                }

                return interaction.editReply({ content: responseMessage });

            } catch (error) {
                console.error('Update script error:', error);
                return interaction.editReply({ content: `❌ Gagal update script: ${error.message}` });
            }
        }

        // Slash Command: /updatefromgithub
        if (interaction.isChatInputCommand() && interaction.commandName === 'updatefromgithub') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const githubUrl = interaction.options.getString('github_url');
            const fileName = interaction.options.getString('file_name');
            const githubToken = interaction.options.getString('github_token');

            // Validasi URL GitHub
            if (!githubUrl.includes('github.com')) {
                return interaction.editReply({
                    content: `❌ URL harus dari GitHub!\n\n**Contoh:**\n• https://github.com/user/repo/blob/main/script.lua\n• https://raw.githubusercontent.com/user/repo/main/script.lua`
                });
            }

            // Convert GitHub URL to raw if needed
            let rawUrl = githubUrl;
            if (githubUrl.includes('github.com') && !githubUrl.includes('raw.githubusercontent.com')) {
                rawUrl = githubUrl
                    .replace('github.com', 'raw.githubusercontent.com')
                    .replace('/blob/', '/');
            }

            const filePath = path.join(SCRIPTS_DIR, fileName);

            // Cek apakah target file ada
            if (!fs.existsSync(filePath)) {
                return interaction.editReply({
                    content: `❌ File **${fileName}** tidak ditemukan!\n\nGunakan \`/listscripts\` untuk melihat file yang tersedia.`
                });
            }

            try {
                // Setup headers untuk GitHub API (jika ada token)
                const headers = {};
                if (githubToken) {
                    headers['Authorization'] = `token ${githubToken}`;
                }

                // Backup file lama
                const backupPath = path.join(SCRIPTS_DIR, `${fileName}.backup`);
                fs.copyFileSync(filePath, backupPath);

                // Download dari GitHub
                const response = await axios.get(rawUrl, {
                    responseType: 'arraybuffer',
                    headers: headers
                });

                fs.writeFileSync(filePath, response.data);

                // Update metadata di Firestore
                await db.collection('scripts').doc(fileName).set({
                    fileName: fileName,
                    updatedBy: interaction.user.tag,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    fileSize: response.data.length,
                    githubUrl: rawUrl,
                    source: 'github'
                }, { merge: true });

                await logAction("SCRIPT UPDATED FROM GITHUB", interaction.user.tag, fileName, "Update from GitHub", `URL: ${rawUrl.substring(0, 50)}...`);

                // Hapus backup setelah sukses
                fs.unlinkSync(backupPath);

                return interaction.editReply({
                    content: `✅ Script **${fileName}** berhasil diupdate dari GitHub!\n📊 Size: ${(response.data.length / 1024).toFixed(2)} KB\n🔗 Source: ${rawUrl}\n📁 Path: \`${filePath}\`\n\n⚠️ File lama sudah ditimpa!`
                });
            } catch (error) {
                console.error('GitHub update error:', error);

                let errorMsg = `❌ Gagal update dari GitHub: ${error.message}\n\n`;

                if (error.response?.status === 404) {
                    errorMsg += `**Possible issues:**\n• File tidak ditemukan di GitHub\n• Repository private (butuh token)\n• URL salah`;
                } else if (error.response?.status === 401) {
                    errorMsg += `**Possible issues:**\n• GitHub token invalid atau expired\n• Private repo tanpa token`;
                } else {
                    errorMsg += `**Pastikan:**\n• URL benar dan accessible\n• File ada di GitHub\n• Jika private repo, gunakan GitHub token`;
                }

                return interaction.editReply({ content: errorMsg });
            }
        }

        // Slash Command: /setupgithub
        if (interaction.isChatInputCommand() && interaction.commandName === 'setupgithub') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const fileName = interaction.options.getString('file_name');
            const githubRepo = interaction.options.getString('github_repo');
            const githubPath = interaction.options.getString('github_path');
            const branch = interaction.options.getString('branch') || 'main';

            const filePath = path.join(SCRIPTS_DIR, fileName);

            // Cek apakah file exists
            if (!fs.existsSync(filePath)) {
                return interaction.editReply({
                    content: `❌ File **${fileName}** tidak ditemukan!\n\nGunakan \`/listscripts\` untuk melihat file yang tersedia.`
                });
            }

            // Check if GitHub token is set
            if (!GITHUB_TOKEN) {
                return interaction.editReply({
                    content: `❌ GitHub token belum di-set di environment!\n\nTambahkan \`GITHUB_TOKEN=your_token\` di file \`.env\``
                });
            }

            try {
                // Test GitHub connection
                const testUrl = `https://api.github.com/repos/${githubRepo}`;
                await axios.get(testUrl, {
                    headers: {
                        'Authorization': `token ${GITHUB_TOKEN}`,
                        'Accept': 'application/vnd.github.v3+json'
                    }
                });

                // Save script-specific GitHub config
                await db.collection('scripts').doc(fileName).set({
                    githubRepo: githubRepo,
                    githubPath: githubPath,
                    githubBranch: branch,
                    autoPushEnabled: true,
                    setupBy: interaction.user.tag,
                    setupAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                await logAction("GITHUB SETUP", interaction.user.tag, fileName, "Setup Auto-Push", `Repo: ${githubRepo}`);

                return interaction.editReply({
                    content: `✅ GitHub auto-push berhasil di-setup untuk **${fileName}**!\n\n` +
                        `📦 Repository: \`${githubRepo}\`\n` +
                        `📁 Path: \`${githubPath}\`\n` +
                        `🌿 Branch: \`${branch}\`\n\n` +
                        `🔄 Setiap kali kamu update file ini dengan \`/updatescript\`, bot akan otomatis push ke GitHub!`
                });

            } catch (error) {
                console.error('GitHub setup error:', error);

                let errorMsg = `❌ Gagal setup GitHub!\n\n`;

                if (error.response?.status === 401) {
                    errorMsg += `**Error: Unauthorized**\n• Token invalid atau expired\n• Update token di \`.env\``;
                } else if (error.response?.status === 404) {
                    errorMsg += `**Error: Repository tidak ditemukan**\n• Format: username/repository\n• Pastikan repository exists`;
                } else {
                    errorMsg += `**Error:** ${error.message}`;
                }

                return interaction.editReply({ content: errorMsg });
            }
        }

        // Slash Command: /pushtogithub
        if (interaction.isChatInputCommand() && interaction.commandName === 'pushtogithub') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            const fileName = interaction.options.getString('file_name');
            const githubRepo = interaction.options.getString('github_repo');
            const githubPath = interaction.options.getString('github_path');
            let githubToken = interaction.options.getString('github_token');
            const branch = interaction.options.getString('branch') || 'main';
            const commitMessage = interaction.options.getString('commit_message') || 'Update script via NateiraHub Bot';

            // If no token provided, use constant token
            if (!githubToken) {
                if (!GITHUB_TOKEN) {
                    return interaction.editReply({
                        content: `❌ GitHub token belum di-set!\n\nTambahkan \`GITHUB_TOKEN\` di file \`.env\` atau masukkan token di command ini.`
                    });
                }
                githubToken = GITHUB_TOKEN;
            }

            const filePath = path.join(SCRIPTS_DIR, fileName);

            // Cek apakah file exists
            if (!fs.existsSync(filePath)) {
                return interaction.editReply({
                    content: `❌ File **${fileName}** tidak ditemukan!\n\nGunakan \`/listscripts\` untuk melihat file yang tersedia.`
                });
            }

            try {
                // Baca file content
                const fileContent = fs.readFileSync(filePath);
                const base64Content = fileContent.toString('base64');

                // GitHub API endpoint
                const apiUrl = `https://api.github.com/repos/${githubRepo}/contents/${githubPath}`;

                // Headers untuk GitHub API
                const headers = {
                    'Authorization': `token ${githubToken}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'Content-Type': 'application/json'
                };

                // Cek apakah file sudah ada di GitHub (untuk mendapatkan SHA)
                let fileSha = null;
                try {
                    const checkResponse = await axios.get(apiUrl, {
                        headers: headers,
                        params: { ref: branch }
                    });
                    fileSha = checkResponse.data.sha;
                } catch (err) {
                    // File belum ada, akan dibuat baru
                    if (err.response?.status !== 404) {
                        throw err;
                    }
                }

                // Prepare request body
                const requestBody = {
                    message: commitMessage,
                    content: base64Content,
                    branch: branch
                };

                // Jika file sudah ada, tambahkan SHA untuk update
                if (fileSha) {
                    requestBody.sha = fileSha;
                }

                // Push ke GitHub
                const response = await axios.put(apiUrl, requestBody, { headers: headers });

                // Update metadata di Firestore
                await db.collection('scripts').doc(fileName).set({
                    fileName: fileName,
                    pushedToGithub: true,
                    lastPushBy: interaction.user.tag,
                    lastPushAt: admin.firestore.FieldValue.serverTimestamp(),
                    githubRepo: githubRepo,
                    githubPath: githubPath,
                    githubBranch: branch,
                    lastCommitSha: response.data.commit.sha
                }, { merge: true });

                await logAction("PUSHED TO GITHUB", interaction.user.tag, fileName, "Push to GitHub", `Repo: ${githubRepo} | Path: ${githubPath}`);

                const actionType = fileSha ? "updated" : "created";
                const githubUrl = `https://github.com/${githubRepo}/blob/${branch}/${githubPath}`;

                return interaction.editReply({
                    content: `✅ Script **${fileName}** berhasil di-push ke GitHub!\n\n` +
                        `📦 Repository: \`${githubRepo}\`\n` +
                        `📁 Path: \`${githubPath}\`\n` +
                        `🌿 Branch: \`${branch}\`\n` +
                        `📝 Commit: ${commitMessage}\n` +
                        `🔗 URL: ${githubUrl}\n` +
                        `✨ Status: File ${actionType}\n` +
                        `🔐 SHA: \`${response.data.commit.sha.substring(0, 7)}\``
                });

            } catch (error) {
                console.error('GitHub push error:', error);

                let errorMsg = `❌ Gagal push ke GitHub!\n\n`;

                if (error.response?.status === 401) {
                    errorMsg += `**Error: Unauthorized**\n• GitHub token invalid atau expired\n• Token tidak punya akses ke repository`;
                } else if (error.response?.status === 404) {
                    errorMsg += `**Error: Not Found**\n• Repository tidak ditemukan\n• Format salah (harus: username/repository)`;
                } else if (error.response?.status === 422) {
                    errorMsg += `**Error: Validation Failed**\n• Branch tidak ada\n• Path invalid\n• Content error`;
                } else {
                    errorMsg += `**Error:** ${error.message}\n\n`;
                    if (error.response?.data?.message) {
                        errorMsg += `**GitHub says:** ${error.response.data.message}`;
                    }
                }

                return interaction.editReply({ content: errorMsg });
            }
        }

        // Slash Command: /listscripts
        if (interaction.isChatInputCommand() && interaction.commandName === 'listscripts') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            try {
                const files = fs.readdirSync(SCRIPTS_DIR);

                if (files.length === 0) {
                    return interaction.editReply({ content: "📂 Belum ada script yang diupload!" });
                }

                const scriptsSnapshot = await db.collection('scripts').get();
                const scriptsData = {};
                scriptsSnapshot.forEach(doc => {
                    scriptsData[doc.id] = doc.data();
                });

                const scriptList = files.map(file => {
                    const filePath = path.join(SCRIPTS_DIR, file);
                    const stats = fs.statSync(filePath);
                    const metadata = scriptsData[file] || {};

                    const size = (stats.size / 1024).toFixed(2);
                    const uploadedBy = metadata.uploadedBy || metadata.updatedBy || 'Unknown';
                    const source = metadata.source || 'unknown';
                    const sourceIcon = source === 'update' ? '🔄' : source === 'upload' ? '📤' : '❓';

                    return `${sourceIcon} **${file}**\n  └ Size: ${size} KB | By: ${uploadedBy}`;
                }).join('\n\n');

                const embed = new EmbedBuilder()
                    .setTitle("📁 SCRIPT FILES")
                    .setDescription(scriptList)
                    .setColor("#00ff00")
                    .setFooter({ text: `Total: ${files.length} files` })
                    .setTimestamp();

                return interaction.editReply({ embeds: [embed] });
            } catch (error) {
                console.error('List scripts error:', error);
                return interaction.editReply({ content: `❌ Error: ${error.message}` });
            }
        }

        // Slash Command: /resetallhwid
        if (interaction.isChatInputCommand() && interaction.commandName === 'resetallhwid') {
            if (!interaction.member.roles.cache.has(STAFF_ROLE_ID)) {
                return interaction.reply({ content: "Hanya staff dengan role khusus!", ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });
            const specificKey = interaction.options.getString('key');

            if (specificKey) {
                // Reset key tertentu
                const keyDoc = await db.collection('keys').doc(specificKey).get();
                if (!keyDoc.exists) {
                    return interaction.editReply({ content: `Key \`${specificKey}\` tidak ditemukan!` });
                }

                await db.collection('keys').doc(specificKey).update({ hwid: "", used: false });
                await logAction("HWID RESET", interaction.user.tag, specificKey, "Reset Single Key");
                return interaction.editReply({ content: `✅ HWID untuk key \`${specificKey}\` telah direset.` });
            } else {
                // Reset semua key
                const snapshot = await db.collection('keys').get();
                if (snapshot.empty) {
                    return interaction.editReply({ content: "Tidak ada key untuk direset!" });
                }

                const batch = db.batch();
                snapshot.docs.forEach(doc => {
                    batch.update(doc.ref, { hwid: "", used: false });
                });

                await batch.commit();
                await logAction("HWID RESET ALL", interaction.user.tag, "All Keys", "Reset All", `Total: ${snapshot.size} keys`);
                return interaction.editReply({ content: `✅ HWID untuk **${snapshot.size} keys** telah direset semua!` });
            }
        }

        // Button / Modal / Select Menu
        if (interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu()) {
            const userId = interaction.user.id;
            const discordTag = interaction.user.tag;

            // Cooldown 5 detik per user
            const now = Date.now();
            const userCooldown = cooldowns.get(userId);
            if (userCooldown && now < userCooldown) {
                return interaction.reply({ content: `Tunggu ${Math.ceil((userCooldown - now) / 1000)} detik sebelum pakai lagi!`, ephemeral: true });
            }
            cooldowns.set(userId, now + 5000);


            // Redeem Modal Show
            if (interaction.customId === "redeem_modal") {
                const modal = new ModalBuilder()
                    .setCustomId("redeem_submit")
                    .setTitle("Redeem Key");

                const input = new TextInputBuilder()
                    .setCustomId("key_input")
                    .setLabel("Masukkan Key")
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder("NATEIRAHUB-ABCDEF-123456")
                    .setRequired(true);

                modal.addComponents(new ActionRowBuilder().addComponents(input));
                return interaction.showModal(modal);
            }

            // Redeem Submit
            if (interaction.customId === "redeem_submit") {
                await interaction.deferReply({ ephemeral: true });
                const inputKey = interaction.fields.getTextInputValue('key_input').trim().toUpperCase();

                // Check if user is blacklisted
                const blacklistDoc = await db.collection('blacklist').doc(userId).get();
                if (blacklistDoc.exists) {
                    const blacklistData = blacklistDoc.data();
                    return interaction.editReply({
                        content: `❌ Kamu telah diblacklist!\n📝 Alasan: ${blacklistData.reason}\n⛔ Kamu tidak bisa redeem key.`
                    });
                }

                if (!inputKey.startsWith(KEY_PREFIX + "-")) {
                    return interaction.editReply({ content: "Format key salah! Harus NATEIRAHUB-XXXXXX-XXXXXX-XXXXXX" });
                }

                const activeDoc = await db.collection('keys').doc(inputKey).get();
                if (activeDoc.exists) {
                    return interaction.editReply({ content: `Key sudah dipakai oleh **${activeDoc.data().usedByDiscord || "Unknown"}**!` });
                }

                const pendingDoc = await db.collection('generated_keys').doc(inputKey).get();
                if (!pendingDoc.exists) {
                    return interaction.editReply({ content: "Key tidak valid atau sudah kadaluarsa!" });
                }

                const pendingData = pendingDoc.data();

                const batch = db.batch();
                batch.set(db.collection('keys').doc(inputKey), {
                    used: false,
                    alreadyRedeem: true,
                    usedByDiscord: discordTag,
                    hwid: "",
                    usedAt: admin.firestore.FieldValue.serverTimestamp(),
                    createdAt: admin.firestore.FieldValue.serverTimestamp()
                });
                batch.delete(pendingDoc.ref);
                await batch.commit();

                await logAction("KEY REDEEMED", discordTag, inputKey, "Redeem");

                // Auto role
                if (interaction.guild) {
                    const member = await interaction.guild.members.fetch(userId).catch(() => null);
                    if (member && !member.roles.cache.has(PREMIUM_ROLE_ID)) {
                        await member.roles.add(PREMIUM_ROLE_ID);
                        await logAction("ROLE DIBERIKAN", discordTag, "Premium", "Auto Redeem");
                    }
                }

                userKeyCache.delete(discordTag); // invalidate cache
                return interaction.editReply({
                    content: `✅ Key \`${inputKey}\` berhasil diredeem!\n🎉 Kamu sekarang bisa pakai semua fitur panel.\n🎖️ Role Premium otomatis diberikan jika kamu di server.`
                });
            }

            // Get Role
            if (interaction.customId === "getrole_start") {
                await interaction.deferReply({ ephemeral: true });
                if (!interaction.guild) return interaction.editReply({ content: "Fitur ini hanya bisa dipakai di server." });
                const keys = await getUserActiveKeys(discordTag);
                if (keys.length === 0) return interaction.editReply({ content: "Kamu belum punya key aktif!" });

                const member = await interaction.guild.members.fetch(userId).catch(() => null);
                if (!member) return interaction.editReply({ content: "Gagal menemukan member di server." });
                if (member.roles.cache.has(PREMIUM_ROLE_ID)) {
                    return interaction.editReply({ content: "Kamu sudah punya role Premium!" });
                }

                await member.roles.add(PREMIUM_ROLE_ID);
                await logAction("ROLE DIBERIKAN", discordTag, "Premium", "Manual Get Role");
                return interaction.editReply({ content: "✅ Role Premium berhasil diberikan!" });
            }

            // Get Script
            if (interaction.customId === "getscript_start") {
                await interaction.deferReply({ ephemeral: true });
                const keys = await getUserActiveKeys(discordTag);
                if (keys.length === 0) return interaction.editReply({ content: "Kamu belum punya key aktif!" });

                if (keys.length === 1) {
                    const script = `_G.script_key = "${keys[0]}"\nloadstring(game:HttpGet("${SCRIPT_URL}"))()`;
                    await logAction("SCRIPT DIAMBIL", discordTag, keys[0], "Get Script");
                    return interaction.editReply({ content: "**Script:**\n```lua\n" + script + "\n```" });
                }

                const select = new StringSelectMenuBuilder()
                    .setCustomId("getscript_select")
                    .setPlaceholder("Pilih key")
                    .addOptions(keys.map(k => ({ label: k.substring(0, 25), value: k })));

                return interaction.editReply({
                    content: "Kamu punya beberapa key. Pilih satu untuk script:",
                    components: [new ActionRowBuilder().addComponents(select)]
                });
            }

            if (interaction.customId === "getscript_select") {
                await interaction.deferReply({ ephemeral: true });
                const key = interaction.values[0];
                const script = `_G.script_key = "${key}"\nloadstring(game:HttpGet("${SCRIPT_URL}"))()`;
                await logAction("SCRIPT DIAMBIL", discordTag, key, "Get Script (Select)");
                return interaction.editReply({
                    content: "**Script:**\n```lua\n" + script + "\n```",
                    components: []
                });
            }

            // Reset HWID
            if (interaction.customId === "reset_start") {
                await interaction.deferReply({ ephemeral: true });
                const keys = await getUserActiveKeys(discordTag);
                if (keys.length === 0) return interaction.editReply({ content: "Kamu belum punya key aktif!" });

                if (keys.length === 1) {
                    await db.collection('keys').doc(keys[0]).update({ hwid: "", used: false });
                    await logAction("HWID RESET", discordTag, keys[0], "Reset HWID");
                    return interaction.editReply({ content: `✅ HWID untuk key \`${keys[0]}\` telah direset.` });
                }

                const select = new StringSelectMenuBuilder()
                    .setCustomId("reset_select_key")
                    .setPlaceholder("Pilih key untuk reset")
                    .addOptions(keys.map(k => ({ label: k.substring(0, 25), value: k })));

                return interaction.editReply({
                    content: "Pilih key yang ingin direset HWID-nya:",
                    components: [new ActionRowBuilder().addComponents(select)]
                });
            }

            if (interaction.customId === "reset_select_key") {
                await interaction.deferReply({ ephemeral: true });
                const key = interaction.values[0];
                await db.collection('keys').doc(key).update({ hwid: "", used: false });
                await logAction("HWID RESET", discordTag, key, "Reset HWID (Select)");
                return interaction.editReply({ content: `✅ HWID untuk key \`${key}\` telah direset.`, components: [] });
            }
        }
    } catch (error) {
        console.error("Interaction error:", error);
        await safeReply(interaction, { content: "Terjadi error internal.", ephemeral: true });
    }
});

// =============== MESSAGE COMMANDS (tetap cepat) ===============
client.on('messageCreate', async (msg) => {
    if (msg.author.bot || !msg.content.startsWith(PREFIX)) return;

    try {
        const args = msg.content.slice(PREFIX.length).trim().split(/ +/);
        const cmd = args.shift()?.toLowerCase();

        if (!msg.member?.roles.cache.has(STAFF_ROLE_ID)) {
            return msg.reply("Hanya staff dengan role khusus!");
        }

        if (cmd === "panel") {
            const embed = new EmbedBuilder()
                .setTitle("NateiraHub Premium Panel")
                .setDescription("This panel is for the project: NateiraHub \n\nIf you're a buyer, click on the buttons below to redeem your key, get the script or get your role")
                .setColor("#7289da")
                .setThumbnail(client.user.displayAvatarURL())
                .setTimestamp();

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId("redeem_modal").setLabel("🔓Redeem Key").setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId("reset_start").setLabel("🔄️Reset HWID").setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId("getscript_start").setLabel("📜Get Script").setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId("getrole_start").setLabel("🎖️Get Role").setStyle(ButtonStyle.Danger)
            );

            const panelMsg = await msg.channel.send({ embeds: [embed], components: [row] });
            latestPanelMessageId = panelMsg.id;
            latestPanelChannelId = msg.channel.id;

            const confirm = await msg.reply("✅ Panel berhasil dibuat!");
            setTimeout(() => confirm.delete().catch(() => { }), 5000);
            return;
        }

        if (cmd === "listpending") {
            const snapshot = await db.collection('generated_keys').get();
            if (snapshot.empty) return msg.reply("Tidak ada key pending.");

            const list = snapshot.docs.map(doc => {
                const d = doc.data();
                const type = d.expiresInDays == null ? "Permanent" : `${d.expiresInDays} hari`;
                return `${doc.id} - oleh ${d.createdBy} (${type})`;
            }).join("\n");

            return msg.reply({ content: "**Pending Keys:**\n```" + list + "```" });
        }
    } catch (err) {
        console.error('Message handler error:', err);
        msg.reply('Terjadi error internal.').catch(() => { });
    }
});

if (!process.env.TOKEN) {
    console.error('Missing TOKEN in environment. Bot will not login.');
} else {
    client.login(process.env.TOKEN).catch(err => console.error('Login error:', err));
}