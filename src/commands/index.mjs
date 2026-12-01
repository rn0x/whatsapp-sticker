import { audioCommand } from './audio.mjs';
import { authorCommand } from './author.mjs';
import { groupCommand } from './group.mjs';
import { helpCommand } from './help.mjs';
import { modeCommand } from './mode.mjs';
import { nameCommand } from './name.mjs';
import { nsfwCommand } from './nsfw.mjs';
import { rightsCommand } from './rights.mjs';
import { statsCommand } from './stats.mjs';
import { statusCommand } from './status.mjs';
import { stickerCommand } from './sticker.mjs';

export const commandRegistry = Object.freeze({
  sticker: stickerCommand,
  audio: audioCommand,
  name: nameCommand,
  author: authorCommand,
  rights: rightsCommand,
  group: groupCommand,
  mode: modeCommand,
  status: statusCommand,
  help: helpCommand,
  stats: statsCommand,
  nsfw: nsfwCommand,
});

export async function dispatchCommand(ctx) {
  const handler = commandRegistry[ctx.command.name];
  if (!handler) return { handled: false };
  return handler(ctx);
}
