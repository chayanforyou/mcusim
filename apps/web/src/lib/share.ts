/**
 * Share links that need no server: the whole schematic travels in the URL fragment
 * (`#s=1.<data>`), which browsers never send to a server.
 *
 * Format version 1: the save-file JSON (`.mcusim`), deflated (`deflate-raw`), base64url.
 * A link is untrusted input: sizes are capped before and while inflating, and the result goes
 * through the same validator as an opened file.
 */
import type { Schematic } from "@/editor/model";
import { parseSchematic, withGeometry } from "@/editor/storage";

/** The fragment key holding a share. */
export const SHARE_KEY = "s";
const VERSION = "1.";
/** Longest encoded share read (characters); about the largest URL Chromium accepts (2 MiB). */
export const MAX_ENCODED = 2 * 1024 * 1024;
/** Largest inflated JSON accepted (bytes), so a small link cannot expand without bound. */
export const MAX_JSON = 16 * 1024 * 1024;
/** Assumption: some chat apps, mail clients and QR codes cut links longer than this. */
export const LONG_LINK = 8000;

/** Every failure to read a share link. */
export class ShareError extends Error {
  override name = "ShareError";
}

async function drain(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      // Stop inflating at the cap: the rest is never produced.
      await reader.cancel().catch(() => {});
      throw new ShareError(`the circuit is larger than ${max / 1024 / 1024} MiB`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

const pipe = (bytes: Uint8Array, through: CompressionStream | DecompressionStream) =>
  new Blob([bytes as BlobPart]).stream().pipeThrough(through);

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  // Chunked so `fromCharCode` never gets too many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new ShareError("the link is damaged");
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Encode `s` as the value of a share fragment (without `#s=`). */
export async function encodeShare(schematic: Schematic): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(withGeometry(schematic)));
  const packed = await drain(pipe(json, new CompressionStream("deflate-raw")), Infinity);
  return VERSION + toBase64Url(packed);
}

/** Decode a share value made by `encodeShare`; throws a `ShareError` saying what is wrong. */
export async function decodeShare(value: string): Promise<Schematic> {
  if (value.length > MAX_ENCODED) throw new ShareError("the link is too long");
  if (!value.startsWith(VERSION)) {
    throw new ShareError("the link was made by another version of mcusim or is damaged");
  }
  const packed = fromBase64Url(value.slice(VERSION.length));
  let json: string;
  try {
    const bytes = await drain(pipe(packed, new DecompressionStream("deflate-raw")), MAX_JSON);
    json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (e) {
    if (e instanceof ShareError) throw e;
    throw new ShareError("the link is damaged or cut short");
  }
  try {
    return parseSchematic(json);
  } catch (e) {
    throw new ShareError(e instanceof SyntaxError ? "the link is damaged" : (e as Error).message);
  }
}

/** The share value in a location hash (`#s=...`), or null when it holds none. */
export function shareFromHash(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, "")).get(SHARE_KEY);
}

/** Whether opening a share over `doc` should ask first: not for an empty circuit, which holds no work. */
export function replacingWork(doc: Schematic): boolean {
  return doc.parts.length + doc.wires.length + (doc.notes?.length ?? 0) > 0;
}

/** A link to the page at `base` (without fragment) that opens `s`. */
export async function shareUrl(base: string, schematic: Schematic): Promise<string> {
  return `${base}#${SHARE_KEY}=${await encodeShare(schematic)}`;
}
