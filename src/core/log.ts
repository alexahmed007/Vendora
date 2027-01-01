import { config } from '../config.js';
import { noteProblem } from './metrics.js';

/**
 * One log line. Text mode (default) keeps the existing `[tag] message` console format. With LOG_FORMAT=json
 * the same line becomes one JSON object: {ts, level, event, msg, ...fields}, so a log viewer can filter by
 * event and tenant instead of grepping raw text. Warnings and errors are always remembered for the admin
 * Problems screen (bounded, in memory only).
 */
export type LogLevel = 'info' | 'warn' | 'error';

export function logLine(level: LogLevel, event: string, msg: string, fields: Record<string, unknown> = {}): void {
  const tenant = typeof fields.tenant === 'string' ? fields.tenant : undefined;
  if (level === 'warn' || level === 'error') noteProblem(level, event, msg, tenant);
  if (config.logFormat === 'json') {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, event, msg, ...fields });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    return;
  }
  const tag = event === 'log' && tenant ? tenant : event;
  const line = `[${tag}] ${msg}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
