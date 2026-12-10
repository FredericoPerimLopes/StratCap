// Tear model for DocumentService: upload, version, approve, reject, download, delete.
// Zero shadow state: observes Documents rows and readable bytes on disk directly.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { resetDb, seedFund, type SeededFund } from './db';
import DocumentModel from '../../src/models/Document';
import DocumentService from '../../src/services/DocumentService';

type Act =
  | { op: 'upload'; name: string; requiresApproval: boolean }
  | { op: 'version'; id: string; body: string }
  | { op: 'approve'; id: string }
  | { op: 'reject'; id: string }
  | { op: 'delete'; id: string };

type Reply = { ok: true; id?: string } | { ok: false; error: string };

interface Snap {
  docs: Array<{
    id: string;
    status: string;
    version: number;
    parentId: string | null;
    requiresApproval: boolean;
    approvedBy: number | null;
    downloadOk: boolean;
  }>;
  pendingCount: number;
}

interface App {
  seed: SeededFund;
  svc: DocumentService;
}

const docsHost = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    return { seed: await seedFund(), svc: new DocumentService() };
  },
  async act(app, a) {
    try {
      if (a.op === 'upload') {
        const d = await app.svc.uploadDocument({
          file: Buffer.from(`content:${a.name}`, 'utf8'),
          originalName: a.name,
          mimeType: 'text/plain',
          category: 'legal',
          entityType: 'fund',
          entityId: app.seed.fundId,
          uploadedBy: app.seed.userId,
          requiresApproval: a.requiresApproval,
        });
        return { ok: true, id: d.id };
      }
      if (a.op === 'version') {
        const d = await app.svc.updateDocumentVersion(
          a.id,
          Buffer.from(a.body, 'utf8'),
          app.seed.userId,
          'Revise',
        );
        return { ok: true, id: d.id };
      }
      if (a.op === 'approve') {
        await app.svc.approveDocument({
          documentId: a.id,
          approvedBy: app.seed.userId,
          decision: 'approve',
          comments: 'ok',
        });
        return { ok: true };
      }
      if (a.op === 'reject') {
        await app.svc.approveDocument({
          documentId: a.id,
          approvedBy: app.seed.userId,
          decision: 'reject',
          comments: 'no',
        });
        return { ok: true };
      }
      await app.svc.deleteDocument(a.id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const rows = await DocumentModel.findAll({ order: [['createdAt', 'ASC'], ['id', 'ASC']] });
    const pending = await app.svc.getPendingApprovals();
    const docs = [];
    for (const r of rows) {
      let downloadOk = false;
      try {
        const res = await app.svc.downloadDocument(r.id);
        downloadOk = res.content.length > 0;
      } catch {
        downloadOk = false;
      }
      docs.push({
        id: r.id,
        status: r.status,
        version: r.version,
        parentId: r.parentDocumentId ?? null,
        requiresApproval: r.requiresApproval,
        approvedBy: r.approvedBy ?? null,
        downloadOk,
      });
    }
    return { docs, pendingCount: pending.length };
  },
});

export default test<Act, { seq: number; versionOps: Record<string, number> }, { docs: typeof docsHost }>({
  id: 'documents-lifecycle',
  maxSteps: 10,
  concurrency: 2,
  hosts: { docs: docsHost },
  state: () => ({ seq: 1, versionOps: {} }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.docs;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'upload', name: `doc-${w.state.seq}.txt`, requiresApproval: true }, 3),
      choice<Act>({ op: 'upload', name: `auto-${w.state.seq}.txt`, requiresApproval: false }, 1),
    ];
    for (const d of s.docs.slice(-2)) {
      out.push(choice<Act>({ op: 'approve', id: d.id }, 2));
      out.push(choice<Act>({ op: 'reject', id: d.id }, 2));
      out.push(choice<Act>({ op: 'version', id: d.id, body: `vA-${w.state.seq}` }, 4));
      out.push(choice<Act>({ op: 'version', id: d.id, body: `vB-${w.state.seq}` }, 4));
      out.push(choice<Act>({ op: 'delete', id: d.id }, 2));
    }
    return out;
  },
  act(w, a) {
    if (a.op === 'upload' || a.op === 'version') w.state.seq += 1;
    w.hosts.docs.send(a);
  },
  reply(w, sent, r) {
    if (sent.action.op === 'version' && r.ok) {
      const id = sent.action.id;
      w.state.versionOps[id] = (w.state.versionOps[id] ?? 0) + 1;
    }
  },
  check(w) {
    const s = w.snapshots.docs;
    const expectedPending = s.docs.filter((d) => d.status === 'pending' && d.requiresApproval).length;
    assert(
      s.pendingCount === expectedPending,
      'pending-approvals-matches-db',
      `pendingCount=${s.pendingCount} != expected=${expectedPending}`,
    );

    for (const d of s.docs) {
      assert(d.downloadOk, 'stored-doc-is-downloadable', `document ${d.id} (${d.status}) failed download`);
      const expectedVersion = 1 + (w.state.versionOps[d.id] ?? 0);
      assert(
        d.version === expectedVersion,
        'no-lost-version-update',
        `document ${d.id}: version=${d.version} != expected ${expectedVersion} after ${w.state.versionOps[d.id] ?? 0} succeeded version updates`,
      );
    }
  },
});
