// Is this file actually a ZIP? Checked by MAGIC BYTES, not name or MIME type.
//
// On iOS especially, a real WhatsApp export picked from Files can arrive with a name that has no
// ".zip" extension AND a generic type ("application/octet-stream") — so a name/MIME check rejects a
// perfectly good export. Every ZIP starts with the signature "PK" (0x50 0x4B) followed by a record
// type byte, which is definitive and can't be stripped by the picker. We read just the first 4
// bytes, so it's instant even for a 100MB export.
export async function looksLikeZip(file: File): Promise<boolean> {
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head[0] !== 0x50 || head[1] !== 0x4b) return false;         // not "PK" → not a zip
    // 0304 = normal archive, 0506 = empty archive, 0708 = spanned. Any is a real zip.
    const t = (head[2] << 8) | head[3];
    return t === 0x0304 || t === 0x0506 || t === 0x0708;
  } catch {
    // Can't read it (rare) — don't block the user; let the upload+pipeline be the backstop.
    return true;
  }
}
