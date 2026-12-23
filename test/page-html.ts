import { spyOn } from 'bun:test';
import { spaResponse } from 'remix/component';
import { renderToString } from 'remix/component/server';

export async function fetchPage(
  router: { fetch(request: Request): Promise<Response> },
  request: Request,
) {
  const create = spyOn(spaResponse, 'create');
  try {
    const response = await router.fetch(request);
    const node = create.mock.calls.at(-1)?.[0];
    const html = node === undefined ? '' : await renderToString(node);
    return {
      status: response.status,
      document: new DOMParser().parseFromString(html, 'text/html'),
    };
  } finally {
    create.mockRestore();
  }
}
