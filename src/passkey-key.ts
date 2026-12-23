// Private sync keeps the lists' key on the person's devices. A passkey's PRF secret encrypts a copy of the key, so the
// home server can store that copy without being able to open it, and a new device unlocks it with the same passkey.

/** What the passkey's PRF is asked for. Fixed, so every device gets the same secret from the same passkey. */
const prfSalt = new TextEncoder().encode('wayline list sync v1: passkey');

export type WrappedKey = { credential_id: string; wrapped: string };

type PrfResults = { enabled?: boolean; results?: { first?: BufferSource } };
type WithPrf = PublicKeyCredential & { getClientExtensionResults(): { prf?: PrfResults } };

export function base64url(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text: string) {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

const bytesOf = (source: BufferSource) => new Uint8Array(ArrayBuffer.isView(source) ? source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) : source);

/** Whether this browser can make and use passkeys at all; a passkey may still lack PRF, which only trying shows. */
export function passkeysAvailable() {
  return typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function' && Boolean(navigator.credentials);
}

async function wrappingKey(secret: Uint8Array) {
  const base = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveKey']);
  return await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('wayline list sync v1: passkey wrap') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

/** Encrypts the sync key with a passkey's secret, bound to that passkey's id. */
export async function wrapKey(key: string, credentialId: Uint8Array, secret: Uint8Array): Promise<WrappedKey> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: credentialId as BufferSource }, await wrappingKey(secret), fromBase64url(key) as BufferSource,
  ));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return { credential_id: base64url(credentialId), wrapped: base64url(out) };
}

/** Opens a key that `wrapKey` encrypted; fails when the secret or the passkey is a different one. */
export async function unwrapKey(wrapped: WrappedKey, secret: Uint8Array) {
  const bytes = fromBase64url(wrapped.wrapped);
  const opened = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: fromBase64url(wrapped.credential_id) as BufferSource },
    await wrappingKey(secret), bytes.slice(12) as BufferSource,
  );
  return base64url(new Uint8Array(opened));
}

const prf = (credential: Credential | null) => (credential as WithPrf | null)?.getClientExtensionResults().prf;
const noPrf = () => new Error('This passkey can’t keep a private key, so private sync can’t use it. Try a passkey from another passkey manager.');

/** Asks for one of `ids` (or any of this site's passkeys) and returns which one answered, with its secret. */
async function secretFrom(ids: Uint8Array[]) {
  const credential = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: ids.map((id) => ({ type: 'public-key' as const, id: id as BufferSource })),
      userVerification: 'required',
      extensions: { prf: { eval: { first: prfSalt } } } as AuthenticationExtensionsClientInputs,
    },
  }) as PublicKeyCredential | null;
  const first = prf(credential)?.results?.first;
  if (!credential || !first) throw noPrf();
  return { id: new Uint8Array(credential.rawId), secret: bytesOf(first) };
}

/** Makes a new passkey for private sync and returns its id and secret. */
export async function newPasskey(name: string) {
  const credential = await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Wayline' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name, displayName: `${name} (Wayline saved lists)` },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      extensions: { prf: { eval: { first: prfSalt } } } as AuthenticationExtensionsClientInputs,
    },
  }) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey was made.');
  const result = prf(credential);
  if (result?.enabled === false) throw noPrf();
  const id = new Uint8Array(credential.rawId);
  // Some passkey managers give the secret only when the passkey is used, not when it's made.
  const first = result?.results?.first;
  return first ? { id, secret: bytesOf(first) } : await secretFrom([id]);
}

/** Unlocks the key with whichever of the account's passkeys the person uses. */
export async function unlockKey(passkeys: WrappedKey[]) {
  const { id, secret } = await secretFrom(passkeys.map((passkey) => fromBase64url(passkey.credential_id)));
  const used = base64url(id);
  const match = passkeys.find((passkey) => passkey.credential_id === used);
  if (!match) throw new Error('That passkey isn’t one of the passkeys for your private sync.');
  return await unwrapKey(match, secret);
}
