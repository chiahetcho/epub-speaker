let connection;

function openDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open("epub-voix:" + new URL("./", import.meta.url).pathname, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("catalog", { keyPath: "id" });
        db.createObjectStore("books", { keyPath: "id" });
        db.createObjectStore("settings");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(error => {
      connection = undefined;
      throw error;
    });
  }
  return connection;
}

async function transaction(stores, mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const request = operation(tx);
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = () => reject(tx.error || new Error("Écriture locale interrompue."));
    tx.onerror = () => reject(tx.error || request?.error);
  });
}

export const listBooks = () => transaction(["catalog"], "readonly", tx => tx.objectStore("catalog").getAll());
export const loadBook = id => transaction(["books"], "readonly", tx => tx.objectStore("books").get(id));
export const loadSettings = () => transaction(["settings"], "readonly", tx => tx.objectStore("settings").get("voice"));
export const saveSettings = value => transaction(["settings"], "readwrite", tx => tx.objectStore("settings").put(value, "voice"));

export function addBook(book, catalog) {
  return transaction(["catalog", "books"], "readwrite", tx => {
    tx.objectStore("catalog").add(catalog);
    tx.objectStore("books").add(book);
  });
}

export function savePosition(id, position, percent) {
  return transaction(["catalog"], "readwrite", tx => {
    const store = tx.objectStore("catalog");
    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result) store.put({
        ...request.result, position, percent, updated: Date.now(),
      });
    };
  });
}

export function deleteBook(id) {
  return transaction(["catalog", "books"], "readwrite", tx => {
    tx.objectStore("catalog").delete(id);
    tx.objectStore("books").delete(id);
  });
}

export function updateChapters(book, position) {
  return transaction(["catalog", "books"], "readwrite", tx => {
    const catalog = tx.objectStore("catalog");
    const request = catalog.get(book.id);
    request.onsuccess = () => {
      if (!request.result) return;
      catalog.put({ ...request.result, position });
      tx.objectStore("books").put(book);
    };
  });
}
