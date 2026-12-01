export const JOB_STATE = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  RETRYING: 'retrying',
  DEAD: 'dead',
});

export const JOB_TYPE = Object.freeze({
  TEXT: 'text',
  INGEST: 'ingest',
  STICKER: 'sticker',
  AUDIO_STICKER: 'audio_sticker',
});

export const ACTIVE_STATES = Object.freeze([
  JOB_STATE.QUEUED,
  JOB_STATE.RUNNING,
  JOB_STATE.RETRYING,
]);

export const TERMINAL_STATES = Object.freeze([
  JOB_STATE.SUCCEEDED,
  JOB_STATE.FAILED,
  JOB_STATE.DEAD,
]);

export function isTerminal(state) {
  return TERMINAL_STATES.includes(state);
}
