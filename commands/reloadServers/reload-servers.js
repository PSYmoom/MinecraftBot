import { SlashCommandBuilder } from 'discord.js';

import { reloadRegistry } from '../../utility/server-registry.js';
import {
    formatLoadedServersSection,
    formatSkippedSection,
    truncateForDiscord,
} from '../../utility/discord-format.js';

// Toggle to enforce ADMIN_ROLE_NAME checking
export const requireAdminRole = true;

// Command definition
export function createData(requiredMemberPermissions = null) {
    return new SlashCommandBuilder()
        .setName('reload-servers')
        .setDescription('Re-scan MC_SERVERS_ROOT for new or removed server folders')
        .setDefaultMemberPermissions(requiredMemberPermissions);
}

// Function executed by listener
export async function execute(interaction) {
    const result = reloadRegistry();
    const { added, removed, orphaned, skipped, rootMissing } = result;

    const sections = [];
    const header = ['Registry reloaded.'];

    if (rootMissing) {
        header.push('⚠️ `MC_SERVERS_ROOT` is not set or does not exist. No servers discovered.');
    }
    header.push(added.length ? `Added: ${added.join(', ')}` : 'Added: (none)');
    header.push(removed.length ? `Removed: ${removed.join(', ')}` : 'Removed: (none)');
    if (orphaned.length) {
        header.push(`Orphaned (still running but folder missing): ${orphaned.join(', ')}`);
    }
    sections.push(header.join('\n'));

    if (!rootMissing) {
        sections.push(formatLoadedServersSection(result));
    }

    const skippedSection = formatSkippedSection(skipped);
    if (skippedSection) sections.push(skippedSection);

    await interaction.reply(truncateForDiscord(sections.join('\n\n')));
}
