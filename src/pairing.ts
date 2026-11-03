// Connecting a vault in one click. The plugin makes a key pair and opens Tradoshi with
// a pairing id and the PUBLIC key. Once the trader approves the vault in Tradoshi, the
// access token is encrypted with that key and left for the plugin, which reads it once
// and decrypts it with the private key. Neither Tradoshi's database nor the browser
// address ever holds the token in clear.
//
// The private key also waits in Obsidian's secret storage until the pairing ends (two
// hours at most): on a phone, the system can close Obsidian while the trader approves
// in the browser, and a key kept in memory only would be lost with it.

export interface Pairing {
	id: string;
	/** Public key, SPKI, base64url: goes in the address opened in the browser. */
	publicKey: string;
	privateKey: CryptoKey;
}

const ALGORITHM = { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

export function toBase64Url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64(s: string): Uint8Array {
	const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export async function newPairing(): Promise<Pairing> {
	const keys = await crypto.subtle.generateKey(ALGORITHM, true, ["encrypt", "decrypt"]);
	const spki = new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey));
	return { id: toBase64Url(crypto.getRandomValues(new Uint8Array(24))), publicKey: toBase64Url(spki), privateKey: keys.privateKey };
}

/** A pairing waiting for approval, as kept in secret storage between two launches. */
export interface SavedPairing {
	id: string;
	/** Private key, PKCS #8, base64url. */
	key: string;
	started: number;
}

export async function savePairing(id: string, privateKey: CryptoKey, started: number): Promise<string> {
	const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
	return JSON.stringify({ id, key: toBase64Url(pkcs8), started } satisfies SavedPairing);
}

/** The saved pairing, or null when there is none, it is unreadable or older than `lifetime`. */
export async function restorePairing(saved: string | null, now: number, lifetime: number): Promise<{ id: string; key: CryptoKey; started: number } | null> {
	if (!saved) return null;
	try {
		const p = JSON.parse(saved) as Partial<SavedPairing>;
		if (typeof p.id !== "string" || !/^[A-Za-z0-9_-]{22,64}$/.test(p.id) || typeof p.key !== "string" || typeof p.started !== "number") return null;
		if (now - p.started > lifetime || p.started > now + 60000) return null;
		const key = await crypto.subtle.importKey("pkcs8", fromBase64(p.key), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
		return { id: p.id, key, started: p.started };
	} catch {
		return null;
	}
}

/** The token left by Tradoshi, decrypted with the private key of the pairing. */
export async function openSealed(privateKey: CryptoKey, sealed: string): Promise<string> {
	const clear = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKey, fromBase64(sealed));
	return new TextDecoder().decode(clear);
}
