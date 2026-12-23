export type Issues = {
  formErrors: string[];
  fieldErrors: Record<string, string[] | undefined>;
};

export function apiError(
  status: number,
  error: string,
  {
    issues,
    headers,
    code,
  }: { issues?: Issues; headers?: HeadersInit; code?: string } = {},
) {
  return Response.json(
    {
      error,
      ...(status === 400
        ? { issues: issues ?? { formErrors: [], fieldErrors: {} } }
        : {}),
      ...(code === undefined ? {} : { code }),
    },
    { status, headers },
  );
}
