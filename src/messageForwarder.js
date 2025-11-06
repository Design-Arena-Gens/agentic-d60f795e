import { setTimeout as delay } from "node:timers/promises";

import PQueue from "p-queue";
import { MessageMedia } from "whatsapp-web.js";

import logger from "./logger.js";

const TEXT_MESSAGE_TYPES = new Set([
  "chat",
  "extendedTextMessage",
  "buttons_response",
  "list_response",
  "template_button_reply",
]);

const MEDIA_MESSAGE_TYPES = new Set(["image", "video", "sticker"]);
const DOCUMENT_MESSAGE_TYPES = new Set(["document"]);
const AUDIO_MESSAGE_TYPES = new Set(["ptt", "audio"]);

const DEFAULT_INTERVAL = 60 * 1000;

export default class MessageForwarder {
  constructor(client, config) {
    this.client = client;
    this.replyMap = new Map();
    this.updateConfig(config);
  }

  updateConfig(config) {
    this.config = config;

    const messagesPerMinute = config.forwarding.rateLimit.messagesPerMinute;
    const intervalCap = Math.max(messagesPerMinute, 1);
    const concurrency = Math.max(config.forwarding.rateLimit.concurrency ?? 1, 1);

    this.queue =
      this.queue ??
      new PQueue({
        concurrency,
        intervalCap,
        interval: DEFAULT_INTERVAL,
        carryoverConcurrencyCount: true,
      });

    this.queue.concurrency = concurrency;
    this.queue.intervalCap = intervalCap;
    this.queue.interval = DEFAULT_INTERVAL;
    logger.info("Forwarder queue reconfigured: %d msg/min, concurrency %d", intervalCap, concurrency);
  }

  async forward(message) {
    const chat = await message.getChat();
    if (!chat.isGroup) {
      return;
    }

    if (this.config.filters.ignoreOwnMessages && message.fromMe) {
      return;
    }

    if (this.config.filters.allowList.length > 0) {
      if (!this.config.filters.allowList.includes(chat.id._serialized)) {
        return;
      }
    }

    if (this.config.filters.blockList.includes(chat.id._serialized)) {
      return;
    }

    const mapping = this.config.groupMappings.find(
      (entry) => entry.source === chat.id._serialized,
    );

    if (!mapping) {
      return;
    }

    const jobLabel = `${message.id.id}-${chat.id._serialized}`;
    this.queue.add(() => this.forwardWithRetry(message, mapping), { priority: 1 }).catch((error) => {
      logger.error("Queue forwarding failed %s: %s", jobLabel, error.message);
    });
  }

  async forwardWithRetry(message, mapping) {
    const {
      retry: { maxAttempts, backoffMs },
    } = this.config.forwarding;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.forwardToDestinations(message, mapping);
        return;
      } catch (error) {
        logger.error("Forward attempt %d/%d failed: %s", attempt, maxAttempts, error.message, {
          messageId: message.id.id,
          source: mapping.source,
        });
        if (attempt < maxAttempts) {
          await delay(backoffMs * attempt);
        }
      }
    }

    logger.error("All retry attempts exhausted for message %s", message.id.id);
  }

  async forwardToDestinations(message, mapping) {
    const prepared = await this.preparePayload(message, mapping);
    if (!prepared) {
      return;
    }

    await Promise.all(
      mapping.destinations.map(async (destination) => {
        const destChat = destination.jid;

        try {
          const { content, options } = await prepared.buildPayloadForDestination(destination);
          const sendOptions = { ...prepared.options.base, ...options };

          if (destination.mirrorReplies !== false && prepared.options.quotedMessages?.[destChat]) {
            sendOptions.quotedMessageId = prepared.options.quotedMessages[destChat];
          }

          let messageContent = content;

          if (destination.mentionAll) {
            try {
              const chatInfo = await this.client.getChatById(destChat);
              const contacts = await Promise.all(
                chatInfo.participants.map((participant) =>
                  this.client.getContactById(participant.id._serialized),
                ),
              );

              if (contacts.length > 0) {
                sendOptions.mentions = contacts;
                const mentionText = contacts
                  .map((contact) => contact.id?.user ?? contact.number ?? "")
                  .filter(Boolean)
                  .map((user) => `@${user}`)
                  .join(" ")
                  .trim();
                if (mentionText.length > 0) {
                  if (typeof messageContent === "string") {
                    messageContent = `${messageContent} ${mentionText}`.trim();
                  } else if (sendOptions.caption) {
                    sendOptions.caption = `${sendOptions.caption} ${mentionText}`.trim();
                  } else {
                    sendOptions.caption = mentionText;
                  }
                }
              }
            } catch (error) {
              logger.warn("Failed to build mentions for %s: %s", destChat, error.message);
            }
          }

          const sentMessage = await this.client.sendMessage(destChat, messageContent, sendOptions);
          this.recordReplyMapping(message, destChat, sentMessage);

          if (destination.mirrorReactions && message.hasReaction) {
            await this.mirrorReactions(message, destChat);
          }

          logger.info("Forwarded message %s to %s", message.id.id, destChat);
        } catch (error) {
          logger.error("Failed to forward to %s: %s", destChat, error.message);
          throw error;
        }
      }),
    );
  }

  async preparePayload(message, mapping) {
    if (!this.checkTypeAllowed(message, mapping)) {
      return null;
    }

    const content = await this.buildForwardContent(message, mapping);
    if (!content) {
      return null;
    }

    const quotedMessages = {};
    if (message.hasQuotedMsg) {
      try {
        const quoted = await message.getQuotedMessage();
        for (const destination of mapping.destinations) {
          const key = this.getReplyKey(quoted.id.id, destination.jid);
          const forwardedId = this.replyMap.get(key);
          if (forwardedId) {
            quotedMessages[destination.jid] = forwardedId;
          }
        }
      } catch (error) {
        logger.warn("Could not resolve quoted message: %s", error.message);
      }
    }

    const baseOptions = {
      linkPreview: message.type === "chat",
      sendAudioAsVoice: message.type === "ptt",
    };

    return Object.assign({}, content, {
      options: {
        base: baseOptions,
        quotedMessages,
      },
    });
  }

  async buildForwardContent(message, mapping) {
    if (TEXT_MESSAGE_TYPES.has(message.type)) {
      return this.prepareTextPayload(message, mapping);
    }

    if (
      MEDIA_MESSAGE_TYPES.has(message.type) ||
      AUDIO_MESSAGE_TYPES.has(message.type) ||
      DOCUMENT_MESSAGE_TYPES.has(message.type)
    ) {
      return this.prepareMediaPayload(message, mapping);
    }

    logger.warn("Unsupported message type %s, skipping", message.type);
    return null;
  }

  prepareTextPayload(message, mapping) {
    const body = this.applyRewriteRules(message.body, mapping.rewriteRules);
    const sender = this.resolveSender(message);

    return {
      buildPayloadForDestination: async (destination) => {
        const prefix = destination.captionPrefix ? `${destination.captionPrefix.trim()} ` : "";
        return {
          content: `${prefix}${sender}: ${body}`,
          options: {},
        };
      },
    };
  }

  async prepareMediaPayload(message, mapping) {
    try {
      const media = await message.downloadMedia();
      if (!media) {
        logger.warn("Media download failed for message %s", message.id.id);
        return null;
      }

      const caption = message.caption ?? "";
      const sender = this.resolveSender(message);
      return {
        buildPayloadForDestination: async (destination) => {
          const prefix = destination.captionPrefix ? `${destination.captionPrefix.trim()} ` : "";
          const rewritten = this.applyRewriteRules(caption, mapping.rewriteRules);
          const baseText = rewritten
            ? `${sender}: ${rewritten}`
            : `${sender} shared a ${message.type}`;
          const composedCaption = `${prefix}${baseText}`.trim();

          return {
            content: new MessageMedia(media.mimetype, media.data, media.filename),
            options: {
              caption: composedCaption.length ? composedCaption : undefined,
            },
          };
        },
      };
    } catch (error) {
      logger.error("Failed to prepare media payload: %s", error.message);
      throw error;
    }
  }

  applyRewriteRules(text, rules) {
    if (!text) {
      return text;
    }

    const ruleList = Array.isArray(rules) ? rules : [];

    return ruleList.reduce((acc, rule) => {
      try {
        const pattern = new RegExp(rule.pattern, rule.flags ?? "g");
        return acc.replace(pattern, rule.replacement ?? "");
      } catch (error) {
        logger.warn("Invalid rewrite rule skipped: %o - %s", rule, error.message);
        return acc;
      }
    }, text);
  }

  checkTypeAllowed(message, mapping) {
    const type = message.type;
    const filters = mapping.filters;

    if (TEXT_MESSAGE_TYPES.has(type)) {
      return filters.allowText;
    }

    if (MEDIA_MESSAGE_TYPES.has(type)) {
      return filters.allowMedia;
    }

    if (DOCUMENT_MESSAGE_TYPES.has(type)) {
      return filters.allowDocuments;
    }

    if (AUDIO_MESSAGE_TYPES.has(type)) {
      return filters.allowAudio;
    }

    return false;
  }

  recordReplyMapping(message, destinationJid, sentMessage) {
    const key = this.getReplyKey(message.id.id, destinationJid);
    this.replyMap.set(key, sentMessage.id._serialized);
  }

  resolveSender(message) {
    return (
      message._data?.notifyName ??
      message._data?.pushname ??
      message._data?.formattedTitle ??
      message.author ??
      message.from
    );
  }

  getReplyKey(messageId, destinationJid) {
    return `${messageId}::${destinationJid}`;
  }

  async mirrorReactions(message, destinationJid) {
    try {
      const reactions = await message.getReactions();
      for (const reaction of reactions) {
        if (!reaction.senders?.length) {
          continue;
        }

        const key = this.getReplyKey(message.id.id, destinationJid);
        const forwardedId = this.replyMap.get(key);
        if (!forwardedId) {
          continue;
        }

        let forwardedMessage = null;
        for (const sender of reaction.senders) {
          try {
            if (!forwardedMessage) {
              forwardedMessage = await this.client.getMessageById(forwardedId);
            }
            await forwardedMessage.react(sender.emoji);
          } catch (error) {
            logger.warn("Unable to mirror reaction %s: %s", sender.emoji, error.message);
          }
        }
      }
    } catch (error) {
      logger.warn("Failed to mirror reactions: %s", error.message);
    }
  }
}
