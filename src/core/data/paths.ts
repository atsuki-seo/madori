// `rel` is relative to the directory of `fromFile`; both are POSIX paths.
export function resolvePath(fromFile: string, rel: string): string {
  const joined = rel.startsWith("/") ? rel : fromFile.slice(0, fromFile.lastIndexOf("/") + 1) + rel;
  const absolute = joined.startsWith("/");
  const out: string[] = [];
  for (const seg of joined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg !== "..") out.push(seg);
    else if (out.length > 0 && out.at(-1) !== "..") out.pop();
    else if (!absolute) out.push(seg);
  }
  return (absolute ? "/" : "") + out.join("/");
}
