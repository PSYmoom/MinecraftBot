import { Events, MessageFlags } from 'discord.js';

import { handleCommandError } from './handle-command-error.js';

export function registerExecuteCommands(client) {
    client.on(Events.InteractionCreate, async (interaction) => {
        if (!interaction.isChatInputCommand()) return;
        const command = interaction.client.commands.get(interaction.commandName);

        if (!command) {
            console.error(`No command matching ${interaction.commandName} was found.`);
            return;
        }

        // Discord can only restrict commands by permission, not by role, so check the roles here
        const requiredRoles = [];
        if (command.requireAdminRole) requiredRoles.push(process.env.ADMIN_ROLE_NAME);
        if (command.requireMinecraftRole) requiredRoles.push(process.env.MINECRAFT_ROLE_NAME);

        const missingRole = requiredRoles.find(roleName => !hasRole(interaction.member, roleName));
        if (missingRole !== undefined) {
            await interaction.reply({
                content: `You need the **${missingRole}** role to use this command.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        try {
            await command.execute(interaction);
        } catch (error) {
            handleCommandError(error, interaction);
        }
    });
}

function hasRole(member, roleName) {
    return member.roles.cache.some(r => r.name == roleName);
}