import { DurableObject } from 'cloudflare:workers';
import type { GenerationEvent, DashboardQuery } from '../shared/admin.ts';
import type { ExportReport } from '../shared/exports.ts';
import type { JobFunnelCount } from '../shared/job-funnel.ts';
import { AdminStore } from './lib/admin-store.ts';

export class AdminDashboard extends DurableObject {
  private store = new AdminStore(this.ctx.storage);

  issue(digest: string) {
    return this.store.issue(digest);
  }
  redeem(link: string, session: string) {
    return this.store.redeem(link, session);
  }
  revoke(digest: string) {
    return this.store.revoke(digest);
  }
  recordExport(report: ExportReport) {
    return this.store.recordExport(report);
  }
  record(event: GenerationEvent) {
    return this.store.record(event);
  }
  countJobFunnel(count: JobFunnelCount) {
    return this.store.countJobFunnel(count);
  }
  read(session: string, query: DashboardQuery) {
    return this.store.read(session, query);
  }
  alarm() {
    return this.store.alarm();
  }
}
