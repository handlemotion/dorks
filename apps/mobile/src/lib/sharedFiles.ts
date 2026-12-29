import { Directory, File, Paths } from "expo-file-system";
import { safeFileName } from "@dorks/shared";

/** Downloads a file a dork shared (`file_share`) into the cache under its own name, for the share sheet; resolves its file URL. */
export async function downloadSharedFile(baseUrl: string, token: string, id: string, name: string): Promise<string> {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Not a shared file");
  // A folder per file: two files with one name never mix.
  const dir = new Directory(Paths.cache, "shared-files", id);
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(dir, safeFileName(name));
  if (file.exists) file.delete();
  await File.downloadFileAsync(`${baseUrl}/api/files/${id}`, file, { headers: { authorization: `Bearer ${token}` } });
  return file.uri;
}
