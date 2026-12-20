import { DurableObject } from 'cloudflare:workers';
import type { AdminEvent, DashboardQuery } from '../shared/admin.ts';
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
  record(event: AdminEvent) {
    return this.store.record(event);
  }
  read(session: string, query: DashboardQuery) {
    return this.store.read(session, query);
  }
  alarm() {
    return this.store.alarm();
  }
}
