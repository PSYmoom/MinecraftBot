const DISCORD_MESSAGE_LIMIT = 2000;
const DEFAULT_TRUNCATE_SUFFIX = '\n…(truncated)';

export function truncateForDiscord(msg, limit = DISCORD_MESSAGE_LIMIT, suffix = DEFAULT_TRUNCATE_SUFFIX) {
    if (msg.length <= limit) return msg;
    return msg.slice(0, limit - suffix.length) + suffix;
}

/**
 * @param {{configs: Array<{name: string, type: string, port: number}>, portGroups: Map<number, string[]>}} result
 * @returns {string} The "Loaded servers" block, grouped by port with inline conflict warnings.
 */
export function formatLoadedServersSection({ configs, portGroups }) {
    if (configs.length === 0) return 'No servers loaded.';

    const configByName = new Map(configs.map(c => [c.name, c]));
    const sortedPorts = [...portGroups.keys()].sort((a, b) => a - b);
    const lines = [`**Loaded servers (${configs.length}):**`];

    for (const port of sortedPorts) {
        const names = portGroups.get(port);
        const conflictNote = names.length > 1
            ? ` ⚠️ shared by ${names.length} servers — only run one at a time`
            : '';
        lines.push(`Port ${port}${conflictNote}:`);
        for (const name of names) {
            lines.push(`  • ${name} [${configByName.get(name).type}]`);
        }
    }
    return lines.join('\n');
}

/**
 * @param {Array<{name: string, reason: string}>} skipped
 * @returns {string|null} A "⚠️ Skipped folders" block, or null if nothing to show.
 */
export function formatSkippedSection(skipped) {
    if (!skipped?.length) return null;
    const lines = [`⚠️ **Skipped folders (${skipped.length}):**`];
    for (const { name, reason } of skipped) {
        lines.push(`  • ${name} — ${reason}`);
    }
    return lines.join('\n');
}
