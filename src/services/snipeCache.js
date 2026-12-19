/**
 * Snipe cache: remembers the last few deleted and edited messages of every channel (in memory only).
 *
 * - Entries expire after 1 hour and a restart clears everything (nothing is written to the database).
 * - Only messages the bot already had in its message cache can be captured (Discord does not send the
 *   content of messages the bot never saw), so very old messages cannot be sniped.
 */

const TTL_MS = 60 * 60 * 1000;
const MAX_PER_KIND = 5;
const MAX_CHANNELS = 1000;
const MAX_TEXT = 1000;

const channels = new Map(); // channelId -> { deleted: Entry[], edited: Entry[] }

function clip(text) {
  const value = String(text ?? '');
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;
}

function bucket(channelId) {
  let entry = channels.get(channelId);
  if (!entry) {
    if (channels.size >= MAX_CHANNELS) channels.delete(channels.keys().next().value);
    entry = { deleted: [], edited: [] };
    channels.set(channelId, entry);
  } else {
    // refresh insertion order so busy channels are the last to be evicted
    channels.delete(channelId);
    channels.set(channelId, entry);
  }
  return entry;
}

function push(list, item) {
  list.unshift(item);
  if (list.length > MAX_PER_KIND) list.length = MAX_PER_KIND;
}

function author(message) {
  return {
    authorId: message.author.id,
    authorName: message.member?.displayName || message.author.globalName || message.author.username,
    authorAvatar: message.author.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null,
  };
}

function attachmentList(message) {
  return [...(message.attachments?.values?.() ?? [])].slice(0, 5).map((a) => ({
    name: a.name || 'attachment',
    url: a.url,
    isImage: Boolean(a.contentType?.startsWith('image/')),
  }));
}

export function recordDeleted(message) {
  if (!message?.guild || message.partial || !message.author || message.author.bot) return;
  const attachments = attachmentList(message);
  if (!message.content && attachments.length === 0) return;

  push(bucket(message.channelId).deleted, {
    ...author(message),
    content: clip(message.content),
    attachments,
    sentAt: message.createdTimestamp,
    at: Date.now(),
  });
}

export function recordEdited(oldMessage, newMessage) {
  if (!newMessage?.guild || !newMessage.author || newMessage.author.bot) return;
  if (oldMessage.partial || oldMessage.content == null || oldMessage.content === newMessage.content) return;

  push(bucket(newMessage.channelId).edited, {
    ...author(newMessage),
    before: clip(oldMessage.content) || '*(empty)*',
    after: clip(newMessage.content) || '*(empty)*',
    url: newMessage.url,
    sentAt: newMessage.createdTimestamp,
    at: Date.now(),
  });
}

/** Newest first. kind is 'deleted' or 'edited'. */
export function getSnipes(channelId, kind) {
  const entry = channels.get(channelId);
  if (!entry) return [];
  const list = entry[kind === 'edited' ? 'edited' : 'deleted'];
  const fresh = list.filter((item) => Date.now() - item.at <= TTL_MS);
  if (fresh.length !== list.length) {
    list.length = 0;
    list.push(...fresh);
  }
  return [...fresh];
}

export function clearChannelSnipes(channelId) {
  channels.delete(channelId);
}
