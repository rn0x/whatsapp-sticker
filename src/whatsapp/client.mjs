import whatsapp from 'whatsapp-web.js';
import qrcodeTerminal from 'qrcode-terminal';
import { computeBackoff } from '../util/backoff.mjs';
import { sleep } from '../util/clock.mjs';
import { redactPhone } from '../util/redact.mjs';

const { Client, LocalAuth } = whatsapp;

export class WhatsAppService {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.client = null;
    this.ready = false;
    this.stopping = false;
    this.reconnecting = false;
    this.authFailed = false;
    this.qrLogged = false;
    this.readyResolvers = [];
    this.messageHandler = null;
    this.groupJoinHandler = null;
    this.onReadyCallback = null;
    this.onDisconnectedCallback = null;
    this.onFatalCallback = null;
    this.state = { lastQrAt: null, lastDisconnectReason: null, reconnects: 0 };
  }

  buildClient() {
    const puppeteerArgs = [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=IsolateOrigins,site-per-process',
    ];
    if (this.config.whatsapp.puppeteer.noSandbox) {
      puppeteerArgs.push('--no-sandbox', '--disable-setuid-sandbox');
    }
    puppeteerArgs.push(...this.config.whatsapp.puppeteer.extraArgs);

    const puppeteer = {
      headless: true,
      protocolTimeout: this.config.whatsapp.puppeteer.protocolTimeout,
      args: puppeteerArgs,
    };
    if (this.config.whatsapp.puppeteer.executablePath) {
      puppeteer.executablePath = this.config.whatsapp.puppeteer.executablePath;
    }

    const options = {
      authStrategy: new LocalAuth({
        clientId: this.config.paths.clientId,
        dataPath: this.config.paths.authDataPath,
      }),
      puppeteer,
      takeoverOnConflict: true,
      takeoverTimeoutMs: 0,
    };
    if (this.config.whatsapp.pairingNumber) {
      options.pairWithPhoneNumber = {
        phoneNumber: this.config.whatsapp.pairingNumber,
        showNotification: true,
        intervalMs: 180_000,
      };
    }
    return new Client(options);
  }

  attachEvents() {
    const client = this.client;

    client.on('qr', (qr) => {
      this.state.lastQrAt = Date.now();
      qrcodeTerminal.generate(qr, { small: true }, (rendered) => {
        process.stdout.write(`${rendered}\n`);
      });
      if (!this.qrLogged) {
        this.qrLogged = true;
        this.logger.info('QR code displayed in the terminal; scan it with WhatsApp');
      } else {
        this.logger.debug('QR code refreshed');
      }
    });

    client.on('code', (code) => {
      process.stdout.write(
        [
          '',
          '=== WhatsApp pairing code ===',
          `Pairing code: ${code}`,
          `Phone: ${redactPhone(this.config.whatsapp.pairingNumber)}`,
          'Open WhatsApp > Linked devices > Link a device > Link with phone number, then enter the code.',
          '',
        ].join('\n'),
      );
      this.logger.info('pairing code generated and displayed in the terminal');
    });

    client.on('authenticated', () => {
      this.logger.info('WhatsApp authentication succeeded');
    });

    client.on('auth_failure', (message) => {
      this.authFailed = true;
      this.ready = false;
      this.logger.error({ reason: String(message).slice(0, 300) }, 'WhatsApp authentication failed');
      this.onFatalCallback?.(new Error('WhatsApp authentication failed'));
    });

    client.on('ready', () => {
      this.ready = true;
      this.authFailed = false;
      const wid = this.getBotWid();
      this.logger.info(
        { bot: wid ? redactPhone(wid) : null, platform: this.client.info?.platform },
        'WhatsApp client ready',
      );
      for (const resolve of this.readyResolvers.splice(0)) resolve();
      this.onReadyCallback?.();
    });

    client.on('disconnected', (reason) => {
      this.ready = false;
      this.state.lastDisconnectReason = String(reason);
      this.logger.warn({ reason: String(reason) }, 'WhatsApp disconnected');
      this.onDisconnectedCallback?.(reason);
      if (!this.stopping && !this.authFailed) {
        this.scheduleReconnect(reason);
      }
    });

    client.on('change_state', (state) => {
      this.logger.debug({ state }, 'WhatsApp connection state changed');
    });

    client.on('loading_screen', (percent, message) => {
      this.logger.debug({ percent, message }, 'WhatsApp Web loading');
    });

    client.on('message', (message) => {
      if (!this.messageHandler) return;
      Promise.resolve(this.messageHandler(message)).catch((error) => {
        this.logger.error({ err: error.message }, 'unhandled error in message handler');
      });
    });

    client.on('group_join', (notification) => {
      if (!this.groupJoinHandler) return;
      Promise.resolve(this.groupJoinHandler(notification)).catch((error) => {
        this.logger.error({ err: error.message }, 'unhandled error in group join handler');
      });
    });
  }

  onMessage(handler) {
    this.messageHandler = handler;
  }

  onGroupJoin(handler) {
    this.groupJoinHandler = handler;
  }

  onReady(callback) {
    this.onReadyCallback = callback;
  }

  onDisconnected(callback) {
    this.onDisconnectedCallback = callback;
  }

  onFatal(callback) {
    this.onFatalCallback = callback;
  }

  getClient() {
    return this.client;
  }

  getBotWid() {
    return this.client?.info?.wid?._serialized ?? null;
  }

  getBotNumber() {
    const wid = this.getBotWid();
    return wid ? wid.split('@')[0] : null;
  }

  getBotName() {
    const info = this.client?.info;
    return (
      info?.pushname ??
      info?.me?.pushname ??
      info?.me?.name ??
      info?.me?.verifiedName ??
      info?.name ??
      null
    );
  }

  isReady() {
    if (!this.ready || !this.client) return false;
    const browser = this.client.pupBrowser;
    return Boolean(browser?.isConnected?.() ?? true);
  }

  async waitForReady(timeoutMs) {
    if (this.isReady()) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`WhatsApp client was not ready within ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.readyResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async start() {
    if (this.client) return;
    this.stopping = false;
    this.client = this.buildClient();
    this.attachEvents();
    this.logger.info('initializing WhatsApp client');
    const initializePromise = this.client.initialize();
    initializePromise.catch((error) => {
      this.logger.error({ err: error.message }, 'WhatsApp initialization failed');
    });
    await this.waitForReady(this.config.whatsapp.readyTimeoutMs);
  }

  scheduleReconnect(reason) {
    if (this.reconnecting || this.stopping || this.authFailed) return;
    this.reconnecting = true;
    const run = async () => {
      let attempt = 0;
      while (!this.stopping && !this.authFailed) {
        attempt += 1;
        if (attempt > this.config.whatsapp.reconnectMaxAttempts) {
          this.logger.error({ reason: String(reason) }, 'reconnect attempts exhausted');
          this.onFatalCallback?.(new Error('WhatsApp reconnect attempts exhausted'));
          return;
        }
        const delay = computeBackoff(attempt, {
          baseMs: this.config.whatsapp.reconnectBaseMs,
          maxMs: this.config.whatsapp.reconnectMaxMs,
          jitterRatio: 0.3,
        });
        this.logger.warn({ attempt, delay_ms: delay }, 'scheduling WhatsApp reconnect');
        await sleep(delay);
        if (this.stopping) return;
        try {
          await this.client.destroy().catch(() => {});
          this.state.reconnects += 1;
          await this.client.initialize();
          this.logger.info({ attempt }, 'WhatsApp reconnect initialized');
          return;
        } catch (error) {
          this.logger.error({ attempt, err: error.message }, 'WhatsApp reconnect failed');
        }
      }
    };
    run()
      .catch((error) => this.logger.error({ err: error.message }, 'reconnect loop crashed'))
      .finally(() => {
        this.reconnecting = false;
      });
  }

  async stop() {
    this.stopping = true;
    this.ready = false;
    if (!this.client) return;
    try {
      await this.client.destroy();
      this.logger.info('WhatsApp client destroyed');
    } catch (error) {
      this.logger.warn({ err: error.message }, 'failed to destroy WhatsApp client cleanly');
    }
  }
}
