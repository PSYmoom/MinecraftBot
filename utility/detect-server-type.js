import { readdirSync } from 'fs';
import { join } from 'path';

/**
 * Infers whether the server folder holds a vanilla or modded (Forge/Fabric) server.
 * Modded if it has a Forge or Fabric launcher jar, or a mods/ folder with at least one jar.
 */
export function detectServerType(serverDir) {
    let entries;
    try {
        entries = readdirSync(serverDir, { withFileTypes: true });
    } catch {
        // Unreadable folder: fall back to vanilla's stricter checks; spawn will surface the real error
        return 'vanilla';
    }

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
