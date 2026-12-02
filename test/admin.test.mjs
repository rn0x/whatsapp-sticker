import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { createRouter } from '../src/whatsapp/router.mjs';
import { createAdminResolver, normalizeNumber } from '../src/whatsapp/admin.mjs';

const ADMIN_PHONE = '966553556010';
const ADMIN_LID = '241386204991557@lid';

function adminConfig() {
  return { adminNumbers: [ADMIN_PHONE] };
}

function resolvableClient(calls) {
  return {
    async getContactLidAndPhone(ids) {
      calls.push(ids);
      return ids.map((id) => {
        if (id === `${ADMIN_PHONE}@c.us` || id === ADMIN_LID) {
          return { lid: ADMIN_LID, pn: `${ADMIN_PHONE}@c.us` };
        }
        return { lid: id.endsWith('@lid') ? id : null, pn: null };
      });
    },
    async getContactById() {
      return null;
    },
  };
}

test('admin matching accepts a phone id without a WhatsApp lookup', async () => {
  let calls = 0;
  const resolver = createAdminResolver({
    service: {
      getClient: () => ({
        async getContactLidAndPhone() {
          calls += 1;
          return [];
        },
      }),
    },
    config: adminConfig(),
    logger: silentLogger(),
  });

  const phone = await resolver.resolvePhone(`${ADMIN_PHONE}@c.us`);
  assert.equal(phone, ADMIN_PHONE);
  assert.equal(resolver.isAdminNumber(phone), true);
  assert.equal(calls, 0);
});

test('admin matching uses a phone hint on the message before a lookup', async () => {
  let calls = 0;
  const resolver = createAdminResolver({
    service: {
      getClient: () => ({
        async getContactLidAndPhone() {
          calls += 1;
          return [];
        },
      }),
    },
    config: adminConfig(),
    logger: silentLogger(),
  });

  const phone = await resolver.resolvePhone(ADMIN_LID, {
    _data: { senderPn: `${ADMIN_PHONE}@s.whatsapp.net` },
  });
  assert.equal(phone, ADMIN_PHONE);
  assert.equal(resolver.isAdminNumber(phone), true);
  assert.equal(calls, 0);
});

test('admin matching does not trust a recipient phone hint over the LID directory', async () => {
  const calls = [];
  const resolver = createAdminResolver({
    service: { getClient: () => resolvableClient(calls) },
    config: adminConfig(),
    logger: silentLogger(),
  });

  const phone = await resolver.resolvePhone(ADMIN_LID, {
    _data: {
      from: ADMIN_LID,
      to: '966569697241@c.us',
      senderPn: '966569697241@c.us',
    },
  });
  assert.equal(phone, ADMIN_PHONE);
  assert.equal(resolver.isAdminNumber(phone), true);
  assert.deepEqual(calls[0], [`${ADMIN_PHONE}@c.us`]);
});

test('admin matching falls back to the LID directory when a hint is not the admin', async () => {
  const calls = [];
  const resolver = createAdminResolver({
    service: { getClient: () => resolvableClient(calls) },
    config: adminConfig(),
    logger: silentLogger(),
  });

  const phone = await resolver.resolvePhone(ADMIN_LID, {
    _data: { senderPn: '966500000000@c.us' },
  });
  assert.equal(phone, ADMIN_PHONE);
  assert.equal(resolver.isAdminNumber(phone), true);
});

test('admin matching maps a WhatsApp LID to the configured phone and caches it', async () => {
  const calls = [];
  const resolver = createAdminResolver({
    service: { getClient: () => resolvableClient(calls) },
    config: adminConfig(),
    logger: silentLogger(),
  });

  const phone = await resolver.resolvePhone(ADMIN_LID);
  assert.equal(phone, ADMIN_PHONE);
  assert.equal(resolver.isAdminNumber(phone), true);
  assert.equal(calls.length, 1, 'the directory lookup is reused');
  assert.deepEqual(calls[0], [`${ADMIN_PHONE}@c.us`]);

  assert.equal(await resolver.warm(), 1, 'the startup warm-up finds the admin LID');
  await resolver.resolvePhone(ADMIN_LID);
  assert.equal(calls.length, 1, 'a second command must hit the cache');
});

test('a non-admin LID is resolved once and is not treated as an admin', async () => {
  const calls = [];
  const resolver = createAdminResolver({
    service: { getClient: () => resolvableClient(calls) },
    config: adminConfig(),
    logger: silentLogger(),
  });

  assert.equal(await resolver.resolvePhone('999999999999999@lid'), null);
  assert.equal(resolver.isAdminNumber(null), false);
  assert.equal(calls.length, 2, 'one directory lookup plus one sender lookup');

  assert.equal(await resolver.resolvePhone('999999999999999@lid'), null);
  assert.equal(calls.length, 2, 'a negative result is cached');
});

test('normalizeNumber strips domains and non-digits', () => {
  assert.equal(normalizeNumber(`${ADMIN_PHONE}@c.us`), ADMIN_PHONE);
  assert.equal(normalizeNumber('+966 55 355 6010'), ADMIN_PHONE);
});

test('a global admin is recognised when WhatsApp sends a LID instead of a phone number', async () => {
  const ctx = await createTestDb({
    overrides: { ADMIN_NUMBERS: ADMIN_PHONE },
    users: [ADMIN_LID],
    chats: [[ADMIN_LID, 'private', 'AUTO']],
  });
  try {
    const calls = [];
    const router = createRouter({
      service: {
        getBotWid: () => null,
        getClient: () => resolvableClient(calls),
      },
      repos: ctx.repos,
      queue: ctx.queue,
      sender: {},
      config: ctx.config,
      logger: silentLogger(),
    });

    await router.handleMessage({
      id: { _serialized: 'admin-lid-command-1' },
      from: ADMIN_LID,
      author: ADMIN_LID,
      body: '#nsfw list',
      type: 'chat',
      hasMedia: false,
      isGif: false,
      isStatus: false,
      fromMe: false,
      hasQuotedMsg: false,
      mentionedIds: [],
      timestamp: 1,
    });

    const chat = ctx.repos.chats.getByWaId(ADMIN_LID);
    const texts = ctx.repos.jobs
      .listByChat(chat.id, 50)
      .filter((job) => job.type === 'text')
      .map((job) => JSON.parse(job.payload_json).text);

    assert.ok(
      texts.some((text) => text.includes('لا توجد مراجعات NSFW معلقة')),
      'the admin command must run',
    );
    assert.ok(
      texts.every((text) => !text.includes('هذا الأمر متاح لمدير البوت فقط')),
      'the permission error must not be sent',
    );
  } finally {
    await ctx.cleanup();
  }
});
