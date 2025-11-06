import { createLogger, format, transports } from "winston";

const logFormat = format.printf(({ level, message, timestamp, stack, ...meta }) => {
  const metaString = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : "";
  const base = `${timestamp} [${level.toUpperCase()}] ${message}${metaString}`;
  return stack ? `${base}\n${stack}` : base;
});

const logger = createLogger({
  level: process.env.LOG_LEVEL ?? "info",
  format: format.combine(format.timestamp(), format.errors({ stack: true }), format.splat(), logFormat),
  transports: [
    new transports.Console({
      handleExceptions: true,
    }),
    new transports.File({
      filename: "logs/bot.log",
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
      tailable: true,
      zippedArchive: true,
      handleExceptions: true,
    }),
  ],
  exitOnError: false,
});

export default logger;
