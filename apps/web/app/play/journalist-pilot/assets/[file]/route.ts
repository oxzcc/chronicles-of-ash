import { readFile } from "node:fs/promises";
import { join } from "node:path";

const contentTypes = new Map([
  ["portrait.png", "image/png"],
  ["suspicion.webp", "image/webp"],
  ["anger.webp", "image/webp"],
  ["fright.webp", "image/webp"],
  ["gasp.png", "image/png"],
  ["journalist.json", "application/json"],
  ["journalist.atlas", "text/plain"],
  ["spine-player.min.js", "text/javascript"],
  ["LICENSE", "text/plain"],
]);

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  if (process.env.NODE_ENV !== "development") return new Response(null, { status: 404 });

  const { file } = await params;
  const contentType = contentTypes.get(file);
  if (!contentType) return new Response(null, { status: 404 });

  const bytes = await readFile(join(process.cwd(), "pilots", "journalist", file));
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": contentType, "Cache-Control": "no-cache" },
  });
}
