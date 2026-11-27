// Gruppkod: en GitHub-nyckel (som bara får skapa ärenden i repot) krypteras med en kod som
// gänget delar. Bara den krypterade nyckeln ligger publikt i config.json.
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const ITERATIONS = 600000;

async function deriveKey(code, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(code.trim().toLowerCase()), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

export async function encryptToken(token, code) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(code, salt);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(token.trim()));
  return { salt: b64(salt), iv: b64(iv), data: b64(data) };
}

export async function decryptToken(blob, code) {
  const key = await deriveKey(code, unb64(blob.salt));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) }, key, unb64(blob.data));
  return dec.decode(plain);
}

// Kontrollera sidans kod mot ett saltat hashvärde i config.json ("access")
export async function checkAccess(access, code) {
  const base = await crypto.subtle.importKey("raw", enc.encode(code.trim().toLowerCase()), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: unb64(access.salt), iterations: access.iterations, hash: "SHA-256" }, base, 256);
  return b64(bits) === access.hash;
}

const STORE = "stryket.gruppkod";
export const savedCode = () => { try { return localStorage.getItem(STORE); } catch { return null; } };
export const saveCode = (c) => { try { localStorage.setItem(STORE, c); } catch {} };
export const forgetCode = () => { try { localStorage.removeItem(STORE); } catch {} };
