import { once } from 'events';
import process from 'process';
import { MessageFlags } from 'discord.js';
import { spawn } from 'child_process';

import { ServerState, setPresence } from './change-status.js';
import { detectServerType } from './detect-server-type.js';
import { findMinecraftRole, notify } from './notify.js';

// --- Class ---
class MinecraftServer {
    // --- Attributes ---
    #proc;
    #state;
    #bot;
    #type;

    // --- Constructor ---
    constructor(user) {
        this.#proc = null;
        this.#bot = user;
        this.#updateStatus(ServerState.STOPPED);
    }

    // --- Public methods ---
    /**
     * Starts the Minecraft server process.
     * - Spawns the server_start.bat script as a child process.
     * - Wires up stdout/stderr logging and unexpected exit/error handlers.
     * - Sets internal state to either STARTED or STOPPED based on outcome of start up.
     *
     * Notes:
     * - Notifies the Discord interaction of progress in various steps of the way
     * - Startup race ensures either success ("Server open!") or failure is reported.
     */
    async start(interaction) {
        this.#updateStatus(ServerState.STARTING);

        // Create a child process
        await interaction.reply('Starting server...');

        const defaultScript = process.platform === 'win32' ? 'server_start.bat' : './server_start.sh';
        const scriptName = process.env.MC_SERVER_SCRIPT_NAME || defaultScript;

        // Detected on every start so swapping the server folder's contents is picked up
        this.#type = detectServerType(process.env.MC_SERVER_SCRIPT_LOCATION);
        console.log(`Detected ${this.#type} server`);

        this.#proc = spawn(scriptName, {
            cwd: process.env.MC_SERVER_SCRIPT_LOCATION,
            shell: true
        });

        const startupMonitor = this.#monitorStartup(interaction);

        // Set up logging to console
        this.#attachLogging();

        // Set up recovery from unexpected shutdown or error
        this.#onUnexpectedExit();
        this.#onUnexpectedError();

        // Wait until the child process finishes initializing
        await startupMonitor;
    }

    /**
     * Stops the Minecraft server process gracefully.
     * - Sends "stop" command to the server’s stdin.
     * - Logs and reports exit code/signal.
     * - Cleans up internal attributes
     *
     * Notes:
     * - Ensures Discord interaction is updated with exit reason.
     * - Unexpected exit handler distinguishes STOPPING vs crash.
     */
    async stop(interaction) {
        this.#updateStatus(ServerState.STOPPING);

        // Set up listener to catch the process exit event 
        this.#proc.once('exit', async (code, signal) => {
            console.log(this.#errorStatement(code, signal));
            if (code === 0) {
                await notify(this.#bot.client, { interaction, content: 'Server stopped.' });
            } else {
                await notify(this.#bot.client, { interaction, content: this.#errorStatement(code, signal), mentionUser: interaction.user });
            }
            this.#cleanup();
        });

        // Send the stop signal to the child process
        await interaction.reply("Stopping server...");
        this.#proc.stdin.write('stop\n');

    }
    /**
     * Executes a command on the running Minecraft server.
     *
     * Notes:
     * - Currently uses a fixed 0.5s log forwarding window (durationMs = 500),
     *   which works reliably for most commands
     */
    async execute(interaction, command) {
        console.log(`${command} command executed by ${interaction.user.username}`);
        this.#forwardLogs(interaction);
        this.#proc.stdin.write(command.trim() + '\n');
    }

    /**
     * Indicates whether the server is currently processing a request.
     *
     * Note:
     * - Prevents overlapping start/stop commands to ensure that operations are mutually exclusive
     */
    isBusy() {
        return this.#state == ServerState.STARTING || this.#state == ServerState.STOPPING;
    }

    /**
     * Indicates whether the server is currently running.
     */
    isRunning() {
        return this.#state == ServerState.RUNNING;
    }

    /**
     * Indicates whether the server is currently stopped.
     */
    isStopped() {
        return this.#state == ServerState.STOPPED;
    }

    //  --- Private methods ---
    async #updateStatus(serverState) {
        this.#state = serverState;
        setPresence(this.#bot, serverState);
    }

    async #attachLogging() {
        if (!this.#proc)
            return;

        this.#proc.stdout.on('data', line => {
            console.log(`stdout: ${line.toString().trim()}`);
        });

        this.#proc.stderr.on('data', line => {
            console.error(`stderr: ${line.toString().trim()}`);
        });
    }

    #onUnexpectedExit() {
        this.#proc.once('exit', (code, signal) => {
            // Only post-boot runtime crashes need this fallback path.
            if (this.#state === ServerState.RUNNING) {
                console.log(this.#errorStatement(code, signal));
                notify(this.#bot.client, { content: `${this.#errorStatement(code, signal)} unexpectedly.`, mentionRole: findMinecraftRole(this.#bot.client) });
                this.#cleanup();
            }
        });
    }

    #onUnexpectedError() {
        this.#proc.once('error', (err) => {
            if (this.#state === ServerState.RUNNING) {
                console.log(err);
                notify(this.#bot.client, { content: `Minecraft Server ran into an error: ${err.message}`, mentionRole: findMinecraftRole(this.#bot.client) });
                this.#cleanup();
            }
        });
    }

    #cleanup() {
        if (!this.#proc)
            return;

        this.#proc.stdout.removeAllListeners('data');
        this.#proc.stderr.removeAllListeners('data');
        this.#proc.removeAllListeners('exit');
        this.#proc.removeAllListeners('error');

        this.#proc = null;
        this.#updateStatus(ServerState.STOPPED);
    }

    #errorStatement(code, signal) {
        let suffix = code != null ? `${code}` : `signal ${signal}`;
        return `Minecraft Server exited with code ${suffix}`;
    }

    // Wait for either "help" on stdout OR first stderr event
    async #monitorStartup(interaction) {
        var response = {
            content: '',
            flags: MessageFlags.Ephemeral,
        };

        try {
            response.content = await Promise.race([
                this.#monitorStartupStdout(),
                this.#monitorStartupStderr(),
                this.#monitorStartupExit(),
            ]);
            this.#updateStatus(ServerState.RUNNING);

            // Ping players so they know they can join
            await notify(this.#bot.client, { interaction, content: response.content, mentionRole: findMinecraftRole(this.#bot.client) });
        } catch (error) {
            this.#proc = null;
            this.#updateStatus(ServerState.STOPPED);
            await notify(this.#bot.client, { interaction, content: error.message, mentionUser: interaction.user });
        }
    }

    async #monitorStartupStdout() {
        // Both vanilla and Forge finish boot with: Done (X.XXXs)! For help, type "help"
        // Modded servers additionally emit non-fatal errors during boot (handled by skipping
        // the ERROR check below and ignoring stderr chatter).
        while (this.#state == ServerState.STARTING) {
            let line = await once(this.#proc.stdout, 'data');
            line = line.toString().trim();
            if (line.includes('For help, type "help"')) {
                return 'Server open!';
            } else if (this.#isVanilla() && line.includes('ERROR')) {
                throw new Error('Error encountered during startup! Please check console for more details');
            }
        }
    }

    async #monitorStartupStderr() {
        while (this.#state == ServerState.STARTING) {
            let line = await once(this.#proc.stderr, 'data');
            line = line.toString().trim();
            // Vanilla treats any non-WARNING stderr line as fatal. Modded servers
            // emit lots of harmless stderr chatter during boot, so we ignore it.
            if (this.#isVanilla() && !line.includes('WARNING')) {
                throw new Error('stderr: ' + line);
            }
        }
    }

    // Rejects if the process exits or errors out while the server is still booting.
    #monitorStartupExit() {
        return new Promise((_, reject) => {
            this.#proc.once('exit', (code, signal) => {
                if (this.#state === ServerState.STARTING) {
                    reject(new Error(`${this.#errorStatement(code, signal)} during startup. Check console for details.`));
                }
            });
            this.#proc.once('error', (err) => {
                if (this.#state === ServerState.STARTING) {
                    reject(new Error(`Failed to start the Minecraft server: ${err.message}`));
                }
            });
        });
    }

    // Forwards all logs collected to Discord during durationMs
    async #forwardLogs(interaction, durationMs = 500) {
        const end = Date.now() + durationMs;
        let log = 'Command executed successfully! Here is the relevent log output:\n';

        while (Date.now() < end) {
            const timeout = end - Date.now();
            let line = await Promise.race([
                once(this.#proc.stdout, 'data'),
                new Promise(resolve => setTimeout(resolve, timeout))]);

            if (!line) {
                // Timed out
                break;
            }

            log += line.toString().trim() + '\n';
        }

        // Limit is 2k characters. Need to account for statements manually added
        if (log.length > 2000) {
            const suffix = '...\nMessage Limit reached! Please check console for the rest of the logs.';
            log = log.slice(0, 2000 - suffix.length) + suffix;
        }

        await interaction.reply(log);
        return;
    }

    #isVanilla() {
        return this.#type === 'vanilla';
    }
}

export let minecraftServer;

/**
 * Initialize the MinecraftServer instance.
 * Call this once the Discord client is ready.
 */
export function initMinecraftServer(client) {
    if (!client?.user) {
        throw new Error('Client is not ready. Presence cannot be set.');
    }

    minecraftServer = new MinecraftServer(client.user);
}