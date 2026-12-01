import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { ensureWelcome, buildWelcomeText, buildHelpText } from '../src/domain/onboarding.mjs';
import { createRouter } from '../src/whatsapp/router.mjs';

test('the private welcome is delivered exactly once even with concurrent first messages', async () => {
  const ctx = await createTestDb({
    users: ['welcome@c.us'],
    chats: [['welcome-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const userRow = ctx.repos.users.getByWaId('welcome@c.us');
    const chatRow = ctx.repos.chats.getByWaId('welcome-chat@c.us');
    const enqueueText = (args) => ctx.queue.enqueueText(args);

    const first = ensureWelcome({
      repos: ctx.repos,
      config: ctx.config,
      user: { ...userRow },
      chat: chatRow,
      isGroup: false,
      enqueueText,
    });
    const second = ensureWelcome({
      repos: ctx.repos,
      config: ctx.config,
      user: { ...userRow },
      chat: chatRow,
      isGroup: false,
      enqueueText,
    });

    assert.deepEqual(first, ['user']);
    assert.deepEqual(second, []);

    const jobs = ctx.repos.jobs.listByChat(chatRow.id, 50).filter((job) => job.type === 'text');
    assert.equal(jobs.length, 1);
    const payload = JSON.parse(jobs[0].payload_json);
    assert.equal(payload.text, buildWelcomeText(ctx.config));

    const refreshed = ctx.repos.users.getByWaId('welcome@c.us');
    assert.ok(refreshed.onboarded_at > 0);
  } finally {
    await ctx.cleanup();
  }
});

test('a group receives at most one welcome per cooldown window', async () => {
  const ctx = await createTestDb({
    users: ['g1@c.us', 'g2@c.us'],
    chats: [['group@g.us', 'group', 'COMMAND_ONLY']],
  });
  try {
    const chatRow = ctx.repos.chats.getByWaId('group@g.us');
    const enqueueText = (args) => ctx.queue.enqueueText(args);
    const now = Date.now();

    const first = ensureWelcome({
      repos: ctx.repos,
      config: ctx.config,
      user: { ...ctx.repos.users.getByWaId('g1@c.us') },
      chat: chatRow,
      isGroup: true,
      enqueueText,
      now,
    });
    const second = ensureWelcome({
      repos: ctx.repos,
      config: ctx.config,
      user: { ...ctx.repos.users.getByWaId('g2@c.us') },
      chat: chatRow,
      isGroup: true,
      enqueueText,
      now: now + 1000,
    });

    assert.deepEqual(first, ['group']);
    assert.deepEqual(second, []);
    const jobs = ctx.repos.jobs.listByChat(chatRow.id, 50).filter((job) => job.type === 'text');
    assert.equal(jobs.length, 1);
    assert.equal(
      ctx.repos.users.getByWaId('g1@c.us').onboarded_at,
      null,
      'group activity must not consume the private welcome',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('a COMMAND_ONLY group gets its welcome on the first non-command message', async () => {
  const ctx = await createTestDb({
    users: ['member@c.us'],
    chats: [['group-welcome@g.us', 'group', 'COMMAND_ONLY']],
  });
  try {
    const router = routerFor(ctx);
    await router.handleMessage(
      groupMessage({
        from: 'group-welcome@g.us',
        author: 'member@c.us',
        id: 'group-welcome-1',
        body: 'hello everyone',
      }),
    );

    const chat = ctx.repos.chats.getByWaId('group-welcome@g.us');
    const textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1);
    assert.equal(JSON.parse(textJobs[0].payload_json).text, buildWelcomeText(ctx.config));
  } finally {
    await ctx.cleanup();
  }
});

test('the bot sends a welcome immediately when it is added to a group', async () => {
  const ctx = await createTestDb({
    users: ['adder@c.us'],
    chats: [],
  });
  try {
    const router = routerFor(ctx, { getBotWid: () => 'bot@c.us' });
    await router.handleGroupJoin({
      chatId: 'new-group@g.us',
      author: 'adder@c.us',
      recipientIds: ['bot@c.us'],
      type: 'add',
    });

    const chat = ctx.repos.chats.getByWaId('new-group@g.us');
    assert.ok(chat);
    const textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1);
    assert.equal(JSON.parse(textJobs[0].payload_json).text, buildWelcomeText(ctx.config));

    // A subsequent first message must not duplicate the join welcome.
    await router.handleMessage(
      groupMessage({
        from: 'new-group@g.us',
        author: 'adder@c.us',
        id: 'new-group-1',
        body: 'hello',
      }),
    );
    const afterMessage = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((job) => job.type === 'text');
    assert.equal(afterMessage.length, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('the bot ignores group joins where the bot itself was not added', async () => {
  const ctx = await createTestDb({
    users: ['adder@c.us'],
    chats: [],
  });
  try {
    const router = routerFor(ctx, { getBotWid: () => 'bot@c.us' });
    await router.handleGroupJoin({
      chatId: 'other-group@g.us',
      author: 'adder@c.us',
      recipientIds: ['someone-else@c.us'],
      type: 'add',
    });

    assert.equal(ctx.repos.chats.getByWaId('other-group@g.us'), undefined);
  } finally {
    await ctx.cleanup();
  }
});

function privateMessage({ from, id, body, hasMedia = false, type = 'chat' }) {
  return {
    id: { _serialized: id },
    from,
    author: from,
    body,
    type,
    hasMedia,
    isGif: false,
    isStatus: false,
    fromMe: false,
    hasQuotedMsg: false,
    mentionedIds: [],
    timestamp: 1,
  };
}

function routerFor(ctx, serviceOverrides = {}) {
  return createRouter({
    service: { getBotWid: () => null, getClient: () => ({}), ...serviceOverrides },
    repos: ctx.repos,
    queue: ctx.queue,
    sender: {},
    config: ctx.config,
    logger: silentLogger(),
  });
}

function groupMessage({ from, author, id, body, hasMedia = false, type = 'chat' }) {
  return {
    id: { _serialized: id },
    from,
    author,
    body,
    type,
    hasMedia,
    isGif: false,
    isStatus: false,
    fromMe: false,
    hasQuotedMsg: false,
    mentionedIds: [],
    timestamp: 1,
  };
}

test('the first private plain-text message gets the welcome', async () => {
  const ctx = await createTestDb({
    users: ['plain-chat@c.us'],
    chats: [['plain-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const router = routerFor(ctx);
    await router.handleMessage(
      privateMessage({ from: 'plain-chat@c.us', id: 'plain-1', body: 'سلام عليكم' }),
    );

    const chat = ctx.repos.chats.getByWaId('plain-chat@c.us');
    let textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1);
    assert.equal(JSON.parse(textJobs[0].payload_json).text, buildWelcomeText(ctx.config));
    assert.ok(ctx.repos.users.getByWaId('plain-chat@c.us').onboarded_at > 0);

    // The welcome was just queued and has the same text as #help. A help
    // request in the cooldown window must not create a duplicate.
    await router.handleMessage(
      privateMessage({ from: 'plain-chat@c.us', id: 'plain-2', body: '#help' }),
    );
    textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('the first #help sends one message and a second help is throttled', async () => {
  const ctx = await createTestDb({
    users: ['help-first-chat@c.us'],
    chats: [['help-first-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const router = routerFor(ctx);
    await router.handleMessage(
      privateMessage({ from: 'help-first-chat@c.us', id: 'help-1', body: '#help' }),
    );

    const chat = ctx.repos.chats.getByWaId('help-first-chat@c.us');
    let textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1, 'welcome and #help must not both be queued');
    assert.equal(JSON.parse(textJobs[0].payload_json).text, buildHelpText(ctx.config));
    assert.ok(ctx.repos.users.getByWaId('help-first-chat@c.us').onboarded_at > 0);

    await router.handleMessage(
      privateMessage({ from: 'help-first-chat@c.us', id: 'help-2', body: '#help' }),
    );
    textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1, 'the in-memory 60-second cooldown suppresses the second help');
  } finally {
    await ctx.cleanup();
  }
});

test('a private message in COMMAND_ONLY still receives the one-time welcome', async () => {
  const ctx = await createTestDb({
    overrides: { DEFAULT_PRIVATE_MODE: 'COMMAND_ONLY' },
    users: ['command-only-chat@c.us'],
    chats: [['command-only-chat@c.us', 'private', 'COMMAND_ONLY']],
  });
  try {
    const router = routerFor(ctx);
    await router.handleMessage(
      privateMessage({ from: 'command-only-chat@c.us', id: 'command-only-1', body: 'hello' }),
    );

    const chat = ctx.repos.chats.getByWaId('command-only-chat@c.us');
    const textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1);
    assert.equal(JSON.parse(textJobs[0].payload_json).text, buildWelcomeText(ctx.config));
  } finally {
    await ctx.cleanup();
  }
});
