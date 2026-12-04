const baseUrl = () => process.env.STORAGEBOX_WEBDAV_URL!;
const authHeader = () =>
  "Basic " +
  Buffer.from(
    `${process.env.STORAGEBOX_WEBDAV_USER}:${process.env.STORAGEBOX_WEBDAV_PASSWORD}`,
  ).toString("base64");

export function encodeDavPath(path: string): string {
  return path
    .replace(/^\//, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

export async function webdavGet(
  path: string,
  range?: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: authHeader(),
  };
  if (range) headers.Range = range;
  return fetch(`${baseUrl()}/${encodeDavPath(path)}`, {
    headers,
    cache: "no-store",
  });
}
