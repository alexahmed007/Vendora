import { VERSION } from '../version.js';

/**
 * In-process metrics for the Stage 9 observability work. Counters are plain numbers kept for the life of the
 * process (they reset on restart); memory and session figures are read live when /metrics or the admin
 * Problems screen is opened. Nothing here holds customer content or phone numbers.
 */

export type ProblemLevel = 'warn' | 'error';

export interface Problem {
  at: number;
  level: ProblemLevel;
  /** The structured event name, e.g. "post.failed". */
  event: string;
  /** The customer (tenant) it belongs to, when there is one. */
  tenant?: string;
  msg: string;
}

export interface SessionCounts {
  running: number;
  online: number;
  max: number;
}

export interface TenantStateRow {
  id: string;
  online: boolean;
  state: string;
}

export interface MetricsInput {
  sessions: SessionCounts;
  memSoftMb: number;
  memHardMb: number;
  /** Optional: one row per tenant held by this process, for per-customer online gauges. */
  tenants?: TenantStateRow[];
}

const KNOWN_COUNTERS = [
  'messages_received',
  'messages_handled',
  'commands',
  'posts_sent',
  'posts_failed',
  'posts_retry',
  'items_created',
  'items_repost',
  'items_duplicate',
  'ai_replies',
  'ai_handoffs',
  'ai_failures',
  'reconnects',
  'alerts',
  'errors',
  'warnings',
];

const counters = new Map<string, number>();
const problems: Problem[] = [];
const MAX_PROBLEMS = 50;
const totals = { warn: 0, error: 0 };
let startedAt = Date.now();

export function count(name: string, n = 1): void {
  counters.set(name, (counters.get(name) ?? 0) + n);
}

export function counter(name: string): number {
  return counters.get(name) ?? 0;
}

/** Remember a warning or error for the admin Problems screen (bounded: the oldest fall off). */
export function noteProblem(level: ProblemLevel, event: string, msg: string, tenant?: string): void {
  totals[level]++;
  count(level === 'error' ? 'errors' : 'warnings');
  const clean = msg.replace(/\s+/g, ' ').trim().slice(0, 300);
  problems.push({ at: Date.now(), level, event, ...(tenant ? { tenant } : {}), msg: clean });
  if (problems.length > MAX_PROBLEMS) problems.splice(0, problems.length - MAX_PROBLEMS);
}

/** Newest first. */
export function recentProblems(limit = 10): Problem[] {
  return problems.slice(-limit).reverse();
}

export function problemCounts(): { warn: number; error: number } {
  return { ...totals };
}

/** Tests only: clear everything. */
export function resetMetrics(): void {
  counters.clear();
  problems.length = 0;
  totals.warn = 0;
  totals.error = 0;
  startedAt = Date.now();
}

const mb = (bytes: number): number => Math.round((bytes / 1048576) * 10) / 10;

export function metricsJson(input: MetricsInput, now = Date.now()) {
  const m = process.memoryUsage();
  const out: Record<string, number> = {};
  for (const k of KNOWN_COUNTERS) out[k] = counter(k);
  for (const [k, v] of counters) if (!(k in out)) out[k] = v;
  return {
    ok: true,
    version: VERSION,
    uptimeSec: Math.round((now - startedAt) / 1000),
    counters: out,
    problems: { warn: totals.warn, error: totals.error },
    memory: { rssMb: mb(m.rss), heapUsedMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal), externalMb: mb(m.external), arrayBuffersMb: mb(m.arrayBuffers) },
    sessions: input.sessions,
    limits: { memSoftMb: input.memSoftMb, memHardMb: input.memHardMb },
  };
}

/** Prometheus text exposition (scrape `/metrics?format=prom`). */
export function metricsPrometheus(input: MetricsInput, now = Date.now()): string {
  const j = metricsJson(input, now);
  const m = process.memoryUsage();
  const lines: string[] = [
    '# HELP reseller_build_info Version of the running bot.',
    '# TYPE reseller_build_info gauge',
    `reseller_build_info{version="${j.version}"} 1`,
    '# TYPE reseller_uptime_seconds gauge',
    `reseller_uptime_seconds ${j.uptimeSec}`,
  ];
  for (const [name, value] of Object.entries(j.counters)) {
    lines.push(`# TYPE reseller_${name}_total counter`, `reseller_${name}_total ${value}`);
  }
  lines.push(
    '# TYPE reseller_memory_rss_bytes gauge', `reseller_memory_rss_bytes ${m.rss}`,
    '# TYPE reseller_memory_heap_used_bytes gauge', `reseller_memory_heap_used_bytes ${m.heapUsed}`,
    '# TYPE reseller_memory_heap_total_bytes gauge', `reseller_memory_heap_total_bytes ${m.heapTotal}`,
    '# TYPE reseller_memory_external_bytes gauge', `reseller_memory_external_bytes ${m.external}`,
    '# TYPE reseller_sessions_running gauge', `reseller_sessions_running ${input.sessions.running}`,
    '# TYPE reseller_sessions_online gauge', `reseller_sessions_online ${input.sessions.online}`,
    '# TYPE reseller_sessions_max gauge', `reseller_sessions_max ${input.sessions.max}`,
    '# TYPE reseller_memory_limit_soft_bytes gauge', `reseller_memory_limit_soft_bytes ${input.memSoftMb * 1048576}`,
    '# TYPE reseller_memory_limit_hard_bytes gauge', `reseller_memory_limit_hard_bytes ${input.memHardMb * 1048576}`,
    '# TYPE reseller_problems_total counter',
    `reseller_problems_total{level="warn"} ${totals.warn}`,
    `reseller_problems_total{level="error"} ${totals.error}`,
  );
  if (input.tenants?.length) {
    lines.push('# TYPE reseller_tenant_online gauge', '# HELP reseller_tenant_online 1 when this customer session is online in this process.');
    for (const t of input.tenants) {
      const label = String(t.id).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
      lines.push(`reseller_tenant_online{tenant="${label}"} ${t.online ? 1 : 0}`);
    }
  }
  return lines.join('\n') + '\n';
}
