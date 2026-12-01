const NAME_FIELDS = [
  'notifyName',
  'notify',
  'pushname',
  'senderName',
  'shortName',
  'name',
  'verifiedName',
];

function firstUsableName(values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

export function messageSenderName(message) {
  const data = message?._data ?? {};
  return firstUsableName([
    data.notifyName,
    data.notify,
    data.pushname,
    data.senderName,
    message?.notifyName,
    message?.notify,
    message?.pushname,
    message?.senderName,
  ]);
}

export function contactDisplayName(contact) {
  if (!contact) return null;
  return firstUsableName(
    NAME_FIELDS.map((field) => contact?.[field]).concat(
      NAME_FIELDS.map((field) => contact?._data?.[field]),
    ),
  );
}

export function clientBotName(client) {
  if (!client) return null;
  return firstUsableName([
    client.info?.pushname,
    client.info?.me?.pushname,
    client.info?.me?.name,
    client.info?.me?.verifiedName,
    client.info?.name,
  ]);
}
