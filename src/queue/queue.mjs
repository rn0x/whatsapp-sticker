import { sha256Hex } from '../util/redact.mjs';
import { isValidWaId } from '../util/ids.mjs';
import { computeRetryDelay } from '../util/backoff.mjs';
import { JOB_STATE } from './states.mjs';
import { QuotaExceededError, RateLimitedError, isRetryable } from '../util/errors.mjs';

export class DurableQueue {
  constructor({ repos, config, logger }) {
    this.repos = repos;
    this.config = config;
    this.logger = logger;
  }

  resolveOwner({ chatWaId, userWaId }) {
    if (!isValidWaId(chatWaId) || !isValidWaId(userWaId)) {
      const error = new Error('Cannot enqueue a job for an invalid WhatsApp id');
      error.code = 'INVALID_PRINCIPAL';
      throw error;
    }
    const chat = this.repos.chats.getByWaId(chatWaId);
    const user = this.repos.users.getByWaId(userWaId);
    if (!chat || !user) {
      const error = new Error('Cannot enqueue a job for an unknown chat or user');
      error.code = 'UNKNOWN_PRINCIPAL';
      throw error;
    }
    return { chat, user };
  }

  enqueue({
    idempotencyKey,
    chatWaId,
    userWaId,
    type,
    payload,
    priority = 0,
    maxAttempts = this.config.queue.maxAttempts,
    now = Date.now(),
    availableAt = now,
  }) {
    const { chat, user } = this.resolveOwner({ chatWaId, userWaId });
    const key = sha256Hex(String(idempotencyKey));
    const { job, created } = this.repos.jobs.enqueue({
      idempotencyKey: key,
      chatId: chat.id,
      userId: user.id,
      type,
      payload,
      priority,
      maxAttempts,
      availableAt,
      now,
    });
    if (created) {
      this.logger.debug(
        { job_id: job.id, type, priority, chat_id: chat.id },
        'job enqueued',
      );
    }
    return { job, created };
  }

  enqueueText({
    chatWaId,
    userWaId,
    text,
    idempotencyKey,
    priority = 0,
    quotedMessageId = null,
    availableAt,
    extraPayload = {},
  }) {
    return this.enqueue({
      idempotencyKey,
      chatWaId,
      userWaId,
      type: 'text',
      payload: { text, quotedMessageId, ...extraPayload },
      priority,
      availableAt,
    });
  }

  claim(workerId, now = Date.now()) {
    return this.repos.jobs.claimNext({
      workerId,
      now,
      leaseTtlMs: this.config.queue.leaseTtlMs,
      maxInflightPerUser: this.config.queue.maxInflightPerUser,
    });
  }

  heartbeat(jobId, workerId, now = Date.now()) {
    return this.repos.jobs.heartbeat(
      jobId,
      workerId,
      now,
      this.config.queue.leaseTtlMs,
    );
  }

  complete(jobId, workerId, result, now = Date.now()) {
    return this.repos.jobs.markSucceeded(jobId, workerId, result, now);
  }

  release(jobId, workerId, now = Date.now()) {
    return this.repos.jobs.releaseLease(jobId, workerId, now);
  }

  defer(job, workerId, { retryAfterMs, reason, now = Date.now() }) {
    const availableAt = now + Math.max(500, Math.min(retryAfterMs, 24 * 60 * 60 * 1000));
    const updated = this.repos.jobs.defer(job.id, workerId, {
      availableAt,
      reason,
      maxDeferrals: this.config.queue.maxDeferrals,
      now,
    });
    this.logger.warn(
      { job_id: job.id, type: job.type, retry_after_ms: availableAt - now, reason },
      'job deferred',
    );
    return { action: updated?.state === JOB_STATE.DEAD ? 'dead' : 'deferred', job: updated };
  }

  fail(job, workerId, error, now = Date.now()) {
    if (error instanceof RateLimitedError) {
      return this.defer(job, workerId, {
        retryAfterMs: error.retryAfterMs ?? 1000,
        reason: 'rate_limited',
        now,
      });
    }
    if (error instanceof QuotaExceededError) {
      // A quota window can be hours long. Deferring the job would keep it in
      // the queue and notify the user again and again. Drop it now and let the
      // dead-letter handler send one bounded notice with the retry time.
      const updated = this.repos.jobs.markDead(job.id, error.message, now);
      this.logger.warn(
        {
          job_id: job.id,
          type: job.type,
          retry_after_ms: error.retryAfterMs ?? null,
          stack: error.stack ?? null,
        },
        'job dropped because the user quota is exhausted',
      );
      return { action: 'dead', job: updated };
    }

    const attempts = job.attempts + 1;
    if (isRetryable(error) && attempts < job.max_attempts) {
      const delay = computeRetryDelay(attempts, {
        baseMs: this.config.queue.retryBaseMs,
        maxMs: this.config.queue.retryMaxMs,
        retryAfterMs: error.retryAfterMs ?? null,
      });
      const updated = this.repos.jobs.markRetry(job.id, workerId, {
        error: error.message,
        availableAt: now + delay,
        now,
      });
      this.logger.warn(
        { job_id: job.id, type: job.type, attempts, delay_ms: delay, err: error.message },
        'job scheduled for retry',
      );
      return { action: 'retrying', job: updated };
    }

    const updated = this.repos.jobs.markDead(job.id, error.message, now);
    this.logger.error(
      {
        job_id: job.id,
        type: job.type,
        attempts,
        err: error.message,
        stack: error.stack ?? null,
        code: error.code ?? null,
      },
      'job moved to dead letter state',
    );
    return { action: 'dead', job: updated };
  }

  sweep(now = Date.now()) {
    const result = this.repos.jobs.sweepExpired(now);
    if (result.scanned > 0) {
      this.logger.warn(result, 'expired job leases swept');
    }
    return result;
  }

  stats(now = Date.now()) {
    const jobs = this.repos.jobs.stats();
    return { ...jobs, now };
  }

  getJob(id) {
    return this.repos.jobs.getById(id);
  }

  hasKey(idempotencyKey) {
    return Boolean(this.repos.jobs.getByKey(sha256Hex(String(idempotencyKey))));
  }
}
