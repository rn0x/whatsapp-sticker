import os from 'node:os';
import { leaseOwner } from '../util/ids.mjs';
import { sleep } from '../util/clock.mjs';
import { JobTimeoutError, JobAbortedError } from '../util/errors.mjs';

export class Scheduler {
  constructor({ queue, worker, config, logger, metrics, onDead }) {
    this.queue = queue;
    this.worker = worker;
    this.config = config;
    this.logger = logger;
    this.metrics = metrics;
    this.onDead = onDead;
    this.running = false;
    this.stopping = false;
    this.paused = false;
    this.loops = [];
    this.active = new Map();
    this.pollIntervalMs = Math.min(1000, Math.max(100, Math.floor(config.queue.heartbeatIntervalMs / 4)));
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    const concurrency = Math.max(1, this.config.queue.concurrency);
    for (let index = 0; index < concurrency; index += 1) {
      const workerId = leaseOwner(os.hostname(), process.pid) + `:${index}`;
      this.loops.push(this.loop(index, workerId));
    }
    this.logger.info({ concurrency }, 'scheduler started');
  }

  pause() {
    if (!this.paused) {
      this.paused = true;
      this.logger.warn('scheduler paused');
    }
  }

  resume() {
    if (this.paused) {
      this.paused = false;
      this.logger.info('scheduler resumed');
    }
  }

  async loop(index, workerId) {
    while (!this.stopping) {
      if (this.paused) {
        await sleep(this.pollIntervalMs);
        continue;
      }
      let job = null;
      try {
        job = this.queue.claim(workerId);
      } catch (error) {
        this.logger.error({ err: error.message, worker: index }, 'failed to claim a job');
      }
      if (!job) {
        await sleep(this.pollIntervalMs + Math.floor(Math.random() * 150));
        continue;
      }
      await this.execute(job, workerId, index);
    }
  }

  async execute(job, workerId, index) {
    const controller = new AbortController();
    const entry = { job, workerId, controller, startedAt: Date.now() };
    this.active.set(job.id, entry);
    this.metrics?.jobsStarted?.();

    const heartbeatTimer = setInterval(() => {
      try {
        const ok = this.queue.heartbeat(job.id, workerId);
        if (!ok) {
          this.logger.warn({ job_id: job.id }, 'heartbeat rejected; lease lost');
        }
      } catch (error) {
        this.logger.error({ job_id: job.id, err: error.message }, 'heartbeat failed');
      }
    }, Math.max(1000, this.config.queue.heartbeatIntervalMs));
    heartbeatTimer.unref?.();

    let timeoutTimer = null;
    let timedOut = false;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new JobTimeoutError(this.config.queue.jobTimeoutMs));
      }, this.config.queue.jobTimeoutMs);
      timeoutTimer.unref?.();
    });

    this.logger.info(
      { job_id: job.id, type: job.type, attempt: job.attempts + 1, worker: index },
      'job started',
    );

    try {
      const result = await Promise.race([
        this.worker(job, { signal: controller.signal, workerId }),
        timeoutPromise,
      ]);
      this.queue.complete(job.id, workerId, result);
      const duration = Date.now() - entry.startedAt;
      this.metrics?.jobsSucceeded?.(duration);
      this.logger.info(
        { job_id: job.id, type: job.type, duration_ms: duration, state: 'succeeded' },
        'job finished',
      );
    } catch (error) {
      const aborted = timedOut || error instanceof JobAbortedError || error.name === 'AbortError';
      if (this.stopping && aborted) {
        this.queue.release(job.id, workerId);
        this.logger.warn({ job_id: job.id }, 'job released during graceful shutdown');
      } else {
        const outcome = this.queue.fail(job, workerId, error);
        if (outcome.action === 'retrying') this.metrics?.jobsRetried?.();
        if (outcome.action === 'deferred') this.metrics?.jobsDeferred?.();
        if (outcome.action === 'dead') {
          this.metrics?.jobsDead?.();
          try {
            await this.onDead?.(outcome.job ?? job, error);
          } catch (callbackError) {
            this.logger.error({ err: callbackError.message }, 'dead-letter callback failed');
          }
        }
      }
    } finally {
      clearInterval(heartbeatTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      this.active.delete(job.id);
    }
  }

  async stop({ deadlineMs = this.config.whatsapp.shutdownDeadlineMs } = {}) {
    if (!this.running) return { aborted: 0, released: 0 };
    this.stopping = true;
    const deadline = Date.now() + Math.max(0, deadlineMs);

    while (this.active.size > 0 && Date.now() < deadline) {
      await sleep(100);
    }

    const remaining = [...this.active.values()];
    for (const entry of remaining) {
      entry.controller.abort();
    }
    let released = 0;
    for (const entry of remaining) {
      if (this.queue.release(entry.job.id, entry.workerId)) released += 1;
    }

    await Promise.race([
      Promise.all(this.loops),
      sleep(Math.max(500, deadline - Date.now())),
    ]);

    this.running = false;
    this.logger.info(
      { aborted: remaining.length, released, pending: this.active.size },
      'scheduler stopped',
    );
    return { aborted: remaining.length, released };
  }
}
