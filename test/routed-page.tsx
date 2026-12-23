import { Frame } from 'remix/component';
import { render } from 'remix/component/test';

const PENDING = 'data-pending-page';
const openPages = new Set<() => void>();

export function closePages() {
  for (const close of openPages) close();
  openPages.clear();
}

/** Mounts the page the router answers with, so assertions see that response and no other. */
export async function openPage(
  router: { fetch(request: Request): Promise<Response> },
  request: Request,
) {
  const response = await router.fetch(request);
  const view = render(
    <Frame src={request.url} fallback={<p {...{ [PENDING]: '' }} />} />,
    { frameInit: { resolveFrame: async () => response } },
  );
  openPages.add(() => view.cleanup());
  for (let turn = 0; view.$(`[${PENDING}]`); turn += 1) {
    if (turn === 100) throw new Error('The routed page never mounted.');
    await Bun.sleep(0);
  }
  return { status: response.status, container: view.container };
}
