import { currentVersion, type Project, type ProjectOperation, type SharedRole } from './project';
import { encodeBackup, parseBackup } from './projectBackup';
import { record } from './model';

export type SharedSummary = { id: string; name: string; version: number; revision: number };
export type SharedSession = { token: string; name: string; role: SharedRole; projects: SharedSummary[] };
type Detail = { id: string; revision: number; archive: unknown };
type SyncAction = ProjectOperation | { type: 'edit' | 'archive' };

export class SyncError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function request(token: string, path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + token);
  let response: Response;
  try {
    response = await fetch('/api/projects' + path, { ...options, headers, cache: 'no-store', signal: AbortSignal.timeout(45_000) });
  } catch {
    throw new SyncError(0, '连接共享服务失败或超时，本地记录仍可使用。');
  }
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => null);
    throw new SyncError(response.status, record(error) && typeof error.detail === 'string' ? error.detail : '共享服务暂不可用，请重试。');
  }
  return response;
}

export async function listShared(token: string): Promise<SharedSession> {
  const value: Omit<SharedSession, 'token'> = await (await request(token, '')).json();
  return { token, ...value };
}

function decode(detail: Detail, session: SharedSession): Project {
  const project = parseBackup(detail.archive).projects[0];
  if (project?.id !== detail.id || !Number.isSafeInteger(detail.revision) || detail.revision < 1) throw new Error('共享项目的响应无效。');
  return { ...project, sync: { revision: detail.revision, baseVersion: currentVersion(project).number, role: session.role } };
}

export async function pullShared(session: SharedSession, id: string) {
  return decode(await (await request(session.token, '/' + encodeURIComponent(id))).json(), session);
}

export async function sharedFile(session: SharedSession, id: string, version: number, kind: 'pdf' | 'csv') {
  return (await request(session.token, `/${encodeURIComponent(id)}/versions/${version}/files/${kind}`)).blob();
}

export async function checkSharedPublication(session: SharedSession, id: string, version: number) {
  const status = await (await request(session.token, `/${encodeURIComponent(id)}/versions/${version}/files`)).json();
  if (status.published !== true) throw new Error('服务端没有这个版本的发布记录。');
}

export async function writeShared(session: SharedSession, project: Project, action: SyncAction) {
  const base = '/' + encodeURIComponent(project.id);
  const type = action.type;
  const path = type === 'export' ? `${base}/exports/${action.kind}` : type === 'review' ? base + '/reviews' : type === 'publish' ? base + '/publish' : base;
  const method = type === 'edit' ? 'PUT' : type === 'archive' ? 'DELETE' : 'POST';
  const version = currentVersion(project);
  const headers = {
    'If-Match': String(project.sync?.revision ?? 0), 'X-Project-Version': String(project.sync?.baseVersion ?? version.number),
    'Idempotency-Key': crypto.randomUUID(), 'Content-Type': type === 'export' ? action.file.type : 'application/json',
  };
  const body = type === 'edit' ? encodeBackup({ projects: [project], activeId: project.id })
    : type === 'export' ? action.file : type === 'review' ? JSON.stringify(action.review) : undefined;
  const submit = () => request(session.token, path, { method, headers, body });
  const response = await submit().catch(error => {
    if (error instanceof SyncError && error.status === 0 && navigator.onLine) return submit();
    throw error;
  });
  return decode(await response.json(), session);
}
