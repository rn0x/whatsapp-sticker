import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase, closeDatabase } from '../../src/db/connection.mjs';
import { createQuotaRepo } from '../../src/db/repositories/quota.mjs';
import { newId } from '../../src/util/ids.mjs';

const { dbPath, userId, limit, attempts, windowMs } = workerData;
const db = openDatabase({ dbPath });
const quota = createQuotaRepo(db);

let successes = 0;
let failures = 0;
const errors = [];

try {
  for (let index = 0; index < attempts; index += 1) {
    try {
      quota.reserve({
        userId,
        jobId: newId('job'),
        limit,
        windowMs,
        now: Date.now(),
      });
      successes += 1;
    } catch (error) {
      if (error.code === 'QUOTA_EXCEEDED') {
        failures += 1;
      } else {
        errors.push(`${error.code ?? error.name}: ${error.message}`);
      }
    }
  }
} finally {
  closeDatabase(db);
}

parentPort.postMessage({ successes, failures, errors });
