import process from "node:process";

import dotenv from "dotenv";

import WhatsAppRelayer from "./bot.js";
import logger from "./logger.js";

dotenv.config();

const relayer = new WhatsAppRelayer();

async function bootstrap() {
  try {
    await relayer.init();
  } catch (error) {
    logger.error("Failed to initialize relayer: %s", error.message);
    process.exit(1);
  }
}

bootstrap();

const shutdown = async (signal) => {
  logger.info("Received %s, shutting down gracefully", signal);
  try {
    if (relayer.client) {
      await relayer.client.destroy();
    }
    process.exit(0);
  } catch (error) {
    logger.error("Error during shutdown: %s", error.message);
    process.exit(1);
  }
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
