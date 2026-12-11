/**
 * Sends a Minecraft server update to Discord.
 * Follows up on the interaction when one is given. Falls back to the DISCORD_STATUS_CHANNEL_ID
 * channel when there is no interaction or the follow-up fails (its token expires after 15 minutes).
 * Never throws, so a failed message can't change the server's state.
 *
 * @param {import('discord.js').Client} client - The Discord client instance
 * @param {object} options
 * @param {string} options.content - The message to send
 * @param {import('discord.js').Interaction} [options.interaction] - The command interaction to follow up on
 * @param {import('discord.js').User} [options.mentionUser] - User to ping
 * @param {import('discord.js').Role} [options.mentionRole] - Role to ping
 */
export async function notify(client, { content, interaction = null, mentionUser = null, mentionRole = null }) {
    const mentions = [mentionUser, mentionRole].filter(Boolean);
    const message = {
        content: [...mentions, content].join(' '),
        // Only ping the user/role passed in, never anything else in the content
        allowedMentions: {
            users: mentionUser ? [mentionUser.id] : [],
            roles: mentionRole ? [mentionRole.id] : [],
        },
    };

    if (interaction) {
        try {
            await interaction.followUp(message);
            return;
        } catch (error) {
            console.error('Follow-up failed, posting to the status channel instead:', error.message);
        }
    }

    try {
        const channel = await client.channels.fetch(process.env.DISCORD_STATUS_CHANNEL_ID);
        await channel.send(message);
    } catch (error) {
        console.error(`Could not post to the status channel: "${content}"`, error.message);
    }
}

/**
 * Finds the MINECRAFT_ROLE_NAME role in the bot's guild.
 *
 * @param {import('discord.js').Client} client - The Discord client instance
 * @returns {import('discord.js').Role | undefined} - The role, or undefined if not found
 */
export function findMinecraftRole(client) {
    const guild = client.guilds.cache.get(process.env.DISCORD_GUILD_ID);
    return guild?.roles.cache.find(r => r.name == process.env.MINECRAFT_ROLE_NAME);
}
