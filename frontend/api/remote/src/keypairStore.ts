import { z } from "zod";

const KEYPAIR_DB_NAME = "DPoPDB";
const KEYPAIR_DB_VERSION = 2;
const KEYPAIR_STORE_NAME = "Keypairs";
const LEGACY_KEYPAIR_STORE_NAME = "DPoPStore";

const storedJwkPublicKeySchema = z.object({
  kty: z.string().optional(),
  crv: z.string().optional(),
  x: z.string().optional(),
  y: z.string().optional(),
  ext: z.boolean().optional(),
  key_ops: z.array(z.string()).optional(),
});

const storedKeyPairSchema = z.union([
  z.strictObject({
    privateKey: z.instanceof(Uint8Array),
    publicKey: storedJwkPublicKeySchema,
  }),
  z.strictObject({
    privateKey: z.instanceof(CryptoKey),
    publicKey: z.instanceof(CryptoKey),
  }),
]);

export type StoredKeyPair = z.infer<typeof storedKeyPairSchema>;

export type StoredKeyPairInput =
  | { privateKey: Uint8Array; publicKey: JsonWebKey }
  | { privateKey: CryptoKey; publicKey: CryptoKey };

function keypairNamespace(name: string): string {
  return name || LEGACY_KEYPAIR_STORE_NAME;
}

export function openKeypairStoreDB(name = ""): Promise<IDBDatabase> {
  // The namespace argument is kept for API compatibility: the v2 store is a
  // single origin-stable object store, so the name no longer selects a
  // database. It is read here only to keep the public signature honest.
  // 네임스페이스 인수는 API 호환을 위해 유지한다: v2 스토어는 단일 origin
  // 고정 객체 스토어이므로 이름은 더 이상 데이터베이스를 선택하지 않는다.
  void name;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(KEYPAIR_DB_NAME, KEYPAIR_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const transaction = request.transaction;
      const target = db.objectStoreNames.contains(KEYPAIR_STORE_NAME)
        ? transaction?.objectStore(KEYPAIR_STORE_NAME)
        : db.createObjectStore(KEYPAIR_STORE_NAME);
      if (!target || !transaction) return;

      // v1 created one object store per server origin. Copy those records into
      // the stable v2 store so adding another remote server never requires a
      // database schema upgrade.
      for (const storeName of Array.from(db.objectStoreNames)) {
        if (storeName === KEYPAIR_STORE_NAME) continue;
        let source: IDBObjectStore;
        try {
          source = transaction.objectStore(storeName);
        } catch {
          continue;
        }
        const legacyRequest = source.get("dpop");
        legacyRequest.onsuccess = () => {
          if (legacyRequest.result) target.put(legacyRequest.result, storeName);
        };
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export async function saveKeypairStore(
  name: string,
  keyPair: StoredKeyPairInput,
) {
  const db = await openKeypairStoreDB(name);
  return await new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(KEYPAIR_STORE_NAME, "readwrite");
    const store = tx.objectStore(KEYPAIR_STORE_NAME);
    store.put(
      { privateKey: keyPair.privateKey, publicKey: keyPair.publicKey },
      keypairNamespace(name),
    );
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error("Key-pair storage transaction aborted"));
    };
  });
}

export async function getKeypairStore(
  name: string,
): Promise<StoredKeyPair | null> {
  const db = await openKeypairStoreDB(name);
  return await new Promise((resolve, reject) => {
    const tx = db.transaction(KEYPAIR_STORE_NAME, "readonly");
    const store = tx.objectStore(KEYPAIR_STORE_NAME);
    const request = store.get(keypairNamespace(name));
    let result: StoredKeyPair | null = null;

    request.onsuccess = () => {
      const parsed = storedKeyPairSchema.safeParse(request.result);
      if (parsed.success) {
        result = parsed.data;
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error("Key-pair storage transaction aborted"));
    };
  });
}
