/**
 * Adaptador SQLite WebAssembly (`wa-sqlite`) con persistencia real en IndexedDB (`IDBBatchAtomicVFS`).
 * Garantiza que toda la base de datos (usuarios, rutas, flota, auditoría) persista entre recargas (F5)
 * y reinicios del navegador, con fallback automático a memoria si IndexedDB no estuviera disponible.
 */

import SQLiteAsyncESMFactory from '/node_modules/wa-sqlite/dist/wa-sqlite-async.mjs';
import * as SQLite from '/node_modules/wa-sqlite/src/sqlite-api.js';
import { IDBBatchAtomicVFS } from '/node_modules/wa-sqlite/src/examples/IDBBatchAtomicVFS.js';

export class BrowserSqliteClient {
  constructor(dbName = 'tick_tock_trucks_3t.db') {
    this.dbName = dbName;
    this.sqlite3 = null;
    this.db = null;
    this.storageType = 'indexeddb';
    this._cola = Promise.resolve();
  }

  _encolar(fn) {
    const siguiente = this._cola.then(fn, fn);
    this._cola = siguiente.catch(() => {});
    return siguiente;
  }

  async inicializar() {
    if (this.sqlite3 && this.db) {
      return { ok: true, storageType: this.storageType, dbName: this.dbName };
    }
    const module = await SQLiteAsyncESMFactory();
    this.sqlite3 = SQLite.Factory(module);

    try {
      const vfs = new IDBBatchAtomicVFS('tick_tock_trucks_3t_idb_v1', { durability: 'strict' });
      this.sqlite3.vfs_register(vfs, true);
      this.db = await this.sqlite3.open_v2(
        this.dbName,
        SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE,
        vfs.name
      );
      this.storageType = 'Almacenamiento local persistente';
    } catch (err) {
      console.warn('Aviso: IndexedDB VFS no disponible, usando modo memoria:', err.message);
      this.db = await this.sqlite3.open_v2(this.dbName);
      this.storageType = 'Memoria local';
    }

    await this.sqlite3.exec(this.db, 'PRAGMA foreign_keys = ON;');
    return { ok: true, storageType: this.storageType, dbName: this.dbName };
  }

  async _ejecutarDirecto(sql) {
    if (!this.db) throw new Error('Base de datos SQLite no inicializada.');
    await this.sqlite3.exec(this.db, sql);
    return { ok: true };
  }

  async _consultarDirecto(sql, params = []) {
    if (!this.db) throw new Error('Base de datos SQLite no inicializada.');
    const filas = [];
    for await (const stmt of this.sqlite3.statements(this.db, sql)) {
      if (params && params.length > 0) {
        this.sqlite3.bind_collection(stmt, params);
      }
      const cols = this.sqlite3.column_names(stmt);
      while ((await this.sqlite3.step(stmt)) === SQLite.SQLITE_ROW) {
        const fila = {};
        for (let i = 0; i < cols.length; i++) {
          fila[cols[i]] = this.sqlite3.column(stmt, i);
        }
        filas.push(fila);
      }
    }
    return filas;
  }

  ejecutar(sql) {
    return this._encolar(() => this._ejecutarDirecto(sql));
  }

  consultar(sql, params = []) {
    return this._encolar(() => this._consultarDirecto(sql, params));
  }

  transaccion(fn) {
    return this._encolar(async () => {
      const txDb = {
        ejecutar: (s) => this._ejecutarDirecto(s),
        consultar: (s, p) => this._consultarDirecto(s, p),
      };
      await this._ejecutarDirecto('BEGIN TRANSACTION;');
      try {
        const res = await fn(txDb);
        await this._ejecutarDirecto('COMMIT;');
        return res;
      } catch (err) {
        try {
          await this._ejecutarDirecto('ROLLBACK;');
        } catch {
          // Ignorar si ya se revirtió
        }
        throw err;
      }
    });
  }
}
