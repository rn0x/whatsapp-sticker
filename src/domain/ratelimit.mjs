export function enforceRateLimit({ repos, config, userId, chatId, isGroup, now = Date.now() }) {
  const scopes = config.rateLimit.scopes;
  const buckets = [
    { scope: 'user', key: userId, ...scopes.user },
    { scope: 'group', key: isGroup ? chatId : `private:${userId}`, ...scopes.group },
    { scope: 'global', key: 'global', ...scopes.global },
  ];
  return repos.rateLimits.consume(buckets, now);
}

export function rateLimitBuckets({ config, userId, chatId, isGroup }) {
  const scopes = config.rateLimit.scopes;
  return [
    { scope: 'user', key: userId, ...scopes.user },
    { scope: 'group', key: isGroup ? chatId : `private:${userId}`, ...scopes.group },
    { scope: 'global', key: 'global', ...scopes.global },
  ];
}
