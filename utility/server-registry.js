import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'process';

import { MinecraftServer } from './minecraft-server.js';
import { setAggregatePresence } from './change-status.js';
import { formatLoadedServersSection, formatSkippedSection, truncateForDiscord } from './discord-format.js';

const registry = new Map();
let botUser = null;

/**
 * Scans MC_SERVERS_ROOT and returns a structured discovery result.
 *
 * Note: this function does not log or warn. Callers (initServerRegistry,
 * reloadRegistry) decide how to surface the results in console and Discord.
 *
 * @returns {{
 *   configs: Array<{name: string, location: string, scriptName: string, port: number, type: 'vanilla'|'modded'}>,
 *   skipped: Array<{name: string, reason: string}>,
 *   portGroups: Map<number, string[]>,
 *   rootMissing: boolean
 * }}
 */
export function discoverServers() {
    const root = process.env.MC_SERVERS_ROOT;
    if (!root || !existsSync(root)) {
        return { configs: [], skipped: [], portGroups: new Map(), rootMissing: true };
    }

    const isWindows = process.platform === 'win32';
    const scriptFile = isWindows ? 'server_start.bat' : 'server_start.sh';
    const scriptInvocation = isWindows ? 'server_start.bat' : './server_start.sh';

    const configs = [];
    const skipped = [];
    const portGroups = new Map();

    for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;

        const location = join(root, entry.name);
        if (!existsSync(join(location, scriptFile))) {
            skipped.push({ name: entry.name, reason: `no ${scriptFile} found` });
            continue;
        }

        const port = readServerPort(location);
        const type = detectServerType(location);

        if (!portGroups.has(port)) portGroups.set(port, []);
        portGroups.get(port).push(entry.name);

        configs.push({
            name: entry.name,
            location,
            scriptName: scriptInvocation,
            port,
            type,
        });
    }

    return { configs, skipped, portGroups, rootMissing: false };
}

function readServerPort(serverDir) {
    const propsPath = join(serverDir, 'server.properties');
    if (!existsSync(propsPath)) return 25565;

    try {
        const contents = readFileSync(propsPath, 'utf8');
        for (const rawLine of contents.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const match = line.match(/^server-port\s*=\s*(\d+)$/);
            if (match) return Number(match[1]);
        }
    } catch (err) {
        console.warn(`[registry] Could not read ${propsPath}:`, err.message);
    }
    return 25565;
}

function detectServerType(serverDir) {
    const entries = readdirSync(serverDir, { withFileTypes: true });

    for (const entry of entries) {
        if (entry.isFile()) {
            if (/^forge-.*\.jar$/i.test(entry.name)) return 'modded';
            if (entry.name === 'fabric-server-launch.jar') return 'modded';
        }
        if (entry.isDirectory() && entry.name === 'mods') {
            const modsDir = join(serverDir, 'mods');
            try {
                const hasMods = readdirSync(modsDir).some(f => /\.(jar|jar\.disabled)$/i.test(f));
                if (hasMods) return 'modded';
            } catch { /* ignore */ }
        }
    }
    return 'vanilla';
}

/**
 * Builds the registry from discovery output. Wires a state-change callback so
 * presence updates whenever any server transitions. Posts a welcome message
 * with an aggregated summary to DISCORD_STATUS_CHANNEL_ID (if configured).
 */
export async function initServerRegistry(client) {
    if (!client?.user) {
        throw new Error('Client is not ready. Server registry cannot initialize.');
    }
    botUser = client.user;

    registry.clear();
    const result = discoverServers();
    logDiscoveryResult(result);

    for (const config of result.configs) {
        registry.set(config.name, new MinecraftServer(config, refreshPresence));
    }

    refreshPresence();
    await postWelcomeMessage(client, result);
}

/**
 * Re-runs discovery. Adds new folders, removes vanished ones (only if their
 * server is not currently running). Existing entries are left untouched.
 * Returns the discovery result alongside the delta so callers can render the
 * same loaded/skipped/conflict view used at startup.
 * @returns {{
 *   added: string[],
 *   removed: string[],
 *   orphaned: string[],
 *   configs: Array<{name: string, location: string, scriptName: string, port: number, type: string}>,
 *   skipped: Array<{name: string, reason: string}>,
 *   portGroups: Map<number, string[]>,
 *   rootMissing: boolean
 * }}
 */
export function reloadRegistry() {
    const result = discoverServers();
    logDiscoveryResult(result);

    const discovered = new Map(result.configs.map(c => [c.name, c]));
    const added = [];
    const removed = [];
    const orphaned = [];

    for (const [name, config] of discovered) {
        if (!registry.has(name)) {
            registry.set(name, new MinecraftServer(config, refreshPresence));
            added.push(name);
        }
    }

    for (const name of [...registry.keys()]) {
        if (discovered.has(name)) continue;
        const server = registry.get(name);
        if (server.isStopped()) {
            registry.delete(name);
            removed.push(name);
        } else {
            orphaned.push(name);
        }
    }

    refreshPresence();

    return { added, removed, orphaned, ...result };
}

export function getServer(name) {
    return registry.get(name);
}

export function serverNames() {
    return [...registry.keys()];
}

export function listServers() {
    return [...registry.values()].map(s => {
        const cfg = s.getConfig();
        return { name: cfg.name, type: cfg.type, port: cfg.port, state: s.getState() };
    });
}

function refreshPresence() {
    if (!botUser) return;
    setAggregatePresence(botUser, [...registry.values()]).catch(err => {
        console.error('[registry] Failed to update presence:', err);
    });
}

function logDiscoveryResult(result) {
    if (result.rootMissing) {
        console.warn(`[registry] MC_SERVERS_ROOT is not set or does not exist (got "${process.env.MC_SERVERS_ROOT}"). No servers discovered.`);
        return;
    }

    for (const { name, reason } of result.skipped) {
        console.warn(`[registry] Skipping "${name}": ${reason}.`);
    }
    for (const config of result.configs) {
        console.log(`[registry] Loaded server "${config.name}" (${config.type}, port ${config.port}).`);
    }
    for (const [port, names] of result.portGroups) {
        if (names.length > 1) {
            console.warn(`[registry] Port ${port} is shared by ${names.length} servers (${names.join(', ')}). Make sure only one runs at a time.`);
        }
    }
}

async function postWelcomeMessage(client, result) {
    const channelId = process.env.DISCORD_STATUS_CHANNEL_ID;
    if (!channelId) {
        console.warn('[registry] DISCORD_STATUS_CHANNEL_ID not set. Skipping welcome message.');
        return;
    }

    let channel;
    try {
        channel = await client.channels.fetch(channelId);
    } catch (err) {
        console.error(`[registry] Could not fetch channel ${channelId}:`, err.message);
        return;
    }

    if (!channel?.isTextBased?.()) {
        console.error(`[registry] Channel ${channelId} is not a text channel.`);
        return;
    }

    try {
        await channel.send(buildWelcomeMessage(client, result));
    } catch (err) {
        console.error('[registry] Failed to send welcome message:', err.message);
    }
}

function buildWelcomeMessage(client, result) {
    const tag = client.user?.tag ?? 'MinecraftBot';
    const sections = [`👋 **${tag} is online!**`];

    if (result.rootMissing) {
        sections.push('⚠️ `MC_SERVERS_ROOT` is not set or does not exist. No servers discovered.');
        return sections.join('\n\n');
    }

    sections.push(formatLoadedServersSection(result));

    const skippedSection = formatSkippedSection(result.skipped);
    if (skippedSection) sections.push(skippedSection);

    return truncateForDiscord(sections.join('\n\n'));
}
