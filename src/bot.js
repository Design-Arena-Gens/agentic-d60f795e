import EventEmitter from "node:events";
import path from "node:path";

import qrcode from "qrcode-terminal";
import { Client, LocalAuth } from "whatsapp-web.js";

import configLoader from "./configLoader.js";
import MessageForwarder from "./messageForwarder.js";
import logger from "./logger.js";

const SESSION_BASE_PATH = process.env.SESSION_PATH ?? path.resolve("sessions");

export default class WhatsAppRelayer extends EventEmitter {
  constructor() {
    super();

    this.client = null;
    this.forwarder = null;
    this.config = null;
    this.initialized = false;
  }

  async init() {
    this.config = configLoader.loadConfig();
    this.forwarder = new MessageForwarder(this.createClient(), this.config);

    configLoader.onUpdate((newConfig) => {
      this.config = newConfig;
      this.forwarder.updateConfig(newConfig);
      logger.info("Runtime configuration updated");
    });
    configLoader.watch();

    this.registerEvents();
    await this.client.initialize();
  }

  createClient() {
    const client = new Client({
      authStrategy: new LocalAuth({
        dataPath: SESSION_BASE_PATH,
        clientId: this.config.session.profile,
      }),
      puppeteer: {
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
      },
      takeoverOnConflict: true,
      takeoverTimeoutMs: 3000,
      webVersionCache: {
        type: "remote",
        remotePath:
          "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.3000.1016403343.html",
      },
    });

    this.client = client;
    return client;
  }

  registerEvents() {
    this.client.on("qr", (qr) => {
      logger.info("Scan the QR code to authenticate");
      qrcode.generate(qr, { small: true });
    });

    this.client.on("authenticated", () => {
      logger.info("Authenticated with WhatsApp");
    });

    this.client.on("auth_failure", (error) => {
      logger.error("Authentication failure: %s", error?.message ?? error);
      this.emit("error", error);
    });

    this.client.on("ready", () => {
      this.initialized = true;
      logger.info("WhatsApp client ready");
      this.emit("ready");
    });

    this.client.on("message", async (message) => {
      try {
        await this.forwarder.forward(message);
      } catch (error) {
        logger.error("Message forwarding failed: %s", error.message, {
          messageId: message.id?.id,
        });
      }
    });

    this.client.on("disconnected", async (reason) => {
      logger.warn("Client disconnected: %s", reason);
      this.emit("disconnected", reason);
      await this.reinitialize();
    });

    this.client.on("change_state", (state) => {
      logger.info("Client state changed: %s", state);
    });
  }

  async reinitialize() {
    try {
      await this.client.destroy();
    } catch (error) {
      logger.warn("Error destroying client on reinit: %s", error.message);
    }

    this.forwarder = new MessageForwarder(this.createClient(), this.config);
    this.registerEvents();
    await this.client.initialize();
  }
}
