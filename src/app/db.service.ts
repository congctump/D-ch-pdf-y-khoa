import { Injectable } from '@angular/core';
import { openDB, DBSchema, IDBPDatabase } from 'idb';

interface AppDB extends DBSchema {
  images: {
    key: string;
    value: {
      dbKey: string;
      id: string;
      pdfHash: string;
      dataUrl: string;
      pageNum?: number;
      aliases?: string[];
    };
    indexes: { 'by-pdf': string };
  };
}

@Injectable({
  providedIn: 'root'
})
export class DbService {
  private dbPromise: Promise<IDBPDatabase<AppDB>>;

  constructor() {
    this.dbPromise = openDB<AppDB>('sila-translator-db', 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 2) {
          if (db.objectStoreNames.contains('images')) {
            db.deleteObjectStore('images');
          }
          const store = db.createObjectStore('images', { keyPath: 'dbKey' });
          store.createIndex('by-pdf', 'pdfHash');
        }
      },
    });
  }

  async saveImage(id: string, pdfHash: string, dataUrl: string, pageNum?: number, aliases?: string[]): Promise<void> {
    const db = await this.dbPromise;
    const dbKey = `${pdfHash}_${id}`;
    await db.put('images', { dbKey, id, pdfHash, dataUrl, pageNum, aliases });
  }

  async getImagesByPdf(pdfHash: string): Promise<{ id: string; dataUrl: string; pageNum?: number; aliases?: string[] }[]> {
    const db = await this.dbPromise;
    const results = await db.getAllFromIndex('images', 'by-pdf', pdfHash);
    return results.map(r => ({ id: r.id, dataUrl: r.dataUrl, pageNum: r.pageNum, aliases: r.aliases }));
  }

  async clearImagesByPdf(pdfHash: string): Promise<void> {
    const db = await this.dbPromise;
    const tx = db.transaction('images', 'readwrite');
    const index = tx.store.index('by-pdf');
    let cursor = await index.openCursor(pdfHash);
    while (cursor) {
      await cursor.delete();
      cursor = await cursor.continue();
    }
    await tx.done;
  }
}

