const baseUrl = () => process.env.STORAGEBOX_WEBDAV_URL!;
const authHeader = () =>
  "Basic " +
  Buffer.from(
    `${process.env.STORAGEBOX_WEBDAV_USER}:${process.env.STORAGEBOX_WEBDAV_PASSWORD}`,
  ).toString("base64");

export async function webdavGet(
  path: string,
  range?: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: authHeader(),
  };
  if (range) headers.Range = range;
  return fetch(`${baseUrl()}/${path.replace(/^\//, "")}`, {
    headers,
    cache: "no-store",
  });
}
