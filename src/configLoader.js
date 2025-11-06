import fs from "node:fs";
import path from "node:path";

import chokidar from "chokidar";

import logger from "./logger.js";

const CONFIG_PATH = process.env.CONFIG_PATH ?? path.resolve("config/config.json");

export class ConfigLoader {
  constructor() {
    this.config = null;
    this.watchers = new Set();
  }

  loadConfig() {
    try {
      const raw = fs.readFileSync(CONFIG_PATH, "utf8");
      const parsed = JSON.parse(raw);
      this.config = this.normalizeConfig(parsed);
      logger.info("Configuration loaded from %s", CONFIG_PATH);
      return this.config;
    } catch (error) {
      logger.error("Failed to load config: %s", error.message, { error });
      throw error;
    }
  }

  normalizeConfig(config) {
    const normalized = {
      session: {
        profile: config?.session?.profile ?? "default",
      },
      forwarding: {
        rateLimit: {
          messagesPerMinute: config?.forwarding?.rateLimit?.messagesPerMinute ?? 240,
          concurrency: config?.forwarding?.rateLimit?.concurrency ?? 4,
        },
        retry: {
          maxAttempts: config?.forwarding?.retry?.maxAttempts ?? 3,
          backoffMs: config?.forwarding?.retry?.backoffMs ?? 2000,
        },
      },
      filters: {
        ignoreOwnMessages: config?.filters?.ignoreOwnMessages ?? true,
        allowList: config?.filters?.allowList ?? [],
        blockList: config?.filters?.blockList ?? [],
      },
      groupMappings: (config?.groupMappings ?? []).map((entry) => ({
        source: entry.source,
        destinations: (entry.destinations ?? []).map((destination) => ({
          jid: destination.jid,
          captionPrefix: destination.captionPrefix ?? "",
          mirrorReactions: destination.mirrorReactions ?? false,
          mirrorReplies: destination.mirrorReplies ?? true,
          mentionAll: destination.mentionAll ?? false,
        })),
        filters: {
          allowText: entry?.filters?.allowText ?? true,
          allowMedia: entry?.filters?.allowMedia ?? true,
          allowDocuments: entry?.filters?.allowDocuments ?? true,
          allowAudio: entry?.filters?.allowAudio ?? true,
        },
        rewriteRules: entry?.rewriteRules ?? [],
      })),
    };

    normalized.groupMappings = normalized.groupMappings.filter((entry) => {
      const valid = Boolean(entry.source) && entry.destinations.length > 0;
      if (!valid) {
        logger.warn("Invalid group mapping entry detected and discarded: %o", entry);
      }

      return valid;
    });

    return normalized;
  }

  onUpdate(callback) {
    this.watchers.add(callback);
  }

  watch() {
    const watcher = chokidar.watch(CONFIG_PATH, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 500,
        pollInterval: 100,
      },
    });

    watcher.on("change", () => {
      try {
        const newConfig = this.loadConfig();
        for (const watcherCallback of this.watchers) {
          watcherCallback(newConfig);
        }
      } catch (error) {
        logger.error("Config reload failed: %s", error.message);
      }
    });

    watcher.on("error", (error) => {
      logger.error("Config watcher error: %s", error.message);
    });
  }
}

const configLoader = new ConfigLoader();

export default configLoader;
